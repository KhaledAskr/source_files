import { Router } from 'express';
import path from 'node:path';
import prisma from '../utils/prisma.js';
import {
  requireAuth, requireRole, courseScopeFor,
  requireTeacherPermission, // v93 — صلاحيات المدرس (مجموعات مهام)
  requireStaffPerm, // v95 — حرس مزدوج (معلم/أدمن) لبنك الصلاحيات
} from '../middleware/auth.js';
import { isCourseStaff } from '../utils/courseAccess.js';
// v122.1 — إغلاق ثغرة الدخول الحر: الاختبارات كانت تفتح بالتسجيل وحده،
// فيخوض غير الدافع اختبارات المقرر المدفوع (وأسئلتها) رغم قفل الدروس.
import { paidAccessState, isPaidCourse } from '../utils/access.js';
import { maybeIssueCertificate, parseExcelRows } from './extras.js';
// b21 — رفع ملف اختبار (نموذج Excel/CSV) ينشئ الاختبار مباشرة
import * as XLSX from 'xlsx';
// v29 — uploadAnswer: رفع ملف إجابة الطالب للسؤال المقالي (docx/pdf/صور/أرشيف...)
import { uploadMemory, uploadAnswer } from '../middleware/upload.js';
// b19 — الشلال الخادمي الموحّد (مواد b18 + اختبارات الدروس b19)
import { completeQuizForStudent } from '../utils/lessonCascade.js';
// v33 — محرك السحب المشترك (نقل حرفي من هنا إلى utils/bankPick.js — نفس السلوك)
import { shuffled, parseDifficultyPercent, selectByDifficulty, pickFromBankPool } from '../utils/bankPick.js';
// v35 — الحمالعة الموحدة لبنك المقرر (ملف خارجي Drive/سحابي + كاش، أو القاعدة القديمة)
import { getBankPool } from '../utils/bankSource.js';
// v35 — ملف نتائج الاختبار على التخزين السحابي (توليد + رفع + نشر تلقائي مخنوق)
import { publishTestResults, autoPublishResults, cloudReady } from '../utils/resultsExport.js';
// v67 — تصدير نتائج جميع الاختبارات مرتبة حسب الاختبار وتاريخه (بناء المصنف)
import { buildAllResultsWorkbook } from '../utils/allResultsExport.js';
// v46 — أرشفة الاختبارات على Google Drive (لقطة تلقائية + استعادة شفافة)
import {
  snapshotAttemptById, attachArchivedAnswers, restoreAttemptAnswersById,
} from '../utils/driveArchive.js';

const router = Router();

// ============================================================================
// v74 — مرونة الانقطاع (Resilient attempts)
// ============================================================================
// بلاغ المالك: «المنصة بتخرج الطلاب وبتفصل منهم بسرعة بمجرد تركها أو انقطاع
// النت … المطلوب يكون فيه مرونة وعندما يفصل النت أو انقطاع الاتصال مع
// السيرفر أو قاعدة البيانات يتم العودة من حيث انتهي الطالب ويكمل باقي الوقت»
//
// ثلاثة أعمدة للعلاج:
//   1) حفظ تلقائي: POST /tests/:id/save يكتب الإجابات فوراً على المحاولة
//      الجارية (upsert) — تحديث الصفحة أو قطع الشبكة لا يمسح شيئاً.
//   2) وقت عادل: كل فجوة بين نبضين أطول من مهلة السماح تُعوَّض للطالب
//      (extraTimeSec) فلا يأكل الانقطاع من مدته — المؤقت يستأنف من حيث
//      كان كأن الزمن لم يمسّ فترة القطع.
//   3) استئناف مرن: المحاولة الجارية تُستأنف حتى لو تجاوز نافذة الاختبار
//      (endTime) — بينما بدء محاولة جديدة يبقى ممنوعاً بعد انتهاء النافذة.
//
// سقوف الحماية من إساءة الاستخدام (موثقة في بيان الإصدار):
//   - مهلة سماح 30 ثانية: هزات الشبكة العابرة أقل منها لا تعويض لها (ولا تحتاج).
//   - سقف 45 دقيقة لكل فجوة انقطاع واحدة.
//   - السقف الإجمالي للتعويض = مدة الاختبار نفسها (لا تضاعيف).
//   - عدّاد تبديل التبويب وقياسات منع الغش تعمل كما هي على العميل —
//     والتعويض يُسجَّل في الأحداث (offline_gap) فبقى مرئياً للطاقم.

// مهلة السماح بالثواني: فجوة أقل منها لا تُعوَّض (هزات شبكة عادية)
export const DISCONNECT_GRACE_SEC = 30;
// سقف التعويض لكل فجوة انقطاع واحدة (45 دقيقة)
export const DISCONNECT_COMPENSATE_MAX_SEC = 45 * 60;

/**
 * v74 — الوقت المتبقي للمحاولة بالثواني محسوباً من الخادم (المصدر الوحيد للحقيقة).
 * يطرح من المدة المصرّح بها الزمن المنقضي مطروحاً منه التعويضات الممنوحة.
 * يرجع null للاختبارات بلا حد زمني (durationMin = 0).
 */
export function computeRemainingSec(test, attempt, now = new Date()) {
  if (!test || !(test.durationMin > 0)) return null;
  if (!attempt?.startedAt) return null;
  const started = new Date(attempt.startedAt).getTime();
  if (!Number.isFinite(started)) return null;
  const nowMs = new Date(now).getTime();
  const elapsedSec = Math.max(0, (nowMs - started) / 1000);
  const extra = Math.max(0, Number(attempt.extraTimeSec) || 0);
  const remaining = test.durationMin * 60 - (elapsedSec - extra);
  return Math.max(0, Math.floor(remaining));
}

/**
 * v74 — حساب تعويض فجوة انقطاع (دالة نقية بلا قاعدة — للتوجيه والاختبار).
 * الفجوة = الآن - آخر نبض (lastSeenAt) أو بدء المحاولة إن لم يوجد نبض بعد.
 * الفجوة الأطول من مهلة السماح تُعوَّض (فاق السماح فقط) داخل السقوف:
 *   لكل فجوة ≤ DISCONNECT_COMPENSATE_MAX_SEC، والإجمالي ≤ مدة الاختبار،
 *   ولا يُمنح تعويض يفوق الزمن المنقضي نفسه (يبقى المتبقي ≤ المدة دائماً).
 * يرجع { patch, compensatedSec, extraTimeSec } — patch جاهز للتحديث على المحاولة.
 */
export function computeDisconnectCompensation(test, attempt, now = new Date()) {
  const patch = { lastSeenAt: new Date(now) };
  const prevExtra = Math.max(0, Number(attempt?.extraTimeSec) || 0);
  if (!test || !(test.durationMin > 0) || !attempt?.startedAt) {
    return { patch, compensatedSec: 0, extraTimeSec: prevExtra };
  }
  const last = attempt.lastSeenAt ? new Date(attempt.lastSeenAt).getTime() : null;
  const started = new Date(attempt.startedAt).getTime();
  const base = Number.isFinite(last) && last ? last : started;
  const nowMs = new Date(now).getTime();
  if (!Number.isFinite(base) || !Number.isFinite(nowMs)) {
    return { patch, compensatedSec: 0, extraTimeSec: prevExtra };
  }
  const gapSec = (nowMs - base) / 1000;
  const elapsedSec = Math.max(0, (nowMs - started) / 1000);
  if (gapSec <= DISCONNECT_GRACE_SEC) {
    return { patch, compensatedSec: 0, extraTimeSec: prevExtra };
  }
  const durationSec = test.durationMin * 60;
  const candidate = Math.min(
    gapSec - DISCONNECT_GRACE_SEC,        // فاق مهلة السماح فقط
    DISCONNECT_COMPENSATE_MAX_SEC,        // سقف الفجوة الواحدة
    Math.max(0, durationSec - prevExtra), // السقف الإجمالي: مجموع التعويض ≤ مدة الاختبار
    Math.floor(elapsedSec),               // لا تعويض يفوق الزمن المنقضي (يبقى المتبقي ≤ المدة)
  );
  const compensatedSec = Math.max(0, Math.floor(candidate));
  return { patch, compensatedSec, extraTimeSec: prevExtra + compensatedSec };
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Serialize a Question for TEACHER view (includes correct answer).
 */
function serializeQuestionForTeacher(q) {
  return {
    id: q.id,
    type: q.type,
    text: { ar: q.textAr, en: q.textEn || q.textAr },
    hint: { ar: q.hintAr, en: q.hintEn },
    points: q.points,
    order: q.order,
    options: q.options ? JSON.parse(q.options) : null,
    // b19 — صورة سؤال الرسم (Data URL صغير)
    imageUrl: q.imageUrl || null,
    // b24 — مستوى الصعوبة كما ورد من القالب/البنك (للمنشئ والتقارير)
    difficulty: q.difficulty || null,
    correctAnswer: q.correctAnswer ? JSON.parse(q.correctAnswer) : null,
  };
}

/**
 * Serialize a Question for STUDENT view (NO correct answer shown).
 */
function serializeQuestionForStudent(q) {
  return {
    id: q.id,
    type: q.type,
    text: { ar: q.textAr, en: q.textEn || q.textAr },
    hint: { ar: q.hintAr, en: q.hintEn },
    points: q.points,
    order: q.order,
    options: q.options ? JSON.parse(q.options) : null,
    // b19 — صورة سؤال الرسم (Data URL صغير)
    imageUrl: q.imageUrl || null,
  };
}

// v34 — bankChapters مخزّن JSON array نصاً — تحليل آمن إلى مصفوفة نصوص
function parseBankChapters(v) {
  if (!v) return [];
  try {
    const arr = typeof v === 'string' ? JSON.parse(v) : v;
    return Array.isArray(arr) ? arr.map(c => String(c || '').trim()).filter(Boolean) : [];
  } catch { return []; }
}

function serializeTest(t, { includeCorrect = false } = {}) {
  return {
    id: t.id,
    courseId: t.courseId,
    teacherId: t.teacherId,
    title: { ar: t.titleAr, en: t.titleEn || t.titleAr },
    description: { ar: t.descAr, en: t.descEn },
    durationMin: t.durationMin,
    passingScore: t.passingScore,
    attemptsLimit: t.attemptsLimit,
    showAnswers: t.showAnswers,
    startTime: t.startTime,
    endTime: t.endTime,
    status: t.status,
    // b19 — وضع اختبار الدرس + إعدادات العرض العشوائي + b24 نسبة الصعوبة
    lessonId: t.lessonId || null,
    questionCount: t.questionCount || 0,
    shuffleQuestions: !!t.shuffleQuestions,
    shuffleAnswers: !!t.shuffleAnswers,
    difficultyPercent: t.difficultyPercent ?? null,
    // v34 — السحب التلقائي عند فتح الاختبار للطالب من بنك المقرر
    bankDraw: !!t.bankDraw,
    bankChapters: parseBankChapters(t.bankChapters),
    bankCount: t.bankCount ?? null,
    // v35 — ملف النتائج على التخزين السحابي
    resultsUrl: t.resultsUrl || null,
    resultsAt: t.resultsAt || null,
    resultsCount: t.resultsCount ?? null,
    // Anti-cheat
    forceFullscreen: t.forceFullscreen,
    blockCopyPaste: t.blockCopyPaste,
    detectTabSwitch: t.detectTabSwitch,
    // v94 — قفل أسئلة الاختبار من الفتح في تبويب جديد
    lockNewTab: !!t.lockNewTab,
    maxTabSwitches: t.maxTabSwitches,
    // Certificates
    autoCertificate: t.autoCertificate,
    certificateTitleAr: t.certificateTitleAr,
    certificateTitleEn: t.certificateTitleEn,
    createdAt: t.createdAt,
    questions: (t.questions || []).sort((a, b) => a.order - b.order).map(
      includeCorrect ? serializeQuestionForTeacher : serializeQuestionForStudent
    ),
  };
}

function serializeAttempt(a, { includeCorrect = false } = {}) {
  return {
    id: a.id,
    testId: a.testId,
    studentId: a.studentId,
    status: a.status,
    startedAt: a.startedAt,
    submittedAt: a.submittedAt,
    gradedAt: a.gradedAt,
    score: a.score,
    maxScore: a.maxScore,
    percentage: a.percentage,
    passed: a.passed,
    feedback: { ar: a.feedbackAr, en: a.feedbackEn },
    // v46 — حالة الأرشفة على Drive (لقطة موجودة؟ الإجابات مفرّغة من القاعدة؟)
    answersArchived: !!a.answersArchived,
    onDrive: !!a.archiveFileId,
    // Anti-cheat telemetry
    tabSwitchCount: a.tabSwitchCount || 0,
    copyBlockedCount: a.copyBlockedCount || 0,
    fullscreenExitCount: a.fullscreenExitCount || 0,
    cheatingEvents: a.cheatingEvents ? JSON.parse(a.cheatingEvents) : [],
    autoSubmitted: a.autoSubmitted || false,
    // b19 — ترتيب أسئلة المحاولة + خرائط خلط الخيارات
    questionOrder: a.questionOrder ? JSON.parse(a.questionOrder) : null,
    optionOrders: a.optionOrders ? JSON.parse(a.optionOrders) : null,
    student: a.student ? {
      id: a.student.id,
      name: { ar: a.student.nameAr, en: a.student.nameEn || a.student.nameAr },
      email: a.student.email,
      username: a.student.username,
    } : null,
    answers: (a.answers || []).map(ans => {
      const q = ans.question;
      return {
        id: ans.id,
        questionId: ans.questionId,
        response: ans.response ? JSON.parse(ans.response) : null,
        // v29 — ملف الإجابة المرفوع (مقالي) — للعميل عند الاستئناف وللمعلم عند التصحيح
        fileUrl: ans.fileUrl || null,
        fileName: ans.fileName || null,
        isCorrect: ans.isCorrect,
        pointsAwarded: ans.pointsAwarded,
        teacherComment: ans.teacherComment,
        question: q ? (includeCorrect ? serializeQuestionForTeacher(q) : serializeQuestionForStudent(q)) : null,
      };
    }),
  };
}

/**
 * Auto-grade an answer for objective question types.
 * Returns { isCorrect, pointsAwarded }.
 */
function autoGrade(question, response) {
  const correct = question.correctAnswer ? JSON.parse(question.correctAnswer) : null;
  const points = question.points || 0;
  if (response === null || response === undefined || response === '') {
    return { isCorrect: false, pointsAwarded: 0 };
  }
  if (question.type === 'single_choice' || question.type === 'true_false') {
    const isCorrect = correct !== null && Number(response) === Number(correct);
    return { isCorrect, pointsAwarded: isCorrect ? points : 0 };
  }
  if (question.type === 'multiple_choice') {
    if (!Array.isArray(response) || !Array.isArray(correct)) {
      return { isCorrect: false, pointsAwarded: 0 };
    }
    const respSet = [...new Set(response.map(Number))].sort();
    const corrSet = [...new Set(correct.map(Number))].sort();
    const isCorrect = respSet.length === corrSet.length &&
      respSet.every((v, i) => v === corrSet[i]);
    return { isCorrect, pointsAwarded: isCorrect ? points : 0 };
  }
  if (question.type === 'short_answer') {
    // Match against any acceptable answer (case-insensitive, trimmed)
    if (!Array.isArray(correct) || correct.length === 0) {
      return { isCorrect: null, pointsAwarded: 0 };
    }
    const norm = String(response).trim().toLowerCase();
    const isCorrect = correct.some(c => String(c).trim().toLowerCase() === norm);
    return { isCorrect, pointsAwarded: isCorrect ? points : 0 };
  }
  // ---- b19 — الأنواع الجديدة ----
  if (question.type === 'matching') {
    // options = { left: [...], right: [...] } حيث right[i] التطابق الصحيح لـ left[i]
    // response = مصفوفة فهرس عمود اليمين الأصلي لكل عنصر يسار
    const opts = question.options ? JSON.parse(question.options) : null;
    const leftLen = Array.isArray(opts?.left) ? opts.left.length : 0;
    if (!leftLen || !Array.isArray(response)) return { isCorrect: false, pointsAwarded: 0 };
    // كل التوظيفات صحيحة ← السؤال صحيح (الطالب وصل left[i] مع right[i] لكل i)
    const isCorrect = leftLen === response.length &&
      response.every((v, i) => Number(v) === i);
    return { isCorrect, pointsAwarded: isCorrect ? points : 0 };
  }
  if (question.type === 'fill_blank') {
    // correctAnswer = [[بدائل الفراغ الأول], [بدائل الفراغ الثاني], ...]
    // response = [نص الفراغ الأول, نص الفراغ الثاني, ...] — كل الفراغات إلزامية
    if (!Array.isArray(correct) || correct.length === 0 || !Array.isArray(response)) {
      return { isCorrect: null, pointsAwarded: 0 };
    }
    if (response.length !== correct.length) return { isCorrect: false, pointsAwarded: 0 };
    const isCorrect = correct.every((accepted, i) => {
      const val = String(response[i] ?? '').trim().toLowerCase();
      if (!val) return false;
      return accepted.some(a => String(a).trim().toLowerCase() === val);
    });
    return { isCorrect, pointsAwarded: isCorrect ? points : 0 };
  }
  // essay / drawing — تصحيح يدوي
  return { isCorrect: null, pointsAwarded: 0 };
}

/**
 * Check that the current user can teach/manage a course (and thus its tests).
 *  - OWNER: always allowed
 *  - ADMIN: only if the teacher who owns the course was created by this admin
 *  - TEACHER: only if they own the course
 */
async function canManageCourse(user, courseId) {
  if (user.role === 'OWNER') return true;
  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: { teacherId: true },
  });
  if (!course) return false;
  if (user.role === 'TEACHER') {
    if (course.teacherId === user.id) return true;
    // معلم مشارك (تدريس تعاوني) — يدير اختبارات المقرر كذلك
    const membership = await prisma.courseTeacher.findFirst({
      where: { courseId, teacherId: user.id },
      select: { id: true },
    });
    return !!membership;
  }
  if (user.role === 'ADMIN') {
    const teacher = await prisma.user.findUnique({
      where: { id: course.teacherId },
      select: { createdByAdminId: true },
    });
    return teacher?.createdByAdminId === user.id;
  }
  return false;
}

