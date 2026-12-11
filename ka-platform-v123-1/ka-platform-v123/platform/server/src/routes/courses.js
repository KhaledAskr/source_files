import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { formatCourse } from '../utils/formatters.js';
import { requireAuth, requireRole, requireTeacherPermission, requireStaffPerm } from '../middleware/auth.js'; // v93+v95 صلاحيات الطاقم
import { isCourseStaff, schemaErrorMessage } from '../utils/courseAccess.js';
import { paidAccessState, isPaidCourse } from '../utils/access.js';
// v99 — أرشيف المقررات: حذف ناعم + لقطة Google Drive + استعادة/تنقية (طلب المالك)
import {
  COURSE_TRASH_RETENTION_DAYS, COURSE_TRASH_PURGE_MAX,
  COURSE_TRASH_INLINE_SNAPSHOT_MAX,
  softDeleteCourses, purgeCoursesHard, purgeExpiredCourseTrash,
  courseTrashScopeWhere, uploadCourseTrashSnapshot, uploadCourseTrashSnapshotFile,
} from '../utils/courseTrash.js';
// v61 — تصدير تقرير بيانات طلاب المقرر (أكسل)
import XLSX from 'xlsx';
// v45 — ذاكرة ساخنة لكاتالوج المقررات (ضيوف/طلاب فقط) لامتصاص ذروة التصفح
import { catalogCache } from '../utils/hotCache.js';
import { withDbRetry } from '../utils/dbRetry.js';

const router = Router();

const COURSE_INCLUDE = {
  teacher: true,
  teachers: { include: { teacher: true } },
  lessons: { select: { id: true } },
  // v86 — عدّاد التسجيلات يستثني حسابات السلة (المحذوف لا يُعدّ طالباً)
  // v87 — ويستثني أيضاً المُزالين من المقرر (الإزالة الناعمة removedAt)
  enrollments: { where: { student: { deletedAt: null }, removedAt: null }, select: { id: true } },
};

/**
 * التحقق من قائمة المعلمين المشاركين المطلوب إسنادهم:
 *   - يجب أن يكون كل واحد منهم دوراً TEACHER
 *   - الأدمن لا يستطيع إسناد إلا المعلمين الذين أنشأهم (نطاقه)
 *   - يُستبعد المعلم الأساسي تلقائياً (لا معنى لتسجيله مشاركاً عن نفسه)
 *   returns { ids: [...] } أو { error }
 */
async function validateParticipants(requestedIds, user, primaryId) {
  if (!Array.isArray(requestedIds)) return { skip: true };
  const clean = [...new Set(requestedIds.map(String))].filter(id => id && id !== primaryId);
  for (const tid of clean) {
    const u = await prisma.user.findUnique({ where: { id: tid } });
    if (!u || u.role !== 'TEACHER') {
      return { error: 'Participants must be existing teacher accounts' };
    }
    if (user.role === 'ADMIN' && u.createdByAdminId !== user.id) {
      return { error: 'You can only assign teachers you created' };
    }
  }
  return { ids: clean };
}

// v63 — محمّل استعلام الكاتالوج (يُستدعى عبر getOrLoad بطيران واحد)
async function loadCatalogCourses({ level, teacherId, search }) {
  // v99 — المقرر المؤرشف (deletedAt) يختفي من الكاتالوج كلياً
  const where = { isPublished: true, deletedAt: null };
  if (level) where.level = level.toUpperCase();
  if (teacherId) {
    where.AND = [
      { OR: [{ teacherId }, { teachers: { some: { teacherId } } }] },
    ];
  }
  if (search) {
    where.OR = [
      { titleAr: { contains: search } },
      { titleEn: { contains: search } },
      { descAr: { contains: search } },
      { descEn: { contains: search } },
    ];
  }
  return prisma.course.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: COURSE_INCLUDE,
  });
}

/**
 * GET /api/courses
 * Public. Supports filters: ?level=&teacherId=&search=&lang=
 * teacherId يطابق المعلم الأساسي أو أي معلم مشارك.
 *
 * v25 — ?scope=staff (يتطلب جلسة طاقم): قائمة مقررات الإدارة لشاشات
 * «إدارة الطلاب» — تشمل المسودات غير المنشورة وتُظهر عدد المسجلين:
 *   - TEACHER: مقرراته (أساسي أو مشارك) بأي حالة نشر.
 *   - ADMIN: كل المقررات إذا يملك manage_courses، وإلا مقررات معلميه فقط
 *     (نفس منطق isCourseStaff/adminCanManageCourse).
 *   - OWNER: كل المقررات.
 */
router.get('/', async (req, res, next) => {
  try {
    const lang = req.query.lang || 'ar';

    // ── v25 — فرع الطاقم ──
    if (req.query.scope === 'staff') {
      if (!req.user || !['TEACHER', 'ADMIN', 'OWNER'].includes(req.user.role)) {
        return res.status(403).json({ error: 'Staff access required' });
      }
      let where = {}; // v99 — كل فروع الطاقم أدناه تُغلف بـ AND { deletedAt: null }
      if (req.user.role === 'TEACHER') {
        where = {
          AND: [{ deletedAt: null }], // v99 — المحذوف من أرشيف المقررات لا يظهر
          OR: [{ teacherId: req.user.id }, { teachers: { some: { teacherId: req.user.id } } }],
        };
      } else if (req.user.role === 'ADMIN') {
        const hasManageCourses = Array.isArray(req.user.permissions) &&
          req.user.permissions.includes('manage_courses');
        if (!hasManageCourses) {
          where = { AND: [{ deletedAt: null }, { teacher: { createdByAdminId: req.user.id } }] }; // v99
        } else {
          where = { deletedAt: null }; // v99
        }
      } else {
        where = { deletedAt: null }; // v99 — OWNER
      }

      const staffCourses = await prisma.course.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: {
          teacher: { select: { id: true, nameAr: true, nameEn: true, color: true } },
          // v86 — قوائم لوحة الأدمن تستثني تسجيلات المحذوفين
          // v87 — وv87 تستثني المُزالين من المقرر (الإزالة الناعمة)
          enrollments: { where: { student: { deletedAt: null }, removedAt: null }, select: { id: true, studentId: true } },
        },
      });
      return res.json({
        courses: staffCourses.map(c => ({
          id: c.id,
          title: { ar: c.titleAr, en: c.titleEn || c.titleAr },
          image: c.image,
          isFree: c.isFree,
          // v122.2 — السعر الرقمي لشاشة الأكواد وغيرها (مصدر الحقيقة للمدفوع)
          priceNumeric: typeof c.price === 'number' ? c.price : 0,
          price: typeof c.price === 'number' ? c.price : 0,
          isPublished: c.isPublished,
          teacherId: c.teacherId,
          teacherName: c.teacher
            ? { ar: c.teacher.nameAr, en: c.teacher.nameEn || c.teacher.nameAr }
            : null,
          teacherColor: c.teacher?.color,
          studentsCount: c.enrollments.length,
          createdAt: c.createdAt,
        })),
      });
    }

    // ── v83 — فرع الإدارة لشاشة «إدارة المقررات» (الأدمن/المالك) ──
    // بلاغ المالك: «شاشة المقررات في صفحة الأدمن والمالك لا يظهر فيها شئ».
    // كانت الشاشة تقرأ الكاتالوج العام (isPublished: true حصراً) فتُخفي
    // المسودات حتى عن المالك، وأي فشل عابر يفرغها بلا سبب ظاهر. هذا الفرع
    // يعيد الشكل الكامل formatCourse (وصف/تقييم/فريق التدريس/عدد الطلاب)
    // بجميع حالات النشر وبنفس نطاقات فرع الطاقم:
    //   - TEACHER: مقرراته (أساسي أو مشارك) بأي حالة نشر.
    //   - ADMIN: كل المقررات إذا يملك manage_courses، وإلا مقررات معلميه فقط.
    //   - OWNER: كل المقررات.
    if (req.query.scope === 'manage') {
      if (!req.user || !['TEACHER', 'ADMIN', 'OWNER'].includes(req.user.role)) {
        return res.status(403).json({ error: 'Staff access required' });
      }
      let manageWhere = {}; // v99 — كل الفروع أدناه تُغلف بـ AND { deletedAt: null }
      if (req.user.role === 'TEACHER') {
        manageWhere = {
          AND: [{ deletedAt: null }], // v99 — المحذوف من أرشيف المقررات لا يظهر
          OR: [{ teacherId: req.user.id }, { teachers: { some: { teacherId: req.user.id } } }],
        };
      } else if (req.user.role === 'ADMIN') {
        const hasManageCourses = Array.isArray(req.user.permissions) &&
          req.user.permissions.includes('manage_courses');
        if (!hasManageCourses) {
          manageWhere = { AND: [{ deletedAt: null }, { teacher: { createdByAdminId: req.user.id } }] }; // v99
        } else {
          manageWhere = { deletedAt: null }; // v99
        }
      } else {
        manageWhere = { deletedAt: null }; // v99 — OWNER
      }
      const manageCourses = await withDbRetry(() => prisma.course.findMany({
        where: manageWhere,
        orderBy: { createdAt: 'desc' },
        include: COURSE_INCLUDE,
      }));
      return res.json({ courses: manageCourses.map(c => formatCourse(c, lang)) });
    }

    const { level, teacherId, search } = req.query;

    // ── v45 — فرع الكاتالوج للضيوف والطلاب: ذاكرة ساخنة ──
    // أشد نقطة ازدحاماً في المنصة (كل شاشة فتح يستدعيها). الطاقم يستثنى
    // دائماً (طازج) — فتعديلات المعلم تظهر له فوراً، بينما الضيوف/الطلاب
    // يتقاسمون نسخة عمرها ≤ TTL (v63: 60 ثانية افتراضياً) لكل مثيل، فيتحول
    // آلاف الاستعلامات المتزامنة إلى واحد لكل نافذة TTL. X-Cache للتشخيص.
    //
    // v63 — getOrLoad بطيران واحد: انتهاء الـTLL مع القيمة القديمة لا يطلق
    // استعلاماً جديداً لكل متسائل — القديم يُخدَم فوراً (X-Cache: STALE) والتحديث
    // خلفي واحد لكل المثيل، وعند فشل القاعدة تظل النسخة القديمة (≤ 10 دقائق)
    // تُخدَم بدل 500 — حادثة «Temporary database issue» لن تفرّغ الكاتالوج.
    const isStaff = req.user && ['TEACHER', 'ADMIN', 'OWNER'].includes(req.user.role);
    const cacheKey = JSON.stringify({ l: level || '', t: teacherId || '', s: search || '' });
    if (!isStaff) {
      try {
        const { value, state } = await catalogCache.getOrLoad(cacheKey, () =>
          withDbRetry(() => loadCatalogCourses({ level, teacherId, search })),
        );
        res.setHeader('X-Cache', state === 'fresh' ? 'HIT' : state === 'stale' ? 'STALE' : 'MISS');
        return res.json({ courses: value.map(c => formatCourse(c, lang)) });
      } catch (err) {
        // فشل القاعدة بلا أي قيمة — قديم ضمن 10 دقائق إن وجد وإلا 503 صادق
        const stale = catalogCache.getStale(cacheKey);
        if (stale) {
          console.warn(' catalog: DB error — serving stale (v63):',
            String(err?.message || err).split('\n')[0].slice(0, 120));
          res.setHeader('X-Cache', 'STALE');
          return res.json({ courses: stale.map(c => formatCourse(c, lang)) });
        }
        console.error('List courses error:', err);
        err.statusCode = 503;
        err.publicMessage = 'Temporary database issue — please retry in a moment';
        return next(err);
      }
    }

    const where = { isPublished: true, deletedAt: null }; // v99 — الكاتالوج يستثني المؤرشف
    if (level) where.level = level.toUpperCase();
    if (teacherId) {
      where.AND = [
        { OR: [{ teacherId }, { teachers: { some: { teacherId } } }] },
      ];
    }
    if (search) {
      where.OR = [
        { titleAr: { contains: search } },
        { titleEn: { contains: search } },
        { descAr: { contains: search } },
        { descEn: { contains: search } },
      ];
    }

    let courses;
    try {
      courses = await withDbRetry(() => prisma.course.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: COURSE_INCLUDE,
      }));
    } catch (err) {
      console.error('List courses error:', err);
      err.statusCode = 503;
      err.publicMessage = 'Temporary database issue — please retry in a moment';
      return next(err);
    }
    return res.json({ courses: courses.map(c => formatCourse(c, lang)) });
  } catch (err) {
    console.error('List courses error:', err);
    return res.status(500).json({ error: 'Failed to fetch courses' });
  }
});

