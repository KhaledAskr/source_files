/**
 * repro-v101-bank-template.mjs — اختبار حي v101: قالب بنك الأسئلة «كل خيار في عمود مستقل»
 *
 * يثبت من الشجرة (لا تخمين):
 *   1) المحلل الحقيقي parseExcelRows (من platform/server/src/routes/extras.js) يفهم
 *      الأعمدة المستقلة option1..option9 بأسمائها البديلة (option 1 / الخيار 1 / اختيار 1 ...)
 *      مع الإنجليزية الاختيارية option1_en.. محاذاة برقم العمود.
 *   2) الصيغة القديمة (عمود options واحد مفصول بـ |) ما زالت مقبولة — والأعمدة المستقلة
 *      تُقدَّم إن وُجدت.
 *   3) matching بالصيغة الجديدة: كل عمود زوج «يسار=يمين».
 *   4) الملف المرفق من المالك (1615 سؤالاً): تحويله للصيغة الجديدة ثم تحليله يعطي
 *      النتيجة نفسها بايتاً بايتاً للصيغة القديمة — ومعرّفات السؤال المستقرة (stableRowId)
 *      متطابقة تماماً → أعلام حذف الأسئلة على بنوك Drive القائمة تبقى سارية.
 *   5) أمثلة قالب الزر الرسمي (10 أعمدة) تُحلَّل 9/9 لكل الأنواع الثمانية.
 *
 * تشغيل: node scripts/repro-v101-bank-template.mjs   (من جذر المشروع أو من أي مكان)
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(ROOT, 'platform', 'server');
const SRC = path.join(SERVER, 'src', 'routes', 'extras.js');
const UPLOAD = path.join(ROOT, 'upload', 'Question_Bank_Genetic_Cytological_Techniques_موحد-الإجابات.xlsx');

// xlsx يُحلّ من حزمة الخادم نفسها (نفس المكتبة التي يستخدمها الإنتاج)
const require2 = createRequire(path.join(SERVER, 'package.json'));
const XLSX = require2('xlsx');

// ── استخراج parseExcelRows الحقيقية من مصدر الخادم وتشغيلها ──────────────────
const src = fs.readFileSync(SRC, 'utf8');
const start = src.indexOf('export function parseExcelRows');
if (start === -1) throw new Error('parseExcelRows not found in extras.js');
const marker = src.indexOf('/**\n * POST /api/tests/import-excel');
let seg = src.slice(start, marker);
seg = seg.slice(0, seg.lastIndexOf('}') + 1).replace('export function', 'function');
const parseExcelRows = new Function(`${seg}\nreturn parseExcelRows;`)();

const sheetToRows = (sheet) => {
  const raw = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false });
  if (!raw.length) return [];
  const headerRow = raw[0];
  return raw.map((r, idx) => {
    const o = {};
    headerRow.forEach((h, i) => { o[String(h || '').trim()] = idx === 0 ? String(h || '').trim() : r[i]; });
    return o;
  });
};

const stableRowId = (q) => {
  const basis = JSON.stringify([q.type, q.textAr, q.points, q.options, q.correctAnswer]);
  return 'x' + crypto.createHash('sha1').update(basis).digest('hex').slice(0, 16);
};

let pass = 0, fail = 0;
const ok = (cond, name) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ FAIL: ${name}`); }
};

console.log('repro-v101-bank-template — كل خيار في عمود مستقل');

// ── 1) الصيغة الجديدة: رؤوس إنجليزية ─────────────────────────────────────────
{
  const rows = [
    { type: 'type', text: 'text', points: 'points', option1: 'option1', option2: 'option2', option3: 'option3', option4: 'option4', correct: 'correct', category: 'category', difficulty: 'difficulty' },
    { type: 'single_choice', text: 'ما قطر الـ DNA؟', points: 1, option1: '2 نانومتر', option2: '11 نانومتر', option3: '30 نانومتر', option4: '700 نانومتر', correct: '1', category: 'Chapter 1', difficulty: 'beginner' },
  ];
  const q = parseExcelRows(rows);
  ok(q.length === 1, 'الصيغة الجديدة تحلَّل سؤالاً واحداً');
  ok(JSON.stringify(q[0].options) === JSON.stringify([
    { ar: '2 نانومتر', en: '2 نانومتر' }, { ar: '11 نانومتر', en: '11 نانومتر' },
    { ar: '30 نانومتر', en: '30 نانومتر' }, { ar: '700 نانومتر', en: '700 نانومتر' },
  ]), 'الخيارات تُستخرج من الأعمدة المستقلة بالترتيب');
  ok(q[0].correctAnswer === 0, 'correct=1 ← المؤشر 0');
  ok(q[0].category === 'Chapter 1' && q[0].difficulty === 'beginner', 'category/difficulty سليمة');
}
// ── 2) رؤوس عربية + option5 ─────────────────────────────────────────────────
{
  const rows = [
    { type: 'type', text: 'text', points: 'points', 'الخيار 1': 'o1', 'الخيار 2': 'o2', 'اختيار 3': 'o3', 'الاختيار 4': 'o4', 'option 5': 'o5', correct: 'correct' },
    { type: 'single_choice', text: 'س', points: 2, 'الخيار 1': 'أ', 'الخيار 2': 'ب', 'اختيار 3': 'ج', 'الاختيار 4': 'د', 'option 5': 'هـ', correct: '5' },
  ];
  const q = parseExcelRows(rows);
  ok(q.length === 1 && q[0].options.length === 5, 'الرؤوس العربية البديلة + option5 تُكتشف (5 خيارات)');
  ok(q[0].correctAnswer === 4, 'correct=5 ← المؤشر 4');
}
// ── 3) الإنجليزية الاختيارية optionN_en ──────────────────────────────────────
{
  const rows = [
    { type: 'type', text: 'text', points: 'points', option1: 'option1', option2: 'option2', 'option1_en': 'e1', 'option2_en': 'e2', correct: 'correct' },
    { type: 'single_choice', text: 'عاصمة؟', points: 1, option1: 'القاهرة', option2: 'أسوان', 'option1_en': 'Cairo', 'option2_en': 'Aswan', correct: '2' },
  ];
  const q = parseExcelRows(rows);
  ok(JSON.stringify(q[0].options) === JSON.stringify([{ ar: 'القاهرة', en: 'Cairo' }, { ar: 'أسوان', en: 'Aswan' }]), 'optionN_en يُحاذي عموده برقمه');
}
// ── 4) الصيغة القديمة ما زالت تعمل + الأولوية ────────────────────────────────
{
  const rows = [
    { type: 'type', text: 'text', points: 'points', options: 'options', correct: 'correct', category: 'category', difficulty: 'difficulty' },
    { type: 'single_choice', text: 'س', points: 1, options: 'أ|ب|ج|د', correct: '3', category: 'Chapter 2', difficulty: 0.4 },
  ];
  const q = parseExcelRows(rows);
  ok(q.length === 1 && q[0].options.length === 4 && q[0].correctAnswer === 2, 'عمود options القديم ما زال مقبولاً');
}
{
  const rows = [
    { type: 'type', text: 'text', points: 'points', option1: 'option1', option2: 'option2', options: 'options', correct: 'correct' },
    { type: 'single_choice', text: 'س', points: 1, option1: 'من الأعمدة', option2: 'أيضاً', options: 'من|العمود|الواحد', correct: '1' },
  ];
  const q = parseExcelRows(rows);
  ok(q[0].options.length === 2 && q[0].options[0].ar === 'من الأعمدة', 'الأعمدة المستقلة تُقدَّم على العمود القديم');
}
// ── 5) true_false و matching و multiple_choice بالصيغة الجديدة ───────────────
{
  const rows = [
    { type: 'type', text: 'text', points: 'points', option1: 'option1', option2: 'option2', correct: 'correct' },
    { type: 'true_false', text: 'عبارة', points: 1, option1: 'True', option2: 'False', correct: '2' },
  ];
  const q = parseExcelRows(rows);
  ok(q[0].correctAnswer === 1 && q[0].options[0].ar === 'True', 'true_false بالصيغة الجديدة: correct=2 ← False');
}
{
  const rows = [
    { type: 'type', text: 'text', points: 'points', option1: 'option1', option2: 'option2', correct: 'correct' },
    { type: 'matching', text: 'صل', points: 3, option1: 'مصر=القاهرة', option2: 'السعودية=الرياض', correct: '' },
  ];
  const q = parseExcelRows(rows);
  ok(q[0].options.left.length === 2 && q[0].options.left[0].ar === 'مصر' && q[0].options.right[1].ar === 'الرياض', 'matching بالصيغة الجديدة: كل عمود زوج يسار=يمين');
}
{
  const rows = [
    { type: 'type', text: 'text', points: 'points', option1: 'option1', option2: 'option2', option3: 'option3', option4: 'option4', correct: 'correct' },
    { type: 'multiple_choice', text: 'اختر', points: 2, option1: 'كربون', option2: 'هيدروجين', option3: 'كالسيوم', option4: 'نيتروجين', correct: '1,2,4' },
  ];
  const q = parseExcelRows(rows);
  ok(JSON.stringify(q[0].correctAnswer) === JSON.stringify([0, 1, 3]), 'multiple_choice متعدد الصواب من الأعمدة المستقلة');
}
{
  const rows = [
    { type: 'type', text: 'text', points: 'points', option1: 'option1', option2: 'option2', option3: 'option3', correct: 'correct' },
    { type: 'single_choice', text: 'س', points: 1, option1: 'أ', option2: '', option3: 'ج', correct: '2' },
  ];
  const q = parseExcelRows(rows);
  ok(q.length === 1 && q[0].options.length === 2 && q[0].options[1].ar === 'ج', 'الخلية الفارغة وسط الأعمدة تُتخطى والترتيب محفوظ');
  ok(q[0].correctAnswer === 1, 'مؤشر الصواب يعدّ الخيارات غير الفارغة (2 ← 1)');
}
// ── 6) أمثلة قالب الزر الرسمي (10 أعمدة) ─────────────────────────────────────
{
  const header = ['type', 'text', 'points', 'option1', 'option2', 'option3', 'option4', 'correct', 'category', 'difficulty'];
  const examples = [
    ['single_choice', 'ما هي عاصمة مصر؟', 1, 'القاهرة', 'الإسكندرية', 'أسوان', 'الأقصر', '1', 'جغرافيا', 0.2],
    ['multiple_choice', 'Which of the following are not components of the central dogma?', 1, 'DNA replication', 'Transcription', 'Translation', 'Fermentation', '4', 'Chapter 1', 0.3],
    ['multiple_choice', 'اختر كل العناصر الأساسية المكوّنة للبروتين:', 2, 'الكربون', 'الهيدروجين', 'الكالسيوم', 'النيتروجين', '1,2,4', 'كيمياء حيوية', 0.6],
    ['true_false', "Mendel's experiments on pea plants identified the exact chemical nature of DNA.", 1, 'True', 'False', '', '', '2', 'Chapter 1', 0.5],
    ['short_answer', 'ما النبات الذي أجرى عليه مندل تجاربه؟', 1, '', '', '', '', 'البازلاء|نبات البازلاء', 'وراثة', 0.4],
    ['fill_blank', 'تأسست جامعة القاهرة عام ___ في مدينة ___.', 2, '', '', '', '', '1908|١٩٠٨~القاهرة', 'تاريخ', 0.6],
    ['matching', 'صل كل دولة بعاصمتها.', 3, 'مصر=القاهرة', 'السعودية=الرياض', 'الأردن=عمّان', '', '', 'جغرافيا', 0.5],
    ['essay', 'اكتب مقالة قصيرة عن أهمية القراءة.', 5, '', '', '', '', '', 'لغة عربية', 0.8],
    ['drawing', 'مخطط منحنى حرارة فارغ — ضع قراءات الحرارة على الرسم.', 3, '', '', '', '', '', 'علوم', 0.7],
  ];
  const objs = [Object.fromEntries(header.map(h => [h, h]))]
    .concat(examples.map(e => Object.fromEntries(header.map((h, i) => [h, e[i]]))));
  const q = parseExcelRows(objs);
  ok(q.length === 9, `أمثلة القالب: 9/9 أنواع تُحلَّل (الناتج ${q.length})`);
  ok(q[0].options.length === 4 && q[0].correctAnswer === 0, 'قالب single_choice سليم');
  ok(q[2].correctAnswer.length === 3, 'قالب multiple_choice 1,2,4 سليم');
  ok(q[3].correctAnswer === 1, 'قالب true_false سليم');
  ok(JSON.stringify(q[4].correctAnswer) === JSON.stringify(['البازلاء', 'نبات البازلاء']), 'قالب short_answer سليم');
  ok(q[5].correctAnswer.length === 2, 'قالب fill_blank سليم');
  ok(q[6].options.left.length === 3, 'قالب matching سليم');
  ok(q[7].options === null && q[8].options === null, 'قالب essay/drawing سليم');
}
// ── 7) ملف المالك المرفق (1615 سؤالاً): القديم مقابل المحوَّل ─────────────────
if (fs.existsSync(UPLOAD)) {
  const wb = XLSX.read(fs.readFileSync(UPLOAD), { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const raw = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false });
  const HEADER_OLD = raw[0];
  const OPT_IDX = HEADER_OLD.indexOf('options');
  const HEADER_NEW = ['type', 'text', 'points', 'option1', 'option2', 'option3', 'option4', 'correct', 'category', 'difficulty'];
  const aoaNew = [HEADER_NEW];
  let maxUsed = 0;
  for (let i = 1; i < raw.length; i++) {
    const r = raw[i];
    const opts = String(r[OPT_IDX] ?? '').split('|').map(s => s.trim()).filter(Boolean);
    maxUsed = Math.max(maxUsed, opts.length);
    const row = [r[0], r[1], r[2]];
    for (let k = 0; k < 4; k++) row.push(opts[k] ?? '');
    row.push(r[4], r[5], r[6]);
    aoaNew.push(row);
  }
  ok(maxUsed <= 4, `أقصى عدد خيارات بالملف (${maxUsed}) يتسع لأربعة أعمدة`);

  const rowsOld = sheetToRows(sheet);
  const wbNew = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wbNew, XLSX.utils.aoa_to_sheet(aoaNew), 'Questions Bank');
  const rowsNew = sheetToRows(wbNew.Sheets['Questions Bank']);

  const parsedOld = parseExcelRows(rowsOld);
  const parsedNew = parseExcelRows(rowsNew);
  ok(parsedOld.length === 1615, `الصيغة القديمة تحلَّل 1615 سؤالاً (الناتج ${parsedOld.length})`);
  ok(parsedNew.length === 1615, `الصيغة الجديدة تحلَّل 1615 سؤالاً (الناتج ${parsedNew.length})`);

  let mismatches = 0;
  for (let i = 0; i < parsedOld.length; i++) {
    if (JSON.stringify(parsedOld[i]) !== JSON.stringify(parsedNew[i])) mismatches++;
  }
  ok(mismatches === 0, `تحليل الصيغتين متطابق بايتاً بايتاً لكل ${parsedOld.length} سؤالاً (الاختلافات: ${mismatches})`);

  const idsOld = new Set(parsedOld.map(stableRowId));
  const idsNew = new Set(parsedNew.map(stableRowId));
  ok(idsOld.size === idsNew.size && [...idsOld].every(id => idsNew.has(id)),
    `المعرّفات المستقرة متطابقة (${idsOld.size} فريداً) ← أعلام حذف الأسئلة على Drive تبقى سارية`);
} else {
  console.log('  ℹ ملف المالك المرفق غير موجود في upload/ — فحوص المقارنة الكاملة تُتخطى');
}

console.log(`\n=== repro-v101: ${pass} ناجح، ${fail} فاشل ===`);
process.exit(fail ? 1 : 0);
