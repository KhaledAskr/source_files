import express from 'express';
import fs from 'node:fs';
import helmet from 'helmet';
// v45 — ضغط استجابات API (JSON القوائم يتقلص 70–90٪ بنداء واحد أثناء ذروة التصفح)
import compression from 'compression';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server as SocketServer } from 'socket.io';

import { config } from './config.js';
import { attachUser } from './middleware/auth.js';
import { isCloudStorage } from './middleware/upload.js';
import { inlineMaterialMaxMb } from './routes/materials.js';
import { apiLimiter, API_RATE_LIMIT_MAX } from './middleware/rateLimiter.js';
import { USER_CACHE_TTL_MS } from './middleware/auth.js';
import prisma, { DB_CONN_LIMIT } from './utils/prisma.js';
import { PORTAL_HYDRATE_TTL_MS } from './utils/portalRaft.js';
// v45 — ذاكرة الكاتالوج الساخنة (TTL معلن في health للتشخيص)
import { CATALOG_TTL_MS, DEFAULT_STALE_MS } from './utils/hotCache.js';
import { portalStateRouter } from './utils/portalRaft.js';
import { setPortalWriteHook } from './utils/ownerBridge.js';

import authRoutes from './routes/auth.js';
import setupRoutes from './routes/setup.js';
import userRoutes from './routes/users.js';
import courseRoutes from './routes/courses.js';
import lessonRoutes from './routes/lessons.js';
import materialRoutes from './routes/materials.js';
import uploadRoutes from './routes/uploads.js';
import enrollmentRoutes from './routes/enrollments.js';
import reviewRoutes from './routes/reviews.js';
import settingsRoutes from './routes/settings.js';
import statsRoutes from './routes/stats.js';
import liveRoutes from './routes/live.js';
import paymentRoutes from './routes/payments.js';
import testRoutes from './routes/tests.js';
import extrasRoutes from './routes/extras.js';
// v32 — بنك أسئلة المقرر: رفع ملف واحد للمقرر وسحب الأسئلة منه لكل اختبار حسب الشابتر
import courseBankRoutes from './routes/course-bank.js';
// v23 — كشف درجات المقرر (سجل نتائج الطلاب)
import gradeRoutes from './routes/grades.js';
// v61 — أكواد الوصول الفردية للمقررات المدفوعة
import accessCodeRoutes from './routes/accessCodes.js';
// v106 — المحرك المالي للمدرسين + تفعيل ما بعد الدفع
import financeRoutes, { cronRouter as financeCronRouter } from './routes/finance.js';
import adminFinanceRoutes from './routes/adminFinance.js'; // v108 — مسارات مالية الأدمن
// v122 — جسر الرسائل: استقبال رسائل المحافظ من تطبيق المالك + المطابقة والتفعيل التلقائي
import smsBridgeRoutes from './routes/smsBridge.js';
import swaggerRoutes from './routes/swagger.js';
// v46 — أرشفة الاختبارات على Google Drive (لقطة تلقائية + تفريغ القاعدة + استعادة)
import archiveRoutes from './routes/archive.js';
import { driveArchiveReady } from './utils/driveArchive.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();

// Behind reverse proxies (Render's edge proxy, and the local Apache proxy in
// single-container deployments) — trust one hop so req.ip / protocol reflect
// the real client (rate limiters and secure cookies depend on this).
app.set('trust proxy', 1);

// ---- Security & parsing ----
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));

// v45 — الضغط قبل كل شيء (يقبل Accept-Encoding ويقيس الحد الأدنى 1KB بنفسه؛
// لا أثر على الطلبات ولا على الحماية — والاستجابات الصغيرة تمر كما هي)
app.use(compression({ threshold: 1024 }));

