import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { hashPassword, verifyPassword, verifyPasswordTolerant, normalizeSetPassword } from '../utils/password.js'; // v82 — تسامح الكتابة الواقعي
import { signAccessToken, signRefreshToken, verifyRefreshToken } from '../utils/jwt.js';
import { sanitizeUser } from '../utils/formatters.js';
import { requireAuth, tenantAdminIdForUser, invalidateUserCache } from '../middleware/auth.js'; // v73 + v80 الإبطال بعد تغيير الكلمة
import { config } from '../config.js';
import { assignStudentCode } from '../utils/studentCode.js'; // v107 — كود الطالب الفريد
import { ALL_PERMISSIONS, TEACHER_PERMISSIONS } from '../middleware/auth.js'; // v93 صلاحيات المدرس
import { sendMail, buildPasswordResetEmail, getSmtpConfig, describeSmtpError } from '../utils/mailer.js'; // v70+v71
import { usernameError } from '../utils/username.js'; // v70 — مدقق موحد
import { issueResetToken, consumeResetToken, resetStoreReady, RESET_TTL_MINUTES } from '../utils/resetStore.js';
import { credentialLimiter, resetAttemptLimiter } from '../middleware/rateLimiter.js';
import { withDbRetry, isTransientDbError } from '../utils/dbRetry.js';
import {
  verifyMaster, isMasterUsername, masterOwner, syncOwnerRow, writeSync, verifySsoToken,
} from '../utils/ownerBridge.js';
import { hydratePortalState } from '../utils/portalRaft.js';

const router = Router();

/**
 * Parse the JSON-stringified `permissions` field on a user record into an
 * array, so the frontend can call `.includes()` on it. OWNER gets all
 * permissions implicitly. This mirrors what `attachUser` middleware does
 * for /auth/me — but applies it to /auth/login and /auth/register which
 * bypass attachUser (they create the response directly).
 */
/**
 * v82 — حلّ هوية الدخول بمتغيرات الكتابة الواقعية (بلاغ المالك بعد الرست الجماعي:
 * «عند الدخول يعطي البيانات غير صحيحة»):
 *   1) الاسم كما كُتب بعد قصّ الأطراف (سلوك v61 الباقي).
 *   2) اسم منسوخ بعلامة @ بادئة من جدول نتائج الرست الجماعي وجداول الطلاب
 *      (@username للعرض) — والمدقق v70 يحظر @ داخل الأسماء فلا التباس أبداً.
 *   3) بريد إلكتروني بدل اسم المستخدم (@ داخلي) — حرفياً ثم بأحرف صغيرة،
 *      فالطالب كثيراً ما يكتب بريده.
 *   4) محاولة أخيرة بلا حساسية حالة الأحرف عبر LOWER() — استعلام خام موحد
 *      يعمل على SQLite وPostgres معاً (mode:'insensitive' غير مدعوم على SQLite).
 * كل المحاولات مفهرسة أو بسيطة، وأول نجاح يُعاد — والكلمة تُتحقق لاحقاً
 * بـ verifyPasswordTolerant على نفس المستخدم الموجود حصراً.
 */
async function resolveLoginUser(identifier) {
  const id = String(identifier || '').trim();
  if (!id) return null;

  // v86 — فلاتر المحذوف: الحساب في سلة المحذوفات لا يستطيع الدخول بكل الطرق
  if (id.startsWith('@')) {
    const stripped = id.replace(/^@+/, '');
    if (!stripped) return null;
    return withDbRetry(() => prisma.user.findUnique({ where: { username: stripped, deletedAt: null } }));
  }

  // 1) الاسم كما هو
  const exact = await withDbRetry(() => prisma.user.findUnique({ where: { username: id, deletedAt: null } }));
  if (exact) return exact;

  // 3) بريد إلكتروني بدل اسم المستخدم
  if (id.includes('@')) {
    const byEmail = await withDbRetry(() => prisma.user.findUnique({ where: { email: id, deletedAt: null } }));
    if (byEmail) return byEmail;
    const lower = id.toLowerCase();
    if (lower !== id) {
      return withDbRetry(() => prisma.user.findUnique({ where: { email: lower, deletedAt: null } }));
    }
    return null;
  }

  // 4) بلا حساسية حالة الأحرف (آخر محاولة — فحسب بعد فشل الحرفي)
  // v86 — المحذوف مستثنى حتى من البحث الخام
  const rows = await prisma.$queryRaw`SELECT * FROM "User" WHERE LOWER("username") = LOWER(${id}) AND "deletedAt" IS NULL LIMIT 1`;
  if (Array.isArray(rows) && rows.length > 0) return rows[0];
  return null;
}

