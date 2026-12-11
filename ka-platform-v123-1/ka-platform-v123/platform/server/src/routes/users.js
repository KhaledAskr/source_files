import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client'; // v89 — Prisma.join لقائمة IN الخام
import prisma from '../utils/prisma.js';
import { hashPassword, normalizeSetPassword } from '../utils/password.js'; // v82 — تعيين معياري (قصّ أطراف + أرقام لاتينية)
import { sanitizeUser } from '../utils/formatters.js';
import { assignStudentCode, backfillStudentCodes } from '../utils/studentCode.js'; // v107 — كود الطالب
import { withDbRetry } from '../utils/dbRetry.js';
import { paidAccessStateMany, isPaidCourse, codeStatus } from '../utils/access.js';
import { usernameError } from '../utils/username.js'; // v70 — مدقق موحد بدل القاعدة المحلية القديمة
import { isCourseStaff } from '../utils/courseAccess.js'; // v87 — بوابة إدارة المقرر للمزامنة
// v86 — سلة المحذوفات (حذف ناعم + لقطة Google Drive) + استيراد الحسابات من إكسل
import multer from 'multer';
import {
  TRASH_RETENTION_DAYS, TRASH_PURGE_MAX, TRASH_AUTO_PURGE_MAX,
  softDeleteUsers, purgeUsersHard, purgeExpiredTrash, trashScopeWhere,
  uploadUserTrashSnapshot, // v99 — رفع اللقطات الناقصة عند فتح الأرشيف
} from '../utils/userTrash.js';
import XLSX from 'xlsx';
import {
  requireAuth,
  requireRole,
  requireOwner,
  requirePermission,
  requireTeacherPermission, // v93 — صلاحيات المدرس (مجموعات مهام)
  ALL_PERMISSIONS,
  TEACHER_PERMISSIONS,
  permListHas, // v97 — فحص واعٍ للفرعيات (رئيسي/فرعي)
  validAdminKey, // v97 — صلاحية أدمن صالحة (رئيسية أو فرعية من الشجرة)
  ADMIN_PERM_TREE, // v97 — شجرة الصلاحيات الإدارية (تطبيع التخزين)
  serializeTeacherPermissions, // v93 — قصّ صلاحيات المدرس على حدود المانح
  mergeTeacherPermissions, // v95 — عند التعديل: حفظ ما خارج حدود المانح (لا سحب صامت)
  invalidateUserCache, // v82 — إبطال كاش attachUser فور تعيين/رست كلمات المرور
} from '../middleware/auth.js';

const router = Router();

/**
 * Helper: parse permissions array from request body into JSON string for storage.
 * Drops unknown permissions and dedupes.
 * v97 — يقبل مفاتيح الشجرة الفرعية ('رئيسي/فرعي')، يُسقط المجهول، ويُطبّع:
 * الفرعيات تحت مفتاح رئيسي حاضر تُسقَط (الرئيسي يمنحها كلها)، والمجموعة
 * التي اكتملت فرعياتها كلها تُخزَّن بالمفتاح الرئيسي (تخزين نظيف متوافق).
 */
function serializePermissions(arr) {
  if (!Array.isArray(arr)) return null;
  const clean = [...new Set(arr.filter((p) => validAdminKey(p)))];
  const normalized = [];
  for (const g of ADMIN_PERM_TREE) {
    const allSubs = g.subs.map((s) => `${g.key}/${s}`);
    if (clean.includes(g.key)) {
      normalized.push(g.key); // الرئيسي يمنح المجموعة كلها — تُسقَط الفرعيات
    } else if (allSubs.every((s) => clean.includes(s))) {
      normalized.push(g.key); // اكتملت الفرعيات ← تُخزَّن كرئيسي
    } else {
      for (const s of allSubs) if (clean.includes(s)) normalized.push(s);
    }
  }
  return JSON.stringify(normalized);
}

/**
 * Helper: returns a user object with permissions parsed back to array.
 */
function withPermissions(user) {
  if (!user) return null;
  const sanitized = sanitizeUser(user);
  if (sanitized) {
    if (sanitized.role === 'OWNER') {
      sanitized.permissions = ALL_PERMISSIONS;
    } else if (sanitized.role === 'TEACHER' && !sanitized.permissions) {
      // v93 — مدرس لم تُحدد صلاحياته قط (سابقو الإصدار) = كل الصلاحيات التدريسية
      sanitized.permissions = [...TEACHER_PERMISSIONS];
    } else if (sanitized.role === 'ADMIN' && !sanitized.permissions) {
      // v95 — أدمن سابق لحقلة الصلاحيات (null) = كل الصلاحيات (توافق رجعي
      // مع الفرض الخادمي — أدمن لم يضبطه المالك قط لا يفقد شاشاته فجأة)
      sanitized.permissions = [...ALL_PERMISSIONS];
    } else if (sanitized.permissions) {
      try {
        const arr = JSON.parse(sanitized.permissions);
        sanitized.permissions = Array.isArray(arr) ? arr : [];
      } catch {
        sanitized.permissions = [];
      }
    } else {
      sanitized.permissions = [];
    }
  }
  return sanitized;
}

/**
 * v54 — هل هذا الطالب ضمن نطاق هذا المعلم؟
 * نطاق المعلم = طالب مسجل في مقرر واحد على الأقل يدرّسه:
 *   أساسي (Course.teacherId) أو مشارك (CourseTeacher).
 * استعلام واحد فقط — بلا تحميل مقررات في الذاكرة.
 */
async function teacherOwnsStudent(teacherId, studentId) {
  const shared = await prisma.enrollment.findFirst({
    where: {
      studentId,
      removedAt: null, // v87 — المُزال من كل مقررات المعلم يخرج من نطاقه
      course: { OR: [{ teacherId }, { teachers: { some: { teacherId } } }] },
    },
    select: { id: true },
  });
  return !!shared;
}

/**
 * v70 — تحقق اسم المستخدم انتقل للمدقق الموحد utils/username.js:
 * 3..40 محرفاً — المسافات والرموز مسموحة عدا @ و < و > ومحارف التحكم
 * (مطلب المالك: الرفض القديم للمسافات والرموز كان عائقاً).
 * المواضع أدناه تستدعي usernameError المستورد مباشرة.
 */

/**
 * v95 — فحص صلاحية إدارية داخل المعالج: تُستخدم حيث تتوقف الصلاحية المطلوبة
 * على دور الحساب المستهدف (مدرس ← manage_teachers) ولا تُعرف قبل جلبه.
 * v97 — يقبل مفتاحاً واحداً أو مصفوفة «أي-من»، واعٍ للفرعيات عبر permListHas:
 * الرئيسي يمر بأي فرعية مفعّلة منه، والفرعي يمرّ بنفسه أو برئيسه.
 * يعيد true للمرور (المالك/المدرس/أدمن يملك الصلاحية)، ويرسل 403 ويعيد false
 * للأدمن البائن الصلاحية — إعمالاً لبنك الصلاحيات (كل صلاحية مجموعة مهام).
 */
function adminNeedsPerm(req, res, keys) {
  if (req.user?.role !== 'ADMIN') return true;
  const list = Array.isArray(req.user.permissions) ? req.user.permissions : [];
  const wanted = Array.isArray(keys) ? keys : [keys];
  if (wanted.some((k) => permListHas(list, k))) return true;
  res.status(403).json({ error: `Permission denied: ${wanted.join(' or ')}` });
  return false;
}

/**
 * GET /api/users
 * - OWNER: sees all users (optionally filtered by ?role=)
 * - ADMIN: sees users they created + self-registered users (createdByAdminId = null),
 *   optionally filtered by role. Cannot see OWNER or other ADMINs' created users.
 *
 * Query: ?role=TEACHER|STUDENT|ADMIN  &search=...
 */
router.get('/', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const { role, search } = req.query;
    // v95 — قائمة المعلمين من شاشة إدارة المعلمين ← صلاحية manage_teachers
    // (شاشة الطلاب متاحة لكل الأدمن دائماً بلا اشتراط — طلب صريح من المالك Task 61)
    if ((role || '').toUpperCase() === 'TEACHER' && !adminNeedsPerm(req, res, 'manage_teachers')) return undefined;
    // v25 — نطاق الأدمن: من أنشأه هو + المسجلون ذاتياً (createdByAdminId = null).
    // السابق كان يحصر القائمة في من أنشأه الأدمن فقط، فكان الطلاب الذين
    // سجلوا أنفسهم من صفحة التسجيل غير مرئيين إطلاقاً في «إدارة الطلاب».
    const where = {};

    if (req.user.role === 'ADMIN') {
      where.AND = [
        { OR: [{ createdByAdminId: req.user.id }, { createdByAdminId: null }] },
      ];
      // Admins cannot see OWNER accounts
      where.role = { not: 'OWNER' };
    }

    if (role) {
      const r = role.toUpperCase();
      // If owner asks for admins explicitly, return admins
      where.role = r;
    }
    where.deletedAt = null; // v86 — الحذف ناعم: المحذوف لا يظهر في قائمة المستخدمين
    if (search) {
      where.OR = [
        { username: { contains: search } },
        { email: { contains: search } },
        { nameAr: { contains: search } },
        { nameEn: { contains: search } },
      ];
    }
    const users = await prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { coursesTaught: true, coursesEnrolled: true } },
      },
    });
    return res.json({ users: users.map(withPermissions) });
  } catch (err) {
    console.error('List users error:', err);
    return res.status(500).json({ error: 'Failed to fetch users' });
  }
});

/**
 * v61 — GET /api/users/export.xlsx
 * تصدير بيانات المستخدمين (الطلاب افتراضياً) إلى أكسل — بنفس نطاق GET /:
 * OWNER يرى الجميع (مع فلتر ?role=) وADMIN يرى من أنشأه + المسجلون ذاتياً
 * (بلا OWNER). الأعمدة: م/الاسم/اسم المستخدم/البريد/الدور/عدد المقررات/تاريخ الانضمام.
 * هذا هو «تقرير بيانات الطلاب المسجلة» الذي طلبه المالك (أكسل)، وتقرير PDF
 * بنفس البيانات يُولَّد من الواجهة عبر نافذة الطباعة (printReport).
 */
router.get('/export.xlsx', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const { role, search } = req.query;
    const where = {};
    if (req.user.role === 'ADMIN') {
      where.AND = [
        { OR: [{ createdByAdminId: req.user.id }, { createdByAdminId: null }] },
      ];
      where.role = { not: 'OWNER' };
    }
    if (role) where.role = String(role).toUpperCase();
    where.deletedAt = null; // v86 — الحذف ناعم: المحذوف لا يظهر في التصدير
    if (search) {
      where.OR = [
        { username: { contains: search } },
        { email: { contains: search } },
        { nameAr: { contains: search } },
        { nameEn: { contains: search } },
      ];
    }

    const users = await prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { coursesTaught: true, coursesEnrolled: true } } },
    });

    const roleLabel = { OWNER: 'المالك', ADMIN: 'أدمن', TEACHER: 'معلم', STUDENT: 'طالب' };
    const header = ['م', 'الاسم', 'اسم المستخدم', 'البريد الإلكتروني', 'الدور', 'عدد المقررات', 'تاريخ الانضمام'];
    const rows = [header];
    users.forEach((u, i) => {
      const count = u.role === 'TEACHER' ? u._count.coursesTaught : u._count.coursesEnrolled;
      rows.push([
        i + 1,
        u.nameAr || u.nameEn || u.username,
        u.username,
        u.email || '',
        roleLabel[u.role] || u.role,
        count || 0,
        (u.joinDate || u.createdAt || new Date()).toLocaleDateString('ar-EG'),
      ]);
    });

    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 5 }, { wch: 26 }, { wch: 16 }, { wch: 30 }, { wch: 10 }, { wch: 14 }, { wch: 16 }];
    ws['!views'] = [{ RTL: true }];
    ws['!freeze'] = { xSplit: '0', ySplit: '1' };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'الطلاب');

    const meta = [
      ['تقرير بيانات الطلاب المسجلة — منصة أكاديمية المعرفة التعليمية'],
      ['تاريخ التصدير', new Date().toLocaleString('ar-EG')],
      ['الفلاتر', `role=${role || 'الكل'}  search=${search || '—'}`],
      ['عدد السجلات', users.length],
      ['صادره', req.user.nameAr || req.user.username],
    ];
    const wsMeta = XLSX.utils.aoa_to_sheet(meta);
    wsMeta['!cols'] = [{ wch: 16 }, { wch: 90 }];
    wsMeta['!views'] = [{ RTL: true }];
    XLSX.utils.book_append_sheet(wb, wsMeta, 'بيانات التقرير');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="platform-users.xlsx"');
    return res.send(buf);
  } catch (err) {
    console.error('Users export error:', err);
    return res.status(500).json({ error: 'Failed to export users' });
  }
});

/**
 * GET /api/users/admins
 * OWNER only — list all ADMIN accounts (with their permissions).
 */
router.get('/admins', requireAuth, requireOwner, async (_req, res) => {
  try {
    const admins = await prisma.user.findMany({
      where: { role: 'ADMIN', deletedAt: null }, // v86 — الحذف ناعم
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, username: true, email: true, nameAr: true, nameEn: true,
        role: true, permissions: true, ownerId: true, color: true,
        createdAt: true, joinDate: true,
        _count: { select: { createdUsers: true } },
      },
    });
    return res.json({ admins: admins.map(withPermissions) });
  } catch (err) {
    console.error('List admins error:', err);
    return res.status(500).json({ error: 'Failed to fetch admins' });
  }
});

/**
 * v62 — GET /api/users/students
 * دليل الطلاب المستقل — شاشة إدارة الطلاب بلا المرور عبر المقررات:
 *   OWNER: كل الطلاب | ADMIN: من أنشأه + المسجلون ذاتياً | TEACHER: طلاب مقرراته
 * بحث ?search= في (اسم المستخدم/البريد/الاسم عربي/إنجليزي) — وعدّاد مقررات كل طالب.
 */
router.get('/students', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), async (req, res) => {
  try {
    const { search } = req.query;
    const where = { role: 'STUDENT', deletedAt: null }; // v86 — الحذف ناعم

    if (req.user.role === 'ADMIN') {
      // نفس نطاق GET / — من أنشأه الأدمن + المسجلون ذاتياً (بلا OWNER أصلاً بالفلتر)
      where.AND = [{ OR: [{ createdByAdminId: req.user.id }, { createdByAdminId: null }] }];
    } else if (req.user.role === 'TEACHER') {
      // v54 — نطاق المعلم: طالب مسجل في مقرر يدرّسه أساسياً أو مشاركاً
      // (علاقة المستخدم بالتسجيلات اسمها coursesEnrolled في المخطط)
      where.coursesEnrolled = {
        some: { course: { OR: [{ teacherId: req.user.id }, { teachers: { some: { teacherId: req.user.id } } }] } },
      };
    }

    if (search) {
      const s = String(search).trim();
      if (s) {
        where.AND = [...(where.AND || [])];
        where.AND.push({
          OR: [
            { username: { contains: s } },
            { email: { contains: s } },
            { nameAr: { contains: s } },
            { nameEn: { contains: s } },
          ],
        });
      }
    }

    const users = await withDbRetry(() => prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, username: true, email: true, nameAr: true, nameEn: true,
        phone: true, nationalId: true,
        color: true, avatar: true, joinDate: true, createdAt: true,
        _count: { select: { coursesEnrolled: true } },
      },
    }));

    return res.json({
      students: users.map((u) => ({
        id: u.id,
        username: u.username,
        email: u.email || '',
        phone: u.phone || '',
        nationalId: u.nationalId || '',
        name: { ar: u.nameAr, en: u.nameEn || u.nameAr },
        color: u.color,
        avatar: u.avatar,
        joinDate: u.joinDate || u.createdAt,
        coursesCount: u._count?.coursesEnrolled || 0,
      })),
    });
  } catch (err) {
    console.error('Students directory error:', err?.message?.split('\n')[0]);
    if (/P1[07]|P20|ECONN|ETIMEDOUT|Connection/i.test(`${err?.code || ''}${err?.message || ''}`)) {
      return res.status(503).json({ error: 'Temporary server load — please retry in a moment' });
    }
    return res.status(500).json({ error: 'Failed to fetch students directory' });
  }
});

/**
 * v62 — GET /api/users/:id/profile
 * ملف الطالب الشامل: بيانات الحساب + كل المقررات المنضم لها مع:
 *   نوع المقرر (مجاني/مدفوع) + تاريخ الانضمام + تقدمه + آخر نشاط
 *   + للمقررات المدفوعة: حالة الوصول وصلاحية الكود (ينتهي متى؟ كم يوم بقي؟)
 * الصلاحيات: OWNER أي طالب — ADMIN نفس نطاق PATCH — TEACHER طلاب مقرراته (v54).
 * كتلة التقييم معزولة try/catch (درس v59): أي خلل في جداول الدرجات لا يسقط الملف.
 */
