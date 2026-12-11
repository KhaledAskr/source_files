import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole, courseScopeFor, requireTeacherPermission, requireStaffPerm } from '../middleware/auth.js'; // v93+v95 صلاحيات الطاقم
import { generateAgoraToken } from '../utils/agora.js';
import { isCourseStaff } from '../utils/courseAccess.js';

const router = Router();

/**
 * هل يدير هذا المستخدم جلسة البث؟ المعلم الأساسي أو المشارك
 * (المالك/الأدمن كانوا وهم يمررون كما في النسخة المستقرة).
 */
async function canManageLive(user, session) {
  if (user.role === 'TEACHER') {
    if (session.teacherId === user.id) return true;
    return isCourseStaff(user, { id: session.courseId, teacherId: session.course?.teacherId });
  }
  return true; // OWNER/ADMIN — نفس سلوك النسخة المستقرة
}

/**
 * Generate a unique Agora channel name.
 */
function makeChannelName(courseId) {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).substring(2, 8);
  return `ka-${courseId.substring(0, 8)}-${ts}-${rand}`;
}

// ---------------------------------------------------------------------------
// v30 — بث عبر منصة خارجية مجانية (Zoom / Teams / YouTube / Google Meet ...)
// الجلسة ذات joinUrl لا تحتاج Agora إطلاقاً: الطلاب ينضمون بالضغط على الرابط،
// والمنصة تُكتشف تلقائياً من الرابط لعرض أيقونتها. joinUrl = null يعني جلسة
// داخلية (Agora) كما في النسخ السابقة — لا كسر لأي سلوك قديم.
// ---------------------------------------------------------------------------

/** الرابط الصالح فقط http(s) وبطول معقول — يعيد { ok, url?, error? } */
export function normalizeJoinUrl(raw) {
  if (raw === undefined || raw === null) return { ok: true, url: null };
  const s = String(raw).trim();
  if (!s) return { ok: true, url: null };
  if (!/^https?:\/\/\S+$/i.test(s) || s.length > 500) {
    return { ok: false, error: 'joinUrl must be a valid http(s) link (max 500 chars)' };
  }
  // منع روابط javascript:/data: التي قد تُستخدم للاختراق عبر فتح الرابط
  if (/^(java|vb|ecma)script:|^data:/i.test(s)) {
    return { ok: false, error: 'joinUrl must be a valid http(s) link' };
  }
  return { ok: true, url: s };
}

/** اكتشاف المنصة من الرابط — يُستخدم حين لا يرسل العميل platform صريحة */
export function detectLivePlatform(url) {
  const u = String(url || '').toLowerCase();
  if (/zoom\.us|(^|\.)zoom\.com/.test(u)) return 'zoom';
  if (/teams\.microsoft\.com|teams\.live\.com/.test(u)) return 'teams';
  if (/youtube\.com|youtu\.be/.test(u)) return 'youtube';
  if (/meet\.google\.com/.test(u)) return 'meet';
  if (/facebook\.com|fb\.me/.test(u)) return 'facebook';
  if (/discord\.com|discord\.gg/.test(u)) return 'discord';
  return 'other';
}

/** منصات البث المسموح إرسالها صريحة من العميل (أي شيء آخر → other) */
const KNOWN_PLATFORMS = ['zoom', 'teams', 'youtube', 'meet', 'facebook', 'discord', 'other'];

/** تطبيع platform القادمة من العميل */
function normalizePlatform(raw, joinUrl) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    // لم تُرسل → اكتشفها من الرابط (أو null إن لم يوجد رابط)
    return joinUrl ? detectLivePlatform(joinUrl) : null;
  }
  const p = String(raw).trim().toLowerCase();
  return KNOWN_PLATFORMS.includes(p) ? p : 'other';
}

/**
 * GET /api/live
 * List live sessions. Filters:
 *   ?courseId=... — only sessions for a course
 *   ?status=...   — scheduled | live | ended
 *   ?upcoming=true — only upcoming (scheduledAt >= now)
 * Teachers see only their own sessions. Students see sessions for courses they're enrolled in.
 * Admins see all.
 */
