/**
 * v61 — مسار أكواد الوصول الفردية للمقررات المدفوعة
 * ============================================================
 * الأدمن (والمالك):
 *   GET    /api/access-codes            — قائمة الأكواد (فلاتر: studentId/courseId/status)
 *   POST   /api/access-codes            — توليد: { studentIds:[...], ... } كود لكل طالب (v64)
 *                                           أو { studentId, count?, ... } عدة أكواد لطالب واحد (v61)
 *                                           مع نوعية الكود: courseId محدد أو allCourses: true (v65)
 *   PATCH  /api/access-codes/:id        — إيقاف/تشغيل { revoked: true|false }
 *   DELETE /api/access-codes/:id        — حذف نهائي
 *
 * الطالب:
 *   POST   /api/access-codes/redeem     — استبدال كوده { code } → تفعيل + تسجيل في المقرر
 *   GET    /api/access-codes/mine       — أكوادي وحالتها
 *   GET    /api/access-codes/status/:courseId — حالتي على مقرر مدفوع (هل وصولي سارٍ؟ ومتى ينتهي؟)
 */
import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { withDbRetry } from '../utils/dbRetry.js';
import {
  generateAccessCode, normalizeCodeInput, codeStatus, isCodeActive,
  paidAccessState, isPaidCourse, daysLeft,
} from '../utils/access.js';

const router = Router();

function serializeCode(row) {
  const status = codeStatus(row);
  return {
    id: row.id,
    code: row.code,
    durationDays: row.durationDays,
    // v65 — true = كود «لجميع المقررات» (courseId=null) يفتح كل المقررات المدفوعة
    allCourses: !row.courseId,
    note: row.note || null,
    createdBy: row.createdBy || null,
    createdAt: row.createdAt,
    activatedAt: row.activatedAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    status,
    daysLeft: status === 'active' ? daysLeft(row.expiresAt) : null,
    student: row.student
      ? {
          id: row.student.id,
          username: row.student.username,
          name: { ar: row.student.nameAr, en: row.student.nameEn || row.student.nameAr },
          email: row.student.email,
        }
      : null,
    course: row.course
      ? {
          id: row.course.id,
          title: { ar: row.course.titleAr, en: row.course.titleEn || row.course.titleAr },
          isFree: row.course.isFree,
          price: row.course.price,
        }
      : null,
  };
}

// ===========================================================================
// الطالب — يُركَّب قبل أي تحقق أدمن (المسارات مختلفة لا تعارض بينها)
// ===========================================================================