router.get('/:id/profile', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), async (req, res) => {
  try {
    const { id } = req.params;
    const target = await withDbRetry(() => prisma.user.findUnique({
      where: { id, deletedAt: null }, // v86 — ملف حساب محذوف → 404 (استعده من السلة أولاً)
      select: {
        id: true, username: true, email: true, nameAr: true, nameEn: true,
        phone: true, nationalId: true,
        color: true, avatar: true, role: true, joinDate: true, createdAt: true,
        createdByAdminId: true,
      },
    }));
    if (!target) return res.status(404).json({ error: 'User not found' });
    if (target.role === 'OWNER') return res.status(403).json({ error: 'Not allowed' });

    // ---- نطاق الرؤية (نفس قواعد PATCH /:id وv54) ----
    if (req.user.role === 'ADMIN') {
      if (target.role === 'OWNER' || target.role === 'ADMIN') {
        return res.status(403).json({ error: 'Admins cannot view admin or owner profiles' });
      }
      // v25 — نفس قاعدة PATCH: الطلاب المسجلون ذاتياً (بلا منشئ) في نطاق كل الأدمن
      const manageable =
        target.createdByAdminId === req.user.id ||
        (target.role === 'STUDENT' && !target.createdByAdminId);
      if (!manageable) {
        return res.status(403).json({ error: 'You can only view profiles of users in your scope' });
      }
    }
    if (req.user.role === 'TEACHER') {
      if (target.role !== 'STUDENT') return res.status(403).json({ error: 'Teachers can only view student profiles' });
      if (!(await teacherOwnsStudent(req.user.id, target.id))) {
        return res.status(403).json({ error: 'You can only view profiles of students enrolled in your courses' });
      }
    }

    const [enrollments, evaluationUnavailable] = await withDbRetry(() => loadProfileEnrollments(id));

    // ---- حالة الوصول للمقررات المدفوعة (استعلامان اثنان لكل المقررات) ----
    const paidIds = enrollments.filter((e) => e.course.__paid).map((e) => e.courseId);
    let accessMap = new Map();
    if (paidIds.length > 0) {
      try {
        accessMap = await paidAccessStateMany(prisma, id, paidIds);
      } catch (accErr) {
        console.error('Profile access state failed (profile continues):', accErr?.message?.split('\n')[0]);
      }
    }

    const courses = enrollments.map((e) => serializeProfileEnrollment(e, accessMap));
    const paidCount = courses.filter((c) => c.course.type === 'paid').length;
    const freeCount = courses.length - paidCount;
    const avgProgress = courses.length
      ? Math.round(courses.reduce((s, c) => s + (c.progress || 0), 0) / courses.length)
      : 0;

    return res.json({
      evaluationUnavailable,
      user: {
        id: target.id,
        username: target.username,
        email: target.email || '',
        phone: target.phone || '',
        nationalId: target.nationalId || '',
        name: { ar: target.nameAr, en: target.nameEn || target.nameAr },
        color: target.color,
        avatar: target.avatar,
        role: target.role,
        joinDate: target.joinDate || target.createdAt,
      },
      summary: { courses: courses.length, free: freeCount, paid: paidCount, avgProgress },
      enrollments: courses,
    });
  } catch (err) {
    console.error('Student profile error:', err?.message?.split('\n')[0]);
    if (/P1[07]|P20|ECONN|ETIMEDOUT|Connection/i.test(`${err?.code || ''}${err?.message || ''}`)) {
      return res.status(503).json({ error: 'Temporary server load — please retry in a moment' });
    }
    return res.status(500).json({ error: 'Failed to fetch student profile' });
  }
});

/** v62 — تحميل تسجيلات الطالب لملفه + حساب التقييم معزولاً (درس v59) */
async function loadProfileEnrollments(studentId) {
  const enrollments = await prisma.enrollment.findMany({
    where: { studentId, removedAt: null }, // v87 — ملف الطالب يعرض التسجيلات الفعالة فقط
    include: {
      course: {
        select: {
          id: true, titleAr: true, titleEn: true, image: true,
          isFree: true, price: true, priceAr: true, priceEn: true, isPublished: true,
          teacher: { select: { nameAr: true, nameEn: true } },
          lessons: { select: { id: true } },
        },
      },
      lessonProgress: { select: { lessonId: true, completed: true, completedAt: true } },
    },
    orderBy: { enrolledAt: 'desc' },
  });
  // وسم داخلي مؤقت: مدفوع/مجاني (لا يُخرج للعميل كما هو)
  for (const e of enrollments) e.course.__paid = isPaidCourse(e.course);

  let evaluationUnavailable = false;
  try {
    const courseIds = enrollments.map((e) => e.courseId);
    if (courseIds.length > 0) {
      const [gradeCols, gradeEntries, attempts] = await Promise.all([
        prisma.gradeColumn.findMany({
          where: { courseId: { in: courseIds } },
          select: { courseId: true, maxScore: true },
        }),
        prisma.gradeEntry.findMany({
          where: { studentId, column: { courseId: { in: courseIds } }, score: { not: null } },
          select: { columnId: true, score: true, updatedAt: true, column: { select: { courseId: true } } },
        }),
        prisma.testAttempt.findMany({
          where: { studentId, test: { courseId: { in: courseIds } }, status: { in: ['submitted', 'graded'] } },
          select: { testId: true, percentage: true, submittedAt: true, gradedAt: true, test: { select: { courseId: true } } },
        }),
      ]);

      // max لكل مقرر + مجموع درجات الطالب لكل مقرر
      const maxByCourse = new Map();
      for (const c of gradeCols) maxByCourse.set(c.courseId, (maxByCourse.get(c.courseId) || 0) + (Number(c.maxScore) || 0));
      const gradesByCourse = new Map(); // courseId → { total, lastAt }
      for (const g of gradeEntries) {
        const cid = g.column.courseId;
        const cur = gradesByCourse.get(cid) || { total: 0, lastAt: null };
        cur.total += Number(g.score) || 0;
        if (g.updatedAt && (!cur.lastAt || g.updatedAt > cur.lastAt)) cur.lastAt = g.updatedAt;
        gradesByCourse.set(cid, cur);
      }
      // أفضل محاولة لكل اختبار ثم المتوسط لكل مقرر
      const bestByTest = new Map(); // testId → { pct, at, courseId }
      for (const a of attempts) {
        const prev = bestByTest.get(a.testId);
        const at = a.gradedAt || a.submittedAt || null;
        if (!prev || (Number(a.percentage) || 0) > prev.pct) {
          bestByTest.set(a.testId, { pct: Number(a.percentage) || 0, at, courseId: a.test.courseId });
        }
      }
      const testsByCourse = new Map(); // courseId → { sum, n, lastAt }
      for (const { pct, at, courseId } of bestByTest.values()) {
        const cur = testsByCourse.get(courseId) || { sum: 0, n: 0, lastAt: null };
        cur.sum += pct;
        cur.n += 1;
        if (at && (!cur.lastAt || at > cur.lastAt)) cur.lastAt = at;
        testsByCourse.set(courseId, cur);
      }

      const evalByCourse = new Map();
      for (const e of enrollments) {
        const cid = e.courseId;
        const totalMax = maxByCourse.get(cid) || 0;
        const gs = gradesByCourse.get(cid);
        const ts = testsByCourse.get(cid);
        const gradesPct = gs && totalMax > 0 ? Math.round((gs.total / totalMax) * 1000) / 10 : null;
        const testsPct = ts && ts.n > 0 ? Math.round((ts.sum / ts.n) * 10) / 10 : null;
        let gradesComponent = null;
        if (gradesPct !== null && testsPct !== null) gradesComponent = 0.6 * gradesPct + 0.4 * testsPct;
        else if (gradesPct !== null) gradesComponent = gradesPct;
        else if (testsPct !== null) gradesComponent = testsPct;
        evalByCourse.set(cid, {
          hasGrades: gradesComponent !== null,
          gradesComponent, // دمج الدرجات والاختبارات 60/40 — يدخل معادلة التقييم النهائي
          gradesPct,
          gradesTotal: gs ? Math.round(gs.total * 100) / 100 : null,
          gradesMax: totalMax,
          testsPct,
          testsTaken: ts?.n || 0,
          lastGradeAt: gs?.lastAt || ts?.lastAt || null,
        });
      }
      // يُستهلك في serializeProfileEnrollment عبر خاصية مؤقتة على enrollment
      for (const e of enrollments) e.__evaluation = evalByCourse.get(e.courseId) || null;
    }
  } catch (evalErr) {
    console.error('Profile evaluation block failed (profile continues):', evalErr?.message?.split('\n')[0]);
    evaluationUnavailable = true;
  }
  return [enrollments, evaluationUnavailable];
}

/** v62 — تسجيل واحد في ملف الطالب → الشكل النهائي للعميل */
function serializeProfileEnrollment(e, accessMap) {
  const completedSet = e.lessonProgress.filter((lp) => lp.completed);
  const completed = new Set(completedSet.map((lp) => lp.lessonId)).size;
  const totalLessons = e.course.lessons.length;
  const progress = totalLessons === 0 ? 0 : Math.round((completed / totalLessons) * 100);

  let lastActivityAt = null;
  for (const lp of completedSet) {
    if (lp.completedAt && (!lastActivityAt || lp.completedAt > lastActivityAt)) lastActivityAt = lp.completedAt;
  }
  const ev = e.__evaluation || null;
  if (ev?.lastGradeAt && (!lastActivityAt || ev.lastGradeAt > lastActivityAt)) lastActivityAt = ev.lastGradeAt;

  const paid = !!e.course.__paid;
  const acc = paid ? accessMap.get(e.courseId) : null;

  return {
    enrollmentId: e.id,
    enrolledAt: e.enrolledAt,
    completedAt: e.completedAt,
    progress,
    completedLessons: completed,
    totalLessons,
    lastActivityAt,
    course: {
      id: e.course.id,
      title: { ar: e.course.titleAr, en: e.course.titleEn || e.course.titleAr },
      image: e.course.image,
      type: paid ? 'paid' : 'free',
      price: e.course.price,
      priceText: { ar: e.course.priceAr, en: e.course.priceEn },
      isPublished: e.course.isPublished,
      teacherName: {
        ar: e.course.teacher?.nameAr || null,
        en: e.course.teacher?.nameEn || e.course.teacher?.nameAr || null,
      },
    },
    evaluation: ev ? {
      score: ev.hasGrades
        ? Math.round((0.6 * (ev.gradesComponent ?? 0) + 0.4 * progress) * 10) / 10
        : (progress > 0 || completed > 0 ? progress : null),
      hasGrades: ev.hasGrades,
      gradesPct: ev.gradesPct,
      gradesTotal: ev.gradesTotal,
      gradesMax: ev.gradesMax,
      testsPct: ev.testsPct,
      testsTaken: ev.testsTaken,
      contentPct: progress,
    } : null,
    access: paid ? {
      paid: true,
      hasAccess: acc ? acc.hasAccess : true, // تعذر حساب الحالة ← لا نحتجز العرض
      viaPayment: acc ? acc.hasPayment : false,
      viaCode: acc ? !!acc.activeCode : false,
      legacyGrant: acc ? acc.legacyGrant : false,
      status: acc ? acc.status : null,
      expiresAt: acc ? acc.expiresAt : null,
      daysLeft: acc ? acc.daysLeft : null,
      code: acc?.latestCode ? {
        id: acc.latestCode.id,
        code: acc.latestCode.code,
        status: (acc.activeCode && acc.latestCode.id === acc.activeCode.id) ? 'active' : codeStatus(acc.latestCode),
        activatedAt: acc.latestCode.activatedAt,
        expiresAt: acc.latestCode.expiresAt,
        durationDays: acc.latestCode.durationDays,
      } : null,
    } : { paid: false },
  };
}

/**
 * POST /api/users
 * - OWNER: can create ADMIN, TEACHER, or STUDENT. Sets ownerId=self when creating ADMIN.
 * - ADMIN: can only create TEACHER or STUDENT. Sets createdByAdminId=self.
 *
 * Body: { username, email, password, role, nameAr, nameEn?, subjectAr?, subjectEn?,
 *         bioAr?, bioEn?, color?, permissions?: string[] (only for ADMIN role) }
 */
router.post('/', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const {
      username, email, password, role, nameAr, nameEn,
      phone, nationalId,
      subjectAr, subjectEn, bioAr, bioEn, color, permissions,
    } = req.body;

    if (!username || !email || !password || !nameAr) {
      return res.status(400).json({ error: 'username, email, password, nameAr are required' });
    }
    // v123 — تحقق صيغة البريد
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''))) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }
    // v82 — التحقق والتخزين على الشكل المعياري (قصّ أطراف + أرقام لاتينية)
    const setPw = normalizeSetPassword(password);
    if (setPw.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const normalizedRole = (role || 'TEACHER').toUpperCase();

    // Permission check: ADMIN cannot create ADMIN or OWNER
    if (req.user.role === 'ADMIN' && (normalizedRole === 'ADMIN' || normalizedRole === 'OWNER')) {
      return res.status(403).json({ error: 'Admins cannot create admin or owner accounts' });
    }
    // v95 — إنشاء حساب مدرس من شاشة المعلمين ← manage_teachers (بنك الصلاحيات:
    // «إنشاء المعلمين · تعديلهم · حذفهم · صلاحياتهم التدريسية»). شاشة الطلاب
    // متاحة لكل الأدمن دائماً بلا اشتراط — طلب صريح من المالك (Task 61).
    // v97 — الفرض بالفرعيات: إنشاء المدرس ← manage_teachers/add_teachers
    // (يمر بها الرئيسي أو الفرعي نفسه)، وإنشاء الطالب ← add_students.
    if (req.user.role === 'ADMIN' && normalizedRole === 'TEACHER'
      && !adminNeedsPerm(req, res, 'manage_teachers/add_teachers')) return undefined;
    if (req.user.role === 'ADMIN' && normalizedRole === 'STUDENT'
      && !adminNeedsPerm(req, res, 'manage_students/add_students')) return undefined;
    if (normalizedRole === 'OWNER') {
      return res.status(403).json({ error: 'Cannot create owner accounts via this endpoint' });
    }

    // Uniqueness check
    const existing = await prisma.user.findFirst({
      where: { OR: [{ username }, { email }] },
    });
    if (existing) {
      // v86 — تعارض مع حساب في السلة؟ رسالة أوضح بدل الارتطام الصامت
      if (existing.deletedAt) {
        return res.status(409).json({ error: 'Username or email belongs to a trashed account — restore it from the trash first' });
      }
      return res.status(409).json({ error: 'Username or email already exists' });
    }

    // Build data based on role and creator
    const data = {
      username,
      email,
      phone: phone || null,
      nationalId: nationalId || null,
      passwordHash: await hashPassword(setPw), // v82 — شكل معياري
      role: normalizedRole,
      nameAr,
      nameEn: nameEn || null,
      subjectAr: subjectAr || null,
      subjectEn: subjectEn || null,
      bioAr: bioAr || null,
      bioEn: bioEn || null,
      color: color || '#0891B2',
    };
    // v91 — الطالب المُنشأ يدوياً («إضافة طالب») يبدي بحساب كلمة مرور
    // افتراضية أعطتها الإدارة — كلمة الملف والكلمة المرسلة بالرست — فيُجبَر
    // على تغييرها أول دخول (بوابة الإجبار). المدرس/الأدمن خارج الإجبار
    // (حسابات إدارة يحدد المالك سياسة كلماتها).
    if (normalizedRole === 'STUDENT') {
      data.mustChangePassword = true;
    }

    if (normalizedRole === 'ADMIN' && req.user.role === 'OWNER') {
      // Owner creating an admin: link to owner, store permissions
      data.ownerId = req.user.id;
      data.permissions = serializePermissions(permissions);
    } else if (normalizedRole === 'TEACHER' || normalizedRole === 'STUDENT') {
      // Admin (or owner) creating teacher/student: link to creator
      data.createdByAdminId = req.user.id;
      // v93 — المدرس يُنشأ بصلاحياته التدريسية (تشكبوكس) في حدود صلاحيات المانح:
      // بلا تمرير الحقل يبقى null = كل الصلاحيات (توافق رجعي مع سلوك الإضافة القديم)
      if (normalizedRole === 'TEACHER' && permissions !== undefined) {
        data.permissions = serializeTeacherPermissions(permissions, req.user);
      }
    }

    const user = await prisma.user.create({ data });
    // v107 — كود الطالب الفريد للطالب المُنشأ يدويًا
    if (user.role === 'STUDENT') user.studentCode = await assignStudentCode(user.id);
    return res.status(201).json({ user: withPermissions(user) });
  } catch (err) {
    console.error('Create user error:', err);
    return res.status(500).json({ error: 'Failed to create user' });
  }
});

/**
 * PATCH /api/users/:id
 * - OWNER: can edit anyone (including admins and their permissions).
 * - ADMIN: can edit only users they created (createdByAdminId = me).
 *   Cannot edit OWNER or other ADMIN accounts.
 * v54 - TEACHER: can edit STUDENT accounts enrolled in his courses
 *   (primary or co-teacher) — profile fields only (no subject/bio).
 * v54 - username changes are validated (3-40, via utils/username.js — v70 allows
 *   spaces and symbols except @ < >) and unique,
 *   and the OWNER account is excluded (its identity lives in the services portal).
 */
