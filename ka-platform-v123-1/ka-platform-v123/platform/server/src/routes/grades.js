import { Router } from 'express';
import path from 'node:path';
import prisma from '../utils/prisma.js';
import * as XLSX from 'xlsx';
import multer from 'multer';
import { requireAuth, requireTeacherPermission, requireStaffPerm } from '../middleware/auth.js'; // v93+v95 صلاحيات الطاقم
import { isCourseStaff, isEnrolled, loadCourse, schemaErrorMessage } from '../utils/courseAccess.js';
import { uploadMemory } from '../middleware/upload.js';
// v57 — قارئ ملفات الدرجات (أكسل/وورد) + المطابقة المتسامحة للأسماء
// v59 — مفتاح أعمدة التكليفات (Assginment/Assignment) + عائلات الطرق الرسمية
import {
  gridFromFile, parseGradesGrid, matchStudentRow, normalizeArabic,
  assignmentKeyOf, officialFamilyOf,
} from '../utils/gradesImport.js';

/**
 * v23 — كشف درجات المقرر (سجل نتائج الطلاب)
 *
 * لكل مقرر كشف درجات خاص به:
 *   - الأعمدة (GradeColumn) = أنشطة التقييم التي يضيفها طاقم المقرر بنفسه
 *     (أو أعمدة تلقائية لاختبارات الدروس المنشورة — v56) ويستطيع المعلم
 *     إضافة/تسمية/تعديل الدرجة النهائية/حذف.
 *   - الدرجات (GradeEntry) = درجة كل طالب في كل نشاط (فارغة = لم تُسجل بعد).
 *
 * v69 — إلغاء الاختبارات الافتراضية (طلب المالك): «نلغي الاختبارات الافتراضية
 *   زي الميد الترم والشفوي والعملي ويبقي فقط الاختبارات التي يقوم بإنشاءها
 *   المدرس أو الأدمن أو المالك»:
 *   - لم تعد تُنشأ أعمدة افتراضية عند فتح الكشف (أُزيل ensureDefaultColumns
 *     وكل استدعاءاته) — الكشف الجديد يبدأ فارغاً حتى يضيف الطاقم أنشطته
 *     أو تُنشأ أعمدة اختبارات الدروس المنشورة تلقائياً (v56).
 *   - أعمدة المتوسط «ave Assignments» لا تظهر إلا مع وجود تكليفات (يدوية
 *     أو تلقائية) — الكشف الفارغ يبقى فارغاً تماماً.
 *   - الافتراضيات القائمة في القواعد القائمة تُنظّف عند الإقلاع (heal في
 *     bootstrap.js) بحذف الفارغ منها فقط — وما عليها درجات يبقى بدرجاته.
 *
 * v60 — أعمدة اختبارات الدروس (التكليفات التي خلف كل درس) في منطقة التكليفات:
 *   - كل اختبار درس منشور يأخذ عموده التلقائي «بعد آخر تكليف وقبل المتوسط»
 *     بنفس قاعدة التكليفات اليدوية (كان يُلحق في نهاية الكشف بعد المتوسط).
 *   - أي إدراج جديد (تكليف يدوي أو عمود اختبار درس) يكون بعد آخر عمود من
 *     عائلة التكليفات (isAssignmentZoneColumn)، وعمود ave Assignments يُحقن
 *     بعد آخر عمود من العائلة دائماً.
 *   - كشوف v56-v59 القائمة: أعمدة اختبارات الدروس الموجودة خارج المنطقة
 *     تُرحَّل إليها تلقائياً عند أول فتح للكشف/تصدير (ensureAssignmentZoneOrder)
 *     بلا أي مس في الدرجات أو الحدود أو checkbox.
 *
 * v56 — أعمدة اختبارات الدروس + checkbox «يُحتسب في المجموع»:
 *   - كل اختبار درس منشور (Test.lessonId) يأخذ عموداً تلقائياً في الكشف
 *     (ensureLessonQuizColumns) — خلاياه للقراءة فقط وتُملأ من أفضل محاولة
 *     لكل طالب: النسبة × الدرجة النهائية للعمود ÷ 100 (autoScoreOf).
 *   - كل عمود يحمل includeInTotal: false = يظهر في الكشف لكنه لا يدخل
 *     في المجموع/النسبة/التقدير. الأعمدة اليدوية افتراضيها true (كما كان)،
 *     وأعمدة اختبارات الدروس افتراضيها false حتى يفعّلها المعلم عمداً.
 *   - checkbox تُضبط من رأس العمود أو من مودال التعديل (PATCH includeInTotal).
 *   - أعمدة الاختبارات التلقائية لا تُحذف يدوياً — تُحذف تلقائياً مع اختبارها.
 *
 * الصلاحيات:
 *   - إدارة الكشف (عرض/تعديل/تصدير): طاقم المقرر فقط — المعلم الأساسي أو
 *     المشارك، الأدمن (بنطاقه كما في courses.js)، المالك (isCourseStaff).
 *   - نتائجي (طالب): الطالب المسجل يرى درجاته هو فقط.
 *
 * التركيب في index.js:  app.use('/api/courses/:courseId/grades', gradeRoutes)
 * مع mergeParams: true لوراثة :courseId من المسار الأب.
 */
const router = Router({ mergeParams: true }); // لازم: لوراثة :courseId من المسار الأب

// v59 — المجموعة الافتراضية = كشف التقييم الرسمي كما في صورة المالك:
//   التحريري النهائي 60 + الشفوي النهائي 10 + الاعمال النهائية 10 +
//   الاختبار العملي النهائي 10 + Assginment-1 (10) = 100
// كل تكليف جديد (Assginment-2، 3…) يوضع بعد آخر تكليف وقبل المتوسط
// «ave Assignments». أعمدة التكليفات تبدأ «خارج المجموع» — لأن ما يدخل
// المجموع هو متوسطها (عمود ave الافتراضي المحسوب على 10) تفادياً للاحتساب
// المزدوج، وتستطيع checkbox إدخال تكليف بعينه مباشرةً فيخرج من المتوسط.
// v59 — تظل الأسماء الرسمية مرجعاً لترتيب الإدراج والتصدير في الكشوف القائمة
// التي ما زالت تحويها (بعد درجات لا تُمس) — لكنها لم تعد تُنشأ تلقائياً منذ v69
const DEFAULT_COLUMNS = [
  { name: 'التحريري النهائي', maxScore: 60 },
  { name: 'الشفوي النهائي', maxScore: 10 },
  { name: 'الاعمال النهائية', maxScore: 10 },
  { name: 'الاختبار العملي النهائي', maxScore: 10 },
  { name: 'Assginment-1', maxScore: 10, includeInTotal: false, assignment: true },
];

// ---------------------------------------------------------------------------
// v59 — عمود المتوسط الافتراضي «ave Assignments»: ليس صفاً في القاعدة —
// يُحسب عند القراءة = متوسط درجات التكليفات غير المحتسبة مباشرةً على مقياس 10.
// يوضع دائماً بعد آخر عمود تكليف وقبل المجموع/النسبة/التقدير.
// ---------------------------------------------------------------------------
const AVE_COL_ID = '__AVE_ASSIGNMENTS__';
const AVE_COL_NAME = 'ave Assignments';
const AVE_COL_MAX = 10;

