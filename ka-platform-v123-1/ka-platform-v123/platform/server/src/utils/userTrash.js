/**
 * v86 — سلة المحذوفات: حذف ناعم + لقطة Google Drive قبل الحذف النهائي
 * =====================================================================
 * الطلب (بلاغ المالك): «نفذ 1 و 2 و 3 ويكون التخزين على جوجل درايف» —
 *   1) استيراد الحسابات من إكسل (routes/users.js — POST /import).
 *   2) سلة محذوفات: كل مسارات الحذف (فردي DELETE /:id، جماعي v84/v85)
 *      تحولت حذفاً ناعماً — يُختم الحساب بـ deletedAt فيختفي من كل
 *      الشاشات ويُمنع من الدخول، وكل بياناته (تسجيلات + تقدم دروس +
 *      محاولات بإجاباتها + درجات + أكواد + شهادات + مدفوعات) تبقى في
 *      القاعدة سليمة قابلة للاستعادة فردياً أو جماعياً خلال 30 يوماً،
 *      وبعدها تنقية تلقائية عند فتح السلة.
 *   3) قبل أي حذف نهائي (تنقية يدوية أو تلقائية) تُرفع لقطة JSON كاملة
 *      لبيانات الطالب على Google Drive في مجلد فرعي «حسابات-محذوفة»
 *      (نفس مفاتيح أرشفة الاختبارات v46) ويُحفظ معرف الملف في
 *      User.trashSnapshotFileId — نسخة خارجية تُنزَّل من نافذة السلة.
 *
 * قواعد الأمان:
 *   - التنقية (النهائي) للطلاب حصراً: حذف مدرس نهائياً يسقط مقرراته
 *     كاسكيدياً من المخطط (Course.teacher onDelete: Cascade) — فالمدرس
 *     في السلة يبقى بلا تنقية تلقائية ولا زر تنقية (يُستعاد أو يبقى).
 *   - فشل رفع لقطة Drive لا يمنع شيئاً أبداً: أثناء فترة السلة البيانات
 *     كلها في القاعدة أصلاً، واللقطة طبقة خارجية إضافية.
 *   - nameAr/username/email فريدة على مستوى القاعدة كاملة: الحساب في
 *     السلة يحتكر اسمه حتى تُفرَّغ السلة أو يُستعاد — الاستيراد الجديد
 *     يُبلّغ بتعارض واضح بدل الارتطام الصامت.
 */

import prisma from './prisma.js';
import { invalidateUserCache } from '../middleware/auth.js';
import {
  driveArchiveReady, ensureTrashSubfolder, uploadJsonToFolder,
} from './driveArchive.js';

export const TRASH_RETENTION_DAYS = 30;

// سقوف أمان serverless (maxDuration 30s): رفع اللقطة المتسلسل ~250ms/طالب
export const TRASH_PURGE_MAX = 50;        // حذف نهائي دفعة واحدة
export const TRASH_AUTO_PURGE_MAX = 50;   // تنقية تلقائية عند فتح السلة
export const TRASH_INLINE_SNAPSHOT_MAX = 10; // لقطة فورية مع الحذف الناعم إذا ≤ هذا العدد

const TRASH_KIND = 'ka-user-trash-snapshot';
const TRASH_VERSION = 1;

/** بناء لقطة JSON كاملة لكل بيانات مستخدم — كل علاقاته من المخطط حرفياً.
 * v99 — واعية بالدور (طلب المالك: أرشيف للمدرسين والطلبة والأدمن على
 * الدرايف): لقطة الطالب علاقاته الدراسية، ولقطة المدرس مقرراته واختباراته
 * وبنوكه وجلساته، ولقطة الأدمن من أنشأه — كي تكفي اللقطة وحدها وصفاً
 * أميناً للحساب على درايف المالك. */
