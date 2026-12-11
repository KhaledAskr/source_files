import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
// b19 — الشلال الموحّد: إتمام الدرس يراعي المحتوى + المواد + الاختبارات معاً
import { recomputeLessonsCompletion, lessonIdsOf } from '../utils/lessonCascade.js';
// v61 — باب المقرر المدفوع (دفع مكتمل أو كود وصول سارٍ)
import { paidAccessState } from '../utils/access.js';

const router = Router();

/**
 * GET /api/enrollments/me
 * Student — list my enrolled courses with progress.
 */
router.get('/me', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const enrollments = await prisma.enrollment.findMany({
      where: { studentId: req.user.id, removedAt: null, course: { deletedAt: null } }, // v87 — المُزال من المقرر لا يظهر في مقرراتي + v99 — المقرر المؤرشف يختفي كذلك
      include: {
        course: {
          include: {
            teacher: true,
            lessons: { select: { id: true } },
            // v87 — عدّاد طلاب المقرر المعروض للطالب: بلا السلة ولا المُزالين
            enrollments: { where: { student: { deletedAt: null }, removedAt: null }, select: { id: true } },
          },
        },
        lessonProgress: true,
        // b18 — إتمام العناصر (المواد) لشريط المناهج في مشغّل المقرر
        materialProgress: { select: { materialId: true, completed: true } },
        // b19 — إتمام اختبارات الدروس لعناصر المشغّل من نوع اختبار
        quizProgress: { select: { testId: true, completed: true } },
      },
      orderBy: { enrolledAt: 'desc' },
    });

    return res.json({
      enrollments: enrollments.map(e => ({
        id: e.id,
        progress: e.progress,
        enrolledAt: e.enrolledAt,
        completedAt: e.completedAt,
        course: {
          id: e.course.id,
          title: { ar: e.course.titleAr, en: e.course.titleEn || e.course.titleAr },
          description: { ar: e.course.descAr, en: e.course.descEn || e.course.descAr },
          image: e.course.image,
          level: e.course.level?.toLowerCase(),
          duration: { ar: e.course.durationAr, en: e.course.durationEn },
          price: { ar: e.course.priceAr, en: e.course.priceEn },
          // v120 — السعر الرقمي والعملة كما في كاتالوج formatCourse: عارض المقرر
          // (CourseViewer) يعتمد عليهما للتكّن «مقرر مدفوع من منظور الطالب» —
          // غيابهما كان يخفي شريط «أكمل التسجيل/تفعيل كود» عن الطالب المسجَّل
          // بلا دفع (استيراد/إضافة إدارية) فلا يجد أي زر دفع أو تفعيل.
          priceNumeric: typeof e.course.price === 'number' ? e.course.price : 0,
          currency: e.course.currency || 'EGP',
          isFree: e.course.isFree,
          rating: e.course.rating,
          lessons: e.course.lessons.length,
          students: e.course.enrollments.length,
          teacherId: e.course.teacherId,
          teacherName: {
            ar: e.course.teacher.nameAr,
            en: e.course.teacher.nameEn || e.course.teacher.nameAr,
          },
          teacherColor: e.course.teacher.color,
          teacherSubject: {
            ar: e.course.teacher.subjectAr,
            en: e.course.teacher.subjectEn || e.course.teacher.subjectAr,
          },
        },
        completedLessons: e.lessonProgress.filter(lp => lp.completed).length,
        totalLessons: e.course.lessons.length,
        // b18 — معرفات الدروس المكتملة: كانت صفوف lessonProgress تُحسب هنا
        // دون أن تُرسل أبداً — شريط تقدم مشغّل/عارض المقرر كان يبقى 0% دائماً
        completedLessonIds: e.lessonProgress.filter(lp => lp.completed).map(lp => lp.lessonId),
        // إبقاء الصفوف نفسها للتوافق مع أي عميل قديم يقرأ lessonProgress
        lessonProgress: e.lessonProgress,
        // b18 — معرفات المواد المكتملة (عناصر المشغّل) للشريط الجانبي
        completedMaterials: e.materialProgress.filter(mp => mp.completed).map(mp => mp.materialId),
        // b19 — معرفات الاختبارات المجتازة (عناصر المشغّل من نوع اختبار)
        completedQuizzes: e.quizProgress.filter(qp => qp.completed).map(qp => qp.testId),
      })),
    });
  } catch (err) {
    console.error('List my enrollments error:', err);
    return res.status(500).json({ error: 'Failed to fetch enrollments' });
  }
});