/** مفاتيح الأعمدة الرسمية الثابتة الأربعة (بلا التكليفات) */
const OFFICIAL_FIXED_KEYS = new Set(
  DEFAULT_COLUMNS.filter((c) => !c.assignment).map((c) => normalizeArabic(c.name)),
);

/** هل هذا العمود تكليف (Assignment)؟ — الأعمدة التلقائية ليست تكليفات أبداً */
function isAssignmentColumn(c) {
  return !c.auto && assignmentKeyOf(c.name) !== null;
}

/**
 * v60 — هل هذا العمود من عائلة موضع التكليفات؟ (تكليف يدوي Assginment-N أو
 * عمود اختبار درس تلقائي) — تحكم به مواضع الإدراج وحقن عمود المتوسط بعد
 * آخرها، بلا مس في حساب المتوسط نفسه (ave = التكليفات اليدوية فقط).
 */
function isAssignmentZoneColumn(c) {
  return c.auto === true || assignmentKeyOf(c.name) !== null;
}

/**
 * موضع إدراج أي عمود جديد من عائلة التكليفات (تكليف يدوي أو عمود اختبار
 * درس تلقائي — v60): بعد آخر عمود من العائلة قائماً (وإن لا يوجد: بعد آخر
 * عمود رسمي ثابت، وإلا بعد آخر الأعمدة) — قيمة order التي سيأخذها الجديد
 * بعد الإزاحة.
 */
async function assignmentInsertAfterOrder(courseId) {
  const cols = await prisma.gradeColumn.findMany({
    where: { courseId },
    orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
    select: { name: true, auto: true, order: true },
  });
  let afterOrder = null;
  for (const c of cols) {
    if (isAssignmentZoneColumn(c)) afterOrder = Number(c.order) || 0; // v60 — يشمل أعمدة اختبارات الدروس
  }
  if (afterOrder === null) {
    for (const c of cols) {
      if (OFFICIAL_FIXED_KEYS.has(normalizeArabic(c.name))) afterOrder = Number(c.order) || 0;
    }
  }
  if (afterOrder === null) afterOrder = cols.length ? (Number(cols[cols.length - 1].order) || 0) : 0;
  return afterOrder;
}

/** حجز موضع الإدراج: إزاحة كل من ترتيبه ≥ الموضع بمقدار 1 (بلا قيد فريد على order) */
async function reserveInsertOrder(courseId, afterOrder) {
  const order = afterOrder + 1;
  await prisma.gradeColumn.updateMany({
    where: { courseId, order: { gte: order } },
    data: { order: { increment: 1 } },
  });
  return order;
}

/** شكل عمود المتوسط الافتراضي في الاستجابات */
function aveColumnPayload() {
  return {
    id: AVE_COL_ID, name: AVE_COL_NAME, maxScore: AVE_COL_MAX, order: 0,
    testId: null, auto: false, includeInTotal: true, testTitle: null,
    virtualAve: true,
  };
}

/**
 * مصفوفة الأعمدة مع عمود المتوسط في موضعه — v60: بعد آخر عمود من عائلة
 * التكليفات (تكليف يدوي أو عمود اختبار درس تلقائي) — وإلا بعد آخر رسمي
 * ثابت — وإلا في النهاية.
 */
function withAveColumn(sortedCols) {
  const payload = sortedCols.map(columnPayload);
  // v69 — مع إلغاء الافتراضيات: عمود المتوسط لا يظهر إلا مع وجود تكليفات
  // (يدوية أو أعمدة اختبارات دروس تلقائية) — الكشف بلا تكليفات يبقى بلا متوسط
  if (!sortedCols.some(isAssignmentZoneColumn)) return payload;
  let idx = -1;
  for (let i = 0; i < sortedCols.length; i++) {
    if (isAssignmentZoneColumn(sortedCols[i])) idx = i; // v60 — يشمل أعمدة اختبارات الدروس
  }
  if (idx === -1) {
    for (let i = 0; i < sortedCols.length; i++) {
      if (OFFICIAL_FIXED_KEYS.has(normalizeArabic(sortedCols[i].name))) idx = i;
    }
  }
  payload.splice(idx + 1, 0, aveColumnPayload());
  return payload;
}

/**
 * متوسط تكليفات طالب على مقياس 10: يُحسب من التكليفات غير المحتسبة
 * مباشرةً فقط (includeInTotal=false) — المحتسب مباشرةً يدخل المجموع بذاته
 * فلا يتكرر داخل المتوسط. المتوسط يُقسم على عدد التكليفات المدرَجة درجةً فقط.
 */
export function aveScoreForStudent(studentId, asgCols, scoreMap) {
  let sum = 0;
  let n = 0;
  for (const c of asgCols) {
    if (c.includeInTotal !== false) continue; // محتسب مباشرةً — لا يدخل المتوسط
    const v = scoreMap.get(`${studentId}|${c.id}`);
    if (v === null || v === undefined || !Number.isFinite(Number(v))) continue;
    const max = Number(c.maxScore) || AVE_COL_MAX;
    sum += (Number(v) / max) * AVE_COL_MAX;
    n += 1;
  }
  return n ? Math.round((sum / n) * 100) / 100 : null;
}

/** v59 — كتلة اختيارية: فشلها يُسجَّل ولا يسقط الكشف/القائمة (نقص جداول ثانوية مثلاً) */
async function safeLoad(fn, fallback) {
  try {
    return await fn();
  } catch (e) {
    console.error('grades optional block failed (continuing):', e?.message || e);
    return fallback;
  }
}

/**
 * v59 — مطابقة متسامحة لعمود من الملف مع أعمدة الكشف القائمة:
 *   1) مفتاح التكليف (Assginment-1 ↔ Assignment 1)
 *   2) العائلة الرسمية (العملى ← الاختبار العملي النهائي، الاعمال الفصلية ← الاعمال النهائية…)
 *   3) احتواء نصي فريد (≥4 أحرف)
 * الغموض (أكثر من مرشح) = لا مطابقة — يُنشأ عمود جديد كالسلوك القديم.
 */
function matchColumnLoose(name, columns) {
  const fk = assignmentKeyOf(name);
  if (fk) {
    const m = columns.filter((c) => !c.auto && assignmentKeyOf(c.name) === fk);
    return m.length === 1 ? m[0] : null;
  }
  const fam = officialFamilyOf(name);
  if (fam) {
    const m = columns.filter((c) => !c.auto && officialFamilyOf(c.name) === fam);
    if (m.length === 1) return m[0];
  }
  const key = normalizeArabic(name);
  const contains = columns.filter((c) => {
    if (c.auto) return false;
    const cn = normalizeArabic(c.name);
    if (!cn || cn === key) return false;
    return (cn.includes(key) && key.length >= 4) || (key.includes(cn) && cn.length >= 4);
  });
  const uniq = [...new Map(contains.map((c) => [c.id, c])).values()];
  return uniq.length === 1 ? uniq[0] : null;
}

/** حرس طاقم المقرر — يحقن req.course (مع teacher لنطاق الأدمن) */
async function staffOnly(req, res, next) {
  try {
    const course = await loadCourse(req.params.courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'Not allowed' });
    }
    req.course = course;
    return next();
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// v56 — أعمدة اختبارات الدروس التلقائية
// ---------------------------------------------------------------------------

