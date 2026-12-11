/**
 * v67 — تصدير نتائج جميع الاختبارات في ملف Excel واحد مرتب حسب الاختبار وتاريخه
 *
 * طلب المالك: «في صفحة الاختبارات عايزين امكانية تصدير نتائج جميع الاختبارات
 * مرتبة حسب الاختبار وتاريخه».
 *
 * البنية (ثلاث أوراق — بنفس أسلوب users.js export.xlsx و resultsExport.js):
 *   1) «ملخص الاختبارات»  — صف واحد لكل اختبار (مرتبة بالأحدث تاريخاً):
 *      الم، الاختبار، المقرر، المعلم، تاريخ الاختبار، المحاولات، سُلّمت،
 *      صُحّحت، متوسط النسبة %، أعلى درجة %، الناجحون.
 *   2) «النتائج حسب الاختبار» — لكل اختبار سطر عنوان (الاختبار + المقرر +
 *      تاريخه) ثم رأس الأعمدة ثم محاولاته مرتبة صعودياً بتاريخ التسليم
 *      (غير المسلّمة في الآخر) ثم سطر فاصل — بذلك يجتمع «حسب الاختبار وتاريخه».
 *   3) «بيانات التقرير» — تاريخ التصدير، الفلاتر، الأعداد، صادره.
 *
 * التواريخ بصيغة YYYY-MM-DD HH:MM (كما في resultsExport.js) والعناوين
 * ثنائية اللغة ثابتة (عربي / إنجليزي) بلا معامل lang — عرف التصدير القائم.
 */

import * as XLSX from 'xlsx';

const STATUS_LABEL = {
  in_progress: 'لم تُسلّم / In progress',
  submitted: 'سُلّمت / Submitted',
  graded: 'صُحّحت / Graded',
};

/** تاريخ العرض داخل Excel: YYYY-MM-DD HH:MM — فارغ عند غياب التاريخ */
function fmtDate(d) {
  if (!d) return '';
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return '';
  return t.toISOString().replace('T', ' ').slice(0, 16);
}

/** تاريخ الاختبار: موعد الاختبار المجدول إن وُجد وإلا تاريخ الإنشاء */
export function testDateOf(test) {
  return test?.startTime || test?.createdAt || null;
}

/** تقريب النسبة لخانة عشرية واحدة مع تحمّل null/undefined */
function pct(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : '';
}

/**
 * تجميع المحاولات حسب الاختبار —
 * الاختبارات: تنازلياً بتاريخ الاختبار (الأحدث أولاً).
 * المحاولات داخل الاختبار: تصاعدياً بتاريخ التسليم، وغير المسلّمة في الآخر.
 * @returns {Array<{test:object, attempts:Array, date:Date}>}
 */
export function groupAttemptsByTest(attempts) {
  const map = new Map();
  for (const a of attempts || []) {
    if (!a?.test) continue;
    if (!map.has(a.test.id)) map.set(a.test.id, { test: a.test, attempts: [] });
    map.get(a.test.id).attempts.push(a);
  }
  const groups = [...map.values()];
  for (const g of groups) {
    g.date = testDateOf(g.test);
    g.attempts.sort((x, y) => {
      const tx = x.submittedAt ? new Date(x.submittedAt).getTime() : Infinity;
      const ty = y.submittedAt ? new Date(y.submittedAt).getTime() : Infinity;
      return tx - ty;
    });
  }
  groups.sort((x, y) => (y.date ? new Date(y.date).getTime() : 0) - (x.date ? new Date(x.date).getTime() : 0));
  return groups;
}

/** إحصاءات اختبار واحد لورقة الملخص — المتوسط والأعلى على المسلّم/المصحح فقط
 *  (المحاولة الجارية نسبتها 0 افتراضياً في المخطط — إدخالها يهبط بالمتوسط ظلماً) */
function summarize(g) {
  const n = g.attempts.length;
  const submitted = g.attempts.filter((a) => a.status === 'submitted').length;
  const graded = g.attempts.filter((a) => a.status === 'graded').length;
  const pcts = g.attempts
    .filter((a) => a.status !== 'in_progress' && typeof a.percentage === 'number' && Number.isFinite(a.percentage))
    .map((a) => a.percentage);
  const avg = pcts.length ? Math.round((pcts.reduce((s, v) => s + v, 0) / pcts.length) * 10) / 10 : '';
  const top = pcts.length ? Math.round(Math.max(...pcts) * 10) / 10 : '';
  const passed = g.attempts.filter((a) => a.passed === true).length;
  return { n, submitted, graded, avg, top, passed };
}

/**
 * بناء المصنف الكامل من محاولات مجلوبة مسبقاً (النطاق بيد المسار).
 * @param {object} p
 * @param {Array} p.attempts محاولات تشمل test (title/course/teacher/times) وstudent
 * @param {{courseId?:string, teacherId?:string, status?:string}} [p.filters]
 * @param {string} [p.exporter] اسم صادر التقرير
 * @returns {{buffer:Buffer, testsCount:number, attemptsCount:number}}
 */
