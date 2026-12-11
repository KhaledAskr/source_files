import { Router } from 'express';
import { requireAuth, requireRole, requireTeacherPermission, requireStaffPerm } from '../middleware/auth.js'; // v93+v95 صلاحيات الطاقم
import { isCourseStaff, isEnrolled, loadCourse } from '../utils/courseAccess.js';
// v33 — محرك السحب المشترك (نفس محرك from-bank حرفياً)
import { pickFromBankPool } from '../utils/bankPick.js';
// v35/v37 — المصدر الخارجي هو المصدر الوحيد للبنك: Drive/رابط مباشر/ملف سحابي + كاش
// v37 — لم تعد هناك نسخة مخزنة من أسئلة البنك في قاعدة البيانات إطلاقاً
// v92 — قائمة بنوك لكل مقرر + حذف/استعادة أسئلة (حجب بالمعرّف المستقر)
// v93 — صلاحيات الطالب لكل بنك: الظهور بمدة (أيام/ساعات) والنسخ والتحميل
import {
  bankSummaryFor, getBankPool, setSourceFromUrl, setSourceFromFile,
  refreshSource, deleteSource, loadSourceRow, serializeSource,
  deleteBankQuestion, restoreBankQuestion, listBankDeleted,
  isStudentVisibleNow, updateBankAccess, mergeChapterSummaries,
} from '../utils/bankSource.js';
import { uploadMemory } from '../middleware/upload.js';

const router = Router();

/** v35 — إجابة موحدة لأخطاء المصدر (ثنائية اللغة + كود) */
const bankErrRes = (res, err) => {
  const code = err?.code || 'BANK_ERROR';
  const msg = err?.message || 'Failed to handle bank source';
  return res.status(err?.code ? 400 : 500).json({ error: msg, code, ar: err?.ar, en: err?.en });
};

/**
 * v32→v37 — بنك أسئلة المقرر (Course Question Bank)
 *
 * الفكرة: المعلم يربط ملف بنك أسئلة (على Drive أو يرفعه للتخزين السحابي) —
 * ونفس القالب المرجعي السبعة: type | text | points | options | correct |
 * category | difficulty، وعمود category يسجّل «الشابتر» الذي يغطيه السؤال.
 * المنصة تفتح الملف وتحلّله وقت تكوين الأسئلة — بلا أي تخزين لأسئلة البنك
 * في قاعدة البيانات.
 *
 * v92 — أكثر من بنك لنفس المقرر + حذف الأسئلة + شاشة بنك الأسئلة لكل الأدوار:
 *   - كل مقرر يملك قائمة بنوك (مفتاح key لكل بنك — الأول 'main').
 *   - «حذف سؤال» يسجّل معرّفه المستقر في CourseBankQuestionFlag فيُخفى من كل
 *     مسارات المنصة (الملف على Drive لا يُلمس) والاستعادة تعيده.
 *   - GET /question-bank/banks متاح للطالب المسجل (روابط البنوك فقط بلا أسئلة)
 *     وللطاقم كاملاً (OWNER/ADMIN/TEACHER) — «شاشة بنك الأسئلة حسب المقرر».
 */

// حرس موحّد: طاقم المقرر فقط
const staffGuard = async (req, res, next) => {
  try {
    const course = await loadCourse(req.params.courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'Not your course' });
    }
    req.courseRow = course;
    next();
  } catch (err) {
    next(err);
  }
};