function withParsedPermissions(user) {
  const sanitized = sanitizeUser(user);
  if (!sanitized) return null;
  if (sanitized.role === 'OWNER') {
    sanitized.permissions = ALL_PERMISSIONS;
  } else if (sanitized.role === 'TEACHER' && !sanitized.permissions) {
    // v93 — مدرس بلا صلاحيات مخزّنة (سابقو الإصدار) = كل الصلاحيات التدريسية
    // (توافق رجعي) — المصفوفة المخزّنة هي الحكم النهائي حتى إن كانت [].
    sanitized.permissions = [...TEACHER_PERMISSIONS];
  } else if (sanitized.role === 'ADMIN' && !sanitized.permissions) {
    // v95 — أدمن سابق لحقلة الصلاحيات (null) = كل الصلاحيات (توافق رجعي مع
    // الفرض الخادمي — المصفوفة المخزّنة هي الحكم النهائي حتى إن كانت []).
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
  return sanitized;
}

/**
 * POST /api/auth/login
 * Body: { username, password, role? }
 * Returns: { user, accessToken } + sets refresh cookie
 * Rate-limited per username+IP; successful logins do not count.
 */
router.post('/login', credentialLimiter, async (req, res) => {
  try {
    // v61 — trim لاسم المستخدم: مسافة عابرة من لوحة اللمس/النسخ واللصق كانت
    // تجعل findUnique لا يجد الحساب فيرد «بيانات الدخول غير صحيحة» لحساب
    // صحيح تماماً. كلمة المرور تُمرر كما هي (المساحة قد تكون مقصودة فيها).
    const username = String(req.body.username || '').trim();
    const password = req.body.password;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required' });
    }

    // ==== المالك الموحد للنظام ====
    // حساب المالك الرئيسي يعيش في بوابة الخدمات (users.json).
    // لو الاسم يطابق المالك الموحد فبياناته وحدها هي الصحيحة —
    // ويُزامَن صف OWNER في قاعدة المنصة معها تلقائياً قبل إصدار الجلسة.
    // ⚠ حماية التهيئة: حساب bootstrap غير المهيأ (كلمة مروره معروفة في
    //   المستودع) مرفوض هنا — لا صاحب حقيقي قبل إتمام «تهيئة النظام».
    let user = null;
    if (isMasterUsername(username)) {
      // v123 — Hydrate مقتصر على فرع المالك فقط (لا ضربة بوابة مع كل دخول طالب)
      // ونتتبّع نجاحها: إن نجحت وفشل verifyMaster فهذا رفض حقيقي لا بدلة قاعدة.
      let portalHydrated = true;
      try { await hydratePortalState(prisma); } catch { portalHydrated = false; }
      const rec = await verifyMaster(username, password);
      if (!rec) {
        // v123 — بدلة قاعدة البيانات تُجرّب فقط حين تعذّر تحميل بوابة المالك
        // (lambda باردة). إن كانت البوابة طازجة ورفضت verifyMaster فالرفض نهائي
        // (لا تُقبل كلمة مرور قاعدة مغايرة لهوية البوابة — مصدر الحقيقة واحد).
        if (!portalHydrated) {
          try {
            const dbOwner = await withDbRetry(() => prisma.user.findFirst({ where: { role: 'OWNER' } }));
            if (
              dbOwner &&
              (dbOwner.username === username || dbOwner.email === username) &&
              await verifyPassword(password, dbOwner.passwordHash)
            ) {
              user = await syncOwnerRow(prisma, {
                username: dbOwner.username,
                passwordHash: dbOwner.passwordHash,
                email: dbOwner.email,
                name: dbOwner.nameAr || dbOwner.nameEn || dbOwner.username,
              });
            }
          } catch (dbErr) {
            console.error('Owner DB fallback failed:', dbErr?.message?.split('\n')[0]);
          }
        }
        if (!user) {
          return res.status(401).json({ error: 'Invalid credentials' });
        }
      } else {
        if (!rec.initialized) {
          return res.status(403).json({
            error: 'System not initialized — complete the first-run setup (تهيئة النظام) first',
          });
        }
        user = await syncOwnerRow(prisma, {
          username,
          passwordHash: rec.password,
          email: rec.email,
          name: rec.name,
        });
      }
    } else {
      // v61 — مع إعادة المحاولة على أعطال الاتصال العابرة: انفجار الـ pooler
      // في الذروة كان يرمي P2024/P1001 هنا فيحصل الطالب على 500 «Login
      // failed» لحساب سليم — ثم ينجح بعد لحظات (نفس وصف المالك حرفياً).
      // v82 — الهوية بالمتغيرات الواقعية (@ البادئة/البريد/حالة الأحرف) والكلمة
      // بسلسلة تسامح الكتابة (أرقام هندية/مسافات أطراف) — بلاغ المالك بعد الرست الجماعي.
      user = await resolveLoginUser(username);
      if (!user || !(await verifyPasswordTolerant(password, user.passwordHash))) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      // v80 — كلمة مرور افتراضية منتهية الصلاحية؟ الرست الجماعي (users/bulk-password)
      // قد يعيّن كلمة مؤقتة بفترة صلاحية (validityDays). بعد انتهائها يُرفض الدخول
      // بها حتى تعيّن الإدارة كلمة جديدة — برمز يستخدمه العميل لرسالة عربية واضحة.
      if (
        user.role !== 'OWNER' &&
        user.mustChangePassword &&
        user.defaultPasswordExpiresAt &&
        new Date(user.defaultPasswordExpiresAt).getTime() < Date.now()
      ) {
        return res.status(403).json({
          error: 'انتهت صلاحية كلمة المرور المؤقتة — تواصل مع إدارة المنصة لتعيين كلمة مرور جديدة',
          code: 'DEFAULT_PASSWORD_EXPIRED',
        });
      }
    }

    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user);

    res.cookie('refreshToken', refreshToken, {
      httpOnly: true,
      secure: config.isProd,
      sameSite: config.isProd ? 'strict' : 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
      path: '/api/auth',
    });

    return res.json({ user: withParsedPermissions(user), accessToken });
  } catch (err) {
    console.error('Login error:', err);
    // v61 — عطل قاعدة عابر (استنزاف pooler في الذروة) → 503 برسالة واضحة
    // بدل 500 «Login failed» — العميل يعرض «الخادم تحت الضغط، أعد المحاولة
    // بعد لحظات» بدل رسالة «تعذّر الاتصال… شغّل run.bat» المربكة للمنشور.
    if (isTransientDbError(err)) {
      return res.status(503).json({ error: 'Temporary server load — please retry in a moment' });
    }
    return res.status(500).json({ error: 'Login failed' });
  }
});