router.patch('/:id', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireTeacherPermission('teach_students'), async (req, res) => {
  try {
    const { id } = req.params;
    const target = await prisma.user.findUnique({ where: { id, deletedAt: null } }); // v86 — المحذوف غير قابل للتعديل
    if (!target) return res.status(404).json({ error: 'User not found' });

    // Scope checks
    if (req.user.role === 'ADMIN') {
      if (target.role === 'OWNER' || target.role === 'ADMIN') {
        return res.status(403).json({ error: 'Admins cannot edit admin or owner accounts' });
      }
      // v95 — تعديل بيانات/صلاحيات مدرس من شاشة المعلمين ← manage_teachers
      // v97 — بالفرعيات: التعديل ← manage_teachers/edit_teachers (أو الرئيسي)
      if (target.role === 'TEACHER' && !adminNeedsPerm(req, res, 'manage_teachers/edit_teachers')) return undefined;
      // v97 — تعديل بيانات طالب ← manage_students/edit_students (أو الرئيسي)
      if (target.role === 'STUDENT' && !adminNeedsPerm(req, res, 'manage_students/edit_students')) return undefined;
      // v25 — الطالب المسجل ذاتياً (بلا منشئ) قابل للإدارة من كل الأدمن،
      // وإلا بقيت حسابات التسجيل الذاتي خارج نطاق أي أدمن للأبد.
      const manageable =
        target.createdByAdminId === req.user.id ||
        (target.role === 'STUDENT' && !target.createdByAdminId);
      if (!manageable) {
        return res.status(403).json({ error: 'You can only edit users you created' });
      }
    }

    // v54 — المعلم: تعديل طلابه فقط (مسجل في مقرر يدرّسه أساسياً أو مشاركاً)
    if (req.user.role === 'TEACHER') {
      if (target.role !== 'STUDENT') {
        return res.status(403).json({ error: 'Teachers can only edit student accounts' });
      }
      if (!(await teacherOwnsStudent(req.user.id, target.id))) {
        return res.status(403).json({ error: 'You can only edit students enrolled in your courses' });
      }
    }

    // v54 — المعلم يعدل بيانات الطالب الشخصية فقط (الحقول الأكاديمية للمعلمين)
    const allowed = req.user.role === 'TEACHER'
      ? ['username', 'email', 'nameAr', 'nameEn', 'phone', 'nationalId', 'color', 'avatar']
      : ['username', 'email', 'nameAr', 'nameEn', 'phone', 'nationalId', 'subjectAr', 'subjectEn', 'bioAr', 'bioEn', 'color', 'avatar'];
    const data = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) data[k] = req.body[k];
    }

    // v54 — تحقق اسم المستخدم: قواعد موحدة + فريدية + لا يُغير حساب المالك
    // (هويته تُدار من بوابة الخدمات ومزامنة الدخول الموحد — درس v53)
    if (data.username !== undefined) {
      if (target.role === 'OWNER') {
        return res.status(403).json({ error: 'Owner account is managed by the services portal — change it there' });
      }
      const clean = String(data.username).trim();
      const uerr = usernameError(clean);
      if (uerr) return res.status(400).json({ error: uerr });
      if (clean === target.username) {
        delete data.username; // بلا تغيير فعلي — لا فحص فريدية ولا تحديث
      } else {
        const taken = await prisma.user.findUnique({ where: { username: clean } });
        if (taken) return res.status(409).json({ error: 'Username already taken' });
        data.username = clean;
      }
    }

    // Optional password reset
    if (req.body.password) {
      // v54 — كلمة مرور حساب المالك تُدار من البوابة حصراً (مزامنة الهوية الموحدة)
      if (target.role === 'OWNER') {
        return res.status(403).json({ error: 'Owner account is managed by the services portal — change it there' });
      }
      if (req.body.password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
      }
      // v82 — التخزين بالشكل المعياري (قصّ أطراف + أرقام لاتينية)
      data.passwordHash = await hashPassword(normalizeSetPassword(req.body.password));
      // v91 — كلمة التعديل اليدوي كالرست وكلمة الملف: كلمة افتراضية أعطتها
      // الإدارة للطالب فتُجبَر تغييرها أول دخول (بوابة الإجبار) — والمدرس/
      // الأدمن خارج الإجبار كما في POST /.
      if (target.role === 'STUDENT') {
        data.mustChangePassword = true;
        data.defaultPasswordExpiresAt = null;
      }
    }

    // Owner can update permissions on ADMIN accounts
    if (req.user.role === 'OWNER' && target.role === 'ADMIN' && req.body.permissions !== undefined) {
      data.permissions = serializePermissions(req.body.permissions);
    }

    // v93 — صلاحيات المدرس: الأدمن/المالك يعدّلها من شاشة المدرسين
    // (تشكبوكس) — الخادم يقصّها على حدود صلاحيات الأدمن المانح دائماً.
    // طلب المعلم (المدرس الآخر) يتجاهَل — حقل الصلاحيات ليس ضمن allowed له.
    // v95 — الدمج عند التعديل: صلاحيات المدرس القائمة خارج حدود المانح
    // (منحها المالك) تُحفَظ كما هي — تعديل بيانات الأدمن لا يسحبها صامتاً.
    if ((req.user.role === 'OWNER' || req.user.role === 'ADMIN')
      && target.role === 'TEACHER' && req.body.permissions !== undefined) {
      data.permissions = mergeTeacherPermissions(req.body.permissions, target.permissions, req.user);
      // إبطال الكاش كي تظهر الصلاحيات الجديدة فوراً على مسارات التدريس
      invalidateUserCache(id);
    }

    if (data.email) {
      const existing = await prisma.user.findUnique({ where: { email: data.email } });
      if (existing && existing.id !== id) {
        return res.status(409).json({ error: 'Email already in use' });
      }
    }

    const updated = await prisma.user.update({ where: { id }, data });
    return res.json({ user: withPermissions(updated) });
  } catch (err) {
    console.error('Update user error:', err);
    return res.status(500).json({ error: 'Failed to update user' });
  }
});

/**
 * PATCH /api/users/:id/reset-password
 * - OWNER: can reset anyone's password (except OWNER accounts — portal-managed).
 * - ADMIN: can reset only for users they created (TEACHER/STUDENT only).
 * v54 - TEACHER: can reset passwords of STUDENTS enrolled in his courses
 *   (primary or co-teacher) — بلا الحاجة لكلمة المرور القديمة (reset حقيقي).
 * v91 - الكلمة المعينة هنا كلمةٌ افتراضية مؤقتة: mustChangePassword=true
 *   بلا سقف صلاحية — يظهر لصاحبها إجبارياً شاشة تغيير الكلمة عند دخوله
 *   القادم (بلاغ المالك: الكلمة المرسلة للطالب لعمل رست تلزمه التغيير).
 */
router.patch('/:id/reset-password', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireTeacherPermission('teach_students'), async (req, res) => {
  try {
    const { id } = req.params;
    const { newPassword } = req.body;
    // v82 — الشكل المعياري المخزَّن (قصّ أطراف + أرقام لاتينية) عليه التحقق
    const setPw = normalizeSetPassword(newPassword);
    if (!setPw || setPw.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const target = await prisma.user.findUnique({ where: { id, deletedAt: null } }); // v86 — المحذوف لا يُرست (استعده أولاً)
    if (!target) return res.status(404).json({ error: 'User not found' });

    // v54 — حساب المالك تديره بوابة الخدمات (هوية موحدة) — لا reset من هنا
    if (target.role === 'OWNER') {
      return res.status(403).json({ error: 'Owner account is managed by the services portal — change it there' });
    }

    // v95 — رست كلمة مرور مدرس من شاشة المعلمين ← manage_teachers (طلاب الشاشة
    // مفتوحة لكل الأدمن — Task 61 — ففحص المدرس فقط هنا)
    // v97 — بالفرعيات: رست كلمة المدرس ← edit_teachers، ورست كلمة الطالب ←
    // manage_students/student_passwords (أو الرئيسي في الحالتين).
    if (req.user.role === 'ADMIN' && target.role === 'TEACHER'
      && !adminNeedsPerm(req, res, 'manage_teachers/edit_teachers')) return undefined;
    if (req.user.role === 'ADMIN' && target.role === 'STUDENT'
      && !adminNeedsPerm(req, res, 'manage_students/student_passwords')) return undefined;

    // v54 — المعلم: طلابه فقط (مسجل في مقرر يدرّسه أساسياً أو مشاركاً)
    if (req.user.role === 'TEACHER') {
      if (target.role !== 'STUDENT') {
        return res.status(403).json({ error: 'Teachers can only reset student passwords' });
      }
      if (!(await teacherOwnsStudent(req.user.id, target.id))) {
        return res.status(403).json({ error: 'You can only reset passwords for students enrolled in your courses' });
      }
    }

    if (req.user.role === 'ADMIN') {
      if (target.role === 'OWNER' || target.role === 'ADMIN') {
        return res.status(403).json({ error: 'Admins cannot reset admin or owner passwords' });
      }
      // v25 — نفس قاعدة PATCH: الطلاب المسجلون ذاتياً في نطاق كل الأدمن
      const manageable =
        target.createdByAdminId === req.user.id ||
        (target.role === 'STUDENT' && !target.createdByAdminId);
      if (!manageable) {
        return res.status(403).json({ error: 'You can only reset passwords for users you created' });
      }
    }

    await prisma.user.update({
      where: { id },
      // v91 — كلمة الرست الفردي كلمةٌ افتراضية مؤقتة أيضاً (بلاغ المالك:
      // الكلمة المرسلة للطالب لعمل رست تلزمه بتغييرها أول دخول — بوابة
      // الإجبار) — بلا سقف صلاحية (الرست لا يحمل فترة) فلا يُمنع الدخول
      // بها أبداً، ويُمسح الإجبار فور تغييرها من البوابة.
      data: {
        passwordHash: await hashPassword(setPw), // v82 — شكل معياري
        mustChangePassword: true,
        defaultPasswordExpiresAt: null,
        refreshTokenVersion: { increment: 1 }, // v123 — إبطال جلسات التجديد السابقة
      },
    });
    // v82 — إبطال كاش attachUser فوراً حتى لا تعيد /auth/me أعلاماً قديمة
    // (نمط v80 نفسه المستخدم بعد تغيير /auth/password)
    invalidateUserCache(id);
    return res.json({ ok: true });
  } catch (err) {
    console.error('Reset password error:', err);
    return res.status(500).json({ error: 'Failed to reset password' });
  }
});

/**
 * v80 — POST /api/users/bulk-password
 * إعادة تعيين/تعديل كلمات المرور لطلاب دفعة واحدة — ثلاثة نطاقات:
 *   ids    (الافتراضي، سلوك v79): مصفوفة معرفات محددة بالتشيك بوكس — حتى 100/طلب
 *          والعميل يقسم الدفعات 25/طلب مع تتبع تقدم.
 *   all    (v80): كل الطلبة في نطاق المستدعي بطلب واحد على الخادم —
 *          OWNER: كل الطلاب، ADMIN: مِن أنشأهم + المسجلون ذاتياً (بلا منشئ)،
 *          TEACHER: طلاب مقرراته (أساسي أو مشارك).
 *   course (v80): طلاب مقرر محدد (courseId) بحدود الأدوار نفسها أعلاه،
 *          والمعلم يجب أن يملك هذا المقرر أساسياً أو مشاركة.
 * Body: { ids?: string[], scope?: 'ids'|'all'|'course', courseId?: string,
 *         mode: 'fixed' | 'random', password?: string, validityDays?: number }
 *   - fixed  : كلمة موحدة يحددها المستدعي — هاش واحد ثم updateMany واحد (سريع لأي عدد)
 *   - random : كلمة آمنة مختلفة لكل طالب — تُعاد بالاستجابة مرة واحدة للعرض/النسخ
 *              (حروف وأرقام بلا 0/O/1/l/I الملتبسة — 8 خانات) — محدودة بـ 150
 *              طالباً للنطاقات all/course و100 للـ ids (حماية زمن التنفيذ).
 *   - validityDays (v80/v91): اختيارية (1..365) — الإجبار الآن دائم في كل رست
 *              (v91): mustChangePassword=true يُضبط في كل الأحوال فيظهر للطالب
 *              إجبارياً شاشة تغيير الكلمة عند دخوله (بوابة العميل غير القابلة
 *              للتجاوز)، وvalidityDays تضيف فوق ذلك سقف صلاحية (default-
 *              PasswordExpiresAt = الآن + المدة) يُمنع بعده الدخول بالكلمة
 *              حتى تعيّن الإدارة كلمة جديدة.
 * النطاق لكل طالب مستهدف (ids) = قواعد PATCH /:id/reset-password حرفياً:
 *   - OWNER  : أي حساب غير OWNER (بوابة الخدمات تدير المالك).
 *   - ADMIN  : غير OWNER/ADMIN — مِن إنشائه أو طالب مسجل ذاتياً (بلا منشئ).
 *   - TEACHER: طلاب فقط ضمن مقرراته (أساسي أو مشارك).
 * والنطاقات all/course تبني مرشّح القاعدة بنفس القواعد مسبقاً.
 * الخارج عن النطاق لا يوقف البقية — يظهر في failed بالسبب، والمعدَّل في results.
 * الاستجابة: { ok, changed, results:[{id,username,nameAr,password?}], failed:[{id,username,nameAr,error}] }
 */
// بلا 0 O 1 l I — منع الالتباس عند قراءتها/إعادة كتابتها ورقياً
const BULK_PW_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
function generateBulkPassword(length = 8) {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += BULK_PW_ALPHABET[bytes[i] % BULK_PW_ALPHABET.length];
  return out;
}

// v80 — سقوف أمان النطاق الجماعي (all/course): الحد الكلي للمرشّحين،
// والوضع العشوائي أقل لأنه هاش bcrypt لكل كلمة مختلفة تسلسلياً —
// فوق ذلك يهدد مهلة الدالة الباردة على الاستضافة.
const BULK_SCOPE_MAX_TOTAL = 5000;
const BULK_SCOPE_MAX_RANDOM = 150;

router.post('/bulk-password', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireTeacherPermission('teach_students'), async (req, res) => {
  try {
    const scope = ['ids', 'all', 'course'].includes(req.body?.scope) ? req.body.scope : 'ids';
    const mode = req.body?.mode === 'random' ? 'random' : 'fixed';
    // v82 — الكلمة الموحدة تُطبَّع قبل التحقق والتخزين (قصّ الأطراف + توحيد الأرقام
    // الهندية/الفارسية إلى لاتينية) فلا تُخزَّن مسافة طرفية بالخطأ من نافذة الرست
    // ثم تفشل مطابقة الدخول الحرفية لدى الطالب — وعمود الدخول متسامح أيضاً (v82).
    const password = normalizeSetPassword(typeof req.body?.password === 'string' ? req.body.password : '');

    // v80 — فترة صلاحية الكلمة الافتراضية (أيام 1..365): اختيارية — غيابها =
    // سلوك v79 حرفياً (كلمة دائمة بلا إجبار تغيير عند الدخول).
    let validityDays = null;
    if (req.body?.validityDays !== undefined && req.body?.validityDays !== null && req.body?.validityDays !== '') {
      validityDays = Math.floor(Number(req.body.validityDays));
      if (!Number.isFinite(validityDays) || validityDays < 1 || validityDays > 365) {
        return res.status(400).json({ error: 'validityDays must be an integer between 1 and 365' });
      }
    }
    const expiresAt = validityDays
      ? new Date(Date.now() + validityDays * 24 * 60 * 60 * 1000)
      : null;
    // v91 — أي رست جماعي (بأي وضع وبأي نطاق) يُعامل كلمته كلمةً افتراضية
    // تلزم صاحبها بتغييرها عند الدخول (بوابة الإجبار غير القابلة للتجاوز)
    // — سدًا لطلب المالك: «عند دخول الطالب بكلمة المرور الافتراضية …
    // المرسلة عن طريق الإيميل لعمل رست يجب أن يظهر له إجبارياً شاشة
    // تغيير الباسوورد». وvalidityDays يضيف فوق الإجبار سقف صلاحية يمنع
    // الدخول بالكلمة بعد انتهائها (دلالة v80 نفسها عند تمريرها).
    const pwFlags = { mustChangePassword: true, defaultPasswordExpiresAt: expiresAt };

    // v97 — الرست الجماعي لكلمات مرور الطلاب ← manage_students/student_passwords
    // (أو الرئيسي) — إعمالاً لشجرة الصلاحيات الفرعية.
    if (req.user.role === 'ADMIN'
      && !adminNeedsPerm(req, res, 'manage_students/student_passwords')) return undefined;

    if (scope === 'ids') {
      // ---------- مسار v79: معرفات صريحة + حراس الأدوار لكل طالب ----------
      const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
      const ids = [...new Set(rawIds.filter((x) => typeof x === 'string' && x.trim()))];
      if (ids.length === 0) {
        return res.status(400).json({ error: 'ids array is required' });
      }
      if (ids.length > 100) {
        return res.status(400).json({ error: 'Maximum 100 ids per request' });
      }
      if (mode === 'fixed' && password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
      }

      // جلب المستهدفين دفعة واحدة — الغائب يُدرج في failed
      const targets = await prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null } }); // v86 — المحذوف خارج الرست
      const byId = new Map(targets.map((u) => [u.id, u]));
      const allowed = [];
      const failed = [];
      const miss = (u, error) => failed.push({ id: u.id, username: u.username, nameAr: u.nameAr, error });

      for (const id of ids) {
        const target = byId.get(id);
        if (!target) {
          failed.push({ id, username: null, nameAr: null, error: 'User not found' });
          continue;
        }
        // v79 — نفس حرس المالك: حساب المالك تديره بوابة الخدمات
        if (target.role === 'OWNER') {
          miss(target, 'Owner account is managed by the services portal — change it there');
          continue;
        }
        // نفس نطاق PATCH /:id/reset-password لكل دور
        if (req.user.role === 'TEACHER') {
          if (target.role !== 'STUDENT') {
            miss(target, 'Teachers can only reset student passwords');
            continue;
          }
          if (!(await teacherOwnsStudent(req.user.id, target.id))) {
            miss(target, 'You can only reset passwords for students enrolled in your courses');
            continue;
          }
        }
        if (req.user.role === 'ADMIN') {
          if (target.role === 'OWNER' || target.role === 'ADMIN') {
            miss(target, 'Admins cannot reset admin or owner passwords');
            continue;
          }
          // v25 — الطلاب المسجلون ذاتياً (بلا منشئ) في نطاق كل الأدمن
          const manageable =
            target.createdByAdminId === req.user.id ||
            (target.role === 'STUDENT' && !target.createdByAdminId);
          if (!manageable) {
            miss(target, 'You can only reset passwords for users you created');
            continue;
          }
        }
        allowed.push(target);
      }

      if (allowed.length === 0) {
        return res.json({ ok: true, changed: 0, results: [], failed });
      }

      const results = [];
      let changed = 0;

      if (mode === 'fixed') {
        // هاش واحد + تحديث واحد — نفس الكلمة لكل المحددين بلا حلقة هايش ثقيلة
        const passwordHash = await hashPassword(password);
        const upd = await prisma.user.updateMany({
          where: { id: { in: allowed.map((u) => u.id) } },
          data: { passwordHash, ...pwFlags },
        });
        changed = upd.count || 0;
        for (const u of allowed) {
          results.push({ id: u.id, username: u.username, nameAr: u.nameAr });
          invalidateUserCache(u.id); // v82 — لا أعلام قديمة في /auth/me
        }
      } else {
        // كلمة مختلفة لكل طالب — تسلسلية (bcryptjs غير متزامن بلا جمود الحلقة)
        for (const u of allowed) {
          const pw = generateBulkPassword(8);
          await prisma.user.update({
            where: { id: u.id },
            data: { passwordHash: await hashPassword(pw), ...pwFlags },
          });
          invalidateUserCache(u.id); // v82 — لا أعلام قديمة في /auth/me
          results.push({ id: u.id, username: u.username, nameAr: u.nameAr, password: pw });
          changed += 1;
        }
      }

      return res.json({ ok: true, changed, results, failed });
    }

    // ---------- v80: نطاق all/course — مرشّح القاعدة مبنى بقواعد الدور ----------
    const courseId = typeof req.body?.courseId === 'string' ? req.body.courseId.trim() : '';
    if (scope === 'course' && !courseId) {
      return res.status(400).json({ error: 'courseId is required for course scope' });
    }
    if (mode === 'fixed' && password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const where = { role: 'STUDENT', deletedAt: null }; // v86 — الحذف ناعم
    if (req.user.role === 'ADMIN') {
      // نفس نطاق الأدمن: مِن أنشأه + المسجلون ذاتياً (بلا منشئ) — v25
      where.OR = [{ createdByAdminId: req.user.id }, { createdByAdminId: null }];
    } else if (req.user.role === 'TEACHER') {
      // نطاق المعلم: مسجل في مقرر أساسي أو مشارك له؛ وفي نطاق المقرر
      // يجب أن يملك هذا المقرر تحديداً (أساسي أو مشارك)
      const tScope = { OR: [{ teacherId: req.user.id }, { teachers: { some: { teacherId: req.user.id } } }] };
      if (scope === 'course') {
        const ownsCourse = await prisma.course.findFirst({
          where: { id: courseId, ...tScope },
          select: { id: true },
        });
        if (!ownsCourse) {
          return res.status(403).json({ error: 'You can only reset passwords for students enrolled in your courses' });
        }
        where.coursesEnrolled = { some: { course: { id: courseId, ...tScope } } };
      } else {
        where.coursesEnrolled = { some: { course: tScope } };
      }
    }
    if (scope === 'course' && req.user.role !== 'TEACHER') {
      where.coursesEnrolled = { some: { courseId } };
    }

    const total = await prisma.user.count({ where });
    if (total > BULK_SCOPE_MAX_TOTAL) {
      return res.status(400).json({ error: `Scope too large (${total} students) — select students manually instead` });
    }
    if (mode === 'random' && total > BULK_SCOPE_MAX_RANDOM) {
      return res.status(400).json({
        error: `Random mode covers up to ${BULK_SCOPE_MAX_RANDOM} students — use a fixed password for larger scopes`,
      });
    }

    const targets = await prisma.user.findMany({
      where,
      select: { id: true, username: true, nameAr: true },
      orderBy: { username: 'asc' },
    });

    if (targets.length === 0) {
      return res.json({ ok: true, changed: 0, results: [], failed: [] });
    }

    const results = [];
    let changed = 0;

    if (mode === 'fixed') {
      const passwordHash = await hashPassword(password);
      const upd = await prisma.user.updateMany({
        where: { id: { in: targets.map((u) => u.id) } },
        data: { passwordHash, ...pwFlags },
      });
      changed = upd.count || 0;
      for (const t of targets) invalidateUserCache(t.id); // v82 — لا أعلام قديمة في /auth/me
    } else {
      // عشوائي — النطاق مسبقاً ≤ 150 (فحص أعلاه) لضمان زمن تنفيذ آمن
      for (const t of targets) {
        const pw = generateBulkPassword(8);
        const u = await prisma.user.update({
          where: { id: t.id },
          data: { passwordHash: await hashPassword(pw), ...pwFlags },
          select: { id: true, username: true, nameAr: true },
        });
        invalidateUserCache(u.id); // v82 — لا أعلام قديمة في /auth/me
        results.push({ id: u.id, username: u.username, nameAr: u.nameAr, password: pw });
        changed += 1;
      }
    }

    return res.json({ ok: true, changed, results, failed: [] });
  } catch (err) {
    console.error('Bulk password error:', err);
    return res.status(500).json({ error: 'Failed to bulk reset passwords' });
  }
});