// ---- CORS: same-origin aware (Render / single-container deployments) ----
// Replaces the strict cors() list so the platform works out of the box when
// the client is served from the SAME origin (https://site.onrender.com/app).
// Allowed: no-origin requests, the request's own site origin (computed from
// Host / X-Forwarded-Proto), the ALLOWED_ORIGINS list, and localhost dev origins.
// Everything else passes WITHOUT CORS headers (the browser blocks it).
//
// 🔐 SECURITY FIX: كان التطبيق يثبت أصل الموقع من X-Forwarded-Host — وهو
// ترويسة يستطيع المهاجم حقنها في الطلب، فيصنع تطابقاً زيفياً بين Origin
// وselfOrigin ويحصل على ACAO مع credentials=true. الآن يُحسب الأصل الذاتي
// من Host فقط (لا يمكن للمهاجم أن يجعل Host يساوي نطاقه لأن المتصفح يرسل
// Host الخادم الحقيقي في الطلبات العابرة للنطاقات).
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!origin) return next();
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = String(req.headers.host || '').split(',')[0].trim();
  const selfOrigin = host ? `${proto}://${host}` : '';
  const allowed =
    (selfOrigin && origin === selfOrigin) ||
    config.cors.origins.includes(origin) ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (!allowed) return next(); // no ACAO header → the browser refuses it
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'Content-Type,Authorization');
    res.setHeader('Access-Control-Max-Age', '600');
    return res.status(204).end();
  }
  return next();
});
app.use(express.json({
  limit: '5mb',
  // التقاط الجسم الخام للتحقق من توقيع HMAC في /api/internal/portal-state
  verify: (req, _res, buf) => { req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(cookieParser());

if (config.nodeEnv !== 'test') {
  app.use(morgan(config.isProd ? 'combined' : 'dev'));
}

// ---- Static files (uploaded files) ----
app.use('/uploads', express.static(path.resolve(__dirname, '../', config.upload.dir)));

// ---- LMS client (production single-container deployment) ----
// When CLIENT_DIST is set (Render/Docker), the built React app is served from
// the SAME origin under LMS_BASE_PATH (default /app):  /app → SPA, /api → API.
// Local development stays untouched (vite on :5173 with its /api proxy).
const CLIENT_DIST = process.env.CLIENT_DIST ? path.resolve(process.env.CLIENT_DIST) : '';
const LMS_BASE = (process.env.LMS_BASE_PATH || '/app').replace(/\/+$/, '') || '/app';
if (CLIENT_DIST && fs.existsSync(path.join(CLIENT_DIST, 'index.html'))) {
  app.use(LMS_BASE, express.static(CLIENT_DIST, { index: 'index.html' }));
  // SPA fallback: any non-asset GET under the base path gets the app shell
  // (asset-like paths — with a file extension — fall through to a real 404).
  app.get([LMS_BASE, `${LMS_BASE}/*`], (req, res, next) => {
    if (req.method !== 'GET') return next();
    const sub = req.path.startsWith(LMS_BASE) ? req.path.slice(LMS_BASE.length) : req.path;
    if (path.extname(sub)) return next();
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
  // v104 — صفحة نتيجة الدفع: البوابات تعيد الطالب إلى /payment/success أو
  // /payment/cancel على الجذر (خارج LMS_BASE) — أرسل هيكل التطبيق ليقرأ
  // React بارامترات البوابة ويعرض النتيجة ويؤكد الدفع عبر /payments/return.
  app.get(['/payment/success', '/payment/cancel'], (_req, res) => {
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
  console.log(`▸ LMS client served from ${CLIENT_DIST} at base "${LMS_BASE}"`);
}

// ---- Global API Rate Limiting ----
app.use('/api', apiLimiter);

// ---- Attach user (if token present, but don't block) ----
app.use(attachUser);

// ---- v45 — ترويسة تخزين مؤقت للمتصفح على أشدها القراءات ازدحاماً ----
// كاتالوج المقررات فقط (GET /api/courses دون scope=staff) وللضيوف والطلاب فقط:
//   - الضيف/الطالب (جمهور الـ 5000 أثناء التصفح) يحصل على max-age=20s +
//     stale-while-revalidate=40s → التنقل بين الشاشات لا يعيد ضرب الخادم.
//   - الطاقم (TEACHER/ADMIN/OWNER) دائماً طازج — تعديل المعلم يظهر فوراً له.
//   - private لأن الاستجابة قد تحمل حالة خاصة؛ وscope=staff لا يُخزّن أصلاً.
app.use((req, res, next) => {
  if (
    req.method === 'GET' &&
    req.path === '/api/courses' &&
    !req.query.scope &&
    !(req.user && ['TEACHER', 'ADMIN', 'OWNER'].includes(req.user.role))
  ) {
    res.setHeader('Cache-Control', 'private, max-age=20, stale-while-revalidate=40');
  }
  next();
});

// ---- Health check ----
// v4.6 — تشخيص ذاتي: حالة جداول المواد + وضع التخزين — يكفي طلب واحد
// لمعرفة لماذا يفشل الرفع (جدول ناقص / Cloudinary غير مفعّل / قرص Vercel)
// DEPLOY FIX: مساران — /health (محلي/Render) و /api/health (Vercel؛ فريق
// إعادة الكتابة يمرر /api/* فقط إلى الدالة، فكان الفحص غير متاح هناك)
app.get(['/health', '/api/health'], async (_req, res) => {
  const health = {
    ok: true,
    env: config.nodeEnv,
    ts: new Date().toISOString(),
    vercel: process.env.VERCEL === '1',
    storage: isCloudStorage ? 'cloudinary' : 'local',
    materialMaxMb: config.upload.materialMaxMb,
    inlineMaterialMaxMb,
    // v4.6.1 — ثبات الجلسات: أسرار JWT مضبوطة في بيئة Vercel؟
    // الافتراضيات المؤقتة تعمل لكنها تشكل خطراً أمنياً وإعادة ضبطها
    // لاحقاً تسجل خروج كل الجلسات القائمة.
    jwtSecretsSet: !!(process.env.JWT_ACCESS_SECRET && process.env.JWT_REFRESH_SECRET),
    dbPooler: String(process.env.DATABASE_URL || '').includes('pgbouncer=true'),
    // b11 — تشخيص runtime من رابط واحد: وجود fetch العام وإصدار Node
    // (غياب fetch في runtime قديم كان يجعل مسار التوقيع السحابي يفشل صامتاً)
    runtime: { node: process.version, fetchGlobal: typeof fetch === 'function' },
    cloudSigning: isCloudStorage,
    // b12 — قيد «Untrusted File Access»: Cloudinary تمنع تسليم PDF/ZIP على
    // الحسابات الجديدة غير الموثقة (رفع ناجح + تسليم 401 حتى موقّعاً).
    // لا نفحصه هنا (رفع فعلي مكلف) — نقطة الفحص الجاهزة للطاقم:
    cloudDeliveryCheck: '/api/uploads/delivery-check',
    // v45 — أعلام أداء: الضغط + ذاكرة الكاتالوج + سقف اتصالات القاعدة
    compression: true,
    catalogCacheTtlMs: CATALOG_TTL_MS,
    // v63 — نافذة خدمة القديم عند عطل القاعدة (كاش المستخدم والكاتالوج)
    staleWindowMs: DEFAULT_STALE_MS,
    dbConnLimit: DB_CONN_LIMIT,
    apiRateLimitMax: API_RATE_LIMIT_MAX,
    // v46 — أرشفة الاختبارات على Google Drive (مفاتيح GOOGLE_* الثلاثة)
    driveArchive: driveArchiveReady(),
    // v47 — بروكسي PDF للروابط الخارجية (عارض المنصة الداخلي بترقيم صفحات)
    externalPdfProxy: true,
    // v49 — الفرصة الثانية لجلب ملفات Drive (drive.usercontent) + العارض الموحد
    // بشريط أدوات مكتبي في كل المقررات (PdfPager v2 + عارض Office view.aspx)
    driveSecondChance: true,
    unifiedOfficeViewer: true,
    // v61 — أعلام الثبات الجديدة: سقف الاتصالات + كاش المستخدم + كاش الرفّة
    userCacheTtlMs: USER_CACHE_TTL_MS,
    portalHydrateTtlMs: PORTAL_HYDRATE_TTL_MS,
    accessCodes: true,
  };
  // كل فحص مستقل وغير قاتل — فشل الاستعلام يعني جدول/عمود ناقص
  // v63 — تنفيذ متوازٍ (كان تسلسلياً فبطء القاعدة رفع الفحص لـ 7-15 ثانية)
  // + dbLatencyMs: زمن SELECT 1 واحد بالمللي ثانية — المقياس الحاسم لتشخيص
  // «المنصة غير مستقرة»: سليم 1-30ms، خطير 300ms+ (منطقة بعيدة/قاعدة مزدحمة)
  const t0 = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    health.dbLatencyMs = Date.now() - t0;
  } catch (e) {
    health.dbLatencyMs = null;
    health.dbError = String(e?.message || e).split('\n')[0].slice(0, 160);
  }
  const probes = [
    ['courseMaterialTable', () => prisma.courseMaterial.count()],
    ['lessonIdsColumn', () => prisma.courseMaterial.findFirst({ select: { lessonIds: true }, take: 1 })],
    ['materialBlobTable', () => prisma.courseMaterialBlob.count()],
    ['courseTeacherTable', () => prisma.courseTeacher.count()],
    // v44 — جداول كشف الدرجات وتقدم الدروس (شاشتا الطلاب والدرجات لدى المعلم)
    ['gradeColumnTable', () => prisma.gradeColumn.count()],
    ['gradeEntryTable', () => prisma.gradeEntry.count()],
    ['lessonProgressTable', () => prisma.lessonProgress.count()],
    ['testAttemptScoreCols', () => prisma.testAttempt.findFirst({
      select: { score: true, maxScore: true, percentage: true, gradedAt: true }, take: 1,
    })],
    // v46 — أعمدة أرشفة Drive على TestAttempt
    ['testAttemptArchiveCols', () => prisma.testAttempt.findFirst({
      select: { archiveFileId: true, answersArchived: true, archivedAt: true }, take: 1,
    })],
    // v61 — جدول أكواد الوصول للمقررات المدفوعة
    ['accessCodeTable', () => prisma.accessCode.count()],
  ];
  await Promise.all(probes.map(async ([key, run]) => {
    try { await run(); health[key] = true; } catch { health[key] = false; }
  }));
  // b9 — فحص عميق: نفس الاستعلام الذي تفعله قائمة المواد (كل الأعمدة +
  // العلاقات). الفحوص السطحية أعلاه قد تكون خضراء والقائمة الحقيقية فاشلة
  // (عمود ناقص لا تلمسه count/select الجزئي). مع الرسالة يعرف الدعم السبب
  // من هذا الرابط وحده دون Vercel logs.
  try {
    await prisma.courseMaterial.findMany({
      take: 1,
      orderBy: [{ order: 'asc' }, { createdAt: 'desc' }],
      include: {
        lesson: { select: { id: true, titleAr: true, titleEn: true } },
        uploadedBy: { select: { id: true, nameAr: true, nameEn: true } },
      },
    });
    health.materialsQuery = true;
  } catch (e) {
    health.materialsQuery = false;
    health.materialsError = String(e?.message || e).split('\n').slice(0, 2).join(' ').slice(0, 220);
  }
  // v44 — فحصان عميقان لمساري البيانات اللذين يعتمد عليهما «الطلاب والدرجات»:
  //   studentsQuery = نفس استعلام GET /courses/:id/students (تقييم v26 + حضور الدروس)
  //   gradesQuery   = نفس استعلام GET /courses/:id/grades  (كشف v23 + أفضل محاولات v39)
  // استعلام على courseIds وهمية يعيد فراغاً لكنه يمارس نفس الأعمدة/الربط —
  // فأي جدول/عمود ناقص يظهر هنا مع رسالته دون حاجة لسجلات Vercel.
  try {
    await prisma.enrollment.findFirst({
      include: {
        student: { select: { id: true, username: true, email: true, nameAr: true, nameEn: true, color: true } },
        lessonProgress: { select: { lessonId: true, completed: true, completedAt: true } },
      },
    });
    await prisma.gradeColumn.findMany({ take: 1, orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] });
    await prisma.gradeEntry.findMany({
      where: { column: { courseId: '__health_probe__' } },
      select: { studentId: true, columnId: true, score: true, note: true, updatedAt: true },
    });
    await prisma.testAttempt.findMany({
      where: { test: { courseId: '__health_probe__' }, status: { in: ['submitted', 'graded'] } },
      select: { studentId: true, testId: true, percentage: true, submittedAt: true, gradedAt: true },
    });
    health.studentsGradesQuery = true;
  } catch (e) {
    health.studentsGradesQuery = false;
    health.studentsGradesError = String(e?.message || e).split('\n').slice(0, 2).join(' ').slice(0, 220);
  }
  return res.json(health);
});

// ---- Portal state raft (internal API — يستدعيه PHP بعد كل تغيير) ----
// الحماية: توقيع HMAC بسر الجسر المشترك — لا يصلح له سوى ما يقرأ الملفات
setPortalWriteHook(() => {
  // كتابة من جهة المنصة (معالج الإعداد/تغيير كلمة المالك) → سجّل فوراً
  import('./utils/portalRaft.js')
    .then(({ backupPortalState }) => backupPortalState(prisma))
    .catch((e) => console.error('raft backup failed (non-fatal):', e?.message || e));
});
app.use('/api/internal', portalStateRouter(prisma));

// ---- Swagger API Documentation ----
app.use('/api/docs', swaggerRoutes);

// ---- API routes ----
// Auth routes — credential endpoints (login/register/forgot/reset) apply
// their own per-username credentialLimiter inside routes/auth.js. A blanket
// limiter here would also throttle /auth/me + /auth/refresh, which run on
// every app load behind a shared proxy IP → platform-wide 429 lockouts.
app.use('/api/auth', authRoutes);
app.use('/api/setup', setupRoutes);
app.use('/api/users', userRoutes);
app.use('/api/courses', courseRoutes);
app.use('/api/courses/:courseId/lessons', lessonRoutes);
app.use('/api/courses/:courseId/materials', materialRoutes);
// v23 — كشف الدرجات: عرض/تعديل/أعمدة أنشطة/تصدير أكسل + نتائج الطالب (/me)
app.use('/api/courses/:courseId/grades', gradeRoutes);
// v32 — بنك أسئلة المقرر (رفع/ملخص/مسح) — قبل مسار /api/courses العام ليس له تداخل
// (المسارات هنا أشمل: /courses/:courseId/question-bank/*)
app.use('/api', courseBankRoutes);
app.use('/api/courses/:courseId/reviews', reviewRoutes);
app.use('/api/uploads', uploadRoutes);
app.use('/api/enrollments', enrollmentRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/live', liveRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/admin/payment-gateways', paymentRoutes);
// v61 — أكواد الوصول: الأدمن يولّدها لكل طالب والطالب يستبدلها لفتح المقررات المدفوعة
app.use('/api/access-codes', accessCodeRoutes);
// v106 — المحرك المالي: مسارات المالك/المدرس + المجدول المحمي بـ CRON_SECRET
app.use('/api/finance', financeRoutes);
app.use('/api/finance', adminFinanceRoutes); // v108 — نسبة/محفظة/صرف الأدمن
// v122 — جسر الرسائل (SMS Bridge): ingest/heartbeat بتوكن جهاز + إدارة الأجهزة والسجل للمالك
app.use('/api/sms-bridge', smsBridgeRoutes);
app.use('/api/internal/cron', financeCronRouter);
// Question bank, Excel import, Certificates
app.use('/api', extrasRoutes);
// Tests / exams / grading
app.use('/api', testRoutes);
// v46 — أرشفة الاختبارات على Google Drive
app.use('/api/archive', archiveRoutes);

// ---- 404 ----
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// ---- Error handler ----
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err);
  if (err.message?.includes('CORS')) return res.status(403).json({ error: 'Origin not allowed' });
  if (err.message?.includes('File type')) return res.status(400).json({ error: err.message });
  if (err.message?.includes('rate limit')) return res.status(429).json({ error: 'Rate limit exceeded' });
  // v4.6.1 — الأخطاء العابرة (مثل فشل قراءة المستخدم في attachUser) تحمل
  // statusCode خاصاً (503) بدل 500 العام — العميل يعامل 5xx كعطل مؤقت
  // ولا يمسح الجلسة، ويعيد المحاولة تلقائياً.
  if (err.statusCode) {
    // v63 — ترويسة Retry-After: العميل يعيد المحاولة تلقائياً بعد هذه المهلة
    if (err.statusCode === 503) res.setHeader('Retry-After', '3');
    return res.status(err.statusCode).json({ error: err.publicMessage || 'Temporary server error — please retry' });
  }
  return res.status(500).json({ error: 'Internal server error' });
});

// ---- Start server ----
// على Vercel (Serverless) لا يُستمع على منفذ ولا يُنشأ Socket.io —
// الدالة api/index.js تستدعي app مباشرة (Express هو معالج الطلبات نفسه)
// وتشغّل التهيئة مرة واحدة لكل نسخة lambda باردة.
export async function start() {
  try {
    const { bootstrap } = await import('./bootstrap.js');
    await bootstrap();
  } catch (e) {
    console.error('Bootstrap failed (non-fatal):', e?.message || e);
  }

  const server = app.listen(config.port, () => {
    console.log(`\n┌─────────────────────────────────────────────┐`);
    console.log(`│  Knowledge Academy API v4.0                  │`);
    console.log(`│  Listening on http://localhost:${config.port}        │`);
    console.log(`│  Environment: ${config.nodeEnv.padEnd(27)}    │`);
    console.log(`│  Database: ${config.databaseUrl.padEnd(31)}    │`);
    console.log(`│  Swagger: http://localhost:${config.port}/api/docs    │`);
    console.log(`│  Rate Limit: Enabled (100 req/15min)         │`);
    console.log(`│  WebSockets: Enabled                         │`);
    console.log(`└─────────────────────────────────────────────┘\n`);
  });

  // ---- Socket.io for real-time features ----
  const io = new SocketServer(server, {
    cors: {
      origin: config.cors.origins,
      credentials: true,
    },
  });

  // Socket.io connection handler
  io.on('connection', (socket) => {
    console.log(`🔌 Socket connected: ${socket.id}`);

    // Join course room
    socket.on('join-course', (courseId) => {
      socket.join(`course-${courseId}`);
      console.log(`📋 Socket ${socket.id} joined course-${courseId}`);
    });

    // Join live session room
    socket.on('join-live', (sessionId) => {
      socket.join(`live-${sessionId}`);
      console.log(`📡 Socket ${socket.id} joined live-${sessionId}`);
    });

    // Live chat message
    socket.on('chat-message', (data) => {
      socket.to(`live-${data.sessionId}`).emit('chat-message', data);
    });

    // Test notification
    socket.on('test-notification', (data) => {
      socket.to(`course-${data.courseId}`).emit('test-notification', data);
    });

    // Disconnect
    socket.on('disconnect', () => {
      console.log(`🔌 Socket disconnected: ${socket.id}`);
    });
  });

  // Make io accessible to routes
  app.set('io', io);

  // ---- Graceful shutdown ----
  process.on('SIGTERM', () => {
    console.log('SIGTERM received — closing server...');
    server.close(() => process.exit(0));
  });
  process.on('SIGINT', () => {
    console.log('\nSIGINT received — closing server...');
    server.close(() => process.exit(0));
  });
}

// ---- Crash protection ----
process.on('unhandledRejection', (reason, promise) => {
  console.error('⚠️  Unhandled promise rejection:');
  console.error(reason);
});
process.on('uncaughtException', (err) => {
  console.error('⚠️  Uncaught exception:');
  console.error(err);
});

// التشغيل المباشر فقط (node src/index.js / nodemon) — على Vercel
// المتغير VERCEL=1 تلقائياً والدالة تستدعي app دون listen
if (process.env.VERCEL !== '1') {
  start();
}

export default app;