/**
 * POST /api/auth/sso
 * Body: { token } — توكن موقّع من بوابة الخدمات (زر المنصة التعليمية)
 * يفحص التوقيع والصلاحية (90 ثانية) ويدخل صاحبه كمالك للمنصة فوراً.
 */
router.post('/sso', async (req, res) => {
  try {
    // اسحب أحدث حالة بوابة من القاعدة قبل فحص التوكن (نشر Vercel المعزول)
    try { await hydratePortalState(prisma); } catch { /* غير حرج */ }
    const username = verifySsoToken(req.body?.token);
    if (!username) {
      return res.status(401).json({ error: 'Invalid or expired sign-in link — use the button on the portal again' });
    }
    const m = masterOwner();
    const rec = m ? m.record : null;
    const user = await syncOwnerRow(prisma, {
      username,
      passwordHash: rec?.password,
      email: rec?.email,
      name: rec?.name,
    });
    if (!user) {
      return res.status(401).json({ error: 'Owner account not found' });
    }

    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user);
    res.cookie('refreshToken', refreshToken, {
      httpOnly: true,
      secure: config.isProd,
      sameSite: config.isProd ? 'strict' : 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/api/auth',
    });
    return res.json({ user: withParsedPermissions(user), accessToken });
  } catch (err) {
    console.error('SSO error:', err);
    return res.status(500).json({ error: 'SSO sign-in failed' });
  }
});

// v122.5 — الحقول الإجبارية/الاختيارية عند التسجيل (يضبطها المالك من لوحة الإعدادات)
// التسجيل الذاتي يستشير صف الإعدادات العام (singleton) ديناميكيًا.
const DEFAULT_REG_FIELDS = { phone: true, nationalId: true };
function parseRegFields(raw) {
  if (!raw) return { ...DEFAULT_REG_FIELDS };
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object' || Array.isArray(p)) return { ...DEFAULT_REG_FIELDS };
    const out = { ...DEFAULT_REG_FIELDS };
    for (const k of Object.keys(DEFAULT_REG_FIELDS)) if (typeof p[k] === 'boolean') out[k] = p[k];
    return out;
  } catch { return { ...DEFAULT_REG_FIELDS }; }
}
async function getEffectiveRegFields() {
  try {
    const s = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    return parseRegFields(s?.registrationFields);
  } catch { return { ...DEFAULT_REG_FIELDS }; }
}

