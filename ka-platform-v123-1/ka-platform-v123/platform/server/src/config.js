import dotenv from 'dotenv';
dotenv.config();

// CRITICAL FALLBACK: If DATABASE_URL is not set (e.g. .env file missing or
// not loaded), default it BEFORE Prisma client is instantiated. Prisma reads
// this env var directly at query time — without it, every query fails with
// "Environment variable not found: DATABASE_URL" and the server appears dead.
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'file:./dev.db';
}

// ── 🔐 SECURITY FIX (C3) ─────────────────────────────────────────────
// مفاتيح JWT الافتراضية المكتوبة في الكود كانت تسمح لأي مهاجم بتوقيع
// توكنات صالحة. الآن:
//   - في الإنتاج (NODE_ENV=production): إقلاع الخادم يفشل فوراً إن لم
//     تُضبط الأسرار — لا سقوط صامت على مفاتيح معروفة.
//   - في التطوير فقط: تُولَّد أسرار مؤقتة عشوائية لكل تشغيل (وليست
//     ثابتة في الكود) حتى لا تُعاد استغلالها بين جلسات المطورين.
const DEV_ACCESS_SECRET = 'dev-only:' + (process.env.DEV_SECRET_SEED || Math.random().toString(36).slice(2) + Date.now().toString(36));
const DEV_REFRESH_SECRET = 'dev-only-refresh:' + (process.env.DEV_SECRET_SEED || Math.random().toString(36).slice(2) + Date.now().toString(36));

const IS_PROD = process.env.NODE_ENV === 'production';
const jwtAccessSecret = process.env.JWT_ACCESS_SECRET;
const jwtRefreshSecret = process.env.JWT_REFRESH_SECRET;

if (IS_PROD && (!jwtAccessSecret || !jwtRefreshSecret)) {
  console.error(
    '\n✋ FATAL: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be set in production.\n' +
    '   Generate strong secrets with:\n' +
    '     node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"\n' +
    '   then set them in your environment (.env / Render / Vercel / Docker).\n'
  );
  process.exit(1);
}
if (!jwtAccessSecret || !jwtRefreshSecret) {
  console.warn('⚠  JWT secrets not set — using EPHEMERAL dev-only secrets (sessions reset on restart).');
}

export const config = {
  port: parseInt(process.env.PORT || '4000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: IS_PROD,

  databaseUrl: process.env.DATABASE_URL || 'file:./dev.db',

  jwt: {
    accessSecret: jwtAccessSecret || DEV_ACCESS_SECRET,
    refreshSecret: jwtRefreshSecret || DEV_REFRESH_SECRET,
    accessExpires: process.env.JWT_ACCESS_EXPIRES || '15m',
    refreshExpires: process.env.JWT_REFRESH_EXPIRES || '7d',
  },

  cors: {
    origins: (process.env.ALLOWED_ORIGINS || 'http://localhost:5173')
      .split(',')
      .map(o => o.trim()),
  },

  upload: {
    dir: process.env.UPLOAD_DIR || 'uploads',
    maxMb: parseInt(process.env.MAX_UPLOAD_MB || '10', 10),
    // حد خاص بمواد المقرر (PDF/فيديو/صور...) — أكبر من حد Excel أعلاه
    materialMaxMb: parseInt(process.env.MATERIAL_MAX_MB || '100', 10),
  },
};