// v92 — حرس العرض: طاقم المقرر أو طالب مسجل في المقرر
const viewerGuard = async (req, res, next) => {
  try {
    const course = await loadCourse(req.params.courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });
    const staff = await isCourseStaff(req.user, course);
    const student = !staff && req.user?.role === 'STUDENT' && (await isEnrolled(req.user.id, course.id));
    if (!staff && !student) {
      return res.status(403).json({ error: 'Not your course' });
    }
    req.courseRow = course;
    req.isBankStaff = staff;
    next();
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/courses/:courseId/question-bank
 * ملخص بنوك المقرر (v92 — قائمة بنوك + تجميع):
 *   { origin: 'external'|'none', total, chapters: [{chapter, count}], source, banks: [...] }
 *   ?full=1  ← يعيد أيضاً الأسئلة (بدون الإجابات الصحيحة) للمعاينة
 *   ?chapter=Chapter%201  ← تصفية بشابتر معين (مع full=1)
 *   ?bank=<key>           ← بنك محدد بدل دمج الكل
 *   ?page=1&pageSize=20   ← صفحة (يمنع شاشات ثقيلة على البنوك الكبيرة)
 */
router.get('/courses/:courseId/question-bank', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, async (req, res) => {
  try {
    const summary = await bankSummaryFor(req.params.courseId);
    const payload = {
      origin: summary.origin,
      total: summary.total,
      chapters: summary.chapters,
      source: summary.source,
      banks: summary.banks,
    };
    if (req.query.full === '1') {
      const page = Math.max(1, Number(req.query.page) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 50));
      const chapter = req.query.chapter !== undefined
        ? (String(req.query.chapter) === '' ? null : String(req.query.chapter))
        : null;
      const q = String(req.query.q || '').trim();

      let questions = [];
      if (summary.origin === 'external') {
        // من كاش الملفات الخارجية — بلا استعلام قاعدة بيانات إطلاقاً
        const pool = await getBankPool(req.params.courseId, chapter ? [chapter] : [], req.query.bank || null);
        let rows = pool.rows;
        if (q) rows = rows.filter(r => String(r.textAr || '').includes(q) || String(r.textEn || '').includes(q));
        const total = rows.length;
        rows = rows.slice((page - 1) * pageSize, page * pageSize);
        questions = rows.map(r => ({
          id: r.id, chapter: r.chapter, type: r.type,
          text: { ar: r.textAr, en: r.textEn || r.textAr },
          points: r.points, difficulty: r.difficulty || null,
          bank: r._bank, bankName: r._bankName,
        }));
        payload.page = page; payload.pageSize = pageSize; payload.filtered = total;
      } else {
        // لا يوجد مصدر مرتبط = لا يوجد بنك
        payload.page = page; payload.pageSize = pageSize; payload.filtered = 0;
      }
      payload.questions = questions;
    }
    return res.json(payload);
  } catch (err) {
    console.error('Course bank list error:', err);
    return res.status(500).json({ error: 'Failed to load course bank' });
  }
});

/**
 * v92 — GET /api/courses/:courseId/question-bank/banks
 * «شاشة بنك الأسئلة حسب المقرر»: قائمة بنوك المقرر مع روابطها — للطاقم
 * (OWNER/ADMIN/TEACHER) وللطالب المسجل (روابط وعدادات فقط بلا نصوص أسئلة).
 * يرجع: { canManage, banks: [{key,name,fileName,kind,originalUrl,status,updatedAt,total,chapters,lastError}], total }
 *
 * v93 — صلاحيات الطالب لكل بنك (تشكبوكسات الطاقم):
 *   - الطالب يرى فقط البنوك «الظاهرة له» ونافذة مدتها (أيام/ساعات) لم تنتهِ.
 *   - الطالب يرى رابط الملف (فتح/تحميل) فقط إن سُمح بالتحميل — وإلا فالبنك
 *     يظهر بلا رابط خارجي مع زر «فتح البنك» لعرض أسئلته داخل المنصة إن سُمح
 *     بذلك… العرض داخل المنصة متاح لأي بنك ظاهر، والنسخ بحسب صلاحية النسخ.
 *   - كل بنك (للطاقم) يحمل الآن studentVisible/allowCopy/allowDownload/visibleUntil.
 */
