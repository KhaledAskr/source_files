// v97 — اختبار منطق شجرة الصلاحيات الفرعية على الخادم (بدون قاعدة بيانات)
// يغطي: سلامة الكتالوج + دلالة permListHas + حدود المنح بالفرعيات
// + التسلسل/الدمج + التوافق الرجعي مع مفاتيح v93–v95 الرئيسية.
import {
  ALL_PERMISSIONS, ADMIN_PERM_TREE, ADMIN_SUBPERMS,
  TEACHER_PERMISSIONS, TEACHER_PERM_TREE, TEACHER_SUBPERMS, TEACHER_SUB_GRANT_MAP,
  TEACHER_PERM_GRANT_MAP,
  permListHas, validAdminKey,
  teacherPermsGrantableBy, serializeTeacherPermissions, mergeTeacherPermissions,
  requirePermission, requireTeacherPermission, requireStaffPerm,
} from '../src/middleware/auth.js';

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log('  ✓', name); } else { fail++; console.log('  ✗ FAIL:', name); } };

console.log('— سلامة الكتالوج —');
ok(ADMIN_PERM_TREE.length === 8, 'شجرة الأدمن: 8 مجموعات رئيسية');
ok(TEACHER_PERM_TREE.length === 6, 'شجرة المدرس: 6 مجموعات رئيسية');
ok(ADMIN_PERM_TREE.every((g) => ALL_PERMISSIONS.includes(g.key)), 'كل رئيسيات الأدمن ضمن ALL_PERMISSIONS (توافق v93–v95)');
ok(ADMIN_PERM_TREE.every((g) => g.subs.length >= 2), 'كل مجموعة أدمن لها فرعيات (2 على الأقل)');
ok(ADMIN_PERM_TREE.every((g) => g.subs.every((s) => `${g.key}/${s}`.length > 0)), 'صيغة الفرعيات رئيسي/فرعي');
ok(new Set(ADMIN_SUBPERMS).size === ADMIN_SUBPERMS.length, 'لا تكرار في مفاتيح فرعيات الأدمن');
ok(new Set(TEACHER_SUBPERMS).size === TEACHER_SUBPERMS.length, 'لا تكرار في مفاتيح فرعيات المدرس');
ok(Object.keys(TEACHER_SUB_GRANT_MAP).length === TEACHER_SUBPERMS.length, 'خريطة المقابلات الفرعية تغطي كل فرعيات المدرس');
ok(TEACHER_SUBPERMS.every((s) => s in TEACHER_SUB_GRANT_MAP), 'كل فرعية مدرس لها مدخل في خريطة المقابلات');
ok(TEACHER_SUBPERMS.every((s) => {
  const eq = TEACHER_SUB_GRANT_MAP[s];
  return eq === null || validAdminKey(eq);
}), 'كل مقابل فرعي إما صريح (فرعية أدمن صالحة) أو null (يُقاس بالمقابل الرئيسي)');
ok(TEACHER_SUBPERMS.every((s) => TEACHER_PERM_GRANT_MAP[s.split('/')[0]]), 'كل فرعية مدرس تحتها رئيسية لها مقابل رئيسي');

console.log('— permListHas (دلالة الفحص) —');
ok(permListHas(['manage_courses'], 'manage_courses'), 'الرئيسي بنفسه');
ok(permListHas(['manage_courses/tests_builder'], 'manage_courses'), 'الرئيسي بأي فرعية مفعّلة (الشاشة تبقى قابلة للوصول)');
ok(permListHas(['manage_courses'], 'manage_courses/tests_builder'), 'الفرعي بالمفتاح الرئيسي (الرئيسي يشمل فرعياته)');
ok(permListHas(['manage_courses/tests_builder'], 'manage_courses/tests_builder'), 'الفرعي بنفسه');
ok(!permListHas(['manage_courses/lessons_media'], 'manage_courses/tests_builder'), 'فرعي آخر لا يمنح فرعية مختلفة');
ok(permListHas(['*'], 'manage_students/add_students'), '* يمنح كل شيء');
ok(permListHas(['manage_students/students_trash'], 'manage_students/students_trash'), 'السلة كفرعي تُفحص بنفسها');
ok(!permListHas([], 'manage_teachers'), 'قائمة فارغة لا تمنح شيئاً');
ok(!permListHas(null, 'manage_teachers'), 'قائمة null لا تمنح شيئاً');
ok(!permListHas(['manage_teachers/add_teachers'], 'manage_students'), 'فرعية من مجموعة لا تفتح مجموعة أخرى');