/**
 * DELETE /api/users/:id
 * - OWNER: can delete anyone except themselves.
 * - ADMIN: can delete only users they created (TEACHER/STUDENT only).
 */
router.delete('/:id', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const { id } = req.params;
    if (id === req.user.id) {
      return res.status(400).json({ error: 'Cannot delete yourself' });
    }

    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) return res.status(404).json({ error: 'User not found' });
    // v86 — محذوف مسبقاً؟ لا حذف مكرر — رسالة السلة
    if (target.deletedAt) {
      return res.status(409).json({ error: 'Account is already in the trash' });
    }

    if (req.user.role === 'ADMIN') {
      if (target.role === 'OWNER' || target.role === 'ADMIN') {
        return res.status(403).json({ error: 'Admins cannot delete admin or owner accounts' });
      }
      // v95 — حذف حساب مدرس من شاشة المعلمين ← manage_teachers (بنك الصلاحيات)
      // v97 — بالفرعيات: حذف المدرس ← delete_teachers، وحذف الطالب (نقل للسلة) ←
      // manage_students/students_trash (أو الرئيسي في الحالتين).
      if (target.role === 'TEACHER' && !adminNeedsPerm(req, res, 'manage_teachers/delete_teachers')) return undefined;
      if (target.role === 'STUDENT' && !adminNeedsPerm(req, res, 'manage_students/students_trash')) return undefined;
      // v25 — نفس قاعدة PATCH: الطلاب المسجلون ذاتياً في نطاق كل الأدمن
      const manageable =
        target.createdByAdminId === req.user.id ||
        (target.role === 'STUDENT' && !target.createdByAdminId);
      if (!manageable) {
        return res.status(403).json({ error: 'You can only delete users you created' });
      }
    }

    // v86 — حذف ناعم بدل النهائي: يُختم بـ deletedAt فيختفي من كل الشاشات
    // ويُمنع من الدخول، وكل بياناته في السلة قابلة للاستعادة 30 يوماً؛
    // ولقطة Drive فورية للحساب الواحد (≤ TRASH_INLINE_SNAPSHOT_MAX)
    // كنسخة خارجية إضافية. الكاش يُبطَل داخلياً لكل حساب (درس v82).
    const deletedBy = { id: req.user.id, username: req.user.username, role: req.user.role };
    const count = await softDeleteUsers([target], { deletedBy });
    return res.json({ ok: true, trashed: count });
  } catch (err) {
    console.error('Delete user error:', err);
    return res.status(500).json({ error: 'Failed to delete user' });
  }
});

/**
 * v84 — POST /api/users/bulk-delete
 * إزالة جماعية لحسابات الطلاب (طلب المالك): { ids: [..] } للمحددين
 * بالتشيك بوكس أو { all: true } لكل الطلبة في نطاق الدور.
 * - بوابة OWNER/ADMIN فقط (نفس حرس الحذف الفردي DELETE /:id —
 *   المعلم لا يحذف حسابات، فهو يزيل من المقرر فقط).
 * - الطلاب حصراً: حسابات المدرسين/الأدمن/المالك خارج الطلب نهائياً
 *   حتى لو وُلّي id بأي طريقة.
 * - نطاق الدور مطابق لدليل الطلاب GET /students: المالك كل الطلاب،
 *   والأدمن من أنشأهم + المسجلون ذاتياً (قاعدة v25).
 * - خارج النطاق/غير موجود يُعاد في skipped بلا فشل كلي للدفعة.
 * - الحذف عبر deleteMany والكاسكيد خادمياً من المخطط يسقط التسجيلات
 *   والتقدم والنتائج المرتبطة، ومعه إبطال كاش attachUser لكل حساب
 *   محذوف (درس v82 — لا أعلام قديمة في /auth/me).
 * ملاحظة ترتيبية: المسار مسجّل بعد DELETE /:id عمداً — مختلف
 * في النمط والطريق فلا تعارض في Express، ويحفظ تسلسل الملف.
 */
const BULK_DELETE_MAX = 5000; // نفس السقف الإجمالي للرست الجماعي

router.post('/bulk-delete', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const { ids, all } = req.body || {};
    const useAll = all === true;

    if (!useAll && (!Array.isArray(ids) || ids.length === 0)) {
      return res.status(400).json({ error: 'Provide student ids or all=true' });
    }
    if (!useAll && ids.some((x) => typeof x !== 'string' || !x.trim())) {
      return res.status(400).json({ error: 'Invalid student ids' });
    }
    if (!useAll && ids.length > BULK_DELETE_MAX) {
      return res.status(400).json({ error: `Too many ids (${ids.length}) — max ${BULK_DELETE_MAX}` });
    }

    // v97 — الحذف الجماعي (نقل للسلة) ← manage_students/students_trash (أو الرئيسي)
    if (req.user.role === 'ADMIN'
      && !adminNeedsPerm(req, res, 'manage_students/students_trash')) return undefined;

    // نطاق الدور — الطلاب حصراً وبحدود الدور (مطابق لدليل الطلاب GET /students)
    const where = { role: 'STUDENT', deletedAt: null }; // v86 — الحذف ناعم
    if (req.user.role === 'ADMIN') {
      // v25 — من أنشأهم + المسجلون ذاتياً
      where.AND = [{ OR: [{ createdByAdminId: req.user.id }, { createdByAdminId: null }] }];
    }

    if (useAll) {
      const total = await prisma.user.count({ where });
      if (total > BULK_DELETE_MAX) {
        return res.status(400).json({ error: `Scope too large (${total} students) — delete in batches` });
      }
    }

    const targets = await prisma.user.findMany({
      where: useAll ? where : { ...where, id: { in: ids } },
      select: { id: true, username: true, nameAr: true },
    });

    // المحددون خارج النطاق/غير الموجودين → skipped (لا فشل كلي)
    const skipped = [];
    if (!useAll) {
      const found = new Set(targets.map((u) => u.id));
      const seen = new Set();
      for (const id of ids) {
        if (!seen.has(id) && !found.has(id)) {
          skipped.push({ id, error: 'Not found or outside your scope' });
        }
        seen.add(id);
      }
    }

    if (targets.length > 0) {
      // v86 — حذف ناعم بدل deleteMany النهائي: السلة 30 يوماً + لقطة Drive
      // فورية للدفعات الصغيرة (≤ TRASH_INLINE_SNAPSHOT_MAX) والكبيرة تُرَشَح
      // عند التنقية. كاش attachUser يُبطَل داخلياً لكل حساب (درس v82).
      const deletedBy = { id: req.user.id, username: req.user.username, role: req.user.role };
      await softDeleteUsers(targets, { deletedBy });
    }
    return res.json({ ok: true, deleted: targets.length, trashed: targets.length, skipped });
  } catch (err) {
    console.error('Bulk delete error:', err);
    return res.status(500).json({ error: 'Failed to bulk delete students' });
  }
});

/**
 * v85 — POST /api/users/my-students/bulk-delete  (بلاغ المالك)
 * «لا يوجد زر حذف جماعي في شاشة الطلاب أو شاشة المقررات» — صاحب المنصة
 * يعمل بحساب معلم، وv84 قصرت الإزالة الجماعية على OWNER/ADMIN فلم تظهر
 * له أزرار الحذف إطلاقاً في لوحة المعلم (شاشة الطلاب وشاشة المقررات).
 * → نقطة نهاية مخصصة للمعلم حصراً (requireRole TEACHER): حذف حسابات
 *   طلابه في نطاقه التدريسي فقط — نفس نطاق دليل الطلاب GET /students
 *   (v54): طالب مسجل في مقرر يدرّسه أساسياً أو مشاركاً عبر CourseTeacher.
 * عمداً نقطة منفصلة عن POST /bulk-delete (v84) التي بقيت ببوابة
 * OWNER/ADMIN حرفياً كما حرسها حارس v84 — وبنفس الاستجابة والقيود:
 * { ids: [..] } أو { all: true }، الطلاب حصراً (حسابات المدرسين/الأدمن/
 * المالك مستثناة حتى لو وُلّي id)، skipped للخارج عن النطاق بلا فشل كلي،
 * سقف BULK_DELETE_MAX، حذف deleteMany بالكاسكيد الخادمي، وإبطال كاش
 * attachUser لكل محذوف (درس v82).
 * الحذف الفردي DELETE /:id يبقى OWNER/ADMIN حصراً كما هو — البلاغ طلب
 * الجماعي فقط، و«إزالة الطالب من المقرر» تبقى مسار المعلم الفردي.
 */
router.post('/my-students/bulk-delete', requireAuth, requireRole('TEACHER'), requireTeacherPermission('teach_students'), async (req, res) => {
  try {
    const { ids, all } = req.body || {};
    const useAll = all === true;

    if (!useAll && (!Array.isArray(ids) || ids.length === 0)) {
      return res.status(400).json({ error: 'Provide student ids or all=true' });
    }
    if (!useAll && ids.some((x) => typeof x !== 'string' || !x.trim())) {
      return res.status(400).json({ error: 'Invalid student ids' });
    }
    if (!useAll && ids.length > BULK_DELETE_MAX) {
      return res.status(400).json({ error: `Too many ids (${ids.length}) — max ${BULK_DELETE_MAX}` });
    }

    // نطاق المعلم v54 — الطلاب حصراً والمسجلون في مقرراته (أساسي أو مشارك)
    const where = {
      role: 'STUDENT',
      deletedAt: null, // v86 — الحذف ناعم
      coursesEnrolled: {
        some: { course: { OR: [{ teacherId: req.user.id }, { teachers: { some: { teacherId: req.user.id } } }] } },
      },
    };

    if (useAll) {
      const total = await prisma.user.count({ where });
      if (total > BULK_DELETE_MAX) {
        return res.status(400).json({ error: `Scope too large (${total} students) — delete in batches` });
      }
    }

    const targets = await prisma.user.findMany({
      where: useAll ? where : { ...where, id: { in: ids } },
      select: { id: true, username: true, nameAr: true },
    });

    // المحددون خارج النطاق/غير الموجودين → skipped (لا فشل كلي)
    const skipped = [];
    if (!useAll) {
      const found = new Set(targets.map((u) => u.id));
      const seen = new Set();
      for (const id of ids) {
        if (!seen.has(id) && !found.has(id)) {
          skipped.push({ id, error: 'Not in your teaching scope or not found' });
        }
        seen.add(id);
      }
    }

    if (targets.length > 0) {
      // v86 — حذف ناعم بدل deleteMany النهائي: السلة 30 يوماً + لقطة Drive
      // فورية للدفعات الصغيرة (≤ TRASH_INLINE_SNAPSHOT_MAX) والكبيرة تُرَشَح
      // عند التنقية. كاش attachUser يُبطَل داخلياً لكل حساب (درس v82).
      const deletedBy = { id: req.user.id, username: req.user.username, role: req.user.role };
      await softDeleteUsers(targets, { deletedBy });
    }
    return res.json({ ok: true, deleted: targets.length, trashed: targets.length, skipped });
  } catch (err) {
    console.error('Teacher bulk delete error:', err);
    return res.status(500).json({ error: 'Failed to bulk delete your students' });
  }
});

/**
 * v100 — POST /api/users/teachers/bulk-delete
 * إزالة جماعية لحسابات المدرسين من شاشة المالك/الأدمن (بلاغ المالك):
 * «في شاشة الملك والأدمن لا يوجد حذف جماعي سواء للطلبة أو المقررات أو
 *  المدرسين. المطلوب إمكانية الحذف الجماعي للمدرسين والطلبة والمقررات
 *  من شاشة المالك والأدمن».
 * - بوابة OWNER/ADMIN فقط (نفس حرس DELETE /:id) — الأدمن يحتاج
 *   manage_teachers/delete_teachers (أو الرئيسي) بمطابقة الحذف الفردي.
 * - المدرسون حصراً: role='TEACHER' في where — حسابات الأدمن/المالك/
 *   الطلبة مستثناة حتى لو وُلّي id بأي طريقة، وحساب المستدعي نفسه
 *   (أدمن/مالك) لا يطابق الدور أصلاً فلا يحذف نفسه بالخطأ.
 * - نطاق الدور مطابق لقائمة المدرسين GET /users?role=TEACHER: المالك
 *   كل المدرسين، والأدمن من أنشأهم + المسجلون ذاتياً (createdByAdminId
 *   = null — قاعدة v25 نفسها التي يرى بها القائمة).
 * - { ids: [..] } للمحددين بالتشكبوكس أو { all: true } لكل المدرسين
 *   في النطاق، سقف BULK_DELETE_MAX، والخارج عن النطاق في skipped بلا
 *   فشل كلي — نفس عقد v84/v85 حرفياً.
 * - الحذف ناعم (softDeleteUsers): المدرس ينتقل إلى تبويب «الأرشيف»
 *   (شاشة المالك — v99) قابل للاستعادة بالتشكبوكس خلال 30 يوماً،
 *   ولقطة Drive واعية بالدور (مقرراته/اختباراته/بنوكه — v99) تُرفع
 *   فوراً للدفعات ≤ TRASH_INLINE_SNAPSHOT_MAX، وكاش attachUser يُبطَل
 *   لكل حساب (درس v82).
 */
