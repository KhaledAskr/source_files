/**
 * apply-v1082-client-patch.js — إصلاح v108.2 للواجهة (فوق v108 / v108.1)
 * ============================================================
 * الاستخدام:
 *   node apply-v1082-client-patch.js --client <v04-client-src-dir>
 *
 * يفعل:
 *   1) ينسخ الملفات المحدَّثة: FinanceAdmin.jsx + FinanceAdmins.jsx + financeApi.js
 *      - FinanceAdmin: قسم «بوّابات الدفع الخاصة بي» خلف me.canManageGateways
 *      - FinanceAdmins: مفتاح المالك لإظهار/إخفاء بوّابات الأدمن
 *      - financeApi: دوال getGateways/updateGateway + مفتاح المالك
 *   2) يُعيد حجب بوابة المدفوعات في AdminDashboard.jsx (إن كانت أُظهرت للأدمن في v108.1)
 *      → البوّابات للأدمن تنتقل إلى شاشة «ماليتي»، وتبويب المدفوعات يعرض سجل المدفوعات فقط.
 *
 * آمن لإعادة التشغيل (idempotent).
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

function read(p) { return fs.readFileSync(p, 'utf8'); }
function copy(rel) {
  const from = path.join(SRC, rel);
  const to = path.join(CLIENT, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  console.log(`  ✓ copied ${rel}`);
}

console.log(`\n▸ v108.2 client patch → ${CLIENT}\n`);

// 1) نسخ الملفات المحدَّثة
copy('components/FinanceAdmin.jsx');
copy('components/FinanceAdmins.jsx');
copy('lib/financeApi.js');

// 2) إعادة حجب بوابة المدفوعات (إن كانت أُظهرت للأدمن في v108.1)
const AD = path.join(CLIENT, 'pages/AdminDashboard.jsx');
if (!fs.existsSync(AD)) {
  console.log(`  ⚠ AdminDashboard.jsx غير موجود في ${AD} — تخطّيت رقعة البوابة.`);
} else {
  const content = read(AD);
  const v1081Anchor = `            {/* Payment Gateways Configuration — OWNER + ADMIN (v108.1: الأدمن يدير بوّابته الخاصة) */}\n            {(`;
  const v1082Target = `            {/* Payment Gateways Configuration — OWNER only (v108.2: الأدمن يرى بوّابتيه في «ماليتي» إن سمح المالك) */}\n            {isOwner && (`;
  if (content.includes('OWNER only (v108.2')) {
    console.log('  ✓ بوابة المدفوعات محجوبة سلفًا (v108.2) — تخطّيت.');
  } else if (content.includes(v1081Anchor)) {
    fs.writeFileSync(AD, content.replace(v1081Anchor, v1082Target));
    console.log('  ✓ أُعيد حجب بوابة المدفوعات → للمالك فقط (الأدمن يرى بوّابتيه في «ماليتي»).');
  } else {
    // ربما بقيت على حالة v04 الأصلية (OWNER only) — لا شيء لفعله
    console.log('  ℹ بوابة المدفوعات في حالتها الأصلية (OWNER only) — لا تغيير مطلوب.');
  }
}

console.log('\n▸ تم. أعد بناء الواجهة (npm run build). الأدمن: نسبته في «ماليتي» + بوّابتيه إن فعّلها المالك. المالك: مفتاح في «مالية الأدمن».\n');