router.get('/', requireAuth, async (req, res) => {
  try {
    const { courseId, status, upcoming } = req.query;
    const where = {};

    if (courseId) where.courseId = courseId;
    if (status) where.status = status;
    if (upcoming === 'true') {
      where.scheduledAt = { gte: new Date() };
      where.status = 'scheduled';
    }

    // Role-based filtering
    if (req.user.role === 'TEACHER') {
      where.teacherId = req.user.id;
    } else if (req.user.role === 'STUDENT') {
      // Students see sessions for courses they're enrolled in
      const enrollments = await prisma.enrollment.findMany({
        where: { studentId: req.user.id, removedAt: null }, // v87 — مقررات فعالة فقط
        select: { courseId: true },
      });
      where.courseId = { in: enrollments.map((e) => e.courseId) };
    } else if (req.user.role === 'ADMIN') {
      // Admin sees only sessions for courses taught by teachers they created
      const inScope = await prisma.course.findMany({
        where: courseScopeFor(req.user),
        select: { id: true },
      });
      where.courseId = { in: inScope.map((c) => c.id) };
    }
    // OWNER sees everything (no filter)

    const sessions = await prisma.liveSession.findMany({
      where,
      orderBy: { scheduledAt: 'asc' },
      include: {
        course: {
          select: {
            id: true,
            titleAr: true,
            titleEn: true,
            teacherId: true,
          },
        },
        teacher: {
          select: { id: true, nameAr: true, nameEn: true, color: true, subjectAr: true, subjectEn: true },
        },
        _count: { select: { attendance: true, messages: true } },
      },
    });

    return res.json({ sessions });
  } catch (err) {
    console.error('List live sessions error:', err);
    return res.status(500).json({ error: 'Failed to fetch live sessions' });
  }
});

/**
 * GET /api/live/:id
 * Get a single live session with messages and attendance.
 */
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const session = await prisma.liveSession.findUnique({
      where: { id: req.params.id },
      include: {
        course: true,
        teacher: {
          select: { id: true, nameAr: true, nameEn: true, color: true, subjectAr: true, subjectEn: true },
        },
        messages: {
          include: {
            user: {
              select: { id: true, nameAr: true, nameEn: true, color: true, role: true },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!session) return res.status(404).json({ error: 'Session not found' });

    // Authorization: teacher of the course (primary or co-teacher), admin, or enrolled student
    if (req.user.role === 'TEACHER' && !(await canManageLive(req.user, session))) {
      return res.status(403).json({ error: 'Not authorized' });
    }
    if (req.user.role === 'STUDENT') {
      const enrolled = await prisma.enrollment.findFirst({
        where: {
          studentId: req.user.id, courseId: session.courseId, removedAt: null, // v87 — المُزال من المقرر لا يدخل البث
        },
      });
      if (!enrolled) return res.status(403).json({ error: 'You must be enrolled to view this session' });
    }

    return res.json({ session });
  } catch (err) {
    console.error('Get live session error:', err);
    return res.status(500).json({ error: 'Failed to fetch session' });
  }
});

/**
 * POST /api/live
 * Teacher or Admin — create a new live session.
 * Body: { courseId, titleAr, titleEn?, descriptionAr?, descriptionEn?, scheduledAt, duration? }
 */
router.post('/', requireAuth, requireRole('TEACHER', 'ADMIN'), requireStaffPerm('teach_live/create', 'manage_live/create_live'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { courseId, titleAr, titleEn, descriptionAr, descriptionEn, scheduledAt, duration, joinUrl, platform } = req.body;

    if (!courseId || !titleAr || !scheduledAt) {
      return res.status(400).json({ error: 'courseId, titleAr, scheduledAt are required' });
    }

    // v30 — رابط البث الخارجي اختياري: إن وُجد يجب أن يكون http(s) صالحاً
    const join = normalizeJoinUrl(joinUrl);
    if (!join.ok) return res.status(400).json({ error: join.error });

    // Verify the course exists and the teacher owns it (or admin)
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) return res.status(404).json({ error: 'Course not found' });

    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'You can only create sessions for your own courses' });
    }

    const teacherId = req.user.role === 'ADMIN' ? course.teacherId : req.user.id;

    const session = await prisma.liveSession.create({
      data: {
        courseId,
        teacherId,
        titleAr,
        titleEn: titleEn || null,
        descriptionAr: descriptionAr || null,
        descriptionEn: descriptionEn || null,
        scheduledAt: new Date(scheduledAt),
        duration: duration || 60,
        agoraChannel: makeChannelName(courseId),
        // v30 — الجلسة الخارجية: رابط الانضمام + المنصة المكتشفة
        joinUrl: join.url,
        platform: normalizePlatform(platform, join.url),
      },
      include: {
        course: { select: { id: true, titleAr: true, titleEn: true } },
      },
    });

    return res.status(201).json({ session });
  } catch (err) {
    console.error('Create live session error:', err);
    return res.status(500).json({ error: 'Failed to create session' });
  }
});

/**
 * PATCH /api/live/:id
 * Teacher or Admin — update a live session.
 */