router.get('/courses/:courseId/question-bank/banks', requireAuth, viewerGuard, async (req, res) => {
  try {
    const summary = await bankSummaryFor(req.params.courseId);
    const canManage = !!req.isBankStaff;
    let banks = summary.banks || [];
    let total = summary.total;
    let chapters = summary.chapters;
    if (!canManage) {
      // v93 — الطالب: البنوك الظاهرة له فقط (النافذة سارية) — الحرس خادمي
      const now = new Date();
      banks = banks.filter(b => {
        if (b.status !== 'ready') return false;
        if (!b.studentVisible || !b.visibleUntil) return false;
        const until = new Date(b.visibleUntil);
        return !Number.isNaN(until.getTime()) && until > now;
      });
      // رابط الملف (فتح/تحميل) يظهر للطالب فقط مع صلاحية التحميل — ولا fileUrl داخلي
      banks = banks.map(b => {
        const { fileUrl, ...rest } = b;
        const out = {
          key: b.key, name: b.name, fileName: b.fileName, kind: b.kind,
          status: b.status, updatedAt: b.updatedAt, total: b.total, chapters: b.chapters,
          canCopy: !!b.allowCopy, canDownload: !!b.allowDownload,
          visibleUntil: b.visibleUntil || null,
        };
        if (b.allowDownload) out.originalUrl = b.originalUrl || b.fileUrl || null;
        return out;
      });
      total = banks.reduce((s, b) => s + (b.total || 0), 0);
      chapters = mergeChapterSummaries(banks.map(b => b.chapters));
    }
    return res.json({ canManage, banks, total, chapters });
  } catch (err) {
    console.error('Course bank visible error:', err);
    return res.status(500).json({ error: 'Failed to load course banks' });
  }
});

/**
 * v93 — PATCH /api/courses/:courseId/question-bank/banks/:bankKey/access
 * صلاحيات الطالب لكل بنك — تشكبوكسات المعلم/الأدمن/المالك من شاشة البنك:
 *   body: { studentVisible?, allowCopy?, allowDownload?, visibleHours? }
 * studentVisible=true ← visibleHours مطلوبة (عدد الساعات — الأيام ×24 على
 * العميل) ويُعاد حساب نافذة الظهور من «الآن» عند كل حفظ بها (تمديد صريح).
 * studentVisible=false ← إخفاء فوري للطالب ومحو النافذة.
 * يرجع: { bank: {..., studentVisible, allowCopy, allowDownload, visibleUntil} }
 */
router.patch('/courses/:courseId/question-bank/banks/:bankKey/access', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, requireStaffPerm('teach_questionbank/student_access', 'manage_courses/course_bank'), async (req, res) => { // v97 — بالفرعيات
  try {
    // v93 — نبني التصحيح من المفاتيح المرسَلة فعلاً فقط: الحفظ الجزئي
    // (تغيير نسخ/تحميل وحده) لا يمس نافذة الظهور ولا يخفي البنك.
    const body = req.body || {};
    const patch = {};
    for (const k of ['studentVisible', 'allowCopy', 'allowDownload']) {
      if (k in body) patch[k] = body[k];
    }
    if ('visibleHours' in body) patch.visibleHours = body.visibleHours;
    const updated = await updateBankAccess(req.params.courseId, req.params.bankKey, patch);
    return res.json({ bank: serializeSource(updated) });
  } catch (err) {
    return bankErrRes(res, err);
  }
});

/**
 * v35 — GET /api/courses/:courseId/question-bank/source
 * حالة بنك محدد (افتراضي main) أو أول بنك: { linked: true, source: {...} } أو { linked: false }
 */
router.get('/courses/:courseId/question-bank/source', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, async (req, res) => {
  try {
    const source = await loadSourceRow(req.params.courseId, req.query.bank || 'main');
    return res.json({ linked: !!source, source: serializeSource(source) });
  } catch (err) {
    return bankErrRes(res, err);
  }
});

/**
 * v35/v92 — POST /api/courses/:courseId/question-bank/source
 * «ملف بنك الأسئلة موجود على درايف والمنصة تدخل عليه وتتعامل معه»:
 * JSON body: { url, name?, bank? }  — bank غائب → بنك جديد (الأول = main)
 * يجلب الملف ويحلّله (محلل v31) ويخزّن بيانات وصفية فقط — بلا صفوف أسئلة في القاعدة.
 * يرجع 201: { origin:'external', total, chapters, source }
 */
