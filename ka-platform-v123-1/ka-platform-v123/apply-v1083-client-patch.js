/**
 * apply-v1083-client-patch.js — إصلاح v108.3 للواجهة (فوق v108/v108.1/v108.2)
 * ============================================================
 * الاستخدام:
 *   node apply-v1083-client-patch.js --client <v04-client-src-dir>
 *
 * يفعل:
 *   1) ينسخ الملفات المحدَّثة: FinanceAdmin.jsx + FinanceAdmins.jsx + financeApi.js
 *      - FinanceAdmins: استبدال المفتاح العام بعمود «بوّابات الدفع» (تشكبوكس لكل أدمن)
 *      - financeApi: استبدال دوال المفتاح العام بـ adminSetGatewayEditing(id, enabled) لكل أدمن
 *      - FinanceAdmin: دون تغيير وظيفي (قسم البوّابات خلف me.canManageGateways — الآن من حقل المستخدم)
 *
 * v108.3 لا يلمس AdminDashboard.jsx (بوابة المدفوعات تبقى للمالك فقط كما في v108.2).
 * آمن لإعادة التشغيل.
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

console.log(`\n▸ v108.3 client patch → ${CLIENT}\n`);
copy('components/FinanceAdmin.jsx');
copy('components/FinanceAdmins.jsx');
copy('lib/financeApi.js');

console.log('\n▸ تم. أعد بناء الواجهة (npm run build). المالك يفعّل/يُعطّل بوّابات كل أدمن عبر تشكبوكس في جدول «مالية الأدمن».\n');