export function buildAllResultsWorkbook({ attempts = [], filters = {}, exporter = '' } = {}) {
  const groups = groupAttemptsByTest(attempts);

  // ── ورقة 1: ملخص الاختبارات ──
  const sumHeader = ['م', 'الاختبار / Test', 'المقرر / Course', 'المعلم / Teacher', 'تاريخ الاختبار / Test date',
    'المحاولات / Attempts', 'سُلّمت / Submitted', 'صُحّحت / Graded', 'متوسط النسبة % / Avg %', 'أعلى درجة % / Top %', 'الناجحون / Passed'];
  const sumRows = groups.map((g, i) => {
    const s = summarize(g);
    const t = g.test || {};
    return [
      i + 1,
      t.titleAr || t.titleEn || t.id || '—',
      t.course?.titleAr || t.course?.titleEn || '—',
      t.teacher?.nameAr || t.teacher?.nameEn || '—',
      fmtDate(g.date),
      s.n, s.submitted, s.graded, s.avg, s.top, s.passed,
    ];
  });
  const wsSum = XLSX.utils.aoa_to_sheet([sumHeader, ...sumRows]);
  wsSum['!cols'] = [{ wch: 4 }, { wch: 32 }, { wch: 26 }, { wch: 20 }, { wch: 17 }, { wch: 10 }, { wch: 9 }, { wch: 9 }, { wch: 14 }, { wch: 12 }, { wch: 10 }];
  wsSum['!views'] = [{ RTL: true }];
  wsSum['!freeze'] = { xSplit: '0', ySplit: '1' };

  // ── ورقة 2: النتائج حسب الاختبار (سطر عنوان لكل اختبار ثم محاولاته) ──
  const detHeader = ['م', 'الطالب / Student', 'اسم المستخدم / Username', 'البريد / Email', 'الحالة / Status',
    'الدرجة / Score', 'من / Out of', 'النسبة % / Percent %', 'النجاح / Passed', 'سُلّمت / Submitted'];
  const detRows = [];
  if (!groups.length) {
    detRows.push(['لا توجد نتائج في هذا النطاق / No results in this scope']);
  }
  for (const g of groups) {
    const t = g.test || {};
    detRows.push([`اختبار: ${t.titleAr || t.titleEn || t.id} — المقرر: ${t.course?.titleAr || t.course?.titleEn || '—'} — تاريخ الاختبار: ${fmtDate(g.date)}`]);
    detRows.push(detHeader);
    g.attempts.forEach((a, i) => {
      const st = a.student || {};
      detRows.push([
        i + 1,
        st.nameAr || st.nameEn || st.username || st.id || '—',
        st.username || '',
        st.email || '',
        STATUS_LABEL[a.status] || a.status || '',
        Math.round((a.score || 0) * 100) / 100,
        Math.round((a.maxScore || 0) * 100) / 100,
        pct(a.percentage),
        a.status === 'graded' || a.status === 'submitted' ? (a.passed ? 'نعم / Yes' : 'لا / No') : '',
        fmtDate(a.submittedAt),
      ]);
    });
    detRows.push([]); // سطر فاصل بين الاختبارات
  }
  const wsDet = XLSX.utils.aoa_to_sheet(detRows);
  wsDet['!cols'] = [{ wch: 4 }, { wch: 26 }, { wch: 16 }, { wch: 28 }, { wch: 22 }, { wch: 10 }, { wch: 9 }, { wch: 12 }, { wch: 10 }, { wch: 17 }];
  wsDet['!views'] = [{ RTL: true }];

  // ── ورقة 3: بيانات التقرير ──
  const parts = [];
  if (filters.courseId) parts.push(`courseId=${filters.courseId}`);
  if (filters.teacherId) parts.push(`teacherId=${filters.teacherId}`);
  if (filters.status) parts.push(`status=${filters.status}`);
  const meta = [
    ['تقرير نتائج جميع الاختبارات مرتبة حسب الاختبار وتاريخه — منصة أكاديمية المعرفة التعليمية'],
    ['تاريخ التصدير', new Date().toLocaleString('ar-EG')],
    ['الفلاتر', parts.length ? parts.join('  ') : 'بلا فلاتر — كل نطاق المستدعي'],
    ['عدد الاختبارات', groups.length],
    ['عدد المحاولات', (attempts || []).length],
    ['صادره', exporter || '—'],
  ];
  const wsMeta = XLSX.utils.aoa_to_sheet(meta);
  wsMeta['!cols'] = [{ wch: 16 }, { wch: 95 }];
  wsMeta['!views'] = [{ RTL: true }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsSum, 'ملخص الاختبارات');
  XLSX.utils.book_append_sheet(wb, wsDet, 'النتائج حسب الاختبار');
  XLSX.utils.book_append_sheet(wb, wsMeta, 'بيانات التقرير');

  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return { buffer, testsCount: groups.length, attemptsCount: (attempts || []).length };
}