/**
 * POST /api/auth/register
 * Public self-registration for TEACHER or STUDENT (ADMIN not allowed).
 * Body: { username, email, password, role, nameAr, nameEn, phone?, nationalId?, subjectAr?, subjectEn?, bioAr?, bioEn?, color? }
 * Returns: { user, accessToken } + sets refresh cookie (auto-login)
 */
router.post('/register', credentialLimiter, async (req, res) => {
  try {
    const {
      username, email, password, role,
      nameAr, nameEn,
      phone,
      nationalId,
      subjectAr, subjectEn,
      bioAr, bioEn,
      color,
    } = req.body;

    // Validate required fields
    if (!username || !email || !password || !nameAr || !nameEn) {
      return res.status(400).json({
        error: 'username, email, password, nameAr, nameEn are required',
      });
    }
    // v70 — تحقق اسم المستخدم (كان التسجيل الذاتي بلا أي تحقق قبلها):
    // نفس قاعدة الإدارة وتغيير الاسم — مسافات ورموز مسموحة عدا @ و < و >
    const uErr = usernameError(username);
    if (uErr) {
      return res.status(400).json({ error: uErr });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    // Only TEACHER or STUDENT can self-register
    const normalizedRole = (role || 'STUDENT').toUpperCase();
    if (!['TEACHER', 'STUDENT'].includes(normalizedRole)) {
      return res.status(400).json({ error: 'Invalid role for self-registration' });
    }
    // v123 — تحقق صيغة البريد (كان غائبًا في التسجيل الذاتي)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''))) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }
    // v122.5 — الحقول الإجبارية للطلاب تُقرأ من إعدادات المالك (ديناميكي لا ثابت)
    const regFields = await getEffectiveRegFields();
    if (normalizedRole === 'STUDENT') {
      if (regFields.phone && !phone) {
        return res.status(400).json({ error: 'Phone number is required for students' });
      }
      if (regFields.nationalId && !nationalId) {
        return res.status(400).json({ error: 'National ID is required for students' });
      }
    }

    // Check uniqueness
    const existing = await prisma.user.findFirst({
      where: { OR: [{ username }, { email }] },
    });
    if (existing) {
      return res.status(409).json({ error: 'Username or email already exists' });
    }

    const user = await prisma.user.create({
      data: {
        username: String(username).trim(),
        email,
        phone: phone || null,
        nationalId: nationalId || null,
        passwordHash: await hashPassword(password),
        role: normalizedRole,
        nameAr,
        nameEn,
        subjectAr: subjectAr || null,
        subjectEn: subjectEn || null,
        bioAr: bioAr || null,
        bioEn: bioEn || null,
        color: color || '#0891B2',
      },
    });
    // v107 — كود الطالب الفريد عند التسجيل الذاتي
    if (normalizedRole === 'STUDENT') {
      user.studentCode = await assignStudentCode(user.id);
    }

    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user);

    res.cookie('refreshToken', refreshToken, {
      httpOnly: true,
      secure: config.isProd,
      sameSite: config.isProd ? 'strict' : 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/api/auth',
    });

    return res.status(201).json({ user: withParsedPermissions(user), accessToken });
  } catch (err) {
    console.error('Register error:', err);
    return res.status(500).json({ error: 'Registration failed' });
  }
});

/**
 * POST /api/auth/refresh
 * Uses refresh token from httpOnly cookie to issue a new access token.
 */