/**
 * Check that the current student is enrolled in the test's course.
 */
async function isEnrolled(studentId, courseId) {
  const enr = await prisma.enrollment.findFirst({
    where: { studentId, courseId, removedAt: null }, // v87 — المُزال من المقرر لا يخوض اختباراته
  });
  return !!enr;
}

/**
 * v122.1 — حارس بوابة الدفع الموحّد لاختبارات المقرر المدفوع.
 * نفس باب الدروس والمواد: دفع مكتمل أو كود وصول سارٍ — التسجيل وحده
 * (منحة إدارية/استيراد/كود منتهٍ) لا يكفي لخوض الاختبار.
 * يعيد true إن كان الوصول ممنوحًا، أو كائن خطأ للرد الفوري.
 */
async function paidGateOrError(userId, courseId) {
  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: { isFree: true, price: true },
  });
  // v122.2 — مصدر الحقيقة هو السعر الرقمي لا isPaidCourse (الذي يدمج isFree):
  // مقرر isFree=true+price>0 مدفوع فعلاً ويتطلّب بوابة الدفع هنا أيضًا.
  if (!course || Number(course.price) <= 0) return true;
  const st = await paidAccessState(prisma, userId, courseId);
  return st.hasAccess ? true : {
    status: 402,
    error: 'Payment required — complete the checkout or redeem your access code',
    code: 'PAYMENT_REQUIRED',
  };
}

// ============================================================================
// v53 — قراءة منح المحاولات الإضافية بتدهور رشيق (graceful degradation):
// لو جدول المنح غير مُهيأ بعد (لم تُشغَّل خطوة SQL-v53 على Supabase) ترجع
// القيم الصفرية بدل انهيار المسار — درس v51: لا اعتماد إلزامي على أي ميزة
// جديدة في المسار الحرج؛ الميزة تُضاف ولا تُشترط لبقاء المنصة.
// ============================================================================
async function safeGrantExtras(testId, studentId = null) {
  try {
    const g = await prisma.attemptGrant.aggregate({
      where: studentId ? { testId, studentId } : { testId },
      _sum: { extraAttempts: true },
    });
    return g._sum.extraAttempts || 0;
  } catch {
    return 0; // الجدول غير موجود بعد — سقف عادي بلا منح
  }
}

async function safeGrantExtrasByTest(testId, studentId) {
  try {
    const rows = await prisma.attemptGrant.groupBy({
      by: ['testId'],
      where: { studentId, testId: { in: testId } },
      _sum: { extraAttempts: true },
    });
    return new Map(rows.map(r => [r.testId, r._sum.extraAttempts || 0]));
  } catch {
    return new Map();
  }
}

// ============================================================================
// Routes — TEACHER / ADMIN (manage tests)
// ============================================================================

/**
 * GET /api/courses/:courseId/tests
 * List tests for a course. Teachers see their own; admins see tests for
 * courses their teachers own; students see published tests (only if enrolled).
 */
router.get('/courses/:courseId/tests', requireAuth, async (req, res) => {
  try {
    const { courseId } = req.params;
    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, teacherId: true },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const where = { courseId };

    // Students: only published tests, only if enrolled
    if (req.user.role === 'STUDENT') {
      const enrolled = await isEnrolled(req.user.id, courseId);
      if (!enrolled) return res.status(403).json({ error: 'Not enrolled in this course' });
      // v122.1 — المقرر المدفوع: نفس باب الدروس والمواد (دفع مكتمل أو كود سارٍ)
      const gate = await paidGateOrError(req.user.id, courseId);
      if (gate !== true) return res.status(gate.status).json({ error: gate.error, code: gate.code });
      where.status = 'published';
    }
    // Teachers: primary or co-teacher (participant)
    else if (req.user.role === 'TEACHER') {
      if (!(await isCourseStaff(req.user, course))) {
        return res.status(403).json({ error: 'Not your course' });
      }
    }
    // Admins: only if the teacher belongs to them
    else if (req.user.role === 'ADMIN') {
      const allowed = await canManageCourse(req.user, courseId);
      if (!allowed) return res.status(403).json({ error: 'Course out of your scope' });
    }
    // Owner: no extra filter

    // b19 — التحقق من الدرس: فلترة اختيارية ?lessonId=
    const { lessonId } = req.query;
    if (lessonId) where.lessonId = String(lessonId);

    const tests = await prisma.test.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { questions: true, attempts: true } },
      },
    });

    return res.json({
      tests: tests.map(t => ({
        id: t.id,
        courseId: t.courseId,
        title: { ar: t.titleAr, en: t.titleEn || t.titleAr },
        description: { ar: t.descAr, en: t.descEn },
        durationMin: t.durationMin,
        passingScore: t.passingScore,
        attemptsLimit: t.attemptsLimit,
        showAnswers: t.showAnswers,
        startTime: t.startTime,
        endTime: t.endTime,
        status: t.status,
        // b19 — وضع اختبار الدرس + إعدادات العرض العشوائي + b24 نسبة الصعوبة
        lessonId: t.lessonId || null,
        questionCount: t.questionCount || 0,
        shuffleQuestions: !!t.shuffleQuestions,
        shuffleAnswers: !!t.shuffleAnswers,
        difficultyPercent: t.difficultyPercent ?? null,
        // v34 — السحب التلقائي عند الفتح
        bankDraw: !!t.bankDraw,
        bankChapters: parseBankChapters(t.bankChapters),
        bankCount: t.bankCount ?? null,
        // v35 — حقول النتائج السحابية في القائمة أيضاً
        resultsUrl: t.resultsUrl || null,
        resultsAt: t.resultsAt || null,
        resultsCount: t.resultsCount ?? null,
        // Anti-cheat summary
        forceFullscreen: t.forceFullscreen,
        blockCopyPaste: t.blockCopyPaste,
        detectTabSwitch: t.detectTabSwitch,
        maxTabSwitches: t.maxTabSwitches,
        // Certificate summary
        autoCertificate: t.autoCertificate,
        certificateTitleAr: t.certificateTitleAr,
        certificateTitleEn: t.certificateTitleEn,
        createdAt: t.createdAt,
        questionsCount: t._count?.questions || 0,
        attemptsCount: t._count?.attempts || 0,
      })),
    });
  } catch (err) {
    console.error('List tests error:', err);
    return res.status(500).json({ error: 'Failed to fetch tests' });
  }
});

/**
 * v67 — GET /api/tests/export-all.xlsx
 * طلب المالك: «في صفحة الاختبارات عايزين امكانية تصدير نتائج جميع
 * الاختبارات مرتبة حسب الاختبار وتاريخه».
 * ملف Excel واحد بثلاث أوراق: ملخص لكل اختبار (بتاريخه) + تفاصيل المحاولات
 * مجمّعة تحت كل اختبار مرتبة بتاريخ التسليم + بيانات التقرير.
 * النطاق مطابق لـ /admin/test-results حرفياً: TEACHER اختباراته فقط،
 * ADMIN اختبارات معلمي نطاقه، OWNER الجميع + فلاتر اختيارية
 * ?courseId ?teacherId ?status (أزرار الفلترة نفسها في الشاشة).
 * ⚠️ معرّف قبل /tests/:id كي لا يُلتقط المسار كـ id — انظر الحرس في package-v67.
 */