router.post('/teachers/bulk-delete', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const { ids, all } = req.body || {};
    const useAll = all === true;

    if (!useAll && (!Array.isArray(ids) || ids.length === 0)) {
      return res.status(400).json({ error: 'Provide teacher ids or all=true' });
    }
    if (!useAll && ids.some((x) => typeof x !== 'string' || !x.trim())) {
      return res.status(400).json({ error: 'Invalid teacher ids' });
    }
    if (!useAll && ids.length > BULK_DELETE_MAX) {
      return res.status(400).json({ error: `Too many ids (${ids.length}) — max ${BULK_DELETE_MAX}` });
    }

    // v100 — مطابقة الحذف الفردي للمدرس: الأدمن يحتاج delete_teachers (أو الرئيسي)
    if (req.user.role === 'ADMIN'
      && !adminNeedsPerm(req, res, 'manage_teachers/delete_teachers')) return undefined;

    // نطاق الدور — المدرسون حصراً وبحدود الدور (مطابق لقائمة المدرسين GET /users?role=TEACHER)
    const where = { role: 'TEACHER', deletedAt: null };
    if (req.user.role === 'ADMIN') {
      where.AND = [{ OR: [{ createdByAdminId: req.user.id }, { createdByAdminId: null }] }];
    }

    if (useAll) {
      const total = await prisma.user.count({ where });
      if (total > BULK_DELETE_MAX) {
        return res.status(400).json({ error: `Scope too large (${total} teachers) — delete in batches` });
      }
    }

    const targets = await prisma.user.findMany({
      where: useAll ? where : { ...where, id: { in: ids } },
      select: { id: true, username: true, nameAr: true },
    });

    // المحددون خارج النطاق/غير الموجودين → skipped (لا فشل كلي)
    const skipped = [];
    if (!useAll) {
      const found = new Set(targets.map((u) => u.id));
      const seen = new Set();
      for (const id of ids) {
        if (!seen.has(id) && !found.has(id)) {
          skipped.push({ id, error: 'Not found or outside your scope' });
        }
        seen.add(id);
      }
    }

    if (targets.length > 0) {
      // v100 — حذف ناعم: الأرشيف 30 يوماً + لقطة Drive واعية بالدور (v99)
      const deletedBy = { id: req.user.id, username: req.user.username, role: req.user.role };
      await softDeleteUsers(targets, { deletedBy });
    }
    return res.json({ ok: true, deleted: targets.length, trashed: targets.length, skipped });
  } catch (err) {
    console.error('Teachers bulk delete error:', err);
    return res.status(500).json({ error: 'Failed to bulk delete teachers' });
  }
});

// ============================================================================
// v86 — نقطة 1: استيراد الحسابات من ملف إكسل (طلب المالك: «نفذ 1 و 2 و 3»)
// ============================================================================
// POST /api/users/import?dryRun=1   ← فحص فقط: تقرير تحقق بلا أي كتابة
// POST /api/users/import            ← تنفيذ فعلي: إنشاء + تسجيل في المقررات
//
// الملف: الصف الأول عناوين، والصيغ المدعومة xlsx/xls/csv عبر SheetJS الموجود
// أصلاً. الأعمدة (تسامح في التسمية — مسافات/همزات/ألف مقصورة/تاء مربوطة):
//   الاسم الكامل* — اسم المستخدم* — كلمة المرور (اختياري: يُولَّد تلقائياً
//   ويُجبَر تغييره أول دخول) — البريد (اختياري: يُستنتج username@students.local)
//   — المقرر (اختياري: معرف أو عنوان عربي أو كود وصول) — الدور (للمالك فقط).
// الصلاحيات: OWNER طالب/مدرس/أدمن — ADMIN طالب/مدرس (منشأه) — TEACHER طالب
//   حصراً وبمقرر يدرّسه (أساسي أو مشارك) حصراً.
// المكرر باسم مستخدم/بريد حي ← skipped؛ المحتكرهما حساب في السلة ← فشل الصف
// برسالة واضحة (استعده من السلة أولاً) — لا ارتطام صامت ولا كسر للفريد.
const IMPORT_MAX_ROWS = 1000;
const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

function importUploadError(err, _req, res, next) {
  if (!err) return next();
  const code = err?.code || '';
  if (code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'File too large — max 8MB' });
  }
  return res.status(400).json({ error: 'Import file rejected' });
}

/** توحيد رأس عمود إكسل: قصّ أطراف + إزالة تشكيل/تطويل + توحيد همزات/ألف مقصورة */
function normHeader(h) {
  return String(h ?? '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase()
    .replace(/[\s_\-().:]/g, '');
}

function headerMap(headers) {
  const map = {};
  headers.forEach((h, i) => { map[normHeader(h)] = i; });
  const pick = (...keys) => {
    for (const k of keys) if (map[normHeader(k)] !== undefined) return map[normHeader(k)];
    return -1;
  };
  return {
    name: pick('الاسم الكامل', 'الاسم', 'الاسم بالكامل', 'name', 'fullname'),
    username: pick('اسم المستخدم', 'المستخدم', 'يوزر', 'username', 'user', 'login'),
    // v90/v91 — كلمة السر الافتراضية المؤقتة (طلب المالك): عمود بكلمة موحدة
    // للطلاب الجدد — أسماء مقبولة إضافية للعمود نفسه، ومنها الصيغة الرباعية
    // الكاملة التي وردت في بلاغ المالك حرفياً (v91)
    password: pick('كلمة المرور', 'كلمةالسر', 'الرقم السري', 'كلمة السر الافتراضية', 'كلمة المرور الافتراضية', 'كلمة السر المؤقتة', 'كلمة المرور المؤقتة', 'كلمة السر الافتراضية المؤقتة', 'كلمة المرور الافتراضية المؤقتة', 'password', 'pass'),
    email: pick('البريد', 'البريد الالكتروني', 'الايميل', 'email', 'mail'),
    course: pick('المقرر', 'الكود', 'كود المقرر', 'كود الدخول', 'المقررات', 'course', 'code'),
    role: pick('الدور', 'الصفة', 'role'),
  };
}

// كلمة مرور مولّدة — نفس أبجدية الرست الجماعي (بلا أحرف ملتبسة I/l/O/0/1)
function generateImportPassword(length = 8) {
  const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < length; i += 1) out += ALPHA[randomBytes(1)[0] % ALPHA.length];
  return out;
}

// v89 — رسائل مدقق اسم المستخدم بالعربية داخل الاستيراد (كانت الإنجليزية
// تظهر للمالك في تقرير الفحص: «Username may not contain @, < or > …»)
const IMPORT_USERNAME_ERR_AR = {
  'Username must be 3-40 characters': 'اسم المستخدم يجب أن يكون من 3 إلى 40 محرفاً بعد قص الأطراف',
  'Username may not contain @, < or > characters': 'اسم المستخدم لا يقبل محرف @ (ولا < أو >) — إن كان العمود يحوي بريداً فيُعتمد منه الجزء قبل @ تلقائياً، أو انقل البريد إلى عمود «البريد»',
};
function usernameErrorAr(raw) {
  const e = usernameError(raw);
  return e ? (IMPORT_USERNAME_ERR_AR[e] || e) : null;
}

// v89 — تنقية اسم المستخدم الوارد من الملف: إن كان بريداً يُعتمد الجزء قبل @
// وتُزال المحارف الممنوعة (< > ومحارف التحكم) — تعيد الأصل كي يظهر في التقرير
function sanitizeImportUsername(raw) {
  const original = String(raw ?? '').trim();
  let u = original;
  if (u.includes('@')) u = u.split('@')[0];
  u = u.replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
  return { username: u, original, adapted: u !== original && u.length > 0 };
}

// v90 — العلامة النائبة: المالك يكتب «*» (أو «***») في خلايا لا قيمة لها
// (اسم مستخدم أو بريد أو كلمة مرور غير متوفرة كما في ملفه الحقيقي) —
// تُعامَل فراغاً تاماً لا قيمة حقيقية، فلا تُنشأ حسابات ببريد «*» ولا تفشل
// صفوف بسبب نجم بدل اسم.
function isImportPlaceholder(raw) {
  return /^\*+$/.test(String(raw ?? '').trim());
}
function placeholderClean(raw) {
  const s = String(raw ?? '').trim();
  return isImportPlaceholder(s) ? '' : s;
}

