import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole, requireTeacherPermission, requireStaffPerm } from '../middleware/auth.js'; // v93+v95 صلاحيات الطاقم
import { uploadMemory } from '../middleware/upload.js';
import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';

const router = Router();

// ============================================================================
// Helpers
// ============================================================================

async function canManageCourse(user, courseId) {
  if (user.role === 'OWNER') return true;
  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: { teacherId: true },
  });
  if (!course) return false;
  if (user.role === 'TEACHER') return course.teacherId === user.id;
  if (user.role === 'ADMIN') {
    const teacher = await prisma.user.findUnique({
      where: { id: course.teacherId },
      select: { createdByAdminId: true },
    });
    return teacher?.createdByAdminId === user.id;
  }
  return false;
}

function serializeBankQ(q) {
  return {
    id: q.id,
    category: q.category,
    difficulty: q.difficulty,
    type: q.type,
    text: { ar: q.textAr, en: q.textEn || q.textAr },
    hint: { ar: q.hintAr, en: q.hintEn },
    points: q.points,
    options: q.options ? JSON.parse(q.options) : null,
    correctAnswer: q.correctAnswer ? JSON.parse(q.correctAnswer) : null,
    createdAt: q.createdAt,
  };
}

// ============================================================================
// Question Bank — Teacher's reusable library of questions
// ============================================================================

/**
 * GET /api/question-bank
 * List the current teacher's question bank (with optional filters).
 * Query: ?category=&difficulty=&type=
 */
router.get('/question-bank', requireAuth, requireRole('TEACHER', 'ADMIN', 'OWNER'), requireStaffPerm('teach_questionbank', 'manage_courses'), async (req, res) => {
  try {
    // TEACHER sees their own bank; ADMIN/OWNER can pass ?teacherId= to view a
    // specific teacher's bank (after scope check), or omit to see all (owner only).
    const where = {};
    if (req.user.role === 'TEACHER') {
      where.teacherId = req.user.id;
    } else if (req.user.role === 'ADMIN') {
      const tid = req.query.teacherId;
      if (tid) {
        const t = await prisma.user.findUnique({
          where: { id: tid },
          select: { createdByAdminId: true, role: true },
        });
        if (!t || t.role !== 'TEACHER' || t.createdByAdminId !== req.user.id) {
          return res.status(403).json({ error: 'Teacher out of your scope' });
        }
        where.teacherId = tid;
      } else {
        // b21 — الأدمن يرى بنكه هو أيضاً + بنوك المعلمين الذين يديرهم
        where.OR = [
          { teacherId: req.user.id },
          { teacher: { createdByAdminId: req.user.id } },
        ];
      }
    } else {
      // OWNER
      if (req.query.teacherId) where.teacherId = req.query.teacherId;
    }

    if (req.query.category) where.category = req.query.category;
    if (req.query.difficulty) where.difficulty = req.query.difficulty;
    if (req.query.type) where.type = req.query.type;

    const items = await prisma.questionBank.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });
    return res.json({ questions: items.map(serializeBankQ) });
  } catch (err) {
    console.error('List question bank error:', err);
    return res.status(500).json({ error: 'Failed to fetch question bank' });
  }
});

/**
 * POST /api/question-bank
 * Add a new question to the bank.
 * b21 — صار متاحاً للمعلم والأدمن والمالك (بنك كل مستخدم لمفرده).
 * Body: { category?, difficulty?, type, textAr, textEn?, hintAr?, hintEn?,
 *         points?, options?, correctAnswer? }
 */
router.post('/question-bank', requireAuth, requireRole('TEACHER', 'ADMIN', 'OWNER'), requireStaffPerm('teach_questionbank/banks', 'manage_courses/course_bank'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { category, difficulty, type, textAr, textEn, hintAr, hintEn,
      points, options, correctAnswer } = req.body;
    if (!textAr) return res.status(400).json({ error: 'textAr is required' });

    const q = await prisma.questionBank.create({
      data: {
        teacherId: req.user.id,
        category: category || null,
        difficulty: difficulty || null,
        type: type || 'single_choice',
        textAr,
        textEn: textEn || null,
        hintAr: hintAr || null,
        hintEn: hintEn || null,
        points: Number(points) || 1,
        options: options ? JSON.stringify(options) : null,
        correctAnswer: correctAnswer !== undefined && correctAnswer !== null
          ? JSON.stringify(correctAnswer) : null,
      },
    });
    return res.status(201).json({ question: serializeBankQ(q) });
  } catch (err) {
    console.error('Create question bank entry error:', err);
    return res.status(500).json({ error: 'Failed to create question' });
  }
});

/**
 * PATCH /api/question-bank/:id
 * b21 — الأدمن يعدل بنكه أو بنوك معلميه؛ المعلم بنكه فقط؛ المالك الكل.
 */
router.patch('/question-bank/:id', requireAuth, requireRole('TEACHER', 'ADMIN', 'OWNER'), requireStaffPerm('teach_questionbank/banks', 'manage_courses/course_bank'), async (req, res) => { // v97 — بالفرعيات
  try {
    const existing = await prisma.questionBank.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Question not found' });
    if (req.user.role === 'TEACHER' && existing.teacherId !== req.user.id) {
      return res.status(403).json({ error: 'Not your question' });
    }
    if (req.user.role === 'ADMIN' && existing.teacherId !== req.user.id) {
      const owner = await prisma.user.findUnique({
        where: { id: existing.teacherId },
        select: { createdByAdminId: true },
      });
      if (owner?.createdByAdminId !== req.user.id) {
        return res.status(403).json({ error: 'Out of your scope' });
      }
    }
    const { category, difficulty, type, textAr, textEn, hintAr, hintEn,
      points, options, correctAnswer } = req.body;
    const data = {};
    if (category !== undefined) data.category = category || null;
    if (difficulty !== undefined) data.difficulty = difficulty || null;
    if (type !== undefined) data.type = type;
    if (textAr !== undefined) data.textAr = textAr;
    if (textEn !== undefined) data.textEn = textEn || null;
    if (hintAr !== undefined) data.hintAr = hintAr || null;
    if (hintEn !== undefined) data.hintEn = hintEn || null;
    if (points !== undefined) data.points = Number(points) || 1;
    if (options !== undefined) data.options = options ? JSON.stringify(options) : null;
    if (correctAnswer !== undefined && correctAnswer !== null) {
      data.correctAnswer = JSON.stringify(correctAnswer);
    } else if (correctAnswer === null) {
      data.correctAnswer = null;
    }

    const updated = await prisma.questionBank.update({
      where: { id: existing.id },
      data,
    });
    return res.json({ question: serializeBankQ(updated) });
  } catch (err) {
    console.error('Update question bank entry error:', err);
    return res.status(500).json({ error: 'Failed to update question' });
  }
});

