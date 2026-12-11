import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole, requireTeacherPermission, requireStaffPerm } from '../middleware/auth.js'; // v93+v95 صلاحيات الطاقم
import { isCourseStaff } from '../utils/courseAccess.js';
import { paidAccessState, isPaidCourse } from '../utils/access.js';

const router = Router({ mergeParams: true });

/**
 * GET /api/courses/:courseId/lessons
 * Public (only if course isPublished) — but unpublished requires owner/admin.
 * كل درس يتضمن materialsCount (عدد المواد المرتبطة) لعرضه فوراً بالواجهات.
 *
 * 🔐 SECURITY FIX (C7): كانت القائمة تعيد videoUrl والنص الكامل لكل درس
 * لأي زائر مجهول — تسريب كامل لمحتوى المقررات المدفوعة. الآن:
 *   - الطاقم (OWNER/ADMIN/معلم المقرر) أو الطالب المسجل → المحتوى الكامل.
 *   - المقرر المجاني المنشور → المحتوى الكامل للمستخدم المسجل الدخول.
 *   - غير ذلك (زائر مجهول / مسجل لم يدفع) → معاينة (العنوان والمدة والترتيب فقط).
 */
router.get('/', async (req, res) => {
  try {
    const { courseId } = req.params;
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) return res.status(404).json({ error: 'Course not found' });

    if (!course.isPublished) {
      if (!req.user || (req.user.role === 'TEACHER' && course.teacherId !== req.user.id && req.user.role !== 'ADMIN')) {
        return res.status(403).json({ error: 'Course not published' });
      }
    }

    const lessons = await prisma.lesson.findMany({
      where: { courseId },
      orderBy: { order: 'asc' },
      include: { materials: { select: { id: true } } },
    });

    // من يحق له رؤية المحتوى الكامل؟
    // v61 — باب المقرر المدفوع: التسجيل + (دفع مكتمل أو كود سارٍ أو منحة
    // قديمة بلا أي كود على المقرر) — انظر تفصيل القاعدة في courses.js
    // v122.4 — إعادة منطق v121-2 السليم: مصدر الحقيقة هو علم isFree لا السعر
    // الرقمي. نشرتك تعتمد isFree=false لتمييز المدفوع (price قد يكون 0)، فتبديل
    // البوابة إلى price>0 فتح المقررات المدفوعة ذات price=0 كأنها مجانية.
    let fullAccess = false;
    if (req.user) {
      if (await isCourseStaff(req.user, course)) {
        fullAccess = true;
      } else if (course.isFree && course.isPublished) {
        fullAccess = true;
      } else {
        const enrollment = await prisma.enrollment.findFirst({
          where: { studentId: req.user.id, courseId, removedAt: null }, // v87 — المُزال من المقرر لا يرى دروسه
          select: { id: true },
        });
        const st = await paidAccessState(prisma, req.user.id, courseId);
        if (!enrollment) {
          // v65 — كود «لجميع المقررات» المفعّل يفتح المدفوع المنشور بلا تسجيل مسبق
          fullAccess = isPaidCourse(course) && course.isPublished && !!st.allCoursesCode;
        } else if (!isPaidCourse(course)) {
          fullAccess = true;
        } else {
          fullAccess = st.hasAccess;
        }
      }
    }

    return res.json({
      fullAccess,
      lessons: lessons.map(l => ({
        id: l.id,
        title: { ar: l.titleAr, en: l.titleEn || l.titleAr },
        content: fullAccess ? { ar: l.contentAr, en: l.contentEn } : null,
        videoUrl: fullAccess ? l.videoUrl : null,
        locked: !fullAccess,
        duration: l.duration,
        order: l.order,
        materialsCount: l.materials?.length || 0,
        // v33 — الشابتر الذي يغطيه الدرس (أساس الاختيار الآلي لأسئلة الاختبارات)
        chapter: l.chapter || null,
      })),
    });
  } catch (err) {
    console.error('List lessons error:', err);
    return res.status(500).json({ error: 'Failed to fetch lessons' });
  }
});

/**
 * POST /api/courses/:courseId/lessons
 * Owner teacher, co-teacher (participant) or admin.
 */
