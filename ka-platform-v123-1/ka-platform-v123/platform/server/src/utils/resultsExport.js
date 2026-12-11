/**
 * v35 — ملف نتائج الاختبار على التخزين السحابي (خارج Vercel)
 *
 * الطلب: «نتائج الطلاب والاختبارات التي يقوم النظام بإنشائها يتم تخزينها على
 * الدرايف وليس على vercel حتي نوفر مساحة لتكون المنصة أسرع».
 *
 * آلية العمل:
 *   - بعد كل تسليم (submit) يُعاد توليد ملف Excel بنتائج الاختبار (SheetJS)
 *     ويُرفع على Cloudinary (raw) برابط عام ثابت — نفس مكان ملفات إجابات
 *     الطلاب — فتحتفظ نسخة النتائج الكاملة على التخزين السحابي لا في قاعدة
 *     البيانات، ويبقى رابط جاهز للمشاركة/التنزيل في شاشة النتائج.
 *   - الخنق: 60 ثانية بين توليدين تلقائيين للاختبار نفسه (التسليمات المتتالية
 *     لا تُولّد ملفاً لكل تسليم) — والزر «تحديث الآن» يتجاوز الخنق دائماً.
 *   - بلا مفاتيح Cloudinary ← publishing معطّل بلطف (enabled:false) وكل شيء
 *     آخر يعمل كما هو — لا فشل ولا انهيار.
 */

import * as XLSX from 'xlsx';
import prisma from './prisma.js';
import { v2 as cloudinary } from 'cloudinary';
import { configureCloudinary } from './cloudDelivery.js';
// v46 — دمج إجابات المحاولات المفرّغة من لقطات Google Drive كي يبقى ملف Excel كاملاً
import { attachArchivedAnswers, driveArchiveReady } from './driveArchive.js';

const AUTO_THROTTLE_MS = 60 * 1000;
const lastAutoPublish = new Map(); // testId → timestamp

/** هل التخزين السحابي مهيأ؟ (نفس شرط uploads.js الثلاثي) */
export function cloudReady() {
  return !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
}

/** صياغة تاريخ للعرض داخل Excel: YYYY-MM-DD HH:MM (UTC) */
function fmtDate(d) {
  if (!d) return '';
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return '';
  return t.toISOString().replace('T', ' ').slice(0, 16);
}

const STATUS_AR = { in_progress: 'لم تُسلّم', submitted: 'سُلّمت', graded: 'صُحّحت' };
const STATUS_EN = { in_progress: 'In progress', submitted: 'Submitted', graded: 'Graded' };

/** وصف الإجابة الصحيحة للعرض في ورقة الأسئلة */
function describeCorrect(q) {
  try {
    const ca = q.correctAnswer ? JSON.parse(q.correctAnswer) : null;
    const opts = q.options ? JSON.parse(q.options) : null;
    if (q.type === 'single_choice' || q.type === 'true_false') {
      const idx = Number(ca);
      if (Number.isFinite(idx) && Array.isArray(opts) && opts[idx]) {
        const o = opts[idx];
        return `(${idx + 1}) ${typeof o === 'string' ? o : (o.ar || o.en || '')}`;
      }
      return String(ca ?? '—');
    }
    if (q.type === 'multiple_choice') {
      if (Array.isArray(ca) && Array.isArray(opts)) {
        return ca.map(i => `(${Number(i) + 1}) ${typeof opts[i] === 'string' ? opts[i] : (opts[i]?.ar || opts[i]?.en || '')}`).join(' ، ');
      }
      return String(ca ?? '—');
    }
    if (q.type === 'short_answer') {
      return Array.isArray(ca) ? ca.join(' / ') : String(ca ?? '—');
    }
    return q.type === 'essay' ? 'تصحيح يدوي / Manual grading' : String(ca ?? '—');
  } catch {
    return '—';
  }
}

const TYPE_AR = {
  single_choice: 'اختيار واحد',
  multiple_choice: 'اختيار متعدد',
  true_false: 'صح/خطأ',
  short_answer: 'إجابة قصيرة',
  essay: 'مقالي',
  matching: 'توصيل',
  drawing: 'رسم',
};

