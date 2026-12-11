import rateLimit from 'express-rate-limit';

/**
 * Rate limiter for CREDENTIAL endpoints only
 * (/login, /register, /forgot-password, /reset-password).
 *
 * WHY NOT on the whole /api/auth router:
 *   /auth/me (session restore) and /auth/refresh run on every app load.
 *   Behind the dev proxy / preview all clients share ONE IP, so a blanket
 *   limiter exhausted the bucket in minutes and locked EVERYONE out with
 *   HTTP 429 — the platform appeared "dead" and the owner could not reach
 *   the dashboard at all.
 *
 * Keyed per username+IP: one account being attacked never locks out the
 * whole platform. Successful logins do not count (skipSuccessfulRequests).
 */
export const credentialLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    // v123 — يشمل identifier (نسيت كلمة المرور) حتى لا ينهار المفتاح لـ@ip فقط
    const who = req.body?.username || req.body?.email || req.body?.identifier || '';
    return `${who}@${req.ip || 'unknown'}`;
  },
  message: {
    error: 'Too many auth attempts. Please try again after 15 minutes.',
    retryAfter: 15 * 60, // seconds
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * v123 — حدّ أشدّ لتخمين رموز استعادة كلمة المرور (token brute-force):
 * 10 محاولات/ساعة لكل IP على /auth/reset-password، فوق credentialLimiter.
 * الرمز وحيد الاستخدام وقصير العمر؛ هذا الحدّ يكفي المشروع ويحجم الإغراق.
 */
export const resetAttemptLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `reset@${req.ip || 'unknown'}`,
  message: { error: 'Too many reset attempts. Please try again after an hour.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * @deprecated Old blanket limiter — kept as an alias so any external import
 * keeps working, but it must NOT be mounted on the whole /api/auth router.
 */
export const authLimiter = credentialLimiter;

/**
 * Rate Limiter for API endpoints
 *
 * All clients behind the local dev server / preview proxy share ONE IP,
 * and a normal dashboard session fires dozens of API calls per minute
 * (stats + courses + teachers + students + gateways + settings ...).
 * A low cap here 429-locked the whole platform after a couple of minutes
 * of normal use.
 *
 * v45 — الافتراضي رُفع من 1000 إلى 3000 طلب/15 دقيقة لكل IP مع مفتاح ضبط
 * بيئي API_RATE_LIMIT_MAX: عند هدف 5000 طالب، المدرسة الواحدة غالباً خلف
 * NAT مشترك (IP واحد)، وقاعة من 30 طالباً تستهلك بسهولة 3000 طلب في الربع
 * ساعة أثناء التصفح الطبيعي — السقف القديم كان سيقفلها بالكامل بـ 429
 * (نفس نمط حادثة القفل الموثقة أعلاه لكن على مستوى المدرسة). 3000 ما زال
 * يمتص إغراق الإساءة (3.3 طلب/ثانية مستمرة من IP واحد) خصوصاً مع طبقتي
 * الكاش الجديدتين (متصفح + ذاكرة ساخنة) اللتين تقللان الضربات المشروعة.
 * ملاحظة: على Vercel العداد لكل مثيل دالة على حدة (ذاكرة المثيل).
 */
export const API_RATE_LIMIT_MAX = parseInt(process.env.API_RATE_LIMIT_MAX || '3000', 10);

export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: API_RATE_LIMIT_MAX,
  message: { error: 'Too many requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Rate Limiter for file uploads
 * 10 uploads per hour per IP
 */
export const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: { error: 'Too many file uploads. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Rate Limiter for test submissions
 * 5 submissions per hour per IP (anti-cheat)
 */
export const testSubmitLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: { error: 'Too many test submissions. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