export async function buildUserTrashSnapshot(user, { deletedBy = null } = {}) {
  const id = typeof user === 'string' ? user : user.id;
  const [full, enrollments, lessonProgress, attempts, grades, accessCodes, certificates, attemptGrants, payments] =
    await Promise.all([
      id === user?.id && user?.passwordHash !== undefined
        ? Promise.resolve(user)
        : prisma.user.findUnique({ where: { id } }),
      prisma.enrollment.findMany({
        where: { studentId: id },
        include: { course: { select: { id: true, titleAr: true, titleEn: true, isFree: true, price: true, currency: true } } },
      }),
      prisma.lessonProgress.findMany({
        where: { enrollment: { studentId: id } },
      }),
      prisma.testAttempt.findMany({
        where: { studentId: id },
        include: { answers: true },
      }),
      prisma.gradeEntry.findMany({ where: { studentId: id } }),
      prisma.accessCode.findMany({ where: { studentId: id } }),
      prisma.certificate.findMany({ where: { studentId: id } }),
      prisma.attemptGrant.findMany({ where: { studentId: id } }),
      prisma.payment.findMany({ where: { userId: id } }),
    ]);
  if (!full) throw Object.assign(new Error('User not found'), { code: 'NO_USER' });

  // v99 — أقسام الدور: المدرس والأدمن لهما علاقات خاصة تُضم للقطة
  let teacherScope = null;
  let adminScope = null;
  if (full.role === 'TEACHER') {
    const [coursesOwned, coursesAssisting, testsBuilt, liveHosted] =
      await Promise.all([
        prisma.course.findMany({
          where: { teacherId: id },
          select: { id: true, titleAr: true, titleEn: true, isPublished: true, deletedAt: true },
        }),
        prisma.courseTeacher.findMany({
          where: { teacherId: id },
          include: { course: { select: { id: true, titleAr: true, titleEn: true } } },
        }),
        prisma.test.findMany({
          where: { teacherId: id },
          select: { id: true, courseId: true, titleAr: true, status: true, createdAt: true },
        }),
        prisma.liveSession.findMany({ where: { teacherId: id }, select: { id: true, courseId: true, titleAr: true, status: true, scheduledAt: true } }).catch(() => []),
      ]);
    teacherScope = {
      coursesOwned,
      coursesAssisting,
      testsBuilt,
      liveSessions: liveHosted,
      counts: {
        coursesOwned: coursesOwned.length,
        coursesAssisting: coursesAssisting.length,
        testsBuilt: testsBuilt.length,
        liveSessions: liveHosted.length,
      },
    };
  } else if (full.role === 'ADMIN') {
    const createdUsers = await prisma.user.findMany({
      where: { createdByAdminId: id },
      select: { id: true, username: true, nameAr: true, nameEn: true, role: true, deletedAt: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }).catch(() => []);
    adminScope = {
      createdUsers,
      counts: {
        createdUsers: createdUsers.length,
        createdActive: createdUsers.filter((u) => !u.deletedAt).length,
        createdTeachers: createdUsers.filter((u) => u.role === 'TEACHER').length,
        createdStudents: createdUsers.filter((u) => u.role === 'STUDENT').length,
      },
    };
  }

  return {
    kind: TRASH_KIND,
    version: TRASH_VERSION + 1, // v99 — لقطات واعية بالدور
    snapshottedAt: new Date().toISOString(),
    deletedBy, // من نفّذ الحذف: { id, username, role } أو null
    user: full, // كامل الصف بما فيه passwordHash — لقطة استعادة أمينة على درايف المالك
    enrollments,
    lessonProgress,
    attempts,
    grades,
    accessCodes,
    certificates,
    attemptGrants,
    payments,
    // v99 — أقسام الدور (null للطالب)
    teacherScope,
    adminScope,
    counts: {
      enrollments: enrollments.length,
      lessonProgress: lessonProgress.length,
      attempts: attempts.length,
      grades: grades.length,
      accessCodes: accessCodes.length,
      certificates: certificates.length,
      attemptGrants: attemptGrants.length,
      payments: payments.length,
    },
  };
}

function snapshotFileName(u) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeName = String(u.username || u.id).replace(/[^\w.-]/g, '_').slice(0, 40);
  return `${safeName}__${u.id}__${stamp}.json`;
}

/**
 * v88 — بناء اللقطة ورفعها إلى Drive فقط (بلا كتابة قاعدة) — يعيد معرف
 * الملف أو null. الفصل يسمح برفع اللقطات بالتوازي (شبكة Drive) ثم تحديث
 * الصفوف تسلسلياً (سلامة كتابة SQLite محلياً).
 */
export async function uploadUserTrashSnapshotFile(user, { deletedBy = null } = {}) {
  try {
    if (!driveArchiveReady()) return null;
    const payload = await buildUserTrashSnapshot(user, { deletedBy });
    const folderId = await ensureTrashSubfolder();
    const fileId = await uploadJsonToFolder(snapshotFileName(user), payload, folderId);
    return fileId;
  } catch (err) {
    console.error('│  ⚠ v86 trash snapshot upload failed (non-fatal):', String(err?.message || err).split('\n')[0]);
    return null;
  }
}

/**
 * رفع لقطة مستخدم واحد إلى Drive — أفضل جهد (أفضل-جهد): يعيد معرف الملف
 * أو null بلا أي رمي، وفشل Drive لا يمنع الحذف أو التنقية أبداً.
 */
export async function uploadUserTrashSnapshot(user, { deletedBy = null } = {}) {
  try {
    const fileId = await uploadUserTrashSnapshotFile(user, { deletedBy });
    if (!fileId) return null;
    await prisma.user.update({
      where: { id: user.id },
      data: { trashSnapshotFileId: fileId, trashSnapshotAt: new Date() },
    });
    return fileId;
  } catch (err) {
    console.error('│  ⚠ v86 trash snapshot upload failed (non-fatal):', String(err?.message || err).split('\n')[0]);
    return null;
  }
}

/**
 * حذف ناعم — يختم الحسابات بـ deletedAt ويلغي كاشها (درس v82: لا أعلام
 * قديمة في /auth/me). يُرفع للقطات فوراً فقط إذا العدد ≤
 * TRASH_INLINE_SNAPSHOT_MAX (الحذف الفردي/الصغير) — الدفعات الكبيرة
 * تُرشَّح عند التنقية كي لا تتجاوز مهلة serverless.
 */