/**
 * DELETE /api/question-bank/:id
 * b21 — الأدمن يحذف من بنكه أو بنوك معلميه؛ المعلم بنكه فقط؛ المالك الكل.
 */
router.delete('/question-bank/:id', requireAuth, requireRole('TEACHER', 'ADMIN', 'OWNER'), requireStaffPerm('teach_questionbank/questions', 'manage_courses/course_bank'), async (req, res) => { // v97 — بالفرعيات
  try {
    const existing = await prisma.questionBank.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Question not found' });
    if (req.user.role === 'TEACHER' && existing.teacherId !== req.user.id) {
      return res.status(403).json({ error: 'Not your question' });
    }
    if (req.user.role === 'ADMIN' && existing.teacherId !== req.user.id) {
      const owner = await prisma.user.findUnique({
        where: { id: existing.teacherId },
        select: { createdByAdminId: true },
      });
      if (owner?.createdByAdminId !== req.user.id) {
        return res.status(403).json({ error: 'Out of your scope' });
      }
    }
    await prisma.questionBank.delete({ where: { id: existing.id } });
    return res.json({ ok: true });
  } catch (err) {
    console.error('Delete question bank entry error:', err);
    return res.status(500).json({ error: 'Failed to delete question' });
  }
});

/**
 * POST /api/question-bank/bulk
 * Add many questions to the bank at once (used by Excel import + "import to bank" flow).
 * b21 — متاح للأدمن كذلك (بنكه هو).
 * Body: { questions: [ { ... }, ... ] }
 */
router.post('/question-bank/bulk', requireAuth, requireRole('TEACHER', 'ADMIN', 'OWNER'), requireStaffPerm('teach_questionbank/questions', 'manage_courses/course_bank'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { questions = [] } = req.body;
    if (!Array.isArray(questions) || questions.length === 0) {
      return res.status(400).json({ error: 'No questions provided' });
    }
    const data = questions.map(q => ({
      teacherId: req.user.id,
      category: q.category || null,
      difficulty: q.difficulty || null,
      type: q.type || 'single_choice',
      textAr: q.textAr,
      textEn: q.textEn || null,
      hintAr: q.hintAr || null,
      hintEn: q.hintEn || null,
      points: Number(q.points) || 1,
      options: q.options ? JSON.stringify(q.options) : null,
      correctAnswer: q.correctAnswer !== undefined && q.correctAnswer !== null
        ? JSON.stringify(q.correctAnswer) : null,
    })).filter(q => q.textAr);

    const result = await prisma.questionBank.createMany({ data });
    return res.status(201).json({ created: result.count });
  } catch (err) {
    console.error('Bulk create question bank error:', err);
    return res.status(500).json({ error: 'Failed to create questions' });
  }
});

/**
 * POST /api/courses/:courseId/tests/:testId/import-from-bank
 * Copy selected bank questions into a test (no live link — independent copies).
 * Body: { questionIds: [id, ...] }
 */
router.post('/courses/:courseId/tests/:testId/import-from-bank', requireAuth, requireRole('TEACHER', 'ADMIN', 'OWNER'), requireStaffPerm(['teach_questionbank', 'teach_tests'], 'manage_courses'), async (req, res) => {
  try {
    const { courseId, testId } = req.params;
    const allowed = await canManageCourse(req.user, courseId);
    if (!allowed) return res.status(403).json({ error: 'Out of your scope' });

    const test = await prisma.test.findUnique({
      where: { id: testId },
      select: { id: true, courseId: true },
    });
    if (!test || test.courseId !== courseId) {
      return res.status(404).json({ error: 'Test not found' });
    }

    const { questionIds = [] } = req.body;
    if (!Array.isArray(questionIds) || questionIds.length === 0) {
      return res.status(400).json({ error: 'No question IDs provided' });
    }

    // b21 — المعلم بنكه فقط؛ الأدمن بنكه + بنوك معلميه؛ المالك الكل
    const bankWhere = { id: { in: questionIds } };
    if (req.user.role === 'TEACHER') bankWhere.teacherId = req.user.id;
    else if (req.user.role === 'ADMIN') {
      bankWhere.OR = [
        { teacherId: req.user.id },
        { teacher: { createdByAdminId: req.user.id } },
      ];
    }

    const bankItems = await prisma.questionBank.findMany({ where: bankWhere });
    if (bankItems.length === 0) {
      return res.status(400).json({ error: 'No matching bank questions found' });
    }

    // Find current max order on the test
    const maxOrder = await prisma.question.aggregate({
      where: { testId },
      _max: { order: true },
    });
    let next = (maxOrder._max.order ?? -1) + 1;

    const data = bankItems.map(b => ({
      testId,
      type: b.type,
      textAr: b.textAr,
      textEn: b.textEn,
      hintAr: b.hintAr,
      hintEn: b.hintEn,
      points: b.points,
      order: next++,
      options: b.options,
      correctAnswer: b.correctAnswer,
      // b24 — الصعوبة تصاحب السؤال من البنك ليعمل سحب نسبة الصعوبة
      difficulty: b.difficulty || null,
    }));

    await prisma.question.createMany({ data });
    return res.status(201).json({ imported: data.length });
  } catch (err) {
    console.error('Import from bank error:', err);
    return res.status(500).json({ error: 'Failed to import questions' });
  }
});

// ============================================================================
// Excel import — parse an .xlsx/.xls/.csv file into questions
// ============================================================================

