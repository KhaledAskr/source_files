/**
 * محاكاة تنفيذ Vercel Lambda — اختبار api/index.js كما يفعل جسر @vercel/node
 * ==========================================================================
 * يلفّ معالج api/index.js داخل http.createServer حقيقي (نفس ما يفعله الجسر
 * على Vercel)، ويطابق بيئة Lambda: VERCEL=1، القرص للقراءة فقط ما عدا /tmp،
 * ملفات البوابة معدومة عند الإقلاع ثم تُستعاد من القاعدة.
 * الهدف: إثبات أن نقطة الدخول تعمل — استيرادات صحيحة، تهيئة مرة واحدة،
 * استعادة الرفّة، ودخول المالك الموحد من الحالة المدفوعة.
 */
import { execSync, spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SERVER = path.join(ROOT, 'platform/server');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-lambda-'));
const DB_FILE = path.join(TMP, 'lambda.db');
const PORT = 4402;
const SECRET = 'lambda-bridge-' + crypto.randomBytes(6).toString('hex');

const ENV = {
  ...process.env,
  VERCEL: '1',
  DATABASE_URL: `file:${DB_FILE}`,
  PORTAL_DATA_DIR: path.join(TMP, 'portal'),
  RESET_STORE_DIR: path.join(TMP, 'resets'),
  BRIDGE_SECRET: SECRET,
  JWT_ACCESS_SECRET: 't-a', JWT_REFRESH_SECRET: 't-r',
  NODE_ENV: 'test', PORT: String(PORT),
};

execSync('npx prisma db push --skip-generate', { cwd: SERVER, env: ENV, stdio: 'ignore' });
fs.rmSync(ENV.PORTAL_DATA_DIR, { recursive: true, force: true });
fs.rmSync(ENV.RESET_STORE_DIR, { recursive: true, force: true });

// ⚠ المعالج يُستورد داخل هذه العملية — يجب أن تحمل متغيرات Lambda نفسها
// قبل أي استيراد (وإلا اشتغل start() بالمنفذ وتفرّقت الأسرار)
Object.assign(process.env, ENV);

let pass = 0, fail = 0;
const check = (n, ok, e = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${n} ${ok ? '' : e}`); };

// جسر مطابق لما يفعله Vercel: خادم http حقيقي يمرر req/res للمعالج
const mod = await import(path.join(ROOT, 'api/index.js'));
const httpServer = http.createServer((req, res) => mod.default(req, res));
await new Promise((res) => httpServer.listen(PORT, res));

let up = false;
for (let i = 0; i < 100 && !up; i++) {
  try { up = (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { await new Promise((r) => setTimeout(r, 300)); }
}
check('health via serverless handler', up);

// محاكاة دفع البوابة (بعد تهيئة المالك على إنفينيتيفري)
const bcrypt = (await import(path.join(SERVER, 'node_modules/bcryptjs/index.js'))).default;
const users = JSON.stringify({
  portal_owner: {
    password: bcrypt.hashSync('Lambda@Pass26', 10),
    role: 'admin', name: 'مالك لامدا', email: 'o@x.local', plan: 'paid',
    api_key: 'spc_owner_lambda', created: '2026-01-01 00:00:00', initialized: true,
  },
}, null, 2);
const body = JSON.stringify({ users });
const push = await fetch(`http://127.0.0.1:${PORT}/api/internal/portal-state`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-KA-Signature': crypto.createHmac('sha256', SECRET).update(body).digest('hex') },
  body,
});
check('portal push accepted via lambda', push.status === 200, String(push.status));

// دخول المالك الموحد — يتطلب hydrate داخل مسار الدخول
const login = await fetch(`http://127.0.0.1:${PORT}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'portal_owner', password: 'Lambda@Pass26' }),
});
check('master login via lambda (hydrate path)', login.status === 200, JSON.stringify(await login.json().catch(() => ({}))).slice(0, 100));

// الملفات استُعيدت إلى /tmp كما ضبطها المدخل
check('portal files hydrated into /tmp', fs.existsSync(path.join(ENV.PORTAL_DATA_DIR, 'users.json')));

// SPA واجهة؟ على Vercel ثابتة منفصلة — تأكد أن /api 404 أنيق خارج المسارات
const nf = await fetch(`http://127.0.0.1:${PORT}/api/definitely-not-a-route`);
check('unknown API route → 404 JSON', nf.status === 404, String(nf.status));

httpServer.close();
console.log(`\n═══ ${pass} نجح / ${fail} فشل ═══`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
