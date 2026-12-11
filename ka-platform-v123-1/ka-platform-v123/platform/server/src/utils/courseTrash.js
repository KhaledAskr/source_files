/**
 * v99 — أرشيف المقررات: حذف ناعم + لقطة Google Drive قبل أي حذف نهائي
 * =====================================================================
 * بلاغ المالك: «في شاشة المالك لا يظهر المدرسين والمفروض يظهر المدرسين
 * ويكون هناك ارشيف للمدرسين والطلبة والأدمن والمقررات يتم تخزينهم جميعاً
 * علي الدرايف ويمكن استرجاع أي منها مخصص عن طريق تشكبوكس».
 *
 * سلة الحسابات (v86/utils/userTrash.js) غطّت المستخدمين فقط — والمقرر كان
 * يُحذف حذفاً نهائياً مباشرة (prisma.course.delete) فلا أثر له بعد الحذف
 * إطلاقاً. هذا الملف يمدد نفس القواعد إلى المقررات:
 *   - DELETE /courses/:id يتحول حذفاً ناعماً: يُختم المقرر بـ deletedAt
 *     فيختفي من الكاتالوج وكل قوائم الطاقم ويُمنع من التسجيل الجديد، وكل
 *     علاقاته (دروس + مواد + اختبارات بأسئلتها + بنوك + تسجيلات + أعمدة
 *     درجات + أكواد + جلسات بث + مدفوعات + تقييمات) تبقى في القاعدة سليمة
 *     قابلة للاستعادة خلال 30 يوماً (نفس فترة سلة الحسابات).
 *   - قبل أي حذف نهائي (تنقية يدوية أو تلقائية) تُرفع لقطة JSON كاملة
 *     للمقرر على Google Drive في مجلد فرعي «مقررات-محذوفة-course-trash»
 *     (نفس مفاتيح أرشفة v46 وسلة الحسابات v86) ويُحفظ معرف الملف في
 *     Course.trashSnapshotFileId — نسخة خارجية تُنزَّل من شاشة الأرشيف.
 *   - لقطة فورية عند الحذف الناعم أيضاً (الرفع أفضل جهد — فشل Drive لا
 *     يمنع شيئاً أبداً؛ البيانات كلها في القاعدة طوال فترة الأرشيف).
 *
 * قواعد النطاق (مطابقة لقوائم الطاقم في courses.js):
 *   - OWNER: كل المقررات المحذوفة.
 *   - ADMIN: مقررات معلميه (createdByAdminId) أو ما يملك manage_courses.
 *   - TEACHER: مقرراته (أساسي أو مشارك).
 */

import prisma from './prisma.js';
import {
  driveArchiveReady, ensureCourseTrashSubfolder, uploadJsonToFolder,
} from './driveArchive.js';

export const COURSE_TRASH_RETENTION_DAYS = 30;

// سقوف أمان serverless (رفع اللقطات شبكةً ~250ms/مقرر متسلسلاً)
export const COURSE_TRASH_PURGE_MAX = 30;         // حذف نهائي دفعة واحدة
export const COURSE_TRASH_AUTO_PURGE_MAX = 30;    // تنقية تلقائية عند فتح الأرشيف
export const COURSE_TRASH_INLINE_SNAPSHOT_MAX = 5; // لقطة فورية مع الحذف الناعم إذا ≤ هذا العدد
export const COURSE_TRASH_SNAPSHOT_BATCH = 6;     // رفع اللقطات الناقصة بالتوازي

const COURSE_TRASH_KIND = 'ka-course-trash-snapshot';
const COURSE_TRASH_VERSION = 1;

/**
 * لقطة JSON كاملة لكل بيانات مقرر — كل علاقاته من المخطط حرفياً.
 * تشمل الاختبارات بأسئلتها وإجابات محاولاتها المختصرة وصفوف البنوك والأعلام،
 * كي تكفي اللقطة وحدها لإعادة بناء المقرر خارجه إذا لزم (نسخة أمينة).
 */
