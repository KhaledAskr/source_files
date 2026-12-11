/**
 * apply-v1081-client-patch.js — إصلاح v108.1 للواجهة (لمن طبّق v108 بالفعل)
 * ============================================================
 * الاستخدام:
 *   node apply-v1081-client-patch.js --client <v04-client-src-dir>
 *
 * يفعل شيئين فقط (فوق v108 المطبّق):
 *   1) ينسخ FinanceAdmin.jsx المُحدَّث (تحميل بطلب واحد بدل 3 متوازية) → <client>/components/
 *   2) يرقّع AdminDashboard.jsx: يُظهر إعدادات البوّابات للأدمن
 *      (كانت محجوبة بـ {isOwner && (} رغم أن الخادم يدعمها).
 *
 * ملاحظة: هذا السكربت آمن لإعادة التشغيل (idempotent) — يتخطّى الرقعة إن كانت مطبّقة.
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
function write(p, c) { fs.writeFileSync(p, c); }

console.log(`\n▸ v108.1 client patch → ${CLIENT}\n`);

// 1) نسخ FinanceAdmin.jsx المُحدَّث
const fromFA = path.join(SRC, 'components/FinanceAdmin.jsx');
const toFA = path.join(CLIENT, 'components/FinanceAdmin.jsx');
fs.mkdirSync(path.dirname(toFA), { recursive: true });
fs.copyFileSync(fromFA, toFA);
console.log('  ✓ copied components/FinanceAdmin.jsx (single-call load)');

// 2) رقعة بوابة المدفوعات (آمنة لإعادة التشغيل)
const AD = path.join(CLIENT, 'pages/AdminDashboard.jsx');
const find = `            {/* Payment Gateways Configuration — OWNER only */}\n            {isOwner && (`;
const replace = `            {/* Payment Gateways Configuration — OWNER + ADMIN (v108.1: الأدمن يدير بوّابته الخاصة) */}\n            {(`;

if (!fs.existsSync(AD)) {
  console.log(`  ⚠ AdminDashboard.jsx غير موجود في ${AD} — تخطّيت رقعة البوابة.`);
} else {
  const content = read(AD);
  if (content.includes('OWNER + ADMIN (v108.1')) {
    console.log('  ✓ رقعة البوابة مطبّقة سلفًا — تخطّيت.');
  } else if (!content.includes(find)) {
    console.log('  ⚠ لم أجد مرساة «Payment Gateways Configuration — OWNER only». قد تكون مُعدّلة؛ تحقّق يدويًا.');
  } else {
    write(AD, content.replace(find, replace));
    console.log('  ✓ patched AdminDashboard.jsx — البوّابات تظهر للأدمن الآن');
  }
}

console.log('\n▸ تم. أعد بناء الواجهة (npm run build) ليأخذ الأدمن يرى بوّابتيه وشاشة «ماليتي» بلا استنزاف اتصالات.\n');