/**
 * POST /api/enrollments
 * Student — enroll in a course.
 * Body: { courseId }
 *
 * 🔐 SECURITY FIX (C2): كانت النقطة تُسجّل الطالب في أي مقرر مدفوع بدون
 * فحص الدفع. الآن يُشترط:
 *   - المقرر منشور (isPublished).
 *   - إما أن يكون مجاناً (isFree) — أو وجود دفع «مكتمل» لنفس الطالب على
 *     نفس المقرر (يعتمد الويبهوك/التحقق من /payments/success).
 */
router.post('/', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const { courseId } = req.body;
    if (!courseId) return res.status(400).json({ error: 'courseId is required' });

    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    // v99 — لا تسجيل ذاتي في مقرر مؤرشف (استعده الإدارة من الأرشيف أولاً)
    if (course.deletedAt) return res.status(404).json({ error: 'Course not found', code: 'COURSE_ARCHIVED' });
    if (!course.isPublished) {
      return res.status(403).json({ error: 'Course is not published' });
    }

    const existing = await prisma.enrollment.findUnique({
      where: { studentId_courseId: { studentId: req.user.id, courseId } },
    });
    if (existing && !existing.removedAt) return res.status(409).json({ error: 'Already enrolled' });
    // v87 — المُزال سابقاً إزالة ناعمة: التسجيل الذاتي (بباب الدفع/الكود كالعادة)
    // يعيد تفعيل نفس الصف فيعود تقدمه وأنشطته كما كانت
    const reactivating87 = !!(existing && existing.removedAt);

    // v122.4 — إعادة منطق v121-2: التسجيل الذاتي المدفوع يحتاج !isFree && price>0.
    // التبديل إلى price>0 وحدها كسر الحالة isFree=false+price=0 (price قد يكون 0
    // في نشرتك معتمدةً على isFree). نعود للشرط الأصلي.
    if (!course.isFree && Number(course.price) > 0) {
      // v61 — باب التسجيل الذاتي للمقرر المدفوع: دفع مكتمل أو كود وصول
      // مفعّل سارٍ (منحة الطلاب القدماء لا تفتح تسجيلاً ذاتياً جديداً).
      const access = await paidAccessState(prisma, req.user.id, courseId);
      // v65 — كود «لجميع المقررات» المفعّل يغني عن الدفع/الكود الخاص في التسجيل الذاتي
      if (!access.hasPayment && !access.activeCode && !access.allCoursesCode) {
        return res.status(402).json({
          error: 'Payment required — complete the checkout first or redeem your access code',
          code: 'PAYMENT_REQUIRED',
          courseId,
        });
      }
    }

    if (reactivating87) {
      await prisma.enrollment.update({ where: { id: existing.id }, data: { removedAt: null } });
      return res.status(201).json({ enrollment: existing, reactivated: true });
    }
    const enrollment = await prisma.enrollment.create({
      data: { studentId: req.user.id, courseId },
    });
    return res.status(201).json({ enrollment });
  } catch (err) {
    console.error('Enroll error:', err);
    return res.status(500).json({ error: 'Failed to enroll' });
  }
});

/**
 * DELETE /api/enrollments/:courseId
 * Student — unenroll from a course.
 */
router.delete('/:courseId', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const { courseId } = req.params;
    // v87 — الانسحاب الذاتي إزالة ناعمة: الصف يبقى وكل الأنشطة (تقدم/محاولات/
    // درجات) محفوظة، ويعود التسجيل الذاتي لاحقاً يعيد تفعيل نفس الصف
    await prisma.enrollment.updateMany({
      where: { studentId: req.user.id, courseId, removedAt: null },
      data: { removedAt: new Date() },
    });
    return res.json({ ok: true });
  } catch (err) {
    console.error('Unenroll error:', err);
    return res.status(500).json({ error: 'Failed to unenroll' });
  }
});

/**
 * POST /api/enrollments/lessons/:lessonId/progress
 * Student — mark lesson complete (or toggle).
 * Body: { completed?: boolean }
 */
