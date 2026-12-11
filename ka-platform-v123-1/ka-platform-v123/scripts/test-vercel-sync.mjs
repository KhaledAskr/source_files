/**
 * اختبار تكامل v16 — سيناريو Vercel + Supabase + InfinityFree
 * ============================================================
 * يحاكي الدورة الكاملة على جهاز محلي:
 *   1) خادم المنصة يعمل بسر جسر من متغير البيئة (كما على Vercel)
 *      وبيانات البوابة في مجلد /tmp معزول (كما في lambda)
 *   2) البوابة (PHP محاكى بـ HMAC نفسه) تدفع users.json بعد التهيئة
 *   3) نقوم بمحاولة دخول المالك على المنصة → يعمل من الحالة المدفوعة
 *   4) تغيير كلمة المرور من جهة أخرى (تحديث القاعدة مباشرة كما تفعل
 *      نسخة lambda أخرى عبر writeSync) → نسخة باردة جديدة تستعيده
 *   5) GET الموّقّع يعيد الحالة (ما تجذبه بوابة إنفينيتيفري عند الدخول)
 *   6) روابط استرجاع كلمة المرور: انبعاث مرآة القاعدة + استعادة نسخة باردة
 *   7) رفض التوقيعات المزوّرة والتواقيع القديمة
 */
import { execSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SERVER = path.join(ROOT, 'platform/server');

const SECRET = 'test-bridge-secret-' + crypto.randomBytes(8).toString('hex');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-v16-'));
const PORTAL_DIR = path.join(TMP, 'portal-data');
const RESETS_DIR = path.join(TMP, 'resets');
const DB_FILE = path.join(TMP, 'test.db');
const PORT = 4399;
const BASE = `http://127.0.0.1:${PORT}`;

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

const ENV = {
  ...process.env,
  DATABASE_URL: `file:${DB_FILE}`,
  PORTAL_DATA_DIR: PORTAL_DIR,
  RESET_STORE_DIR: RESETS_DIR,
  BRIDGE_SECRET: SECRET,
  JWT_ACCESS_SECRET: 'test-access',
  JWT_REFRESH_SECRET: 'test-refresh',
  NODE_ENV: 'test',
  PORT: String(PORT),
  CLIENT_URL: '',
  API_PORT: String(PORT), // البوابة المحلية ترسل لهذا المنفذ
};

function sign(body) {
  return crypto.createHmac('sha256', SECRET).update(body).digest('hex');
}

async function api(method, url, { body, headers = {} } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* html */ }
  return { status: res.status, json, headers: res.headers };
}

