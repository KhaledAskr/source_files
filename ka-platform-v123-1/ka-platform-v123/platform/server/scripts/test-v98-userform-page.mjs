#!/usr/bin/env node
// test-v98-userform-page.mjs — حارس v98: مربع حوار الأدمن/المدرس/الطالب
// استُبدل بصفحة كاملة (UserFormPage) — طلب المالك: «أن يستبدل مربع الحوار
// هذا بأن يكون صفحة كاملة أو يكون ملأ الصفحة مثله مثل عرض المقررات أو عرض
// الطلاب». هذا الحارس يفشل إن عاد مربع الحوار أو انكسر التحويل:
//   1) الفتوحات الست كلها تفتح الصفحة (setUserPage) لا مربع الحوار
//   2) مربعا الحوار القديمان محذوفان فعلاً (لا أي أثر لهما)
//   3) كل تبويبات اللوحة محمية بـ !userPage (الصفحة تطغى مثل contentCourse)
//   4) صفحة UserFormPage موجودة وتُستخدم مرة واحدة، والطالب بلا بطاقة صلاحيات
//   5) أشجار الصلاحيات v97 منقولة كاملة (ADMIN_TREE/TEACHER_TREE بفرعياتها)
//   6) مربع حوار المقررات (addCourse/editCourse) يبقى كما هو — خارج طلب المالك
//   7) مفاتيح الترجمة الجديدة موجودة بالعربية والإنجليزية
//   8) عقود سابقة تبقى: FIX (v96) + حراس v97 (indeterminate/limit toggles)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(join(here, '..', '..', ...p), 'utf8');

let fails = 0;
const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fails++; };

const admin = read('client', 'src', 'pages', 'AdminDashboard.jsx');
const ufp = read('client', 'src', 'components', 'UserFormPage.jsx');
const tr = read('client', 'src', 'data', 'translations.js');

