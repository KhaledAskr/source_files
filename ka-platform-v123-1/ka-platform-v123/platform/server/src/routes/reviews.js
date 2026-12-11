import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = Router({ mergeParams: true });

/**
 * GET /api/courses/:courseId/reviews
 * Public — list reviews for a course.
 */
router.get('/', async (req, res) => {
  try {
    const { courseId } = req.params;
    const reviews = await prisma.review.findMany({
      where: { courseId },
      include: { student: true },
      orderBy: { createdAt: 'desc' },
    });
    return res.json({
      reviews: reviews.map(r => ({
        id: r.id,
        rating: r.rating,
        comment: { ar: r.commentAr, en: r.commentEn },
        studentName: {
          ar: r.student.nameAr,
          en: r.student.nameEn || r.student.nameAr,
        },
        createdAt: r.createdAt,
      })),
    });
  } catch (err) {
    console.error('List reviews error:', err);
    return res.status(500).json({ error: 'Failed to fetch reviews' });
  }
});

/**
 * POST /api/courses/:courseId/reviews
 * Student — must be enrolled.
 * Body: { rating: 1-5, commentAr?, commentEn? }
 */
router.post('/', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const { courseId } = req.params;
    const { rating, commentAr, commentEn } = req.body;

    if (!rating || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'rating (1-5) is required' });
    }

    const enrollment = await prisma.enrollment.findFirst({
      where: { studentId: req.user.id, courseId, removedAt: null }, // v87 — المُزال من المقرر لا يقيّمه
    });
    if (!enrollment) return res.status(403).json({ error: 'Must be enrolled to review' });

    const existing = await prisma.review.findUnique({
      where: { courseId_studentId: { courseId, studentId: req.user.id } },
    });
    if (existing) return res.status(409).json({ error: 'You already reviewed this course' });

    const review = await prisma.review.create({
      data: { courseId, studentId: req.user.id, rating, commentAr, commentEn },
      include: { student: true },
    });

    // Update course average rating
    const agg = await prisma.review.aggregate({
      where: { courseId },
      _avg: { rating: true },
    });
    if (agg._avg.rating) {
      await prisma.course.update({
        where: { id: courseId },
        data: { rating: Math.round(agg._avg.rating * 10) / 10 },
      });
    }

    return res.status(201).json({ review });
  } catch (err) {
    console.error('Create review error:', err);
    return res.status(500).json({ error: 'Failed to create review' });
  }
});

export default router;