router.patch('/:id', requireAuth, requireRole('TEACHER', 'ADMIN'), requireStaffPerm('teach_live/manage', 'manage_live/manage_live_sessions'), async (req, res) => { // v97 — بالفرعيات
  try {
    const existing = await prisma.liveSession.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Session not found' });

    if (req.user.role === 'TEACHER' && !(await canManageLive(req.user, existing))) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    const allowed = ['titleAr', 'titleEn', 'descriptionAr', 'descriptionEn', 'scheduledAt', 'duration', 'status', 'recordingUrl'];
    const data = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) {
        data[k] = k === 'scheduledAt' ? new Date(req.body[k]) : req.body[k];
      }
    }

    // v30 — تعديل رابط البث الخارجي/المنصة (فراغ = إلغاء الوضع الخارجي)
    if (req.body.joinUrl !== undefined) {
      const join = normalizeJoinUrl(req.body.joinUrl);
      if (!join.ok) return res.status(400).json({ error: join.error });
      data.joinUrl = join.url;
    }
    if (req.body.platform !== undefined || data.joinUrl !== undefined) {
      const effectiveUrl = data.joinUrl !== undefined
        ? data.joinUrl
        : (req.body.joinUrl === undefined ? existing.joinUrl : null);
      const next = data.joinUrl !== undefined && data.joinUrl === null ? null : effectiveUrl;
      if (next === null) {
        data.platform = null;
      } else {
        data.platform = normalizePlatform(
          data.joinUrl !== undefined || req.body.platform !== undefined ? req.body.platform : undefined,
          next
        );
      }
    }

    // Handle status transitions with timestamps
    if (data.status === 'live' && !existing.startedAt) {
      data.startedAt = new Date();
    }
    if (data.status === 'ended' && !existing.endedAt) {
      data.endedAt = new Date();
    }

    const updated = await prisma.liveSession.update({
      where: { id: req.params.id },
      data,
    });

    return res.json({ session: updated });
  } catch (err) {
    console.error('Update live session error:', err);
    return res.status(500).json({ error: 'Failed to update session' });
  }
});

/**
 * DELETE /api/live/:id
 * Teacher or Admin — delete a live session.
 */
router.delete('/:id', requireAuth, requireRole('TEACHER', 'ADMIN'), requireStaffPerm('teach_live/manage', 'manage_live/manage_live_sessions'), async (req, res) => { // v97 — بالفرعيات
  try {
    const existing = await prisma.liveSession.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Session not found' });

    if (req.user.role === 'TEACHER' && !(await canManageLive(req.user, existing))) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    await prisma.liveSession.delete({ where: { id: req.params.id } });
    return res.json({ ok: true });
  } catch (err) {
    console.error('Delete live session error:', err);
    return res.status(500).json({ error: 'Failed to delete session' });
  }
});

/**
 * GET /api/live/:id/token
 * Get an Agora RTC token for joining a live session.
 * The user must be authorized (enrolled student, teacher, or admin).
 */
router.get('/:id/token', requireAuth, async (req, res) => {
  try {
    const session = await prisma.liveSession.findUnique({
      where: { id: req.params.id },
      include: { course: { include: { teacher: { select: { createdByAdminId: true } } } } },
    });
    if (!session) return res.status(404).json({ error: 'Session not found' });

    // Authorization
    if (req.user.role === 'TEACHER' && !(await canManageLive(req.user, session))) {
      return res.status(403).json({ error: 'Not authorized' });
    }
    if (req.user.role === 'STUDENT') {
      const enrolled = await prisma.enrollment.findFirst({
        where: {
          studentId: req.user.id, courseId: session.courseId, removedAt: null, // v87 — المُزال من المقرر لا يدخل البث
        },
      });
      if (!enrolled) return res.status(403).json({ error: 'You must be enrolled to join this session' });
    }

    // Get Agora config — v73: منصة المقرر المستقلة أولاً (صف إعدادات الأدمن
    // صاحب المقرر) ثم إعداد المالك العام — فكل منصة ببثّها ومفاتيحها، وكل
    // منضمّي المقرر نفسه يحصلون على التطبيق نفسه حتماً (المقرر لأدمن واحد).
    const courseAdminId = session.course?.teacher?.createdByAdminId || null;
    let settings = courseAdminId
      ? await prisma.settings.findUnique({ where: { id: `admin:${courseAdminId}` } })
      : null;
    if (!settings?.agoraAppId || !settings?.agoraAppCert) {
      settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    }
    if (!settings?.agoraAppId || !settings?.agoraAppCert) {
      return res.status(500).json({ error: 'Agora is not configured. Admin must set App ID and App Certificate in settings.' });
    }

    // Use a stable numeric uid derived from user id hash
    const uid = Math.abs(req.user.id.split('').reduce((a, c) => a + c.charCodeAt(0), 0)) % 100000;

    const { token, expiresAt } = generateAgoraToken(
      session.agoraChannel,
      uid,
      settings.agoraAppId,
      settings.agoraAppCert
    );

    // Record/update attendance: mark joinedAt
    await prisma.liveAttendance.upsert({
      where: {
        sessionId_userId: { sessionId: session.id, userId: req.user.id },
      },
      create: {
        sessionId: session.id,
        userId: req.user.id,
        joinedAt: new Date(),
      },
      update: {
        joinedAt: new Date(),
        leftAt: null,
      },
    });

    return res.json({
      token,
      uid,
      appId: settings.agoraAppId,
      channel: session.agoraChannel,
      expiresAt,
      isHost: req.user.role === 'TEACHER' && (await canManageLive(req.user, session)),
    });
  } catch (err) {
    console.error('Generate Agora token error:', err);
    return res.status(500).json({ error: err.message || 'Failed to generate token' });
  }
});