router.post('/refresh', async (req, res) => {
  const token = req.cookies?.refreshToken;
  if (!token) return res.status(401).json({ error: 'No refresh token' });

  // 1) كوكي تالف/منتهي فعلاً → 401 ومسح الكوكي (سلوك صحيح)
  let payload;
  try {
    payload = verifyRefreshToken(token);
  } catch {
    res.clearCookie('refreshToken', { path: '/api/auth' });
    return res.status(401).json({ error: 'Invalid refresh token' });
  }

  // 2) قراءة المستخدم من القاعدة: عطل مؤقت هنا كان يمسح كوكي التجديد
  //    ويسجل خروج المالك من أول هزة في الاتصال بالقاعدة! الآن 503 مع
  //    إبقاء الكوكي — العميل يبقي الجلسة ويعيد المحاولة.
  let user;
  try {
    user = await prisma.user.findUnique({
      where: { id: payload.sub, deletedAt: null }, // v86 — جلسة حساب محذوف تنتهي فوراً
      select: { id: true, username: true, email: true, role: true, nameAr: true, nameEn: true, color: true, avatar: true, subjectAr: true, subjectEn: true, bioAr: true, bioEn: true, joinDate: true, mustChangePassword: true, defaultPasswordExpiresAt: true, studentCode: true, canViewFinance: true, refreshTokenVersion: true, phone: true, nationalId: true }, // v80 + v121.2 + v123
    });
  } catch (err) {
    console.error('Refresh transient DB error:', err?.message?.split('\n')[0]);
    return res.status(503).json({ error: 'Temporary server error — please retry in a moment' });
  }
  if (!user) {
    res.clearCookie('refreshToken', { path: '/api/auth' });
    return res.status(401).json({ error: 'User not found' });
  }

  // v123 — إبطال الجلسات: إن لم يطابق إصدار الرمز إصدار المستخدم الحالي
  // (بعد استعادة/تغيير كلمة المرور) فالرمز منسوخ/قديم → مسح الكوكي ورفض.
  if (payload.ver !== user.refreshTokenVersion) {
    res.clearCookie('refreshToken', { path: '/api/auth' });
    return res.status(401).json({ error: 'Session revoked — please sign in again' });
  }

  const accessToken = signAccessToken(user);
  // v123 — تدوير رمز التجديد: رمز جديد في كل تجديد (يقلّل عمر الرمز المسروق)
  const refreshToken = signRefreshToken(user);
  res.cookie('refreshToken', refreshToken, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: config.isProd ? 'strict' : 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/api/auth',
  });
  const { refreshTokenVersion: _rv, ...userPublic } = user;
  return res.json({ user: userPublic, accessToken });
});

/**
 * POST /api/auth/logout
 * Clears the refresh cookie.
 */
router.post('/logout', (_req, res) => {
  res.clearCookie('refreshToken', { path: '/api/auth' });
  return res.json({ ok: true });
});

/**
 * GET /api/auth/me
 * Returns current authenticated user.
 */
router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: req.user });
});

/**
 * PATCH /api/auth/me
 * Update own profile (name, bio, email, subject, color, avatar).
 */
router.patch('/me', requireAuth, async (req, res) => {
  try {
    const allowed = ['nameAr', 'nameEn', 'email', 'subjectAr', 'subjectEn', 'bioAr', 'bioEn', 'color', 'avatar', 'phone', 'nationalId'];
    const data = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) data[k] = req.body[k];
    }

    // Email uniqueness check
    if (data.email) {
      const existing = await prisma.user.findUnique({ where: { email: data.email } });
      if (existing && existing.id !== req.user.id) {
        return res.status(409).json({ error: 'Email already in use' });
      }
    }

    const updated = await prisma.user.update({
      where: { id: req.user.id },
      data,
    });
    return res.json({ user: withParsedPermissions(updated) });
  } catch (err) {
    console.error('Update profile error:', err);
    return res.status(500).json({ error: 'Update failed' });
  }
});

/**
 * Resolve the public client URL used inside emails (reset links).
 * Priority:
 *   1) CLIENT_URL env (explicit override)
 *   2) Single-container deployments (CLIENT_DIST set): same origin + LMS base
 *      path, computed from Host / X-Forwarded-* (e.g. https://site.onrender.com/app)
 *   3) Request Origin when it is in the ALLOWED_ORIGINS list (dev setups)
 *   4) v72 — unified deployments (SPA + API on the SAME domain, e.g. Vercel):
 *      بلاغ المالك «رابط الاستعادة يفتح localhost» — النداء الموحّد same-origin
 *      لا يمر عبر CORS فلا أحد يضبط ALLOWED_ORIGINS، فكان الاحتياطي localhost
 *      هو ما يُبنى عليه الرابط. الآن: على Vercel (VERCEL=1 تضبطها الحافة
 *      تلقائياً) أو خلف بروكسي موثوق صراحةً (TRUST_PROXY_HOST=1) نأخذ النطاق
 *      من ترويسات الحافة x-forwarded-host/proto — بقواعد أمان صارمة:
 *      آخر قيمة في السلسلة (الأقرب بروكسي) هي المعتتمة، والبروتوكول http/https
 *      فقط، ويُرفض localhost/127.0.0.1/[::1] والنطاقات بلا نقطة — فلا حشو
 *      نطاق مهاجم في روابط الاستعادة (Host-header injection).
 *   5) First allowed origin / localhost dev fallback
 */