router.get('/tests/export-all.xlsx', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests', ['manage_courses', 'view_reports']), async (req, res) => {
  try {
    const { courseId, teacherId, status } = req.query;
    const where = {};
    if (req.user.role === 'TEACHER') {
      where.test = { teacherId: req.user.id };
    } else if (req.user.role === 'ADMIN') {
      where.test = { teacher: { createdByAdminId: req.user.id } };
    }
    if (status) where.status = String(status);
    if (courseId) where.test = { ...where.test, courseId };
    if (teacherId) where.test = { ...where.test, teacherId };

    const attempts = await prisma.testAttempt.findMany({
      where,
      orderBy: { startedAt: 'desc' },
      take: 2000, // سقف أمان نفس روح القائمة (500) مع سماح أكبر للتصدير
      include: {
        student: { select: { id: true, nameAr: true, nameEn: true, username: true, email: true } },
        test: {
          select: {
            id: true, titleAr: true, titleEn: true, createdAt: true, startTime: true,
            course: { select: { titleAr: true, titleEn: true } },
            teacher: { select: { id: true, nameAr: true, nameEn: true } },
          },
        },
      },
    });

    const { buffer } = buildAllResultsWorkbook({
      attempts,
      filters: { courseId: courseId || '', teacherId: teacherId || '', status: status || '' },
      exporter: req.user.nameAr || req.user.username || req.user.email || '—',
    });

    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="all-test-results-${stamp}.xlsx"`);
    return res.send(buffer);
  } catch (err) {
    console.error('Export all test results error:', err);
    return res.status(500).json({ error: 'Failed to export all test results' });
  }
});

/**
 * GET /api/tests/:id
 * Returns test with questions.
 *  - Teacher/admin/owner: full version (with correct answers)
 *  - Student: student version (no correct answers)
 */
router.get('/tests/:id', requireAuth, async (req, res) => {
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.id },
      include: { questions: true, course: { select: { teacherId: true } } },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });

    let includeCorrect = false;
    if (req.user.role === 'OWNER') {
      includeCorrect = true;
    } else if (req.user.role === 'TEACHER') {
      if (!(await isCourseStaff(req.user, { id: test.courseId, teacherId: test.course?.teacherId }))) {
        return res.status(403).json({ error: 'Not your test' });
      }
      includeCorrect = true;
    } else if (req.user.role === 'ADMIN') {
      const allowed = await canManageCourse(req.user, test.courseId);
      if (!allowed) return res.status(403).json({ error: 'Test out of your scope' });
      includeCorrect = true;
    } else if (req.user.role === 'STUDENT') {
      // Only published tests, only if enrolled
      if (test.status !== 'published') {
        return res.status(403).json({ error: 'Test not available' });
      }
      const enrolled = await isEnrolled(req.user.id, test.courseId);
      if (!enrolled) return res.status(403).json({ error: 'Not enrolled in this course' });
      // v122.1 — المقرر المدفوع: نفس باب الدروس والمواد (دفع مكتمل أو كود سارٍ)
      const gate = await paidGateOrError(req.user.id, test.courseId);
      if (gate !== true) return res.status(gate.status).json({ error: gate.error, code: gate.code });
    }

    // v53 — للطالب: أرفق مجموع المنح الإضافية ليعرض العميل السقف الفعلي بدقة
    // (تدهور رشيق: جدول المنح غير مُهيأ = 0 بلا أي خلل)
    let payload = serializeTest(test, { includeCorrect });
    if (req.user.role === 'STUDENT') {
      payload = { ...payload, extraAttempts: await safeGrantExtras(test.id, req.user.id) };
    }
    return res.json({ test: payload });
  } catch (err) {
    console.error('Get test error:', err);
    return res.status(500).json({ error: 'Failed to fetch test' });
  }
});

/**
 * POST /api/courses/:courseId/tests
 * Create a new test (teacher or admin).
 */
router.post('/courses/:courseId/tests', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/build', 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { courseId } = req.params;
    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: { teacherId: true },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });

    // Permission — المعلم الأساسي أو المشارك
    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: courseId, teacherId: course.teacherId }))) {
      return res.status(403).json({ error: 'Not your course' });
    }
    if (req.user.role === 'ADMIN') {
      const allowed = await canManageCourse(req.user, courseId);
      if (!allowed) return res.status(403).json({ error: 'Course out of your scope' });
    }

    const {
      titleAr, titleEn, descAr, descEn,
      durationMin, passingScore, attemptsLimit, showAnswers,
      startTime, endTime, status,
      forceFullscreen, blockCopyPaste, detectTabSwitch, maxTabSwitches,
      lockNewTab,
      autoCertificate, certificateTitleAr, certificateTitleEn,
      // b19 — وضع اختبار الدرس + إعدادات العرض العشوائي
      lessonId, questionCount, shuffleQuestions, shuffleAnswers,
      difficultyPercent,
      // v34 — السحب التلقائي عند فتح الاختبار للطالب
      bankDraw, bankChapters, bankCount,
      questions = [],
    } = req.body;

    if (!titleAr) return res.status(400).json({ error: 'titleAr is required' });

    // b19 — التحقق من الدرس: يجب أن ينتمي لنفس المقرر
    let validLessonId = null;
    if (lessonId) {
      const lesson = await prisma.lesson.findFirst({
        where: { id: String(lessonId), courseId },
        select: { id: true },
      });
      if (!lesson) return res.status(400).json({ error: 'Lesson does not belong to this course' });
      validLessonId = lesson.id;
    }

    // Validate + serialize questions
    const questionsData = questions.map((q, idx) => {
      if (!q.textAr) throw new Error(`Question ${idx + 1}: textAr is required`);
      return {
        type: q.type || 'single_choice',
        textAr: q.textAr,
        textEn: q.textEn || null,
        hintAr: q.hint?.ar || null,
        hintEn: q.hint?.en || null,
        points: Number(q.points) || 1,
        order: idx,
        options: q.options ? JSON.stringify(q.options) : null,
        // b19 — صورة سؤال الرسم
        imageUrl: q.imageUrl || null,
        // b24 — مستوى صعوبة السؤال (للاختيار الموزون والتقارير)
        difficulty: q.difficulty || null,
        correctAnswer: q.correctAnswer !== undefined && q.correctAnswer !== null
          ? JSON.stringify(q.correctAnswer) : null,
      };
    });

    const test = await prisma.test.create({
      data: {
        courseId,
        teacherId: course.teacherId,
        titleAr,
        titleEn: titleEn || null,
        descAr: descAr || null,
        descEn: descEn || null,
        durationMin: Number(durationMin) || 60,
        passingScore: Number(passingScore) || 50,
        // 0 = غير محدود — NaN (غياب الحقل) → 1 (القيمة الافتراضية)
        attemptsLimit: Number.isFinite(Number(attemptsLimit)) && attemptsLimit !== undefined && attemptsLimit !== '' ? Number(attemptsLimit) : 1,
        showAnswers: !!showAnswers,
        startTime: startTime ? new Date(startTime) : null,
        endTime: endTime ? new Date(endTime) : null,
        status: status || 'draft',
        // Anti-cheat
        forceFullscreen: !!forceFullscreen,
        blockCopyPaste: blockCopyPaste !== undefined ? !!blockCopyPaste : true,
        detectTabSwitch: detectTabSwitch !== undefined ? !!detectTabSwitch : true,
        // v94 — قفل الفتح في تبويب جديد (افتراضي: غير مقفل)
        lockNewTab: !!lockNewTab,
        maxTabSwitches: Number(maxTabSwitches) || 3,
        // Certificates
        autoCertificate: !!autoCertificate,
        certificateTitleAr: certificateTitleAr || null,
        certificateTitleEn: certificateTitleEn || null,
        // b19 — اختبار الدرس + العرض العشوائي
        lessonId: validLessonId,
        questionCount: Math.max(0, Number(questionCount) || 0),
        shuffleQuestions: !!shuffleQuestions,
        shuffleAnswers: !!shuffleAnswers,
        // b24 — توجيه نسبة الصعوبة (null = عشوائي متساوٍ)
        difficultyPercent: parseDifficultyPercent(difficultyPercent),
        // v34 — السحب التلقائي عند الفتح: تخزين معايير السحب مع الاختبار
        bankDraw: !!bankDraw,
        bankChapters: Array.isArray(bankChapters) && bankChapters.filter(Boolean).length
          ? JSON.stringify(bankChapters.map(c => String(c || '').trim()).filter(Boolean))
          : null,
        bankCount: Math.max(0, Number(bankCount) || 0) || null,
        questions: { create: questionsData },
      },
      include: { questions: true },
    });

    return res.status(201).json({ test: serializeTest(test, { includeCorrect: true }) });
  } catch (err) {
    console.error('Create test error:', err);
    return res.status(500).json({ error: err.message || 'Failed to create test' });
  }
});

/**
 * b21 — POST /api/courses/:courseId/tests/import-quiz
 * رفع ملف اختبار (نموذج Excel/CSV) وإنشاء الاختبار كاملاً بخطوة واحدة —
 * «نموذج يقوم المعلم بملئه ثم يرفعه فيظهر للطلاب».
 * multipart/form-data:
 *   file            : ملف الأسئلة (نفس قالب /tests/import-template)
 *   titleAr/titleEn : العنوان (اختياري — يُشتق من اسم الملف)
 *   lessonId        : ربط الاختبار بدرس (اختياري)
 *   durationMin     : زمن الاختبار (افتراضي 60)
 *   passingScore    : درجة النجاح (افتراضي 50)
 *   attemptsLimit   : عدد المحاولات المسموحة (افتراضي 1 — 0 = غير محدود)
 *   questionCount   : عدد الأسئلة المعروضة للطالب عشوائياً (0 = كل الأسئلة)
 *   difficultyPercent: نسبة الصعوبة المستهدفة 1-100 (اختياري — فارغ = عشوائي متساوٍ)
 *   shuffleQuestions: '1' خلط ترتيب الأسئلة (افتراضي مفعّل)
 *   shuffleAnswers  : '1' خلط ترتيب الخيارات
 *   showAnswers     : '1' إظهار الإجابات بعد التصحيح
 *   status          : 'published' (افتراضي — يظهر للطلاب فوراً) | 'draft'
 *   saveToBank      : '1' نسخ الأسئلة أيضاً إلى بنك أسئلة المستخدم الحالي
 */
router.post('/courses/:courseId/tests/import-quiz', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/build', 'manage_courses/tests_builder'), uploadMemory.single('file'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { courseId } = req.params;
    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: { teacherId: true },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });

    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: courseId, teacherId: course.teacherId }))) {
      return res.status(403).json({ error: 'Not your course' });
    }
    if (req.user.role === 'ADMIN' && !(await canManageCourse(req.user, courseId))) {
      return res.status(403).json({ error: 'Course out of your scope' });
    }
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    // تحليل الملف (نفس منطق import-excel: أول ورقة، رأس بالأسماء)
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false });
    if (!rows.length) return res.status(400).json({ error: 'Empty sheet' });
    const headerRow = rows[0];
    const objRows = rows.map((r, idx) => {
      if (idx === 0) {
        const o = {};
        headerRow.forEach((h, i) => { o[String(h || '').trim()] = String(h || '').trim(); });
        return o;
      }
      const o = {};
      headerRow.forEach((h, i) => { o[String(h || '').trim()] = r[i]; });
      return o;
    });
    const parsed = parseExcelRows(objRows);
    if (!parsed.length) {
      return res.status(400).json({ error: 'No valid questions found in file. Check the column headers and try again.' });
    }

    const b = req.body || {};

    // التحقق من الدرس إن وُجد
    let validLessonId = null;
    if (b.lessonId) {
      const lesson = await prisma.lesson.findFirst({
        where: { id: String(b.lessonId), courseId },
        select: { id: true },
      });
      if (!lesson) return res.status(400).json({ error: 'Lesson does not belong to this course' });
      validLessonId = lesson.id;
    }

    const fileTitle = req.file.originalname
      ? req.file.originalname.replace(/\.(xlsx|xls|csv)$/i, '').replace(/[_-]+/g, ' ').trim()
      : '';
    const titleAr = String(b.titleAr || '').trim() || fileTitle || 'اختبار مستورد';
    const status = b.status === 'draft' ? 'draft' : 'published';
    const questionCount = Math.max(0, Number(b.questionCount) || 0);
    const safeCount = questionCount > 0 ? Math.min(questionCount, parsed.length) : 0;
    const toBool = (v, dflt) => v === undefined || v === '' ? dflt : (v === '1' || v === 'true' || v === true);

    const questionsData = parsed.map((q, idx) => ({
      type: q.type,
      textAr: q.textAr,
      textEn: q.textEn || null,
      hintAr: q.hintAr || null,
      hintEn: q.hintEn || null,
      points: Number(q.points) || 1,
      order: idx,
      options: q.options ? JSON.stringify(q.options) : null,
      imageUrl: null, // صور الرسم تُضاف من المنشئ بعد الاستيراد
      // b24 — الصعوبة من عمود difficulty في القالب (أساس الاختيار الموزون)
      difficulty: q.difficulty || null,
      correctAnswer: q.correctAnswer !== undefined && q.correctAnswer !== null
        ? JSON.stringify(q.correctAnswer) : null,
    }));

    const test = await prisma.test.create({
      data: {
        courseId,
        teacherId: course.teacherId,
        titleAr,
        titleEn: String(b.titleEn || '').trim() || null,
        descAr: String(b.descAr || '').trim() || null,
        descEn: String(b.descEn || '').trim() || null,
        durationMin: Number(b.durationMin) || 60,
        passingScore: Number(b.passingScore) || 50,
        attemptsLimit: Number.isFinite(Number(b.attemptsLimit)) && b.attemptsLimit !== undefined && b.attemptsLimit !== ''
          ? Math.max(0, Number(b.attemptsLimit))
          : 1,
        showAnswers: toBool(b.showAnswers, false),
        startTime: b.startTime ? new Date(b.startTime) : null,
        endTime: b.endTime ? new Date(b.endTime) : null,
        status,
        // Anti-cheat الافتراضي (يعدَّل من المنشئ لاحقاً إن رغب)
        forceFullscreen: false,
        blockCopyPaste: true,
        detectTabSwitch: true,
        lockNewTab: false, // v94 — قفل الفتح في تبويب جديد (افتراضي)
        maxTabSwitches: 3,
        autoCertificate: false,
        // b19/b21 — ربط الدرس + العرض العشوائي
        lessonId: validLessonId,
        questionCount: safeCount,
        shuffleQuestions: toBool(b.shuffleQuestions, true),
        shuffleAnswers: toBool(b.shuffleAnswers, false),
        // b24 — نسبة الصعوبة المستهدفة من نموذج الرفع
        difficultyPercent: parseDifficultyPercent(b.difficultyPercent),
        questions: { create: questionsData },
      },
      include: { questions: true },
    });

    // نسخة اختيارية في بنك أسئلة المستخدم الحالي (معلم/أدمن/مالك)
    let bankSaved = 0;
    if (b.saveToBank === '1' || b.saveToBank === 'true') {
      const bankData = parsed.map(q => ({
        teacherId: req.user.id,
        category: q.category || null,
        difficulty: q.difficulty || null,
        type: q.type,
        textAr: q.textAr,
        textEn: q.textEn || null,
        hintAr: q.hintAr || null,
        hintEn: q.hintEn || null,
        points: Number(q.points) || 1,
        options: q.options ? JSON.stringify(q.options) : null,
        correctAnswer: q.correctAnswer !== undefined && q.correctAnswer !== null
          ? JSON.stringify(q.correctAnswer) : null,
      }));
      const r = await prisma.questionBank.createMany({ data: bankData });
      bankSaved = r.count;
    }

    return res.status(201).json({
      test: serializeTest(test, { includeCorrect: true }),
      imported: questionsData.length,
      bankSaved,
      published: status === 'published',
    });
  } catch (err) {
    console.error('Import quiz error:', err);
    return res.status(500).json({ error: err.message || 'Failed to import quiz' });
  }
});

/**
 * v32 — POST /api/courses/:courseId/tests/from-bank
 * «بنك أسئلة المقرر»: إنشاء اختبار كامل بسحب الأسئلة تلقائياً من بنك المقرر
 * حسب الشابتر الذي يغطيه كل سؤال (المسجل في عمود category بملف البنك).
 * JSON body:
 *   chapters         : ['Chapter 1', ...] — الشابتير المختارة (فارغ/غائب = كل البنك)
 *   pickCount        : عدد الأسئلة المسحوبة من البنك لهذا الاختبار (0/غائب = كل أسئلة الشابتير المختارة)
 *   difficultyPercent: نسبة الصعوبة 1..100 لتوجيه السحب (اختياري) — وتُخزَّن على الاختبار للتوجيه اللاحق عند المحاولات
 *   titleAr/titleEn/descAr/descEn/lessonId/durationMin/passingScore/attemptsLimit/
 *   questionCount/shuffleQuestions/shuffleAnswers/showAnswers/startTime/endTime/status
 *     — نفس حقول import-quiz (questionCount = عدد الأسئلة المعروضة للطالب عشوائياً من أسئلة الاختبار نفسه)
 * يرجع: { test, imported, bankTotal }
 */
router.post('/courses/:courseId/tests/from-bank', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/build', 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { courseId } = req.params;
    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: { teacherId: true },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });

    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: courseId, teacherId: course.teacherId }))) {
      return res.status(403).json({ error: 'Not your course' });
    }
    if (req.user.role === 'ADMIN' && !(await canManageCourse(req.user, courseId))) {
      return res.status(403).json({ error: 'Course out of your scope' });
    }

    const b = req.body || {};
    const chapters = Array.isArray(b.chapters)
      ? b.chapters.map(c => String(c || '').trim()).filter(Boolean)
      : [];
    const pickCount = Math.max(0, Number(b.pickCount) || 0);

    // 1) السحب من البنك حسب الشابتير المختارة
    // v35 — الحمالعة الموحدة: ملف البنك الخارجي (Drive/سحابي + كاش) أو القاعدة القديمة
    const { rows: pool } = await getBankPool(courseId, chapters);
    if (!pool.length) {
      return res.status(400).json({ error: 'No questions in the course bank for the selected chapters. Upload the bank file first.' });
    }

    // 2) اختيار الأسئلة: موزون بالصعوبة إن حُددت نسبة، وإلا عشوائي متساوٍ
    const pct = parseDifficultyPercent(b.difficultyPercent);
    let picked = pool;
    if (pickCount > 0 && pickCount < pool.length) {
      picked = pct > 0
        ? selectByDifficulty(pool, pickCount, pct)
        : shuffled(pool).slice(0, pickCount);
    } else if (pickCount >= pool.length) {
      picked = shuffled(pool);
    }

    // 3) التحقق من الدرس إن وُجد
    let validLessonId = null;
    if (b.lessonId) {
      const lesson = await prisma.lesson.findFirst({
        where: { id: String(b.lessonId), courseId },
        select: { id: true },
      });
      if (!lesson) return res.status(400).json({ error: 'Lesson does not belong to this course' });
      validLessonId = lesson.id;
    }

    const toBool = (v, dflt) => v === undefined || v === '' ? dflt : (v === '1' || v === 'true' || v === true);
    const titleAr = String(b.titleAr || '').trim() || 'اختبار من بنك المقرر';
    const status = b.status === 'draft' ? 'draft' : 'published';
    const perAttemptCount = Math.max(0, Number(b.questionCount) || 0);

    // 4) نسخ الأسئلة المختارة إلى الاختبار (نفس بنية import-quiz)
    const questionsData = picked.map((q, idx) => ({
      type: q.type,
      textAr: q.textAr,
      textEn: q.textEn || null,
      hintAr: q.hintAr || null,
      hintEn: q.hintEn || null,
      points: Number(q.points) || 1,
      order: idx,
      options: q.options || null,
      imageUrl: null, // صور الرسم تُضاف من المنشئ بعد الإنشاء
      difficulty: q.difficulty || null,
      correctAnswer: q.correctAnswer || null,
    }));

    const test = await prisma.test.create({
      data: {
        courseId,
        teacherId: course.teacherId,
        titleAr,
        titleEn: String(b.titleEn || '').trim() || null,
        descAr: String(b.descAr || '').trim() || null,
        descEn: String(b.descEn || '').trim() || null,
        durationMin: Number(b.durationMin) || 60,
        passingScore: Number(b.passingScore) || 50,
        attemptsLimit: Number.isFinite(Number(b.attemptsLimit)) && b.attemptsLimit !== undefined && b.attemptsLimit !== ''
          ? Math.max(0, Number(b.attemptsLimit))
          : 1,
        showAnswers: toBool(b.showAnswers, false),
        startTime: b.startTime ? new Date(b.startTime) : null,
        endTime: b.endTime ? new Date(b.endTime) : null,
        status,
        forceFullscreen: false,
        blockCopyPaste: true,
        detectTabSwitch: true,
        maxTabSwitches: 3,
        autoCertificate: false,
        lessonId: validLessonId,
        questionCount: Math.min(perAttemptCount, picked.length),
        shuffleQuestions: toBool(b.shuffleQuestions, true),
        shuffleAnswers: toBool(b.shuffleAnswers, false),
        difficultyPercent: pct,
        // v34 — السحب التلقائي عند الفتح: الاختبار يخزّن معايير السحب (شابتير +
        // عدد + صعوبة) ويُسحب فعلياً عند فتح كل طالب؛ الأسئلة المرفقة أدناه
        // تعمل كنموذج أولي وكنسخة احتياطية إن فارغ البنك وقت الفتح
        bankDraw: !(b.bankDraw === false || b.bankDraw === '0' || b.bankDraw === 'false'),
        bankChapters: chapters.length ? JSON.stringify(chapters) : null,
        bankCount: pickCount || null,
        questions: { create: questionsData },
      },
      include: { questions: true },
    });

    return res.status(201).json({
      test: serializeTest(test, { includeCorrect: true }),
      imported: questionsData.length,
      bankTotal: pool.length,
      published: status === 'published',
    });
  } catch (err) {
    console.error('Create test from bank error:', err);
    return res.status(500).json({ error: err.message || 'Failed to create test from bank' });
  }
});

/**
 * PATCH /api/tests/:id
 * Update test (including replacing questions if provided).
 */
router.patch('/tests/:id', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/build', 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const existing = await prisma.test.findUnique({
      where: { id: req.params.id },
      include: { course: { select: { teacherId: true } } },
    });
    if (!existing) return res.status(404).json({ error: 'Test not found' });

    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: existing.courseId, teacherId: existing.course?.teacherId }))) {
      return res.status(403).json({ error: 'Not your test' });
    }
    if (req.user.role === 'ADMIN') {
      const allowed = await canManageCourse(req.user, existing.courseId);
      if (!allowed) return res.status(403).json({ error: 'Test out of your scope' });
    }

    const {
      titleAr, titleEn, descAr, descEn,
      durationMin, passingScore, attemptsLimit, showAnswers,
      startTime, endTime, status,
      forceFullscreen, blockCopyPaste, detectTabSwitch, maxTabSwitches,
      lockNewTab,
      autoCertificate, certificateTitleAr, certificateTitleEn,
      // b19 — وضع اختبار الدرس + إعدادات العرض العشوائي
      lessonId, questionCount, shuffleQuestions, shuffleAnswers,
      difficultyPercent,
      // v34 — السحب التلقائي عند فتح الاختبار للطالب
      bankDraw, bankChapters, bankCount,
      questions,
    } = req.body;

    const data = {};
    if (titleAr !== undefined) data.titleAr = titleAr;
    if (titleEn !== undefined) data.titleEn = titleEn;
    if (descAr !== undefined) data.descAr = descAr;
    if (descEn !== undefined) data.descEn = descEn;
    if (durationMin !== undefined) data.durationMin = Number(durationMin);
    if (passingScore !== undefined) data.passingScore = Number(passingScore);
    if (attemptsLimit !== undefined) data.attemptsLimit = Number(attemptsLimit);
    if (showAnswers !== undefined) data.showAnswers = !!showAnswers;
    if (startTime !== undefined) data.startTime = startTime ? new Date(startTime) : null;
    if (endTime !== undefined) data.endTime = endTime ? new Date(endTime) : null;
    if (status !== undefined) data.status = status;
    // Anti-cheat
    if (forceFullscreen !== undefined) data.forceFullscreen = !!forceFullscreen;
    if (blockCopyPaste !== undefined) data.blockCopyPaste = !!blockCopyPaste;
    if (detectTabSwitch !== undefined) data.detectTabSwitch = !!detectTabSwitch;
    // v94 — قفل الفتح في تبويب جديد
    if (lockNewTab !== undefined) data.lockNewTab = !!lockNewTab;
    if (maxTabSwitches !== undefined) data.maxTabSwitches = Number(maxTabSwitches) || 0;
    // Certificates
    if (autoCertificate !== undefined) data.autoCertificate = !!autoCertificate;
    if (certificateTitleAr !== undefined) data.certificateTitleAr = certificateTitleAr || null;
    if (certificateTitleEn !== undefined) data.certificateTitleEn = certificateTitleEn || null;
    // b19 — اختبار الدرس + العرض العشوائي
    if (lessonId !== undefined) {
      if (!lessonId) {
        data.lessonId = null; // فك الربط → يصبح اختبار مقرر عادي
      } else {
        const lesson = await prisma.lesson.findFirst({
          where: { id: String(lessonId), courseId: existing.courseId },
          select: { id: true },
        });
        if (!lesson) return res.status(400).json({ error: 'Lesson does not belong to this course' });
        data.lessonId = lesson.id;
      }
    }
    if (questionCount !== undefined) data.questionCount = Math.max(0, Number(questionCount) || 0);
    if (shuffleQuestions !== undefined) data.shuffleQuestions = !!shuffleQuestions;
    if (shuffleAnswers !== undefined) data.shuffleAnswers = !!shuffleAnswers;
    // b24 — توجيه الصعوبة: 0/'' يلغي التوجيه (null)، و1..100 يضبط النسبة
    if (difficultyPercent !== undefined) data.difficultyPercent = parseDifficultyPercent(difficultyPercent);
    // v34 — إعدادات السحب التلقائي عند الفتح: bankDraw false يمسح المعايير
    if (bankDraw !== undefined) {
      data.bankDraw = !!bankDraw;
      if (!bankDraw) { data.bankChapters = null; data.bankCount = null; }
    }
    if (bankChapters !== undefined) {
      const arr = Array.isArray(bankChapters)
        ? bankChapters.map(c => String(c || '').trim()).filter(Boolean)
        : [];
      data.bankChapters = arr.length ? JSON.stringify(arr) : null;
    }
    if (bankCount !== undefined) data.bankCount = Math.max(0, Number(bankCount) || 0) || null;

    // If questions provided, replace them
    if (Array.isArray(questions)) {
      // Delete existing
      await prisma.question.deleteMany({ where: { testId: existing.id } });
      // Insert new
      const questionsData = questions.map((q, idx) => ({
        testId: existing.id,
        type: q.type || 'single_choice',
        textAr: q.textAr,
        textEn: q.textEn || null,
        hintAr: q.hint?.ar || null,
        hintEn: q.hint?.en || null,
        points: Number(q.points) || 1,
        order: idx,
        options: q.options ? JSON.stringify(q.options) : null,
        // b19 — صورة سؤال الرسم
        imageUrl: q.imageUrl || null,
        // b24 — مستوى صعوبة السؤال
        difficulty: q.difficulty || null,
        correctAnswer: q.correctAnswer !== undefined && q.correctAnswer !== null
          ? JSON.stringify(q.correctAnswer) : null,
      }));
      if (questionsData.length) {
        await prisma.question.createMany({ data: questionsData });
      }
    }

    const updated = await prisma.test.update({
      where: { id: existing.id },
      data,
      include: { questions: true },
    });

    return res.json({ test: serializeTest(updated, { includeCorrect: true }) });
  } catch (err) {
    console.error('Update test error:', err);
    return res.status(500).json({ error: err.message || 'Failed to update test' });
  }
});

/**
 * DELETE /api/tests/:id
 */
router.delete('/tests/:id', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/build', 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const existing = await prisma.test.findUnique({
      where: { id: req.params.id },
      include: { course: { select: { teacherId: true } } },
    });
    if (!existing) return res.status(404).json({ error: 'Test not found' });

    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: existing.courseId, teacherId: existing.course?.teacherId }))) {
      return res.status(403).json({ error: 'Not your test' });
    }
    if (req.user.role === 'ADMIN') {
      const allowed = await canManageCourse(req.user, existing.courseId);
      if (!allowed) return res.status(403).json({ error: 'Test out of your scope' });
    }

    await prisma.test.delete({ where: { id: existing.id } });
    return res.json({ ok: true });
  } catch (err) {
    console.error('Delete test error:', err);
    return res.status(500).json({ error: 'Failed to delete test' });
  }
});

// ============================================================================
// Routes — STUDENT (take a test)
// ============================================================================

/**
 * b19 — بناء ترتيب أسئلة المحاولة وخرائط خلط الخيارات:
 *   - questionCount > 0 وأقل من الإجمالي → اختيار عشوائي مختلف لكل محاولة
 *   - shuffleQuestions → خلط ترتيب العرض
 *   - shuffleAnswers → خلط الخيارات (الاختيار فقط): displayed[i] = original[perm[i]]
 * الترتيب يُخزن على المحاولة فيثبّت نفس الترتيب عند استئناف نفس المحاولة.
 */
function buildAttemptOrder(test, questions) {
  let selected = questions;
  if (test.questionCount > 0 && test.questionCount < questions.length) {
    // b24 — توجيه الصعوبة: سحب موزون بحيث متوسط الصعوبة ≈ النسبة المئوية،
    // وإلا فاختيار عشوائي متساوٍ كما هو.
    if (test.difficultyPercent != null && Number(test.difficultyPercent) > 0) {
      selected = selectByDifficulty(questions, test.questionCount, Number(test.difficultyPercent));
    } else {
      selected = shuffled(questions).slice(0, test.questionCount);
    }
  }
  let ordered = selected;
  if (test.shuffleQuestions) ordered = shuffled(selected);
  const questionOrder = ordered.map(q => q.id);
  const optionOrders = {};
  if (test.shuffleAnswers) {
    for (const q of ordered) {
      if ((q.type === 'single_choice' || q.type === 'multiple_choice')) {
        const opts = q.options ? JSON.parse(q.options) : [];
        if (opts.length > 1) optionOrders[q.id] = shuffled(opts.map((_, i) => i));
      }
    }
  }
  return { questionOrder, optionOrders };
}

/**
 * POST /api/tests/:id/start
 * Start a new attempt. Returns the attempt + questions (without answers).
 * b19 — يحترم questionCount/shuffle: يرجع الأسئلة المختارة فقط بترتيبها
 * المحفوظ على المحاولة + خرائط خلط الخيارات.
 */
router.post('/tests/:id/start', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.id },
      include: { questions: true, course: { select: { teacherId: true } } },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });
    if (test.status !== 'published') {
      return res.status(400).json({ error: 'Test is not published' });
    }

    // Check enrollment
    const enrolled = await isEnrolled(req.user.id, test.courseId);
    if (!enrolled) return res.status(403).json({ error: 'Not enrolled in this course' });

    // v122.1 — حارس بوابة الدفع الموحّد (دفع مكتمل أو كود سارٍ)
    const startGate = await paidGateOrError(req.user.id, test.courseId);
    if (startGate !== true) return res.status(startGate.status).json({ error: startGate.error, code: startGate.code });
    const now = new Date();
    if (test.startTime && now < test.startTime) {
      return res.status(400).json({ error: 'Test has not started yet' });
    }

    // v53 — السقف الفعلي = attemptsLimit + مجموع المنح (تدهور رشيق: بلا جدول = 0)
    const extraAttempts = await safeGrantExtras(test.id, req.user.id);

    // Resume existing in-progress attempt if any
    // v74 — الاستئناف قبل فحص نهاية النافذة: المحاولة الجارية تُستأنف دائماً
    // (طالب انقطع عنته النت أو أُغلق عليه الاختبار يستأنف من حيث انتهى)
    const existing = await prisma.testAttempt.findFirst({
      where: { testId: test.id, studentId: req.user.id, status: 'in_progress' },
      include: { answers: true },
    });
    if (existing) {
      // v74 — تعويض فجوة الانقطاع منذ آخر نبض قبل حساب المتبقي (تدهور رشيق:
      // بلا أعمدة v74 يفشل التحديث بهدوء ويبقى الحساب كما في ما قبل v74)
      const comp = computeDisconnectCompensation(test, existing, now);
      let fresh = existing;
      try {
        fresh = await prisma.testAttempt.update({
          where: { id: existing.id },
          data: {
            lastSeenAt: comp.patch.lastSeenAt,
            ...(comp.compensatedSec > 0 ? { extraTimeSec: comp.extraTimeSec } : {}),
          },
          include: { answers: true },
        });
      } catch (compErr) {
        console.error('v74 resume compensation failed (non-fatal):', compErr?.message || compErr);
      }
      // b19 — استئناف: إعادة الأسئلة بنفس الترتيب المحفوظ على المحاولة
      const orderIds = fresh.questionOrder ? JSON.parse(fresh.questionOrder) : null;
      const selectedQs = orderIds
        ? orderIds.map(id => test.questions.find(q => q.id === id)).filter(Boolean)
        : test.questions;
      const resumeTest = { ...test, questions: selectedQs };
      return res.json({
        attempt: serializeAttempt(fresh, { includeCorrect: false }),
        // v53 — إرفاق المنح ليعرض العميل السقف الفعلي عند الاستئناف
        test: { ...serializeTest(resumeTest, { includeCorrect: false }), extraAttempts },
        // v74 — الوقت المتبقي من الخادم (بعد التعويض) — العميل يعرضه كما هو
        remainingSec: computeRemainingSec(test, fresh, new Date()),
        compensatedSec: comp.compensatedSec,
      });
    }

    // v74 — فحص نهاية النافذة بعد الاستئناف: يحجب بدء محاولة جديدة فقط
    if (test.endTime && now > test.endTime) {
      return res.status(400).json({ error: 'Test has ended' });
    }

    // Check attempts limit
    if (test.attemptsLimit > 0) {
      const count = await prisma.testAttempt.count({
        where: { testId: test.id, studentId: req.user.id },
      });
      // v53 — السقف الفعلي يشمل المنح الإضافية (الحال 0 = غير محدود كما هو)
      if (count >= test.attemptsLimit + extraAttempts) {
        return res.status(400).json({ error: 'Maximum attempts reached' });
      }
    }

    // v34 — السحب التلقائي عند فتح الاختبار: إن كان الاختبار مفعّلاً بالسحب من
    // بنك المقرر (bankDraw) يختار البرنامج أسئلة هذه المحاولة من البنك حسب
    // الشابتير المخزنة + عدد السحب + توجيه الصعوبة — سحب جديد لكل طالب ولكل
    // محاولة. والمسحوبة تُنسخ إلى صفوف Question بعمود bankQuestionId (يمنع
    // تكرار نسخ نفس سؤال البنك) فتبقى الاستئناف/التسليم/التصحيح/النتائج
    // تعمل بلا أي تغيير. وإن فارغ البنك وقت الفتح ← المسار الكلاسيكي على
    // الأسئلة المرفقة بالاختبار (fallback).
    let questionOrder = null;
    let optionOrders = {};
    let selectedQs = null;
    if (test.bankDraw) {
      try {
        const chapters = parseBankChapters(test.bankChapters);
        // v35 — الحمالعة الموحدة: ملف البنك الخارجي (Drive/سحابي + كاش بالذاكرة)
        // أو القاعدة القديمة — نفس الشكل بنيوياً في الحالتين
        const { rows: pool } = await getBankPool(test.courseId, chapters);
        if (pool.length) {
          const { picked } = pickFromBankPool(pool, {
            count: test.bankCount || 0,
            percent: test.difficultyPercent,
          });
          if (picked.length) {
            // إعادة استخدام صفوف Question المنسوخة سابقاً من نفس أسئلة البنك
            const existingRows = await prisma.question.findMany({
              where: { testId: test.id, bankQuestionId: { in: picked.map(bq => bq.id) } },
              select: { id: true, bankQuestionId: true },
            });
            const byBankId = new Map(existingRows.map(r => [r.bankQuestionId, r.id]));
            // v35 — علاج بطء شاشة الأسئلة: الناقص يُنشأ بـ createMany دفعة واحدة
            // (رحلة واحدة إلى القاعدة بدل رحلة لكل سؤال — الفرق واضح جداً على
            // قواعد البيانات البعيدة مثل Neon/Supabase)
            const missing = picked.filter(bq => !byBankId.get(bq.id));
            if (missing.length) {
              let nextOrder = test.questions.reduce((m, q) => Math.max(m, q.order || 0), -1) + 1;
              await prisma.question.createMany({
                data: missing.map(bq => ({
                  testId: test.id,
                  bankQuestionId: bq.id,
                  type: bq.type,
                  textAr: bq.textAr,
                  textEn: bq.textEn || null,
                  hintAr: bq.hintAr || null,
                  hintEn: bq.hintEn || null,
                  points: Number(bq.points) || 1,
                  order: nextOrder++,
                  options: bq.options || null,
                  difficulty: bq.difficulty || null,
                  correctAnswer: bq.correctAnswer || null,
                })),
              });
              const createdRows = await prisma.question.findMany({
                where: { testId: test.id, bankQuestionId: { in: missing.map(bq => bq.id) } },
                select: { id: true, bankQuestionId: true },
              });
              for (const r of createdRows) {
                if (!byBankId.has(r.bankQuestionId)) byBankId.set(r.bankQuestionId, r.id);
              }
            }
            const finalIds = picked.map(bq => byBankId.get(bq.id)).filter(Boolean);
            const rows = await prisma.question.findMany({ where: { id: { in: finalIds } } });
            const rowMap = new Map(rows.map(r => [r.id, r]));
            let chosen = finalIds.map(id => rowMap.get(id)).filter(Boolean);
            // b19 التوافق — «عدد الأسئلة المعروض للطالب عشوائياً» يُطبَّق على المسحوب
            // إن ضُبط (0 = كل المسحوب) — بنفس منطق buildAttemptOrder الموزون بالصعوبة
            if (test.questionCount > 0 && test.questionCount < chosen.length) {
              chosen = (test.difficultyPercent != null && Number(test.difficultyPercent) > 0)
                ? selectByDifficulty(chosen, test.questionCount, Number(test.difficultyPercent))
                : shuffled(chosen).slice(0, test.questionCount);
            }
            if (test.shuffleQuestions) chosen = shuffled(chosen);
            if (test.shuffleAnswers) {
              for (const q of chosen) {
                if (q.type === 'single_choice' || q.type === 'multiple_choice') {
                  const opts = q.options ? JSON.parse(q.options) : [];
                  if (Array.isArray(opts) && opts.length > 1) optionOrders[q.id] = shuffled(opts.map((_, i) => i));
                }
              }
            }
            questionOrder = chosen.map(q => q.id);
            selectedQs = chosen;
          }
        }
      } catch (drawErr) {
        console.error('Bank draw failed (fallback to attached questions):', drawErr);
      }
    }
    if (!selectedQs) {
      // b19 — ترتيب هذه المحاولة (اختيار عشوائي + خلط) — المسار الثابت الكلاسيكي
      const legacy = buildAttemptOrder(test, test.questions);
      questionOrder = legacy.questionOrder;
      optionOrders = legacy.optionOrders;
      selectedQs = questionOrder.map(id => test.questions.find(q => q.id === id)).filter(Boolean);
    }
    if (!selectedQs.length) {
      return res.status(400).json({ error: 'Test has no questions. Upload the course bank or attach questions first.' });
    }

    // Create new attempt — maxScore على المجموعة المختارة فقط
    const attempt = await prisma.testAttempt.create({
      data: {
        testId: test.id,
        studentId: req.user.id,
        status: 'in_progress',
        maxScore: selectedQs.reduce((s, q) => s + (q.points || 0), 0),
        questionOrder: JSON.stringify(questionOrder),
        optionOrders: Object.keys(optionOrders).length ? JSON.stringify(optionOrders) : null,
      },
      include: { answers: true },
    });

    const startTest = { ...test, questions: selectedQs };
    return res.status(201).json({
      attempt: serializeAttempt(attempt, { includeCorrect: false }),
      // v53 — إرفاق المنح ليعرض العميل السقف الفعلي
      test: { ...serializeTest(startTest, { includeCorrect: false }), extraAttempts },
      // v74 — الوقت المتبقي من الخادم (محاولة جديدة = المدة كاملة)
      remainingSec: computeRemainingSec(test, attempt, new Date()),
      compensatedSec: 0,
    });
  } catch (err) {
    console.error('Start test error:', err);
    return res.status(500).json({ error: 'Failed to start test' });
  }
});

/**
 * POST /api/tests/:id/submit
 * Submit the in-progress attempt. Auto-grades objective questions.
 * Body: {
 *   responses: { questionId: response, ... },
 *   antiCheat?: {
 *     tabSwitchCount?: number,
 *     copyBlockedCount?: number,
 *     fullscreenExitCount?: number,
 *     events?: [{ type, ts }],
 *     autoSubmitted?: boolean,
 *   }
 * }
 */
router.post('/tests/:id/submit', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.id },
      include: { questions: true },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });

    const attempt = await prisma.testAttempt.findFirst({
      where: { testId: test.id, studentId: req.user.id, status: 'in_progress' },
    });
    if (!attempt) return res.status(400).json({ error: 'No in-progress attempt' });

    const { responses = {}, antiCheat = {}, answerFiles = {} } = req.body;

    // b19 — التصحيح على الأسئلة المختارة لهذه المحاولة فقط (وليس كل الأسئلة)
    let attemptQuestions = test.questions;
    try {
      const orderIds = attempt.questionOrder ? JSON.parse(attempt.questionOrder) : null;
      if (Array.isArray(orderIds) && orderIds.length) {
        const sel = orderIds.map(id => test.questions.find(q => q.id === id)).filter(Boolean);
        if (sel.length) attemptQuestions = sel;
      }
    } catch { /* ترتيب تالف → السلوك القديم */ }
    // تصحيح maxScore على المجموعة المختارة (توحيد المحاولات القديمة والجديدة)
    const attemptMaxScore = attemptQuestions.reduce((s, q) => s + (q.points || 0), 0);

    // Build answers — auto-grade objective questions
    let totalScore = 0;
    let hasManualGrading = false;
    const answersData = attemptQuestions.map(q => {
      const rawResponse = responses[q.id];
      const response = rawResponse === undefined ? null : rawResponse;
      const grade = autoGrade(q, response);

      // v29 — ملف إجابة الطالب (للسؤال المقالي فقط): خريطة answerFiles
      // من العميل تحكم: { questionId: { fileUrl, fileName } | null }
      // — الرابط يجب أن يكون https خارجياً (Cloudinary) أو /uploads/ محلياً
      let fileUrl = null;
      let fileName = null;
      if (q.type === 'essay' && answerFiles && Object.prototype.hasOwnProperty.call(answerFiles, q.id)) {
        const f = answerFiles[q.id];
        if (f && typeof f.fileUrl === 'string') {
          const url = f.fileUrl.trim();
          if (/^(https?:\/\/|\/uploads\/)/i.test(url)) {
            fileUrl = url.slice(0, 1024);
            fileName = String(f.fileName || '').trim().slice(0, 255) || null;
          }
        }
        // ملف مرفق بلا نص مكتوب → يبقى بلا تصحيح آلي (يدوي) ولا يُحسب خطأً تلقائياً
        if (fileUrl && grade.isCorrect === false &&
            !(typeof response === 'string' && response.trim())) {
          grade.isCorrect = null;
        }
      }

      if (grade.isCorrect === null) {
        hasManualGrading = true;
      }
      if (grade.isCorrect === true) {
        totalScore += grade.pointsAwarded;
      }
      return {
        attemptId: attempt.id,
        questionId: q.id,
        response: response === null ? null : JSON.stringify(response),
        isCorrect: grade.isCorrect,
        pointsAwarded: grade.pointsAwarded,
        fileUrl,
        fileName,
      };
    });

    // Delete previous answers (in case of re-submit)
    await prisma.answer.deleteMany({ where: { attemptId: attempt.id } });
    // Insert new
    await prisma.answer.createMany({ data: answersData });

    const percentage = attemptMaxScore > 0
      ? (totalScore / attemptMaxScore) * 100
      : 0;
    const passed = percentage >= test.passingScore;

    const updated = await prisma.testAttempt.update({
      where: { id: attempt.id },
      data: {
        status: hasManualGrading ? 'submitted' : 'graded',
        submittedAt: new Date(),
        gradedAt: hasManualGrading ? null : new Date(),
        score: totalScore,
        maxScore: attemptMaxScore,
        percentage,
        passed: hasManualGrading ? false : passed,
        // Anti-cheat telemetry
        tabSwitchCount: Number(antiCheat.tabSwitchCount) || 0,
        copyBlockedCount: Number(antiCheat.copyBlockedCount) || 0,
        fullscreenExitCount: Number(antiCheat.fullscreenExitCount) || 0,
        cheatingEvents: antiCheat.events
          ? JSON.stringify(antiCheat.events)
          : null,
        autoSubmitted: !!antiCheat.autoSubmitted,
      },
      include: { answers: { include: { question: true } }, student: true },
    });

    // Auto-issue certificate if applicable (only when fully graded + passed)
    let certificateIssued = null;
    if (!hasManualGrading && passed) {
      try {
        certificateIssued = await maybeIssueCertificate(updated, test);
      } catch (certErr) {
        console.error('Auto-certificate issuance failed:', certErr);
      }
    }

    // b19 — اختبار الدرس: الاجتياز يسجّل إتمام الاختبار ويشغّل الشلال
    // (الدرس يكتمل تلقائياً باكتمال كل عناصره: محتوى + مواد + اختبارات)
    let quizCompletion = null;
    if (!hasManualGrading && passed && test.lessonId) {
      try {
        quizCompletion = await completeQuizForStudent({ test, studentId: req.user.id });
      } catch (cascErr) {
        console.error('Quiz cascade failed (non-fatal):', cascErr);
      }
    }

    // v35 — نشر تلقائي لملف النتائج على التخزين السحابي بعد كل تسليم
    // (غير معيق — فشله لا يمسّ استجابة التسليم إطلاقاً، ومخنوق 60 ثانية/اختبار)
    try {
      autoPublishResults(test.id);
    } catch { /* غير حرج */ }

    // v46 — لقطة المحاولة كاملة على Google Drive (أسئلة + إجابات + نتيجة)
    // غير معيقة: فشلها لا يمسّ استجابة الطالب إطلاقاً، وبلا مفاتيح Drive تُتخطى بصمت
    try {
      snapshotAttemptById(updated.id, { background: true });
    } catch { /* غير حرج */ }

    return res.json({
      attempt: serializeAttempt(updated, { includeCorrect: test.showAnswers }),
      certificate: certificateIssued ? { id: certificateIssued.id, verifyCode: certificateIssued.verifyCode } : null,
      // b19 — حالة إتمام الدرس لتحديث شريط المناهج فوراً
      lessonCompletedIds: quizCompletion?.lessonCompletedIds || [],
      enrollmentProgress: quizCompletion?.progress ?? null,
      message: hasManualGrading
        ? 'Test submitted. Some questions require teacher grading.'
        : 'Test submitted and graded automatically.',
    });
  } catch (err) {
    console.error('Submit test error:', err);
    return res.status(500).json({ error: 'Failed to submit test' });
  }
});

/**
 * v74 — POST /api/tests/:id/save
 * حفظ تقدّم المحاولة الجارية (مزامنة الإجابات + نبض الحضور) — عمود فقري
 * لمرونة الانقطاع: العميل يستدعيها عند كل تغيير إجابة (بتثبيت قصير) وكل
 * ~25 ثانية وعند إخفاء الصفحة (beacon keepalive)، فعند قطع الشبكة أو
 * تحديث الصفحة أو إغلاقها تُستأنف المحاولة بكل ما كُتب ويعاد زمن القطع.
 * Body: { responses?: { questionId: response } }
 *   - المحاولة تُحل من هوية التوكن حصراً (لا معرف محاولة من الجسم إطلاقاً).
 *   - upsert غير مدمّر: يكتب المرسل فقط ولا يحذف بقية الإجابات،
 *     والتصحيح حصراً عند submit — هذا المسار حفظ لا تقييم.
 * يرجع: { saved, remainingSec, compensatedSec }
 */
router.post('/tests/:id/save', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.id },
      include: { questions: { select: { id: true } } },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });

    const attempt = await prisma.testAttempt.findFirst({
      where: { testId: test.id, studentId: req.user.id, status: 'in_progress' },
    });
    if (!attempt) return res.status(400).json({ error: 'No in-progress attempt' });

    const body = req.body || {};
    const responses = (body.responses && typeof body.responses === 'object' && !Array.isArray(body.responses))
      ? body.responses
      : {};

    // أسئلة هذا الاختبار فقط + سقف رشيق ضد الطوفان
    const validIds = new Set(test.questions.map(q => q.id));
    const entries = Object.entries(responses)
      .filter(([qid]) => validIds.has(String(qid)))
      .slice(0, 400);

    let saved = 0;
    if (entries.length) {
      await prisma.$transaction(entries.map(([qid, value]) =>
        prisma.answer.upsert({
          where: { attemptId_questionId: { attemptId: attempt.id, questionId: String(qid) } },
          update: { response: value === null ? null : JSON.stringify(value) },
          create: {
            attemptId: attempt.id,
            questionId: String(qid),
            response: value === null ? null : JSON.stringify(value),
          },
        })
      ));
      saved = entries.length;
    }

    // نبض الحضور + تعويض فجوة الانقطاع منذ آخر نبض (تدهور رشيق: بلا أعمدة
    // v74 يفشل التحديث بهدوء ويبقى سلوك الحفظ نفسه سليماً)
    const comp = computeDisconnectCompensation(test, attempt);
    let compensatedSec = 0;
    try {
      await prisma.testAttempt.update({
        where: { id: attempt.id },
        data: {
          lastSeenAt: comp.patch.lastSeenAt,
          ...(comp.compensatedSec > 0 ? { extraTimeSec: comp.extraTimeSec } : {}),
        },
      });
      compensatedSec = comp.compensatedSec;
    } catch (compErr) {
      console.error('v74 save compensation failed (non-fatal):', compErr?.message || compErr);
    }

    const fresh = compensatedSec > 0 ? { ...attempt, extraTimeSec: comp.extraTimeSec } : attempt;
    return res.json({
      saved,
      remainingSec: computeRemainingSec(test, fresh, new Date()),
      compensatedSec,
    });
  } catch (err) {
    console.error('Save progress error:', err);
    return res.status(500).json({ error: 'Failed to save progress' });
  }
});

/**
 * v35 — POST /api/tests/:id/results/publish
 * «نتائج الطلاب تُخزَّن على التخزين السحابي لا على Vercel»: توليد ملف Excel
 * بنتائج الاختبار (المحاولات + الإجابات + أسئلة الاختبار) ورفعه على Cloudinary
 * (raw) برابط ثابت، وتحديث resultsUrl/resultsAt/resultsCount على الاختبار.
 * استجابة GET /tests/:id وقائمة الاختبارات تحملان الحقول تلقائياً.
 *   - بلا مفاتيح Cloudinary ← 400 { code:'NO_CLOUD', enabled:false } (لطف لا فشل)
 *   - بلا محاولات بعد      ← 400 { code:'NO_ATTEMPTS' }
 * يرجع: { url, at, attempts, enabled: true }
 */
router.post('/tests/:id/results/publish', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm(['teach_tests/results', 'teach_tests/build'], 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.id },
      include: { course: { select: { teacherId: true } } },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });
    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: test.courseId, teacherId: test.course?.teacherId }))) {
      return res.status(403).json({ error: 'Not your test' });
    }
    if (req.user.role === 'ADMIN' && !(await canManageCourse(req.user, test.courseId))) {
      return res.status(403).json({ error: 'Test out of your scope' });
    }
    if (!cloudReady()) {
      return res.status(400).json({
        code: 'NO_CLOUD', enabled: false,
        error: 'Cloud storage is not configured (CLOUDINARY_* env vars) | مفاتيح التخزين السحابي غير مهيأة على الخادم',
      });
    }
    const { url, at, attempts } = await publishTestResults(test.id);
    return res.json({ url, at, attempts, enabled: true });
  } catch (err) {
    if (err?.code === 'NO_ATTEMPTS') {
      return res.status(400).json({ code: 'NO_ATTEMPTS', error: 'No attempts to publish yet | لا توجد محاولات بعد لإنشاء ملف النتائج' });
    }
    console.error('Results publish error:', err?.code || err?.message);
    return res.status(500).json({ error: err?.message || 'Failed to publish results' });
  }
});

/**
 * v35 — GET /api/tests/:id/results/status
 * فحص خفيف لشاشة النتائج: هل النشر السحابي متاح؟ وما آخر ملف منشور؟
 */
router.get('/tests/:id/results/status', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests', ['manage_courses', 'view_reports']), async (req, res) => {
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.id },
      select: { id: true, courseId: true, resultsUrl: true, resultsAt: true, resultsCount: true, course: { select: { teacherId: true } } },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });
    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: test.courseId, teacherId: test.course?.teacherId }))) {
      return res.status(403).json({ error: 'Not your test' });
    }
    return res.json({
      enabled: cloudReady(),
      resultsUrl: test.resultsUrl || null,
      resultsAt: test.resultsAt || null,
      resultsCount: test.resultsCount ?? null,
    });
  } catch (err) {
    console.error('Results status error:', err);
    return res.status(500).json({ error: 'Failed to load results status' });
  }
});

/**
 * v29 — POST /api/attempts/:attemptId/answer-file
 * رفع ملف إجابة الطالب لسؤال مقالي أثناء محاولة جارية
 * (pdf/doc(x)/ppt(x)/xls(x)/صور/txt/أرشيف — بلا فيديو/صوت).
 *
 * multipart fields: file (الملف) + questionId (سؤال مقالي من نفس الاختبار).
 * يُسجَّل الملف فوراً على صف الإجابة (upsert بلا response) كي يبقى موجوداً
 * عند استئناف المحاولة بعد تحديث الصفحة، ثم عند التسليم تُحدّث خريطة
 * answerFiles من العميل القيم النهائية (null = أزال الطالب الملف).
 * المحاولة يجب أن تكون لمقدَم هذا الطالب وغير مسلَّمة بعد.
 */
router.post('/attempts/:attemptId/answer-file', requireAuth, requireRole('STUDENT'), uploadAnswer.single('file'), async (req, res) => {
  try {
    const attempt = await prisma.testAttempt.findUnique({
      where: { id: req.params.attemptId },
      select: { id: true, testId: true, studentId: true, status: true },
    });
    if (!attempt) return res.status(404).json({ error: 'Attempt not found' });
    if (attempt.studentId !== req.user.id) return res.status(403).json({ error: 'Not your attempt' });
    if (attempt.status !== 'in_progress') return res.status(400).json({ error: 'Attempt is not in progress' });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const { questionId } = req.body;
    if (!questionId) return res.status(400).json({ error: 'questionId is required' });
    const q = await prisma.question.findFirst({
      where: { id: String(questionId), testId: attempt.testId },
      select: { id: true, type: true },
    });
    if (!q) return res.status(400).json({ error: 'Question not in this test' });
    if (q.type !== 'essay') return res.status(400).json({ error: 'Answer files are only allowed for essay questions' });

    const fileUrl = String(
      /^https?:\/\//.test(req.file.path || '')
        ? req.file.path // Cloudinary secure URL
        : `/uploads/${path.basename(req.file.path)}` // محلي — يُخدَم عبر express.static('/uploads')
    ).slice(0, 1024);
    const fileName = String(req.file.originalname || '').slice(0, 255);
    if (!fileUrl) return res.status(500).json({ error: 'Upload produced no URL' });

    // تسجيل فوري على صف الإجابة (بلا response) — يبقى الملف عند الاستئناف
    await prisma.answer.upsert({
      where: { attemptId_questionId: { attemptId: attempt.id, questionId: q.id } },
      update: { fileUrl, fileName },
      create: { attemptId: attempt.id, questionId: q.id, fileUrl, fileName },
    });

    return res.json({ fileUrl, fileName, size: req.file.size ?? null });
  } catch (err) {
    console.error('Answer file upload error:', err);
    return res.status(500).json({ error: 'Failed to upload answer file' });
  }
});

/**
 * GET /api/student/tests
 * List all tests available to the student (across all enrolled courses).
 */
router.get('/student/tests', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const enrollments = await prisma.enrollment.findMany({
      where: { studentId: req.user.id, removedAt: null }, // v87 — اختبارات المقررات الفعالة فقط
      select: { courseId: true },
    });
    const courseIds = enrollments.map(e => e.courseId);

    const tests = await prisma.test.findMany({
      where: { courseId: { in: courseIds }, status: 'published' },
      orderBy: { createdAt: 'desc' },
      include: {
        course: { select: { titleAr: true, titleEn: true } },
        attempts: { where: { studentId: req.user.id } },
      },
    });

    // v53 — منح المحاولات الإضافية لهذا الطالب (مجمعة لكل اختبار — تدهور رشيق)
    const grantMap = await safeGrantExtrasByTest(tests.map(t => t.id), req.user.id);

    return res.json({
      tests: tests.map(t => ({
        id: t.id,
        courseId: t.courseId,
        courseTitle: { ar: t.course.titleAr, en: t.course.titleEn || t.course.titleAr },
        title: { ar: t.titleAr, en: t.titleEn || t.titleAr },
        description: { ar: t.descAr, en: t.descEn },
        durationMin: t.durationMin,
        passingScore: t.passingScore,
        attemptsLimit: t.attemptsLimit,
        // v53 — مجموع المنح الإضافية لهذا الطالب على هذا الاختبار
        extraAttempts: grantMap.get(t.id) || 0,
        startTime: t.startTime,
        endTime: t.endTime,
        attemptsCount: t.attempts.length,
        attempts: t.attempts.map(a => ({
          id: a.id,
          status: a.status,
          percentage: a.percentage,
          passed: a.passed,
          submittedAt: a.submittedAt,
        })),
      })),
    });
  } catch (err) {
    console.error('List student tests error:', err);
    return res.status(500).json({ error: 'Failed to fetch student tests' });
  }
});

/**
 * GET /api/student/attempts
 * List all attempts by the current student.
 */
router.get('/student/attempts', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const attempts = await prisma.testAttempt.findMany({
      where: { studentId: req.user.id },
      orderBy: { startedAt: 'desc' },
      include: {
        test: {
          select: {
            id: true, titleAr: true, titleEn: true,
            courseId: true,
            course: { select: { titleAr: true, titleEn: true } },
          },
        },
      },
    });

    return res.json({
      attempts: attempts.map(a => ({
        id: a.id,
        testId: a.testId,
        status: a.status,
        startedAt: a.startedAt,
        submittedAt: a.submittedAt,
        gradedAt: a.gradedAt,
        score: a.score,
        maxScore: a.maxScore,
        percentage: a.percentage,
        passed: a.passed,
        feedback: { ar: a.feedbackAr, en: a.feedbackEn },
        // v46 — أعلام الأرشفة في قائمة محاولات الطالب
        answersArchived: !!a.answersArchived,
        onDrive: !!a.archiveFileId,
        test: {
          id: a.test.id,
          title: { ar: a.test.titleAr, en: a.test.titleEn || a.test.titleAr },
          courseId: a.test.courseId,
          courseTitle: { ar: a.test.course.titleAr, en: a.test.course.titleEn || a.test.course.titleAr },
        },
      })),
    });
  } catch (err) {
    console.error('List student attempts error:', err);
    return res.status(500).json({ error: 'Failed to fetch attempts' });
  }
});

/**
 * b19 — GET /api/student/quiz-progress?courseId=
 * حالة الطالب على اختبارات الدروس في مقرر واحد (تغذي شريط المناهج):
 *   { quizzes: [{ testId, attemptsUsed, bestPercentage, passed, completed, inProgress }] }
 */
router.get('/student/quiz-progress', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const { courseId } = req.query;
    if (!courseId) return res.status(400).json({ error: 'courseId is required' });

    const enrolled = await isEnrolled(req.user.id, String(courseId));
    if (!enrolled) return res.json({ quizzes: [] });

    const [quizzes, attempts] = await Promise.all([
      prisma.test.findMany({
        // v42 — كل اختبارات المقرر المنشورة (وليس اختبارات الدروس فقط):
        // قسم «اختبارات المقرر» في شريط المناهج يغذيه نفس نداء التقدم —
        // غير المرتبط بدرس كان مستبعداً فلا يظهر فيه أي سطر محاولات/أفضل نتيجة
        where: { courseId: String(courseId), status: 'published' },
        select: { id: true },
      }),
      prisma.testAttempt.findMany({
        where: { studentId: req.user.id, test: { courseId: String(courseId) } },
        select: { testId: true, status: true, percentage: true, passed: true },
        orderBy: { startedAt: 'asc' },
      }),
    ]);

    // v53 — منح المحاولات الإضافية لهذا الطالب على اختبارات المقرر (تدهور رشيق)
    const grantMap = await safeGrantExtrasByTest(quizzes.map(q => q.id), req.user.id);

    const list = quizzes.map(q => {
      const mine = attempts.filter(a => a.testId === q.id);
      const best = mine.reduce((mx, a) => Math.max(mx, a.percentage || 0), 0);
      const gradedPassed = mine.some(a => a.passed);
      const inProgress = mine.some(a => a.status === 'in_progress');
      return {
        testId: q.id,
        attemptsUsed: mine.length,
        // v53 — المنح الإضافية لهذا الاختبار (توسع سقف attemptsLimit في العميل)
        extraAttempts: grantMap.get(q.id) || 0,
        bestPercentage: Math.round(best * 10) / 10,
        passed: gradedPassed,
        inProgress,
        // completed = اجتياز فعلي (بعد التصحيح) — يغذي دائرة الإتمام
        completed: gradedPassed,
      };
    });

    return res.json({ quizzes: list });
  } catch (err) {
    console.error('Student quiz progress error:', err);
    return res.status(500).json({ error: 'Failed to fetch quiz progress' });
  }
});

/**
 * GET /api/attempts/:id
 * Get one attempt (with answers). Student sees their own; teacher/admin/owner see any in scope.
 */
router.get('/attempts/:id', requireAuth, async (req, res) => {
  try {
    const attempt = await prisma.testAttempt.findUnique({
      where: { id: req.params.id },
      include: {
        answers: { include: { question: true } },
        student: true,
        test: { include: { course: { select: { teacherId: true } } } },
      },
    });
    if (!attempt) return res.status(404).json({ error: 'Attempt not found' });

    let includeCorrect = false;
    if (req.user.role === 'STUDENT') {
      if (attempt.studentId !== req.user.id) {
        return res.status(403).json({ error: 'Not your attempt' });
      }
      // Show correct answers only if test.showAnswers AND attempt is graded/submitted
      if (attempt.test.showAnswers && attempt.status !== 'in_progress') {
        includeCorrect = true;
      }
    } else if (req.user.role === 'TEACHER') {
      if (!(await isCourseStaff(req.user, { id: attempt.test.courseId, teacherId: attempt.test.course?.teacherId }))) {
        return res.status(403).json({ error: 'Not your test' });
      }
      includeCorrect = true;
    } else if (req.user.role === 'ADMIN') {
      const allowed = await canManageCourse(req.user, attempt.test.courseId);
      if (!allowed) return res.status(403).json({ error: 'Out of your scope' });
      includeCorrect = true;
    } else {
      includeCorrect = true; // owner
    }

    // v46 — محاولة مفرّغة (إجاباتها مؤرشفة على Drive) ← العرض يعود من اللقطة شفافاً
    // (المحاولات الجارية لا تدخل المسار أبداً — لقطاتها لا تُلتقط أصلاً)
    let finalAttempt = attempt;
    if (attempt.status !== 'in_progress' && attempt.archiveFileId
        && (attempt.answersArchived || !attempt.answers?.length)) {
      try {
        finalAttempt = await attachArchivedAnswers(attempt);
      } catch (e) {
        return res.status(503).json({
          code: e?.code || 'DRIVE_UNAVAILABLE',
          ar: 'تعذر جلب الإجابات المؤرشفة من Google Drive الآن — حاول مرة أخرى أو راجع دليل الأرشفة',
          en: 'Could not fetch archived answers from Google Drive — please retry or check the archive guide',
        });
      }
    }

    return res.json({ attempt: serializeAttempt(finalAttempt, { includeCorrect }) });
  } catch (err) {
    console.error('Get attempt error:', err);
    return res.status(500).json({ error: 'Failed to fetch attempt' });
  }
});

// ============================================================================
// Routes — TEACHER (view attempts + grade)
// ============================================================================

/**
 * GET /api/tests/:id/attempts
 * List all attempts for a test. Teacher/admin/owner only.
 */
router.get('/tests/:id/attempts', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/attempt_monitor', ['manage_courses', 'view_reports']), async (req, res) => { // v97 — بالفرعيات
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.id },
      include: { course: { select: { teacherId: true } } },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });

    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: test.courseId, teacherId: test.course?.teacherId }))) {
      return res.status(403).json({ error: 'Not your test' });
    }
    if (req.user.role === 'ADMIN') {
      const allowed = await canManageCourse(req.user, test.courseId);
      if (!allowed) return res.status(403).json({ error: 'Out of your scope' });
    }

    const attempts = await prisma.testAttempt.findMany({
      where: { testId: test.id },
      orderBy: { startedAt: 'desc' },
      include: {
        student: {
          select: { id: true, nameAr: true, nameEn: true, username: true, email: true },
        },
      },
    });

    return res.json({
      attempts: attempts.map(a => ({
        id: a.id,
        status: a.status,
        startedAt: a.startedAt,
        submittedAt: a.submittedAt,
        gradedAt: a.gradedAt,
        score: a.score,
        maxScore: a.maxScore,
        percentage: a.percentage,
        passed: a.passed,
        // Anti-cheat summary
        tabSwitchCount: a.tabSwitchCount || 0,
        copyBlockedCount: a.copyBlockedCount || 0,
        fullscreenExitCount: a.fullscreenExitCount || 0,
        autoSubmitted: a.autoSubmitted || false,
        // v46 — أعلام الأرشفة على Drive
        answersArchived: !!a.answersArchived,
        onDrive: !!a.archiveFileId,
        student: {
          id: a.student.id,
          name: { ar: a.student.nameAr, en: a.student.nameEn || a.student.nameAr },
          username: a.student.username,
          email: a.student.email,
        },
      })),
    });
  } catch (err) {
    console.error('List attempts error:', err);
    return res.status(500).json({ error: 'Failed to fetch attempts' });
  }
});

// ============================================================================
// v53 — إدارة محاولات الطلاب من شاشة النتائج (للمعلم والأدمن في النطاق والمالك):
//   1) زيادة عدد المحاولات لطالب أو أكثر (منح +N فوق الحد العام — جدول AttemptGrant)
//   2) حذف محاولات طالب أو أكثر والبدء من جديد (ذرّية — تشمل شهادات الاختبار لهم)
//   3) إعادة فتح الاختبار (status closed ← published + إزالة موعد انتهٍ فائت)
// كلها طاقم فقط، والطالب ممنوع تماماً. قراءة المنح في مسارات الطالب بتدهور رشيق.
// ============================================================================

/** حارس مشترك: جلب الاختبار + التحقق من نطاق الطاقم (نمط GET /tests/:id/attempts نفسه) */
async function loadTestForStaff(req, res) {
  const test = await prisma.test.findUnique({
    where: { id: req.params.id },
    include: { course: { select: { teacherId: true } } },
  });
  if (!test) { res.status(404).json({ error: 'Test not found' }); return null; }
  if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: test.courseId, teacherId: test.course?.teacherId }))) {
    res.status(403).json({ error: 'Not your test' }); return null;
  }
  if (req.user.role === 'ADMIN') {
    const allowed = await canManageCourse(req.user, test.courseId);
    if (!allowed) { res.status(403).json({ error: 'Out of your scope' }); return null; }
  }
  return test;
}

function serializeGrant(g) {
  return {
    id: g.id,
    testId: g.testId,
    studentId: g.studentId,
    extraAttempts: g.extraAttempts,
    reason: g.reason || null,
    grantedBy: g.grantedBy || null,
    createdAt: g.createdAt,
    student: {
      id: g.student.id,
      name: { ar: g.student.nameAr, en: g.student.nameEn || g.student.nameAr },
      username: g.student.username,
      email: g.student.email,
    },
  };
}

/** v53 — تطبيع قائمة معرفات الطلاب من الطلب (دفعة أو مفرد للتوافق) مع التحقق */
function parseStudentIds(body) {
  let ids = [];
  if (Array.isArray(body?.studentIds)) ids = body.studentIds;
  else if (body?.studentId) ids = [body.studentId];
  if (!ids.length || !ids.every(x => typeof x === 'string' && x.trim())) return null;
  if (ids.length > 200) return null;
  return [...new Set(ids)]; // إزالة التكرار — عملية واحدة لكل طالب في الطلب
}

/**
 * GET /api/tests/:id/attempt-grants
 * قائمة المنح الإضافية للاختبار + الحد العام (لعرضها في شاشة النتائج). الطاقم فقط.
 */
router.get('/tests/:id/attempt-grants', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests', ['manage_courses', 'view_reports']), async (req, res) => {
  try {
    const test = await loadTestForStaff(req, res);
    if (!test) return;
    const grants = await prisma.attemptGrant.findMany({
      where: { testId: test.id },
      orderBy: { createdAt: 'desc' },
      include: { student: { select: { id: true, nameAr: true, nameEn: true, username: true, email: true } } },
    });
    return res.json({ attemptsLimit: test.attemptsLimit, grants: grants.map(serializeGrant) });
  } catch (err) {
    console.error('List attempt grants error:', err);
    return res.status(500).json({ error: 'Failed to fetch attempt grants' });
  }
});

/**
 * POST /api/tests/:id/attempt-grants
 * v53 — منح محاولات إضافية لطالب أو أكثر في طلب واحد فوق الحد العام.
 * Body: { studentIds: [] } أو { studentId } + extraAttempts?: 1..50 (افتراضي 1) + reason?: string
 * ذرّية كاملة: أي طالب غير صالح يفشل الطلب كله بلا أي منحة جزئية.
 */
router.post('/tests/:id/attempt-grants', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/build', 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const test = await loadTestForStaff(req, res);
    if (!test) return;
    const body = req.body || {};
    const rawExtra = (body.extraAttempts !== undefined) ? body.extraAttempts : 1;
    const extra = Number(rawExtra);
    if (!Number.isInteger(extra) || extra < 1 || extra > 50) {
      return res.status(400).json({ error: 'extraAttempts must be an integer between 1 and 50' });
    }
    const cleanReason = String(body.reason || '').trim().slice(0, 300) || null;

    const ids = parseStudentIds(body);
    if (!ids) {
      return res.status(400).json({ error: 'studentId or studentIds (array of ids, max 200) is required' });
    }

    // فحص جماعي: كل المعرّفات طلاب حقيقيون وملتحقون بمقرر الاختبار (استعلامان)
    const students = await prisma.user.findMany({
      where: { id: { in: ids }, role: 'STUDENT', deletedAt: null }, // v86 — المحذوف خارج المنح
      select: { id: true, nameAr: true, nameEn: true, username: true, email: true },
    });
    if (students.length !== ids.length) {
      return res.status(400).json({ error: 'One or more students not found' });
    }
    const enrollments = await prisma.enrollment.findMany({
      where: { courseId: test.courseId, studentId: { in: ids }, removedAt: null }, // v87 — المنح للمسجلين فعلاً حصراً
      select: { studentId: true },
    });
    if (enrollments.length !== ids.length) {
      return res.status(400).json({ error: 'One or more students are not enrolled in this course' });
    }

    // الإنشاء في معاملة واحدة: ذرّية كاملة أو فشل كامل (لا منح جزئية)
    const created = await prisma.$transaction(
      ids.map(studentId => prisma.attemptGrant.create({
        data: {
          testId: test.id,
          studentId,
          extraAttempts: extra,
          reason: cleanReason,
          grantedBy: req.user.id,
        },
        include: { student: { select: { id: true, nameAr: true, nameEn: true, username: true, email: true } } },
      }))
    );
    const ser = created.map(serializeGrant);
    return res.status(201).json({ grants: ser, count: ser.length, grant: ser[0] });
  } catch (err) {
    console.error('Create attempt grant error:', err);
    return res.status(500).json({ error: 'Failed to create attempt grant' });
  }
});

/**
 * DELETE /api/tests/:id/attempt-grants/:grantId
 * إلغاء منحة (خطأ إدخال مثلاً) — يعيد السقف إلى ما قبله فوراً.
 */
router.delete('/tests/:id/attempt-grants/:grantId', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/build', 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const test = await loadTestForStaff(req, res);
    if (!test) return;
    const del = await prisma.attemptGrant.deleteMany({
      where: { id: req.params.grantId, testId: test.id },
    });
    if (del.count === 0) return res.status(404).json({ error: 'Grant not found' });
    return res.json({ ok: true });
  } catch (err) {
    console.error('Delete attempt grant error:', err);
    return res.status(500).json({ error: 'Failed to delete attempt grant' });
  }
});

/**
 * v53 — DELETE /api/tests/:id/attempts
 * حذف محاولات طالب أو أكثر في هذا الاختبار والبدء من جديد (ذرّية):
 *   - تحذف كل محاولاتهم (بكل إجاباتها — Cascade) وشهادات هذا الاختبار لهم
 *     (شهادة بدون محاولتها المصدر تكون يتيمة) — عدّاد المحاولات يعود صفراً
 *     فيُعاد فتح زر البدء فوراً.
 *   - QuizProgress (إتمام اختبارات الدروس) لا يُمس عمداً — إتمام الدروس سجل
 *     تدفق مستقل؛ وحذف المحاولات لا يعيد فتح ما أُنجز سابقاً.
 *   - أرشيف Drive إن وُجد يبقى كما هو (توثيق خارج القاعدة).
 * Body: { studentIds: [] } أو { studentId } — الطاقم فقط.
 */
router.delete('/tests/:id/attempts', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/build', 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const test = await loadTestForStaff(req, res);
    if (!test) return;
    const ids = parseStudentIds(req.body || {});
    if (!ids) {
      return res.status(400).json({ error: 'studentId or studentIds (array of ids, max 200) is required' });
    }
    const students = await prisma.user.findMany({
      where: { id: { in: ids }, role: 'STUDENT', deletedAt: null }, // v86 — المحذوف خارج المنح
      select: { id: true },
    });
    if (students.length !== ids.length) {
      return res.status(400).json({ error: 'One or more students not found' });
    }
    const result = await prisma.$transaction(async (tx) => {
      // 1) شهادات هذا الاختبار للمحددين (أولاً — لا يتيمة بعد حذف المصدر)
      const certs = await tx.certificate.deleteMany({
        where: { testId: test.id, studentId: { in: ids } },
      });
      // 2) كل محاولات المحددين في هذا الاختبار (الإجابات تُحذف Cascade)
      const del = await tx.testAttempt.deleteMany({
        where: { testId: test.id, studentId: { in: ids } },
      });
      return { certs: certs.count, attempts: del.count };
    });
    return res.json({
      ok: true,
      deletedAttempts: result.attempts,
      deletedCertificates: result.certs,
    });
  } catch (err) {
    console.error('Delete attempts error:', err);
    return res.status(500).json({ error: 'Failed to delete attempts' });
  }
});

/**
 * v53 — POST /api/tests/:id/reopen
 * إعادة فتح الاختبار: status closed ← published + إن كان موعد الانتهاء فائتاً
 * يُزال (يصبح مفتوحاً بلا نهاية) — نقرة واحدة من شاشة النتائج. الطاقم فقط.
 */
router.post('/tests/:id/reopen', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/build', 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const test = await loadTestForStaff(req, res);
    if (!test) return;
    const data = { status: 'published' };
    let clearedSchedule = false;
    if (test.endTime && test.endTime < new Date()) {
      data.endTime = null;
      clearedSchedule = true;
    }
    const updated = await prisma.test.update({ where: { id: test.id }, data });
    return res.json({ ok: true, clearedSchedule, test: serializeTest(updated, { includeCorrect: true }) });
  } catch (err) {
    console.error('Reopen test error:', err);
    return res.status(500).json({ error: 'Failed to reopen test' });
  }
});

/**
 * PATCH /api/tests/:id/attempts/:attemptId/grade
 * Manually grade subjective answers and finalize the attempt.
 * Body: {
 *   grades: [{ questionId, pointsAwarded, isCorrect, teacherComment }],
 *   feedbackAr, feedbackEn
 * }
 */
router.patch('/tests/:id/attempts/:attemptId/grade', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/gradebook', 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.id },
      include: { course: { select: { teacherId: true } }, questions: true },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });

    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: test.courseId, teacherId: test.course?.teacherId }))) {
      return res.status(403).json({ error: 'Not your test' });
    }
    if (req.user.role === 'ADMIN') {
      const allowed = await canManageCourse(req.user, test.courseId);
      if (!allowed) return res.status(403).json({ error: 'Out of your scope' });
    }

    let attempt = await prisma.testAttempt.findUnique({
      where: { id: req.params.attemptId },
      include: { answers: true },
    });
    if (!attempt || attempt.testId !== test.id) {
      return res.status(404).json({ error: 'Attempt not found' });
    }

    // v46 — محاولة مفرّغة؟ تُعاد إجاباتها من لقطة Drive أولاً ثم يُكمل التصحيح طبيعياً
    if (attempt.answersArchived) {
      try {
        await restoreAttemptAnswersById(attempt.id);
        attempt = await prisma.testAttempt.findUnique({
          where: { id: attempt.id },
          include: { answers: true },
        });
      } catch (e) {
        return res.status(503).json({
          code: e?.code || 'DRIVE_UNAVAILABLE',
          ar: 'تعذر استعادة الإجابات المؤرشفة من Google Drive للتصحيح — حاول مرة أخرى',
          en: 'Could not restore archived answers from Google Drive for grading — please retry',
        });
      }
    }

    const { grades = [], feedbackAr, feedbackEn } = req.body;

    // Apply manual grades
    let totalScore = 0;
    // Start from auto-graded objective answers
    const autoGradedScores = {};
    for (const ans of attempt.answers) {
      const q = test.questions.find(qq => qq.id === ans.questionId);
      if (!q) continue;
      // Objective questions: keep auto-grade
      // b19 — matching/fill_blank تُصحح تلقائياً عند التسليم وتُحفظ درجتها هنا كذلك
      if (['single_choice', 'multiple_choice', 'true_false', 'short_answer', 'matching', 'fill_blank'].includes(q.type)) {
        autoGradedScores[ans.questionId] = ans.pointsAwarded;
        totalScore += ans.pointsAwarded;
      }
    }

    // Apply manual grades (for subjective questions, or override objective)
    const gradesByQuestion = {};
    for (const g of grades) {
      gradesByQuestion[g.questionId] = g;
    }
    for (const ans of attempt.answers) {
      const g = gradesByQuestion[ans.questionId];
      if (!g) continue;
      const q = test.questions.find(qq => qq.id === ans.questionId);
      if (!q) continue;
      // Only update subjective questions manually (essay, drawing, short_answer if no auto-match)
      if (q.type === 'essay' || q.type === 'drawing' || q.type === 'short_answer') {
        const pts = Math.max(0, Math.min(q.points, Number(g.pointsAwarded) || 0));
        await prisma.answer.update({
          where: { id: ans.id },
          data: {
            pointsAwarded: pts,
            isCorrect: g.isCorrect ?? (pts === q.points ? true : (pts === 0 ? false : null)),
            teacherComment: g.teacherComment || null,
          },
        });
        totalScore += pts;
      }
    }

    const percentage = attempt.maxScore > 0
      ? (totalScore / attempt.maxScore) * 100
      : 0;
    const passed = percentage >= test.passingScore;

    const updated = await prisma.testAttempt.update({
      where: { id: attempt.id },
      data: {
        status: 'graded',
        gradedAt: new Date(),
        gradedBy: req.user.id,
        score: totalScore,
        percentage,
        passed,
        feedbackAr: feedbackAr || null,
        feedbackEn: feedbackEn || null,
      },
      include: { answers: { include: { question: true } }, student: true },
    });

    // Auto-issue certificate if test.autoCertificate is on and the student passed
    let certificateIssued = null;
    if (passed) {
      try {
        certificateIssued = await maybeIssueCertificate(updated, test);
      } catch (certErr) {
        console.error('Auto-certificate issuance failed (manual grade):', certErr);
      }
    }

    // b19 — التصحيح اليدوي قد يجعل المحاولة مجتازة (أسئلة مقالية/رسم):
    // سجّل إتمام الاختبار وشغّل الشلال على درسه
    let quizCompletion = null;
    if (passed && test.lessonId) {
      try {
        quizCompletion = await completeQuizForStudent({ test, studentId: attempt.studentId });
      } catch (cascErr) {
        console.error('Quiz cascade failed (manual grade):', cascErr);
      }
    }

    // v46 — تحديث لقطة Drive بعد التصحيح (تبقى النسخة على Drive مطابقة للدرجات الأخيرة)
    try {
      snapshotAttemptById(updated.id, { background: true });
    } catch { /* غير حرج */ }

    return res.json({
      attempt: serializeAttempt(updated, { includeCorrect: true }),
      certificate: certificateIssued ? { id: certificateIssued.id, verifyCode: certificateIssued.verifyCode } : null,
      lessonCompletedIds: quizCompletion?.lessonCompletedIds || [],
    });
  } catch (err) {
    console.error('Grade attempt error:', err);
    return res.status(500).json({ error: 'Failed to grade attempt' });
  }
});

// ============================================================================
// Routes — ADMIN / OWNER (view all results in scope)
// ============================================================================

/**
 * GET /api/admin/test-results
 * List ALL test attempts in scope (OWNER: all; ADMIN: scoped; TEACHER: own tests).
 *
 * Query params: ?teacherId=&courseId=&testId=&status=
 */
router.get('/admin/test-results', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests', ['manage_courses', 'view_reports']), async (req, res) => {
  try {
    const { teacherId, courseId, testId, status } = req.query;
    const where = {};

    // Scope filter
    if (req.user.role === 'TEACHER') {
      where.test = { teacherId: req.user.id };
    } else if (req.user.role === 'ADMIN') {
      where.test = { teacher: { createdByAdminId: req.user.id } };
    }
    // Owner: no extra filter

    if (testId) where.testId = testId;
    if (status) where.status = status;
    if (courseId) {
      where.test = { ...where.test, courseId };
    }
    if (teacherId) {
      where.test = { ...where.test, teacherId };
    }

    const attempts = await prisma.testAttempt.findMany({
      where,
      orderBy: { startedAt: 'desc' },
      take: 500, // safety limit
      include: {
        student: { select: { id: true, nameAr: true, nameEn: true, username: true, email: true } },
        test: {
          select: {
            id: true, titleAr: true, titleEn: true,
            courseId: true,
            course: { select: { titleAr: true, titleEn: true } },
            teacher: { select: { id: true, nameAr: true, nameEn: true } },
          },
        },
      },
    });

    return res.json({
      attempts: attempts.map(a => ({
        id: a.id,
        status: a.status,
        startedAt: a.startedAt,
        submittedAt: a.submittedAt,
        gradedAt: a.gradedAt,
        score: a.score,
        maxScore: a.maxScore,
        percentage: a.percentage,
        passed: a.passed,
        // Anti-cheat summary
        tabSwitchCount: a.tabSwitchCount || 0,
        copyBlockedCount: a.copyBlockedCount || 0,
        fullscreenExitCount: a.fullscreenExitCount || 0,
        autoSubmitted: a.autoSubmitted || false,
        // v46 — أعلام الأرشفة على Drive
        answersArchived: !!a.answersArchived,
        onDrive: !!a.archiveFileId,
        student: {
          id: a.student.id,
          name: { ar: a.student.nameAr, en: a.student.nameEn || a.student.nameAr },
          username: a.student.username,
          email: a.student.email,
        },
        test: {
          id: a.test.id,
          title: { ar: a.test.titleAr, en: a.test.titleEn || a.test.titleAr },
          courseId: a.test.courseId,
          courseTitle: { ar: a.test.course.titleAr, en: a.test.course.titleEn || a.test.course.titleAr },
          teacher: {
            id: a.test.teacher.id,
            name: { ar: a.test.teacher.nameAr, en: a.test.teacher.nameEn || a.test.teacher.nameAr },
          },
        },
      })),
    });
  } catch (err) {
    console.error('List admin test-results error:', err);
    return res.status(500).json({ error: 'Failed to fetch test results' });
  }
});

/**
 * GET /api/tests/:id/export
 * Export all attempts for a test as CSV (Excel-compatible).
 * Columns: student name, username, email, status, score, maxScore, percentage, passed, submittedAt
 */
router.get('/tests/:id/export', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), requireStaffPerm('teach_tests/results', 'manage_courses/tests_builder'), async (req, res) => { // v97 — بالفرعيات
  try {
    const test = await prisma.test.findUnique({
      where: { id: req.params.id },
      include: { course: { select: { teacherId: true } }, questions: true },
    });
    if (!test) return res.status(404).json({ error: 'Test not found' });

    if (req.user.role === 'TEACHER' && !(await isCourseStaff(req.user, { id: test.courseId, teacherId: test.course?.teacherId }))) {
      return res.status(403).json({ error: 'Not your test' });
    }
    if (req.user.role === 'ADMIN') {
      const allowed = await canManageCourse(req.user, test.courseId);
      if (!allowed) return res.status(403).json({ error: 'Out of your scope' });
    }

    const attempts = await prisma.testAttempt.findMany({
      where: { testId: test.id },
      orderBy: { startedAt: 'desc' },
      include: {
        student: {
          select: { nameAr: true, nameEn: true, username: true, email: true },
        },
        answers: { include: { question: true } },
      },
    });

    // v46 — إجابات المحاولات المفرّغة (على Drive) تُدمَج من اللقطات كي يبقى التصدير كاملاً
    let archiveMergeCap = 200;
    for (const a of attempts) {
      if ((a.answersArchived || !a.answers?.length) && a.archiveFileId && archiveMergeCap > 0) {
        archiveMergeCap -= 1;
        try {
          const merged = await attachArchivedAnswers(a);
          a.answers = merged.answers;
        } catch { /* خلايا فارغة لهذه المحاولة فقط */ }
      }
    }

    // Build CSV
    const escapeCSV = (val) => {
      if (val === null || val === undefined) return '';
      const s = String(val);
      if (s.includes(',') || s.includes('"') || s.includes('\n')) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };

    const lang = req.query.lang || 'ar';
    const nameField = lang === 'ar' ? 'nameAr' : 'nameEn';
    const titleField = lang === 'ar' ? 'titleAr' : 'titleEn';

    const headers = [
      lang === 'ar' ? 'اسم الطالب' : 'Student Name',
      lang === 'ar' ? 'اسم المستخدم' : 'Username',
      'Email',
      lang === 'ar' ? 'الحالة' : 'Status',
      lang === 'ar' ? 'الدرجة' : 'Score',
      lang === 'ar' ? 'الدرجة الكلية' : 'Max Score',
      lang === 'ar' ? 'النسبة المئوية' : 'Percentage',
      lang === 'ar' ? 'ناجح' : 'Passed',
      lang === 'ar' ? 'تاريخ التسليم' : 'Submitted At',
      // Anti-cheat columns
      lang === 'ar' ? 'تبديل التبويب' : 'Tab Switches',
      lang === 'ar' ? 'محاولات نسخ' : 'Copy Blocked',
      lang === 'ar' ? 'خروج ملء الشاشة' : 'Fullscreen Exits',
      lang === 'ar' ? 'تسليم تلقائي' : 'Auto-Submitted',
    ];

    // Add a column per question
    const orderedQuestions = [...test.questions].sort((a, b) => a.order - b.order);
    const questionHeaders = orderedQuestions.map((q, i) =>
      `Q${i + 1} (${q.type}, ${q.points}pts)`
    );

    const rows = attempts.map(a => {
      const baseRow = [
        escapeCSV(a.student[nameField] || a.student.nameAr),
        escapeCSV(a.student.username),
        escapeCSV(a.student.email),
        escapeCSV(a.status),
        a.score,
        a.maxScore,
        `${a.percentage.toFixed(1)}%`,
        a.passed ? (lang === 'ar' ? 'نعم' : 'Yes') : (lang === 'ar' ? 'لا' : 'No'),
        escapeCSV(a.submittedAt ? new Date(a.submittedAt).toLocaleString() : ''),
        // Anti-cheat
        a.tabSwitchCount || 0,
        a.copyBlockedCount || 0,
        a.fullscreenExitCount || 0,
        a.autoSubmitted ? (lang === 'ar' ? 'نعم' : 'Yes') : (lang === 'ar' ? 'لا' : 'No'),
      ];
      const answerCells = orderedQuestions.map(q => {
        const ans = a.answers.find(an => an.questionId === q.id);
        if (!ans) return '';
        let responseStr = '';
        if (ans.response) {
          try {
            const parsed = JSON.parse(ans.response);
            if (Array.isArray(parsed)) {
              // For multiple_choice, show indexes; for options, decode
              if (q.options) {
                const opts = JSON.parse(q.options);
                responseStr = parsed.map(idx => opts[idx]?.[lang] || opts[idx]?.ar || idx).join(' | ');
              } else {
                responseStr = parsed.join(' | ');
              }
            } else if (typeof parsed === 'number') {
              if (q.options) {
                const opts = JSON.parse(q.options);
                responseStr = opts[parsed]?.[lang] || opts[parsed]?.ar || String(parsed);
              } else {
                responseStr = String(parsed);
              }
            } else {
              responseStr = String(parsed);
            }
          } catch {
            responseStr = String(ans.response);
          }
        }
        const correctMark = ans.isCorrect === true ? ' ✓' : (ans.isCorrect === false ? ' ✗' : '');
        return escapeCSV(`${responseStr}${correctMark} (${ans.pointsAwarded}/${q.points})`);
      });
      return [...baseRow, ...answerCells].join(',');
    });

    const csv = [headers.concat(questionHeaders).join(','), ...rows].join('\r\n');

    // BOM for Excel UTF-8 detection
    const bom = '\uFEFF';
    const filename = `test-${test.id}-results.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(bom + csv);
  } catch (err) {
    console.error('Export test results error:', err);
    return res.status(500).json({ error: 'Failed to export results' });
  }
});

export default router;