export async function softDeleteUsers(targets, { deletedBy = null } = {}) {
  const ids = targets.map((u) => u.id);
  const now = new Date();
  const res = await prisma.user.updateMany({
    where: { id: { in: ids }, deletedAt: null },
    data: { deletedAt: now, trashSnapshotFileId: null, trashSnapshotAt: null },
  });
  for (const id of ids) invalidateUserCache(id);
  if (targets.length > 0 && targets.length <= TRASH_INLINE_SNAPSHOT_MAX) {
    for (const u of targets) await uploadUserTrashSnapshot(u, { deletedBy });
  }
  return res.count;
}

/** نطاق السلة حسب الدور — من يرى من؟ (مطابق لدليل الطلاب GET /students) */
export function trashScopeWhere(user) {
  if (user.role === 'OWNER') return {};
  if (user.role === 'ADMIN') {
    return { OR: [{ createdByAdminId: user.id }, { createdByAdminId: null }] };
  }
  // المعلم: طلاب سجلوا في مقرراته (أساسي أو مشارك) — وبعد التنقية تسقط
  // التسجيلات فيختفي من سطره تلقائياً (السلة للمعلم تعرض المحذوفين الباقين).
  return {
    role: 'STUDENT',
    coursesEnrolled: {
      some: { course: { OR: [{ teacherId: user.id }, { teachers: { some: { teacherId: user.id } } }] } },
    },
  };
}

/**
 * تنقية نهائية (حذف صلب بالكاسكيد الخادمي من المخطط) — لكل مستخدم:
 * لقطة Drive إن لم توجد (أفضل جهد) ثم prisma.user.delete. الطلاب حصراً:
 * المدرس/الأدمن/المالك خارج التنقية دائماً (skipped بسبب students_only).
 */
export async function purgeUsersHard(targets, { deletedBy = null, snapshotMissing = true } = {}) {
  const purged = [];
  const skipped = [];
  // v88 — لقطات Drive بالتوازي (الرفع شبكةً هو المُبطئ — ~250ms/طالب متسلسلاً
  // كانت تستهلك المهلة كاملة على 50 طالباً): الرفع دفعات من 4 ثم تحديث الصفوف
  // تسلسلياً، والحلقة أدناه تُبقي حارسها الأصلي كخطأ احتياطي إن فشل الرفع.
  const needSnap = snapshotMissing
    ? targets.filter((u) => u.role === 'STUDENT' && !u.trashSnapshotFileId)
    : [];
  const SNAP_CONCURRENCY = 4;
  for (let i = 0; i < needSnap.length; i += SNAP_CONCURRENCY) {
    const batch = needSnap.slice(i, i + SNAP_CONCURRENCY);
    const fileIds = await Promise.all(batch.map((u) => uploadUserTrashSnapshotFile(u, { deletedBy })));
    for (let j = 0; j < batch.length; j += 1) {
      const fileId = fileIds[j];
      if (!fileId) continue;
      try {
        await prisma.user.update({
          where: { id: batch[j].id },
          data: { trashSnapshotFileId: fileId, trashSnapshotAt: new Date() },
        });
        batch[j].trashSnapshotFileId = fileId; // الحلقة أدناه تتجاوز الحارس الاحتياطي
      } catch (err) {
        console.error('│  ⚠ v88 trash snapshot row update failed (non-fatal):', String(err?.message || err).split('\n')[0]);
      }
    }
  }
  for (const u of targets) {
    if (u.role !== 'STUDENT') {
      skipped.push({ id: u.id, username: u.username, reason: 'students_only' });
      continue;
    }
    try {
      if (snapshotMissing && !u.trashSnapshotFileId) {
        await uploadUserTrashSnapshot(u, { deletedBy });
      }
      await prisma.user.delete({ where: { id: u.id } });
      invalidateUserCache(u.id);
      purged.push({ id: u.id, username: u.username });
    } catch (err) {
      skipped.push({ id: u.id, username: u.username, reason: String(err?.message || err).split('\n')[0].slice(0, 120) });
    }
  }
  return { purged, skipped };
}

/** تنقية تلقائية للمنتهين (فترة السلة انقضت) — الطلاب حصراً، بسقف لكل استدعاء */
export async function purgeExpiredTrash({ limit = TRASH_AUTO_PURGE_MAX, deletedBy = null } = {}) {
  const cutoff = new Date(Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const expired = await prisma.user.findMany({
    where: { deletedAt: { not: null, lt: cutoff }, role: 'STUDENT' },
    select: { id: true, username: true, role: true, trashSnapshotFileId: true },
    orderBy: { deletedAt: 'asc' },
    take: limit,
  });
  if (!expired.length) return { purgedCount: 0, remainingExpired: 0 };
  const { purged } = await purgeUsersHard(expired, { deletedBy, snapshotMissing: true });
  const remainingExpired = await prisma.user.count({
    where: { deletedAt: { not: null, lt: cutoff }, role: 'STUDENT' },
  });
  return { purgedCount: purged.length, remainingExpired };
}
