/**
 * apply-v108-client-patches.js — وصل شاشة مالية الأدمن في واجهة الإدارة
 * ============================================================
 * الاستخدام:
 *   node apply-v108-client-patches.js --client <client-src-dir>
 *   (الافتراضي: platform/client/src داخل الحزمة نفسها — للتحقق)
 *
 * ما يفعله:
 *   1) ينسخ FinanceAdmin.jsx + FinanceAdmins.jsx → <client>/components/
 *   2) ينسخ financeApi.js (المحدَّث) → <client>/lib/
 *   3) يرقّع <client>/pages/AdminDashboard.jsx:
 *        - يستورد FinanceAdmin + FinanceAdmins
 *        - يضيف تبويب «ماليتي» (للأدمن) وتبويب «مالية الأدمن» (للمالك)
 *        - يضيف فرعَي عرض لكل تبويب
 *
 * ملاحظة v108.2: إعدادات بوّابات الدفع للأدمن تنتقل إلى شاشة «ماليتي» (قسم خلف
 * canManageGateways يتحكّم به المالك عبر مفتاح في «مالية الأدمن»). بوابة المدفوعات
 * في AdminDashboard تبقى للمالك فقط (لا تُرقّع هنا).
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
function copy(rel) {
  const from = path.join(SRC, rel);
  const to = path.join(CLIENT, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  console.log(`  ✓ copied ${rel}`);
}
function patch(file, find, replace) {
  const content = read(file);
  if (!content.includes(find)) {
    throw new Error(`PATCH FAILED: anchor not found in ${file}.\n  Anchor: ${JSON.stringify(find.slice(0, 100))}...`);
  }
  if (content.split(find).length - 1 > 1) {
    throw new Error(`PATCH FAILED: anchor not unique in ${file} (${content.split(find).length - 1} hits).\n  Anchor: ${JSON.stringify(find.slice(0, 100))}...`);
  }
  write(file, content.replace(find, replace));
  console.log(`  ✓ patched ${path.basename(file)}`);
}

console.log(`\n▸ Applying v108 client patches to ${CLIENT}\n`);

// 1) نسخ الملفات الجديدة/المحدَّثة
copy('components/FinanceAdmin.jsx');
copy('components/FinanceAdmins.jsx');
copy('lib/financeApi.js');

// 2) رقع AdminDashboard.jsx
const AD = path.join(CLIENT, 'pages/AdminDashboard.jsx');

// 2a) الاستيراد
patch(AD,
  `import AccessCodesPanel from '../components/AccessCodesPanel'; // v61 — أكواد الوصول للمقررات المدفوعة`,
  `import AccessCodesPanel from '../components/AccessCodesPanel'; // v61 — أكواد الوصول للمقررات المدفوعة
import FinanceAdmin from '../components/FinanceAdmin'; // v108 — مالية الأدمن (نسبته/محفظته)
import FinanceAdmins from '../components/FinanceAdmins'; // v108 — إدارة مالية الأدمن (للمالك)`);

// 2b) تبويب «ماليتي» للأدمن (بعد تبويب المدفوعات)
patch(AD,
  `    { id: 'payments', icon: 'fa-credit-card', label: t('paymentSettings'), perm: 'view_payments', ownerOnly: false, ownerOnlyTab: false },`,
  `    { id: 'payments', icon: 'fa-credit-card', label: t('paymentSettings'), perm: 'view_payments', ownerOnly: false, ownerOnlyTab: false },
    // v108 — مالية الأدمن: نسبته + محفظته + طلب صرف (للأدمن فقط)
    ...(!isOwner ? [{ id: 'admin-finance', icon: 'fa-wallet', label: lang === 'ar' ? 'ماليتي' : 'My Finance' }] : []),`);

// 2c) تبويب «مالية الأدمن» للمالك (بعد تبويب الإيرادات)
patch(AD,
  `    ...(isOwner ? [{ id: 'revenue', icon: 'fa-chart-line', label: t('revenue') || 'Revenue' }] : []),`,
  `    ...(isOwner ? [{ id: 'revenue', icon: 'fa-chart-line', label: t('revenue') || 'Revenue' }] : []),
    // v108 — إدارة مالية الأدمن (للمالك): نسبهم ومحافظهم وطلبات صرفهم
    ...(isOwner ? [{ id: 'admins-finance', icon: 'fa-users-cog', label: lang === 'ar' ? 'مالية الأدمن' : 'Admins Finance' }] : []),`);

// 2d) فرعا العرض (قبل فرع إعدادات العمولة)
patch(AD,
  `        {/* ---- OWNER: Commission Settings ---- */}`,
  `        {/* ---- v108: ADMIN — My Finance ---- */}
        {!contentCourse && !userPage && tab === 'admin-finance' && !isOwner && (
          <FinanceAdmin />
        )}
        {/* ---- v108: OWNER — Admins Finance ---- */}
        {!contentCourse && !userPage && tab === 'admins-finance' && isOwner && (
          <FinanceAdmins />
        )}

        {/* ---- OWNER: Commission Settings ---- */}`);

console.log('\n▸ v108 client patches applied. The ADMIN sees a «ماليتي» tab (نسبته + بوّابتيه إن سمح المالك); the OWNER sees a «مالية الأدمن» tab.\n');
