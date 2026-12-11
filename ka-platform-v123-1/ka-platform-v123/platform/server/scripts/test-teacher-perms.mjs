// v93 — اختبار منطق صلاحيات المدرس على الخادم (بدون قاعدة بيانات)
import {
  TEACHER_PERMISSIONS, TEACHER_PERM_GRANT_MAP,
  teacherPermsGrantableBy, serializeTeacherPermissions, mergeTeacherPermissions, requireTeacherPermission,
} from '../src/middleware/auth.js';

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log('  ✓', name); } else { fail++; console.log('  ✗ FAIL:', name); } };

const owner = { role: 'OWNER', permissions: TEACHER_PERMISSIONS };
const adminFull = { role: 'ADMIN', permissions: ['manage_teachers', 'manage_students', 'manage_courses', 'manage_live', 'view_reports'] };
const adminNoCourses = { role: 'ADMIN', permissions: ['manage_teachers', 'manage_students'] };
const adminEmpty = { role: 'ADMIN', permissions: [] };
const adminNull = { role: 'ADMIN', permissions: null };

console.log('— teacherPermsGrantableBy —');
const gOwner = teacherPermsGrantableBy(owner);
// v97 — المانح يعيد الرئيسيات + الفرعيات (24 مفتاحاً): نتحقق أن كل الرئيسيات الست مضمّنة
ok(TEACHER_PERMISSIONS.every((p) => gOwner.includes(p)), 'OWNER grants all 6 (+ sub-keys since v97)');
const gAdminFull = teacherPermsGrantableBy(adminFull);
ok(TEACHER_PERMISSIONS.every((p) => gAdminFull.includes(p)), 'ADMIN full set grants all 6 (+ sub-keys since v97)');
ok(!teacherPermsGrantableBy(adminNoCourses).includes('teach_courses'), 'ADMIN بدون manage_courses لا يمنح teach_courses');
ok(!teacherPermsGrantableBy(adminNoCourses).includes('teach_live'), 'ADMIN بدون manage_live لا يمنح teach_live');
ok(teacherPermsGrantableBy(adminNoCourses).includes('teach_students'), 'ADMIN مع manage_students يمنح teach_students');
ok(teacherPermsGrantableBy(adminEmpty).length === 0, 'ADMIN بلا صلاحيات لا يمنح شيئاً');
ok(teacherPermsGrantableBy(adminNull).length === 0, 'ADMIN صلاحياته null لا يمنح شيئاً');

console.log('— serializeTeacherPermissions —');
const s1 = JSON.parse(serializeTeacherPermissions(['teach_courses', 'teach_live', 'hack_admin', 'teach_courses'], adminNoCourses));
ok(JSON.stringify(s1) === '[]', 'قصّ كامل: أدمن بلا مقابلات → [] (حتى المحاولات الخبيثة تُسقط)');
const s2 = JSON.parse(serializeTeacherPermissions(['teach_courses', 'teach_students', 'hack'], adminFull));
ok(s2.includes('teach_courses') && s2.includes('teach_students') && !s2.includes('hack'), 'قصّ على حدود أدمن كامل + إسقاط المفاتيح المجهولة');
const s3 = JSON.parse(serializeTeacherPermissions(['teach_live', 'teach_students'], owner));
ok(s3.length === 2, 'OWNER يخزّن ما اختاره');
ok(serializeTeacherPermissions('not-array', adminFull) === null, 'غير مصفوفة → null (يتجاهل الحقل)');
ok(serializeTeacherPermissions([], adminFull) === '[]', 'مصفوفة فارغة صريحة → "[]" (سحب كل الصلاحيات)');

console.log('— mergeTeacherPermissions (v95 — لا سحب صامت عند التعديل) —');
// أدمن بلا manage_live يعدّل مدرساً منحَه المالك teach_live + teach_students:
// المقابل الخارج عن حدوده يُحفَظ، واختياره المقابل يُطبَّق.
const m1 = JSON.parse(mergeTeacherPermissions(
  ['teach_students'], // ما اختاره الأدمن (النافذة غير قابلة للمنح عنده فسقطت لو أرسلت)
  JSON.stringify(['teach_live', 'teach_students']), // المخزَّن (منحة المالك)
  adminNoCourses, // صلاحياته: manage_teachers + manage_students فقط
));
ok(m1.includes('teach_live'), 'الأدمن المحدود يعدّل → صلاحية المالك خارج حدوده تُحفَظ (لا سحب صامت)');
ok(m1.includes('teach_students') && !m1.includes('teach_courses'), 'اختيار الأدمن المقابل يُطبَّق وما فوق حدوده يُسقَط');
const m2 = JSON.parse(mergeTeacherPermissions(['teach_courses'], JSON.stringify(['teach_live']), owner));
ok(!m2.includes('teach_live') && m2.includes('teach_courses'), 'المالك حدودُه كل شيء → اختياره يُطبَّق كما هو (يسحب بحرية)');
const m3 = JSON.parse(mergeTeacherPermissions([], JSON.stringify(['teach_live', 'teach_tests']), adminFull));
ok(m3.length === 0, 'المصفوفة الفارغة من أدمن كامل → سحب كل شيء (كلاهما ضمن حدوده فالقصد صريح يبقى صريحاً)');
ok(mergeTeacherPermissions('not-array', JSON.stringify(['teach_live']), adminFull) === null, 'غير مصفوفة → null (تجاهل الحقل كما في العقد)');
const m4 = JSON.parse(mergeTeacherPermissions(['teach_live'], JSON.stringify(['teach_live']), adminNoCourses));
ok(m4.includes('teach_live') && m4.length === 1, 'طلب صلاحية خارج حدود الأدمن + موجودة مسبقاً → تُحفَظ ولا تُضاف مرتين');
const m5 = JSON.parse(mergeTeacherPermissions(['teach_students'], null, adminNoCourses));
ok(m5.includes('teach_students') && m5.length === 1, 'مدرس بلا مخزَّن (null) → ما اختاره الأدمن فقط (المقابل)');

console.log('— requireTeacherPermission —');
const mk = () => {
  let called = false, status = 0;
  const res = { status(c) { status = c; return { json: () => {} }; }, json: () => {} };
  const next = () => { called = true; };
  return { res, next, get called() { return called; }, get status() { return status; } };
};

let mw = requireTeacherPermission('teach_tests');
let t = mk(); mw({ user: { role: 'OWNER' } }, t.res, t.next);
ok(t.called, 'OWNER يمر دائماً');
t = mk(); mw({ user: { role: 'ADMIN', permissions: [] } }, t.res, t.next);
ok(t.called, 'ADMIN يمر دائماً (حرس المدرس لا يقيد الإدارة)');
t = mk(); mw({ user: { role: 'TEACHER', permissions: ['teach_tests'] } }, t.res, t.next);
ok(t.called, 'TEACHER بصلاحية مطابقة يمر');
t = mk(); mw({ user: { role: 'TEACHER', permissions: ['teach_live'] } }, t.res, t.next);
ok(!t.called && t.status === 403, 'TEACHER بلا صلاحية مطابقة → 403');
t = mk(); mw({ user: { role: 'TEACHER', permissions: [] } }, t.res, t.next);
ok(!t.called && t.status === 403, 'TEACHER بمصفوفة فارغة صريحة → 403 (قصد واضح)');
t = mk(); mw({ user: { role: 'STUDENT', permissions: ['teach_tests'] } }, t.res, t.next);
ok(!t.called && t.status === 403, 'STUDENT → 403 دائماً');

console.log(`\nالنتيجة: ${pass} نجح / ${fail} فشل`);
process.exit(fail ? 1 : 0);
