/**
 * apply-v110-client-patch.js — إصلاح v110 للواجهة (تفعيل المقرر بكود OTP)
 * ============================================================
 * الاستخدام:
 *   node apply-v110-client-patch.js --client <v04-client-src-dir>
 *
 * ينسخ الملفات:
 *   - lib/financeApi.js            : دوال redeemAccessCode(code) + resendAccessCode(courseId)
 *   - components/ActivateCourse.jsx (جديد): مكوّن إدخال OTP (6 خانات) + إعادة الإرسال — جاهز للدمج في صفحة تفعيل المقرر
 *
 * آمن لإعادة التشغيل فوق v109.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, 'platform/client/src');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[++i];
}
const CLIENT = args.client || SRC;

function copy(rel) {
  const from = path.join(SRC, rel);
  const to = path.join(CLIENT, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  console.log(`  ✓ copied ${rel}`);
}

console.log(`\n▸ v110 client patch → ${CLIENT}\n`);
copy('lib/financeApi.js');
copy('components/ActivateCourse.jsx'); // ملف جديد

console.log('\n▸ تم. ادمج <ActivateCourse courseId courseTitle onActivated/> في صفحة تفعيل المقرر (انظر دليل v110). npm run build.\n');