/**
 * Expected columns (header row, case-insensitive) — v28 صيغة مرجعية مبسطة:
 *   - type         : single_choice | multiple_choice | true_false | short_answer |
 *                    fill_blank | matching | essay | drawing (optional, default single_choice)
 *   - text         : نص السؤال (عربي أو إنجليزي) — إلزامي — وفي ملء الفراغات ___ مكان كل فراغ
 *   - points       : numeric points — optional (default 1)
 *   - option1..option9 : v101 — كل خيار في عمود مستقل (الصيغة الرسمية الجديدة — طلب المالك)
 *                    أسماء مقبولة: option1 / option 1 / option_1 / choice1 /
 *                    الخيار 1 / اختيار 1 / الاختيار 1 — والإنجليزية اختيارية option1_en
 *                    for matching: كل عمود زوج بصيغة "يسار=يمين"
 *   - options      : الصيغة القديمة ما زالت مقبولة — for MCQ: pipe-separated "أ|ب|ج"
 *                    for matching: pairs "يسار=يمين|يسار=يمين" (v28)
 *                    (الأعمدة المستقلة option1.. لها الأولوية إن وُجدت)
 *   - correct      : single_choice / multiple_choice المفرد: 1-based index "4"
 *                    multiple_choice المتعدد: comma-separated "1,3"
 *                    true_false: 1 = صح (True) ، 2 = خطأ (False) — ويُقبل true/false/صح/خطأ/0
 *                    short_answer: pipe-separated acceptable answers "cairo|Cairo"
 *                    fill_blank: blanks separated by "~", alternatives by "|"
 *                      e.g. "القاهرة|cairo~١٩٥٦|1956" (عدد الفراغات ___ في النص)
 *   - category     : optional category for bank import
 *   - difficulty   : كسر 0..1 (0.3 ← 2، 0.5 ← 3 على مقياس 1..5) أو 1..5 أو
 *                    v31 نسبة مئوية "30%"/"50%"/"100%" أو عدد مجرد 6..100 يُقرأ كنسبة أو
 *                    beginner/easy/intermediate/medium/hard/advanced أو سهل/متوسط/صعب
 *
 * الصيغة ثنائية اللغة القديمة (b21) ما زالت مقبولة بالكامل:
 *   text_ar/text_en/hint_ar/hint_en/options_ar/options_en/left_ar/left_en/right_ar/right_en
 *   — matching: right[i] هو التطابق الصحيح لـ left[i] (يُخلط عمود اليمين تلقائياً عند العرض)
 *
 * Returns: { questions: [ parsedQuestionObjects ] }
 * b21 — مُصدَّرة لتستخدمها مسارات الرفع الأخرى (import-quiz)
 */