console.log('— validAdminKey —');
ok(validAdminKey('manage_courses'), 'الرئيسية صالحة');
ok(validAdminKey('manage_courses/tests_builder'), 'الفرعية صالحة');
ok(!validAdminKey('hack_root'), 'المفتاح المجهول مرفوض');
ok(!validAdminKey('manage_courses/unknown_sub'), 'فرعية غير معروفة مرفوضة');

console.log('— teacherPermsGrantableBy (الفرض بالفرعيات) —');
const owner = { role: 'OWNER', permissions: ['*'] };
const adminFullParents = { role: 'ADMIN', permissions: ['manage_teachers', 'manage_students', 'manage_courses', 'manage_live', 'view_reports'] };
const adminPartialStudents = { role: 'ADMIN', permissions: ['manage_students/add_students', 'manage_students/import_students'] };
const adminOnlyTeachers = { role: 'ADMIN', permissions: ['manage_teachers'] };

const gOwner = teacherPermsGrantableBy(owner);
ok(gOwner.length === TEACHER_PERMISSIONS.length + TEACHER_SUBPERMS.length, 'المالك يمنح الشجرة كلها (رئيسيات + فرعيات)');
ok(gOwner.includes('teach_courses') && gOwner.includes('teach_courses/create'), 'المالك: رئيسية وفرعية معاً');

const gFull = teacherPermsGrantableBy(adminFullParents);
ok(gFull.includes('teach_courses') && gFull.includes('teach_students'), 'أدمن بمفاتيح v93 الرئيسية يمنح الرئيسيات (توافق رجعي كامل)');
ok(gFull.includes('teach_students/import'), 'أدمن كامل يمنح الفرعيات أيضاً');
ok(gFull.includes('teach_certificates/view'), 'أدمن يملك manage_courses كاملة يمنح فرعيات الشهادات (المقابل الرئيسي مكتمل)');

const gPartial = teacherPermsGrantableBy(adminPartialStudents);
ok(!gPartial.includes('teach_students'), 'أدمن جزئي (فرعيتا طلاب) لا يمنح الرئيسية teach_students');
ok(gPartial.includes('teach_students/add'), 'أدمن جزئي يمنح الفرعية المقابلة add');
ok(gPartial.includes('teach_students/import'), 'أدمن جزئي يمنح الفرعية المقابلة import');
ok(!gPartial.includes('teach_students/edit'), 'أدمن جزئي لا يمنح edit (لا مقابل عنده)');
ok(!gPartial.includes('teach_tests'), 'أدمن جزئي لا يمنح شيئاً من مجموعة لا يملكها');

const gTeachers = teacherPermsGrantableBy(adminOnlyTeachers);
ok(gTeachers.length === 0, 'أدمن بـ manage_teachers فقط لا يمنح شيئاً تدريسياً (لا مقابل)');

console.log('— serializeTeacherPermissions (قصّ بالفرعيات) —');
const s1 = JSON.parse(serializeTeacherPermissions(
  ['teach_students/add', 'teach_students/edit', 'hack_key'], adminPartialStudents,
));
ok(s1.length === 1 && s1[0] === 'teach_students/add', 'أدمن جزئي: الفرعية المقابلة تُخزَّن والبقية والمجهول تُسقط');
const s2 = JSON.parse(serializeTeacherPermissions(['teach_tests'], adminFullParents));
ok(s2.includes('teach_tests'), 'أدمن كامل يخزّن الرئيسية');
const s3 = serializeTeacherPermissions('not-array', owner);
ok(s3 === null, 'غير مصفوفة → null');
const s4 = JSON.parse(serializeTeacherPermissions([], owner));
ok(s4.length === 0, 'مصفوفة فارغة → [] (سحب صريح)');