/**
 * POST /api/live/:id/messages
 * Student/Teacher — send a chat message during a live session.
 * Body: { message }
 */
router.post('/:id/messages', requireAuth, async (req, res) => {
  try {
    const { message } = req.body;
    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Message is required' });
    }
    if (message.length > 500) {
      return res.status(400).json({ error: 'Message too long (max 500 chars)' });
    }

    const session = await prisma.liveSession.findUnique({ where: { id: req.params.id } });
    if (!session) return res.status(404).json({ error: 'Session not found' });

    // Authorization: enrolled student, teacher of session, or admin
    if (req.user.role === 'STUDENT') {
      const enrolled = await prisma.enrollment.findFirst({
        where: {
          studentId: req.user.id, courseId: session.courseId, removedAt: null, // v87 — المُزال من المقرر لا يدخل البث
        },
      });
      if (!enrolled) return res.status(403).json({ error: 'Not authorized' });
    } else if (req.user.role === 'TEACHER' && !(await canManageLive(req.user, session))) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    const msg = await prisma.liveMessage.create({
      data: {
        sessionId: session.id,
        userId: req.user.id,
        message: message.trim(),
      },
      include: {
        user: {
          select: { id: true, nameAr: true, nameEn: true, color: true, role: true },
        },
      },
    });

    return res.status(201).json({ message: msg });
  } catch (err) {
    console.error('Send live message error:', err);
    return res.status(500).json({ error: 'Failed to send message' });
  }
});

/**
 * GET /api/live/:id/messages
 * Get all messages for a live session (for late joiners to see history).
 */
router.get('/:id/messages', requireAuth, async (req, res) => {
  try {
    const session = await prisma.liveSession.findUnique({ where: { id: req.params.id } });
    if (!session) return res.status(404).json({ error: 'Session not found' });

    // Same authorization as GET /:id
    if (req.user.role === 'TEACHER' && !(await canManageLive(req.user, session))) {
      return res.status(403).json({ error: 'Not authorized' });
    }
    if (req.user.role === 'STUDENT') {
      const enrolled = await prisma.enrollment.findFirst({
        where: {
          studentId: req.user.id, courseId: session.courseId, removedAt: null, // v87 — المُزال من المقرر لا يدخل البث
        },
      });
      if (!enrolled) return res.status(403).json({ error: 'Not authorized' });
    }

    const messages = await prisma.liveMessage.findMany({
      where: { sessionId: session.id },
      orderBy: { createdAt: 'asc' },
      include: {
        user: {
          select: { id: true, nameAr: true, nameEn: true, color: true, role: true },
        },
      },
    });

    return res.json({ messages });
  } catch (err) {
    console.error('Get messages error:', err);
    return res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

/**
 * POST /api/live/:id/leave
 * Student/Teacher — record leaving a session (updates attendance).
 */
router.post('/:id/leave', requireAuth, async (req, res) => {
  try {
    const session = await prisma.liveSession.findUnique({ where: { id: req.params.id } });
    if (!session) return res.status(404).json({ error: 'Session not found' });

    const attendance = await prisma.liveAttendance.findUnique({
      where: {
        sessionId_userId: { sessionId: session.id, userId: req.user.id },
      },
    });

    if (attendance && attendance.joinedAt && !attendance.leftAt) {
      const leftAt = new Date();
      const durationSec = Math.floor((leftAt - attendance.joinedAt) / 1000);
      await prisma.liveAttendance.update({
        where: { id: attendance.id },
        data: { leftAt, durationSec },
      });
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error('Leave session error:', err);
    return res.status(500).json({ error: 'Failed to record leave' });
  }
});

export default router;