export function parseExcelRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  // Normalize headers
  const rawHeader = rows[0];
  const headers = Object.keys(rawHeader).reduce((acc, k) => {
    acc[k.trim().toLowerCase()] = k;
    return acc;
  }, {});
  const get = (row, ...names) => {
    for (const n of names) {
      const key = headers[n.toLowerCase()];
      if (key && row[key] !== undefined && row[key] !== null && String(row[key]).trim() !== '') {
        return String(row[key]).trim();
      }
    }
    return '';
  };

  // v101 — أعمدة الخيارات المستقلة: كل اختيار في عمود خاص بدل عمود واحد
  // مفصول بـ | (طلب المالك: «كل اختيار في عمود مستقل وليسوا جميعاً في عمود
  // واحد»). تُكتشف بالاسم لا بالموضع: option1..option9 (أو option 1 /
  // option_1 / choice1 / الخيار 1 / اختيار 1 / الاختيار 1) والإنجليزية
  // اختيارية option1_en.. — عمود options القديم يظل مقبولاً تماماً، والأعمدة
  // المستقلة تُقدَّم إن وُجدت. عمود options/options_ar/options_en لا يطابق
  // النمط (يلزم رقم) فلا تصادم مع الصيغة القديمة.
  const optColRe = /^(?:option|opt|choice|اختيار|الاختيار|خيار|الخيار)[\s_.]*(\d+)$/;
  const optEnColRe = /^(?:option|opt|choice)[\s_.]*(\d+)[\s_.]*en$|^(?:اختيار|الاختيار|خيار|الخيار)[\s_.]*(\d+)[\s_.]*(?:إنجليزي|انجليزي)$/;
  const optCols = [];
  const optEnCols = [];
  for (const norm of Object.keys(headers)) {
    const m = norm.match(optColRe);
    if (m) { optCols.push({ num: Number(m[1]), norm }); continue; }
    const me = norm.match(optEnColRe);
    if (me) optEnCols.push({ num: Number(me[1] || me[2]), norm });
  }
  optCols.sort((a, b) => a.num - b.num);
  optEnCols.sort((a, b) => a.num - b.num);
  const hasOptCols = optCols.length > 0;
  // صف ← الخيارات من الأعمدة المستقلة [{ar, en}] — الخلايا الفارغة تُتخطى
  // والإجابات الإنجليزية تُحاذي عمودها برقمه (option3_en مع option3)
  const optionsFromCols = (row) => {
    const enByNum = new Map(optEnCols.map(c => [c.num, get(row, c.norm)]));
    const pairs = [];
    for (const c of optCols) {
      const ar = get(row, c.norm);
      if (!ar) continue;
      pairs.push({ ar, en: enByNum.get(c.num) || ar });
    }
    return pairs;
  };

  // v28/v31 — تطبيع الصعوبة إلى مقياس 1..5:
  //   كسر 0..1 (مثل 0.3) ← ×5 (0.1→1 ، 0.3→2 ، 0.5→3 ، 0.7→4 ، 0.9→5)
  //   v31 نسبة مئوية نصية "30%" / "٣٠٪" / "100%" (عرض Excel المئوي للملف المرجعي
  //   أو تصدير CSV أو كتابة يدوية) ← 30%→2 ، 50%→3 ، 100%→5
  //   v31 عدد مجرد 6..100 بلا علامة (مثل 30) يُقرأ كنسبة أيضاً — والأعداد 1..5 تبقى مستويات كما هي
  const AR_DIGITS = { '٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9' };
  const toLatinNum = (t) => t.replace(/[٠-٩]/g, d => AR_DIGITS[d] || d).replace(',', '.');
  const fracToLevel = (n) => String(Math.min(5, Math.max(1, Math.round(n * 5))));
  const normalizeDifficultyCell = (val) => {
    const s = String(val ?? '').trim();
    // v31 — صيغة النسبة المئوية الصريحة
    const pm = s.match(/^([٠-٩0-9]+(?:[.,][٠-٩0-9]+)?)\s*[%٪]$/);
    if (pm) {
      const n = Number(toLatinNum(pm[1]));
      if (Number.isFinite(n) && n > 0) return fracToLevel(n / 100);
    }
    // عدد مجرد بلا نقطة عشرية: 1..5 مستوى كما هو، و6..100 يُقرأ كنسبة
    if (/^[٠-٩0-9]+$/.test(s)) {
      const n = Number(toLatinNum(s));
      if (Number.isFinite(n) && n > 5 && n <= 100) return fracToLevel(n / 100);
      return s;
    }
    if (!/^[٠-٩0-9]*[.,][٠-٩0-9]+$/.test(s)) return s; // بلا نقطة عشرية ← كما هو
    const n = Number(toLatinNum(s));
    if (!Number.isFinite(n) || n <= 0 || n >= 1) return s;
    return fracToLevel(n);
  };

  const parsed = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    // Skip completely empty rows
    const allEmpty = Object.values(row).every(v => v === undefined || v === null || String(v).trim() === '');
    if (allEmpty) continue;

    let type = (get(row, 'type') || 'single_choice').toLowerCase();
    // v28 — عمود text الموحّد: يغذّي العربية (إلزامية) وإن كان لاتينياً صرفاً
    // يُنسخ أيضاً إلى الحقل الإنجليزي كي لا يظهر فارغاً في المنشئ
    const textArDirect = get(row, 'text_ar', 'question_ar', 'question_arabic');
    const textAny = get(row, 'text');
    const textAr = textArDirect || textAny;
    if (!textAr) continue; // skip rows without required text
    const isArabicText = /[\u0600-\u06FF]/.test(textAny || '');

    const textEn = get(row, 'text_en', 'question_en', 'question_english')
      || (textAny && !textArDirect && !isArabicText ? textAny : '');
    const hintAr = get(row, 'hint_ar');
    const hintEn = get(row, 'hint_en');
    const points = Number(get(row, 'points') || '1') || 1;
    const category = get(row, 'category');
    const difficulty = normalizeDifficultyCell(get(row, 'difficulty'));

    const optionsAr = get(row, 'options_ar', 'options');
    const optionsEn = get(row, 'options_en');
    const correctStr = get(row, 'correct', 'correct_answer', 'answer');
    // v101 — الخيارات من الأعمدة المستقلة (option1..) إن وُجدت وإلا الصيغة القديمة
    const colPairs = hasOptCols ? optionsFromCols(row) : null;

    let options = null;
    let correctAnswer = null;

    if (type === 'single_choice' || type === 'multiple_choice') {
      const arList = colPairs ? colPairs.map(p => p.ar)
        : (optionsAr ? optionsAr.split('|').map(s => s.trim()).filter(Boolean) : []);
      const enList = colPairs ? colPairs.map(p => p.en)
        : (optionsEn ? optionsEn.split('|').map(s => s.trim()).filter(Boolean) : []);
      if (arList.length === 0) continue; // invalid
      options = arList.map((ar, idx) => ({ ar, en: enList[idx] || ar }));
      if (type === 'multiple_choice' && correctStr && !String(correctStr).includes(',')) {
        // v28 — الصيغة المرجعية: multiple_choice بمؤشر واحد صحيح = اختيار مفرد
        const idx = parseInt(correctStr, 10);
        if (!isNaN(idx) && idx >= 1 && idx <= options.length) {
          type = 'single_choice';
          correctAnswer = idx - 1;
        } else {
          correctAnswer = [];
        }
      } else if (type === 'single_choice') {
        const idx = parseInt(correctStr, 10);
        if (!isNaN(idx) && idx >= 1 && idx <= options.length) correctAnswer = idx - 1;
        else correctAnswer = 0;
      } else {
        correctAnswer = correctStr
          ? correctStr.split(',').map(s => parseInt(s.trim(), 10) - 1).filter(n => !isNaN(n) && n >= 0 && n < options.length)
          : [];
      }
    } else if (type === 'true_false') {
      // v28 — تُحترم خيارات الصف إن وُجدت (مثال: True|False) وإلا الافتراضي صح/خطأ
      // v101 — الأعمدة المستقلة أولاً: option1=True وoption2=False مثلاً
      const custom = colPairs ? colPairs.map(p => p.ar)
        : (optionsAr ? optionsAr.split('|').map(s => s.trim()).filter(Boolean) : []);
      options = custom.length >= 2
        ? custom.slice(0, 2).map(x => ({ ar: x, en: x }))
        : [{ ar: 'صح', en: 'True' }, { ar: 'خطأ', en: 'False' }];
      const c = (correctStr || '').toLowerCase();
      // الصيغة المرجعية: 1 = True (index 0) ، 2 = False (index 1) — والقديم: 0 = False
      if (c === 'true' || c === 'صح' || c === '1') correctAnswer = 0;
      else if (c === 'false' || c === 'خطأ' || c === '2' || c === '0') correctAnswer = 1;
      else correctAnswer = 0;
    } else if (type === 'short_answer') {
      // pipe-separated acceptable answers
      correctAnswer = correctStr ? correctStr.split('|').map(s => s.trim()).filter(Boolean) : [];
    } else if (type === 'fill_blank') {
      // b19 — الفراغات مفصولة بـ ~ والبدائل بـ | — كل فراغ يقابل ___ في النص
      correctAnswer = correctStr
        ? correctStr.split('~').map(g => g.split('|').map(s => s.trim()).filter(Boolean))
        : [];
    } else if (type === 'matching') {
      // b19 — عمودان: right[i] هو التطابق الصحيح لـ left[i]
      const leftAr = get(row, 'left_ar', 'left') ? get(row, 'left_ar', 'left').split('|').map(s => s.trim()).filter(Boolean) : [];
      const rightAr = get(row, 'right_ar', 'right') ? get(row, 'right_ar', 'right').split('|').map(s => s.trim()).filter(Boolean) : [];
      const leftEn = get(row, 'left_en') ? get(row, 'left_en').split('|').map(s => s.trim()).filter(Boolean) : [];
      const rightEn = get(row, 'right_en') ? get(row, 'right_en').split('|').map(s => s.trim()).filter(Boolean) : [];
      if (leftAr.length >= 2 && rightAr.length === leftAr.length) {
        options = {
          left: leftAr.map((ar, idx) => ({ ar, en: leftEn[idx] || ar })),
          right: rightAr.map((ar, idx) => ({ ar, en: rightEn[idx] || ar })),
        };
        correctAnswer = null; // التطابق الصحيح ضمني بالترتيب
      } else {
        // v28 — الصيغة المرجعية القديمة: أزواج داخل options بصيغة يسار=يمين مفصولة بـ |
        // v101 — الصيغة الجديدة أولاً: كل اختيار في عموده بصيغة يسار=يمين
        const pairSource = (colPairs && colPairs.length)
          ? colPairs.map(p => p.ar)
          : (optionsAr ? optionsAr.split('|').map(s => s.trim()).filter(Boolean) : []);
        const pairs = pairSource
          .map(p => { const eq = String(p).indexOf('='); return eq === -1 ? null : [String(p).slice(0, eq).trim(), String(p).slice(eq + 1).trim()]; })
          .filter(p => p && p[0] && p[1]);
        if (pairs.length < 2) continue; // زوجان على الأقل
        options = {
          left: pairs.map(p => ({ ar: p[0], en: p[0] })),
          right: pairs.map(p => ({ ar: p[1], en: p[1] })),
        };
        correctAnswer = null;
      }
    } else if (type === 'essay' || type === 'drawing') {
      // v28 — drawing أُضيف (كان يُسقط كنوع مجهول): صورة الرسم تُرفع من المنشئ بعد الاستيراد
      options = null;
      correctAnswer = null;
    } else {
      continue; // unknown type
    }

    parsed.push({
      type,
      textAr,
      textEn: textEn || null,
      hintAr: hintAr || null,
      hintEn: hintEn || null,
      points,
      options,
      correctAnswer,
      category: category || null,
      difficulty: difficulty || null,
    });
  }
  return parsed;
}