router.post('/lessons/:lessonId/progress', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const { lessonId } = req.params;
    const completed = req.body.completed !== false; // default true

    const lesson = await prisma.lesson.findUnique({ where: { id: lessonId } });
    if (!lesson) return res.status(404).json({ error: 'Lesson not found' });

    const enrollment = await prisma.enrollment.findFirst({
      where: { studentId: req.user.id, courseId: lesson.courseId, removedAt: null }, // v87 — المُزال من المقرر لا يُحدّث تقدمه
    });
    if (!enrollment) return res.status(403).json({ error: 'Not enrolled in this course' });

    // Upsert lesson progress
    const lp = await prisma.lessonProgress.upsert({
      where: {
        enrollmentId_lessonId: { enrollmentId: enrollment.id, lessonId },
      },
      update: { completed, completedAt: completed ? new Date() : null },
      create: {
        enrollmentId: enrollment.id,
        lessonId,
        completed,
        completedAt: completed ? new Date() : null,
      },
    });

    // Recompute enrollment progress
    const totalLessons = await prisma.lesson.count({ where: { courseId: lesson.courseId } });
    const completedCount = await prisma.lessonProgress.count({
      where: { enrollmentId: enrollment.id, completed: true },
    });
    const newProgress = totalLessons > 0 ? (completedCount / totalLessons) * 100 : 0;

    const updated = await prisma.enrollment.update({
      where: { id: enrollment.id },
      data: {
        progress: newProgress,
        completedAt: newProgress >= 100 ? new Date() : null,
      },
    });

    return res.json({ progress: updated.progress, lessonProgress: lp });
  } catch (err) {
    console.error('Update lesson progress error:', err);
    return res.status(500).json({ error: 'Failed to update progress' });
  }
});

/**
 * b18 — POST /api/enrollments/materials/:materialId/progress
 * Student — تعليم مادة (عنصر مشغّل المقرر) مكتملة — أسلوب «أكمل وتابع».
 * Body: { completed?: boolean } (الافتراضي true)
 *
 * الشلال الخادمي: بعد الإتمام يفحص الخادم كل درس تغطيه المادة —
 * إن اكتملت كل عناصره (المواد المغطاة + محتوى الدرس النصي/المرئي إن وُجد)
 * يُعلّم الدرس مكتملاً تلقائياً (LessonProgress) ويُعاد حساب تقدم
 * التسجيل بنفس حساب مسار الدروس — فتبقى لوحات الإحصاء متسقة.
 */
router.post('/materials/:materialId/progress', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const { materialId } = req.params;
    const completed = req.body.completed !== false; // default true

    const material = await prisma.courseMaterial.findUnique({ where: { id: materialId } });
    if (!material) return res.status(404).json({ error: 'Material not found' });

    const enrollment = await prisma.enrollment.findFirst({
      where: { studentId: req.user.id, courseId: material.courseId, removedAt: null }, // v87 — المُزال من المقرر لا يُحدّث تقدمه
    });
    if (!enrollment) return res.status(403).json({ error: 'Not enrolled in this course' });

    // Upsert إتمام المادة (مستوى العنصر — unique enrollmentId+materialId)
    const mp = await prisma.materialProgress.upsert({
      where: { enrollmentId_materialId: { enrollmentId: enrollment.id, materialId } },
      update: { completed, completedAt: completed ? new Date() : null },
      create: {
        enrollmentId: enrollment.id,
        materialId,
        completed,
        completedAt: completed ? new Date() : null,
      },
    });

    // ---- الشلال: دروس تغطيها هذه المادة (b19 — موحّد عبر lessonCascade
    //      ويراعي المحتوى + المواد + اختبارات الدروس معاً) ----
    const coveredLessonIds = lessonIdsOf(material);
    const { lessonCompletedIds, progress } = await recomputeLessonsCompletion({
      enrollmentId: enrollment.id,
      courseId: material.courseId,
      coveredLessonIds,
    });

    return res.json({
      progress,
      materialProgress: mp,
      lessonCompletedIds,
    });
  } catch (err) {
    console.error('Update material progress error:', err);
    return res.status(500).json({ error: 'Failed to update progress' });
  }
});

export default router;