// v90 — تطبيع الاسم الكامل للمطابقة بالاسم: إزالة تشكيل/تطويل، توحيد همزات
// وألف مقصورة وتاء مربوطة، مسافات موحدة، بلا حساسية حالة (للأسماء اللاتينية)
// — نفس روح normHeader لكن على قيم الصفوف لا العناوين.
function normalizeImportName(raw) {
  return String(raw ?? '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

router.post('/import', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireTeacherPermission('teach_students'),
  importUpload.single('file'), importUploadError, async (req, res) => {
  try {
    const dryRun = req.query.dryRun === '1' || req.query.dryRun === 'true';
    if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    let wb;
    try {
      wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    } catch {
      return res.status(400).json({ error: 'Unsupported file format — use xlsx, xls or csv' });
    }
    const sheet = wb.Sheets[wb.SheetNames[0]];
    if (!sheet) return res.status(400).json({ error: 'The file has no sheets' });
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: '' });
    if (rows.length < 2) return res.status(400).json({ error: 'The file is empty (header row only or less)' });

    const cols = headerMap(rows[0]);
    if (cols.name < 0 || cols.username < 0) {
      return res.status(400).json({
        error: 'Missing required columns — need "الاسم الكامل" and "اسم المستخدم" headers',
        headers: rows[0],
      });
    }

    // الدور المستهدف: بارامتر ?role= يتقدم على عمود الدور (عمود الدور للمالك فقط)
    const requestedRole = String(req.query.role || '').toUpperCase();
    if (requestedRole && !['STUDENT', 'TEACHER', 'ADMIN'].includes(requestedRole)) {
      return res.status(400).json({ error: 'role must be STUDENT, TEACHER or ADMIN' });
    }
    if (requestedRole && req.user.role !== 'OWNER') {
      return res.status(403).json({ error: 'Only the owner can import teacher or admin accounts' });
    }

    const dataRows = rows.slice(1).filter((r) => r.some((c) => String(c ?? '').trim() !== ''));
    if (dataRows.length > IMPORT_MAX_ROWS) {
      return res.status(400).json({ error: `Too many rows (${dataRows.length}) — max ${IMPORT_MAX_ROWS} per file` });
    }

    // v97 — استيراد الطلاب من أكسل ← manage_students/import_students (أو الرئيسي).
    // استيراد المدرسين/الأدمن يبقى للمالك حصراً كما في الأعلى.
    if (req.user.role === 'ADMIN'
      && !adminNeedsPerm(req, res, 'manage_students/import_students')) return undefined;

    // نطاق المعلم التدريسي — نفس قاعدة v54 (أساسي أو مشارك)
    const teacherScope = { OR: [{ teacherId: req.user.id }, { teachers: { some: { teacherId: req.user.id } } }] };

    // ═══ v87 — مزامنة قائمة مقرر من إكسل (?courseId=…&sync=1) ═══════════════
    // طلب المالك: عند رفع ملف إكسل لطلاب داخل مقرر يقارن النظام الموجودين
    // على النظام بالموجودين في الملف ويحذف ما ليس في الملف من المقرر مع
    // الاحتفاظ بأنشطة الطالب كما هي دون تغيير (الإزالة الناعمة removedAt —
    // المحاولات والدرجات وتقدم الدروس كلها تبقى، وإعادة التسجيل تعيد
    // تفعيل نفس الصف فيعود التقدم كما كان).
    // مطابقة الهوية بـ«اسم المستخدم» بلا حساسية حالة الأحرف، والدور طلاب
    // حصراً، وعمود المقرر في الملف يُتجاهل (المقرر مفروض من ?courseId).
    // ═══ v89 — معالجة ذكية (بلاغ المالك: ملف حقيقي فشلت كل صفوفه ولم يُضف
    // أي طالب — سيُنشأ: 0) ═══
    //   1) تنقية اسم المستخدم: بريد في العمود → يُعتمد الجزء قبل @ تلقائياً
    //      مع إزالة الممنوع (< > ومحارف التحكم) — كانت تفشل برسالة إنجليزية
    //      «Username may not contain @, < or > characters».
    //   2) المطابقة بالبريد أيضاً (المعطى أو المستنتق من الاسم): حساب حي
    //      بنفس البريد → يُسجَّل صاحبه بلا إنشاء حساب جديد — كانت تفشل
    //      «البريد موجود مسبقاً لحساب آخر».
    //   3) الاستعادة التلقائية من السلة: الاسم أو البريد يحتكره محذوف →
    //      يُستعاد تلقائياً ثم يُسجَّل بأنشطته — كانت تفشل «استعده أولاً».
    //   4) حماية الإزالة بالمطالبات: الصف يطالب صاحبه بين المسجلين ولو فشل
    //      لاحقاً — لا يُزال من المقرر مَن ذكره الملف (سد ثغرة: صف فاشل
    //      كان يفضح صاحبه المسجل للإزالة عند التنفيذ).
    //   كل الحسابات المرشحة (أحياء ومحذوفين) وتسجيلات المقرر تُجلب بجملتين
    //   قبل الحلقة (درس v88 في مهلة serverless) والفحص لكل صف من الذاكرة.
    const syncMode = req.query.sync === '1' || req.query.sync === 'true';
    if (syncMode && requestedRole) {
      return res.status(400).json({ error: 'sync mode imports students only — drop the role parameter' });
    }
    let syncCourse = null;
    let removalSet = [];      // مسجلون فعلاً وليسوا في الملف (سيُزالون من المقرر)
    let enrolledMap = new Map(); // username.toLowerCase() → صف التسجيل الفعال
    let enrolledLive87 = [];  // v89 — المسجلون الفعالون (أحياء بلا إزالة)
    let syncMaps = null;      // v89 — خرائط الحسابات المرشحة والمسجلين بالبريد
    let enrolledByName90 = new Map(); // v90 — المسجلون بمفتاح الاسم المطبّع (مكتملة بلا استعلام)
    let candByName90 = new Map();     // v90 — المرشحون الأحياء/السلة بمفتاح الاسم المطبّع
    let restorePlans = [];    // v89 — صفوف الاستعادة التلقائية (تنفذ بعد الحلقة)
    const claimedIds = new Set();        // v89 — الطلاب المطالب بهم من الملف
    const seenSyncUsernames = new Set(); // v89 — مكررات الملف (بلا حساسية حالة)
    const seenSyncEmails = new Set();
    const seenSyncIds = new Set();       // من عولج حسابه في هذه الدفعة
    const batchSyncEmails = new Set();   // بريدات أُنشئت في نفس الدفعة
    const claimedNamesLc = new Set();    // v90 — أسماء الصفوف المستهلكة (مطبّعة) لكشف مكررات الملف الحقيقية
    if (syncMode) {
      const syncCourseId = String(req.query.courseId || '').trim();
      if (!syncCourseId) return res.status(400).json({ error: 'sync requires a courseId parameter' });
      syncCourse = await prisma.course.findUnique({
        where: { id: syncCourseId },
        select: { id: true, titleAr: true, teacherId: true, deletedAt: true, teacher: { select: { createdByAdminId: true } } },
      });
      if (!syncCourse) return res.status(404).json({ error: 'Course not found' });
      // v99 — مزامنة إكسل لمقرر مؤرشف مرفوضة (استعده من الأرشيف أولاً)
      if (syncCourse.deletedAt) return res.status(404).json({ error: 'Course not found', code: 'COURSE_ARCHIVED' });
      // نفس بوابة تسجيل/إزالة طلاب المقرر (POST/DELETE /courses/:id/students)
      if (!(await isCourseStaff(req.user, syncCourse))) {
        return res.status(403).json({ error: 'Not allowed to manage this course' });
      }

      // v89 — كل تسجيلات المقرر بجملة واحدة (بلا فلترة): المسجل الفعّال
      // = بلا removedAt وطالب حي، والبقية (المُزالون/المحذوفون) للتسجيل العائد
      const courseEnrRows = await prisma.enrollment.findMany({
        where: { courseId: syncCourse.id },
        select: {
          id: true, studentId: true, removedAt: true,
          student: { select: { id: true, username: true, email: true, nameAr: true, nameEn: true, role: true, deletedAt: true } },
        },
      });
      const enrolledLive = courseEnrRows.filter((e) => e.student && !e.removedAt
        && e.student.deletedAt === null && e.student.role === 'STUDENT');
      enrolledLive87 = enrolledLive;
      const enrolledByEmailLc = new Map();
      for (const e of enrolledLive) {
        enrolledMap.set(e.student.username.toLowerCase(), e);
        if (e.student.email) enrolledByEmailLc.set(e.student.email.toLowerCase(), e);
      }

      // v89 — الحسابات المرشحة (أحياء ومحذوفين) بجملة واحدة: صيغ اسم المستخدم
      // (الأصل/الصغير/الكبير) + البريد المعطى والمستنتق من الاسم
      const nameVariants = new Set();
      const emailVariants = new Set();
      const fileNameVariants90 = new Set(); // v90 — أسماء الملف (خام وصغير) لجلب المرشحين بالاسم
      for (const r of dataRows) {
        const nm90 = placeholderClean(r[cols.name]); // v90 — نجم المالك يعني فراغاً
        if (nm90) { fileNameVariants90.add(nm90); fileNameVariants90.add(nm90.toLowerCase()); }
        const s = sanitizeImportUsername(r[cols.username]);
        if (s.username) {
          nameVariants.add(s.username);
          nameVariants.add(s.username.toLowerCase());
          nameVariants.add(s.username.toUpperCase());
          const dv = `${s.username.replace(/\s+/g, '.')}@students.local`;
          emailVariants.add(dv);
          emailVariants.add(dv.toLowerCase());
        }
        if (cols.email >= 0) {
          const ev = String(r[cols.email] ?? '').trim();
          if (ev) { emailVariants.add(ev); emailVariants.add(ev.toLowerCase()); }
        }
      }
      const candRows = (nameVariants.size || emailVariants.size)
        ? await prisma.user.findMany({
            where: {
              OR: [
                ...(nameVariants.size ? [{ username: { in: [...nameVariants] } }] : []),
                ...(emailVariants.size ? [{ email: { in: [...emailVariants] } }] : []),
              ],
            },
            select: { id: true, username: true, email: true, role: true, nameAr: true, deletedAt: true },
          })
        : [];
      // v89 (تكملة) — جملة خام بLOWER() تلتقط ما تعجز عنه مطابقة المساواة
      // الحساسة للحالة (اسم مخزّن بحالة مختلطة مثل T89_Del2 مقابل t89_del2)
      // — نفس نمط الدخول v86 الموحد على SQLite وPostgres معاً
      const lowerNames = [...new Set([...nameVariants].map((v) => v.toLowerCase()))];
      const lowerEmails = [...new Set([...emailVariants].map((v) => v.toLowerCase()))];
      try {
        if (lowerNames.length && lowerEmails.length) {
          for (const u of await prisma.$queryRaw`SELECT "id", "username", "email", "role", "nameAr", "deletedAt" FROM "User" WHERE LOWER("username") IN (${Prisma.join(lowerNames)}) OR LOWER("email") IN (${Prisma.join(lowerEmails)})`) candRows.push(u);
        } else if (lowerNames.length) {
          for (const u of await prisma.$queryRaw`SELECT "id", "username", "email", "role", "nameAr", "deletedAt" FROM "User" WHERE LOWER("username") IN (${Prisma.join(lowerNames)})`) candRows.push(u);
        } else if (lowerEmails.length) {
          for (const u of await prisma.$queryRaw`SELECT "id", "username", "email", "role", "nameAr", "deletedAt" FROM "User" WHERE LOWER("email") IN (${Prisma.join(lowerEmails)})`) candRows.push(u);
        }
      } catch (e) {
        console.error('Import candidates lower() fetch failed (non-fatal):', String(e?.message || e).split('\n')[0]);
      }
      // v90 — جلب المرشحين بالاسم الكامل أيضاً (بجملتين: مطابقة خام + LOWER خام
      // بلا حساسية حالة — نفس نمط v89 أعلاه) كي تعمل أبواب المطابقة بالاسم على
      // الحسابات الحية وسلة المحذوفات معاً بلا استعلام لكل صف.
      try {
        const rawNames90 = [...fileNameVariants90];
        if (rawNames90.length) {
          for (const u of await prisma.user.findMany({
            where: { nameAr: { in: rawNames90 } },
            select: { id: true, username: true, email: true, role: true, nameAr: true, deletedAt: true },
          })) candRows.push(u);
          for (const u of await prisma.$queryRaw`SELECT "id", "username", "email", "role", "nameAr", "deletedAt" FROM "User" WHERE LOWER("nameAr") IN (${Prisma.join(rawNames90)})`) candRows.push(u);
        }
      } catch (e) {
        console.error('Import candidates by-name fetch failed (non-fatal):', String(e?.message || e).split('\n')[0]);
      }
      const activeByUnameLc = new Map();
      const activeByEmailLc = new Map();
      const trashByUnameLc = new Map();
      const trashByEmailLc = new Map();
      for (const u of candRows) {
        if (u.deletedAt) {
          if (!trashByUnameLc.has(u.username.toLowerCase())) trashByUnameLc.set(u.username.toLowerCase(), u);
          if (u.email && !trashByEmailLc.has(u.email.toLowerCase())) trashByEmailLc.set(u.email.toLowerCase(), u);
        } else {
          if (!activeByUnameLc.has(u.username.toLowerCase())) activeByUnameLc.set(u.username.toLowerCase(), u);
          if (u.email && !activeByEmailLc.has(u.email.toLowerCase())) activeByEmailLc.set(u.email.toLowerCase(), u);
        }
      }
      // v90 — خرائط المطابقة بالاسم الكامل: المسجلون (مكتملون بلا أي استعلام
      // إضافي لأن enrolledLive مجلوب حصراً) + المرشحون المجلوبون بأسماء الملف
      enrolledByName90 = new Map();
      for (const e of enrolledLive) {
        const k = normalizeImportName(e.student.nameAr);
        if (!k) continue;
        if (!enrolledByName90.has(k)) enrolledByName90.set(k, []);
        enrolledByName90.get(k).push(e);
      }
      candByName90 = new Map();
      const candSeenIds90 = new Set(); // v90 — المرشحون يُجلبون بثلاث جمل: بلا تكرار ل نفس الحساب
      for (const u of candRows) {
        if (candSeenIds90.has(u.id)) continue;
        candSeenIds90.add(u.id);
        const k = normalizeImportName(u.nameAr);
        if (!k) continue;
        if (!candByName90.has(k)) candByName90.set(k, []);
        candByName90.get(k).push(u);
      }
      syncMaps = { enrolledByEmailLc, activeByUnameLc, activeByEmailLc, trashByUnameLc, trashByEmailLc };
    }

    const results = [];
    let created = 0;
    // v86 — تعارض داخل الملف نفسه: الفحص الجاف لا يكتب شيئاً فلا يلتقط
    // الاستعلامُ القاعدي تكرارَ اسم مستخدم ظهر مرتين في الملف — تُرصَد
    // التكرارات داخل الدفعة هنا (فحصاً وتنفيذاً) بتطابق النتائج دائماً.
    const seenUsernames = new Set();
    const seenEmails = new Set();
    // v88 — تعارضات القاعدة بجملة واحدة بدل استعلامين لكل صف (مهلة serverless):
    // كل الأسماء والبريدات الواردة في الملف تُجلب مرة واحدة قبل الحلقة،
    // والفحص لكل صف يصبح بحثاً في الذاكرة — الدلالة مطابقة تماماً لـ findFirst
    // (تشمل المحذوفين في السلة لأن الفريدية على مستوى القاعدة كاملة).
    const fileUsernames = dataRows.map((r) => String(r[cols.username] ?? '').trim()).filter(Boolean);
    const fileEmails = dataRows
      .map((r) => (cols.email >= 0 ? String(r[cols.email] ?? '').trim() : ''))
      .filter(Boolean);
    const takenRows = (fileUsernames.length || fileEmails.length)
      ? await prisma.user.findMany({
          where: {
            OR: [
              ...(fileUsernames.length ? [{ username: { in: fileUsernames } }] : []),
              ...(fileEmails.length ? [{ email: { in: fileEmails } }] : []),
            ],
          },
          select: { username: true, email: true, deletedAt: true },
        })
      : [];
    const takenUsernameMap = new Map();
    const takenEmailMap = new Map();
    for (const u of takenRows) {
      takenUsernameMap.set(u.username, u);
      if (u.email) takenEmailMap.set(u.email, u);
    }
    for (let i = 0; i < dataRows.length; i += 1) {
      const rowNo = i + 2; // رقم الصف الحقيقي في الملف (العناوين صف 1)
      // v89 — الصفوف الفاشلة/المتجاوزة تحمل اسم الطالب واسم مستخدمه كي يعرف
      // المالك أي صف في الملف هو المعني (كانت خليتا الاسم واسم المستخدم فارغتين)
      const fail = (reason) => results.push({ row: rowNo, status: 'failed', reason, username, nameAr });
      const skip = (reason) => results.push({ row: rowNo, status: 'skipped', reason, username, nameAr });

      const nameAr = placeholderClean(dataRows[i][cols.name]); // v90 — النجم يعني فراغاً
      const username = String(dataRows[i][cols.username] ?? '').trim(); // الخام للعرض في التقرير
      const rawPassword = cols.password >= 0 ? placeholderClean(dataRows[i][cols.password]) : ''; // v90
      const rawEmail = cols.email >= 0 ? placeholderClean(dataRows[i][cols.email]) : ''; // v90
      const courseRef = cols.course >= 0 ? String(dataRows[i][cols.course] ?? '').trim() : '';
      const rowRoleRaw = cols.role >= 0 ? String(dataRows[i][cols.role] ?? '').trim() : '';

      // ── v87 — فرع المزامنة: يعلو على بقية القواعد ويعالج الصف كاملاً ──
      // الدور طلاب حصراً والمقرر مفروض (?courseId) — الحساب القائم لا يُمس
      // إطلاقاً (لا كلمة مرور ولا بريد)، والموجود في المقرر «kept»، والقائم
      // غير المسجل يُسجَّل (وكان مُزالاً إزالة ناعمة عاد بكل أنشطته)،
      // والجديد يُنشأ ثم يُسجَّل — والفحص الجاف لا يكتب شيئاً أبداً.
      // v89 — المعالجة الذكية بالترتيب: تنقية الاسم من البريد → مكررات
      // الملف → مسجل بالاسم/البريد (kept) → حي بالاسم/البريد (enroll) →
      // محذوف في السلة بالاسم/البريد (استعادة تلقائية) → إنشاء جديد.
      if (syncMode) {
        const courseLabel87 = syncCourse.titleAr;
        // v90 — العلامة النائبة: نجم المالك «*» (أو «***») في خلايا اسم المستخدم
        // والبريد تعني «لا قيمة» — تُعامَل فراغاً تاماً بدل فشل الصف أو إنشاء
        // حساب ببريد «*» حرفياً.
        const username90raw = isImportPlaceholder(username) ? '' : username;
        const rawEmail90 = isImportPlaceholder(rawEmail) ? '' : rawEmail;
        const rawPassword90 = isImportPlaceholder(rawPassword) ? '' : rawPassword;
        const san87 = sanitizeImportUsername(username90raw); // v89 — تنقية من البريد
        const uName = san87.username;
        const uLc = uName.toLowerCase();
        const eLc = rawEmail90 ? rawEmail90.toLowerCase() : '';
        const dLc = `${uName.replace(/\s+/g, '.')}@students.local`.toLowerCase();
        const nameNorm90 = normalizeImportName(nameAr); // v90 — مفتاح المطابقة بالاسم
        const notes89 = [];
        if (san87.adapted) notes89.push('اسم المستخدم مأخوذ من البريد (الجزء قبل @)');
        // v90 — جزء البريد قبل @: بديل أول لاسم مستخدم ناقص/نجم/غير صالح
        const emailPart90 = rawEmail90.includes('@')
          ? rawEmail90.split('@')[0].replace(/[\u0000-\u001f\u007f<>@]/g, '').trim()
          : '';
        const note87 = (extra) => [...notes89, ...(extra ? [extra] : [])].join(' — ') || undefined;
        const markSeen87 = (acc) => {
          seenSyncUsernames.add(uLc);
          if (rawEmail90) seenSyncEmails.add(eLc);
          if (nameNorm90) claimedNamesLc.add(nameNorm90); // v90 — اسم الصف مستهلك
          if (acc) seenSyncIds.add(acc.id);
        };

        // حماية الإزالة (v89): الصف يطالب صاحبه بين المسجلين ولو فشل لاحقاً
        const claimedEnr = enrolledMap.get(uLc)
          || (eLc ? syncMaps.enrolledByEmailLc.get(eLc) : null)
          || syncMaps.enrolledByEmailLc.get(dLc)
          || null;
        if (claimedEnr) claimedIds.add(claimedEnr.studentId);

        if (!nameAr) { fail('الاسم الكامل فارغ'); continue; }

        // v90 — المطالبة بالاسم الكامل: كل مسجل مطبّع اسمه مطابق لاسم الصف
        // يُطالَب بصفه ولو كان اسم المستخدم في الملف نجمَ/ناقصاً/مكرراً — لا
        // يُزال من المقرر مَن ذكره الملف باسمه (حتى لو فشل صفه لاحقاً أو
        // تطابق اسمه أكثر من طالب — حماية لا تخمين).
        if (nameNorm90) {
          for (const e90 of enrolledByName90.get(nameNorm90) || []) claimedIds.add(e90.studentId);
        }

        // v90 — اسم المستخدم غير الصالح (نجم/ناقص/قصير) لم يعد يُفشل الصف
        // مباشرة: تُجرَب كل أبواب المطابقة (البريد ثم الاسم الكامل) وحين
        // يُنشأ حساب جديد يُولَّد له اسم فريد — الفشل الصريح يبقى لاسم غير
        // فارغ غير صالح لأنه خطأ إدخال حقيقي يحتاج تدخل المالك (عقد v89).
        const uErr87 = uName ? usernameError(uName) : null;

        // v90 — مكررات الملف تُحكَم بعد كل الأبواب (انظر الخطوة 9): الصف الذي
        // سيطابق حسابه بالبريد أو الاسم لا يُتجاوَز لمجرد تشابه اسم المستخدم
        // (ثلاث طالبات بأسماء مستخدم متقاربة «Shahd/shahd/Shahd @291» في ملف
        // المالك الحقيقي كانت اثنتان منها تُسقَط من المقرر والمُزالة تفقد كل
        // أنشطتها من دخولها).

        // مساعد تسجيل الحساب الحي: إعادة تفعيل الصف المُزال أو تسجيل جديد
        const enrollActive87 = async (acc, extraNote) => {
          const enr87 = await prisma.enrollment.findFirst({
            where: { studentId: acc.id, courseId: syncCourse.id },
            select: { id: true, removedAt: true },
          });
          let reactivated87 = false;
          if (enr87 && enr87.removedAt) {
            await prisma.enrollment.update({ where: { id: enr87.id }, data: { removedAt: null } });
            reactivated87 = true;
          } else if (!enr87) {
            await prisma.enrollment.create({ data: { studentId: acc.id, courseId: syncCourse.id } });
          }
          results.push({
            row: rowNo, status: 'enrolled', id: acc.id, username: acc.username, nameAr,
            role: 'STUDENT', course: courseLabel87, reactivated: reactivated87,
            ...(extraNote ? { note: extraNote } : {}),
          });
        };

        // 1) مسجل فعلاً في المقرر بالاسم (مطابقة بلا حساسية حالة) — kept بلا أي كتابة
        // v90 — إن عالج صف سابق نفس الحساب فلا kept مكرر: يُترك المجال لأبواب
        // البريد/الاسم كي يطابق كل صف طالبه الحقيقي ثم يحكم مكرر الملف
        const keptHit = enrolledMap.get(uLc);
        if (keptHit && !seenSyncIds.has(keptHit.studentId)) {
          markSeen87(keptHit.student);
          if (dryRun) {
            results.push({ row: rowNo, status: 'valid', action: 'kept', username: keptHit.student.username, nameAr, role: 'STUDENT', course: courseLabel87, note: note87() });
          } else {
            results.push({ row: rowNo, status: 'kept', username: keptHit.student.username, nameAr, role: 'STUDENT', course: courseLabel87 });
          }
          continue;
        }

        // 2) مسجل فعلاً بالبريد (اسم الملف مختلف عن اسم حسابه) — kept مع تنبيه
        const keptByEmail = eLc ? syncMaps.enrolledByEmailLc.get(eLc) : null;
        if (keptByEmail) {
          if (seenSyncIds.has(keptByEmail.studentId)) { skip('الصف يكرر طالباً عالجه صف سابق من الملف (نفس الحساب بالبريد)'); continue; }
          markSeen87(keptByEmail.student);
          if (dryRun) {
            results.push({ row: rowNo, status: 'valid', action: 'kept', username: keptByEmail.student.username, nameAr, role: 'STUDENT', course: courseLabel87, note: note87(`طابَق بالبريد — اسم المستخدم الفعلي «${keptByEmail.student.username}»`) });
          } else {
            results.push({ row: rowNo, status: 'kept', username: keptByEmail.student.username, nameAr, role: 'STUDENT', course: courseLabel87, matchedByEmail: true });
          }
          continue;
        }

        // 3) حساب حي بالاسم (غير مسجل في المقرر) — يُسجَّل
        const activeHit = syncMaps.activeByUnameLc.get(uLc);
        if (activeHit) {
          if (activeHit.role !== 'STUDENT') { fail('اسم المستخدم يعود لحساب غير طالب (مدرس/أدمن/مالك) — لا يُسجَّل في مقرر'); continue; }
          // v90 — حساب عالجه صف سابق لا يُجهَز عليه هنا: قد يطابق هذا الصف
          // حسابه هو بالبريد أو بالاسم الكامل (أسماء مستخدم متقاربة)
          if (!seenSyncIds.has(activeHit.id)) {
            markSeen87(activeHit);
            if (dryRun) {
              results.push({ row: rowNo, status: 'valid', action: 'enroll', username: activeHit.username, nameAr, role: 'STUDENT', course: courseLabel87, note: note87() });
              continue;
            }
            await enrollActive87(activeHit);
            continue;
          }
        }

        // 4) حساب حي بالبريد المعطى — يُسجَّل صاحبه (كان يفشل «البريد موجود مسبقاً»)
        // 5) حساب حي بالبريد المستنتق من اسم الملف (يلتقط اختلاف حالة الأحرف)
        const activeEmailHit = (eLc ? syncMaps.activeByEmailLc.get(eLc) : null)
          || syncMaps.activeByEmailLc.get(dLc)
          || null;
        if (activeEmailHit) {
          if (activeEmailHit.role !== 'STUDENT') { fail('البريد يعود لحساب غير طالب (مدرس/أدمن/مالك) — لا يُسجَّل في مقرر'); continue; }
          if (!seenSyncIds.has(activeEmailHit.id)) { // v90 — جرب الأبواب الأخرى قبل حكم المكرر
            markSeen87(activeEmailHit);
            const viaNote = `طابَق بالبريد — اسم المستخدم الفعلي للحساب «${activeEmailHit.username}»`;
            if (dryRun) {
              results.push({ row: rowNo, status: 'valid', action: 'enroll', username: activeEmailHit.username, nameAr, role: 'STUDENT', course: courseLabel87, note: note87(viaNote) });
              continue;
            }
            await enrollActive87(activeEmailHit, viaNote);
            continue;
          }
        }

        // 6) الحساب محذوف في السلة بالاسم — v89 استعادة تلقائية ثم تسجيل
        const trashHit = syncMaps.trashByUnameLc.get(uLc);
        if (trashHit) {
          if (trashHit.role !== 'STUDENT') { fail('اسم المستخدم في سلة المحذوفات يعود لحساب غير طالب — استعده من صفحة المحذوفات يدوياً'); continue; }
          if (!seenSyncIds.has(trashHit.id)) { // v90 — جرب الأبواب الأخرى قبل حكم المكرر
            markSeen87(trashHit);
            if (dryRun) {
              results.push({ row: rowNo, status: 'valid', action: 'restore', username: trashHit.username, nameAr, role: 'STUDENT', course: courseLabel87, note: note87('الحساب في سلة المحذوفات — سيُستعاد تلقائياً ويُسجَّل بأنشطته كما هي') });
              continue;
            }
            restorePlans.push({ rowNo, user: trashHit, nameAr, note: note87('استُعاد من سلة المحذوفات تلقائياً') });
            continue;
          }
        }

        // 7) الحساب محذوف والبريد يطابقه (المعطى أو المستنتق) — استعادة تلقائية
        const trashEmailHit = (eLc ? syncMaps.trashByEmailLc.get(eLc) : null)
          || syncMaps.trashByEmailLc.get(dLc)
          || null;
        if (trashEmailHit) {
          if (trashEmailHit.role !== 'STUDENT') { fail('البريد في سلة المحذوفات يعود لحساب غير طالب — استعده من صفحة المحذوفات يدوياً'); continue; }
          if (!seenSyncIds.has(trashEmailHit.id)) { // v90 — جرب الأبواب الأخرى قبل حكم المكرر
            markSeen87(trashEmailHit);
            const tNote = `طابَق بالبريد — الحساب المحذوف «${trashEmailHit.username}» سيُستعاد تلقائياً`;
            if (dryRun) {
              results.push({ row: rowNo, status: 'valid', action: 'restore', username: trashEmailHit.username, nameAr, role: 'STUDENT', course: courseLabel87, note: note87(tNote) });
              continue;
            }
            restorePlans.push({ rowNo, user: trashEmailHit, nameAr, note: note87(tNote.replace('سيُستعاد', 'استُعاد')) });
            continue;
          }
        }

        // 8) v90 — المطابقة بالاسم الكامل المطبّع (بعد استنفاد البريد والاسم
        // المستخدم): الصف الذي لا يطابق اسم مستخدمه/بريده أي حساب (اسم نجم أو
        // ناقص أو متقارب لطالب آخر) لكن اسمه الكامل يطابق طالباً واحداً —
        // يُعتمد صاحبه بلا إنشاء حساب مكرر. التعدد (اسم يطابق أكثر من طالب)
        // يفشل الصف برسالة عربية واضحة بدل التخمين — والمطالبة بالاسم أعلاه
        // تحميهم كلهم من الإزالة على أي حال.
        if (nameNorm90) {
          const enrName90 = (enrolledByName90.get(nameNorm90) || []).filter((e) => !seenSyncIds.has(e.studentId));
          if (enrName90.length === 1) {
            const hitName90 = enrName90[0];
            markSeen87(hitName90.student);
            if (dryRun) {
              results.push({ row: rowNo, status: 'valid', action: 'kept', username: hitName90.student.username, nameAr, role: 'STUDENT', course: courseLabel87, note: note87(`طابَق بالاسم الكامل — اسم المستخدم الفعلي «${hitName90.student.username}»`) });
            } else {
              results.push({ row: rowNo, status: 'kept', username: hitName90.student.username, nameAr, role: 'STUDENT', course: courseLabel87, matchedByName: true });
            }
            continue;
          }
          if (enrName90.length > 1) {
            fail(`الاسم «${nameAr}» يطابق ${enrName90.length} طلاب مسجلين في المقرر — اكتب اسم المستخدم الصحيح في صفه ليُطابَق بدقة`);
            continue;
          }

          const candName90 = candByName90.get(nameNorm90) || [];
          const activeName90 = candName90.filter((u) => !u.deletedAt && !seenSyncIds.has(u.id));
          if (activeName90.length === 1 && activeName90[0].role !== 'STUDENT') {
            fail('الاسم يطابق حساباً غير طالب (مدرس/أدمن/مالك) — لا يُسجَّل في مقرر');
            continue;
          }
          if (activeName90.length === 1) {
            markSeen87(activeName90[0]);
            const viaName90 = `طابَق بالاسم الكامل — اسم المستخدم الفعلي للحساب «${activeName90[0].username}»`;
            if (dryRun) {
              results.push({ row: rowNo, status: 'valid', action: 'enroll', username: activeName90[0].username, nameAr, role: 'STUDENT', course: courseLabel87, note: note87(viaName90) });
              continue;
            }
            await enrollActive87(activeName90[0], viaName90);
            continue;
          }
          if (activeName90.length > 1) {
            fail(`الاسم «${nameAr}» يطابق أكثر من حساب على المنصة — اكتب اسم المستخدم الصحيح في صفه ليُطابَق بدقة`);
            continue;
          }

          const trashName90 = candName90.filter((u) => !!u.deletedAt && !seenSyncIds.has(u.id));
          if (trashName90.length === 1 && trashName90[0].role !== 'STUDENT') {
            fail('الاسم في سلة المحذوفات يعود لحساب غير طالب — استعده من صفحة المحذوفات يدوياً');
            continue;
          }
          if (trashName90.length === 1) {
            markSeen87(trashName90[0]);
            const tName90 = `طابَق بالاسم الكامل — الحساب المحذوف «${trashName90[0].username}» سيُستعاد تلقائياً`;
            if (dryRun) {
              results.push({ row: rowNo, status: 'valid', action: 'restore', username: trashName90[0].username, nameAr, role: 'STUDENT', course: courseLabel87, note: note87(tName90) });
              continue;
            }
            restorePlans.push({ rowNo, user: trashName90[0], nameAr, note: note87(tName90.replace('سيُستعاد', 'استُعاد')) });
            continue;
          }
          if (trashName90.length > 1) {
            fail(`الاسم «${nameAr}» يطابق أكثر من حساب محذوف في السلة — استعدهم يدوياً أو اكتب اسم المستخدم في الملف`);
            continue;
          }
        }

        // 9) v90 — حكم مكررات الملف بعد كل الأبواب (كان قبلها فيُسقط أصحابه):
        //   - بريد طابقه صف سابق واسمه مطبّع مستهلك أيضاً → مكرر حقيقي
        //   - اسمه المستهلك (طابق حساباً سابقاً بالاسم) → مكرر حقيقي
        //   - اسم مستخدم استُهلك وبلا بريد يفرّزه ولا اسم يطابقه → مكرر
        //     اسم المستخدم (عقد v89 حرفياً) — وغير ذلك يمر للإنشاء باسم بديل
        if (rawEmail90 && seenSyncEmails.has(eLc) && claimedNamesLc.has(nameNorm90)) { skip('البريد مكرر داخل الملف نفسه'); continue; }
        if (claimedNamesLc.has(nameNorm90)) { skip('الصف يكرر طالباً عالجه صف سابق من الملف (نفس الاسم)'); continue; }
        if (uName && seenSyncUsernames.has(uLc) && !rawEmail90) { skip('اسم المستخدم مكرر داخل الملف نفسه'); continue; }
        if (uErr87) {
          fail(username.includes('@')
            ? `اسم المستخدم «${username}» غير صالح حتى بعد اعتماد الجزء قبل @ — اكتب اسم مستخدم صريحاً بلا @ أو انقل البريد إلى عمود «البريد»`
            : usernameErrorAr(uName));
          continue;
        }

        // 10) حساب جديد — v90: اسم المستخدم بسلسلة بدائل فريدة بدل فشل الصف
        // (الاسم المدقق → جزء البريد → الاسم الكامل → لاحقة رقمية)، والبريد
        // المشترك (عائلي) لا يُسقط الصف بل يأخذ بريداً داخلياً مشتقاً، وكلمة
        // المرور تُولَّد إن لم تُعطَ (بلا أي كتابة في الفحص الجاف)
        // v91 — كلمة الملف (كلمة السر الافتراضية المؤقتة) كالكلمة المولَّدة:
        // الحساب الجديد يبدأ بإجبار تغيير الكلمة عند أول دخول (بلاغ المالك:
        // «كلمة المرور الافتراضية الموجودة في الملف تُجبِر الطالب على شاشة
        // التغيير») — بلا سقف صلاحية فلا يُمنع الدخول بها أبداً.
        let setPw87 = null;
        const mustChange87 = true; // v91 — إجبار التغيير في كل حساب جديد من الاستيراد
        if (rawPassword90) {
          setPw87 = normalizeSetPassword(rawPassword90);
          if (setPw87.length < 6) { fail('كلمة المرور أقل من 6 محارف'); continue; }
        } else {
          setPw87 = generateImportPassword(8);
        }
        const takenUsername90 = (c) => seenSyncUsernames.has(c.toLowerCase())
          || syncMaps.activeByUnameLc.has(c.toLowerCase())
          || syncMaps.trashByUnameLc.has(c.toLowerCase());
        const candChain90 = [];
        if (uName && usernameError(uName) === null) candChain90.push(uName);
        if (emailPart90 && usernameError(emailPart90) === null) candChain90.push(emailPart90);
        const nameAsUser90 = nameAr.replace(/[\u0000-\u001f\u007f<>@]/g, ' ').replace(/\s+/g, ' ').trim();
        if (nameAsUser90 && usernameError(nameAsUser90) === null) candChain90.push(nameAsUser90);
        let finalUsername90 = null;
        let finalWhy90 = '';
        for (const c90 of candChain90) {
          if (!takenUsername90(c90)) { finalUsername90 = c90; break; }
        }
        if (!finalUsername90 && candChain90.length > 0) {
          let n90 = 2;
          while (takenUsername90(`${candChain90[0]}-${n90}`)) n90 += 1;
          finalUsername90 = `${candChain90[0]}-${n90}`;
          finalWhy90 = 'اسم المستخدم كان مكرراً أو محتكراً — وُلِّد بديل فريد';
        }
        if (!finalUsername90) {
          finalUsername90 = `st.${generateImportPassword(6).toLowerCase()}`;
          finalWhy90 = 'اسم المستخدم وُلِّد تلقائياً (الاسم غير صالح للاستخدام)';
        } else if (!finalWhy90 && uName && finalUsername90.toLowerCase() !== uLc) {
          finalWhy90 = uName ? 'اسم المستخدم استُبدل ببديل مشتق من البريد أو الاسم' : 'اسم المستخدم كان ناقصاً في الملف — وُلِّد بديل';
        }
        if (!finalUsername90) { fail(usernameErrorAr(uName) || 'تعذر توليد اسم مستخدم صالح'); continue; }
        let email87 = rawEmail90 || `${finalUsername90.replace(/\s+/g, '.')}@students.local`;
        if (batchSyncEmails.has(email87.toLowerCase())) {
          notes89.push('البريد مستخدم من صف سابق في الملف نفسه (بريد مشترك) — وُلِّد بريد داخلي فريد');
          email87 = `${finalUsername90.replace(/\s+/g, '.')}@students.local`;
        }
        batchSyncEmails.add(email87.toLowerCase());
        markSeen87(null);
        seenSyncUsernames.add(finalUsername90.toLowerCase());
        if (dryRun) {
          results.push({ row: rowNo, status: 'valid', action: 'create', username: finalUsername90, nameAr, role: 'STUDENT', course: courseLabel87, note: note87(finalWhy90) });
          continue;
        }
        let account = null;
        let createFail90 = '';
        for (let attempt90 = 0; attempt90 < 30 && !account; attempt90 += 1) {
          const unameTry90 = attempt90 === 0 ? finalUsername90 : `${finalUsername90}-${attempt90 + 1}`;
          try {
            account = await prisma.user.create({
              data: {
                username: unameTry90,
                email: email87,
                passwordHash: await hashPassword(setPw87),
                role: 'STUDENT',
                nameAr,
                mustChangePassword: mustChange87,
                createdByAdminId: req.user.id, // بنفس قاعدة POST / وv86
              },
            });
            if (account && account.role === 'STUDENT') account.studentCode = await assignStudentCode(account.id);
            if (attempt90 > 0) {
              notes89.push(`اسم المستخدم وُلِّد بلاحقة رقمية (${unameTry90}) — تعارض فريدية لحظي`);
              finalUsername90 = unameTry90;
            }
          } catch (e90) {
            if (e90?.code !== 'P2002') throw e90;
            const tgt90 = String(JSON.stringify(e90?.meta?.target ?? e90?.message ?? ''));
            if (/email/i.test(tgt90)) { createFail90 = 'البريد يعود لحساب آخر (تعارض لحظي) — أعد الفحص ثم أعد رفع الملف'; break; }
            // تعارض اسم المستخدم — جرّب اللاحقة التالية
          }
        }
        if (!account) {
          fail(createFail90 || 'تعذر إنشاء الحساب (تعارض فريدية) — أعد الفحص ثم أعد رفع الملف');
          continue;
        }
        invalidateUserCache(account.id);
        created += 1;
        let enrollNote90 = '';
        try {
          await prisma.enrollment.create({ data: { studentId: account.id, courseId: syncCourse.id } });
        } catch {
          enrollNote90 = 'أُنشئ الحساب لكن تعذر تسجيله في المقرر — سجّله يدوياً من شاشة المقرر';
        }
        results.push({
          row: rowNo, status: 'created', id: account.id, username: finalUsername90, nameAr,
          role: 'STUDENT', course: courseLabel87,
          password: setPw87, mustChangePassword: mustChange87,
          ...(enrollNote90 ? { note: enrollNote90 } : {}),
        });
        continue;
      }

      if (!nameAr) { fail('الاسم الكامل فارغ'); continue; }

      // v89 — رسالة المدقق بالعربية داخل الاستيراد (كانت الإنجليزية تظهر للمالك)
      const uErr = usernameError(username);
      if (uErr) { fail(usernameErrorAr(username)); continue; }

      const role = requestedRole || (rowRoleRaw ? rowRoleRaw.toUpperCase() : 'STUDENT');
      if (!['STUDENT', 'TEACHER', 'ADMIN'].includes(role)) { fail('دور غير معروف'); continue; }
      if (role === 'OWNER') { fail('لا يمكن إنشاء مالك من الاستيراد'); continue; }
      if (role !== 'STUDENT' && req.user.role !== 'OWNER') { fail('استيراد مدرس/أدمن للمالك حصراً'); continue; }

      // كلمة المرور: مُقدمة (تُطبَّع بمعيار v82) أو مولّدة — وكلتاهما كلمة
      // افتراضية مؤقتة تُجبَر تغييرها أول دخول (v91 — بلاغ المالك أعلاه)
      let setPw = null;
      const mustChange = true; // v91 — إجبار التغيير في كل حساب جديد من الاستيراد
      if (rawPassword) {
        setPw = normalizeSetPassword(rawPassword);
        if (setPw.length < 6) { fail('كلمة المرور أقل من 6 محارف'); continue; }
      } else {
        setPw = generateImportPassword(8);
      }

      // البريد: مُقدَّم أو مستنتج من اسم المستخدم (فريد بالقاعدة)
      const email = rawEmail || `${username.replace(/\s+/g, '.')}@students.local`;

      // التعارضات مع الأحياء والمحذوفين ومع بقية الملف — قبل أي كتابة
      // (v88 — من خريطة الجملة الواحدة أعلاه بدل استعلامين لكل صف)
      if (seenUsernames.has(username)) { skip('اسم المستخدم مكرر داخل الملف نفسه'); continue; }
      if (seenEmails.has(email)) { skip('البريد مكرر داخل الملف نفسه'); continue; }
      const takenUsername = takenUsernameMap.get(username) || null;
      if (takenUsername) {
        if (takenUsername.deletedAt) { fail('اسم المستخدم محتكر بحساب في سلة المحذوفات — استعده أولاً'); }
        else { skip('اسم المستخدم موجود مسبقاً — تجاوز بلا تعديل'); }
        continue;
      }
      const takenEmail = takenEmailMap.get(email) || null;
      if (takenEmail) {
        if (takenEmail.deletedAt) { fail('البريد محتكر بحساب في سلة المحذوفات — استعده أولاً'); }
        else { skip('البريد موجود مسبقاً — تجاوز بلا تعديل'); }
        continue;
      }
      seenUsernames.add(username);
      seenEmails.add(email);

      // المقرر: معرف | عنوان عربي | كود وصول — المقرر المدفوع يُسجل فقط
      // والوصول يبقى بقواعد الأكواد/الدفع كالعادة (لا منح وصول صامت)
      let courseId = null;
      let courseLabel = '';
      if (courseRef) {
        let course = null;
        course = await prisma.course.findUnique({ where: { id: courseRef }, select: { id: true, titleAr: true } }).catch(() => null);
        if (!course) course = await prisma.course.findFirst({ where: { titleAr: courseRef }, select: { id: true, titleAr: true } });
        if (!course) {
          const byCode = await prisma.accessCode.findFirst({ where: { code: courseRef }, select: { courseId: true } });
          if (byCode?.courseId) {
            course = await prisma.course.findUnique({ where: { id: byCode.courseId }, select: { id: true, titleAr: true } });
          }
        }
        if (!course) { fail('المقرر غير موجود (معرف أو عنوان أو كود غير صالح)'); continue; }
        if (req.user.role === 'TEACHER') {
          const owned = await prisma.course.findFirst({ where: { id: course.id, ...teacherScope }, select: { id: true } });
          if (!owned) { fail('المقرر ليس من مقرراتك التدريسية'); continue; }
        }
        courseId = course.id;
        courseLabel = course.titleAr;
      } else if (req.user.role === 'TEACHER') {
        fail('حدد عمود المقرر — المعلم يستورد الطلاب إلى مقرراته حصراً');
        continue;
      }

      if (dryRun) {
        results.push({ row: rowNo, status: 'valid', username, nameAr, role, course: courseLabel });
        continue;
      }

      // التنفيذ: إنشاء الحساب ثم التسجيل — فشل تسجيل المقرر لا يفشل الحساب
      const data = {
        username,
        email,
        passwordHash: await hashPassword(setPw),
        role,
        nameAr,
        mustChangePassword: mustChange,
      };
      if (role === 'ADMIN') {
        data.ownerId = req.user.id; // المالك يستورد أدمن في سلسلته
      } else {
        data.createdByAdminId = req.user.id; // طالب/مدرس منشأ — بنفس قاعدة POST /
      }
      const user = await prisma.user.create({ data });
      // v107 — كود الطالب الفريد عند الاستيراد
      if (user.role === 'STUDENT') user.studentCode = await assignStudentCode(user.id);
      invalidateUserCache(user.id);
      created += 1;

      let enrolled = false;
      if (courseId) {
        // v87 — التسجيل عند الاستيراد العادي يعيد تفعيل الصف المُزال إن وجد
        // (استيراد طالب سبق إزالته من المقرر يعيد أنشطته كما كانت)
        const already = await prisma.enrollment.findFirst({ where: { studentId: user.id, courseId }, select: { id: true, removedAt: true } });
        if (already && already.removedAt) {
          await prisma.enrollment.update({ where: { id: already.id }, data: { removedAt: null } });
        } else if (!already) {
          await prisma.enrollment.create({ data: { studentId: user.id, courseId } });
        }
        enrolled = true;
      }
      results.push({
        row: rowNo, status: 'created', id: user.id, username, nameAr,
        role, course: courseLabel, enrolled,
        password: setPw, mustChangePassword: mustChange,
      });
    }

    const failedRows = results.filter((r) => r.status === 'failed');
    const skippedRows = results.filter((r) => r.status === 'skipped');

    // ═══ v87 — تنفيذ الإزالة بعد معالجة الصفوف (المزامنة حصراً والتنفيذ فقط)
    // مَن ليس في الملف يُزال من المقرر إزالة ناعمة — الصف وكل أنشطته تبقى
    // (محاولات + درجات + تقدم الدروس) ويعود التسجيل لاحقاً يعيد تفعيلها
    // ═══ v89 — الإزالة بحماية المطالبات + الاستعادة التلقائية من السلة ═══
    let removed = 0;
    let enrolled87 = 0;
    let kept87 = 0;
    let restored87 = 0;
    if (syncMode) {
      // v89 — الاستعادة التلقائية لصفوف السلة دفعة واحدة (نفس دلالة
      // POST /users/trash/restore حرفياً: مسح ختم الحذف وحقول اللقطة + إبطال كاش)
      if (!dryRun && restorePlans.length > 0) {
        await prisma.user.updateMany({
          where: { id: { in: restorePlans.map((p) => p.user.id) }, deletedAt: { not: null } },
          data: { deletedAt: null, trashSnapshotFileId: null, trashSnapshotAt: null },
        });
        for (const p of restorePlans) invalidateUserCache(p.user.id);
        for (const p of restorePlans) {
          const enr = await prisma.enrollment.findFirst({
            where: { studentId: p.user.id, courseId: syncCourse.id },
            select: { id: true, removedAt: true },
          });
          let reactivated = false;
          if (enr && enr.removedAt) {
            await prisma.enrollment.update({ where: { id: enr.id }, data: { removedAt: null } });
            reactivated = true;
          } else if (!enr) {
            await prisma.enrollment.create({ data: { studentId: p.user.id, courseId: syncCourse.id } });
          }
          results.push({
            row: p.rowNo, status: 'restored', id: p.user.id, username: p.user.username,
            nameAr: p.nameAr, role: 'STUDENT', course: syncCourse.titleAr,
            reactivated, note: p.note,
          });
        }
      }
      enrolled87 = results.filter((r) => r.status === 'enrolled').length;
      kept87 = results.filter((r) => r.status === 'kept' || (r.status === 'valid' && r.action === 'kept')).length;
      restored87 = results.filter((r) => r.status === 'restored' || (r.status === 'valid' && r.action === 'restore')).length;
      // v89 — قائمة الإزالة من المطالبات: يُزال فقط مَن لا يطالبه أي صف من
      // الملف (بالاسم أو بالبريد المعطى أو المستنتق) — حتى الصفوف الفاشلة
      // تحمي أصحابها من الإزالة، ومَن استُعاد تلقائياً يُطالَب بصفه
      removalSet = enrolledLive87
        .filter((e) => !claimedIds.has(e.studentId))
        .map((e) => ({
          enrollmentId: e.id, id: e.student.id, username: e.student.username,
          nameAr: e.student.nameAr, nameEn: e.student.nameEn || e.student.nameAr,
        }));
      if (!dryRun && removalSet.length > 0) {
        const r87 = await prisma.enrollment.updateMany({
          where: { id: { in: removalSet.map((x) => x.enrollmentId) }, removedAt: null },
          data: { removedAt: new Date() },
        });
        removed = r87.count;
      }
    }

    if (syncMode) {
      // v90 — عدد طلاب المقرر النهائي: للفحص «سيصبح» وللتنفيذ «صار» — كي
      // يتحقق المالك أن ملفه كله (129 مثلاً) صار في المقرر فعلاً بغض النظر
      // عن توزيع الأدوار (أُنشئ/سُجِّل/استُعيد/بقي)
      const courseTotal90 = dryRun
        ? results.filter((r) => r.status === 'valid'
          && (r.action === 'kept' || r.action === 'enroll' || r.action === 'create' || r.action === 'restore')).length
        : kept87 + created + enrolled87 + restored87;
      return res.json({
        ok: true,
        dryRun,
        sync: true,
        course: { id: syncCourse.id, title: syncCourse.titleAr },
        total: dataRows.length,
        created,
        enrolled: enrolled87,
        kept: kept87,
        restored: restored87, // v89 — استعادة تلقائية من السلة (فحصاً وتنفيذاً)
        expectedTotal: dryRun ? courseTotal90 : undefined, // v90 — عدد المقرر بعد المزامنة (فحص)
        courseTotalAfter: dryRun ? undefined : courseTotal90, // v90 — عدد المقرر الآن (تنفيذ)
        removed: dryRun ? undefined : removed,
        removedCount: removalSet.length,
        removedList: removalSet,
        valid: dryRun ? results.filter((r) => r.status === 'valid').length : undefined,
        failed: failedRows.length,
        skipped: skippedRows.length,
        results,
      });
    }

    return res.json({
      ok: true,
      dryRun,
      total: dataRows.length,
      created,
      valid: dryRun ? results.filter((r) => r.status === 'valid').length : undefined,
      failed: failedRows.length,
      skipped: skippedRows.length,
      results,
    });
  } catch (err) {
    console.error('Import users error:', err);
    return res.status(500).json({ error: 'Failed to import users' });
  }
});

