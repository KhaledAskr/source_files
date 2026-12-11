/**
 * فحص انحدار مركز — حارس عدم التهيئة يعمل مع مسار السحب الجديد (v16)
 * ==================================================================
 * سيناريو: users.json يحتوي مالك bootstrap غير مُهيأ (كما في النشر الجديد
 * على إنفينيتيفري قبل «تهيئة النظام») والقاعدة فارغة.
 * المطلوب: دخول المنصة ببيانات bootstrap → 403 «System not initialized»
 * حتى مع مرور الطلب على hydratePortalState (الذي يجب ألا يستبدل الملف
 * المحلي بلا نسخة مهيأة في القاعدة).
 */
import { execSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SERVER = path.join(ROOT, 'platform/server');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-guard-'));
const DB_FILE = path.join(TMP, 'guard.db');
const PORTAL_DIR = path.join(TMP, 'portal');
const PORT = 4401;

fs.mkdirSync(PORTAL_DIR, { recursive: true });
// مالك bootstrap غير مهيأ (يُنشأ من ensureOwner عند أول تشغيل للبوابة —
// كلمة المرور المعروفة في المستودع لكن initialized=false يمنع الدخول)
const bcrypt = (await import(path.join(SERVER, 'node_modules/bcryptjs/index.js'))).default;
const bootstrapUsers = JSON.stringify({
  owner: {
    password: bcrypt.hashSync(process.env.TEST_OWNER_PW || 'Test@Only26!', 10),
    role: 'admin',
    name: 'مالك البوابة',
    email: 'owner@ka-portal.local',
    plan: 'paid',
    api_key: 'spc_owner_bootstrap',
    created: '2026-01-01 00:00:00',
    initialized: false, // ← غير مهيأ
  },
}, null, 2);
fs.writeFileSync(path.join(PORTAL_DIR, 'users.json'), bootstrapUsers);

const ENV = {
  ...process.env,
  DATABASE_URL: `file:${DB_FILE}`,
  PORTAL_DATA_DIR: PORTAL_DIR,
  RESET_STORE_DIR: path.join(TMP, 'resets'),
  JWT_ACCESS_SECRET: 't-a', JWT_REFRESH_SECRET: 't-r',
  NODE_ENV: 'test', PORT: String(PORT),
};

execSync('npx prisma db push --skip-generate', { cwd: SERVER, env: ENV, stdio: 'ignore' });

const server = spawn('node', ['src/index.js'], { cwd: SERVER, env: ENV, stdio: 'ignore' });
const BASE = `http://127.0.0.1:${PORT}`;
let up = false;
for (let i = 0; i < 80 && !up; i++) {
  try { up = (await fetch(`${BASE}/health`)).ok; } catch { await new Promise((r) => setTimeout(r, 250)); }
}

let pass = 0, fail = 0;
const check = (n, ok, e = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${n} ${ok ? '' : e}`); };

check('server up', up);
const r = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'owner', password: process.env.TEST_OWNER_PW || 'Test@Only26!' }),
});
check('bootstrap (uninitialized) login → 403', r.status === 403, String(r.status));
const j = await r.json().catch(() => ({}));
check('message demands initialization', /initializ|تهيئة/i.test(j.error || ''), j.error);

// الملف المحلي لم يُستبدل بنسخة القاعدة (لا نسخة أصلاً)
check('local users.json untouched', fs.readFileSync(path.join(PORTAL_DIR, 'users.json'), 'utf8') === bootstrapUsers);

server.kill('SIGTERM');
console.log(`\n═══ ${pass} نجح / ${fail} فشل ═══`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
