import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { hashPassword } from '../utils/password.js';
import { signAccessToken, signRefreshToken } from '../utils/jwt.js';
import { sanitizeUser } from '../utils/formatters.js';
import { config } from '../config.js';
import { writeSync } from '../utils/ownerBridge.js';
import { credentialLimiter } from '../middleware/rateLimiter.js'; // v123 — حدّ معدّل للإعداد الأول
import { usernameError } from '../utils/username.js'; // v123 — تحقق اسم المستخدم الموحّد

const router = Router();

/**
 * GET /api/setup/status
 * Public — returns whether the platform needs initial setup (i.e. no OWNER exists yet).
 * Response: { needsSetup: boolean }
 */
router.get('/status', async (_req, res) => {
  try {
    const ownerCount = await prisma.user.count({ where: { role: 'OWNER' } });
    return res.json({ needsSetup: ownerCount === 0 });
  } catch (err) {
    console.error('Setup status error:', err);
    return res.status(500).json({ error: 'Failed to check setup status' });
  }
});

/**
 * POST /api/setup
 * Public — but ONLY works if no OWNER exists yet (first-run bootstrap).
 * Creates the first OWNER account.
 *
 * Body: {
 *   username, email, password, nameAr, nameEn?,
 * }
 *
 * Returns: { user, accessToken } + sets refresh cookie (auto-login).
 */
router.post('/', credentialLimiter, async (req, res) => {
  try {
    // Reject if an OWNER already exists
    const ownerCount = await prisma.user.count({ where: { role: 'OWNER' } });
    if (ownerCount > 0) {
      return res.status(403).json({ error: 'Setup already completed. Owner account exists.' });
    }

    // v123 — حماية الإعداد الأول: إن ضُبط SETUP_TOKEN في البيئة يجب أن يطابق
    // ما يرسله المشغّل (يمنع سباق إنشاء حساب OWNER من مهاجم يسبق المشغّل).
    if (process.env.SETUP_TOKEN) {
      if (req.body?.setupToken !== process.env.SETUP_TOKEN) {
        return res.status(403).json({ error: 'Invalid or missing setup token' });
      }
    }

    const { username, email, password, nameAr, nameEn } = req.body;

    // Validate required fields
    if (!username || !email || !password || !nameAr) {
      return res.status(400).json({
        error: 'username, email, password, nameAr are required',
      });
    }
    // v123 — تحقق اسم المستخدم الموحّد (كان غائبًا في الإعداد الأول)
    const uErr = usernameError(username);
    if (uErr) {
      return res.status(400).json({ error: uErr });
    }
    // v123 — تحقق صيغة البريد
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''))) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Owner password must be at least 8 characters' });
    }

    // Username / email uniqueness
    const existing = await prisma.user.findFirst({
      where: { OR: [{ username }, { email }] },
    });
    if (existing) {
      return res.status(409).json({ error: 'Username or email already exists' });
    }

    // Create the OWNER
    const passwordHash = await hashPassword(password);
    const owner = await prisma.user.create({
      data: {
        username,
        email,
        passwordHash,
        role: 'OWNER',
        nameAr,
        nameEn: nameEn || null,
        color: '#0C4A6E',
        // ownerId is null for OWNER (top of hierarchy)
        // permissions is null — OWNER has all permissions implicitly
      },
    });

    // Ensure the Settings singleton row exists
    await prisma.settings.upsert({
      where: { id: 'singleton' },
      update: {},
      create: {
        id: 'singleton',
        platformNameAr: 'منصة أكاديمية المعرفة التعليمية',
        platformNameEn: 'Knowledge Academy EduPlatform',
      },
    });

    // مزامنة عكسية: المالك الذي أنشأه المعالج يصبح هو المالك الموحد
    // لكل النظام (بوابة الخدمات تعتمد نفس بيانات الدخول تلقائياً)
    try {
      writeSync({
        username,
        passwordHash,
        email,
        name: nameAr,
      });
    } catch (e) {
      console.error('Owner bridge write-back (setup) failed:', e?.message || e);
    }

    const accessToken = signAccessToken(owner);
    const refreshToken = signRefreshToken(owner);

    res.cookie('refreshToken', refreshToken, {
      httpOnly: true,
      secure: config.isProd,
      sameSite: config.isProd ? 'strict' : 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/api/auth',
    });

    return res.status(201).json({ user: sanitizeUser(owner), accessToken });
  } catch (err) {
    console.error('Setup error:', err);
    return res.status(500).json({ error: 'Setup failed' });
  }
});

export default router;