/** POST /api/access-codes/redeem — الطالب يستبدل كوده الفردي */
router.post('/redeem', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const rawInput = String(req.body?.code || '').trim().toUpperCase();
    if (!rawInput) return res.status(400).json({ error: 'Access code is required' });

    // تطبيع الإدخال إلى الشكل المخزَّن KA-XXXX-XXXX-XXXX:
    // الطالب قد يكتبه بشرطات أو بدونها وبأحرف صغيرة — يُزال كل غير الأحرف
    // والأرقام ثم يُعاد تنسيقه 4-4-4 بعد البادئة KA إن وُجدت وطولها سليم.
    const alnum = normalizeCodeInput(rawInput);
    let canonical = rawInput;
    const body = alnum.startsWith('KA') ? alnum.slice(2) : alnum;
    if (body.length === 12) {
      canonical = `KA-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
    }

    const code = await withDbRetry(() =>
      prisma.accessCode.findFirst({
        where: { OR: [{ code: canonical }, ...(rawInput !== canonical ? [{ code: rawInput }] : [])] },
        include: { course: { select: { id: true, titleAr: true, titleEn: true, isFree: true, price: true, isPublished: true } } },
      }));

    if (!code) return res.status(404).json({ error: 'Invalid access code', code: 'CODE_NOT_FOUND' });
    if (code.studentId !== req.user.id) {
      return res.status(403).json({ error: 'This code belongs to another student', code: 'CODE_OTHER_STUDENT' });
    }
    if (code.revokedAt) {
      return res.status(403).json({ error: 'This code has been disabled — contact the administration', code: 'CODE_REVOKED' });
    }
    // v65 — كود «لجميع المقررات» (courseId=null): بلا فحص مقرر — يفتح كل المدفوع
    const allCoursesCode = !code.courseId;
    if (!allCoursesCode) {
      if (!code.course) return res.status(404).json({ error: 'Course not found', code: 'COURSE_NOT_FOUND' });
      if (!isPaidCourse(code.course)) {
        return res.status(400).json({ error: 'This course is free — no access code needed', code: 'COURSE_FREE' });
      }
    }
    if (codeStatus(code) === 'active' || code.activatedAt) {
      return res.status(409).json({
        error: 'This code was already activated',
        code: 'CODE_ALREADY_USED',
        expiresAt: code.expiresAt,
      });
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + code.durationDays * 86400000);

    const result = await prisma.$transaction(async (tx) => {
      // تفعيل الكود (حرس: من激活 بالتوازي يخسر هنا)
      const updated = await tx.accessCode.updateMany({
        where: { id: code.id, activatedAt: null, revokedAt: null },
        data: { activatedAt: now, expiresAt },
      });
      if (updated.count !== 1) {
        const err = new Error('CODE_ALREADY_USED');
        err.code = 'CODE_ALREADY_USED';
        throw err;
      }
      if (allCoursesCode) {
        // v65 — تسجيل الطالب في كل المقررات المدفوعة المنشورة حالياً
        // (المقررات المستقبلية يفتحها باب الوصول مباشرة بلا تسجيل)
        const paidList = await tx.course.findMany({
          where: { OR: [{ isFree: false }, { price: { gt: 0 } }], isPublished: true },
          select: { id: true, isFree: true, price: true },
        });
        let enrolledCount = 0;
        for (const c of paidList) {
          if (!isPaidCourse(c)) continue;
          await tx.enrollment.upsert({
            where: { studentId_courseId: { studentId: req.user.id, courseId: c.id } },
            // v87 — الإزالة الناعمة تُلغى عند تفعيل كود الجميع (الوصول عاد)
            update: { removedAt: null },
            create: { studentId: req.user.id, courseId: c.id },
          });
          enrolledCount++;
        }
        return { enrolledCount };
      }
      // تسجيل الطالب في المقرر إن لم يكن مسجلاً (يدخل المجموع الموجود بلا مس)
      const enrollment = await tx.enrollment.upsert({
        where: { studentId_courseId: { studentId: req.user.id, courseId: code.courseId } },
        // v87 — استبدال الكود يعيد تفعيل تسجيل كان مُزالاً إزالة ناعمة
        update: { removedAt: null },
        create: { studentId: req.user.id, courseId: code.courseId },
      });
      return { enrollment };
    });

    console.log(`🔑 Access code redeemed → ${req.user.username} → ${allCoursesCode ? 'ALL paid courses' : `course ${code.courseId}`} until ${expiresAt.toISOString()}`);
    return res.json({
      ok: true,
      allCourses: allCoursesCode,
      courseId: code.courseId || null,
      enrollmentId: result.enrollment?.id ?? null,
      enrolledCount: result.enrolledCount ?? null,
      activatedAt: now,
      expiresAt,
      daysLeft: daysLeft(expiresAt, now),
    });
  } catch (err) {
    if (err?.code === 'CODE_ALREADY_USED') {
      return res.status(409).json({ error: 'This code was already activated', code: 'CODE_ALREADY_USED' });
    }
    console.error('Redeem access code error:', err?.message?.split('\n')[0]);
    // عطل قاعدة عابر → 503 (العميل يعيد المحاولة ولا يمسح الجلسة)
    if (/P1[07]|P20|ECONN|ETIMEDOUT|Connection/i.test(`${err?.code || ''}${err?.message || ''}`)) {
      return res.status(503).json({ error: 'Temporary server load — please retry in a moment' });
    }
    return res.status(500).json({ error: 'Redeem failed' });
  }
});

/** GET /api/access-codes/mine — أكواد الطالب نفسه */
router.get('/mine', requireAuth, async (req, res) => {
  try {
    const rows = await prisma.accessCode.findMany({
      where: { studentId: req.user.id },
      include: {
        course: { select: { id: true, titleAr: true, titleEn: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return res.json({ codes: rows.map((r) => serializeCode({ ...r, student: null })) });
  } catch (err) {
    console.error('List my access codes error:', err?.message?.split('\n')[0]);
    return res.status(500).json({ error: 'Failed to fetch access codes' });
  }
});

/** GET /api/access-codes/status/:courseId — حالة وصول الطالب لمقرر مدفوع */
router.get('/status/:courseId', requireAuth, async (req, res) => {
  try {
    const courseId = req.params.courseId;
    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, isFree: true, price: true },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (!isPaidCourse(course)) return res.json({ paid: false, hasAccess: true, expiresAt: null, daysLeft: null });

    const enrollment = await prisma.enrollment.findFirst({
      where: { studentId: req.user.id, courseId, removedAt: null }, // v87 — المُزال من المقرر ليس مسجلاً
      select: { id: true },
    });
    const state = await paidAccessState(prisma, req.user.id, courseId);
    return res.json({
      paid: true,
      enrolled: !!enrollment,
      // v118 — المقرر المدفوع يتطلّب دفعًا مكتملًا أو كودًا سارٍيًا فقط؛
      // المنحة القديمة لم تَعُد تفتح وصولًا (حتى للمسجَّل بلا كود/دفع).
      hasAccess: state.hasPayment || !!state.activeCode || !!state.allCoursesCode,
      viaPayment: state.hasPayment,
      viaCode: !!state.activeCode,
      viaAllCourses: !!state.viaAllCourses,
      legacyGrant: state.legacyGrant && !!enrollment,
      expiresAt: state.expiresAt,
      daysLeft: state.daysLeft,
    });
  } catch (err) {
    console.error('Access status error:', err?.message?.split('\n')[0]);
    return res.status(500).json({ error: 'Failed to fetch access status' });
  }
});

// ===========================================================================
// الأدمن / المالك
// ===========================================================================

/** GET /api/access-codes — قائمة الأكواد للطاقم */
router.get('/', requireAuth, requireRole('ADMIN', 'OWNER'), async (req, res) => {
  try {
    const { studentId, courseId, status } = req.query;
    const where = {};
    if (studentId) where.studentId = String(studentId);
    if (courseId) where.courseId = String(courseId);
    const rows = await prisma.accessCode.findMany({
      where,
      include: {
        student: { select: { id: true, username: true, nameAr: true, nameEn: true, email: true } },
        course: { select: { id: true, titleAr: true, titleEn: true, isFree: true, price: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    let codes = rows.map(serializeCode);
    if (status) codes = codes.filter((c) => c.status === String(status));
    return res.json({ codes });
  } catch (err) {
    console.error('List access codes error:', err?.message?.split('\n')[0]);
    return res.status(500).json({ error: 'Failed to fetch access codes' });
  }
});

/**
 * POST /api/access-codes — توليد كود أو دفعة
 * ============================================================
 * الوضع الجديد (v64 — اختيار بالعلامات checkbox):
 *   Body: { studentIds: [id, id, ...], courseId, durationDays, note? }
 *   → كود واحد لكل طالب من المختارين (مجموعة أكواد لمجموعة طلاب، لكل منهم كود)
 *
 * نوعية الكود (v65):
 *   - الافتراضي: { courseId } — كود لمقرر مدفوع محدد (كما كان)
 *   - الجديد: { allCourses: true } — كود «لجميع المقررات» (courseId=null)
 *     يفتح كل المقررات المدفوعة الحالية والمستقبلية حتى تاريخ الانتهاء.
 *     يُرفض الطلب لو أُرسل courseId مع allCourses معاً (لا لبس).
 *
 * الوضع القديم (v61 — يبقى شغّالاً حرفياً للتوافق):
 *   Body: { studentId, courseId, durationDays, note?, count? }
 *   → count كود لنفس الطالب الواحد (1-50)
 *
 * يعيد: { codes: [serializeCode...], perStudent: bool }
 */
router.post('/', requireAuth, requireRole('ADMIN', 'OWNER'), async (req, res) => {
  try {
    const { studentId, studentIds, courseId, durationDays, note, count, allCourses } = req.body;

    // دمج الوضعين: مصفوفة طلاب (checkbox) أو طالب واحد (قديم) — مع إزالة التكرار
    const perStudentBatch = Array.isArray(studentIds);
    const ids = perStudentBatch
      ? [...new Set(studentIds.map((x) => String(x || '').trim()).filter(Boolean))]
      : [String(studentId || '').trim()].filter(Boolean);

    if (!ids.length) {
      return res.status(400).json({ error: 'studentId/studentIds is required' });
    }
    if (ids.length > 200) {
      return res.status(400).json({ error: 'Too many students in one batch — maximum is 200' });
    }
    // v65 — نوعية الكود: جميع المقررات أو مقرر محدد (ليس الاثنان معاً)
    const scopeAll = allCourses === true || allCourses === 'true';
    if (scopeAll && courseId) {
      return res.status(400).json({ error: 'courseId must be omitted when allCourses is true' });
    }
    if (!scopeAll && !courseId) {
      return res.status(400).json({ error: 'studentId/studentIds and courseId are required' });
    }
    const days = parseInt(durationDays, 10);
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
      return res.status(400).json({ error: 'durationDays must be between 1 and 3650' });
    }
    // الوضع الجديد: كود واحد لكل طالب حرفياً — الوضع القديم: count لنفس الطالب
    const howMany = perStudentBatch ? 1 : Math.min(Math.max(parseInt(count, 10) || 1, 1), 50);

    // استعلامان اثنان فقط مهما كان عدد الطلاب (درس v62: لا استعلام لكل عنصر)
    const [studentsFound, course] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, role: true, username: true } }), // v86 — المحذوف لا يُمنح أكواداً
      scopeAll
        ? Promise.resolve(null)
        : prisma.course.findUnique({ where: { id: courseId }, select: { id: true, isFree: true, price: true, titleAr: true } }),
    ]);
    const foundMap = new Map(studentsFound.map((s) => [s.id, s]));
    const invalidIds = ids.filter((id) => {
      const s = foundMap.get(id);
      return !s || s.role !== 'STUDENT';
    });
    if (invalidIds.length) {
      return res.status(400).json({ error: 'Some selected ids are not STUDENT accounts', invalidIds });
    }
    if (!scopeAll) {
      if (!course) return res.status(404).json({ error: 'Course not found' });
      if (!isPaidCourse(course)) {
        return res.status(400).json({ error: 'Access codes are for paid courses only — this course is free', code: 'COURSE_FREE' });
      }
    }

    const created = [];
    for (const sid of ids) {
      for (let i = 0; i < howMany; i++) {
        // توليد مع إعادة محاولة على تصادم unique (احتمال شبه معدوم)
        let row = null;
        for (let attempt = 0; attempt < 5 && !row; attempt++) {
          try {
            row = await prisma.accessCode.create({
              data: {
                code: generateAccessCode(),
                studentId: sid,
                courseId: scopeAll ? null : courseId,
                durationDays: days,
                note: note ? String(note).slice(0, 200) : null,
                createdBy: req.user.id,
              },
              include: {
                student: { select: { id: true, username: true, nameAr: true, nameEn: true, email: true } },
                course: { select: { id: true, titleAr: true, titleEn: true, isFree: true, price: true } },
              },
            });
          } catch (e) {
            if (!/unique|P2002/i.test(`${e?.code || ''}${e?.message || ''}`)) throw e;
          }
        }
        if (!row) throw new Error('Failed to generate a unique code');
        created.push(serializeCode(row));
      }
    }

    console.log(`🔑 ${created.length} access code(s) generated for ${ids.length} student(s) → ${scopeAll ? 'ALL paid courses' : `course ${course.titleAr}`} (${days} days) by ${req.user.username}${perStudentBatch ? ' [batch per-student]' : ''}${scopeAll ? ' [all-courses]' : ''}`);
    return res.status(201).json({ codes: created, perStudent: perStudentBatch });
  } catch (err) {
    console.error('Create access code error:', err?.message?.split('\n')[0]);
    return res.status(500).json({ error: 'Failed to create access code' });
  }
});

/** PATCH /api/access-codes/:id — إيقاف/تشغيل */
router.patch('/:id', requireAuth, requireRole('ADMIN', 'OWNER'), async (req, res) => {
  try {
    const existing = await prisma.accessCode.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Access code not found' });
    const revoked = req.body?.revoked !== false;
    const updated = await prisma.accessCode.update({
      where: { id: existing.id },
      data: { revokedAt: revoked ? new Date() : null },
      include: {
        student: { select: { id: true, username: true, nameAr: true, nameEn: true, email: true } },
        course: { select: { id: true, titleAr: true, titleEn: true, isFree: true, price: true } },
      },
    });
    return res.json({ code: serializeCode(updated) });
  } catch (err) {
    console.error('Update access code error:', err?.message?.split('\n')[0]);
    return res.status(500).json({ error: 'Failed to update access code' });
  }
});

/** DELETE /api/access-codes/:id — حذف نهائي */
router.delete('/:id', requireAuth, requireRole('ADMIN', 'OWNER'), async (req, res) => {
  try {
    await prisma.accessCode.delete({ where: { id: req.params.id } });
    return res.json({ ok: true });
  } catch (err) {
    if (err?.code === 'P2025') return res.status(404).json({ error: 'Access code not found' });
    console.error('Delete access code error:', err?.message?.split('\n')[0]);
    return res.status(500).json({ error: 'Failed to delete access code' });
  }
});

export default router;