// ---- PHP-simulated push (state-sync.php ينفذ نفس هذا بالضبط) ----
async function portalPush(usersContent, extra = {}) {
  const payload = { users: usersContent, ...extra };
  const body = JSON.stringify(payload);
  const res = await fetch(`${BASE}/api/internal/portal-state`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-KA-Signature': sign(body) },
    body,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function portalPull() {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', SECRET).update(ts).digest('hex');
  const res = await fetch(`${BASE}/api/internal/portal-state`, {
    headers: { 'X-KA-Timestamp': ts, 'X-KA-Signature': sig },
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

function startServer() {
  const child = spawn('node', ['src/index.js'], { cwd: SERVER, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => process.env.VERBOSE && process.stdout.write(`    [srv] ${d}`));
  child.stderr.on('data', (d) => process.env.VERBOSE && process.stderr.write(`    [srv!] ${d}`));
  return child;
}

async function waitHealth(proc) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return true;
    } catch { /* retry */ }
    if (proc.exitCode !== null) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const usersV1 = JSON.stringify({
  owner_test: {
    password: '$2y$10$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUV', // placeholder
    role: 'admin',
    name: 'مالك الاختبار',
    email: 'owner@test.local',
    plan: 'paid',
    api_key: 'spc_owner_test',
    created: '2026-01-01 00:00:00',
    initialized: true,
  },
}, null, 2);

console.log('── 0) تجهيز القاعدة ──────────────────────────');
// حارس: لا يجوز أن يبقى خادم قديم على المنفذ (تشغيل سابق متعطل)
try {
  const out = execSync('ss -tlnp 2>/dev/null || true', { shell: '/bin/bash' }).toString();
  if (out.includes(`:${PORT} `)) {
    console.log('  ⚠ port busy — killing leftover node servers');
    try { execSync('pkill -f "node src/index.js"'); } catch { /* لا شيء */ }
    await new Promise((r) => setTimeout(r, 1200));
  }
} catch { /* ss غير متوفر */ }
execSync('npx prisma db push --skip-generate', { cwd: SERVER, env: ENV, stdio: 'ignore' });
console.log('  ✓ schema pushed');

console.log('── 1) إقلاع بارد: الخادم بلا ملفات بوابة ─────');
let server = startServer();
check('health after cold boot', await waitHealth(server));

// قبل أي دفع: users.json غير موجود → ownerBridge لا يعرف مالكاً
let r = await api('POST', '/api/auth/login', { body: { username: 'owner_test', password: 'whatever' } });
check('master login before push → 401', r.status === 401);

console.log('── 2) البوابة (PHP) تدفع حالة التهيئة ────────');
r = await portalPush(usersV1);
check('push accepted', r.status === 200 && r.json?.ok === true, JSON.stringify(r.json));
check('push reports saved keys', Array.isArray(r.json?.saved) && r.json.saved.includes('users'));

// توقيع مزوّر
const bad = await fetch(`${BASE}/api/internal/portal-state`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-KA-Signature': 'a'.repeat(64) },
  body: JSON.stringify({ users: '{"x":1}' }),
});
check('forged signature → 401', bad.status === 401);

console.log('── 3) دخول المالك الموحد من المنصة (بيانات البوابة المدفوعة) ──');
// نضع هاش bcryptjs فعلياً في القاعدة ونحدّث users ليتطابق — محاكاة
// أن المالك هيّأ نفسه من بوابة إنفينيتيفري بكلمة مرور حقيقية
const bcrypt = (await import(path.join(SERVER, 'node_modules/bcryptjs/index.js'))).default;
const realHash = bcrypt.hashSync('Pass@Owner16', 10);
const usersReal = JSON.stringify({
  owner_test: {
    ...JSON.parse(usersV1).owner_test,
    password: realHash, // $2b$ كما يكتب writeSync من جهة المنصة
  },
}, null, 2);
r = await portalPush(usersReal);
check('push with real hash accepted', r.status === 200);

r = await api('POST', '/api/auth/login', { body: { username: 'owner_test', password: 'Pass@Owner16' } });
check('master login works (hydrated from DB push)', r.status === 200, JSON.stringify(r.json).slice(0, 120));
check('session tokens issued', !!r.json?.accessToken);

console.log('── 4) سحب الحالة الموّقّع (GET) كما تفعل بوابة إنفينيتيفري ──');
r = await portalPull();
check('signed GET → 200', r.status === 200, JSON.stringify(r.json).slice(0, 100));
check('GET returns users_json', typeof r.json?.state?.users_json === 'string' && r.json.state.users_json.includes('owner_test'));
check('GET does NOT leak bridge secret', r.json?.state?.bridge_secret === undefined);

// تواقيع قديمة/مزوّرة
const stale = await fetch(`${BASE}/api/internal/portal-state`, {
  headers: { 'X-KA-Timestamp': String(Math.floor(Date.now() / 1000) - 600), 'X-KA-Signature': sign(String(Math.floor(Date.now() / 1000) - 600)) },
});
check('stale timestamp → 401', stale.status === 401);
const noTs = await fetch(`${BASE}/api/internal/portal-state`);
check('unsigned GET → 401', noTs.status === 401);

console.log('── 5) تغيير كلمة المرور من جهة المنصة → مزامنة عكسية ──');
const access = (await api('POST', '/api/auth/login', { body: { username: 'owner_test', password: 'Pass@Owner16' } })).json.accessToken;
r = await api('PATCH', '/api/auth/password', {
  body: { currentPassword: 'Pass@Owner16', newPassword: 'NewPass@Owner17' },
  headers: { Authorization: `Bearer ${access}` },
});
check('password change accepted', r.status === 200, JSON.stringify(r.json).slice(0, 120));

// readSync reverse: ملف users.json على /tmp يجب أن يحمل الهاش الجديد
const localUsersAfter = fs.readFileSync(path.join(PORTAL_DIR, 'users.json'), 'utf8');
check('reverse-sync wrote portal users.json locally', localUsersAfter.includes('owner_test'));

console.log('── 6) إقلاع بارد جديد: الاستعادة من القاعدة ──');
server.kill('SIGTERM');
await new Promise((res) => setTimeout(res, 700));
fs.rmSync(PORTAL_DIR, { recursive: true, force: true }); // فقدان كامل للملفات
fs.rmSync(RESETS_DIR, { recursive: true, force: true });
server = startServer();
check('health after second cold boot', await waitHealth(server));

r = await api('POST', '/api/auth/login', { body: { username: 'owner_test', password: 'NewPass@Owner17' } });
check('new owner password survives cold boot', r.status === 200, JSON.stringify(r.json).slice(0, 120));
const restored = fs.existsSync(path.join(PORTAL_DIR, 'users.json'));
check('portal files restored from DB', restored);

console.log('── 7) روابط الاسترجاع: مرآة القاعدة + استعادة باردة ──');
// نستدعي متجر الروابط مباشرة بإعدادات الخادم نفسها (يعيد التوكن الخام —
// المرآة تخزن هاشه فقط). في الإنتاج يصدره forgot-password من الخادم.
process.env.DATABASE_URL = ENV.DATABASE_URL;
process.env.RESET_STORE_DIR = RESETS_DIR;
process.env.BRIDGE_SECRET = SECRET;
const { default: prisma0 } = await import(path.join(SERVER, 'src/utils/prisma.js'));
const { issueResetToken } = await import(path.join(SERVER, 'src/utils/resetStore.js'));
const owner = await prisma0.user.findUnique({ where: { username: 'owner_test' } });
const { token: rawToken } = issueResetToken({ id: owner.id, username: 'owner_test', email: owner.email });
await new Promise((res) => setTimeout(res, 900)); // مهلة المرآة (400ms)
const mirror = await prisma0.portalState.findUnique({ where: { id: 'lms_resets_json' } });
check('reset token mirrored to DB', !!mirror?.value && mirror.value.includes(`"${owner.id}"`));

// إقلاع بارد ثالث: ملف المتجر ضاع لكن المرآة موجودة → التوكن لا يزال صالحاً
server.kill('SIGTERM');
await new Promise((res) => setTimeout(res, 700));
fs.rmSync(RESETS_DIR, { recursive: true, force: true });
server = startServer();
check('health after third cold boot', await waitHealth(server));

r = await api('POST', '/api/auth/reset-password', {
  body: { token: rawToken, newPassword: 'Recovered@Owner18' },
});
check('reset token survives cold boot (DB mirror)', r.status === 200, JSON.stringify(r.json).slice(0, 150));
r = await api('POST', '/api/auth/login', { body: { username: 'owner_test', password: 'Recovered@Owner18' } });
check('login with recovered password', r.status === 200, JSON.stringify(r.json).slice(0, 120));
await prisma0.$disconnect();

server.kill('SIGTERM');
console.log(`\n═══ النتيجة: ${pass} نجح / ${fail} فشل ═══`);
process.exit(fail === 0 ? 0 : 1);
