/**
 * v46 — أرشفة الاختبارات على Google Drive (خارج قاعدة البيانات تماماً)
 *
 * الطلب: «عايز فورم أسئلة الاختبارات وإجابات الطلاب ونتيجة الاختبارات يتم
 * تخزينهم على جوجل درايف بحيث قاعدة البيانات لا تستهلك منها مساحة كبيرة».
 *
 * آلية العمل (مرحلتان، كل خطوة آمنة للتراجع):
 *   1) لقطة (Snapshot) — تُلتقط تلقائياً بعد كل تسليم/تصحيح محاولة ويُرفع ملف
 *      JSON كامل إلى مجلد Google Drive: نسخة الأسئلة كما رأاها الطالب حرفياً +
 *      كل إجاباته + ملفاته المرفوعة (روابط Cloudinary) + الدرجة والنسبة.
 *      قاعدة البيانات لا تُمسّ إطلاقاً في هذه المرحلة — الصفر من المخاطرة.
 *   2) تفريغ (Clean) — زر يدوي من المعلم: يُمسح صفوف Answer من قاعدة البيانات
 *      للمحاولات التي تؤكد وجود لقطة لها على Drive فقط، وتُعلَّم answersArchived.
 *      أي عرض/تصحيح/تصدير لاحق يجلب الإجابات من Drive شفافاً (read-through)
 *      بلا أي فرق في الواجهة، وزر «استعادة» يعيد الصفوف للقاعدة متى شئت.
 *
 * ما يبقى في قاعدة البيانات (صغير ثابت): صف المحاولة نفسه (الدرجة/الحالة/الأنتي-شيت)
 * وبنك أسئلة الاختبار الحي — والذي يُحفظ نسخته الكاملة داخل كل لقطة على Drive.
 *
 * الحساب: حساب خدمة Google (Service Account) — بلا تفاعل مستخدم وبلا مكتبات
 * خارجية: JWT RS256 بـ node:crypto ثم تبديله بـ access token من oauth2 ثم
 * REST API للدرايف (multipart upload + alt=media). مفاتيح البيئة:
 *   GOOGLE_SERVICE_ACCOUNT_EMAIL   بريد حساب الخدمة (…@…iam.gserviceaccount.com)
 *   GOOGLE_PRIVATE_KEY             المفتاح الخاص (يقبل \n مهرّبة من Vercel)
 *   GOOGLE_DRIVE_FOLDER_ID         معرّف المجلد الذي شاركته مع حساب الخدمة (محرر)
 * اختيارية للفحص فقط:
 *   GOOGLE_DRIVE_API_BASE          افتراضي https://www.googleapis.com
 *   GOOGLE_OAUTH_TOKEN_URL         افتراضي https://oauth2.googleapis.com/token
 *
 * بلا المفاتيح الثلاثة ← كل شيء معطّل بلطف (enabled:false) والمنصة تعمل كما هي
 * بالضبط — لا فشل ولا انهيار ولا تأخير (نفس فلسفة v35 مع Cloudinary).
 */

import crypto from 'node:crypto';
import prisma from './prisma.js';

const API_BASE = (process.env.GOOGLE_DRIVE_API_BASE || 'https://www.googleapis.com').replace(/\/+$/, '');
const TOKEN_URL = process.env.GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/drive';

const FETCH_TIMEOUT_MS = 15 * 1000;

/** هل الأرشفة على Drive مهيأة؟ (المفاتيح الثلاثة موجودة) */
export function driveArchiveReady() {
  return !!(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL
    && process.env.GOOGLE_PRIVATE_KEY
    && process.env.GOOGLE_DRIVE_FOLDER_ID);
}

function privateKeyRaw() {
  // Vercel يخزن المفتاح غالباً بأسطر مهرّبة \n — نطبّع، وننزع اقتباسات محتملة
  let k = String(process.env.GOOGLE_PRIVATE_KEY || '').trim();
  if ((k.startsWith('"') && k.endsWith('"')) || (k.startsWith("'") && k.endsWith("'"))) {
    k = k.slice(1, -1);
  }
  return k.replace(/\\n/g, '\n');
}

