import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole, adminScope, courseScopeFor } from '../middleware/auth.js';

const router = Router();

/**
 * GET /api/stats/overview
 * OWNER or ADMIN — stats scoped to the caller.
 * OWNER sees platform-wide; ADMIN sees only their own scope.
 */
router.get('/overview', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const userScope = adminScope(req.user);
    const cScope = courseScopeFor(req.user);

    // Get course IDs in scope (for ADMIN)
    let courseIds = null;
    if (req.user.role === 'ADMIN') {
      const inScope = await prisma.course.findMany({
        where: { ...cScope, deletedAt: null }, // v99 — المؤرشف خارج النطاق الفعال
        select: { id: true },
      });
      courseIds = inScope.map(c => c.id);
    }

    const [teachers, students, courses, lessons, enrollments, reviews, courseAgg] = await Promise.all([
      prisma.user.count({ where: { ...userScope, role: 'TEACHER', deletedAt: null } }), // v86
      prisma.user.count({ where: { ...userScope, role: 'STUDENT', deletedAt: null } }), // v86
      prisma.course.count({ where: { ...cScope, deletedAt: null } }), // v99 — المؤرشف لا يُعدّ مقرراً فعالاً
      prisma.lesson.count({ where: courseIds ? { courseId: { in: courseIds } } : { course: { deletedAt: null } } }), // v99
      prisma.enrollment.count({ where: courseIds ? { courseId: { in: courseIds }, removedAt: null } : { removedAt: null, course: { deletedAt: null } } }), // v87 — المُزالون لا يُعدّون تسجيلات + v99
      prisma.review.count({ where: courseIds ? { courseId: { in: courseIds } } : { course: { deletedAt: null } } }), // v99
      prisma.course.aggregate({
        where: { ...cScope, deletedAt: null }, // v99
        _avg: { rating: true },
      }),
    ]);

    return res.json({
      teachers,
      students,
      courses,
      lessons,
      enrollments,
      reviews,
      avgRating: courseAgg._avg.rating ? Math.round(courseAgg._avg.rating * 10) / 10 : 0,
    });
  } catch (err) {
    console.error('Admin stats error:', err);
    return res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

/**
 * GET /api/stats/teacher
 * Teacher — own courses + students count.
 */
router.get('/teacher', requireAuth, requireRole('TEACHER'), async (req, res) => {
  try {
    const courses = await prisma.course.findMany({
      where: { teacherId: req.user.id, deletedAt: null }, // v99 — المؤرشف لا يُعدّ للمعلم
      include: {
        lessons: { select: { id: true } },
        // v87 — عدّاد تسجيلات المعلم: المسجلون الفعالون حصراً (بلا السلة ولا المُزالين)
        enrollments: { where: { student: { deletedAt: null }, removedAt: null }, select: { id: true, studentId: true } },
      },
    });

    const totalLessons = courses.reduce((sum, c) => sum + c.lessons.length, 0);
    const totalEnrollments = courses.reduce((sum, c) => sum + c.enrollments.length, 0);
    const uniqueStudents = new Set();
    courses.forEach(c => c.enrollments.forEach(e => uniqueStudents.add(e.studentId)));

    const avgRating = courses.length > 0
      ? Math.round((courses.reduce((s, c) => s + c.rating, 0) / courses.length) * 10) / 10
      : 0;

    return res.json({
      courses: courses.length,
      lessons: totalLessons,
      enrollments: totalEnrollments,
      students: uniqueStudents.size,
      avgRating,
    });
  } catch (err) {
    console.error('Teacher stats error:', err);
    return res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

/**
 * GET /api/stats/student
 * Student — own enrollment + progress.
 */
router.get('/student', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const enrollments = await prisma.enrollment.findMany({
      where: { studentId: req.user.id, removedAt: null }, // v87 — إحصاءاتي على مقرراتي الفعالة
      include: { course: { select: { id: true, rating: true } } },
    });

    const completed = enrollments.filter(e => e.progress >= 100).length;
    const inProgress = enrollments.length - completed;
    const avgProgress = enrollments.length > 0
      ? Math.round((enrollments.reduce((s, e) => s + e.progress, 0) / enrollments.length) * 10) / 10
      : 0;

    return res.json({
      enrolled: enrollments.length,
      completed,
      inProgress,
      avgProgress,
    });
  } catch (err) {
    console.error('Student stats error:', err);
    return res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

export default router;