router.post('/courses/:courseId/question-bank/source', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, requireStaffPerm('teach_questionbank/banks', 'manage_courses/course_bank'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { url, name, bank } = req.body || {};
    const { source, summary, rows } = await setSourceFromUrl(req.params.courseId, url, name, bank || null);
    return res.status(201).json({
      origin: 'external',
      total: rows.length,
      bank: serializeSource(source),
      chapters: summary,
      source: serializeSource(source),
    });
  } catch (err) {
    console.error('Bank source link error:', err?.code || err?.message);
    return bankErrRes(res, err);
  }
});

/**
 * v35/v92 — POST /api/courses/:courseId/question-bank/source/file  (multipart: file)
 * لمن لا يملك رابط Drive: يرفع الملف فيُخزَّن على التخزين السحابي (Cloudinary raw)
 * ويعمل كمصدر خارجي — أيضاً بلا صفوف أسئلة في قاعدة البيانات.
 * حقول اختيارية: name (اسم البنك) و bank (مفتاح بنك قائم لاستبداله).
 */
router.post('/courses/:courseId/question-bank/source/file', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, requireStaffPerm('teach_questionbank/banks', 'manage_courses/course_bank'), uploadMemory.single('file'), async (req, res) => { // v97 — بالفرعيات
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const { source, summary, rows } = await setSourceFromFile(
      req.params.courseId, req.file, req.body?.name || '', req.body?.bank || null,
    );
    return res.status(201).json({
      origin: 'external',
      total: rows.length,
      bank: serializeSource(source),
      chapters: summary,
      source: serializeSource(source),
    });
  } catch (err) {
    console.error('Bank source file error:', err?.code || err?.message);
    return bankErrRes(res, err);
  }
});

/**
 * v35/v92 — POST /api/courses/:courseId/question-bank/source/refresh
 * بعد تعديل ملف البنك على Drive: إعادة الجلب والتحليل (بنك واحد بـ {bank}
 * أو كل البنوك بدونه) — version++ وإبطال الكاش.
 */
router.post('/courses/:courseId/question-bank/source/refresh', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, requireStaffPerm('teach_questionbank/banks', 'manage_courses/course_bank'), async (req, res) => { // v97 — بالفرعيات
  try {
    const out = await refreshSource(req.params.courseId, req.body?.bank || null);
    return res.json({
      origin: 'external',
      total: out.total,
      chapters: out.summary,
      source: serializeSource(out.source),
      bank: serializeSource(out.source),
      results: out.results || [],
    });
  } catch (err) {
    console.error('Bank source refresh error:', err?.code || err?.message);
    return bankErrRes(res, err);
  }
});

/**
 * v35/v92 — DELETE /api/courses/:courseId/question-bank/source
 * حذف بنك من المنصة — ?bank=<key> أو {bank} بنك واحد؛ بدونه كل البنوك.
 * (الملف الأصلي على Drive/التخزين يبقى كما هو — يُفصل من المنصة فقط)
 */
router.delete('/courses/:courseId/question-bank/source', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, requireStaffPerm('teach_questionbank/banks', 'manage_courses/course_bank'), async (req, res) => { // v97 — بالفرعيات
  try {
    const bank = req.query.bank || req.body?.bank || null;
    await deleteSource(req.params.courseId, bank);
    return res.json({ deleted: true, bank: bank || 'all' });
  } catch (err) {
    return bankErrRes(res, err);
  }
});

/**
 * v35/v92 — GET /api/courses/:courseId/question-bank/questions?page&pageSize&chapter&q&bank
 * معاينة صفحية للأسئلة (20/صفحة افتراضياً) — من كاش المصادر الخارجية فقط
 * بعد استبعاد المحذوف — أساس شاشة أسئلة خفيفة وسريعة على أي حجم بنك.
 *
 * v93 — «فتح البنك» للطالب المسجل: نفس المسار للطاقم وللطالب —
 *   - الطالب: أسئلة البنوك الظاهرة له فقط (نافذة المدة سارية) — إن طلب bank
 *     محدداً وجب أن يكون ظاهراً له وإلا 403. الشكل نفسه بلا خيارات ولا إجابات
 *     صحيحة (نص السؤال فقط كما في معاينة الطاقم)، والنسخ بحسب صلاحية
 *     النسخ لكل بنك (canCopy على العميل عبر /banks).
 *   - الطاقم: كما كان — كل البنوك.
 */