function base64url(buf) {
  return Buffer.from(buf).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * بناء JWT حساب الخدمة (RS256) — مُصدَّر للفحص الوحدوي بدون شبكة:
 * نوقّع بمفتاح مولَّد محلياً ونُتحقق بنظيره العام.
 */
export function _buildJwt({ email, privateKey, iat = null, exp = null } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64url(JSON.stringify({
    iss: email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: iat ?? now,
    exp: exp ?? (now + 3600),
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  signer.end();
  const sig = base64url(signer.sign(privateKey));
  return `${header}.${claim}.${sig}`;
}

// ---- رمز الوصول (كاش لكل مثيل — serverless يبدأ بارد فلا مشكلة) ----
let tokenCache = { token: null, exp: 0 };

async function fetchWithTimeout(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

async function getAccessToken({ fresh = false } = {}) {
  if (!fresh && tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
  const jwt = _buildJwt({ email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL, privateKey: privateKeyRaw() });
  const res = await fetchWithTimeout(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw Object.assign(new Error(`Drive token exchange failed (${res.status})`), {
      code: 'DRIVE_UNAVAILABLE', detail: txt.slice(0, 200),
    });
  }
  const data = await res.json();
  if (!data?.access_token) {
    throw Object.assign(new Error('Drive token exchange returned no access_token'), { code: 'DRIVE_UNAVAILABLE' });
  }
  tokenCache = { token: data.access_token, exp: Date.now() + (Number(data.expires_in) || 3600) * 1000 - 120 * 1000 };
  return tokenCache.token;
}

function driveError(res, txt) {
  return Object.assign(
    new Error(`Drive API error (${res.status}): ${String(txt || '').slice(0, 160)}`),
    { code: 'DRIVE_UNAVAILABLE' },
  );
}

/** رفع ملف JSON جديد إلى مجلد الأرشفة (multipart) → يعيد fileId */
export async function uploadJson(fileName, obj) {
  const token = await getAccessToken();
  const boundary = 'ka-v46-archive-' + crypto.randomBytes(12).toString('hex');
  const metadata = {
    name: String(fileName).slice(0, 200),
    parents: [process.env.GOOGLE_DRIVE_FOLDER_ID],
    mimeType: 'application/json',
  };
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Type: application/json\r\n\r\n`),
    Buffer.from(JSON.stringify(obj)),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await fetchWithTimeout(
    `${API_BASE}/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );
  const txt = await res.text().catch(() => '');
  if (!res.ok) throw driveError(res, txt);
  const data = JSON.parse(txt || '{}');
  if (!data?.id) throw Object.assign(new Error('Drive upload returned no fileId'), { code: 'DRIVE_UNAVAILABLE' });
  return data.id;
}

/** تحديث محتوى ملف موجود بنفس المعرف (إعادة لقطة بعد تصحيح مثلاً) */
export async function updateJson(fileId, obj) {
  const token = await getAccessToken();
  const res = await fetchWithTimeout(
    `${API_BASE}/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&supportsAllDrives=true`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(obj),
    },
  );
  if (!res.ok) throw driveError(res, await res.text().catch(() => ''));
  return fileId;
}

/** قراءة ملف JSON من Drive بمعرفه */
export async function readJson(fileId) {
  const token = await getAccessToken();
  const res = await fetchWithTimeout(
    `${API_BASE}/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw driveError(res, await res.text().catch(() => ''));
  const txt = await res.text();
  try {
    return JSON.parse(txt);
  } catch {
    throw Object.assign(new Error('Archive file is not valid JSON'), { code: 'DRIVE_CORRUPT' });
  }
}

// ============================================================================
// بناء محتوى اللقطة — نفس حقول صفوف Prisma حرفياً حتى تكون الاستعادة مطابقة
// ============================================================================

const ARCHIVE_KIND = 'ka-attempt-archive';
const ARCHIVE_VERSION = 1;

/**
 * بناء لقطة محاولة كاملة: الأسئلة (بنسختها الخام كما في القاعدة) + الإجابات
 * + بيانات الطالب والاختبار والدرجات. يرمي {code:'NO_ATTEMPT'} إن لم توجد.
 */
export async function buildAttemptArchivePayload(attemptId) {
  const attempt = await prisma.testAttempt.findUnique({
    where: { id: attemptId },
    include: {
      answers: true,
      student: { select: { id: true, username: true, email: true, nameAr: true, nameEn: true } },
      test: {
        select: {
          id: true, titleAr: true, titleEn: true, courseId: true,
          lessonId: true, durationMin: true, passingScore: true, status: true,
          course: { select: { id: true, titleAr: true, titleEn: true } },
        },
      },
    },
  });
  if (!attempt) throw Object.assign(new Error('Attempt not found'), { code: 'NO_ATTEMPT' });

  // نسخة الأسئلة المعروضة لهذه المحاولة (من ترتيبها الثابت إن وُجد — b19)
  let questions = [];
  try {
    const qids = attempt.questionOrder ? JSON.parse(attempt.questionOrder) : null;
    if (Array.isArray(qids) && qids.length) {
      const rows = await prisma.question.findMany({ where: { testId: attempt.testId } });
      const byId = new Map(rows.map(q => [q.id, q]));
      questions = qids.map(id => byId.get(id)).filter(Boolean);
      const missing = rows.filter(q => !qids.includes(q.id));
      if (missing.length) questions = questions.concat(missing);
    }
  } catch { /* ترتيب تالف → كل أسئلة الاختبار */ }
  if (!questions.length) {
    questions = await prisma.question.findMany({ where: { testId: attempt.testId } });
  }

  const payload = {
    kind: ARCHIVE_KIND,
    version: ARCHIVE_VERSION,
    archivedAt: new Date().toISOString(),
    test: attempt.test,
    student: attempt.student,
    attempt: {
      id: attempt.id,
      testId: attempt.testId,
      studentId: attempt.studentId,
      status: attempt.status,
      startedAt: attempt.startedAt,
      submittedAt: attempt.submittedAt,
      gradedAt: attempt.gradedAt,
      gradedBy: attempt.gradedBy,
      score: attempt.score,
      maxScore: attempt.maxScore,
      percentage: attempt.percentage,
      passed: attempt.passed,
      feedbackAr: attempt.feedbackAr,
      feedbackEn: attempt.feedbackEn,
      tabSwitchCount: attempt.tabSwitchCount,
      copyBlockedCount: attempt.copyBlockedCount,
      fullscreenExitCount: attempt.fullscreenExitCount,
      cheatingEvents: attempt.cheatingEvents,
      autoSubmitted: attempt.autoSubmitted,
      questionOrder: attempt.questionOrder,
      optionOrders: attempt.optionOrders,
    },
    // الأسئلة بنسختها الخام (options/correctAnswer نص JSON كما في القاعدة)
    questions: questions.map(q => ({
      id: q.id, type: q.type, textAr: q.textAr, textEn: q.textEn,
      hintAr: q.hintAr, hintEn: q.hintEn, points: q.points, order: q.order,
      options: q.options, imageUrl: q.imageUrl, difficulty: q.difficulty,
      correctAnswer: q.correctAnswer, createdAt: q.createdAt, updatedAt: q.updatedAt,
    })),
    // الإجابات بنسختها الخام (response نص JSON كما في القاعدة)
    answers: attempt.answers.map(a => ({
      id: a.id, questionId: a.questionId, response: a.response,
      fileUrl: a.fileUrl, fileName: a.fileName,
      isCorrect: a.isCorrect, pointsAwarded: a.pointsAwarded,
      teacherComment: a.teacherComment, createdAt: a.createdAt, updatedAt: a.updatedAt,
    })),
  };
  return payload;
}

/** اسم ملف لقطة المحاولة على Drive */
function attemptFileName(attemptId) {
  return `attempt-${String(attemptId).replace(/[^a-zA-Z0-9_-]/g, '').slice(-40)}.json`;
}

/**
 * التقاط/تحديث لقطة محاولة واحدة على Drive.
 *  - إن كانت للمحاولة لقطة سابقة (archiveFileId) يُحدَّث نفس الملف.
 *  - background=true → fire-and-forget بلا رمي (للنداءات التلقائية).
 * يعيد { ok, fileId, updated }
 */
export async function snapshotAttemptById(attemptId, { background = false } = {}) {
  const run = async () => {
    if (!driveArchiveReady()) {
      throw Object.assign(new Error('Drive archive is not configured'), { code: 'DRIVE_NOT_CONFIGURED' });
    }
    const attempt = await prisma.testAttempt.findUnique({
      where: { id: attemptId },
      select: { id: true, status: true, archiveFileId: true },
    });
    if (!attempt) throw Object.assign(new Error('Attempt not found'), { code: 'NO_ATTEMPT' });
    if (attempt.status === 'in_progress') {
      return { ok: false, skipped: 'in_progress', fileId: attempt.archiveFileId || null };
    }
    const payload = await buildAttemptArchivePayload(attemptId);
    let fileId = attempt.archiveFileId;
    const updated = !!fileId;
    if (fileId) {
      try {
        await updateJson(fileId, payload);
      } catch {
        // الملف حُذف من الدرايف يدوياً؟ نرفع نسخة جديدة بدل الفشل
        fileId = await uploadJson(attemptFileName(attemptId), payload);
      }
    } else {
      fileId = await uploadJson(attemptFileName(attemptId), payload);
    }
    await prisma.testAttempt.update({
      where: { id: attemptId },
      data: { archiveFileId: fileId, archivedAt: new Date() },
    });
    return { ok: true, fileId, updated };
  };
  if (!background) return run();
  // مسار fire-and-forget — أي خطأ يُطبع فقط ولا يمسّ استجابة الطالب إطلاقاً
  setImmediate(() => {
    run()
      .then((r) => {
        if (r?.ok) console.log(`📁 v46 attempt archived on Drive: ${attemptId} → ${r.fileId}${r.updated ? ' (updated)' : ''}`);
        else if (r?.skipped) console.log(`📁 v46 snapshot skipped (${r.skipped}): ${attemptId}`);
      })
      .catch((err) => console.warn(`v46 snapshot skipped (${attemptId}):`, err?.code || err?.message));
  });
  return { ok: false, background: true };
}

/** لقطة ملخص الاختبار: كل أسئلته + فهرس محاولاته بدرجاته — ملف واحد للاختبار */
export async function snapshotTestSummary(testId) {
  const test = await prisma.test.findUnique({
    where: { id: testId },
    include: {
      questions: { orderBy: { order: 'asc' } },
      attempts: {
        include: {
          student: { select: { id: true, username: true, email: true, nameAr: true, nameEn: true } },
        },
      },
    },
  });
  if (!test) throw Object.assign(new Error('Test not found'), { code: 'NO_TEST' });

  const payload = {
    kind: 'ka-test-summary',
    version: ARCHIVE_VERSION,
    archivedAt: new Date().toISOString(),
    test: {
      id: test.id, titleAr: test.titleAr, titleEn: test.titleEn,
      descAr: test.descAr, descEn: test.descEn, courseId: test.courseId,
      lessonId: test.lessonId, durationMin: test.durationMin,
      passingScore: test.passingScore, status: test.status,
      createdAt: test.createdAt,
    },
    questions: test.questions.map(q => ({
      id: q.id, type: q.type, textAr: q.textAr, textEn: q.textEn,
      hintAr: q.hintAr, hintEn: q.hintEn, points: q.points, order: q.order,
      options: q.options, correctAnswer: q.correctAnswer, difficulty: q.difficulty,
    })),
    results: test.attempts.map(a => ({
      attemptId: a.id,
      student: a.student,
      status: a.status,
      score: a.score, maxScore: a.maxScore,
      percentage: a.percentage, passed: a.passed,
      startedAt: a.startedAt, submittedAt: a.submittedAt, gradedAt: a.gradedAt,
      archiveFileId: a.archiveFileId || null,
      answersArchived: !!a.answersArchived,
    })),
  };

  if (!driveArchiveReady()) {
    throw Object.assign(new Error('Drive archive is not configured'), { code: 'DRIVE_NOT_CONFIGURED' });
  }
  const fileId = await uploadJson(`test-${String(testId).replace(/[^a-zA-Z0-9_-]/g, '').slice(-40)}-summary.json`, payload);
  return { fileId, attempts: test.attempts.length, questions: test.questions.length };
}

/**
 * استعادة صفوف الإجابة من لقطة Drive إلى قاعدة البيانات (زر «استعادة»
 * وأيضاً قبل التصحيح اليدوي لمحاولة مفرّغة). يعيد عدد الصفوف المستعادة.
 */
export async function restoreAttemptAnswersById(attemptId) {
  const attempt = await prisma.testAttempt.findUnique({
    where: { id: attemptId },
    select: { id: true, archiveFileId: true, answersArchived: true },
  });
  if (!attempt) throw Object.assign(new Error('Attempt not found'), { code: 'NO_ATTEMPT' });
  if (!attempt.archiveFileId) {
    throw Object.assign(new Error('Attempt has no archive on Drive'), { code: 'NO_ARCHIVE' });
  }
  const payload = await readJson(attempt.archiveFileId);
  if (payload?.kind !== ARCHIVE_KIND || !Array.isArray(payload.answers)) {
    throw Object.assign(new Error('Archive payload is not an attempt archive'), { code: 'DRIVE_CORRUPT' });
  }
  const rows = payload.answers.map(a => ({
    attemptId,
    questionId: a.questionId,
    response: a.response ?? null,
    fileUrl: a.fileUrl ?? null,
    fileName: a.fileName ?? null,
    isCorrect: a.isCorrect ?? null,
    pointsAwarded: a.pointsAwarded ?? 0,
    teacherComment: a.teacherComment ?? null,
  }));
  // معاملة تفاعلية: تفريغ أي بقايا ثم إعادة الصفوف كما هي في اللقطة.
  // (skipDuplicates غير مدعوم داخل معاملة دفعية على sqlite — والمسار لا يحتاجه:
  //  deleteMany قبله يضمن عدم تكرار (attemptId, questionId))
  await prisma.$transaction(async (tx) => {
    await tx.answer.deleteMany({ where: { attemptId } });
    await tx.answer.createMany({ data: rows });
    await tx.testAttempt.update({
      where: { id: attemptId },
      data: { answersArchived: false, archivedAt: null },
    });
  });
  return { restored: rows.length };
}

/** تفريغ صفوف إجابة محاولة مؤرشفة (المرحلة الثانية) — يتطلب لقطة على Drive */
export async function cleanAttemptAnswers(attemptId) {
  const attempt = await prisma.testAttempt.findUnique({
    where: { id: attemptId },
    select: { id: true, archiveFileId: true, answersArchived: true, status: true },
  });
  if (!attempt) throw Object.assign(new Error('Attempt not found'), { code: 'NO_ATTEMPT' });
  if (!attempt.archiveFileId) {
    throw Object.assign(new Error('No Drive snapshot for this attempt'), { code: 'NO_ARCHIVE' });
  }
  if (attempt.status === 'in_progress') {
    return { cleaned: false, reason: 'in_progress' };
  }
  if (attempt.answersArchived) return { cleaned: false, reason: 'already_clean' };
  const r = await prisma.answer.deleteMany({ where: { attemptId } });
  await prisma.testAttempt.update({
    where: { id: attemptId },
    data: { answersArchived: true, archivedAt: attempt.archivedAt || new Date() },
  });
  return { cleaned: true, deletedAnswerRows: r.count };
}

/**
 * إلحاق إجابات محاولة مفرّغة من لقطة Drive (read-through شفاف):
 * يعيد كائن المحاولة نفسه ب answers + question خام — جاهز لـ serializeAttempt.
 */
export async function attachArchivedAnswers(attempt) {
  if (!attempt?.archiveFileId) {
    throw Object.assign(new Error('Attempt has no archive on Drive'), { code: 'NO_ARCHIVE' });
  }
  const payload = await readJson(attempt.archiveFileId);
  if (payload?.kind !== ARCHIVE_KIND || !Array.isArray(payload.answers)) {
    throw Object.assign(new Error('Archive payload is not an attempt archive'), { code: 'DRIVE_CORRUPT' });
  }
  const qById = new Map((payload.questions || []).map(q => [q.id, q]));
  const answers = payload.answers
    .map(a => ({ ...a, question: qById.get(a.questionId) || null }));
  return { ...attempt, answers, __fromArchive: true };
}

/** إحصاءات الحالة للوحة المعلم — داخل نطاق الاختبارات المسموحة */
export async function archiveStatus(whereTest = null) {
  const tw = whereTest || {};
  const [attemptsTotal, attemptsSnapshotted, answersArchived] = await Promise.all([
    prisma.testAttempt.count({ where: { ...tw, status: { not: 'in_progress' } } }),
    prisma.testAttempt.count({ where: { ...tw, archiveFileId: { not: null } } }),
    prisma.testAttempt.count({ where: { ...tw, answersArchived: true } }),
  ]);
  let answerRows = 0;
  try {
    const answerWhere = whereTest ? { attempt: { ...tw } } : {};
    answerRows = await prisma.answer.count({ where: answerWhere });
  } catch { answerRows = 0; }
  let answerTableBytes = null;
  try {
    const r = await prisma.$queryRawUnsafe(`SELECT pg_total_relation_size('"Answer"') AS s`);
    answerTableBytes = Number(r?.[0]?.s) || null;
  } catch { answerTableBytes = null; } // sqlite محلياً — بلا قياس
  return {
    enabled: driveArchiveReady(),
    attemptsTotal,
    attemptsSnapshotted,
    answersArchived,
    answerRows,
    answerTableBytes,
  };
}

// ============================================================================
// v86 — سلة المحذوفات: مجلد فرعي للقطات + رفع إلى مجلد محدد
// نقطة الأرشفة 3 (طلب المالك: «ويكون التخزين على جوجل درايف»): قبل الحذف
// النهائي لطالب تُرفع لقطة JSON كاملة لبياناته إلى مجلد فرعي باسم ثابت
// «حسابات-محذوفة» تحت مجلد الأرشفة المُعد مسبقاً (GOOGLE_DRIVE_FOLDER_ID)،
// ويُحفظ معرف الملف في القاعدة (User.trashSnapshotFileId) لتنزيله لاحقاً
// من نافذة السلة. كل الدوال هنا لطيفة بلا مفاتيح Drive — أعلى طبقة
// (userTrash.js) تتحقق بـ driveArchiveReady() ولا تفشل أبداً بسببها.
// ============================================================================

/** كاش معرف المجلد الفرعي لكل مثيل (serverless بارد فلا مشكلة) */
let trashFolderCache = { id: null, at: 0 };
const TRASH_SUBFOLDER_NAME = 'حسابات-محذوفة-user-trash';

/** رفع ملف JSON إلى مجلد Drive محدد بمعرفه (تعميم uploadJson) → fileId */
export async function uploadJsonToFolder(fileName, obj, folderId) {
  const token = await getAccessToken();
  const boundary = 'ka-v46-archive-' + crypto.randomBytes(12).toString('hex');
  const metadata = {
    name: String(fileName).slice(0, 200),
    parents: [folderId],
    mimeType: 'application/json',
  };
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Type: application/json\r\n\r\n`),
    Buffer.from(JSON.stringify(obj)),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await fetchWithTimeout(
    `${API_BASE}/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );
  const txt = await res.text().catch(() => '');
  if (!res.ok) throw driveError(res, txt);
  const data = JSON.parse(txt || '{}');
  if (!data?.id) throw Object.assign(new Error('Drive upload returned no fileId'), { code: 'DRIVE_UNAVAILABLE' });
  return data.id;
}

/** إيجاد أو إنشاء المجلد الفرعي للقطات تحت مجلد الأرشفة (كاش 10 دقائق) */
export async function ensureTrashSubfolder() {
  if (trashFolderCache.id && Date.now() - trashFolderCache.at < 10 * 60 * 1000) return trashFolderCache.id;
  const token = await getAccessToken();
  const parentId = process.env.GOOGLE_DRIVE_FOLDER_ID;
  const q = `name = '${TRASH_SUBFOLDER_NAME.replace(/'/g, "\\'")}' and '${parentId}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`;
  const listRes = await fetchWithTimeout(
    `${API_BASE}/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (listRes.ok) {
    const data = JSON.parse(await listRes.text().catch(() => '{}') || '{}');
    const found = data?.files?.[0]?.id;
    if (found) {
      trashFolderCache = { id: found, at: Date.now() };
      return found;
    }
  }
  // غير موجود → إنشاء
  const createRes = await fetchWithTimeout(
    `${API_BASE}/drive/v3/files?supportsAllDrives=true&fields=id,name`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: TRASH_SUBFOLDER_NAME,
        parents: [parentId],
        mimeType: 'application/vnd.google-apps.folder',
      }),
    },
  );
  if (!createRes.ok) throw driveError(createRes, await createRes.text().catch(() => ''));
  const created = JSON.parse(await createRes.text().catch(() => '{}') || '{}');
  if (!created?.id) throw Object.assign(new Error('Drive subfolder create returned no id'), { code: 'DRIVE_UNAVAILABLE' });
  trashFolderCache = { id: created.id, at: Date.now() };
  return created.id;
}