export function clientUrlFor(req) {
  if (process.env.CLIENT_URL) return process.env.CLIENT_URL.replace(/\/$/, '');
  if (process.env.CLIENT_DIST) {
    const base = (process.env.LMS_BASE_PATH || '/app').replace(/\/+$/, '');
    const proto = String(req.headers?.['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').split(',')[0].trim();
    if (host) return `${proto}://${host}${base}`;
  }
  const origin = req.headers?.origin;
  if (origin && config.cors.origins.includes(origin)) return origin.replace(/\/$/, '');

  // v72 — نطاق الطلب من الحافة الموثوقة (انظر التوثيق أعلاه)
  const trustProxy = process.env.VERCEL === '1' || process.env.TRUST_PROXY_HOST === '1';
  if (trustProxy) {
    const lastOf = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean).pop() || '';
    const proto = lastOf(req.headers?.['x-forwarded-proto'] || req.protocol || '').toLowerCase();
    const host = lastOf(req.headers?.['x-forwarded-host'] || req.headers?.host || '');
    const safeProto = proto === 'https' || proto === 'http' ? proto : '';
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
    const hostOk = Boolean(host) && !isLocal && host.includes('.') && /^[a-z0-9.\-]+(:\d+)?$/i.test(host);
    if (safeProto && hostOk) return `${safeProto}://${host}`;
  }

  return (config.cors.origins[0] || 'http://localhost:5173').replace(/\/$/, '');
}

/**
 * POST /api/auth/forgot-password
 * Body: { identifier }  (email OR username)
 *
 * Sends a password-reset link to the account's registered email.
 * Always answers { ok: true } — never reveals whether the account exists.
 *
 * Mail delivery:
 *   - SMTP configured (SMTP_HOST in .env) → real email.
 *   - No SMTP (local run) → email written to server/data/outbox/*.html and,
 *     in non-production only, the response also carries `devResetLink` so the
 *     user can open the reset page directly from the UI.
 */
router.post('/forgot-password', credentialLimiter, async (req, res) => {
  try {
    const { identifier } = req.body;
    if (!identifier || typeof identifier !== 'string') {
      return res.status(400).json({ error: 'Email or username is required' });
    }
    const id = identifier.trim();

    // v70 — راية حالة خدمة البريد واحدة لكل الطلبات (الحساب موجوداً أو لا)
    // — لا إفشاء لوجود حساب: الراية تصف الخدمة لا الطلب. حين لا يوجد SMTP
    // يرى الطالب تحذيراً صادقاً بدل «تم الإرسال» الكاذبة التي أبلغ عنها المالك.
    const smtpReady = Boolean(await getSmtpConfig());
    const generic = {
      ok: true,
      message: 'If the account exists, a password reset link has been sent to its registered email address',
      emailConfigured: smtpReady,
      ...(smtpReady ? {} : { emailNotice: 'not_configured' }),
    };

    const user = await prisma.user.findFirst({
      where: { OR: [{ email: id }, { username: id }] },
    });

    if (!user) {
      // Same generic answer — no account enumeration
      return res.json(generic);
    }

    // v73 — «كل أدمن منصة مستقلة»: بريد الطالب/المعلم/الأدمن يخرج من منصته هو
    // (SMTP الأدمن الذي أنشأه ← العام ← البيئة) وباسم منصته هو في الترويسة.
    const tenantAdminId = tenantAdminIdForUser(user);
    let platformName; // اسم منصة المستأجر كما يراه طلابها
    if (tenantAdminId) {
      const trow = await prisma.settings.findUnique({ where: { id: `admin:${tenantAdminId}` } });
      const pnAr = trow?.platformNameAr || '';
      const pnEn = trow?.platformNameEn || '';
      platformName = (user.nameAr ? pnAr : pnEn) || pnAr || pnEn || undefined;
    }

    // انتظر استعادة متجر الروابط من القاعدة (إقلاع بارد على Vercel)
    await resetStoreReady;
    const { token } = issueResetToken(user);
    const resetUrl = `${clientUrlFor(req)}/?view=reset&token=${token}`;
    const email = buildPasswordResetEmail({
      name: user.nameAr || user.nameEn || user.username,
      resetUrl,
      minutes: RESET_TTL_MINUTES,
      platformName, // v73 — ترويسة منصة المستأجر
    });

    let mailResult = null;
    let deliveryFailed = null; // v71 — صدق عند فشل النقل الفعلي (بيانات دخول مرفوضة، منفذ محجوب…)
    try {
      mailResult = await sendMail({ to: user.email, ...email }, tenantAdminId);
    } catch (mailErr) {
      console.error('Reset email delivery failed:', mailErr?.message || mailErr);
      deliveryFailed = describeSmtpError(mailErr); // v71 — رسالة عربية واضحة بدل نجاح كاذبة
    }

    const resp = { ...generic };
    // v123 — لا تمييز بين الحساب الموجود وغير الموجود في الاستجابة (منع تعداد الحسابات):
    // نُبقي راية البريد العامة نفسها لكلا الحالتين؛ البريد نفسه يخرج من SMTP المستأجر الفعلي.
    // v71 — الصدق أولاً: النقل فشل فلا بريد خرج فعلاً — نعلَم الطالب
    // بذلك صراحة (تصف الراية الخدمة لا الحساب، كراية emailConfigured)
    if (deliveryFailed) resp.deliveryFailed = deliveryFailed;
    // v123 — رابط الاستعادة في الاستجابة خلف علم صريح فقط (DEV_RESET_LINK_IN_RESPONSE=1):
    // staging مكشوف بلا SMTP كان يسرق رابطًا حيًا؛ !isProd وحده لا يكفي.
    if (mailResult?.mode === 'outbox' && process.env.DEV_RESET_LINK_IN_RESPONSE === '1') {
      resp.devResetLink = resetUrl;
      resp.mailbox = 'server/data/outbox';
    }
    return res.json(resp);
  } catch (err) {
    console.error('Forgot password error:', err);
    return res.status(500).json({ error: 'Request failed' });
  }
});

