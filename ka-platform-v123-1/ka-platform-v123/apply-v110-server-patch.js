/**
 * apply-v110-server-patch.js — إصلاح v110 للخادم (تفعيل المقرر بكود OTP — النموذج أ)
 * ============================================================
 * الاستخدام:
 *   node apply-v110-server-patch.js --server <v04-server-src-dir>
 *
 * ينسخ الملفات المحدَّثة:
 *   - routes/activation.js : مولّد OTP مدمج (6 خانات crypto) — يصلح الاعتماد المفقود على utils/access.js
 *   - routes/payments.js   : تأجيل التسجيل حتى استبدال OTP + نقطة redeem-access-code + resend-access-code
 *   - utils/delivery.js    : صياغة رسالة النموذج أ (الدفع ← OTP ← تفعيل)
 *
 * لا تغيير في المخطط — db push غير مطلوب. آمن لإعادة التشغيل.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, 'platform/server/src');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[++i];
}
const SERVER = args.server || SRC;

function copy(rel) {
  const from = path.join(SRC, rel);
  const to = path.join(SERVER, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  console.log(`  ✓ copied ${rel}`);
}

console.log(`\n▸ v110 server patch → ${SERVER}\n`);
copy('routes/activation.js');
copy('routes/payments.js');
copy('utils/delivery.js');

console.log('\n▸ تم. أعد تشغيل الخادم. لا db push مطلوب (لا تغيير في المخطط).');
console.log('  إن كان utils/access.js لديك يصدّر generateAccessCode مستخدمًا في مكان آخر (مثل مسار accessCodes الإداري)، فلا تؤثر v110 عليه — activation.js أصبح مستقلًا بمولّده المدمج.\n');