console.log('— mergeTeacherPermissions (لا سحب صامت مع الفرعيات) —');
// مدرس منحه المالك فرعيتين خارج حدود الأدمن الجزئي + أدمن يضيف فرعيته المقابلة:
// مدرس منحه المالك فرعيتين: واحدة ضمن حدود الأدمن الجزئي (import — يملك
// مقابلها) وواحدة خارجه (trash — لا مقابل عنده). الأدمن يرسل اختياره (add فقط):
// ما ضمن حدوده يتبع الطلب (إسقاط import = سحب صريح)، وما خارجه يُحفَظ.
const m1 = JSON.parse(mergeTeacherPermissions(
  ['teach_students/add'],
  JSON.stringify(['teach_students/import', 'teach_students/trash']),
  adminPartialStudents,
));
ok(m1.includes('teach_students/trash'), 'فرعية المالك خارج حدود الأدمن تُحفَظ (لا سحب صامت)');
ok(m1.includes('teach_students/add'), 'اختيار الأدمن ضمن حدوده يُطبَّق');
ok(!m1.includes('teach_students/import'), 'الفرعية ضمن حدود الأدمن الغائبة عن طلبه تُسحب صراحةً (عقد v95 نفسه)');
ok(m1.length === 2, 'النتيجة = المحفوظة خارج الحدود + اختيار الأدمن');
// وإذا أبقى الأدمن الفرعية الضمنية في طلبه فتبقى:
const m1b = JSON.parse(mergeTeacherPermissions(
  ['teach_students/add', 'teach_students/import'],
  JSON.stringify(['teach_students/import', 'teach_students/trash']),
  adminPartialStudents,
));
ok(m1b.includes('teach_students/import') && m1b.includes('teach_students/add'), 'إبقاء الفرعية ضمن الحدود في الطلب يُبقيها');
const m2 = JSON.parse(mergeTeacherPermissions([], JSON.stringify(['teach_tests/build']), adminFullParents));
ok(m2.length === 0, 'أدمن كامل يفرّغ الحقل → سحب صريح لما ضمن حدوده');
const m3 = JSON.parse(mergeTeacherPermissions(['teach_tests/build'], JSON.stringify(['teach_tests']), adminPartialStudents));
ok(m3.includes('teach_tests') && m3.length === 1, 'رئيسية خارج حدود الأدمن (منحة المالك) تُحفَظ — والفرعية المطلوبة خارج حدوده تُسقط');
ok(mergeTeacherPermissions('x', JSON.stringify(['teach_tests']), owner) === null, 'غير مصفوفة → null');

console.log('— الحراس: requirePermission / requireTeacherPermission / requireStaffPerm (واعية للفرعيات) —');
const mk = () => {
  let called = false, status = 0;
  const res = { status(c) { status = c; return { json: () => {} }; }, json: () => {} };
  const next = () => { called = true; };
  return { res, next, get called() { return called; }, get status() { return status; } };
};
{
  const mw = requirePermission('manage_settings/smtp_email');
  const r = mk(); const req = { user: { role: 'ADMIN', permissions: ['manage_settings/smtp_email'] } };
  mw(req, r.res, r.next);
  ok(r.called, 'requirePermission: الفرعي بنفسه يمر');
  const r2 = mk(); const req2 = { user: { role: 'ADMIN', permissions: ['manage_settings'] } };
  mw(req2, r2.res, r2.next);
  ok(r2.called, 'requirePermission: الفرعي بالرئيسي يمر');
  const r3 = mk(); const req3 = { user: { role: 'ADMIN', permissions: ['view_reports/view_test_results'] } };
  mw(req3, r3.res, r3.next);
  ok(!r3.called && r3.status === 403, 'requirePermission: فرعية من مجموعة أخرى → 403');
  const r4 = mk(); const req4 = { user: { role: 'ADMIN', permissions: ['manage_settings/general_settings'] } };
  mw(req4, r4.res, r4.next);
  ok(!r4.called && r4.status === 403, 'requirePermission: فرعية شقيقة لا تفتح فرعية أخرى (الفرض الفرعي يعض)');
}
{
  const mw = requireTeacherPermission('teach_tests/build');
  const r = mk(); const req = { user: { role: 'TEACHER', permissions: ['teach_tests'] } };
  mw(req, r.res, r.next);
  ok(r.called, 'requireTeacherPermission: الفرعي بالرئيسي يمر');
  const r2 = mk(); const req2 = { user: { role: 'TEACHER', permissions: ['teach_tests/results'] } };
  mw(req2, r2.res, r2.next);
  ok(!r2.called && r2.status === 403, 'requireTeacherPermission: فرعية أخرى لا تفتح بناء الاختبارات');
}
{
  const mw = requireStaffPerm('teach_courses/lessons_media', 'manage_courses/lessons_media');
  const rT = mk(); const reqT = { user: { role: 'TEACHER', permissions: ['teach_courses/lessons_media'] } };
  mw(reqT, rT.res, rT.next);
  ok(rT.called, 'requireStaffPerm: معلم بفرعية الوسائط يمر');
  const rA = mk(); const reqA = { user: { role: 'ADMIN', permissions: ['manage_courses/tests_builder'] } };
  mw(reqA, rA.res, rA.next);
  ok(!rA.called && rA.status === 403, 'requireStaffPerm: أدمن بفرعية أخرى → 403 (الفرض الفرعي يعض)');
  const rO = mk(); const reqO = { user: { role: 'OWNER' } };
  mw(reqO, rO.res, rO.next);
  ok(rO.called, 'requireStaffPerm: المالك يمر دائماً');
}

console.log(`\nالنتيجة: نجاح ${pass} — فشل ${fail}`);
if (fail > 0) process.exit(1);
console.log('حارس v97 سليم');