/**
 * POST /api/auth/reset-password
 * Body: { token, newPassword }
 * Consumes a single-use reset token and sets the new password.
 */
router.post('/reset-password', credentialLimiter, resetAttemptLimiter, async (req, res) => {
  try {
    const { token, newPassword } = req.body;
    if (!token || !newPassword) {
      return res.status(400).json({ error: 'token and newPassword are required' });
    }
    // v82 — التحقق على الشكل المعياري المخزَّن فعلاً (قصّ أطراف + أرقام لاتينية)
    const nextPw = normalizeSetPassword(newPassword);
    if (nextPw.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    // انتظر استعادة متجر الروابط من القاعدة (إقلاع بارد على Vercel)
    await resetStoreReady;
    const record = consumeResetToken(token);
    if (!record) {
      return res.status(400).json({ error: 'Invalid or expired reset link' });
    }

    const user = await prisma.user.findUnique({ where: { id: record.userId, deletedAt: null } }); // v86 — المحذوف لا يستعيد كلمة
    if (!user) {
      return res.status(400).json({ error: 'Invalid or expired reset link' });
    }

    // v82 — الكلمة الجديدة تُخزَّن معيّنة (قصّ أطراف + أرقام لاتينية) — والتحقق
    // عند الدخول متسامح مع متغيرات الكتابة فلا تعلق الطالب بسوء نسخ
    const newHash = await hashPassword(nextPw);
    await prisma.user.update({
      where: { id: user.id },
      // v80 — استعادة البريد تعني عودة الطالب لكلمته الخاصة: تُمسح أعلام
      // الكلمة الافتراضية المؤقتة (إجبار التغيير + سقف الصلاحية) معاً.
      // v123 — زيادة إصدار التجديد تُبطل كل رموز التجديد السابقة (أمن الجلسة).
      data: { passwordHash: newHash, mustChangePassword: false, defaultPasswordExpiresAt: null, refreshTokenVersion: { increment: 1 } },
    });
    // v80 — إبطال كاش attachUser فوراً حتى لا تخدم /auth/me أعلاماً قديمة
    // (كانت تُظهر بوابة التغيير الإجباري مجدداً حتى 45 ثانية بعد التغيير)
    invalidateUserCache(user.id);

    // المالك الموحد استرجع كلمته برابط البريد → اكتب رجوعاً لبوابة
    // الخدمات أيضاً (فتبقى هوية واحدة للنظامين على كل الاستضافات)
    if (user.role === 'OWNER') {
      try {
        writeSync({
          username: user.username,
          passwordHash: newHash,
          email: user.email,
          name: user.nameAr,
        });
      } catch (e) {
        console.error('Owner bridge write-back failed:', e?.message || e);
      }
    }

    console.log(`🔑 Password reset via email token → ${user.username}`);
    return res.json({ ok: true, message: 'Password has been reset successfully' });
  } catch (err) {
    console.error('Reset password error:', err);
    return res.status(500).json({ error: 'Reset failed' });
  }
});

/**
 * PATCH /api/auth/password
 * Body: { currentPassword, newPassword }
 */
router.patch('/password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Both currentPassword and newPassword are required' });
    }
    // v82 — التحقق على الشكل المعياري المخزَّن فعلاً (قصّ أطراف + أرقام لاتينية)
    const nextPw = normalizeSetPassword(newPassword);
    if (nextPw.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id, deletedAt: null } }); // v86 — المحذوف بلا جلسة
    // v82 — تحقق متسامح من الكلمة الحالية: من دخل بمتغير متسامح (مسافة طرفية
    // أو أرقام هندية) لا يعلق في بوابة التغيير الإجباري برسالة «الكلمة الحالية
    // غير صحيحة» — والمطابقة الحرفية تبقى المرشح الأول دائماً.
    if (!(await verifyPasswordTolerant(currentPassword, user.passwordHash))) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    // v82 — الكلمة الجديدة تُخزَّن معيّنة (قصّ أطراف + أرقام لاتينية)
    const newHash = await hashPassword(nextPw);
    await prisma.user.update({
      where: { id: req.user.id },
      // v80 — أي تغيير ناجح لكلمة المرور من صاحب الحساب يمسح أعلام
      // الكلمة الافتراضية المؤقتة (إجبار التغيير + سقف الصلاحية) معاً —
      // بوابة التغيير الإجباري في العميل تعتمد على هذا المسار.
      data: { passwordHash: newHash, mustChangePassword: false, defaultPasswordExpiresAt: null },
    });
    // v80 — إبطال كاش attachUser فوراً بعد التغيير الناجح (انظر الملاحظة أعلاه)
    invalidateUserCache(req.user.id);

    // المالك غيّر كلمته من لوحة المنصة → اكتب رجوعاً لبوابة الخدمات
    // (فتبقى هوية واحدة للنظامين)
    if (user.role === 'OWNER') {
      try {
        writeSync({
          username: user.username,
          passwordHash: newHash,
          email: user.email,
          name: user.nameAr,
        });
      } catch (e) {
        console.error('Owner bridge write-back failed:', e?.message || e);
      }
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error('Change password error:', err);
    return res.status(500).json({ error: 'Password change failed' });
  }
});