/**
 * v99 — أرشيف المقررات (طلب المالك): «أرشيف للمدرسين والطلبة والأدمن
 * والمقررات يتم تخزينهم جميعاً على الدرايف ويمكن استرجاع أي منها مخصصاً
 * عن طريق تشكبوكس».
 *
 * GET /api/courses/trash — قائمة المقررات المؤرشفة (نطاق الدور + عدّادات
 *   بيانات + حالة لقطة Drive + الأيام المتبقية). عند الفتح: تنقية تلقائية
 *   للمنتهين + رفع لقطات ناقصة (أفضل جهد بسقوف serverless) — «تخزينهم
 *   جميعاً على الدرايف» بلا تدخل يدوي.
 * POST /api/courses/trash/restore { ids | all:true } — استعادة مخصصة
 *   بالتشكبوكس: يزيل ختم deletedAt فيعود المقرر بكامل علاقاته فوراً.
 * POST /api/courses/trash/purge { ids | all:true } — تنقية نهائية
 *   (حذف صلب كاسكيد) — اللقطة تُرفع أولاً إن لم توجد.
 * GET /api/courses/trash/:id/snapshot — تنزيل ملف لقطة Drive.
 *
 * المسارات مسجّلة قبل GET /:id عمداً — وإلا التقطها /:id بمعرف 'trash'.
 * البوابات: OWNER يمر، ADMIN بـ manage_courses (أو فرعياتها — v97)،
 * والمعلم بصلاحية تدريسية مقابلة — والنطاق نفسه يقيّد كل دور بمقرراته.
 */