/**
 * POST /api/tests/import-excel
 * Upload an Excel/CSV file. Returns the parsed questions (does NOT persist).
 * Multipart form-data: field "file"
 *
 * Optional query: ?save_to_bank=1 — also saves parsed questions to the
 * teacher's question bank.
 */
// b21 — الأدمن كذلك (الرفع للبنك يُنسب لبنك الأدمن نفسه)
router.post('/tests/import-excel', requireAuth, requireRole('TEACHER', 'ADMIN', 'OWNER'), requireStaffPerm('teach_tests/build', 'manage_courses/tests_builder'), uploadMemory.single('file'), async (req, res) => { // v97 — بالفرعيات
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const buf = req.file.buffer;
    const wb = XLSX.read(buf, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false });
    // Convert array-of-arrays to array-of-objects keyed by header
    if (!rows.length) return res.status(400).json({ error: 'Empty sheet' });
    const headerRow = rows[0];
    const objRows = rows.map((r, idx) => {
      if (idx === 0) {
        // Header row as object too (for parseExcelRows which expects row[0] = headers)
        const o = {};
        headerRow.forEach((h, i) => { o[String(h || '').trim()] = String(h || '').trim(); });
        return o;
      }
      const o = {};
      headerRow.forEach((h, i) => { o[String(h || '').trim()] = r[i]; });
      return o;
    });

    const parsed = parseExcelRows(objRows);
    if (parsed.length === 0) {
      return res.status(400).json({ error: 'No valid questions found in file. Check the column headers and try again.' });
    }

    // Optional: save to bank
    let bankSaved = 0;
    if (req.query.save_to_bank === '1' || req.query.save_to_bank === 'true') {
      const data = parsed.map(q => ({
        teacherId: req.user.id,
        category: q.category,
        difficulty: q.difficulty,
        type: q.type,
        textAr: q.textAr,
        textEn: q.textEn,
        hintAr: q.hintAr,
        hintEn: q.hintEn,
        points: q.points,
        options: q.options ? JSON.stringify(q.options) : null,
        correctAnswer: q.correctAnswer !== undefined && q.correctAnswer !== null
          ? JSON.stringify(q.correctAnswer) : null,
      }));
      const r = await prisma.questionBank.createMany({ data });
      bankSaved = r.count;
    }

    return res.status(200).json({ questions: parsed, bankSaved });
  } catch (err) {
    console.error('Excel import error:', err);
    return res.status(500).json({ error: 'Failed to parse Excel file' });
  }
});

/**
 * GET /api/tests/import-template
 * b21/v28 — نموذج Excel رسمي — v101: كل خيار في عمود مستقل (طلب المالك)
 *   type | text | points | option1..option4 | correct | category | difficulty
 *   - ورقة Questions Bank: كل الأنواع الثمانية بأمثلة صحيحة المحاذاة
 *   - ورقة التعليمات: شرح عربي كامل للأعمدة وقواعد كل نوع
 *   (الاستيراد يقرأ أول ورقة فقط لذا تبقى Questions Bank أولاً)
 *   الصيغة القديمة (عمود options واحد مفصول بـ |) والثنائية اللغة ما زالتا مقبولتين عند الرفع.
 */