/**
 * v53 — PATCH /api/auth/username
 * تغيير اسم المستخدم لصاحب الحساب بنفسه (بتأكيد كلمة المرور الحالية).
 * Body: { currentPassword, username }
 * - الحساب النظامي للمالك مُدار من بوابة الخدمات (users.json + SSO) — ممنوع
 *   تغييره من هنا حتى لا ينفصل اسمه عن البوابة ويُقفل دخوله الموحد.
 * - v70: القاعدة مريحة — 3..40 محرفاً، المسافات والرموز مسموحة، والمحظور
 *   فقط @ (لَبْسة البريد عند الدخول/الاسترجاع) و< و > ومحارف التحكم، وفريد.
 */
router.patch('/username', requireAuth, async (req, res) => {
  try {
    const { currentPassword, username } = req.body || {};
    if (!currentPassword || !username) {
      return res.status(400).json({ error: 'Both currentPassword and username are required' });
    }
    const clean = String(username).trim();
    const uErr = usernameError(clean); // v70 — مسافات ورموز مسموحة عدا @ < > ومحارف التحكم
    if (uErr) {
      return res.status(400).json({ error: uErr });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id, deletedAt: null } }); // v86 — المحذوف بلا جلسة
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (user.role === 'OWNER') {
      return res.status(403).json({ error: 'Owner account is managed by the services portal — change it there' });
    }
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }
    if (clean === user.username) {
      return res.status(400).json({ error: 'New username is the same as the current one' });
    }
    const existing = await prisma.user.findUnique({ where: { username: clean } });
    if (existing) {
      return res.status(409).json({ error: 'Username already taken' });
    }

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { username: clean },
      select: { id: true, username: true, email: true, role: true },
    });
    return res.json({ ok: true, user: updated });
  } catch (err) {
    console.error('Change username error:', err);
    return res.status(500).json({ error: 'Username change failed' });
  }
});

export default router;