router.get('/trash', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm(['teach_courses/edit_delete', 'teach_courses/create', 'teach_courses/lessons_media'], 'manage_courses'), async (req, res) => {
  try {
    // تنقية تلقائية للمنتهين + رفع اللقطات الناقصة (أفضل جهد بسقوف)
    let autoPurged = 0;
    try {
      const ap = await purgeExpiredCourseTrash({
        limit: 10,
        deletedBy: { id: req.user.id, username: req.user.username, role: req.user.role },
      });
      autoPurged = ap.purgedCount;
    } catch (e) {
      console.error('Course trash auto-purge failed (non-fatal):', String(e?.message || e).split('\n')[0]);
    }
    // «يتم تخزينهم جميعاً على الدرايف» — رفع اللقطات الناقصة عند فتح الأرشيف
    let snapshotsUploaded = 0;
    if (req.user.role === 'OWNER' || req.user.role === 'ADMIN') {
      try {
        const missing = await prisma.course.findMany({
          where: { deletedAt: { not: null }, trashSnapshotFileId: null, ...courseTrashScopeWhere(req.user) },
          orderBy: { deletedAt: 'desc' },
          take: 6,
        });
        for (const c of missing) {
          const fileId = await uploadCourseTrashSnapshot(c, {
            deletedBy: { id: req.user.id, username: req.user.username, role: req.user.role },
          });
          if (fileId) snapshotsUploaded += 1;
        }
      } catch (e) {
        console.error('Course trash snapshot backfill failed (non-fatal):', String(e?.message || e).split('\n')[0]);
      }
    }

    const rows = await prisma.course.findMany({
      where: { deletedAt: { not: null }, ...courseTrashScopeWhere(req.user) },
      orderBy: { deletedAt: 'desc' },
      select: {
        id: true, titleAr: true, titleEn: true, image: true, isFree: true,
        isPublished: true, teacherId: true, deletedAt: true,
        trashSnapshotFileId: true, trashSnapshotAt: true,
        teacher: { select: { id: true, nameAr: true, nameEn: true, color: true, subjectAr: true, subjectEn: true } },
        _count: { select: { lessons: true, enrollments: true, tests: true, materials: true, gradeColumns: true } },
      },
    });
    return res.json({
      ok: true,
      retentionDays: COURSE_TRASH_RETENTION_DAYS,
      autoPurged,
      snapshotsUploaded,
      driveReady: true, // الحارس الحقيقي في الرفع — الحالة لكل صف snapshotReady
      trash: rows.map((c) => ({
        id: c.id,
        title: { ar: c.titleAr, en: c.titleEn || c.titleAr },
        image: c.image,
        isFree: c.isFree,
        isPublished: c.isPublished,
        teacherId: c.teacherId,
        teacherName: c.teacher ? { ar: c.teacher.nameAr, en: c.teacher.nameEn || c.teacher.nameAr } : null,
        teacherColor: c.teacher?.color,
        deletedAt: c.deletedAt,
        purgeAt: c.deletedAt ? new Date(new Date(c.deletedAt).getTime() + COURSE_TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString() : null,
        snapshotReady: !!c.trashSnapshotFileId,
        snapshotAt: c.trashSnapshotAt,
        counts: {
          lessons: c._count?.lessons || 0,
          enrollments: c._count?.enrollments || 0,
          tests: c._count?.tests || 0,
          materials: c._count?.materials || 0,
          gradeColumns: c._count?.gradeColumns || 0,
        },
      })),
    });
  } catch (err) {
    console.error('Course trash list error:', err);
    return res.status(500).json({ error: 'Failed to load course archive' });
  }
});

router.post('/trash/restore', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm(['teach_courses/edit_delete', 'teach_courses/create'], 'manage_courses'), async (req, res) => {
  try {
    const { ids, all } = req.body || {};
    const useAll = all === true;
    if (!useAll && (!Array.isArray(ids) || ids.length === 0)) {
      return res.status(400).json({ error: 'Provide ids or all=true' });
    }
    if (!useAll && ids.length > COURSE_TRASH_PURGE_MAX) {
      return res.status(400).json({ error: `Too many ids (${ids.length}) — max ${COURSE_TRASH_PURGE_MAX} per call` });
    }

    const where = {
      deletedAt: { not: null },
      ...(useAll ? courseTrashScopeWhere(req.user) : { ...courseTrashScopeWhere(req.user), id: { in: ids } }),
    };
    const targets = await prisma.course.findMany({ where, select: { id: true, titleAr: true } });

    // المحددون خارج النطاق → skipped
    const skipped = [];
    if (!useAll) {
      const found = new Set(targets.map((c) => c.id));
      const seen = new Set();
      for (const id of ids) {
        if (!seen.has(id) && !found.has(id)) {
          skipped.push({ id, reason: 'Not found in archive or outside your scope' });
        }
        seen.add(id);
      }
    }

    let restored = 0;
    if (targets.length) {
      const upd = await prisma.course.updateMany({
        where: { id: { in: targets.map((c) => c.id) }, deletedAt: { not: null } },
        data: { deletedAt: null, trashSnapshotFileId: null, trashSnapshotAt: null },
      });
      restored = upd.count;
      catalogCache.clear(); // الكاتالوج المخبأ يتحدث فوراً
    }
    return res.json({ ok: true, restored, skipped });
  } catch (err) {
    console.error('Course trash restore error:', err);
    return res.status(500).json({ error: 'Failed to restore course archive' });
  }
});

router.post('/trash/purge', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm(['teach_courses/edit_delete'], 'manage_courses/create_courses'), async (req, res) => {
  try {
    const { ids, all } = req.body || {};
    const useAll = all === true;
    if (!useAll && (!Array.isArray(ids) || ids.length === 0)) {
      return res.status(400).json({ error: 'Provide ids or all=true' });
    }
    if (!useAll && ids.length > COURSE_TRASH_PURGE_MAX) {
      return res.status(400).json({ error: `Too many ids (${ids.length}) — max ${COURSE_TRASH_PURGE_MAX} per purge call` });
    }

    const where = {
      deletedAt: { not: null },
      ...(useAll ? courseTrashScopeWhere(req.user) : { ...courseTrashScopeWhere(req.user), id: { in: ids } }),
    };
    const targets = await prisma.course.findMany({
      where,
      select: { id: true, titleAr: true, trashSnapshotFileId: true },
    });
    if (targets.length > COURSE_TRASH_PURGE_MAX) {
      return res.status(400).json({ error: `Scope has ${targets.length} archived courses — purge in batches of ${COURSE_TRASH_PURGE_MAX}` });
    }

    const skipped = [];
    if (!useAll) {
      const found = new Set(targets.map((c) => c.id));
      const seen = new Set();
      for (const id of ids) {
        if (!seen.has(id) && !found.has(id)) {
          skipped.push({ id, reason: 'Not found in archive or outside your scope' });
        }
        seen.add(id);
      }
    }

    const deletedBy = { id: req.user.id, username: req.user.username, role: req.user.role };
    const { purged, skipped: purgeSkipped } = await purgeCoursesHard(targets, { deletedBy, snapshotMissing: true });
    catalogCache.clear();
    return res.json({ ok: true, purged: purged.length, purgedRows: purged, skipped: [...skipped, ...purgeSkipped] });
  } catch (err) {
    console.error('Course trash purge error:', err);
    return res.status(500).json({ error: 'Failed to purge course archive' });
  }
});

router.get('/trash/:id/snapshot', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm(['teach_courses/edit_delete', 'teach_courses/create', 'teach_courses/lessons_media'], 'manage_courses'), async (req, res) => {
  try {
    const { id } = req.params;
    const target = await prisma.course.findFirst({
      where: { id, deletedAt: { not: null }, ...courseTrashScopeWhere(req.user) },
      select: { id: true, titleAr: true, trashSnapshotFileId: true },
    });
    if (!target) return res.status(404).json({ error: 'Archived course not found' });
    if (!target.trashSnapshotFileId) {
      return res.status(400).json({ code: 'NO_SNAPSHOT', error: 'No Drive snapshot for this course yet' });
    }
    const { readJson } = await import('../utils/driveArchive.js');
    const payload = await readJson(target.trashSnapshotFileId);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="course-archive-${target.id}.json"`);
    return res.send(JSON.stringify(payload, null, 2));
  } catch (err) {
    if (err?.code === 'DRIVE_UNAVAILABLE' || err?.code === 'DRIVE_CORRUPT') {
      return res.status(502).json({ code: err.code, error: err.message });
    }
    console.error('Course snapshot error:', err);
    return res.status(500).json({ error: 'Failed to fetch snapshot' });
  }
});

/**
 * v100 — POST /api/courses/bulk-delete
 * إزالة جماعية للمقررات من شاشة المالك/الأدمن (بلاغ المالك):
 * «في شاشة الملك والأدمن لا يوجد حذف جماعي سواء للطلبة أو المقررات أو
 *  المدرسين. المطلوب إمكانية الحذف الجماعي للمدرسين والطلبة والمقررات
 *  من شاشة المالك والأدمن».
 * - بوابة OWNER/ADMIN بنفس حرس DELETE /:id (requireStaffPerm ←
 *   manage_courses/create_courses للأدمن أو الرئيسي) — المعلم خارج
 *   هذه النقطة عمداً: البلاغ طلب شاشتي المالك والأدمن حصراً.
 * - نطاق الأدمن مطابق لشاشة إدارة المقررات (scope=manage):
 *   يملك الرئيسي manage_courses ← كل المقررات، وإلا مقررات معلميه
 *   (createdByAdminId) أو ما يشارك في تدريسه — مطابق لبوابة DELETE
 *   /:id الفردية (v83/v99).
 * - { ids: [..] } للمحددين بالتشكبوكس أو { all: true } لكل المقررات
 *   في النطاق، سقف BULK_DELETE_MAX = 1000 لكل دفعة (الحذف الناعم نفسه
 *   updateMany خفيف — لقطات Drive للدفعات ≤ COURSE_TRASH_INLINE_SNAPSHOT_MAX
 *   فوراً والكبيرة تُرشَح عند التنقية)، والخارج عن النطاق في skipped
 *   بلا فشل كلي.
 * - الحذف ناعم (softDeleteCourses — v99): المقرر ينتقل إلى تبويب
 *   «الأرشيف» بكل علاقاته (دروس/مواد/اختبارات/بنوك/تسجيلات/أعمدة
 *   درجات/أكواد) قابل للاستعادة بالتشكبوكس خلال 30 يوماً، ولقطة Drive
 *   فورية للدفعات الصغيرة، والكاتالوج المخبأ يُبطل فوراً.
 */
router.post('/bulk-delete', requireAuth, requireRole('OWNER', 'ADMIN'), requireStaffPerm(['teach_courses/edit_delete'], 'manage_courses/create_courses'), async (req, res) => {
  // v100 — سقف الدفعة: الحذف الناعم updateMany خفيف (اللقطات الكبيرة عند التنقية)
  const BULK_DELETE_MAX = 1000;
  try {
    const { ids, all } = req.body || {};
    const useAll = all === true;

    if (!useAll && (!Array.isArray(ids) || ids.length === 0)) {
      return res.status(400).json({ error: 'Provide course ids or all=true' });
    }
    if (!useAll && ids.some((x) => typeof x !== 'string' || !x.trim())) {
      return res.status(400).json({ error: 'Invalid course ids' });
    }
    if (!useAll && ids.length > BULK_DELETE_MAX) {
      return res.status(400).json({ error: `Too many ids (${ids.length}) — max ${BULK_DELETE_MAX} per call` });
    }

    // نطاق الدور — مطابق لشاشة إدارة المقررات scope=manage وبوابة DELETE /:id
    let scopeWhere = {}; // v99 — الأرشيف خارج النطاق دائماً
    if (req.user.role === 'ADMIN') {
      const fullManage = Array.isArray(req.user.permissions)
        && req.user.permissions.includes('manage_courses');
      scopeWhere = fullManage
        ? { deletedAt: null }
        : {
            deletedAt: null,
            OR: [
              { teacher: { createdByAdminId: req.user.id } },
              { teachers: { some: { teacherId: req.user.id } } },
            ],
          };
    } else {
      scopeWhere = { deletedAt: null }; // OWNER
    }

    if (useAll) {
      const total = await prisma.course.count({ where: scopeWhere });
      if (total > BULK_DELETE_MAX) {
        return res.status(400).json({ error: `Scope too large (${total} courses) — delete in batches of ${BULK_DELETE_MAX}` });
      }
    }

    const targets = await prisma.course.findMany({
      where: useAll ? scopeWhere : { ...scopeWhere, id: { in: ids } },
      select: { id: true, titleAr: true, trashSnapshotFileId: true },
    });

    // المحددون خارج النطاق/المؤرشفون مسبقاً → skipped (لا فشل كلي)
    const skipped = [];
    if (!useAll) {
      const found = new Set(targets.map((c) => c.id));
      const seen = new Set();
      for (const id of ids) {
        if (!seen.has(id) && !found.has(id)) {
          skipped.push({ id, reason: 'Not found, already archived, or outside your scope' });
        }
        seen.add(id);
      }
    }

    let archived = 0;
    if (targets.length > 0) {
      const deletedBy = { id: req.user.id, username: req.user.username, role: req.user.role };
      archived = await softDeleteCourses(targets, { deletedBy });
      catalogCache.clear(); // الكاتالوج المخبأ يتحدث فوراً
    }
    return res.json({ ok: true, deleted: archived, archived, skipped });
  } catch (err) {
    console.error('Courses bulk delete error:', err);
    return res.status(500).json({ error: 'Failed to bulk delete courses' });
  }
});

/**
 * GET /api/courses/:id
 * Public. Returns course + lessons + teacher(s) + reviews.
 */
router.get('/:id', async (req, res) => {
  try {
    const lang = req.query.lang || 'ar';
    const course = await prisma.course.findUnique({
      where: { id: req.params.id },
      include: {
        teacher: true,
        teachers: { include: { teacher: true } },
        lessons: { orderBy: { order: 'asc' } },
        reviews: { include: { student: true }, orderBy: { createdAt: 'desc' } },
        // v86 — استعلام تفاصيل المقرر يستثني تسجيلات المحذوفين
        // v87 — والمُزالين من المقرر (الإزالة الناعمة)
        enrollments: { where: { student: { deletedAt: null }, removedAt: null }, select: { id: true } },
      },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    // v99 — المقرر المؤرشف لا يُقرأ من باب التفاصيل العام (استعده من الأرشيف أولاً)
    if (course.deletedAt) {
      return res.status(404).json({ error: 'Course not found', code: 'COURSE_ARCHIVED' });
    }

    // 🔐 SECURITY FIX (C7): إخفاء روابط الفيديو عن غير المصرح لهم
    // (الطاقم / المسجلون / مستخدمو المقررات المجانية المنشورة فقط).
    // v61 — باب المقرر المدفوع: التسجيل وحده لا يكفي، يلزم دفع مكتمل
    // أو كود وصول مفعّل سارٍ (أو منحة قديمة: مسجّل بلا أي كود لهذا
    // المقرر — طلاب ما قبل v61 لا يتأثرون). انتهاء الكود يُعيد القفل
    // والتمديد بكود جديد يفتحه مجدداً.
    // v122.4 — إعادة منطق v121-2: isFree/isPaidCourse مصدر الحقيقة (لا price>0).
    let canSeeLessonsContent = false;
    if (req.user) {
      if (await isCourseStaff(req.user, course)) {
        canSeeLessonsContent = true;
      } else if (course.isFree && course.isPublished) {
        canSeeLessonsContent = true;
      } else {
        const enr = await prisma.enrollment.findFirst({
          where: { studentId: req.user.id, courseId: course.id, removedAt: null }, // v87 — المُزال من المقرر لا يرى محتواه
          select: { id: true },
        });
        const st = await paidAccessState(prisma, req.user.id, course.id);
        if (!enr) {
          // v65 — كود «لجميع المقررات» المفعّل يفتح المقرر المدفوع المنشور
          // حتى بلا تسجيل مسبق (المقررات المستقبلية بعد التفعيل)
          canSeeLessonsContent = isPaidCourse(course) && course.isPublished && !!st.allCoursesCode;
        } else if (!isPaidCourse(course)) {
          canSeeLessonsContent = true;
        } else {
          canSeeLessonsContent = st.hasAccess;
        }
      }
    }

    const formatted = formatCourse(course, lang);
    formatted.lessonsList = course.lessons.map(l => ({
      id: l.id,
      title: { ar: l.titleAr, en: l.titleEn || l.titleAr },
      duration: l.duration,
      order: l.order,
      videoUrl: canSeeLessonsContent ? l.videoUrl : null,
      locked: !canSeeLessonsContent,
    }));
    formatted.reviewsList = course.reviews.map(r => ({
      id: r.id,
      rating: r.rating,
      comment: { ar: r.commentAr, en: r.commentEn },
      studentName: {
        ar: r.student.nameAr,
        en: r.student.nameEn || r.student.nameAr,
      },
      createdAt: r.createdAt,
    }));

    // v61 — حالة وصول الطالب للمقرر المدفوع (شريط «يتبقى X يوم» في الواجهة
    // وتنبيه التمديد قبل/بعد الانتهاء). للطاقم لا معنى لها فلا تُحسب.
    if (
      req.user && !['TEACHER', 'ADMIN', 'OWNER'].includes(req.user.role) &&
      isPaidCourse(course)
    ) {
      try {
        const st = await paidAccessState(prisma, req.user.id, course.id);
        const enrSt = await prisma.enrollment.findFirst({
          where: { studentId: req.user.id, courseId: course.id, removedAt: null }, // v87 — المُزال من المقرر بلا حالة وصول
          select: { id: true },
        });
        formatted.accessStatus = {
          paid: true,
          // v118 — المقرر المدفوع يتطلّب دفعًا مكتملًا أو كودًا سارٍيًا فقط؛
          // المنحة القديمة لم تَعُد تفتح وصولًا (حتى للمسجَّل بلا كود/دفع).
          hasAccess: st.hasPayment || !!st.activeCode || !!st.allCoursesCode,
          viaPayment: st.hasPayment,
          viaCode: !!st.activeCode,
          viaAllCourses: !!st.allCoursesCode,
          legacyGrant: st.legacyGrant && !!enrSt,
          expiresAt: st.expiresAt,
          daysLeft: st.daysLeft,
        };
      } catch { /* غير حرج — الواجهة تعمل بدونه */ }
    }

    return res.json({ course: formatted });
  } catch (err) {
    console.error('Get course error:', err);
    return res.status(500).json({ error: 'Failed to fetch course' });
  }
});

// ---------------------------------------------------------------------------
// b7 — إدارة طلاب المقرر من لوحة المعلم (وطاقم المقرر: أدمن/مالك/مشاركون)
// ---------------------------------------------------------------------------

/**
 * GET /api/courses/:id/students
 * Course staff only — قائمة الطلاب المسجلين في المقرر مع تقدم كل طالب.
 *
 * v26 — تقييم المنصة لكل طالب (evaluation):
 *   - درجات الأنشطة (GradeEntry على أعمدة كشف الدرجات) ← نسبة مجموع ما
 *     تحصل عليه الطالب إلى مجموع الدرجات النهائية لكل الأعمدة.
 *   - متوسط الاختبارات (TestAttempt مكتملة لاختبارات هذا المقرر) ← متوسط
 *     أفضل محاولة لكل اختبار (منطق الشهادات: أفضل محاولة هي المعتمدة).
 *   - حضور المحتوى = نسبة الدروس المكتملة (progress الموجود أصلاً).
 *   - المعادلة: وُجدت درجات/اختبارات ← التقييم = 60% درجات + 40% حضور؛
 *     لا توجد درجات ولا اختبارات ← التقييم مبدئي حسب حضور المحتوى فقط
 *     (hasGrades=false ليظهر التنبيه في الواجهة).
 *   - lastActivityAt: آخر تفاعل مسجّل (إتمام درس / تسليم اختبار / تعديل درجة).
 */
/**
 * v122.3 — تشخيص الوصول: يكشف بالضبط لماذا يُفتح/يُقفل المقرر لطالب معيّن.
 * استخدمه عند بلاغ «طالب يتصفّح بلا دفع»: يُعيد الحالة الكاملة للمقرر والطالب
 * والبوابات الخمس + نتيجة paidAccessState + سبب القرار.
 *
 * استدعاء: GET /courses/:id/access-diag?studentId=<userId> (طاقم فقط).
 */
router.get('/:id/access-diag', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm(['teach_courses/edit_delete', 'teach_courses/lessons_media'], 'manage_courses'), async (req, res) => {
  try {
    const courseId = req.params.id;
    const studentId = req.query.studentId;
    if (!studentId) return res.status(400).json({ error: 'studentId query param is required' });

    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, titleAr: true, isFree: true, price: true, priceAr: true, priceEn: true, currency: true, isPublished: true, deletedAt: true, protectContent: true, teacherId: true },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const student = await prisma.user.findUnique({
      where: { id: studentId },
      select: { id: true, nameAr: true, role: true },
    });
    if (!student) return res.status(404).json({ error: 'Student not found' });

    // v122.4 — استخدم isPaidCourse (مثل بوابة الدروس المُعادة) لا price>0،
    // ليعكس التشخيص القرار الفعلي للبوابة في نشرتك (isFree مصدر الحقيقة).
    const requiresPayment = isPaidCourse(course);
    const staff = await isCourseStaff(student, course);
    const enrollment = await prisma.enrollment.findFirst({
      where: { studentId, courseId, removedAt: null },
      select: { id: true, createdAt: true },
    });
    const st = await paidAccessState(prisma, studentId, courseId);

    // إعادة بناء قرارات البوابات كما في lessons/courses/enrollments/materials/tests/checkout
    let lessonsFullAccess = false, lessonsReason = '';
    if (staff) { lessonsFullAccess = true; lessonsReason = 'staff (isCourseStaff)'; }
    else if (!requiresPayment && course.isPublished) { lessonsFullAccess = true; lessonsReason = `free — numeric price is ${course.price} (<=0) so the platform treats it as FREE`; }
    else if (!enrollment) {
      lessonsFullAccess = requiresPayment && course.isPublished && !!st.allCoursesCode;
      lessonsReason = lessonsFullAccess ? 'all-courses code active (no enrollment needed)' : `not enrolled + no all-courses code → locked (requiresPayment=${requiresPayment})`;
    } else if (!requiresPayment) { lessonsFullAccess = true; lessonsReason = 'enrolled + price<=0 → free'; }
    else { lessonsFullAccess = st.hasAccess; lessonsReason = st.hasAccess ? 'enrolled + hasAccess (payment or active code)' : `enrolled but NO access (no completed payment, no active code) → LOCKED`; }

    return res.json({
      course: { id: course.id, titleAr: course.titleAr, isFree: course.isFree, priceNumeric: course.price, priceAr: course.priceAr, currency: course.currency, isPublished: course.isPublished, archived: !!course.deletedAt },
      student: { id: student.id, nameAr: student.nameAr, role: student.role },
      diagnosis: {
        requiresPayment,
        isCourseStaff: staff,
        enrolled: !!enrollment,
        enrollmentCreatedAt: enrollment?.createdAt || null,
        paidAccessState: st,
        gates: {
          lessonsFullAccess,
          lessonsReason,
          canSeeLessonsContent: lessonsFullAccess,
          canViewMaterials: staff || (lessonsFullAccess),
          enrollSelfService: requiresPayment ? 'payment-required (402)' : 'free-enroll-allowed',
          checkoutAllowed: requiresPayment ? 'yes' : 'rejected-as-free',
        },
      },
      // v122.3 — توصية آلية لسبب البلاغ
      verdict: !requiresPayment
        ? `⚠️ السعر الرقمي لهذا المقرر = ${course.price} (صفر). المنصة تعامله كمقرر مجاني تمامًا — الطالب يتصفّحه بحق. السبب: لم يُضبط السعر الرقمي (price) بل النص priceAr="${course.priceAr}" فقط. الحل: افتح المقرر في لوحة الإدارة وأدخل سعرًا رقميًا (priceAmount) ثم احفظ.`
        : (lessonsFullAccess
            ? (staff ? 'الطالب من طاقم المقرر (معلم/مشرف) — وصول شرعي.' : (st.hasPayment ? 'يوجد دفع مكتمل لهذا الطالب على المقرر — وصول شرعي.' : (st.allCoursesCode ? 'يوجد كود «جميع المقررات» مفعّل لهذا الطالب — وصول شرعي.' : (st.activeCode ? 'يوجد كود وصول سارٍ لهذا الطالب — وصول شرعي.' : 'وصول مفتوح لسبب غير معروف — راجع paidAccessState أعلاه.'))))
            : 'المقرر مدفوع والطالب مقفل (لا دفع/كود). لو كان يتصفّح فالخادم لم يُعِد تشغيله بعد — أعد تشغيل الخادم بعد تركيب v122.3.'),
    });
  } catch (err) {
    console.error('[access-diag]', err);
    return res.status(500).json({ error: 'diagnostic failed', detail: String(err?.message || err).split('\n')[0] });
  }
});

router.get('/:id/students', requireAuth, async (req, res) => {
  try {
    // v25 — نحمّل createdByAdminId للمعلم حتى يستطيع الأدمن (بلا manage_courses)
    // إدارة مقررات معلميه (كان select يقتصر على id+teacherId فيرجع 403 دائماً)
    const course = await prisma.course.findUnique({
      where: { id: req.params.id },
      select: { id: true, teacherId: true, teacher: { select: { createdByAdminId: true } } },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    // v99 — المقرر المؤرشف لا يُدار من بابه العادي (استعده من الأرشيف أولاً)
    if (course.deletedAt) return res.status(404).json({ error: 'Course not found', code: 'COURSE_ARCHIVED' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    const [enrollments, totalLessons] = await Promise.all([
      prisma.enrollment.findMany({
        where: { courseId: course.id, student: { deletedAt: null }, removedAt: null }, // v86 — المحذوف يختفي من قائمة المقرر + v87 — المُزال أيضاً
        include: {
          student: {
            select: { id: true, username: true, email: true, nameAr: true, nameEn: true, color: true },
          },
          lessonProgress: { select: { lessonId: true, completed: true, completedAt: true } },
        },
        orderBy: { enrolledAt: 'desc' },
      }),
      prisma.lesson.count({ where: { courseId: course.id } }),
    ]);

    // v59 — كتلة التقييم معزولة عن القائمة نفسها: أي خلل في جداول الدرجات
    // (GradeColumn/GradeEntry/TestAttempt — نقص بنية/ترقية غير مكتملة) كان
    // يسقط قائمة الطلاب كاملةً بـ 500 لكل الأدوار (معلم/أدمن/مالك). الآن
    // تفشل كتلة التقييم وحدها بصمت وتعود القائمة سليمة مع evaluationUnavailable
    // والتقييم المبدئي حسب حضور المحتوى فقط — والقائمة لا تموت أبداً.
    let gradeCols = [];
    let gradeEntries = [];
    let attempts = [];
    let evaluationUnavailable = false;
    try {
      [gradeCols, gradeEntries, attempts] = await Promise.all([
        // v26 — أعمدة كشف الدرجات (لحساب مجموع الدرجات النهائية)
        prisma.gradeColumn.findMany({
          where: { courseId: course.id },
          select: { id: true, maxScore: true },
        }),
        // v26 — درجات الأنشطة المسجّلة فقط (فارغة = لم تُسجل بعد)
        prisma.gradeEntry.findMany({
          where: { column: { courseId: course.id }, score: { not: null } },
          select: { studentId: true, columnId: true, score: true, updatedAt: true },
        }),
        // v26 — محاولات الاختبارات المكتملة لاختبارات هذا المقرر
        prisma.testAttempt.findMany({
          where: { test: { courseId: course.id }, status: { in: ['submitted', 'graded'] } },
          select: { studentId: true, testId: true, percentage: true, submittedAt: true, gradedAt: true },
        }),
      ]);
    } catch (evalErr) {
      console.error('Students evaluation block failed (list continues):', evalErr?.message || evalErr);
      evaluationUnavailable = true;
    }

    // v26 — فهارس حساب التقييم
    const totalMax = gradeCols.reduce((s, c) => s + (Number(c.maxScore) || 0), 0);
    // مجموع درجات كل طالب + آخر تعديل درجة
    const gradesSum = new Map();   // studentId → { total, count, lastAt }
    for (const g of gradeEntries) {
      const cur = gradesSum.get(g.studentId) || { total: 0, count: 0, lastAt: null };
      cur.total += Number(g.score) || 0;
      cur.count += 1;
      if (g.updatedAt && (!cur.lastAt || g.updatedAt > cur.lastAt)) cur.lastAt = g.updatedAt;
      gradesSum.set(g.studentId, cur);
    }
    // أفضل محاولة لكل (طالب، اختبار) — ثم المتوسط على الاختبارات المجتازة
    const bestByTest = new Map();  // `${studentId}|${testId}` → { pct, at }
    for (const a of attempts) {
      const key = `${a.studentId}|${a.testId}`;
      const at = a.gradedAt || a.submittedAt || null;
      const prev = bestByTest.get(key);
      if (!prev || a.percentage > prev.pct) bestByTest.set(key, { pct: Number(a.percentage) || 0, at });
    }
    const testsByStudent = new Map(); // studentId → { sum, n, lastAt }
    for (const [key, v] of bestByTest.entries()) {
      const sid = key.split('|')[0];
      const cur = testsByStudent.get(sid) || { sum: 0, n: 0, lastAt: null };
      cur.sum += v.pct;
      cur.n += 1;
      if (v.at && (!cur.lastAt || v.at > cur.lastAt)) cur.lastAt = v.at;
      testsByStudent.set(sid, cur);
    }

    return res.json({
      // v59 — true = كتلة التقييم (درجات/اختبارات) تعذرت ولا يؤثر على القائمة
      evaluationUnavailable,
      students: enrollments.map(e => {
        // درس مكتمل مرة واحدة يكفي (النقر المتكرر على إتمام لا يضاعف العدد)
        const completedSet = e.lessonProgress.filter(lp => lp.completed);
        const completed = new Set(completedSet.map(lp => lp.lessonId)).size;
        const progress = totalLessons === 0 ? 0 : Math.round((completed / totalLessons) * 100);

        // ---- v26 — حساب مكونات التقييم ----
        const gs = gradesSum.get(e.student.id);
        const ts = testsByStudent.get(e.student.id);
        const gradesPct = gs && totalMax > 0 ? Math.round((gs.total / totalMax) * 1000) / 10 : null;
        const testsPct = ts && ts.n > 0 ? Math.round((ts.sum / ts.n) * 10) / 10 : null;

        // مكوّن الدرجات = دمج درجات الأنشطة مع متوسط الاختبارات (60/40 إن وُجد الاثنان)
        let gradesComponent = null;
        if (gradesPct !== null && testsPct !== null) gradesComponent = 0.6 * gradesPct + 0.4 * testsPct;
        else if (gradesPct !== null) gradesComponent = gradesPct;
        else if (testsPct !== null) gradesComponent = testsPct;
        const hasGrades = gradesComponent !== null;

        // التقييم النهائي: 60% درجات + 40% حضور المحتوى — وإلا مبدئي بالحضور فقط
        const score = hasGrades
          ? Math.round((0.6 * gradesComponent + 0.4 * progress) * 10) / 10
          : (progress > 0 || completed > 0 ? progress : null);

        // آخر نشاط: أحدث (إتمام درس / تسليم اختبار / تعديل درجة)
        let lastActivityAt = null;
        for (const lp of completedSet) {
          if (lp.completedAt && (!lastActivityAt || lp.completedAt > lastActivityAt)) lastActivityAt = lp.completedAt;
        }
        if (ts?.lastAt && (!lastActivityAt || ts.lastAt > lastActivityAt)) lastActivityAt = ts.lastAt;
        if (gs?.lastAt && (!lastActivityAt || gs.lastAt > lastActivityAt)) lastActivityAt = gs.lastAt;

        return {
          enrollmentId: e.id,
          enrolledAt: e.enrolledAt,
          completedLessons: completed,
          totalLessons,
          progress,
          // v26 — التقييم ومكوناته
          evaluation: {
            score,                    // null = لا نشاط ولا درجات إطلاقاً
            hasGrades,                // false = تقييم مبدئي حسب الحضور فقط
            gradesPct,                // نسبة درجات الأنشطة (كشف الدرجات)
            gradesTotal: gs ? Math.round(gs.total * 100) / 100 : null,
            gradesMax: totalMax,
            testsPct,                 // متوسط أفضل المحاولات
            testsTaken: ts?.n || 0,
            contentPct: progress,     // حضور المحتوى = نسبة الدروس المكتملة
          },
          lastActivityAt,
          student: {
            id: e.student.id,
            username: e.student.username,
            email: e.student.email,
            name: { ar: e.student.nameAr, en: e.student.nameEn || e.student.nameAr },
            color: e.student.color,
          },
        };
      }),
    });
  } catch (err) {
    console.error('List course students error:', err);
    // v44 — نقص بنية القاعدة (جداول v23: GradeColumn/GradeEntry) يعطي 500 هنا
    // وحده لأن تقييم الطلاب (v26) هو الوحيد الذي يمسها ضمن قائمة الطلاب
    const schemaMsg = schemaErrorMessage(err);
    if (schemaMsg) return res.status(500).json({ error: schemaMsg });
    return res.status(500).json({ error: 'Failed to fetch course students' });
  }
});

// ---------------------------------------------------------------------------
// v61 — GET /api/courses/:id/students/export.xlsx
// تصدير بيانات طلاب المقرر المسجلين (أكسل) — لطاقم المقرر: م/الاسم/اسم
// المستخدم/البريد/تاريخ التسجيل/الدروس المكتملة/نسبة التقدم/التقييم.
// الطلاب بدون تسجيل في المقرر لا يظهرون هنا — لذلك استخدم /api/users/export.xlsx
// v78 — عزل كتلة التقييم كما في قائمة الطلاب (نمط v59): خلل الدرجات
// لا يموت به التصدير — البيانات الأساسية تصل دائماً.
// ---------------------------------------------------------------------------
router.get('/:id/students/export.xlsx', requireAuth, async (req, res) => {
  try {
    const course = await prisma.course.findUnique({
      where: { id: req.params.id },
      select: { id: true, titleAr: true, titleEn: true, teacherId: true, teacher: { select: { createdByAdminId: true } } },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    // v99 — المقرر المؤرشف لا يُصدَّر (استعده من الأرشيف أولاً)
    if (course.deletedAt) return res.status(404).json({ error: 'Course not found', code: 'COURSE_ARCHIVED' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    // v78 — الاستعلامات الأساسية أولاً: نفس استعلامي قائمة الطلاب العاملة
    // حرفياً (سجّلوا نجاحاً في الإنتاج) — بيانات الطلاب هي جوهر التقرير
    const [enrollments, totalLessons] = await Promise.all([
      prisma.enrollment.findMany({
        where: { courseId: course.id, student: { deletedAt: null }, removedAt: null }, // v86 — المحذوف يختفي من تقرير التصدير + v87 — المُزال أيضاً
        include: {
          student: { select: { id: true, username: true, email: true, nameAr: true, nameEn: true } },
          lessonProgress: { select: { lessonId: true, completed: true } },
        },
        orderBy: { enrolledAt: 'desc' },
      }),
      prisma.lesson.count({ where: { courseId: course.id } }),
    ]);

    // v78 — كتلة التقييم معزولة كما في قائمة الطلاب (نمط v59): أي خلل في
    // جداول الدرجات (نقص بنية / عميل قديم / خطأ عابر) لا يموت به التصدير
    // — أعمدة الدرجات تُفرّغ والملف يصل كاملاً ببيانات الطلاب، والخلل
    // يوثّق في ورقة «بيانات التقرير» بشفافية.
    let gradeCols = [];
    let gradeEntries = [];
    let evaluationUnavailable = false;
    try {
      [gradeCols, gradeEntries] = await Promise.all([
        prisma.gradeColumn.findMany({ where: { courseId: course.id }, select: { id: true, maxScore: true } }),
        prisma.gradeEntry.findMany({
          where: { column: { courseId: course.id }, score: { not: null } },
          select: { studentId: true, score: true },
        }),
      ]);
    } catch (evalErr) {
      console.error('Course students export evaluation block failed (export continues):', evalErr?.message || evalErr);
      evaluationUnavailable = true;
    }

    const totalMax = gradeCols.reduce((s, c) => s + (Number(c.maxScore) || 0), 0);
    const gradesSum = new Map();
    for (const g of gradeEntries) {
      gradesSum.set(g.studentId, (gradesSum.get(g.studentId) || 0) + (Number(g.score) || 0));
    }

    const header = ['م', 'اسم الطالب', 'اسم المستخدم', 'البريد الإلكتروني', 'تاريخ التسجيل', `الدروس المكتملة (من ${totalLessons})`, 'نسبة التقدم %', 'مجموع الدرجات', `النسبة من ${totalMax}`];
    const rows = [header];
    enrollments.forEach((e, i) => {
      const completed = e.lessonProgress.filter((lp) => lp.completed).length;
      const progress = totalLessons === 0 ? 0 : Math.round((completed / totalLessons) * 100);
      // v78 — خلل كتلة التقييم يفرّغ خليتي الدرجات فقط (undefined ← '') لا الملف كله
      const gsum = evaluationUnavailable ? undefined : gradesSum.get(e.student.id);
      rows.push([
        i + 1,
        e.student.nameAr || e.student.nameEn || e.student.username,
        e.student.username,
        e.student.email || '',
        e.enrolledAt ? new Date(e.enrolledAt).toLocaleDateString('ar-EG') : '',
        completed,
        progress,
        gsum !== undefined ? Math.round(gsum * 100) / 100 : '',
        gsum !== undefined && totalMax > 0 ? Math.round((gsum / totalMax) * 1000) / 10 : '',
      ]);
    });

    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 5 }, { wch: 26 }, { wch: 16 }, { wch: 30 }, { wch: 14 }, { wch: 20 }, { wch: 12 }, { wch: 12 }, { wch: 14 }];
    ws['!views'] = [{ RTL: true }];
    ws['!freeze'] = { xSplit: '0', ySplit: '1' };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'طلاب المقرر');

    const meta = [
      ['تقرير بيانات طلاب المقرر — منصة أكاديمية المعرفة التعليمية'],
      ['المقرر', course.titleAr || course.titleEn],
      ['تاريخ التصدير', new Date().toLocaleString('ar-EG')],
      ['عدد الطلاب', enrollments.length],
      // v78 — توثيق شفاف لو فرّغت أعمدة الدرجات عمداً
      ...(evaluationUnavailable ? [['ملاحظة', 'أعمدة الدرجات فرّغت في هذا التصدير لأن كتلة التقييم تعذّرت (نقص بنية أو خطأ عابر) — بيانات الطلاب كاملة وسليمة']] : []),
    ];
    const wsMeta = XLSX.utils.aoa_to_sheet(meta);
    wsMeta['!cols'] = [{ wch: 16 }, { wch: 90 }];
    wsMeta['!views'] = [{ RTL: true }];
    XLSX.utils.book_append_sheet(wb, wsMeta, 'بيانات التقرير');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="course-students.xlsx"');
    return res.send(buf);
  } catch (err) {
    console.error('Course students export error:', err);
    // v78 — رسالة بنية القاعدة الواضحة نفسها التي تستخدمها قائمة الطلاب
    // (P2021/P2022 ← توجيه عربي للفحص والإصلاح الذاتي) بدل الرسالة العامة
    const schemaMsg = schemaErrorMessage(err);
    if (schemaMsg) return res.status(500).json({ error: schemaMsg });
    return res.status(500).json({ error: 'Failed to export course students' });
  }
});

/**
 * POST /api/courses/:id/students
 * Course staff only — تسجيل طالب في المقرر يدوياً بالبريد أو اسم المستخدم.
 * Body: { query } — يبحث أولاً بالبريد ثم باسم المستخدم (دور STUDENT حصراً).
 */
router.post('/:id/students', requireAuth, requireStaffPerm('teach_students/add', ['manage_courses/enrollments', 'manage_students']), async (req, res) => { // v97 — بالفرعيات
  try {
    // v25 — نفس إصلاح نطاق الأدمن (teacher.createdByAdminId)
    const course = await prisma.course.findUnique({
      where: { id: req.params.id },
      select: { id: true, teacherId: true, teacher: { select: { createdByAdminId: true } } },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    // v99 — لا تسجيل جديد في مقرر مؤرشف (استعده من الأرشيف أولاً)
    if (course.deletedAt) return res.status(404).json({ error: 'Course not found', code: 'COURSE_ARCHIVED' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    const query = String(req.body?.query || '').trim().toLowerCase();
    if (!query) return res.status(400).json({ error: 'Email or username is required' });

    const student = await prisma.user.findFirst({
      where: {
        role: 'STUDENT',
        deletedAt: null, // v86 — لا تسجيل لحساب محذوف (استعده من السلة أولاً)
        OR: [{ email: query }, { username: query }],
      },
      select: { id: true, username: true, email: true, nameAr: true, nameEn: true, color: true },
    });
    if (!student) {
      return res.status(404).json({ error: 'No student found with this email/username' });
    }

    const existing = await prisma.enrollment.findFirst({
      where: { studentId: student.id, courseId: course.id },
      select: { id: true, removedAt: true },
    });
    if (existing && !existing.removedAt) {
      return res.status(409).json({ error: 'Student already enrolled in this course' });
    }
    // v87 — كان مسجلاً ثم أُزيل إزالة ناعمة (مزامنة الإكسل أو إزالة يدوية):
    // إعادة التسجيل تعيد تفعيل نفس الصف فيعود تقدمه وكل أنشطته كما كانت
    if (existing && existing.removedAt) {
      await prisma.enrollment.update({ where: { id: existing.id }, data: { removedAt: null } });
    } else {
      await prisma.enrollment.create({
        data: { studentId: student.id, courseId: course.id },
      });
    }

    return res.status(201).json({
      message: 'Student enrolled',
      student: {
        id: student.id,
        username: student.username,
        email: student.email,
        name: { ar: student.nameAr, en: student.nameEn || student.nameAr },
        color: student.color,
      },
    });
  } catch (err) {
    console.error('Enroll student by staff error:', err);
    return res.status(500).json({ error: 'Failed to enroll student' });
  }
});

/**
 * DELETE /api/courses/:id/students/:studentId
 * Course staff only — إزالة طالب من المقرر (تحكم المعلم في طلابه).
 */
router.delete('/:id/students/:studentId', requireAuth, requireStaffPerm('teach_students/add', ['manage_courses/enrollments', 'manage_students']), async (req, res) => { // v97 — بالفرعيات
  try {
    // v25 — نفس إصلاح نطاق الأدمن (teacher.createdByAdminId)
    const course = await prisma.course.findUnique({
      where: { id: req.params.id },
      select: { id: true, teacherId: true, teacher: { select: { createdByAdminId: true } } },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    const enrollment = await prisma.enrollment.findFirst({
      where: { courseId: course.id, studentId: req.params.studentId },
      select: { id: true, removedAt: true },
    });
    if (!enrollment) return res.status(404).json({ error: 'Enrollment not found' });

    // v87 — الإزالة الناعمة: الصف يبقى (تقدم الدروس/المواد/الاختبارات مرتبط به
    // كاسكيداً) فتحفظ أنشطة الطالب كلها، وتُخفيه من كل القوائم وتُلغي وصوله
    // لمحتوى المقرر (فلاتر removedAt: null) — وإعادة التسجيل تُعيد تفعيله.
    if (!enrollment.removedAt) {
      await prisma.enrollment.update({ where: { id: enrollment.id }, data: { removedAt: new Date() } });
    }
    return res.json({ message: 'Student removed' });
  } catch (err) {
    console.error('Remove student error:', err);
    return res.status(500).json({ error: 'Failed to remove student' });
  }
});

/**
 * POST /api/courses
 * Teacher or Admin or Owner. Body: course fields (+ teacherIds[] للمشاركين).
 */
router.post('/', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm('teach_courses/create', 'manage_courses/create_courses'), async (req, res) => { // v97 — بالفرعيات
  try {
    const {
      titleAr, titleEn, descAr, descEn, shortDescAr, shortDescEn,
      image, level, durationAr, durationEn, priceAr, priceEn, isFree, isPublished,
      teacherId, price, currency, teacherIds, protectContent,
    } = req.body;

    if (!titleAr || !descAr) {
      return res.status(400).json({ error: 'titleAr and descAr are required' });
    }

    // Teachers can only create courses for themselves;
    // OWNER can pick any teacher; ADMIN can only pick teachers they created
    const finalTeacherId = req.user.role === 'TEACHER'
      ? req.user.id
      : (teacherId || req.user.id);

    if (req.user.role === 'ADMIN' && finalTeacherId !== req.user.id) {
      const teacher = await prisma.user.findUnique({ where: { id: finalTeacherId } });
      if (!teacher || teacher.createdByAdminId !== req.user.id) {
        return res.status(403).json({ error: 'You can only assign teachers you created' });
      }
    }

    // المعلمون المشاركون (تدريس تعاوني)
    const participants = await validateParticipants(teacherIds, req.user, finalTeacherId);
    if (participants.error) return res.status(400).json({ error: participants.error });

    // v122.2 — تطبيع isFree من السعر لمنع الحالة المتناقضة (isFree=true+price>0)
    // التي كانت تفتح المقرر المدفوع كأنه مجاني. السعر هو مصدر الحقيقة.
    const normalizedPrice = price ? Number(price) : 0;
    const course = await prisma.course.create({
      data: {
        titleAr, titleEn, descAr, descEn, shortDescAr, shortDescEn,
        image, level: (level || 'BEGINNER').toUpperCase(),
        durationAr, durationEn, priceAr, priceEn,
        price: normalizedPrice,
        currency: currency || 'EGP',
        isFree: normalizedPrice > 0 ? false : (isFree ?? true),
        isPublished: isPublished ?? true,
        // v94 — قفل محتوى Drive بنسخ محمية (افتراضي: غير مقفل)
        protectContent: !!protectContent,
        teacherId: finalTeacherId,
        ...(participants.ids?.length
          ? { teachers: { create: participants.ids.map(tid => ({ teacherId: tid })) } }
          : {}),
      },
      include: COURSE_INCLUDE,
    });
    return res.status(201).json({ course: formatCourse(course) });
  } catch (err) {
    console.error('Create course error:', err);
    return res.status(500).json({ error: 'Failed to create course' });
  }
});

/**
 * PATCH /api/courses/:id
 * Primary teacher, co-teacher (participant), admin or owner.
 *   - المشارك يعدل محتوى المقرر لكن ممنوع منه تغيير قائمة المعلمين
 *     أو حذف المقرر (منع تسلّم الإدارة).
 *   - teacherIds يستبدل القائمة كاملة عند إرسالها.
 */
router.patch('/:id', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm(['teach_courses/create', 'teach_courses/edit_delete'], 'manage_courses/create_courses'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { id } = req.params;
    const existing = await prisma.course.findUnique({
      where: { id },
      include: { teacher: { select: { id: true, createdByAdminId: true } } },
    });
    if (!existing) return res.status(404).json({ error: 'Course not found' });
    // v99 — المقرر المؤرشف لا يُعدَّل من بابه العادي (استعده من الأرشيف أولاً)
    if (existing.deletedAt) return res.status(404).json({ error: 'Course not found', code: 'COURSE_ARCHIVED' });

    const isPrimary = req.user.role === 'TEACHER' && existing.teacherId === req.user.id;
    const isParticipant = req.user.role === 'TEACHER' && !isPrimary;

    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, existing))) {
      return res.status(403).json({ error: 'Not your course' });
    }
    // ADMIN scope
    if (req.user.role === 'ADMIN') {
      const teacher = await prisma.user.findUnique({ where: { id: existing.teacherId } });
      const inScope = teacher?.createdByAdminId === req.user.id
        || (Array.isArray(req.user.permissions) && req.user.permissions.includes('manage_courses'))
        || !!(await prisma.courseTeacher.findFirst({ where: { courseId: id, teacherId: req.user.id }, select: { id: true } }));
      if (!inScope) return res.status(403).json({ error: 'Course out of your scope' });
    }

    // المشارك: ممنوع تغيير قائمة المعلمين
    if (isParticipant && 'teacherIds' in req.body) {
      return res.status(403).json({ error: 'Only the primary teacher or administration can manage the teachers list' });
    }

    // v122.8 — تغيير المعلم الأساسي كان «حفظاً وهمياً» مضاعفاً (بلاغ المالك):
    // العميل لا يرسل teacherId أصلاً، وحتى لو أرسله فالحقل ليس في القائمة
    // البيضاء أدناه فيتجاهل بصمت ويظهر «نجاح». الآن يُقبل فعلياً:
    //   TEACHER: ممنوع نهائياً — تغيير المالك للمقرر قرار إداري.
    //   ADMIN: يقيّد بمعلميه الذين أنشأهم فقط (نفس قاعدة POST).
    //   OWNER: أي معلم.
    let newPrimaryId = null;
    if (req.body.teacherId !== undefined && req.body.teacherId !== existing.teacherId) {
      if (req.user.role === 'TEACHER') {
        return res.status(403).json({ error: 'Only administration can change the primary teacher' });
      }
      const nt = await prisma.user.findUnique({ where: { id: req.body.teacherId } });
      if (!nt || nt.role !== 'TEACHER') return res.status(400).json({ error: 'Target teacher not found' });
      if (req.user.role === 'ADMIN' && nt.createdByAdminId !== req.user.id) {
        return res.status(403).json({ error: 'You can only assign teachers you created' });
      }
      newPrimaryId = req.body.teacherId;
    }

    // استبدال قائمة المعلمين المشاركين (عملية واحدة ذرية)
    if (Array.isArray(req.body.teacherIds)) {
      const participants = await validateParticipants(req.body.teacherIds, req.user, existing.teacherId);
      if (participants.error) return res.status(403).json({ error: participants.error });

      const allowed = ['titleAr', 'titleEn', 'descAr', 'descEn', 'shortDescAr', 'shortDescEn', 'image', 'level', 'durationAr', 'durationEn', 'priceAr', 'priceEn', 'isFree', 'isPublished', 'price', 'currency', 'protectContent'];
      const data = {};
      for (const k of allowed) {
        if (req.body[k] !== undefined) {
          if (k === 'level') data[k] = req.body[k].toUpperCase();
          else if (k === 'price') data[k] = Number(req.body[k]);
          else if (k === 'protectContent') data[k] = !!req.body[k]; // v94 — منطقي دائماً
          else data[k] = req.body[k];
        }
      }

      // v122.8 — المعلم الأساسي الجديد لا يُعاد إدراجه مشاركاً (لا ازدواج في فريق التدريس)
      const participantIds = (participants.ids || []).filter((tid) => tid !== newPrimaryId);
      // v122.8 — عند تغيير الأساسي: الأساسي القديم عاد مرشحاً مشاركاً إن أُدرج
      // صراحةً في القائمة — كان يُستبعد داخل validateParticipants لأنه «الأساسي
      // وقت التحقق» فيفقد وصوله للمقرر كلياً بعد التبديل رغم إدراجه صراحةً.
      if (newPrimaryId && req.body.teacherIds.map(String).includes(existing.teacherId)) {
        participantIds.unshift(existing.teacherId);
      }
      const [, updated] = await prisma.$transaction([
        prisma.courseTeacher.deleteMany({ where: { courseId: id } }),
        prisma.course.update({
          where: { id },
          data: {
            ...(newPrimaryId ? { teacherId: newPrimaryId } : {}),
            ...data,
            ...(participantIds.length
              ? { teachers: { create: participantIds.map(tid => ({ teacherId: tid })) } }
              : {}),
          },
          include: COURSE_INCLUDE,
        }),
      ]);
      return res.json({ course: formatCourse(updated) });
    }

    const allowed = ['titleAr', 'titleEn', 'descAr', 'descEn', 'shortDescAr', 'shortDescEn', 'image', 'level', 'durationAr', 'durationEn', 'priceAr', 'priceEn', 'isFree', 'isPublished', 'price', 'currency', 'protectContent'];
    const data = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) {
        if (k === 'level') data[k] = req.body[k].toUpperCase();
        else if (k === 'price') data[k] = Number(req.body[k]);
        else if (k === 'protectContent') data[k] = !!req.body[k]; // v94 — منطقي دائماً
        else data[k] = req.body[k];
      }
    }
    // v122.2 — تطبيع isFree من السعر عند التحديث: لو ضُبط price>0 يُفرض isFree=false،
    // ولو price<=0 يُفرض isFree=true. يمنع الحالة المتناقضة (isFree=true+price>0)
    // التي كانت تفتح المقرر المدفوع كأنه مجاني. يُطبَّق فقط لو أُرسِل price فعلاً.
    if (data.price !== undefined) {
      data.isFree = Number(data.price) > 0 ? false : true;
    } else if (data.isFree !== undefined && data.isFree === true) {
      // طُلب isFree=true صراحةً بلا سعر → سعر 0 اتساقاً
      data.price = 0;
    }
    // v122.8 — تطبيق المعلم الأساسي الجديد + إزالة صف مشاركته إن وُجد (لا ازدواج)
    if (newPrimaryId) {
      data.teacherId = newPrimaryId;
      await prisma.courseTeacher.deleteMany({ where: { courseId: id, teacherId: newPrimaryId } });
    }

    const updated = await prisma.course.update({
      where: { id },
      data,
      include: COURSE_INCLUDE,
    });
    return res.json({ course: formatCourse(updated) });
  } catch (err) {
    console.error('Update course error:', err);
    return res.status(500).json({ error: 'Failed to update course' });
  }
});

/**
 * DELETE /api/courses/:id
 * المعلم الأساسي أو المشارك في التدريس، أو الأدمن/المالك — v83.
 * بلاغ المالك: «جميع المقررات يمكن حذفها» — كان المشارك ممنوعاً
 * (فلا يرى زر الحذف أصلاً) والآن له نفس بوابة PATCH (isCourseStaff).
 *
 * v99 — الحذف ناعم بدل النهائي (أرشيف المقررات — طلب المالك): يُختم
 * المقرر بـ deletedAt فيختفي من الكاتالوج وكل قوائم الطاقم ويُمنع من
 * التسجيل الجديد، وكل علاقاته تبقى في القاعدة سليمة قابلة للاستعادة
 * خلال 30 يوماً من شاشة الأرشيف (استعادة مخصصة بالتشكبوكس). لقطة Drive
 * كاملة تُرفع فوراً للحذف الفردي (أفضل جهد — فشلها لا يمنع شيئاً).
 */
router.delete('/:id', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm(['teach_courses/edit_delete', 'teach_courses/create'], 'manage_courses/create_courses'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { id } = req.params;
    const existing = await prisma.course.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: 'Course not found' });
    // v99 — مؤرشف مسبقاً؟ لا حذف مكرر — رسالة الأرشيف
    if (existing.deletedAt) {
      return res.status(409).json({ error: 'Course is already in the archive' });
    }

    // v83 — المعلم الأساسي أو المشارك في التدريس (نفس بوابة PATCH)
    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, existing))) {
      return res.status(403).json({ error: 'Only the course staff (primary or participant) or administration can delete the course' });
    }
    // ADMIN scope: can only delete courses whose teacher they created
    // (v83 — أو مقرر هو مشارك في تدريسه، بمواءمة PATCH)
    if (req.user.role === 'ADMIN') {
      const teacher = await prisma.user.findUnique({ where: { id: existing.teacherId } });
      const inScope = teacher?.createdByAdminId === req.user.id
        || (Array.isArray(req.user.permissions) && req.user.permissions.includes('manage_courses'))
        || !!(await prisma.courseTeacher.findFirst({ where: { courseId: id, teacherId: req.user.id }, select: { id: true } }));
      if (!inScope) return res.status(403).json({ error: 'Course out of your scope' });
    }

    const deletedBy = { id: req.user.id, username: req.user.username, role: req.user.role };
    const count = await softDeleteCourses([existing], { deletedBy });
    catalogCache.clear(); // الكاتالوج المخبأ يتحدث فوراً
    return res.json({ ok: true, archived: count, snapshotReady: !!existing.trashSnapshotFileId });
  } catch (err) {
    console.error('Delete course error:', err);
    return res.status(500).json({ error: 'Failed to delete course' });
  }
});

export default router;
