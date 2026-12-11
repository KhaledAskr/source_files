/**
 * v46 — مسارات أرشفة الاختبارات على Google Drive (المعلم/المدير/المالك)
 *
 * GET    /api/archive/status                 ← إحصاءات نطاق المستخدم + enabled
 * POST   /api/archive/tests/:testId/snapshot ← لقطة كل محاولات اختبار + ملخصه
 * POST   /api/archive/tests/:testId/clean    ← تفريغ صفوف الإجابات من القاعدة
 *                                              (للمحاولات المؤرشفة فقط، confirm:true)
 * POST   /api/archive/attempts/:attemptId/restore ← إعادة الإجابات من Drive للقاعدة
 *
 * كل المسارات لطيفة بلا مفاتيح Drive: snapshot/clean يعيدان 400
 * { code:'DRIVE_NOT_CONFIGURED' } والواجهة تعرض رسالة الإعداد.
 */

import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole, requireTeacherPermission, requireStaffPerm } from '../middleware/auth.js'; // v95 صلاحيات الطاقم
import { isCourseStaff } from '../utils/courseAccess.js';
import {
  driveArchiveReady, archiveStatus,
  snapshotAttemptById, snapshotTestSummary,
  cleanAttemptAnswers, restoreAttemptAnswersById,
} from '../utils/driveArchive.js';

const router = Router();

// سقوف أمان — الرفع/الحذف دفعات محدودة كي لا تطول الاستجابة على serverless
const SNAPSHOT_CAP = 200;
const CLEAN_CAP = 500;

/** نطاق الاختبارات المسموحة حسب الدور (نفس منطق tests.js) */
async function testScopeFor(user) {
  if (user.role === 'OWNER') return {};
  if (user.role === 'ADMIN') return { teacher: { createdByAdminId: user.id } };
  // معلم: يملك الاختبار أو معلم مشارك في مقرره (العلاقة على Course لا على Test)
  return {
    OR: [
      { teacherId: user.id },
      { course: { teachers: { some: { teacherId: user.id } } } },
    ],
  };
}

/** هل يدير هذا المستخدم اختباراً معيناً؟ */
async function canManageTest(user, test) {
  if (user.role === 'OWNER') return true;
  if (user.role === 'TEACHER') {
    return isCourseStaff(user, { id: test.courseId, teacherId: test.course?.teacherId });
  }
  if (user.role === 'ADMIN') {
    const teacher = await prisma.user.findUnique({
      where: { id: test.teacherId },
      select: { createdByAdminId: true },
    });
    return teacher?.createdByAdminId === user.id;
  }
  return false;
}

router.get('/status', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests', ['manage_courses', 'view_reports']), async (req, res) => { // v95
  try {
    const scope = await testScopeFor(req.user);
    const stats = await archiveStatus(Object.keys(scope).length ? { test: scope } : null);
    return res.json({ ...stats, folderId: driveArchiveReady() ? 'set' : null });
  } catch (err) {
    console.error('Archive status error:', err);
    return res.status(500).json({ error: 'Failed to load archive status' });
  }
});