// ============================================================================
// v86 — نقاطتان 2+3: سلة المحذوفات (حذف ناعم 30 يوماً) + لقطة Google Drive
// ============================================================================
// GET    /api/users/trash                ← قائمة المحذوفين في نطاق الدور + تنقية تلقائية للمنتهين
// POST   /api/users/trash/restore        ← { ids | all } استعادة بكل بياناته
// POST   /api/users/trash/purge          ← { ids | all } حذف نهائي (لقطة Drive أولاً) — طلاب حصراً
// GET    /api/users/trash/:id/snapshot   ← تنزيل لقطة Drive للحساب المحذوف
//
// الاستعادة ترفع فلاتر المحذوف في كل الشاشات فوراً (كلها deletedAt: null)
// ويُبطَل كاش attachUser — إن اخترق حي اسم مستخدم المحذوف خلال الفترة
// يُعاد الصف skipped بسبب واضح (تعارض فريد) بلا فشل كلي للدفعة.
// التنقية النهائية للطلاب حصراً: حذف مدرس نهائياً كان يسقط مقرراته كاسكيدياً
// (Course.teacher Cascade) — فالمدرس في السلة يُستعاد أو يبقى، بلا زر تنقية.

router.get('/trash', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireTeacherPermission('teach_students'), async (req, res) => {
  try {
    // تنقية تلقائية للمنتهين (فترة السلة انقضت) — أفضل جهد بسقف كل استدعاء
    let autoPurged = 0;
    try {
      const ap = await purgeExpiredTrash({
        limit: TRASH_AUTO_PURGE_MAX,
        deletedBy: { id: req.user.id, username: req.user.username, role: req.user.role },
      });
      autoPurged = ap.purgedCount;
    } catch (e) {
      console.error('Trash auto-purge failed (non-fatal):', String(e?.message || e).split('\n')[0]);
    }

    // v99 — «يتم تخزينهم جميعاً على الدرايف» (طلب المالك): رفع اللقطات الناقصة
    // عند فتح الأرشيف — دفعة صغيرة كل فتح (أفضل جهد) حتى تكتمل السلة على Drive
    // بلا تدخل يدوي. للمالك كل الأدوار (مدرسون/طلبة/أدمن) — للأدمن نطاقه.
    let snapshotsUploaded = 0;
    if (req.user.role === 'OWNER' || req.user.role === 'ADMIN') {
      try {
        const missing = await prisma.user.findMany({
          where: { deletedAt: { not: null }, trashSnapshotFileId: null, ...trashScopeWhere(req.user) },
          select: { id: true, username: true, deletedAt: true },
          orderBy: { deletedAt: 'desc' },
          take: 6,
        });
        for (const u of missing) {
          const full = await prisma.user.findUnique({ where: { id: u.id } });
          if (!full) continue;
          const fileId = await uploadUserTrashSnapshot(full, {
            deletedBy: { id: req.user.id, username: req.user.username, role: req.user.role },
          });
          if (fileId) snapshotsUploaded += 1;
        }
      } catch (e) {
        console.error('Trash snapshot backfill failed (non-fatal):', String(e?.message || e).split('\n')[0]);
      }
    }

    const rows = await prisma.user.findMany({
      where: { deletedAt: { not: null }, ...trashScopeWhere(req.user) },
      orderBy: { deletedAt: 'desc' },
      select: {
        id: true, username: true, email: true, nameAr: true, nameEn: true,
        role: true, color: true, avatar: true,
        deletedAt: true, trashSnapshotFileId: true, trashSnapshotAt: true,
        _count: { select: { coursesEnrolled: true, testAttempts: true, grades: true } },
      },
    });
    return res.json({
      ok: true,
      retentionDays: TRASH_RETENTION_DAYS,
      autoPurged,
      snapshotsUploaded, // v99 — عدد اللقطات المرفوعة في هذا الفتح
      trash: rows.map((u) => ({
        id: u.id,
        username: u.username,
        email: u.email || '',
        name: { ar: u.nameAr, en: u.nameEn || u.nameAr },
        role: u.role,
        color: u.color,
        avatar: u.avatar,
        deletedAt: u.deletedAt,
        purgeAt: u.deletedAt ? new Date(new Date(u.deletedAt).getTime() + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString() : null,
        snapshotReady: !!u.trashSnapshotFileId,
        snapshotAt: u.trashSnapshotAt,
        counts: {
          courses: u._count?.coursesEnrolled || 0,
          attempts: u._count?.testAttempts || 0,
          grades: u._count?.grades || 0,
        },
      })),
    });
  } catch (err) {
    console.error('Trash list error:', err);
    return res.status(500).json({ error: 'Failed to load trash' });
  }
});

router.post('/trash/restore', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireTeacherPermission('teach_students'), async (req, res) => {
  try {
    const { ids, all } = req.body || {};
    const useAll = all === true;
    if (!useAll && (!Array.isArray(ids) || ids.length === 0)) {
      return res.status(400).json({ error: 'Provide ids or all=true' });
    }

    const where = {
      deletedAt: { not: null },
      ...(useAll ? trashScopeWhere(req.user) : { ...trashScopeWhere(req.user), id: { in: ids } }),
    };
    const targets = await prisma.user.findMany({
      where,
      select: { id: true, username: true, email: true, nameAr: true, role: true },
    });
    // v95 — استعادة حساب مدرس من السلة = إدارة معلمين ← manage_teachers
    // v97 — بالفرعيات: استعادة المدرس ← edit_teachers، واستعادة الطالب ←
    // students_trash (أو الرئيسي في الحالتين).
    if (req.user.role === 'ADMIN' && targets.some((u) => u.role === 'TEACHER')
      && !adminNeedsPerm(req, res, 'manage_teachers/edit_teachers')) return undefined;
    if (req.user.role === 'ADMIN' && targets.some((u) => u.role === 'STUDENT')
      && !adminNeedsPerm(req, res, 'manage_students/students_trash')) return undefined;

    // المحددون خارج النطاق → skipped
    const skipped = [];
    if (!useAll) {
      const found = new Set(targets.map((u) => u.id));
      const seen = new Set();
      for (const id of ids) {
        if (!seen.has(id) && !found.has(id)) {
          skipped.push({ id, reason: 'Not found in trash or outside your scope' });
        }
        seen.add(id);
      }
    }

    let restored = 0;
    // v88 — بضع استعلامات بدل استعلامين لكل مستخدم (مهلة serverless 30/60s):
    // تعارضات الأحياء (اسم مستخدم أو بريد اختاره حي خلال فترة السلة) تُجلب
    // بجملة واحدة ثم التحديث updateMany دفعة واحدة — الدلالة مطابقة تماماً:
    // المتعارض skipped بسبب واضح، والمستعاد يفقد ختم الحذف ويُبطل كاشه.
    const names = targets.map((u) => u.username).filter(Boolean);
    const emails = targets.map((u) => u.email).filter(Boolean);
    const conflicts = (names.length || emails.length)
      ? await prisma.user.findMany({
          where: {
            deletedAt: null,
            OR: [
              ...(names.length ? [{ username: { in: names } }] : []),
              ...(emails.length ? [{ email: { in: emails } }] : []),
            ],
          },
          select: { username: true, email: true },
        })
      : [];
    const conflictNames = new Set(conflicts.map((c) => c.username));
    const conflictEmails = new Set(conflicts.map((c) => c.email).filter(Boolean));

    const restorable = [];
    for (const u of targets) {
      // تعارض فريد؟ حي اختار نفس اسم المستخدم/البريد خلال فترة السلة
      if (conflictNames.has(u.username) || (u.email && conflictEmails.has(u.email))) {
        skipped.push({ id: u.id, username: u.username, reason: 'Username or email is now taken by a live account' });
        continue;
      }
      restorable.push(u.id);
    }
    if (restorable.length > 0) {
      const upd = await prisma.user.updateMany({
        where: { id: { in: restorable }, deletedAt: { not: null } },
        data: { deletedAt: null, trashSnapshotFileId: null, trashSnapshotAt: null },
      });
      restored = upd.count;
      for (const id of restorable) invalidateUserCache(id); // درس v82 — لا أعلام قديمة في /auth/me
    }
    return res.json({ ok: true, restored, skipped });
  } catch (err) {
    console.error('Trash restore error:', err);
    return res.status(500).json({ error: 'Failed to restore from trash' });
  }
});

router.post('/trash/purge', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireTeacherPermission('teach_students'), async (req, res) => {
  try {
    const { ids, all } = req.body || {};
    const useAll = all === true;
    if (!useAll && (!Array.isArray(ids) || ids.length === 0)) {
      return res.status(400).json({ error: 'Provide ids or all=true' });
    }
    if (!useAll && ids.length > TRASH_PURGE_MAX) {
      return res.status(400).json({ error: `Too many ids (${ids.length}) — max ${TRASH_PURGE_MAX} per purge call` });
    }

    const where = {
      deletedAt: { not: null },
      ...(useAll ? trashScopeWhere(req.user) : { ...trashScopeWhere(req.user), id: { in: ids } }),
    };
    const targets = await prisma.user.findMany({
      where,
      select: { id: true, username: true, role: true, trashSnapshotFileId: true },
    });
    // v95 — تنقية حساب مدرس من السلة = إدارة معلمين ← manage_teachers
    // v97 — بالفرعيات: تنقية المدرس ← delete_teachers، وتنقية الطالب ←
    // students_trash (أو الرئيسي في الحالتين).
    if (req.user.role === 'ADMIN' && targets.some((u) => u.role === 'TEACHER')
      && !adminNeedsPerm(req, res, 'manage_teachers/delete_teachers')) return undefined;
    if (req.user.role === 'ADMIN' && targets.some((u) => u.role === 'STUDENT')
      && !adminNeedsPerm(req, res, 'manage_students/students_trash')) return undefined;
    if (targets.length > TRASH_PURGE_MAX) {
      return res.status(400).json({ error: `Scope has ${targets.length} trashed accounts — purge in batches of ${TRASH_PURGE_MAX}` });
    }

    const skipped = [];
    if (!useAll) {
      const found = new Set(targets.map((u) => u.id));
      const seen = new Set();
      for (const id of ids) {
        if (!seen.has(id) && !found.has(id)) {
          skipped.push({ id, reason: 'Not found in trash or outside your scope' });
        }
        seen.add(id);
      }
    }

    const deletedBy = { id: req.user.id, username: req.user.username, role: req.user.role };
    const { purged, skipped: purgeSkipped } = await purgeUsersHard(targets, { deletedBy, snapshotMissing: true });
    return res.json({ ok: true, purged: purged.length, purgedRows: purged, skipped: [...skipped, ...purgeSkipped] });
  } catch (err) {
    console.error('Trash purge error:', err);
    return res.status(500).json({ error: 'Failed to purge trash' });
  }
});

router.get('/trash/:id/snapshot', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireTeacherPermission('teach_students'), async (req, res) => {
  try {
    const { id } = req.params;
    const target = await prisma.user.findFirst({
      where: { id, deletedAt: { not: null }, ...trashScopeWhere(req.user) },
      select: { id: true, username: true, trashSnapshotFileId: true },
    });
    if (!target) return res.status(404).json({ error: 'Trashed account not found' });
    if (!target.trashSnapshotFileId) {
      return res.status(400).json({ code: 'NO_SNAPSHOT', error: 'No Drive snapshot for this account yet' });
    }
    const { readJson } = await import('../utils/driveArchive.js');
    const payload = await readJson(target.trashSnapshotFileId);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="trash-snapshot-${target.username}-${target.id}.json"`);
    return res.send(JSON.stringify(payload, null, 2));
  } catch (err) {
    if (err?.code === 'DRIVE_UNAVAILABLE' || err?.code === 'DRIVE_CORRUPT') {
      return res.status(502).json({ code: err.code, error: err.message });
    }
    console.error('Trash snapshot error:', err);
    return res.status(500).json({ error: 'Failed to fetch snapshot' });
  }
});

// v107 — كود الطالب: عرض كودي
router.get('/me/student-code', requireAuth, async (req, res) => {
  try {
    const u = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { studentCode: true, role: true },
    });
    res.json({ studentCode: u?.studentCode || null, role: u?.role });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

// v107 — كود الطالب: تعبئة الطلاب القدماء بلا كود (لمرة واحدة بعد الترقية)
router.post('/students/backfill-codes', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const result = await backfillStudentCodes();
    res.json(result);
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

export default router;