// v99 — المجلد الفرعي لقطات أرشيف المقررات (أشقّاء مجلد «حسابات-محذوفة»)
const COURSE_TRASH_SUBFOLDER_NAME = 'مقررات-محذوفة-course-trash';
let courseTrashFolderCache = { id: null, at: 0 };

/** إيجاد أو إنشاء مجلد «مقررات-محذوفة» تحت مجلد الأرشفة (كاش 10 دقائق) */
export async function ensureCourseTrashSubfolder() {
  if (courseTrashFolderCache.id && Date.now() - courseTrashFolderCache.at < 10 * 60 * 1000) return courseTrashFolderCache.id;
  const token = await getAccessToken();
  const parentId = process.env.GOOGLE_DRIVE_FOLDER_ID;
  const q = `name = '${COURSE_TRASH_SUBFOLDER_NAME.replace(/'/g, "\\'")}' and '${parentId}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`;
  const listRes = await fetchWithTimeout(
    `${API_BASE}/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (listRes.ok) {
    const data = JSON.parse(await listRes.text().catch(() => '{}') || '{}');
    const found = data?.files?.[0]?.id;
    if (found) {
      courseTrashFolderCache = { id: found, at: Date.now() };
      return found;
    }
  }
  const createRes = await fetchWithTimeout(
    `${API_BASE}/drive/v3/files?supportsAllDrives=true&fields=id,name`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: COURSE_TRASH_SUBFOLDER_NAME,
        parents: [parentId],
        mimeType: 'application/vnd.google-apps.folder',
      }),
    },
  );
  if (!createRes.ok) throw driveError(createRes, await createRes.text().catch(() => ''));
  const created = JSON.parse(await createRes.text().catch(() => '{}') || '{}');
  if (!created?.id) throw Object.assign(new Error('Drive subfolder create returned no id'), { code: 'DRIVE_UNAVAILABLE' });
  courseTrashFolderCache = { id: created.id, at: Date.now() };
  return created.id;
}