export async function buildCourseTrashSnapshot(course, { deletedBy = null } = {}) {
  const id = typeof course === 'string' ? course : course.id;
  const [full, lessons, materials, materialBlobs, tests, gradeColumns, enrollments, bankSources, bankQuestionFlags, accessCodes, liveSessions, payments, reviews] =
    await Promise.all([
      (course && typeof course === 'object' && course.descAr !== undefined)
        ? Promise.resolve(course)
        : prisma.course.findUnique({ where: { id } }),
      prisma.lesson.findMany({ where: { courseId: id }, orderBy: { order: 'asc' } }),
      prisma.courseMaterial.findMany({ where: { courseId: id }, orderBy: { createdAt: 'asc' } }),
      prisma.courseMaterialBlob.findMany({ where: { material: { courseId: id } } }).catch(() => []),
      prisma.test.findMany({
        where: { courseId: id },
        include: {
          questions: { orderBy: { order: 'asc' } },
          attempts: { select: { id: true, studentId: true, status: true, score: true, maxScore: true, percentage: true, passed: true, startedAt: true, submittedAt: true } },
          grants: true,
          quizProgress: true,
        },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.gradeColumn.findMany({ where: { courseId: id }, orderBy: { order: 'asc' } }),
      prisma.enrollment.findMany({
        where: { courseId: id },
        include: { student: { select: { id: true, username: true, nameAr: true, nameEn: true, email: true, role: true, deletedAt: true } } },
        orderBy: { enrolledAt: 'asc' },
      }),
      prisma.courseBankSource.findMany({ where: { courseId: id } }),
      prisma.courseBankQuestionFlag.findMany({ where: { courseId: id } }),
      prisma.accessCode.findMany({ where: { courseId: id } }),
      prisma.liveSession.findMany({ where: { courseId: id } }),
      prisma.payment.findMany({ where: { courseId: id } }),
      prisma.review.findMany({ where: { courseId: id } }),
    ]);
  if (!full) throw Object.assign(new Error('Course not found'), { code: 'NO_COURSE' });

  return {
    kind: COURSE_TRASH_KIND,
    version: COURSE_TRASH_VERSION,
    snapshottedAt: new Date().toISOString(),
    deletedBy, // من نفّذ الحذف: { id, username, role } أو null
    course: full,
    lessons,
    materials,
    materialBlobs,
    tests,
    gradeColumns,
    enrollments,
    bankSources,
    bankQuestionFlags,
    accessCodes,
    liveSessions,
    payments,
    reviews,
    counts: {
      lessons: lessons.length,
      materials: materials.length,
      tests: tests.length,
      questions: tests.reduce((n, t) => n + (t.questions?.length || 0), 0),
      attempts: tests.reduce((n, t) => n + (t.attempts?.length || 0), 0),
      gradeColumns: gradeColumns.length,
      enrollments: enrollments.length,
      bankSources: bankSources.length,
      bankQuestionFlags: bankQuestionFlags.length,
      accessCodes: accessCodes.length,
      liveSessions: liveSessions.length,
      payments: payments.length,
      reviews: reviews.length,
    },
  };
}

function snapshotFileName(c) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeName = String(c.titleAr || c.titleEn || c.id).replace(/[^\w\u0600-\u06FF.-]/g, '_').slice(0, 50);
  return `${safeName}__${c.id}__${stamp}.json`;
}

/**
 * بناء اللقطة ورفعها إلى Drive فقط (بلا كتابة قاعدة) — يعيد معرف الملف
 * أو null (أفضل جهد بلا رمي — نفس عقد uploadUserTrashSnapshotFile).
 */
export async function uploadCourseTrashSnapshotFile(course, { deletedBy = null } = {}) {
  try {
    if (!driveArchiveReady()) return null;
    const payload = await buildCourseTrashSnapshot(course, { deletedBy });
    const folderId = await ensureCourseTrashSubfolder();
    const fileId = await uploadJsonToFolder(snapshotFileName(course), payload, folderId);
    return fileId;
  } catch (err) {
    console.error('│  ⚠ v99 course snapshot upload failed (non-fatal):', String(err?.message || err).split('\n')[0]);
    return null;
  }
}

/** رفع لقطة مقرر واحد إلى Drive وتحديث صفه — أفضل جهد (يعيد fileId أو null) */
export async function uploadCourseTrashSnapshot(course, { deletedBy = null } = {}) {
  try {
    const fileId = await uploadCourseTrashSnapshotFile(course, { deletedBy });
    if (!fileId) return null;
    await prisma.course.update({
      where: { id: course.id },
      data: { trashSnapshotFileId: fileId, trashSnapshotAt: new Date() },
    });
    return fileId;
  } catch (err) {
    console.error('│  ⚠ v99 course snapshot row update failed (non-fatal):', String(err?.message || err).split('\n')[0]);
    return null;
  }
}

/** نطاق أرشيف المقررات حسب الدور — من يرى من؟ (مطابق لقوائم الطاقم في courses.js) */
export function courseTrashScopeWhere(user) {
  if (user.role === 'OWNER') return {};
  if (user.role === 'ADMIN') {
    return { OR: [{ teacher: { createdByAdminId: user.id } }, { teachers: { some: { teacherId: user.id } } }] };
  }
  return {
    OR: [{ teacherId: user.id }, { teachers: { some: { teacherId: user.id } } }],
  };
}

/**
 * حذف ناعم — يختم المقررات بـ deletedAt. يُرفع اللقطات فوراً فقط إذا
 * العدد ≤ COURSE_TRASH_INLINE_SNAPSHOT_MAX (الحذف الفردي/الصغير) — الدفعات
 * الكبيرة تُرشَّح عند التنقية كي لا تتجاوز مهلة serverless.
 */
export async function softDeleteCourses(targets, { deletedBy = null } = {}) {
  const ids = targets.map((c) => c.id);
  const now = new Date();
  const res = await prisma.course.updateMany({
    where: { id: { in: ids }, deletedAt: null },
    data: { deletedAt: now, trashSnapshotFileId: null, trashSnapshotAt: null },
  });
  if (targets.length > 0 && targets.length <= COURSE_TRASH_INLINE_SNAPSHOT_MAX) {
    for (const c of targets) await uploadCourseTrashSnapshot(c, { deletedBy });
  }
  return res.count;
}

/**
 * تنقية نهائية (حذف صلب بالكاسكيد الخادمي من المخطط) — لكل مقرر:
 * لقطة Drive إن لم توجد (أفضل جهد) ثم prisma.course.delete.
 */
export async function purgeCoursesHard(targets, { deletedBy = null, snapshotMissing = true } = {}) {
  const purged = [];
  const skipped = [];
  // لقطات Drive بالتوازي (الرفع شبكةً هو المُبطئ) — نفس أسلوب v88
  const needSnap = snapshotMissing
    ? targets.filter((c) => !c.trashSnapshotFileId)
    : [];
  for (let i = 0; i < needSnap.length; i += COURSE_TRASH_SNAPSHOT_BATCH) {
    const batch = needSnap.slice(i, i + COURSE_TRASH_SNAPSHOT_BATCH);
    const fileIds = await Promise.all(batch.map((c) => uploadCourseTrashSnapshotFile(c, { deletedBy })));
    for (let j = 0; j < batch.length; j += 1) {
      const fileId = fileIds[j];
      if (!fileId) continue;
      try {
        await prisma.course.update({
          where: { id: batch[j].id },
          data: { trashSnapshotFileId: fileId, trashSnapshotAt: new Date() },
        });
        batch[j].trashSnapshotFileId = fileId;
      } catch (err) {
        console.error('│  ⚠ v99 course snapshot row update failed (non-fatal):', String(err?.message || err).split('\n')[0]);
      }
    }
  }
  for (const c of targets) {
    try {
      if (snapshotMissing && !c.trashSnapshotFileId) {
        await uploadCourseTrashSnapshot(c, { deletedBy });
      }
      await prisma.course.delete({ where: { id: c.id } });
      purged.push({ id: c.id, titleAr: c.titleAr });
    } catch (err) {
      skipped.push({ id: c.id, titleAr: c.titleAr, reason: String(err?.message || err).split('\n')[0].slice(0, 120) });
    }
  }
  return { purged, skipped };
}

/** تنقية تلقائية للمقررات المنتهية (فترة الأرشيف انقضت) — بسقف لكل استدعاء */
export async function purgeExpiredCourseTrash({ limit = COURSE_TRASH_AUTO_PURGE_MAX, deletedBy = null } = {}) {
  const cutoff = new Date(Date.now() - COURSE_TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const expired = await prisma.course.findMany({
    where: { deletedAt: { not: null, lt: cutoff } },
    select: { id: true, titleAr: true, trashSnapshotFileId: true },
    orderBy: { deletedAt: 'asc' },
    take: limit,
  });
  if (!expired.length) return { purgedCount: 0, remainingExpired: 0 };
  const { purged } = await purgeCoursesHard(expired, { deletedBy, snapshotMissing: true });
  const remainingExpired = await prisma.course.count({
    where: { deletedAt: { not: null, lt: cutoff } },
  });
  return { purgedCount: purged.length, remainingExpired };
}