router.post('/', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm('teach_courses/lessons_media', 'manage_courses/lessons_media'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { courseId } = req.params;
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) return res.status(404).json({ error: 'Course not found' });

    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'Not your course' });
    }

    const { titleAr, titleEn, contentAr, contentEn, videoUrl, duration, order, chapter } = req.body;
    if (!titleAr) return res.status(400).json({ error: 'titleAr is required' });

    const lastOrder = await prisma.lesson.findFirst({
      where: { courseId },
      orderBy: { order: 'desc' },
      select: { order: true },
    });

    const lesson = await prisma.lesson.create({
      data: {
        courseId,
        titleAr, titleEn, contentAr, contentEn,
        videoUrl,
        duration: duration || 0,
        order: order ?? (lastOrder?.order || 0) + 1,
        // v33 — الشابتر (نص حر ≤ 120 حرفاً — يطابق عمود category في بنك المقرر)
        chapter: typeof chapter === 'string' && chapter.trim()
          ? chapter.trim().slice(0, 120)
          : null,
      },
    });
    return res.status(201).json({ lesson });
  } catch (err) {
    console.error('Create lesson error:', err);
    return res.status(500).json({ error: 'Failed to create lesson' });
  }
});

/**
 * PATCH /api/courses/:courseId/lessons/:lessonId
 * Owner teacher, co-teacher or admin.
 */
router.patch('/:lessonId', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm('teach_courses/lessons_media', 'manage_courses/lessons_media'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { courseId, lessonId } = req.params;
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'Not your course' });
    }

    const lesson = await prisma.lesson.findFirst({ where: { id: lessonId, courseId } });
    if (!lesson) return res.status(404).json({ error: 'Lesson not found' });

    const { titleAr, titleEn, contentAr, contentEn, videoUrl, duration, order, chapter } = req.body;
    const data = {};
    if (typeof titleAr === 'string' && titleAr.trim()) data.titleAr = titleAr.trim();
    if (typeof titleEn === 'string') data.titleEn = titleEn.trim() || null;
    if (typeof contentAr === 'string') data.contentAr = contentAr || null;
    if (typeof contentEn === 'string') data.contentEn = contentEn || null;
    if (typeof videoUrl === 'string') data.videoUrl = videoUrl.trim() || null;
    if (duration !== undefined) data.duration = parseInt(duration, 10) || 0;
    if (order !== undefined) data.order = parseInt(order, 10) || 0;
    // v33 — الشابتر: نص فارغ = إلغاء الربط
    if (typeof chapter === 'string') data.chapter = chapter.trim() ? chapter.trim().slice(0, 120) : null;

    const updated = await prisma.lesson.update({ where: { id: lesson.id }, data });
    return res.json({ lesson: updated });
  } catch (err) {
    console.error('Update lesson error:', err);
    return res.status(500).json({ error: 'Failed to update lesson' });
  }
});

/**
 * DELETE /api/courses/:courseId/lessons/:lessonId
 * Owner teacher, co-teacher or admin. Materials attached to the lesson
 * become course-general (SetNull) instead of being deleted.
 */
router.delete('/:lessonId', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm('teach_courses/lessons_media', 'manage_courses/lessons_media'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { courseId, lessonId } = req.params;
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'Not your course' });
    }

    const lesson = await prisma.lesson.findFirst({ where: { id: lessonId, courseId } });
    if (!lesson) return res.status(404).json({ error: 'Lesson not found' });

    await prisma.lesson.delete({ where: { id: lesson.id } });

    // v4.6 — تنظيف lessonIds في مواد هذا المقرر (إزالة الدرس المحذوف من
    // مصفوفات JSON — SetNull في المخطط يغطي lessonId المفرد فقط).
    // المادة التي تغطي دروساً أخرى تبقى مرتبطة بها؛ وتصبح غير مرتبطة
    // إن كان هذا درسها الوحيد (تظهر في قسم المواد غير المرتبطة).
    try {
      const mats = await prisma.courseMaterial.findMany({
        where: { courseId },
        select: { id: true, lessonId: true, lessonIds: true },
      });
      for (const m of mats) {
        let ids = [];
        try { ids = m.lessonIds ? JSON.parse(m.lessonIds) : (m.lessonId ? [m.lessonId] : []); } catch { ids = m.lessonId ? [m.lessonId] : []; }
        if (!Array.isArray(ids)) ids = m.lessonId ? [m.lessonId] : [];
        const next = ids.map(String).filter(id => id && id !== lessonId);
        if (next.length !== ids.length) {
          await prisma.courseMaterial.update({
            where: { id: m.id },
            data: { lessonIds: JSON.stringify(next), lessonId: next[0] || null },
          });
        }
      }
    } catch (e) {
      console.error('Material lessonIds cleanup after lesson delete (non-fatal):', e?.message || e);
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error('Delete lesson error:', err);
    return res.status(500).json({ error: 'Failed to delete lesson' });
  }
});

export default router;