router.get('/courses/:courseId/question-bank/questions', requireAuth, viewerGuard, async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
    const chapter = req.query.chapter !== undefined && String(req.query.chapter) !== ''
      ? String(req.query.chapter) : null;
    const q = String(req.query.q || '').trim();
    const isStaff = !!req.isBankStaff;

    const summary = await bankSummaryFor(req.params.courseId);
    if (summary.origin !== 'external') {
      // لا يوجد مصدر مرتبط = لا يوجد بنك (لا استعلام قاعدة بيانات)
      return res.json({
        origin: summary.origin, total: 0, filtered: 0, page, pageSize,
        questions: [],
      });
    }

    // v93 — بنوك الطالب الظاهرة (النافذة سارية) — الحرس خادمي
    let visibleKeys = null;
    let visibleTotal = summary.total;
    if (!isStaff) {
      const now = new Date();
      const visBanks = (summary.banks || []).filter(b => b.status === 'ready'
        && b.studentVisible && b.visibleUntil
        && !Number.isNaN(new Date(b.visibleUntil).getTime())
        && new Date(b.visibleUntil) > now);
      visibleKeys = new Set(visBanks.map(b => String(b.key)));
      visibleTotal = visBanks.reduce((s, b) => s + (b.total || 0), 0);
      if (req.query.bank && !visibleKeys.has(String(req.query.bank))) {
        return res.status(403).json({ error: 'This bank is not available to you', code: 'BANK_HIDDEN' });
      }
    }

    const pool = await getBankPool(req.params.courseId, chapter ? [chapter] : [], req.query.bank || null);
    let rows = pool.rows;
    if (visibleKeys) rows = rows.filter(r => visibleKeys.has(String(r._bank)));
    if (q) rows = rows.filter(r => String(r.textAr || '').includes(q) || String(r.textEn || '').includes(q));
    const total = rows.length;
    rows = rows.slice((page - 1) * pageSize, page * pageSize);
    return res.json({
      origin: 'external', total: isStaff ? summary.total : visibleTotal, filtered: total, page, pageSize,
      questions: rows.map(r => ({
        id: r.id, chapter: r.chapter, type: r.type,
        text: { ar: r.textAr, en: r.textEn || r.textAr },
        points: r.points, difficulty: r.difficulty || null,
        bank: r._bank, bankName: r._bankName,
      })),
    });
  } catch (err) {
    console.error('Course bank questions error:', err);
    return res.status(500).json({ error: 'Failed to load bank questions' });
  }
});

/**
 * v92 — GET /api/courses/:courseId/question-bank/deleted
 * الأسئلة المحذوفة من داخل المنصة (لكل بنوك المقرر) مع نصها إن ما زالت
 * في الملف الخارجي — أساس قسم «الأسئلة المحذوفة» وزر الاستعادة.
 */
router.get('/courses/:courseId/question-bank/deleted', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, async (req, res) => {
  try {
    const items = await listBankDeleted(req.params.courseId);
    return res.json({ deleted: items, total: items.length });
  } catch (err) {
    console.error('Course bank deleted error:', err);
    return res.status(500).json({ error: 'Failed to load deleted bank questions' });
  }
});

/**
 * v92 — DELETE /api/courses/:courseId/question-bank/questions/:questionId?bank=<key>
 * حذف سؤال من بنك المقرر من داخل المنصة: يسجّل معرّفه المستقر في جدول
 * الحجب فيختفي من الشاشة والمعاينة والسحب للاختبارات فوراً — الملف
 * الأصلي على Drive لا يُلمس، والاستعادة تعيده.
 */