router.get('/tests/import-template', requireAuth, requireRole('TEACHER', 'OWNER', 'ADMIN'), requireStaffPerm('teach_tests', 'manage_courses'), async (_req, res) => {
  try {
    // v101 — 10 أعمدة: كل خيار في عمود مستقل — يطابق parseExcelRows بالاسم لا بالموضع
    const header = ['type', 'text', 'points', 'option1', 'option2', 'option3', 'option4', 'correct', 'category', 'difficulty'];

    const example1 = ['single_choice', 'ما هي عاصمة مصر؟', 1, 'القاهرة', 'الإسكندرية', 'أسوان', 'الأقصر', '1', 'جغرافيا', 0.2];
    const example2 = ['multiple_choice', 'Which of the following are not components of the central dogma?', 1, 'DNA replication', 'Transcription', 'Translation', 'Fermentation', '4', 'Chapter 1', 0.3];
    const example3 = ['multiple_choice', 'اختر كل العناصر الأساسية المكوّنة للبروتين:', 2, 'الكربون', 'الهيدروجين', 'الكالسيوم', 'النيتروجين', '1,2,4', 'كيمياء حيوية', 0.6];
    const example4 = ['true_false', "Mendel's experiments on pea plants identified the exact chemical nature of DNA.", 1, 'True', 'False', '', '', '2', 'Chapter 1', 0.5];
    const example5 = ['short_answer', 'ما النبات الذي أجرى عليه مندل تجاربه؟', 1, '', '', '', '', 'البازلاء|نبات البازلاء', 'وراثة', 0.4];
    const example6 = ['fill_blank', 'تأسست جامعة القاهرة عام ___ في مدينة ___.', 2, '', '', '', '', '1908|١٩٠٨~القاهرة', 'تاريخ', 0.6];
    const example7 = ['matching', 'صل كل دولة بعاصمتها.', 3, 'مصر=القاهرة', 'السعودية=الرياض', 'الأردن=عمّان', '', '', 'جغرافيا', 0.5];
    const example8 = ['essay', 'اكتب مقالة قصيرة عن أهمية القراءة.', 5, '', '', '', '', '', 'لغة عربية', 0.8];
    const example9 = ['drawing', 'مخطط منحنى حرارة فارغ — ضع قراءات الحرارة على الرسم.', 3, '', '', '', '', '', 'علوم', 0.7];

    const ws = XLSX.utils.aoa_to_sheet([header, example1, example2, example3, example4, example5, example6, example7, example8, example9]);
    ws['!cols'] = [
      { wch: 15 }, { wch: 58 }, { wch: 8 }, { wch: 30 }, { wch: 30 }, { wch: 30 }, { wch: 30 }, { wch: 16 }, { wch: 15 }, { wch: 11 },
    ];
    // v31 — عمود difficulty يُعرض كنسبة مئوية تماماً كالملف المرجعي
    // (القيمة المخزنة كسر 0.3 ويعرضها Excel بـ 30% — والمحلل يفهم الشكلين معاً)
    {
      const range = XLSX.utils.decode_range(ws['!ref']);
      for (let R = range.s.r + 1; R <= range.e.r; ++R) {
        const addr = XLSX.utils.encode_cell({ r: R, c: 9 });
        const cell = ws[addr];
        if (cell && cell.t === 'n' && cell.v > 0 && cell.v < 1) cell.z = '0%';
      }
    }

    // ورقة التعليمات بالعربية (ثانية — الاستيراد يقرأ أول ورقة فقط)
    const guide = [
      ['📘 نموذج الأسئلة الرسمي — منصة KA التعليمية (10 أعمدة — كل خيار في عمود مستقل)'],
      [''],
      ['★ طريقة الاستخدام (3 خطوات):'],
      ['1) املأ أسئلتك في ورقة "Questions Bank" — صف واحد لكل سؤال، وصف رؤوس الأعمدة الأول لا يتغير.'],
      ['2) احفظ الملف بصيغة xlsx أو csv.'],
      ['3) ارفعه من زر «رفع اختبار من ملف» في شاشة إدارة الاختبارات أو داخل اختبارات الدرس في محتوى المقرر،'],
      ['   أو من شاشة بنك الأسئلة لتحميل الأسئلة إلى البنك.'],
      [''],
      ['★ عند الرفع كاختبار يمكنك تحديد: عنوان الاختبار، زمن الاختبار بالدقائق، درجة النجاح، عدد المحاولات المسموحة،'],
      ['   وعدد الأسئلة التي تظهر للطالب عشوائياً من مجموع الأسئلة (مثال: رفعت 50 سؤالاً وحددت 10 → كل محاولة تسحب 10 عشوائية مختلفة)،'],
      ['   ونسبة صعوبة الاختبار المئوية (مثال: 50% ← تُسحب الأسئلة عشوائياً بدرجات متنوعة بحيث متوسط صعوبتها ≈ 50%،'],
      ['   وتتطلب تحديد عدد أسئلة معروضة أقل من إجمالي أسئلة الملف)، وخلط ترتيب الأسئلة/الخيارات،'],
      ['   واختيار «نشر فوراً» ليظهر الاختبار للطلاب مباشرة أو «مسودة» لتجربته أولاً.'],
      [''],
      ['★ الأعمدة العشرة:'],
      ['type: نوع السؤال — إحدى القيم: single_choice / multiple_choice / true_false / short_answer / fill_blank / matching / essay / drawing'],
      ['text: نص السؤال عربي أو إنجليزي (إلزامي) — وفي أسئلة ملء الفراغات ضع ___ مكان كل فراغ'],
      ['points: درجة السؤال (افتراضي 1)'],
      ['option1..option4: كل خيار في عمود مستقل — الخيار الأول في option1 والثاني في option2 وهكذا (الصيغة الجديدة — طلب المالك).'],
      ['   تحتاج أكثر من 4 خيارات؟ أضف عموداً جديداً باسم option5 (وحتى option9) بنفس الترقيم والنظام يفهمه تلقائياً.'],
      ['   وفي أسئلة التوصيل matching اكتب كل زوج في عموده بصيغة يسار=يمين (مثال: option1 = مصر=القاهرة).'],
      ['   (الصيغة القديمة: عمود options واحد مفصول بالرمز | — ما زالت مقبولة عند الرفع والأعمدة المستقلة تُقدّم إن وُجدت)'],
      ['correct: الإجابة الصحيحة — قواعدها لكل نوع في الأسفل'],
      ['category: تصنيف السؤال (اختياري — يظهر في بنك الأسئلة)'],
      ['difficulty: مستوى الصعوبة — يقبل كسراً من 0 إلى 1 (مثال: 0.2 سهل جداً ، 0.5 متوسط ، 0.8 صعب جداً)'],
      ['   أو نسبة مئوية مثل 30% أو 50% (وهي الطريقة التي يعرض بها Excel كسور هذا العمود في القالب والملف المرجعي —'],
      ['   30% تعادل 0.3 ، 50% تعادل 0.5 ، 100% أقصى صعوبة) — ويُقبل أيضاً رقماً من 1 إلى 5 أو الكلمات: easy / medium / hard'],
      ['   أو سهل / متوسط / صعب — وهو أساس ميزة «نسبة صعوبة الاختبار %»'],
      [''],
      ['★ قواعد عمود correct لكل نوع:'],
      ['single_choice: رقم موضع الخيار الصحيح بدءاً من 1 حسب رقم عموده (option1 = 1 ، option2 = 2 ، option3 = 3 ، option4 = 4)'],
      ['multiple_choice: رقم واحد = سؤال اختيار مفرد (مثال: 4) — وأرقام متعددة مفصولة بفاصلة = اختيار متعدد (مثال: 1,3)'],
      ['true_false: 1 = صح (True) و 2 = خطأ (False) — ويُقبَل أيضاً true / false أو صح / خطأ'],
      ['short_answer: الإجابات المقبولة في عمود correct مفصولة بـ | ويُقبل أي منها بلا حساسية لحالة الأحرف (أعمدة الخيارات تُترك فارغة)'],
      ['fill_blank: بدائل كل فراغ مفصولة بـ | والفراغات تُفصل بـ ~ بنفس ترتيب ___ في النص (مثال: 1908|١٩٠٨~القاهرة) — أعمدة الخيارات فارغة'],
      ['matching: اتركه فارغاً — الأزواج في أعمدة option1..option4 بصيغة يسار=يمين (يُعرض عمود اليمين للطالب مخلوطاً تلقائياً)'],
      ['essay: اتركه فارغاً — يُصحح يدوياً من شاشة النتائج'],
      ['drawing: اتركه فارغاً — ارفع صورة الرسم الخالية من البيانات من داخل منشئ الاختبار بعد الاستيراد'],
      ['   (ملفات Excel لا تحمل الصور) ويُصحح يدوياً كذلك'],
      [''],
      ['★ ملاحظات:'],
      ['- احذف صفوف الأمثلة قبل الرفع النهائي، أو استخدم ملفاً جديداً بنفس رؤوس الأعمدة.'],
      ['- حفظ الملف بصيغة CSV سيكتب النسب كما تظهر (مثل 30%) — وهي صيغة مقبولة تماماً عند الرفع.'],
      ['- لا تغيّر أسماء الأعمدة في الصف الأول — يتم التعرف عليها بالاسم وليس بالموضع.'],
      ['- رأس الجدول يجب أن يبقى في الصف الأول من ورقة Questions Bank.'],
      ['- القالب نفسه يعمل لإنشاء اختبار ولتحميل بنك الأسئلة معاً.'],
      ['- الصيغة القديمة (عمود options واحد مفصول بـ |) والصيغة ثنائية اللغة (text_ar / text_en / options_ar / left_ar / right_ar ...) ما زالتا مقبولتين عند الرفع.'],
    ];
    const wsGuide = XLSX.utils.aoa_to_sheet(guide);
    wsGuide['!cols'] = [{ wch: 130 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Questions Bank');
    XLSX.utils.book_append_sheet(wb, wsGuide, 'التعليمات');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="questions-template.xlsx"');
    return res.send(buf);
  } catch (err) {
    console.error('Template download error:', err);
    return res.status(500).json({ error: 'Failed to generate template' });
  }
});

// ============================================================================
// Certificates — auto-issue to passing students + PDF download
// ============================================================================

/**
 * Helper: issue (or refresh) a certificate for a graded attempt that passed.
 * Returns the certificate (or null if test.autoCertificate is off / attempt not graded / not passed).
 */
async function maybeIssueCertificate(attempt, test) {
  if (!test.autoCertificate) return null;
  if (attempt.status !== 'graded' || !attempt.passed) return null;

  // Check if a certificate already exists for this (test, student)
  const existing = await prisma.certificate.findUnique({
    where: { testId_studentId: { testId: test.id, studentId: attempt.studentId } },
  });
  // If existing has a higher percentage, keep it; otherwise update with this attempt
  if (existing && existing.percentage >= attempt.percentage) {
    return existing;
  }

  const verifyCode = `KA-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const data = {
    testId: test.id,
    studentId: attempt.studentId,
    attemptId: attempt.id,
    score: attempt.score,
    maxScore: attempt.maxScore,
    percentage: attempt.percentage,
    verifyCode,
  };
  if (existing) {
    return await prisma.certificate.update({
      where: { id: existing.id },
      data: { ...data, verifyCode: undefined }, // keep the original verify code
    });
  }
  return await prisma.certificate.create({ data });
}

/**
 * GET /api/student/certificates
 * List all certificates owned by the current student.
 */
router.get('/student/certificates', requireAuth, requireRole('STUDENT'), async (req, res) => {
  try {
    const certs = await prisma.certificate.findMany({
      where: { studentId: req.user.id },
      orderBy: { issuedAt: 'desc' },
      include: {
        test: {
          select: {
            id: true, titleAr: true, titleEn: true,
            certificateTitleAr: true, certificateTitleEn: true,
            course: { select: { id: true, titleAr: true, titleEn: true } },
          },
        },
      },
    });
    return res.json({
      certificates: certs.map(c => ({
        id: c.id,
        testId: c.testId,
        attemptId: c.attemptId,
        score: c.score,
        maxScore: c.maxScore,
        percentage: c.percentage,
        verifyCode: c.verifyCode,
        issuedAt: c.issuedAt,
        test: {
          id: c.test.id,
          title: { ar: c.test.titleAr, en: c.test.titleEn || c.test.titleAr },
          certificateTitle: {
            ar: c.test.certificateTitleAr || 'شهادة إتمام',
            en: c.test.certificateTitleEn || 'Certificate of Completion',
          },
          course: c.test.course ? {
            id: c.test.course.id,
            title: { ar: c.test.course.titleAr, en: c.test.course.titleEn || c.test.course.titleAr },
          } : null,
        },
      })),
    });
  } catch (err) {
    console.error('List student certificates error:', err);
    return res.status(500).json({ error: 'Failed to fetch certificates' });
  }
});

/**
 * GET /api/certificates/:id/download
 * Download the certificate as a PDF. The requesting student must own it;
 * teachers/admins/owners can download any certificate in their scope.
 */
router.get('/certificates/:id/download', requireAuth, async (req, res) => {
  try {
    const cert = await prisma.certificate.findUnique({
      where: { id: req.params.id },
      include: {
        student: { select: { id: true, nameAr: true, nameEn: true, email: true } },
        test: {
          select: {
            id: true, titleAr: true, titleEn: true,
            certificateTitleAr: true, certificateTitleEn: true,
            teacher: { select: { id: true, nameAr: true, nameEn: true, createdByAdminId: true } },
            course: { select: { id: true, titleAr: true, titleEn: true } },
          },
        },
      },
    });
    if (!cert) return res.status(404).json({ error: 'Certificate not found' });

    // Scope check
    if (req.user.role === 'STUDENT' && cert.studentId !== req.user.id) {
      return res.status(403).json({ error: 'Not your certificate' });
    }
    if (req.user.role === 'TEACHER' && cert.test.teacher.id !== req.user.id) {
      return res.status(403).json({ error: 'Out of your scope' });
    }
    if (req.user.role === 'ADMIN' && cert.test.teacher.createdByAdminId !== req.user.id) {
      return res.status(403).json({ error: 'Out of your scope' });
    }

    // Get platform name
    const settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    const platformNameAr = settings?.platformNameAr || 'منصة أكاديمية المعرفة';
    const platformNameEn = settings?.platformNameEn || 'Knowledge Academy';

    const studentName = req.query.lang === 'en'
      ? (cert.student.nameEn || cert.student.nameAr)
      : cert.student.nameAr;
    const courseTitle = req.query.lang === 'en'
      ? (cert.test.course?.titleEn || cert.test.course?.titleAr || '')
      : (cert.test.course?.titleAr || cert.test.course?.titleEn || '');
    const testTitle = req.query.lang === 'en'
      ? (cert.test.titleEn || cert.test.titleAr)
      : cert.test.titleAr;
    const certTitle = req.query.lang === 'en'
      ? (cert.test.certificateTitleEn || 'Certificate of Completion')
      : (cert.test.certificateTitleAr || 'شهادة إتمام');
    const platformName = req.query.lang === 'en' ? platformNameEn : platformNameAr;
    const isAr = req.query.lang !== 'en';

    // ---- Build PDF ----
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margins: { top: 50, bottom: 50, left: 60, right: 60 },
    });
    res.setHeader('Content-Type', 'application/pdf');
    const filename = `certificate-${cert.verifyCode}.pdf`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    doc.pipe(res);

    // Outer decorative frame
    const pageW = doc.page.width;
    const pageH = doc.page.height;
    doc.rect(20, 20, pageW - 40, pageH - 40).lineWidth(3).strokeColor('#0891B2').stroke();
    doc.rect(30, 30, pageW - 60, pageH - 60).lineWidth(1).strokeColor('#F97316').stroke();

    // Top badge
    doc.fillColor('#0891B2').fontSize(48).font('Helvetica-Bold').text('★', 0, 60, { align: 'center' });

    // Platform name
    doc.fillColor('#0C4A6E').fontSize(20).font('Helvetica-Bold')
      .text(platformName, 60, 115, { align: 'center', width: pageW - 120 });

    // Certificate title
    doc.fillColor('#F97316').fontSize(34).font('Helvetica-Bold')
      .text(certTitle, 60, 150, { align: 'center', width: pageW - 120 });

    // Divider
    doc.moveTo(pageW / 2 - 80, 200).lineTo(pageW / 2 + 80, 200).lineWidth(2).strokeColor('#F97316').stroke();

    // "This certifies that"
    doc.fillColor('#475569').fontSize(14).font('Helvetica')
      .text(isAr ? 'تشهد هذه الشهادة بأن' : 'This is to certify that', 60, 220, { align: 'center', width: pageW - 120 });

    // Student name
    doc.fillColor('#0C4A6E').fontSize(32).font('Helvetica-Bold')
      .text(studentName, 60, 250, { align: 'center', width: pageW - 120 });

    // Description line
    const descLine = isAr
      ? `قد اجتاز بنجاح اختبار "${testTitle}"${courseTitle ? ` ضمن مقرر "${courseTitle}"` : ''}`
      : `has successfully completed the exam "${testTitle}"${courseTitle ? ` in course "${courseTitle}"` : ''}`;
    doc.fillColor('#475569').fontSize(13).font('Helvetica')
      .text(descLine, 60, 300, { align: 'center', width: pageW - 120 });

    // Score box
    doc.fillColor('#059669').fontSize(18).font('Helvetica-Bold')
      .text(
        isAr
          ? `الدرجة: ${cert.score} / ${cert.maxScore}  (${cert.percentage.toFixed(1)}%)`
          : `Score: ${cert.score} / ${cert.maxScore}  (${cert.percentage.toFixed(1)}%)`,
        60, 335, { align: 'center', width: pageW - 120 }
      );

    // Date
    const dateStr = new Date(cert.issuedAt).toLocaleDateString(isAr ? 'ar-EG' : 'en-US', {
      year: 'numeric', month: 'long', day: 'numeric',
    });
    doc.fillColor('#475569').fontSize(12).font('Helvetica')
      .text(isAr ? `تاريخ الإصدار: ${dateStr}` : `Issued on: ${dateStr}`, 60, 365, { align: 'center', width: pageW - 120 });

    // Verify code footer
    doc.fillColor('#94A3B8').fontSize(10).font('Helvetica-Oblique')
      .text(
        isAr ? `كود التحقق: ${cert.verifyCode}` : `Verification Code: ${cert.verifyCode}`,
        60, pageH - 80, { align: 'center', width: pageW - 120 }
      );

    // Signatures row
    const sigY = pageH - 130;
    doc.moveTo(120, sigY).lineTo(280, sigY).lineWidth(1).strokeColor('#475569').stroke();
    doc.moveTo(pageW - 280, sigY).lineTo(pageW - 120, sigY).lineWidth(1).strokeColor('#475569').stroke();
    doc.fillColor('#475569').fontSize(11).font('Helvetica')
      .text(isAr ? 'توقيع المعلم' : 'Teacher Signature', 120, sigY + 5, { width: 160, align: 'center' });
    doc.fillColor('#475569').fontSize(11).font('Helvetica')
      .text(isAr ? 'ختم المنصة' : 'Platform Seal', pageW - 280, sigY + 5, { width: 160, align: 'center' });

    doc.end();
    // The stream is flushed by pdfkit; no res.send() needed.
  } catch (err) {
    console.error('Certificate download error:', err);
    if (!res.headersSent) return res.status(500).json({ error: 'Failed to generate certificate' });
  }
});

/**
 * GET /api/certificates/verify/:code
 * Public verification endpoint — returns basic info without auth.
 */
router.get('/certificates/verify/:code', async (req, res) => {
  try {
    const cert = await prisma.certificate.findUnique({
      where: { verifyCode: req.params.code },
      include: {
        student: { select: { nameAr: true, nameEn: true } },
        test: { select: { titleAr: true, titleEn: true } },
      },
    });
    if (!cert) return res.status(404).json({ valid: false, error: 'Certificate not found' });
    return res.json({
      valid: true,
      studentName: { ar: cert.student.nameAr, en: cert.student.nameEn || cert.student.nameAr },
      testTitle: { ar: cert.test.titleAr, en: cert.test.titleEn || cert.test.titleAr },
      percentage: cert.percentage,
      score: cert.score,
      maxScore: cert.maxScore,
      issuedAt: cert.issuedAt,
    });
  } catch (err) {
    console.error('Verify certificate error:', err);
    return res.status(500).json({ valid: false, error: 'Verification failed' });
  }
});

/**
 * GET /api/teacher/certificates
 * List all certificates issued for the current teacher's tests.
 */
router.get('/teacher/certificates', requireAuth, requireRole('TEACHER', 'ADMIN', 'OWNER'), requireStaffPerm('teach_certificates', 'manage_courses'), async (req, res) => {
  try {
    const where = {};
    if (req.user.role === 'TEACHER') {
      where.test = { teacherId: req.user.id };
    } else if (req.user.role === 'ADMIN') {
      where.test = { teacher: { createdByAdminId: req.user.id } };
    }
    const certs = await prisma.certificate.findMany({
      where,
      orderBy: { issuedAt: 'desc' },
      take: 1000,
      include: {
        student: { select: { id: true, nameAr: true, nameEn: true, username: true, email: true } },
        test: {
          select: {
            id: true, titleAr: true, titleEn: true,
            course: { select: { id: true, titleAr: true, titleEn: true } },
          },
        },
      },
    });
    return res.json({
      certificates: certs.map(c => ({
        id: c.id,
        testId: c.testId,
        attemptId: c.attemptId,
        score: c.score,
        maxScore: c.maxScore,
        percentage: c.percentage,
        verifyCode: c.verifyCode,
        issuedAt: c.issuedAt,
        student: {
          id: c.student.id,
          name: { ar: c.student.nameAr, en: c.student.nameEn || c.student.nameAr },
          username: c.student.username,
          email: c.student.email,
        },
        test: {
          id: c.test.id,
          title: { ar: c.test.titleAr, en: c.test.titleEn || c.test.titleAr },
          course: c.test.course ? {
            id: c.test.course.id,
            title: { ar: c.test.course.titleAr, en: c.test.course.titleEn || c.test.course.titleAr },
          } : null,
        },
      })),
    });
  } catch (err) {
    console.error('List teacher certificates error:', err);
    return res.status(500).json({ error: 'Failed to fetch certificates' });
  }
});

export default router;
export { maybeIssueCertificate };