// 1) الفتوحات الست تفتح الصفحة الكاملة
ok(admin.match(/setUserPage\(\{ type: 'addAdmin'/g)?.length === 1, 'openAddA → setUserPage');
ok(admin.match(/setUserPage\(\{ type: 'editAdmin'/g)?.length === 1, 'openEditA → setUserPage');
ok(admin.match(/setUserPage\(\{ type: 'addTeacher'/g)?.length === 1, 'openAddT → setUserPage');
ok(admin.match(/setUserPage\(\{ type: 'editTeacher'/g)?.length === 1, 'openEditT → setUserPage');
ok(admin.match(/setUserPage\(\{ type: 'addStudent'/g)?.length === 1, 'openAddS → setUserPage');
ok(admin.match(/setUserPage\(\{ type: 'editStudent'/g)?.length === 1, 'openEditS → setUserPage');
ok(!admin.includes("setModal({ open: true, type: 'addAdmin'"), 'لا فتح مربع حوار أدمن');
ok(!admin.includes("setModal({ open: true, type: 'editAdmin'"), 'لا فتح مربع حوار تعديل أدمن');
ok(!admin.includes("setModal({ open: true, type: 'addTeacher'"), 'لا فتح مربع حوار مدرس');
ok(!admin.includes("setModal({ open: true, type: 'addStudent'"), 'لا فتح مربع حوار طالب');

// 2) مربعا الحوار القديمان محذوفان
ok(!admin.includes("modal.type.includes('Teacher')"), 'لا أثر لمربع المدرس/الطالب');
ok(!admin.includes("modal.type.includes('Student')"), 'لا أثر لمربع الطالب');
ok(!admin.includes("modal.type === 'addAdmin'") && !admin.includes("modal.type === 'editAdmin'"), 'لا أثر لمربع الأدمن');

// 3) كل التبويبات محمية بـ !userPage
const tabConds = admin.match(/\{!contentCourse && tab === /g)?.length || 0;
const guarded = admin.match(/\{!contentCourse && !userPage && tab === /g)?.length || 0;
ok(tabConds === 0, `لا تبويباً بلا حماية !userPage (وُجد ${tabConds})`);
ok(guarded >= 14, `التبويبات المحمية ${guarded} ≥ 14`);
ok(admin.includes('{!contentCourse && userPage && ('), 'كتلة الصفحة الكاملة تطغى مثل contentCourse');
ok(admin.includes('window.scrollTo({ top: 0 })'), 'فتح الصفحة يعود لأعلى الشاشة');
ok(admin.includes('setUserPage(null); setTab(id)'), 'تبديل التبويب يغلق الصفحة');

// 4) مكوّن الصفحة الكاملة
ok(admin.match(/<UserFormPage/g)?.length === 1, 'UserFormPage مستخدم مرة واحدة');
ok(ufp.includes("export default function UserFormPage"), 'تعريف مكوّن UserFormPage موجود');
ok(ufp.includes("t('backToDashboard')") && ufp.includes('fa-arrow-right'), 'زر العودة بنمط عرض المقررات');
ok(ufp.includes('formSectionBasic'), 'بطاقة البيانات الأساسية');
ok(ufp.includes("type.includes('Student')") && ufp.includes('!isStudent'), 'الطالب بلا بطاقة صلاحيات وتخطيط عمود واحد');
ok(ufp.includes("t('passwordResetHint')"), 'تلميح كلمة المرور عند التعديل محفوظ');
ok(ufp.includes('required={!type.includes'), 'nameEn إلزامية للمدرس/الطالب فقط (كما كان)');
ok(ufp.includes('export const COLORS'), 'منتقي الألوان منتقل مع الصفحة');

// 5) أشجار الصلاحيات v97 منقولة كاملة إلى أقسام الصفحة
ok(admin.includes('const adminPermsSection'), 'قسم صلاحيات الأدمن للصفحة');
ok(admin.includes('const teacherPermsSection'), 'قسم صلاحيات المدرس للصفحة');
ok(admin.includes('ADMIN_TREE.map(group =>') && admin.includes('TEACHER_TREE.map(group =>'), 'الشجرتان تُبنيان داخل القسمين');
ok(admin.match(/togglePermSub\(group\.key, sk\)/g)?.length === 1, 'تبديل فرعية الأدمن موجود');
ok(admin.match(/toggleTeacherPermSub\(group\.key, sk\)/g)?.length === 1, 'تبديل فرعية المدرس موجود');
ok(admin.match(/el\.indeterminate = someOn && !allOn/g)?.length === 2, 'مربعا الرئيسية ثلاثيا الحالة (2)');
ok(admin.includes('teacherPermsHint') && admin.includes('adminScopeHint'), 'تلميحا المنح محفوظان');
ok(admin.includes("t('teacherPermNotGrantable')"), 'قفل الفرعيات خارج حدود المنح محفوظ');

// 6) مربع المقررات يبقى كما هو
ok(admin.includes("modal.type.includes('Course')"), 'مربع حوار المقررات باقٍ (خارج طلب المالك)');
ok(admin.includes('handleSaveCourse'), 'معالج حفظ المقرر باقٍ');

// 7) الترجمات الجديدة بالعربية والإنجليزية
for (const k of ['formSectionBasic', 'formPageAddHint', 'formPageEditHint']) {
  const n = tr.match(new RegExp(`${k}:`, 'g'))?.length || 0;
  ok(n >= 2, `مفتاح الترجمة ${k} موجود (عربي+إنجليزي: ${n})`);
}

// 8) العقود السابقة
ok(admin.includes('FIX (v96)'), 'حارس v96 (TDZ) باقٍ');
ok(admin.includes('const permListHas') && admin.includes('const fullyHolds'), 'حارسا v97 المنطقيان باقيان');

if (fails) { console.log(`فشل حارس v98 (${fails})`); process.exit(1); }
console.log('حارس v98 سليم — الصفحة الكاملة مستبدلة بمربع الحوار بلا أي فقد');