router.delete('/courses/:courseId/question-bank/questions/:questionId', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, requireStaffPerm('teach_questionbank/questions', 'manage_courses/course_bank'), async (req, res) => { // v97 — بالفرعيات
  try {
    const bank = req.query.bank || req.body?.bank || 'main';
    await deleteBankQuestion(req.params.courseId, bank, req.params.questionId, req.user?.id || null);
    return res.json({ deleted: true, bank, questionId: req.params.questionId });
  } catch (err) {
    return bankErrRes(res, err);
  }
});

/**
 * v92 — POST /api/courses/:courseId/question-bank/questions/:questionId/restore
 * استعادة سؤال محذوف ({bank} أو ?bank=) — يزول الحجب فيعود للبنك.
 */
router.post('/courses/:courseId/question-bank/questions/:questionId/restore', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, requireStaffPerm('teach_questionbank/questions', 'manage_courses/course_bank'), async (req, res) => { // v97 — بالفرعيات
  try {
    const bank = req.query.bank || req.body?.bank || 'main';
    await restoreBankQuestion(req.params.courseId, bank, req.params.questionId);
    return res.json({ restored: true, bank, questionId: req.params.questionId });
  } catch (err) {
    return bankErrRes(res, err);
  }
});

/**
 * v33 — GET /api/courses/:courseId/question-bank/pick
 * «الاختيار الآلي» داخل منشئ الاختبار: يسحب أسئلة من بنوك المقرر حسب الشابتر
 * (والنسبة المئوية للصعوبة اختيارياً) ويعيدها كاملة (بخياراتها وإجاباتها
 * الصحيحة) ليرفقها منشئ الاختبار بالاختبار محلياً ثم يحفظ — سحب تجريبي لا
 * ينشئ أو يعدّل شيئاً (dry-run).
 *   ?chapters=Chapter%201,Chapter%202  ← الشابتير المختارة (فارغ/غائب = كل البنك)
 *   ?count=10                          ← عدد السحب (0/غائب = كل أسئلة التحديد)
 *   ?difficultyPercent=30              ← توجيه اختياري بالصعوبة (نفس محرك from-bank)
 *   ?bank=<key>                        ← بنك محدد بدل دمج كل البنوك (v92)
 * يرجع: { pool, available, origin, picked: [ {type,textAr,textEn,hintAr,hintEn,points,options,correctAnswer,difficulty,chapter} ] }
 */
router.get('/courses/:courseId/question-bank/pick', requireAuth, requireRole('OWNER', 'ADMIN', 'TEACHER'), staffGuard, async (req, res) => {
  try {
    const chapters = String(req.query.chapters || '')
      .split(',')
      .map(c => c.trim())
      .filter(Boolean);

    // الحمالعة الموحدة: ملفات البنوك الخارجية فقط (بلا مسار قاعدة بيانات)
    const { rows: pool, origin } = await getBankPool(req.params.courseId, chapters, req.query.bank || null);

    const count = Math.max(0, Number(req.query.count) || 0);
    const percent = req.query.difficultyPercent;
    const { picked } = pickFromBankPool(pool, { count, percent });

    return res.json({
      pool: (await getBankPool(req.params.courseId, [])).rows.length,
      available: pool.length,
      origin,
      picked: picked.map(q => {
        let options = null;
        let correctAnswer = null;
        try { options = q.options ? JSON.parse(q.options) : null; } catch { options = null; }
        try { correctAnswer = q.correctAnswer ? JSON.parse(q.correctAnswer) : null; } catch { correctAnswer = null; }
        return {
          type: q.type,
          textAr: q.textAr,
          textEn: q.textEn || '',
          hintAr: q.hintAr || '',
          hintEn: q.hintEn || '',
          points: Number(q.points) || 1,
          options,
          correctAnswer,
          difficulty: q.difficulty || '',
          chapter: q.chapter || null,
        };
      }),
    });
  } catch (err) {
    console.error('Course bank pick error:', err);
    return res.status(500).json({ error: 'Failed to pick from course bank' });
  }
});

export default router;
