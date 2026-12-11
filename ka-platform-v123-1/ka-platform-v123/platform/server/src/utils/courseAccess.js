import prisma from './prisma.js';

/**
 * v4.5 — قواعد وصول محتوى المقرر (مشتركة بين راوتر المواد والدروس والرفع السحابي)
 *
 *   - الرفع/الإدارة: مالك المنصة (OWNER)، أدمن يملك نطاق إدارة هذا المقرر،
 *     المعلم الأساسي (Course.teacherId)، أو معلم مشارك (CourseTeacher).
 *   - العرض/التحميل: الطاقم أعلاه + الطلاب المسجلون في مقرر منشور.
 *
 * ملاحظة توافق: الأدمن في هذه النسخة له مصفوفة permissions على User،
 * والصلاحية الواسعة manage_courses تفتح إدارة كل المقررات (كما في courses.js).
 */

/**
 * هل يملك هذا المستخدم (OWNER/ADMIN) إدارة هذا المقرر تحديداً؟
 */
export async function adminCanManageCourse(user, course) {
  if (!user) return false;
  if (user.role === 'OWNER') return true;
  if (user.role !== 'ADMIN') return false;
  if (Array.isArray(user.permissions) && user.permissions.includes('manage_courses')) return true;
  if (course.teacher?.createdByAdminId === user.id) return true;
  if (course.teacherId === user.id) return true; // أدمن أسند المقرر لنفسه (سلوك قديم)
  const membership = await prisma.courseTeacher.findFirst({
    where: { courseId: course.id, teacherId: user.id },
    select: { id: true },
  });
  return !!membership;
}

/**
 * هل هذا المستخدم طاقم المقرر (يدير محتواه: دروس/مواد/بث)؟
 * يقبل course كائناً كاملاً أو { id, teacherId, teacher? }.
 */
export async function isCourseStaff(user, course) {
  if (!user || !course) return false;
  if (user.role === 'OWNER' || user.role === 'ADMIN') {
    return adminCanManageCourse(user, course);
  }
  if (user.role === 'TEACHER') {
    if (course.teacherId === user.id) return true;
    const membership = await prisma.courseTeacher.findFirst({
      where: { courseId: course.id, teacherId: user.id },
      select: { id: true },
    });
    return !!membership;
  }
  return false;
}

/**
 * هل الطالب مسجل في هذا المقرر؟
 */
export async function isEnrolled(userId, courseId) {
  const enrollment = await prisma.enrollment.findFirst({
    where: { studentId: userId, courseId, removedAt: null }, // v87 — المُزال من المقرر ليس مسجلاً
    select: { id: true },
  });
  return !!enrollment;
}

/** تحميل المقرر مع معلمه الأساسي (كافٍ لفحص النطاق) */
export function loadCourse(courseId) {
  return prisma.course.findUnique({
    where: { id: courseId },
    include: { teacher: { select: { id: true, createdByAdminId: true } } },
  });
}

/**
 * v44 — رسالة خطأ قابلة للفهم عند نقص بنية قاعدة البيانات (جدول/عمود ناقص).
 * مزامنة البناء غير قاتلة عمداً — إن فشلت مرة تبقى الجداول الجديدة ناقصة
 * ويفشل كل استعلام يمسها بـ P2021/P2022. الرسالة هنا توجه صاحب المنصة
 * للفحص والإصلاح الذاتي (bootstrap يُنشئ الهياكل الناقصة عند أول إقلاع).
 */
export function schemaErrorMessage(err) {
  const code = err?.code || '';
  const msg = String(err?.message || err);
  if (code === 'P2021' || code === 'P2022' || /does not exist in the current database/i.test(msg)) {
    const target = err?.meta?.target || code;
    return `بنية قاعدة البيانات ناقصة (${target}) — أعد نشر الحزمة نفسها وانتظر دقيقة (الإقلاع الذاتي ينشئ الهياكل الناقصة)، وإن استمر الخطأ افتح /api/health وابحث عن studentsGradesError`;
  }
  return null;
}