/** الدرجة المحتسبة للعمود التلقائي: النسبة × الدرجة النهائية للعمود ÷ 100 */
export function autoScoreOf(percentage, maxScore) {
  const pct = Number(percentage) || 0;
  const mx = Number(maxScore) || 0;
  return Math.round(((pct * mx) / 100) * 100) / 100;
}

/**
 * v56 — إنشاء عمود تلقائي لكل اختبار درس منشور لا عمود له بعد (idempotent).
 *   - الترتيب: ترتيب الدرس في المناهج ثم تاريخ إنشاء الاختبار.
 *   - الاسم: عنوان الاختبار (يُقص إلى 60 حرفاً — نفس حد PATCH).
 *   - maxScore: 10 افتراضياً (يعدّله المعلم من أيقونة التعديل متى شاء).
 *   - includeInTotal: false — لا يدخل المجموع إلا بتحديد checkbox العمود عمداً،
 *     فلا تتغير كشوفات قائمة فجأة بعد الترقية.
 * يُستدعى من نقاط الطاقم فقط (فتح الكشف/التصدير) — لا يكتب الطالب شيئاً.
 */
async function ensureLessonQuizColumns(courseId) {
  const quizzes = await prisma.test.findMany({
    where: { courseId, lessonId: { not: null }, status: { in: ['published', 'closed'] } },
    select: {
      id: true, titleAr: true, titleEn: true, createdAt: true,
      lesson: { select: { order: true } },
    },
  });
  if (quizzes.length === 0) return;
  const existing = await prisma.gradeColumn.findMany({
    where: { courseId, testId: { not: null } },
    select: { testId: true },
  });
  const have = new Set(existing.map((c) => c.testId));
  const missing = quizzes
    .filter((q) => !have.has(q.id))
    .sort((a, b) =>
      ((a.lesson?.order ?? 9999) - (b.lesson?.order ?? 9999))
      || (new Date(a.createdAt) - new Date(b.createdAt))
      || String(a.id).localeCompare(String(b.id)),
    );
  if (missing.length === 0) return;
  // v60 — الإدراج في منطقة التكليفات (بعد آخر تكليف/اختبار درس قائم) بدل
  // إلحاق نهاية الكشف: إزاحة واحدة بمقدار عدد الناقص ثم createMany توالياً —
  // فترتيب الدروس يحفظ الترتيب النسبي بين أعمدة اختبارات الدروس نفسها
  const afterOrder = await assignmentInsertAfterOrder(courseId);
  await prisma.gradeColumn.updateMany({
    where: { courseId, order: { gte: afterOrder + 1 } },
    data: { order: { increment: missing.length } },
  });
  let order = afterOrder;
  await prisma.gradeColumn.createMany({
    data: missing.map((q) => ({
      courseId,
      testId: q.id,
      auto: true,
      includeInTotal: false,
      name: String(q.titleAr || q.titleEn || 'اختبار درس').slice(0, 60),
      maxScore: 10,
      order: ++order,
    })),
  });
}

/**
 * v60 — ترحيل ذاتي لكشوف v56-v59 القائمة: أعمدة اختبارات الدروس كانت تُلحق
 * بنهاية الكشف (بعد المتوسط/بعد أنشطة مخصصة) — تُطبع الكشف هنا على الكتل
 * المتعارف عليها: [الطرق الرسمية الثابتة] ثم [كتلة التكليفات كاملة: تكليفات
 * يدوية + أعمدة اختبارات الدروس بترتيبها النسبي الحالي] ثم [الأنشطة المخصصة]
 * — بلا أي مس في الدرجات أو الحدود أو checkbox. idempotent: الكشف المطبّع
 * لا يُكتب له شيء.
 */
async function ensureAssignmentZoneOrder(courseId) {
  const cols = await prisma.gradeColumn.findMany({
    where: { courseId },
    orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, name: true, auto: true, order: true, createdAt: true },
  });
  if (cols.length === 0) return;
  const sortLike = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)
    || (new Date(a.createdAt) - new Date(b.createdAt))
    || String(a.id).localeCompare(String(b.id));
  const fixedCols = cols.filter((c) => !c.auto && OFFICIAL_FIXED_KEYS.has(normalizeArabic(c.name))).sort(sortLike);
  const zoneCols = cols.filter((c) => isAssignmentZoneColumn(c)).sort(sortLike);
  const fixedIds = new Set(fixedCols.map((c) => c.id));
  const zoneIds = new Set(zoneCols.map((c) => c.id));
  const restCols = cols.filter((c) => !fixedIds.has(c.id) && !zoneIds.has(c.id)).sort(sortLike);
  const sequence = [...fixedCols, ...zoneCols, ...restCols];
  // مطابق؟ كل عمود في مكانه التسلسلي — لا كتابة
  if (sequence.every((c, i) => (Number(c.order) || 0) === i + 1)) return;
  for (let i = 0; i < sequence.length; i++) {
    if ((Number(sequence[i].order) || 0) !== i + 1) {
      await prisma.gradeColumn.update({
        where: { id: sequence[i].id },
        data: { order: i + 1 },
      });
    }
  }
}

/**
 * v56 — درجات الأعمدة التلقائية (اختبارات الدروس): أفضل محاولة لكل
 * (طالب × اختبار) بالدلالة نفسها في loadTestScores، محولة إلى مقياس
 * العمود (النسبة × maxScore ÷ 100). studentId = null → كل الطلاب.
 */
async function loadAutoScores(courseId, studentId = null) {
  const autoColumns = await prisma.gradeColumn.findMany({
    where: { courseId, auto: true, testId: { not: null } },
    select: { id: true, testId: true, maxScore: true },
  });
  if (autoColumns.length === 0) return [];
  const attempts = await prisma.testAttempt.findMany({
    where: {
      test: { courseId },
      status: { in: ['submitted', 'graded'] },
      ...(studentId ? { studentId } : {}),
    },
    select: { studentId: true, testId: true, percentage: true },
  });
  const best = new Map(); // "studentId|testId" → أعلى نسبة
  for (const a of attempts) {
    const k = `${a.studentId}|${a.testId}`;
    const p = Number(a.percentage) || 0;
    const prev = best.get(k);
    if (!prev || p > (Number(prev.percentage) || 0)) {
      best.set(k, { studentId: a.studentId, testId: a.testId, percentage: p });
    }
  }
  const out = [];
  for (const col of autoColumns) {
    for (const b of best.values()) {
      if (b.testId !== col.testId) continue;
      out.push({
        studentId: b.studentId,
        columnId: col.id,
        score: autoScoreOf(b.percentage, col.maxScore),
        percentage: Math.round(b.percentage * 10) / 10,
      });
    }
  }
  return out;
}