/** بناء مصنف النتائج: ورقة النتائج + ورقة أسئلة الاختبار */
export async function buildResultsWorkbook(testId) {
  const test = await prisma.test.findUnique({
    where: { id: testId },
    include: {
      questions: { orderBy: { order: 'asc' }, select: { id: true, type: true, textAr: true, textEn: true, points: true, order: true, options: true, correctAnswer: true } },
      attempts: {
        orderBy: { startedAt: 'asc' },
        include: {
          student: { select: { nameAr: true, nameEn: true, username: true, email: true } },
          answers: { select: { questionId: true, isCorrect: true, pointsAwarded: true, response: true } },
        },
      },
    },
  });
  if (!test) throw Object.assign(new Error('Test not found'), { code: 'NO_TEST' });

  // v46 — إجابات المحاولات المفرّغة (على Drive) تُدمَج من اللقطات (سقف 200)
  if (driveArchiveReady()) {
    let mergeCap = 200;
    for (const a of test.attempts) {
      if ((a.answersArchived || !a.answers?.length) && a.archiveFileId && mergeCap > 0) {
        mergeCap -= 1;
        try {
          const merged = await attachArchivedAnswers(a);
          a.answers = merged.answers;
        } catch { /* صفوف ناقصة لهذه المحاولة فقط */ }
      }
    }
  }

  const rows = test.attempts.map(a => {
    const correct = a.answers.filter(x => x.isCorrect === true).length;
    const wrong = a.answers.filter(x => x.isCorrect === false).length;
    const blank = a.answers.filter(x => x.isCorrect == null).length;
    return {
      'الطالب / Student': a.student?.nameAr || a.student?.nameEn || a.student?.username || a.studentId,
      'اسم المستخدم / Username': a.student?.username || '',
      'البريد / Email': a.student?.email || '',
      'الحالة / Status': `${STATUS_AR[a.status] || a.status} / ${STATUS_EN[a.status] || a.status}`,
      'الدرجة / Score': Math.round((a.score || 0) * 100) / 100,
      'من / Out of': Math.round((a.maxScore || 0) * 100) / 100,
      'النسبة % / Percent %': Math.round((a.percentage || 0) * 10) / 10,
      'النجاح / Passed': a.status === 'graded' || a.status === 'submitted' ? (a.passed ? 'نعم / Yes' : 'لا / No') : '',
      'بدأت / Started': fmtDate(a.startedAt),
      'سُلّمت / Submitted': fmtDate(a.submittedAt),
      'أسئلة المحاولة / Questions': a.answers.length,
      'صحيحة / Correct': correct,
      'خاطئة / Wrong': wrong,
      'بلا تصحيح / Ungraded': blank,
    };
  });

  const sheetOpts = [
    ...test.questions.map(q => ({
      '#': (q.order ?? 0) + 1,
      'السؤال / Question': q.textAr || q.textEn || '',
      'النوع / Type': `${TYPE_AR[q.type] || q.type} / ${q.type}`,
      'النقاط / Points': q.points,
      'الإجابة الصحيحة / Correct answer': describeCorrect(q),
    })),
  ];

  const wb = XLSX.utils.book_new();
  const s1 = XLSX.utils.json_to_sheet(rows.length ? rows : [{ 'النتائج / Results': 'لا توجد محاولات بعد / No attempts yet' }]);
  s1['!cols'] = [{ wch: 26 }, { wch: 18 }, { wch: 28 }, { wch: 20 }, { wch: 10 }, { wch: 10 }, { wch: 14 }, { wch: 12 }, { wch: 18 }, { wch: 18 }, { wch: 14 }, { wch: 10 }, { wch: 10 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(wb, s1, 'النتائج');
  const s2 = XLSX.utils.json_to_sheet(sheetOpts.length ? sheetOpts : [{ 'الأسئلة / Questions': 'لا توجد أسئلة / No questions' }]);
  s2['!cols'] = [{ wch: 5 }, { wch: 70 }, { wch: 22 }, { wch: 9 }, { wch: 44 }];
  XLSX.utils.book_append_sheet(wb, s2, 'الأسئلة');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return { buffer, attempts: test.attempts.length, title: test.titleAr || test.titleEn || test.id };
}

/** رفع بايتات xlsx إلى Cloudinary raw برابط ثابت (overwrite + invalidate) */
async function uploadResultsBuffer(testId, buffer) {
  configureCloudinary(cloudinary);
  const safeId = String(testId).replace(/[^a-zA-Z0-9_-]/g, '').slice(-24);
  const res = await new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: 'raw',
        folder: 'knowledge-academy/results',
        public_id: `results-${safeId}.xlsx`,
        overwrite: true,
        invalidate: true,
        discard_original_filename: true,
        filename_override: `results-${safeId}.xlsx`,
      },
      (err, r) => (err ? reject(err) : resolve(r)),
    );
    stream.end(buffer);
  });
  return res?.secure_url || res?.url;
}

/**
 * توليد النتائج ورفعها وتحديث الاختبار — يرمي {code:'NO_CLOUD'|'NO_ATTEMPTS'|...}
 * عند عدم توفر الشروط (يعالجها المستدعي بحرية).
 */
export async function publishTestResults(testId) {
  if (!cloudReady()) {
    throw Object.assign(new Error('Cloud storage is not configured | مفاتيح التخزين السحابي غير مهيأة'), { code: 'NO_CLOUD' });
  }
  const { buffer, attempts } = await buildResultsWorkbook(testId);
  if (!attempts) {
    throw Object.assign(new Error('No attempts to publish | لا توجد محاولات بعد'), { code: 'NO_ATTEMPTS' });
  }
  const url = await uploadResultsBuffer(testId, buffer);
  const at = new Date();
  await prisma.test.update({
    where: { id: testId },
    data: { resultsUrl: url, resultsAt: at, resultsCount: attempts },
  });
  return { url, at, attempts };
}

/**
 * النشر التلقائي بعد كل تسليم — غير معيق (fire-and-forget) ومخنوق 60 ثانية
 * لكل اختبار. أي خطأ يُطبع فقط ولا يمسّ استجابة التسليم إطلاقاً.
 */
export function autoPublishResults(testId) {
  try {
    const last = lastAutoPublish.get(testId) || 0;
    if (Date.now() - last < AUTO_THROTTLE_MS) return;
    lastAutoPublish.set(testId, Date.now());
    if (!cloudReady()) return;
    setImmediate(() => {
      publishTestResults(testId)
        .then(() => console.log(`☁️ v35 results auto-published: test=${testId}`))
        .catch(err => console.warn(`v35 results auto-publish skipped (test=${testId}):`, err?.code || err?.message));
    });
  } catch { /* غير حرج أبداً */ }
}