router.post('/tests/:testId/snapshot', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests', ['manage_courses', 'view_reports']), async (req, res) => { // v95
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.testId },
      include: { course: { select: { teacherId: true } } },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });
    if (!(await canManageTest(req.user, test))) return res.status(403).json({ error: 'Not your test' });
    if (!driveArchiveReady()) {
      return res.status(400).json({
        code: 'DRIVE_NOT_CONFIGURED',
        ar: 'أرشفة Google Drive غير مهيأة على الخادم (مفاتيح GOOGLE_* ناقصة) — انظر دليل الإعداد',
        en: 'Google Drive archive is not configured on the server (GOOGLE_* env vars missing)',
      });
    }

    const attempts = await prisma.testAttempt.findMany({
      where: { testId: test.id, status: { not: 'in_progress' }, archiveFileId: null },
      select: { id: true },
      orderBy: { startedAt: 'asc' },
      take: SNAPSHOT_CAP,
    });

    let snapshotted = 0;
    let failed = 0;
    const errors = [];
    for (const a of attempts) {
      try {
        const r = await snapshotAttemptById(a.id);
        if (r?.ok) snapshotted += 1;
        else failed += 1;
      } catch (e) {
        failed += 1;
        if (errors.length < 3) errors.push(e?.code || e?.message);
      }
    }

    // ملخص الاختبار (أسئلة + نتائج) — ملف واحد يلخّص الاختبار كاملاً
    let summary = null;
    try {
      summary = await snapshotTestSummary(test.id);
    } catch (e) {
      if (errors.length < 3) errors.push(`summary:${e?.code || e?.message}`);
    }

    return res.json({
      ok: failed === 0, snapshotted, failed, summary, errors,
      remaining: Math.max(0, attempts.length - snapshotted - failed),
    });
  } catch (err) {
    console.error('Archive snapshot error:', err);
    return res.status(500).json({ error: 'Failed to snapshot archive' });
  }
});

router.post('/tests/:testId/clean', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests', ['manage_courses', 'view_reports']), async (req, res) => { // v95
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.testId },
      include: { course: { select: { teacherId: true } } },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });
    if (!(await canManageTest(req.user, test))) return res.status(403).json({ error: 'Not your test' });
    if (!driveArchiveReady()) {
      return res.status(400).json({
        code: 'DRIVE_NOT_CONFIGURED',
        ar: 'أرشفة Google Drive غير مهيأة — لا يُمسح شيء من القاعدة دون وجود اللقطات',
        en: 'Google Drive archive is not configured — nothing is cleaned without snapshots',
      });
    }
    if (req.body?.confirm !== true) {
      return res.status(400).json({
        code: 'CONFIRM_REQUIRED',
        ar: 'أرسل confirm:true لتأكيد تفريغ الإجابات من قاعدة البيانات (تبقى كلها آمنة على Drive)',
        en: 'Send confirm:true to confirm cleaning answer rows from the database (all safe on Drive)',
      });
    }

    const attempts = await prisma.testAttempt.findMany({
      where: { testId: test.id, archiveFileId: { not: null }, answersArchived: false },
      select: { id: true },
      orderBy: { startedAt: 'asc' },
      take: CLEAN_CAP,
    });

    let cleaned = 0;
    let deletedAnswerRows = 0;
    let failed = 0;
    for (const a of attempts) {
      try {
        const r = await cleanAttemptAnswers(a.id);
        if (r?.cleaned) {
          cleaned += 1;
          deletedAnswerRows += r.deletedAnswerRows || 0;
        }
      } catch {
        failed += 1;
      }
    }

    return res.json({ ok: failed === 0, cleaned, deletedAnswerRows, failed, remaining: Math.max(0, attempts.length - cleaned) });
  } catch (err) {
    console.error('Archive clean error:', err);
    return res.status(500).json({ error: 'Failed to clean archive' });
  }
});

router.post('/attempts/:attemptId/restore', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), async (req, res) => {
  try {
    const attempt = await prisma.testAttempt.findUnique({
      where: { id: req.params.attemptId },
      include: { test: { include: { course: { select: { teacherId: true } } } } },
    });
    if (!attempt) return res.status(404).json({ error: 'Attempt not found' });
    if (!(await canManageTest(req.user, attempt.test))) return res.status(403).json({ error: 'Not your test' });

    const r = await restoreAttemptAnswersById(attempt.id);
    return res.json({ ok: true, ...r });
  } catch (err) {
    if (err?.code === 'NO_ARCHIVE') {
      return res.status(400).json({ code: 'NO_ARCHIVE', error: 'لا توجد لقطة على Drive لهذه المحاولة' });
    }
    if (err?.code === 'DRIVE_CORRUPT' || err?.code === 'DRIVE_UNAVAILABLE') {
      return res.status(503).json({ code: err.code, error: err.message });
    }
    console.error('Archive restore error:', err);
    return res.status(500).json({ error: 'Failed to restore archive' });
  }
});

export default router;