/** جلب الطلاب المسجلين + الأعمدة + الدرجات (جسم مشترك للعرض والتصدير) */
async function loadRoster(courseId) {
  const [enrollments, columns, entries] = await Promise.all([
    prisma.enrollment.findMany({
      where: { courseId, student: { deletedAt: null }, removedAt: null }, // v86 — المحذوف يختفي من كشف الدرجات + v87 — المُزال أيضاً
      select: {
        studentId: true,
        enrolledAt: true,
        student: {
          select: { id: true, username: true, email: true, nameAr: true, nameEn: true, color: true },
        },
      },
      orderBy: { enrolledAt: 'asc' },
    }),
    // v56 — الأعمدة تحمل testId/auto/includeInTotal + عنوان الاختبار المرتبط
    prisma.gradeColumn.findMany({
      where: { courseId },
      orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true, name: true, maxScore: true, order: true,
        testId: true, auto: true, includeInTotal: true,
        test: { select: { titleAr: true, titleEn: true } },
      },
    }),
    prisma.gradeEntry.findMany({
      where: { column: { courseId } },
      select: { studentId: true, columnId: true, score: true, note: true, updatedAt: true },
    }),
  ]);
  return { enrollments, columns, entries };
}

/** v56 — شكل عمود الكشف في الاستجابات (يدوي أو تلقائي) */
function columnPayload(c) {
  return {
    id: c.id, name: c.name, maxScore: c.maxScore, order: c.order,
    testId: c.testId || null,
    auto: !!c.auto,
    includeInTotal: c.includeInTotal !== false,
    testTitle: c.test ? { ar: c.test.titleAr, en: c.test.titleEn || c.test.titleAr } : null,
  };
}

function studentName(s, lang) {
  return lang === 'en' ? (s.nameEn || s.nameAr) : s.nameAr;
}

/**
 * v39 — درجات الاختبارات التلقائية (أفضل محاولة لكل طالب × اختبار):
 *   تشمل اختبارات المقرر كلها — عادية واختبارات الدروس (من محتويات المقرر) —
 *   لتظهر درجة كل اختبار في سجل الطالب بلا إدخال يدوي.
 *   studentId = null → كل الطلاب (للكشف)؛ وإلا درجات طالب واحد (/me).
 */
async function loadTestScores(courseId, studentId = null) {
  const attempts = await prisma.testAttempt.findMany({
    where: {
      test: { courseId },
      status: { in: ['submitted', 'graded'] },
      ...(studentId ? { studentId } : {}),
    },
    select: {
      studentId: true, testId: true, score: true, maxScore: true,
      percentage: true, submittedAt: true, gradedAt: true,
    },
  });
  // أفضل محاولة (الأعلى نسبةً) لكل (طالب × اختبار)
  const best = new Map(); // `${studentId}|${testId}` → attempt
  for (const a of attempts) {
    const key = `${a.studentId}|${a.testId}`;
    const prev = best.get(key);
    if (!prev || (Number(a.percentage) || 0) > (Number(prev.percentage) || 0)) best.set(key, a);
  }
  const testIds = [...new Set(attempts.map((a) => a.testId))];
  const tests = testIds.length
    ? await prisma.test.findMany({
        where: { id: { in: testIds } },
        select: { id: true, titleAr: true, titleEn: true, lessonId: true, status: true },
        orderBy: { createdAt: 'asc' },
      })
    : [];
  return {
    tests: tests.map((t) => ({
      id: t.id,
      title: { ar: t.titleAr, en: t.titleEn || t.titleAr },
      isLessonQuiz: !!t.lessonId,
      status: t.status,
    })),
    testScores: [...best.values()].map((a) => ({
      studentId: a.studentId,
      testId: a.testId,
      score: a.score,
      maxScore: a.maxScore,
      percentage: a.percentage,
      submittedAt: a.gradedAt || a.submittedAt,
    })),
  };
}

// ---------------------------------------------------------------------------
// GET /api/courses/:courseId/grades — الكشف الكامل (طاقم المقرر)
// ---------------------------------------------------------------------------
router.get('/', requireAuth, staffOnly, async (req, res) => {
  try {
    // v69 — لم تعد تُنشأ أعمدة افتراضية (طلب المالك: إلغاء الاختبارات الافتراضية)
    await safeLoad(() => ensureLessonQuizColumns(req.course.id), null); // v56
    await safeLoad(() => ensureAssignmentZoneOrder(req.course.id), null); // v60 — أعمدة اختبارات الدروس في منطقة التكليفات
    const { enrollments, columns, entries } = await loadRoster(req.course.id);
    const testScores = await safeLoad(() => loadTestScores(req.course.id), { tests: [], testScores: [] });
    const autoScores = await safeLoad(() => loadAutoScores(req.course.id), []); // v56
    // v59 — المتوسط الافتراضي «ave Assignments» بعد آخر تكليف وقبل المجموع
    const manualScoreMap = new Map(entries.map((g) => [`${g.studentId}|${g.columnId}`, g.score]));
    const asgCols = columns.filter(isAssignmentColumn);
    const aveScores = enrollments
      .map((e) => ({ studentId: e.studentId, columnId: AVE_COL_ID, score: aveScoreForStudent(e.studentId, asgCols, manualScoreMap) }))
      .filter((a) => a.score !== null);
    return res.json({
      course: { id: req.course.id, titleAr: req.course.titleAr, titleEn: req.course.titleEn },
      students: enrollments.map((e) => ({
        studentId: e.studentId,
        enrolledAt: e.enrolledAt,
        username: e.student.username,
        email: e.student.email,
        nameAr: e.student.nameAr,
        nameEn: e.student.nameEn,
        color: e.student.color,
      })),
      // v59 — الأعمدة مع عمود المتوسط الافتراضي في موضعه
      columns: withAveColumn(columns),
      entries: entries.map((g) => ({
        studentId: g.studentId, columnId: g.columnId,
        score: g.score, note: g.note, updatedAt: g.updatedAt,
      })),
      // v59 — قيم المتوسط لكل طالب
      aveScores,
      // v56 — درجات الأعمدة التلقائية (اختبارات الدروس): أفضل محاولة بمقياس العمود
      autoScores,
      // v39 — درجات الاختبارات التلقائية (عادية + اختبارات الدروس)
      tests: testScores.tests,
      testScores: testScores.testScores,
    });
  } catch (err) {
    console.error('Grades roster error:', err);
    // v44 — نقص بنية القاعدة (جداول v23 لم تُنشأ لأن مزامنة البناء غير قاتلة)
    const schemaMsg = schemaErrorMessage(err);
    if (schemaMsg) return res.status(500).json({ error: schemaMsg });
    return res.status(500).json({ error: 'Failed to load grades roster' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/courses/:courseId/grades/me — نتائج الطالب المسجل (هو فقط)
// ---------------------------------------------------------------------------
router.get('/me', requireAuth, async (req, res) => {
  try {
    const courseId = req.params.courseId;
    if (!(await isEnrolled(req.user.id, courseId))) {
      return res.status(403).json({ error: 'Not enrolled in this course' });
    }
    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, titleAr: true, titleEn: true, teacher: { select: { nameAr: true, nameEn: true } } },
    });
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const [columns, entries] = await Promise.all([
      prisma.gradeColumn.findMany({
        where: { courseId },
        orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true, name: true, maxScore: true, order: true,
          testId: true, auto: true, includeInTotal: true,
          test: { select: { titleAr: true, titleEn: true } },
        },
      }),
      prisma.gradeEntry.findMany({
        where: { column: { courseId }, studentId: req.user.id },
        select: { columnId: true, score: true, note: true },
      }),
    ]);
    const myTestScores = await safeLoad(() => loadTestScores(courseId, req.user.id), { tests: [], testScores: [] });
    const myAutoScores = await safeLoad(() => loadAutoScores(courseId, req.user.id), []); // v56
    // v59 — المتوسط الافتراضي لطالب واحد
    const myScoreMap = new Map(entries.map((g) => [g.columnId, g.score]));
    const myAveScore = aveScoreForStudent(req.user.id, columns.filter(isAssignmentColumn), myScoreMap);
    return res.json({
      course: {
        id: course.id,
        titleAr: course.titleAr,
        titleEn: course.titleEn,
        teacherNameAr: course.teacher?.nameAr || '',
        teacherNameEn: course.teacher?.nameEn || '',
      },
      // v59 — الأعمدة مع عمود المتوسط الافتراضي في موضعه
      columns: withAveColumn(columns),
      entries: entries.map((g) => ({ columnId: g.columnId, score: g.score, note: g.note })),
      // v59 — قيمة المتوسط لهذا الطالب
      aveScores: myAveScore !== null ? [{ studentId: req.user.id, columnId: AVE_COL_ID, score: myAveScore }] : [],
      // v56 — درجات الأعمدة التلقائية لهذا الطالب
      autoScores: myAutoScores,
      // v39 — درجات اختبارات هذا الطالب (عادية + اختبارات الدروس)
      tests: myTestScores.tests,
      testScores: myTestScores.testScores,
    });
  } catch (err) {
    console.error('My grades error:', err);
    const schemaMsg = schemaErrorMessage(err); // v44 — رسالة نقص البنية
    if (schemaMsg) return res.status(500).json({ error: schemaMsg });
    return res.status(500).json({ error: 'Failed to load my grades' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/courses/:courseId/grades/columns — إضافة نشاط (عمود) جديد
// Body: { name, maxScore }
// ---------------------------------------------------------------------------
router.post('/columns', requireAuth, staffOnly, requireStaffPerm('teach_tests/gradebook', ['manage_courses', 'view_reports']), async (req, res) => { // v97 — بالفرعيات
  try {
    const name = String(req.body?.name || '').trim();
    const maxScore = Number(req.body?.maxScore);
    if (!name) return res.status(400).json({ error: 'Column name is required' });
    if (name.length > 60) return res.status(400).json({ error: 'Column name is too long' });
    if (!Number.isFinite(maxScore) || maxScore <= 0 || maxScore > 1000) {
      return res.status(400).json({ error: 'maxScore must be between 1 and 1000' });
    }
    const dup = await prisma.gradeColumn.findFirst({
      where: { courseId: req.course.id, name },
      select: { id: true },
    });
    if (dup) return res.status(409).json({ error: 'A column with this name already exists' });
    // v59 — المتوسط محسوب تلقائياً ولا يُنشأ يدوياً؛ التكليفات في موضعها بعد آخر تكليف
    if (normalizeArabic(name) === 'ave assignments') {
      return res.status(400).json({ error: 'عمود «ave Assignments» محسوب تلقائياً من أعمدة التكليفات — لا يُنشأ يدوياً' });
    }
    let order;
    if (assignmentKeyOf(name)) {
      const afterOrder = await assignmentInsertAfterOrder(req.course.id);
      order = await reserveInsertOrder(req.course.id, afterOrder);
    } else {
      const top = await prisma.gradeColumn.findFirst({
        where: { courseId: req.course.id }, orderBy: { order: 'desc' }, select: { order: true },
      });
      order = (top?.order || 0) + 1;
    }
    const col = await prisma.gradeColumn.create({
      data: {
        courseId: req.course.id, name, maxScore, order,
        // v56 — checkbox الاحتساب في المجموع (افتراضي true — نفس السلوك القديم)
        ...(req.body?.includeInTotal !== undefined ? { includeInTotal: Boolean(req.body.includeInTotal) } : {}),
      },
    });
    return res.status(201).json({ column: columnPayload(col) });
  } catch (err) {
    console.error('Add grade column error:', err);
    return res.status(500).json({ error: 'Failed to add column' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/courses/:courseId/grades/columns/:colId — تسمية/تعديل الدرجة النهائية
 // v56 — + checkbox «يُحتسب في المجموع النهائي» (includeInTotal)
// ---------------------------------------------------------------------------
router.patch('/columns/:colId', requireAuth, staffOnly, requireStaffPerm('teach_tests/gradebook', ['manage_courses', 'view_reports']), async (req, res) => { // v97 — بالفرعيات
  try {
    const col = await prisma.gradeColumn.findFirst({
      where: { id: req.params.colId, courseId: req.course.id },
    });
    if (!col) return res.status(404).json({ error: 'Column not found' });

    const data = {};
    if (req.body?.name !== undefined) {
      const name = String(req.body.name || '').trim();
      if (!name) return res.status(400).json({ error: 'Column name is required' });
      if (name.length > 60) return res.status(400).json({ error: 'Column name is too long' });
      // v59 — لا تسمية بعمود المتوسط الافتراضي
      if (normalizeArabic(name) === 'ave assignments') {
        return res.status(400).json({ error: '«ave Assignments» محسوب تلقائياً — اختر اسماً آخر' });
      }
      const dup = await prisma.gradeColumn.findFirst({
        where: { courseId: req.course.id, name, id: { not: col.id } },
        select: { id: true },
      });
      if (dup) return res.status(409).json({ error: 'A column with this name already exists' });
      data.name = name;
    }
    if (req.body?.maxScore !== undefined) {
      const maxScore = Number(req.body.maxScore);
      if (!Number.isFinite(maxScore) || maxScore <= 0 || maxScore > 1000) {
        return res.status(400).json({ error: 'maxScore must be between 1 and 1000' });
      }
      data.maxScore = maxScore;
    }
    // v56 — تحديد/إلغاء الاحتساب في المجموع النهائي (checkbox رأس العمود أو المودال)
    if (req.body?.includeInTotal !== undefined) {
      data.includeInTotal = Boolean(req.body.includeInTotal);
    }
    if (Object.keys(data).length === 0) return res.status(400).json({ error: 'Nothing to update' });

    // تخفيض الدرجة النهائية لا يحذف الدرجات الأعلى المخزنة — العرض يقصّها
    // (نترك البيانات كما هي: لو رفع الحد لاحقاً تعود اللمتاحة)
    const col2 = await prisma.gradeColumn.update({ where: { id: col.id }, data });
    return res.json({ column: columnPayload(col2) });
  } catch (err) {
    console.error('Update grade column error:', err);
    return res.status(500).json({ error: 'Failed to update column' });
  }
});

// ---------------------------------------------------------------------------
// DELETE /api/courses/:courseId/grades/columns/:colId — حذف نشاط مع درجاته
// v56 — أعمدة اختبارات الدروس التلقائية لا تُحذف يدوياً (تُحذف مع اختبارها)
// ---------------------------------------------------------------------------
router.delete('/columns/:colId', requireAuth, staffOnly, requireStaffPerm('teach_tests/gradebook', ['manage_courses', 'view_reports']), async (req, res) => { // v97 — بالفرعيات
  try {
    const col = await prisma.gradeColumn.findFirst({
      where: { id: req.params.colId, courseId: req.course.id },
      select: { id: true, auto: true },
    });
    if (!col) return res.status(404).json({ error: 'Column not found' });
    if (col.auto) {
      return res.status(400).json({ error: 'This column is automatic (lesson quiz) — it is removed automatically when its test is deleted' });
    }
    await prisma.gradeColumn.delete({ where: { id: col.id } }); // onDelete: Cascade يحذف الدرجات
    return res.json({ ok: true });
  } catch (err) {
    console.error('Delete grade column error:', err);
    return res.status(500).json({ error: 'Failed to delete column' });
  }
});

// ---------------------------------------------------------------------------
// PUT /api/courses/:courseId/grades/entries — حفظ دفعات من الخلايا المعدلة
// Body: { updates: [{ studentId, columnId, score|null }] }
// ---------------------------------------------------------------------------
router.put('/entries', requireAuth, staffOnly, requireStaffPerm('teach_tests/gradebook', ['manage_courses', 'view_reports']), async (req, res) => { // v97 — بالفرعيات
  try {
    const updates = Array.isArray(req.body?.updates) ? req.body.updates : [];
    if (updates.length === 0) return res.status(400).json({ error: 'No updates provided' });
    if (updates.length > 2000) return res.status(400).json({ error: 'Too many updates in one request' });

    // أعمدة هذا المقرر فقط + الطلاب المسجلون فقط (تحقق دفعة واحدة)
    const [columns, enrollments] = await Promise.all([
      prisma.gradeColumn.findMany({ where: { courseId: req.course.id }, select: { id: true, maxScore: true, auto: true } }),
      prisma.enrollment.findMany({ where: { courseId: req.course.id, removedAt: null }, select: { studentId: true } }), // v87 — كتابة الدرجات للمسجلين فعلاً
    ]);
    const colMap = new Map(columns.map((c) => [c.id, c]));
    const enrolledIds = new Set(enrollments.map((e) => e.studentId));

    for (const u of updates) {
      const col = colMap.get(String(u?.columnId || ''));
      if (!col) return res.status(400).json({ error: 'Column does not belong to this course' });
      // v56 — خلايا الأعمدة التلقائية (اختبارات الدروس) للقراءة فقط
      if (col.auto) {
        return res.status(400).json({ error: 'This column is automatic (lesson quiz) — scores come from best attempts' });
      }
      if (!enrolledIds.has(String(u?.studentId || ''))) {
        return res.status(400).json({ error: 'Student is not enrolled in this course' });
      }
      if (u.score !== null && u.score !== undefined && u.score !== '') {
        const n = Number(u.score);
        if (!Number.isFinite(n) || n < 0) {
          return res.status(400).json({ error: 'Score must be a number ≥ 0' });
        }
        if (n > col.maxScore) {
          return res.status(400).json({ error: `Score exceeds column max (${col.maxScore})` });
        }
      }
    }

    await prisma.$transaction(async (tx) => {
      for (const u of updates) {
        // score '' أو null = مسح الخلية (يبقى الصف بدرجة فارغة)
        const scoreVal = (u.score === '' || u.score === null || u.score === undefined)
          ? null
          : Math.round(Number(u.score) * 100) / 100;
        const key = { columnId_studentId: { columnId: String(u.columnId), studentId: String(u.studentId) } };
        await tx.gradeEntry.upsert({
          where: key,
          update: { score: scoreVal },
          create: { columnId: String(u.columnId), studentId: String(u.studentId), score: scoreVal },
        });
      }
    });

    return res.json({ ok: true, saved: updates.length });
  } catch (err) {
    console.error('Save grade entries error:', err);
    return res.status(500).json({ error: 'Failed to save grades' });
  }
});

// ---------------------------------------------------------------------------
// v57 — POST /api/courses/:courseId/grades/import — رفع درجات من ملف أكسل/وورد
//
// الملف بنفس فورمات وأعمدة الكشف (مثل تصدير النظام الرسمي
// «ExportSubjectAssessGrades»: ترويسة مدمجة لطرق التقييم + أعمدة الدرجة
// تحتها، أو أي كشف بسيط فيه عمود «اسم الطالب» وأعمدة أنشطة):
//   1. كل عمود تقييم في الملف يُطابق عموداً في الكشف بالاسم (تطبيع عربي
//      متسامح) — وإن لم يوجد يُنشأ جديد بدرجته النهائية من الترويسة
//      (مثل «التحريرى النهائى 60.00-18.00» ← نشاط «التحريرى النهائى» بحد 60).
//   2. كل طالب في الملف يُطابق طالباً مسجلاً (بريد ← اسم مستخدم ← رقم جلوس
//      ← اسم مطابق ← احتواء فريد) — وغير المطابق يُبلَّغ عنه ولا يُكتب له.
//   3. الدمج آمن: تُكتب خلايا (طالب × عمود) موجودة القيمة في الملف فقط —
//      الأعمدة الزائدة في المنصة وغير الموجودة في الملف تبقى كما هي بلا
//      أي تغيير، والخلايا الفارغة في الملف لا تمسح درجات محفوظة.
//   4. أعمدة اختبارات الدروس التلقائية (v56) لا تُكتب من الملف أبداً —
//      درجاتها من أفضل محاولة، ويُبلَّغ عن أي عمود تلقائي طوبق بالاسم.
// الصلاحيات: نفس طاقم الكشف (معلم/أدمن نطاقه/مالك) — التعديل اليدوي من
// الشاشة نفسها يبقى متاحاً للجميع كما هو.
// ---------------------------------------------------------------------------

/** أخطاء multer → رسائل مفهومة (نفس نمط materials.js) */
function importUploadError(err, _req, res, next) {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'الملف كبير جداً — الحد الأقصى لحجم ملف الدرجات' });
  }
  if (err.message?.includes('File type')) {
    return res.status(400).json({ error: `${err.message} — المسموح: xlsx أو xls أو csv أو docx` });
  }
  return next(err);
}

router.post('/import', requireAuth, staffOnly, requireStaffPerm('teach_tests/gradebook', ['manage_courses', 'view_reports']), uploadMemory.single('file'), importUploadError, async (req, res) => { // v97 — بالفرعيات
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const ext = path.extname(req.file.originalname || '').toLowerCase();
    if (!['.xlsx', '.xls', '.xlsm', '.csv', '.docx', '.doc'].includes(ext)) {
      return res.status(400).json({ error: 'صيغة غير مدعومة — المسموح: xlsx أو xls أو csv أو docx' });
    }

    // 1) ملف ← شبكة (أكسل بدمجه / وورد بجدوله) ← تحليل موحد
    let parsed;
    try {
      parsed = parseGradesGrid(gridFromFile(req.file.buffer, ext));
    } catch (e) {
      return res.status(400).json({ error: e?.message || 'تعذر قراءة ملف الدرجات' });
    }
    if (parsed.activities.length === 0) {
      return res.status(400).json({ error: 'لم يُعثر على أعمدة درجات — يجب أن يحوي الملف أعمدة «الدرجة» تحت طرق التقييم أو أعمدة أنشطة بعناوين واضحة' });
    }
    if (parsed.rows.length === 0) {
      return res.status(400).json({ error: 'لا توجد صفوف طلاب في الملف' });
    }
    if (parsed.rows.length > 2000) return res.status(400).json({ error: 'عدد صفوف الطلاب أكبر من الحد (2000)' });
    if (parsed.activities.length > 60) return res.status(400).json({ error: 'عدد أعمدة الأنشطة أكبر من الحد (60)' });

    const courseId = req.course.id;
    // v69 — لم تعد تُحاذى الأعمدة الافتراضية قبل المطابقة (أُلغيت الافتراضيات
    // بطلب المالك) — أنشطة الملف تُطابق بالاسم/العائلة أو تُنشأ كما هي
    const [enrollments, existingColumns] = await Promise.all([
      prisma.enrollment.findMany({
        where: { courseId, removedAt: null }, // v87 — استيراد الدرجات للمسجلين فعلاً حصراً
        select: { student: { select: { id: true, username: true, email: true, nameAr: true, nameEn: true } } },
      }),
      prisma.gradeColumn.findMany({ where: { courseId }, orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] }),
    ]);
    const students = enrollments.map((e) => e.student);

    // 2) مطابقة الطلاب (غير المطابق يُبلَّغ عنه ولا يُكتب له شيء)
    const matched = new Map(); // studentId → صف الملف
    const unmatched = [];
    for (const row of parsed.rows) {
      const m = matchStudentRow(row, students);
      if (m && m.student) matched.set(String(m.student.id), row);
      else unmatched.push({ name: row.name, seat: row.seat || null, ambiguous: !!(m && m.ambiguous) });
    }

    // 3) مطابقة الأعمدة بالاسم أو إنشاؤها (الاسم ≤ 60 حرفاً كحد PATCH)
    const colByKey = new Map(existingColumns.map((c) => [normalizeArabic(c.name), c]));
    const colPlan = [];
    const createdColumns = [];
    const matchedColumns = [];
    const skippedAutoColumns = [];
    const usedNorm = new Set();
    const top = await prisma.gradeColumn.findFirst({
      where: { courseId }, orderBy: { order: 'desc' }, select: { order: true },
    });
    let nextOrder = top?.order || 0;
    for (const a of parsed.activities) {
      let name = (a.name || 'نشاط').trim().slice(0, 60);
      let key = normalizeArabic(name);
      let dup = 2;
      // تفادي تصادم اسمين متطابقين داخل الملف الواحد (ثاني اسم مطابق ← (2))
      while (usedNorm.has(key)) {
        name = `${(a.name || 'نشاط').trim().slice(0, 56)} (${dup})`;
        key = normalizeArabic(name);
        dup++;
      }
      usedNorm.add(key);
      // v59 — التطابق التام أولاً ثم المطابقة المتسامحة (مفتاح التكليف /
      // العائلة الرسمية / الاحتواء الفريد) بديل إنشاء مكررات لاختلاف الصياغة
      const existing = colByKey.get(key) || matchColumnLoose(name, [...colByKey.values()]);
      if (existing) {
        if (existing.auto) {
          skippedAutoColumns.push(existing.name);
          continue;
        }
        matchedColumns.push({ name: existing.name, maxScore: Number(existing.maxScore), fileMax: a.max });
        colPlan.push({ column: existing, activity: a });
      } else {
        let maxScore = (a.max !== null && Number.isFinite(a.max)) ? a.max : 10;
        maxScore = Math.min(1000, Math.max(1, Math.round(maxScore * 100) / 100));
        // v59 — التكليفات تُنشأ في موضعها (بعد آخر تكليف وقبل المتوسط) وتبدأ
        // «خارج المجموع» — متوسطها هو ما يدخل المجموع (لا احتساب مزدوج)
        let order;
        if (assignmentKeyOf(name)) {
          const afterOrder = await assignmentInsertAfterOrder(courseId);
          order = await reserveInsertOrder(courseId, afterOrder);
        } else {
          nextOrder += 1;
          order = nextOrder;
        }
        const col = await prisma.gradeColumn.create({
          data: {
            courseId, name, maxScore, order,
            includeInTotal: assignmentKeyOf(name) ? false : true,
          },
        });
        colByKey.set(key, col);
        createdColumns.push({ name: col.name, maxScore: col.maxScore });
        colPlan.push({ column: col, activity: a });
      }
    }

    // 4) مزامنة الدرجة النهائية للأعمدة المطابقة من ترويسة الملف —
    //    يمنع قصّ درجات الملف على حدّ عمود أقدم وأصغر (الملف هو المرجع)
    let columnsSyncedMax = 0;
    for (const plan of colPlan) {
      const { column, activity } = plan;
      if (activity.max !== null && Number.isFinite(activity.max)
        && Math.abs(Number(column.maxScore) - activity.max) > 0.001) {
        const newMax = Math.min(1000, Math.max(1, Math.round(activity.max * 100) / 100));
        await prisma.gradeColumn.update({ where: { id: column.id }, data: { maxScore: newMax } });
        column.maxScore = newMax;
        plan.maxSynced = true;
        columnsSyncedMax += 1;
      }
    }

    // 5) كتابة الخلايا: قيم الملف فقط — قصّ [0, حد العمود] وتقرير ما قُصّ
    const updates = [];
    let cellsClamped = 0;
    for (const plan of colPlan) {
      const { column, activity } = plan;
      const max = Number(column.maxScore) || 0;
      for (const [studentId, row] of matched) {
        const v = row.cells[activity.colIdx];
        if (v === undefined || v === null) continue; // فارغ في الملف ← لا يمس المحفوظ
        let s = v;
        if (s < 0) { s = 0; cellsClamped += 1; }
        else if (max > 0 && s > max) { s = max; cellsClamped += 1; }
        updates.push({ studentId, columnId: column.id, score: Math.round(s * 100) / 100 });
      }
    }
    if (updates.length > 20000) {
      return res.status(400).json({ error: 'عدد خلايا الدرجات أكبر من الحد (20000)' });
    }
    // v58 — كتابة بدفعات متوازية (25 خلية) داخل المعاملة الواحدة — أسرع بمرات
    // على الاستضافة السيرفرلس (Vercel + Postgres) بدل upsert تسلسلي
    await prisma.$transaction(async (tx) => {
      const CHUNK = 25;
      for (let i = 0; i < updates.length; i += CHUNK) {
        await Promise.all(updates.slice(i, i + CHUNK).map((u) => {
          const key = { columnId_studentId: { columnId: u.columnId, studentId: u.studentId } };
          return tx.gradeEntry.upsert({
            where: key,
            update: { score: u.score },
            create: { columnId: u.columnId, studentId: u.studentId, score: u.score },
          });
        }));
      }
    });

    return res.json({
      ok: true,
      sourceKind: ext === '.docx' ? 'docx' : 'xlsx',
      courseNameFromFile: parsed.courseName || null,
      rowsInFile: parsed.rows.length,
      matchedStudents: matched.size,
      unmatchedStudents: unmatched.slice(0, 100),
      columnsCreated: createdColumns,
      columnsMatched: matchedColumns.map((mc) => ({
        name: mc.name,
        maxScore: mc.maxScore,
        fileMax: mc.fileMax,
        maxSynced: mc.fileMax !== null && Number.isFinite(mc.fileMax) && Math.abs(mc.maxScore - mc.fileMax) > 0.001,
      })),
      skippedAutoColumns,
      columnsSyncedMax,
      cellsWritten: updates.length,
      cellsClamped,
      ignoredNonNumeric: parsed.ignoredNonNumeric,
    });
  } catch (err) {
    console.error('Grades import error:', err);
    const schemaMsg = schemaErrorMessage(err);
    if (schemaMsg) return res.status(500).json({ error: schemaMsg });
    return res.status(500).json({ error: 'Failed to import grades file' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/courses/:courseId/grades/export.xlsx — التقرير الكامل (أكسل) للطاقم
// ورقة واحدة RTL: م/اسم الطالب/اسم المستخدم/البريد + عمود لكل نشاط + المجموع/النسبة/التقدير
// v56 — أعمدة اختبارات الدروس التلقائية تُدرج بدرجاتها المحتسبة، والأعمدة
//       غير المحددة بـ checkbox لا تدخل في المجموع/النسبة/التقدير (علامة على رأسها)
// ---------------------------------------------------------------------------
router.get('/export.xlsx', requireAuth, staffOnly, async (req, res) => {
  try {
    // v69 — لم تعد تُنشأ أعمدة افتراضية (طلب المالك: إلغاء الاختبارات الافتراضية)
    await safeLoad(() => ensureLessonQuizColumns(req.course.id), null); // v56
    await safeLoad(() => ensureAssignmentZoneOrder(req.course.id), null); // v60 — أعمدة اختبارات الدروس في منطقة التكليفات
    const { enrollments, columns, entries } = await loadRoster(req.course.id);
    const autoScores = await safeLoad(() => loadAutoScores(req.course.id), []); // v56

    const autoMap = new Map(autoScores.map((a) => [`${a.studentId}|${a.columnId}`, a.score]));
    const scoreMap = new Map(entries.map((g) => [`${g.studentId}|${g.columnId}`, g.score]));
    // v59 — عمود المتوسط الافتراضي: قيمه لكل طالب ثم إدراجه في موضعه
    const asgCols = columns.filter(isAssignmentColumn);
    const aveMap = new Map();
    for (const e of enrollments) {
      const s = aveScoreForStudent(e.studentId, asgCols, scoreMap);
      if (s !== null) aveMap.set(e.studentId, s);
    }
    const allCols = withAveColumn(columns);
    /** قيمة الخلية: المتوسط الافتراضي / تلقائية ← من أفضل محاولة؛ يدوية ← من GradeEntry */
    const valueOf = (sid, c) => {
      if (c.virtualAve) return aveMap.has(sid) ? aveMap.get(sid) : null;
      if (c.auto) return autoMap.has(`${sid}|${c.id}`) ? autoMap.get(`${sid}|${c.id}`) : null;
      return scoreMap.has(`${sid}|${c.id}`) ? scoreMap.get(`${sid}|${c.id}`) : null;
    };
    // v56 — الأعمدة المحتسبة فقط تدخل في المجموع/النسبة/التقدير (المتوسط محتسب)
    const counted = allCols.filter((c) => c.includeInTotal !== false);
    const maxTotal = counted.reduce((s, c) => s + Number(c.maxScore), 0);

    const header = ['م', 'اسم الطالب', 'اسم المستخدم', 'البريد الإلكتروني'];
    for (const c of allCols) {
      header.push(`${c.name}\n(${c.maxScore})${c.includeInTotal === false ? '\n[خارج المجموع]' : ''}`);
    }
    header.push('المجموع', 'النسبة %', 'التقدير');

    const rows = [header];
    enrollments.forEach((e, i) => {
      const row = [i + 1, studentName(e.student, 'ar'), e.student.username, e.student.email];
      let total = 0;
      let hasAny = false;
      for (const c of allCols) {
        const v = valueOf(e.studentId, c);
        if (v === null || v === undefined) row.push('');
        else {
          row.push(v);
          if (c.includeInTotal !== false) { total += Number(v); hasAny = true; }
        }
      }
      const pct = maxTotal > 0 ? (total / maxTotal) * 100 : 0;
      row.push(hasAny ? Math.round(total * 100) / 100 : '');
      row.push(hasAny ? Math.round(pct * 10) / 10 : '');
      row.push(hasAny ? gradeLabel(pct) : '');
      rows.push(row);
    });

    // صف ملخص الدرجات النهائية (المجموع = مجموع الأعمدة المحتسبة فقط)
    const maxRow = ['', 'الدرجة النهائية', '', ''];
    for (const c of allCols) maxRow.push(c.maxScore);
    maxRow.push(maxTotal, 100, '');
    rows.push(maxRow);

    const ws = XLSX.utils.aoa_to_sheet(rows);
    // عرض الأعمدة: عمود الرقم + الاسم عريضان، أعمدة الأنشطة متوسطة
    ws['!cols'] = [
      { wch: 5 }, { wch: 26 }, { wch: 16 }, { wch: 30 },
      ...allCols.map(() => ({ wch: 14 })),
      { wch: 10 }, { wch: 10 }, { wch: 12 },
    ];
    // اتجاه الورقة من اليمين لليسار (تقرير عربي)
    ws['!views'] = [{ RTL: true }];
    // تثبيت صف الرؤوس
    ws['!freeze'] = { xSplit: '0', ySplit: '1' };

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'الدرجات');

    // ورقة ثانية: بيانات الكشف (المقرر + تاريخ التصدير)
    const quizCols = columns.filter((c) => c.auto);
    const excludedCols = columns.filter((c) => c.includeInTotal === false);
    const meta = [
      ['كشف درجات المقرر — منصة أكاديمية المعرفة التعليمية'],
      ['المقرر', req.course.titleAr],
      ['المعلم', ''],
      ['تاريخ التصدير', new Date().toLocaleString('ar-EG')],
      ['عدد الطلاب', enrollments.length],
      ['أنشطة التقييم', columns.map((c) => `${c.name} (${c.maxScore})`).join(' — ')],
      ...(quizCols.length ? [['أعمدة اختبارات الدروس (تلقائية)', quizCols.map((c) => c.name).join(' — ')]] : []),
      ...(excludedCols.length ? [['أعمدة خارج المجموع النهائي', excludedCols.map((c) => c.name).join(' — ')]] : []),
    ];
    const wsMeta = XLSX.utils.aoa_to_sheet(meta);
    wsMeta['!cols'] = [{ wch: 16 }, { wch: 90 }];
    wsMeta['!views'] = [{ RTL: true }];
    XLSX.utils.book_append_sheet(wb, wsMeta, 'بيانات الكشف');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="course-grades.xlsx"');
    return res.send(buf);
  } catch (err) {
    console.error('Grades export error:', err);
    return res.status(500).json({ error: 'Failed to export grades' });
  }
});

/** التقدير حسب النسبة المئوية (نظام مصري قياسي) */
function gradeLabel(pct) {
  if (pct >= 90) return 'ممتاز';
  if (pct >= 80) return 'جيد جداً';
  if (pct >= 70) return 'جيد';
  if (pct >= 60) return 'مقبول';
  if (pct >= 50) return 'ضعيف';
  return 'راسب';
}

export default router;
