import * as XLSX from 'xlsx';
import zlib from 'node:zlib';

/**
 * v57 — استيراد الدرجات من ملف Excel أو Word
 *
 * الهدف: المعلم/الأدمن/المالك يرفع كشف درجات جاهز (مثل تصدير النظام الرسمي
 * «ExportSubjectAssessGrades») فيتطابق الملف مع كشف الدرجات في المنصة:
 *   - كل طابق «اسم الطالب» مع طلاب المقرر المسجلين (مطابقة أسماء عربية
 *     متسامحة: همزات/تاء مربوطة/ألف مقصورة/تشكيل/مسافات + رقم الجلوس مع اسم
 *     المستخدم + البريد) — وغير المطابق يُبلَّغ عنه ولا يُكتب له شيء.
 *   - كل عمود «طريقة تقييم» في الملف يطابق عموداً في الكشف بالاسم، وإن لم
 *     يوجد يُنشأ جديد بالدرجة النهائية المستخرجة من الترويسة (مثل
 *     «التحريرى النهائى 60.00-18.00» ← الاسم + الدرجة النهائية 60).
 *   - الدمج آمن بالتصميم: ما يُلمس هو خلايا (طالب × عمود) موجودة قيمها في
 *     الملف فقط — أي أعمدة أو طلاب زائدين في المنصة وغير موجودين في الملف
 *     يبقون كما هم دون أي تغيير، والخلايا الفارغة في الملف لا تمسح درجاتاً
 *     موجودة.
 *
 * الصيغ المدعومة:
 *   - xlsx/xls/csv: عبر SheetJS الموجود أصلاً + توسيع الخلايا المدمجة
 *     (!merges) حتى يظهر اسم طريقة التقييم فوق كل عمود «الدرجة».
 *   - docx (Word): أول جدول في المستند — قارئ ZIP مصغّر مبني على zlib
 *     المدمج في Node (بلا أي مكتبة جديدة) يتعامل مع gridSpan/vMerge
 *     (دمج أفقي/رأسي) بنفس منطق توسيع الدمج في الأكسل.
 *   - كذلك يُقبل الصيغة البسيطة (صف عناوين واحد: اسم الطالب + أسماء
 *     الأنشطة) مثل ملف تصدير المنصة نفسه.
 */

// ---------------------------------------------------------------------------
// تطبيع النص العربي للمطابقة (بلا تشكيل، توحيد همزات، تاء مربوطة، ألف مقصورة)
// ---------------------------------------------------------------------------
const ARABIC_DIACRITICS = /[\u064B-\u0652\u0670\u0640\u06D6-\u06ED]/g;

export function normalizeArabic(input) {
  return String(input == null ? '' : input)
    .replace(ARABIC_DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** أعمدة الهوية/الملخص المعروفة — لا تعتبر أنشطة تقييم (صيغ مُطبّعة) */
const RESERVED_HEADERS = new Set([
  'اسم الطالب', 'الاسم', 'اسم الطالب الثلاثي', 'student name', 'student',
  'اسم المستخدم', 'username', 'البريد الالكتروني', 'الايميل', 'email',
  'scholasticid', 'رقم الجلوس', 'رقم الجلوسه', 'seat', 'seatno',
  'موقف الطالب في المقرر', 'موقف الطالب في المقرره',
  'موقف الطالب في طريقه التقييم',
  'cosubjectentranceid', 'المجموع', 'النسبه', 'النسبه %', 'التقدير',
  // v58 ملاحظة: التطبيع يحوّل ئ→ي فتصبح «النهائية» = «النهاييه» — الصيغتان مطلابتان
  'الدرجه النهائيه', 'الدرجه النهاييه', 'درجه الطالب', 'م', 'رقم', 'الدرجه',
  // v59 — عمود متوسط التكليفات في كشوف النظام الرسمي محسوب تلقائياً في المنصة
  // ولا يُستورد (قيمه تُعاد حسابها من أعمدة التكليفات نفسها)
  'ave assignments', 'ave assignment', 'المتوسط', 'متوسط التكليفات',
]);

/** هل الرأس محجوز (هوية/ملخص)؟ */
function isReservedHeader(h) {
  if (!h) return true;
  if (RESERVED_HEADERS.has(h)) return true;
  if (h === 'المجموع' || h.startsWith('النسبه')) return true;
  return false;
}

// ---------------------------------------------------------------------------
// v59 — أعمدة التكليفات (Assignment) وعائلات طرق التقييم الرسمية
// ---------------------------------------------------------------------------

/**
 * مفتاح عمود التكليف من اسمه — متسامح مع الخطأ الإملائي الرسمي «Assginment»
 * (كشوف النظام تكتبها هكذا) ومع اختلاف الفواصل/المسافات/الحالة:
 *   «Assginment-1» / «Assignment 2» / «assignment-3»  ←  assignment:1/2/3
 * يرجع null لغير التكليفات (وأعمود المتوسط/المجاميع ليست تكليفات).
 */
export function assignmentKeyOf(name) {
  const s = String(name == null ? '' : name).toLowerCase().replace(/[^a-z0-9]/g, '');
  const fixed = s.startsWith('assginment') ? `assignment${s.slice(10)}` : s;
  const m = fixed.match(/^assignment(\d+)$/);
  if (m) return `assignment:${parseInt(m[1], 10)}`;
  return null;
}

/**
 * عائلة طرق التقييم الرسمية الأربع — لمطابقة صيغ الاسم المختلفة لنفس الطريقة:
 *   «العملى» ↔ «الاختبار العملي النهائي» (عملي)
 *   «الاعمال الفصلية» ↔ «الاعمال النهائية» (أعمال)
 *   «التحريرى النهائى» ↔ «التحريري النهائي» (تحريري)
 *   «الشفوى النهائى» ↔ «الشفوي النهائي» (شفوي)
 * يرجع null لما ليس من العائلات الرسمية (أعمدة التكليفات والمخصصة ليس لها عائلة).
 */
export function officialFamilyOf(name) {
  const n = normalizeArabic(name);
  if (!n) return null;
  if (n.includes('الاعمال')) return 'works';
  if (n.includes('الشفوي')) return 'oral';
  if (n.includes('التحريري')) return 'written';
  if (n === 'العملي' || n.includes('الاختبار العملي')) return 'practical';
  return null;
}

/**
 * v58 — هل هذا النص عنوان عمود اسم الطالب؟ (صيغ متعددة:
 * «اسم الطالب» / «اسم الطالب الثلاثي» / «اسم الطالبه» / «الاسم» /
 * «Student Name» / «Name») — كشوفات النظام تختلف في الصياغة.
 */
export function isNameHeader(n) {
  const s = normalizeArabic(n);
  if (!s) return false;
  if (s.startsWith('اسم الطالب')) return true; // يشمل الثلاثي/الرباعي وصيغ ة/ه
  if (s === 'الاسم' || s === 'اسم الطالب' || s === 'اسم') return true;
  if (s === 'student name' || s === 'student' || s === 'name') return true;
  return false;
}

/** v58 — هل هذا عنوان عمود «الدرجة» الفرعي تحت ترويسة مدمجة؟ (صيغ: الدرجه/درجه/الدرجات/درجات) */
function isScoreSubHeader(n) {
  const s = normalizeArabic(n);
  return s === 'الدرجه' || s === 'درجه' || s === 'الدرجات' || s === 'درجات'
    || s.startsWith('الدرجه ') || s.startsWith('درجه ');
}

/**
 * استخراج (الاسم + الدرجة النهائية) من ترويسة طريقة تقييم، الأنماط المدعومة:
 *   «التحريرى النهائى 60.00-18.00»  ← الاسم + 60 (النمط الرسمي max-min)
 *   «العملى (20)» / «العملى (20 درجة)» ← قوسين
 *   «الميد ترم 30» ← رقم مفرد في النهاية
 *   «العملى» ← بلا درجة (max = null — يبقى حد العمود كما هو أو 10 عند الإنشاء)
 */
export function parseRangeLabel(label) {
  const raw = String(label == null ? '' : label).replace(/\s+/g, ' ').trim();
  let m = raw.match(/^(.*?)[\s]*?(\d+(?:[.,]\d+)?)\s*[-–—]\s*(\d+(?:[.,]\d+)?)\s*$/);
  if (m && m[1].trim()) {
    return { name: m[1].trim(), max: parseFloat(m[2].replace(',', '.')) };
  }
  m = raw.match(/^(.*?)\s*[({[]\s*(\d+(?:[.,]\d+)?)\s*(?:درجة|درجات)?\s*[)}\]]\s*$/);
  if (m && m[1].trim()) {
    return { name: m[1].trim(), max: parseFloat(m[2].replace(',', '.')) };
  }
  m = raw.match(/^(.*?)[\s]+(\d+(?:[.,]\d+)?)$/);
  if (m && m[1].trim()) {
    return { name: m[1].trim(), max: parseFloat(m[2].replace(',', '.')) };
  }
  return { name: raw, max: null };
}

/** قراءة قيمة درجة من خلية (رقم أو نص): أرقام هندية، فواصل عشرية، «18/20» */
export function parseScoreCell(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let s = String(value).trim();
  if (!s) return null;
  s = s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  s = s.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  s = s.replace(/٫/g, '.').replace(/٬/g, '');
  const m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = parseFloat(m[0]);
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// قارئ ZIP مصغّر لملفات docx — zlib المدمج فقط (بلا مكتبات جديدة).
// يقرأ فهرس Central Directory ثم يفك الضغط deflateRaw للمدخل المطلوب.
// كافٍ وموثوق لملفات Word/LibreOffice/Google Docs (ZIP قياسي بلا ZIP64).
// ---------------------------------------------------------------------------
function unzipEntry(buf, wantedName) {
  if (!buf || buf.length < 22) return null;
  // End Of Central Directory — نمسح من النهاية (تعليق ZIP حتى 64KB)
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const totalEntries = buf.readUInt16LE(eocd + 10);
  let ptr = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < totalEntries; n++) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    if (name === wantedName) {
      if (localOffset + 30 > buf.length) return null;
      const lhNameLen = buf.readUInt16LE(localOffset + 26);
      const lhExtraLen = buf.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + lhNameLen + lhExtraLen;
      const comp = buf.subarray(start, start + compSize);
      if (method === 0) return Buffer.from(comp); // stored
      if (method === 8) return zlib.inflateRawSync(comp); // deflate
      return null;
    }
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function decodeXmlEntities(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

/** استخراج كتل <w:tbl> العلوية (عدّ توازن للتعشيش) */
function extractTopLevelTables(xml) {
  const out = [];
  let i = 0;
  for (;;) {
    const start = xml.indexOf('<w:tbl>', i);
    if (start === -1) break;
    let depth = 0;
    let j = start + 7;
    let end = -1;
    for (;;) {
      const nextOpen = xml.indexOf('<w:tbl>', j);
      const nextClose = xml.indexOf('</w:tbl>', j);
      if (nextClose === -1) break;
      if (nextOpen !== -1 && nextOpen < nextClose) { depth++; j = nextOpen + 7; continue; }
      if (depth === 0) { end = nextClose + 8; break; }
      depth--; j = nextClose + 8;
    }
    if (end === -1) break;
    out.push(xml.slice(start, end));
    i = end;
  }
  return out;
}

/** جدول docx أول جدول يحمل عنوان اسم الطالب (بصيغه) → شبكة AOA مع توسيع gridSpan/vMerge */
export function docxTableGrid(buf) {
  const xmlBuf = unzipEntry(buf, 'word/document.xml');
  if (!xmlBuf) throw new Error('تعذر قراءة ملف Word — تأكد أنه بصيغة .docx (وليس .doc القديمة)');
  const xml = xmlBuf.toString('utf8');
  const tables = extractTopLevelTables(xml);
  for (const tbl of tables) {
    const grid = parseDocxTable(tbl);
    const hasName = (grid || []).some((row) => (row || []).some((c) => isNameHeader(c)));
    if (hasName) return grid;
  }
  // إن لم نجد الجدول المناسب نرجع أول جدول (ليرفع المسار رسالة واضحة إن لم يصلح)
  if (tables.length) return parseDocxTable(tables[0]);
  throw new Error('لا يوجد جدول في ملف Word — ضع الكشف داخل جدول (أعمدة وصفوف)');
}

/** تحليل جدول docx واحد — مُصدَّرة أيضاً للاختبارات (gridSpan/vMerge) */
export function parseDocxTable(tblXml) {
  const rowsXml = tblXml.match(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g) || [];
  const grid = [];
  for (const trXml of rowsXml) {
    const cellsXml = trXml.match(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g) || [];
    const row = [];
    for (const tcXml of cellsXml) {
      // نص الخلية: كل <w:t> مع فواصل أسطر بين الفقرات
      const texts = (tcXml.match(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g) || [])
        .map((t) => t.replace(/^<w:t(?:\s[^>]*)?>/, '').replace(/<\/w:t>$/, ''));
      const text = decodeXmlEntities(texts.join(' ')).replace(/\s+/g, ' ').trim();
      const spanM = tcXml.match(/w:gridSpan\s+w:val="(\d+)"/);
      const span = spanM ? Math.max(1, parseInt(spanM[1], 10) || 1) : 1;
      // vMerge: إعادة بدء أو متابعة (الخلية المستمرة تأخذ قيمة الخلية فوقها)
      const vMergeM = tcXml.match(/<w:vMerge(?:\s+w:val="([^"]*)")?[^>]*\/?>/);
      let value = text;
      if (vMergeM) {
        const vVal = vMergeM[1];
        const isContinue = vVal === undefined ? true : String(vVal).toLowerCase() === 'continue';
        if (isContinue) {
          const prevRow = grid.length ? grid[grid.length - 1] : null;
          value = prevRow ? (prevRow[row.length] ?? '') : '';
        }
      }
      row.push(value);
      // توسيع الدمج الأفقي: نفس القيمة في الأعمدة المدمجة (نفس منطق !merges)
      for (let k = 1; k < span; k++) row.push(value);
    }
    grid.push(row);
  }
  return grid;
}

// ---------------------------------------------------------------------------
// Excel (xlsx/xls/csv) — أول ورقة تحتوي «اسم الطالب» + توسيع الخلايا المدمجة
// ---------------------------------------------------------------------------
export function xlsxGrid(buf) {
  const wb = XLSX.read(buf, { type: 'buffer' });
  if (!wb.SheetNames.length) throw new Error('الملف لا يحتوي أوراقاً');
  let chosen = null;
  for (const name of wb.SheetNames) {
    try {
      const aoa = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null });
      if (aoa.some((row) => (row || []).some((c) => isNameHeader(c)))) {
        chosen = name; break;
      }
    } catch { /* الورقة التالية */ }
  }
  if (!chosen) chosen = wb.SheetNames[0];
  const ws = wb.Sheets[chosen];
  const grid = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });
  // توسيع الدمج: قيمة أعلى-يسار تُملأ على كامل النطاق — حتى يظهر اسم طريقة
  // التقييم («التحريرى النهائى 60-18») فوق عمودَي «الدرجة» التابعين له
  const merges = ws['!merges'] || [];
  for (const m of merges) {
    const v = grid[m.s.r]?.[m.s.c];
    if (v === null || v === undefined || String(v).trim() === '') continue;
    for (let r = m.s.r; r <= m.e.r; r++) {
      if (!grid[r]) grid[r] = [];
      for (let c = m.s.c; c <= m.e.c; c++) grid[r][c] = v;
    }
  }
  return grid;
}

/** نقطة الدخول الموحدة: ملف مرفوع → شبكة AOA */
export function gridFromFile(buffer, ext) {
  const e = String(ext || '').toLowerCase();
  if (e === '.docx') return docxTableGrid(buffer);
  if (['.xlsx', '.xls', '.xlsm', '.csv'].includes(e)) return xlsxGrid(buffer);
  if (e === '.doc') {
    throw new Error('صيغة Word القديمة .doc غير مدعومة — افتح الملف واحفظه بـ «حفظ باسم → docx» ثم ارفعه');
  }
  throw new Error('صيغة غير مدعومة — المسموح: xlsx أو xls أو csv أو docx');
}

// ---------------------------------------------------------------------------
// محلل الشبكة الموحد: صف العناوين، عمود الاسم، أعمدة أنشطة التقييم، صفوف الطلاب
// ---------------------------------------------------------------------------

function cellStr(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\s+/g, ' ').trim();
}

/**
 * يحلل الشبكة ويرجع:
 *   headerRowIndex — رقم صف العناوين (الصف الذي فيه «اسم الطالب»)
 *   courseName     — اسم المقرر من ترويسة أعلى الملف إن وجد
 *   nameCol/seatCol/emailCol/usernameCol — أعمدة الهوية
 *   activities     — [{ colIdx, rawName, name, max }]
 *   rows           — [{ name, seat, email, username, cells: {colIdx: score} }]
 */
export function parseGradesGrid(grid) {
  const rowsCount = grid.length;
  if (!rowsCount) throw new Error('الملف فارغ');

  // 1) صف العناوين: أول صف فيه خلية عنوان اسم طالب (بأي صيغة — v58)
  let headerRowIndex = -1;
  let nameCol = -1;
  const scanLimit = Math.min(rowsCount, 25);
  for (let r = 0; r < scanLimit; r++) {
    const row = grid[r] || [];
    for (let c = 0; c < row.length; c++) {
      if (isNameHeader(row[c])) {
        headerRowIndex = r; nameCol = c; break;
      }
    }
    if (headerRowIndex !== -1) break;
  }
  if (headerRowIndex === -1) {
    throw new Error('لم يُعثر على صف العناوين — يجب أن يحتوي الملف عموداً بعنوان «اسم الطالب» (أو «الاسم» / Student Name)');
  }
  const headerRow = grid[headerRowIndex] || [];

  // 2) أعمدة الهوية الأخرى
  let seatCol = -1; let emailCol = -1; let usernameCol = -1; let scholasticCol = -1;
  headerRow.forEach((h, c) => {
    const n = normalizeArabic(h);
    if (n.startsWith('رقم الجلوس') && seatCol === -1) seatCol = c;
    else if ((n === 'البريد الالكتروني' || n === 'الايميل' || n === 'email') && emailCol === -1) emailCol = c;
    else if ((n === 'اسم المستخدم' || n === 'username') && usernameCol === -1) usernameCol = c;
    else if (n === 'scholasticid' && scholasticCol === -1) scholasticCol = c;
  });

  // اسم المقرر من أعلى الملف (اختياري)
  let courseName = '';
  for (let r = 0; r < headerRowIndex; r++) {
    for (const cell of (grid[r] || [])) {
      const s = cellStr(cell);
      if (s.includes('اسم المقرر')) {
        courseName = s.split(/[:：]/).slice(1).join(':').trim() || s;
        break;
      }
    }
    if (courseName) break;
  }

  // 3) أعمدة أنشطة التقييم
  const activities = [];
  const width = Math.max(headerRow.length, ...grid.slice(headerRowIndex).map((r) => (r || []).length), 0);
  for (let c = 0; c < width; c++) {
    if (c === nameCol || c === seatCol || c === emailCol || c === usernameCol || c === scholasticCol) continue;
    const h = normalizeArabic(headerRow[c]);
    if (!h) continue;
    if (isScoreSubHeader(h)) {
      // عمود «الدرجة» الفرعي تحت ترويسة طريقة تقييم — الاسم من الأعلى.
      // v58: البحث صعوداً في 3 صفوف كحد أقصى، وكل صف يُقرأ بتمديد يساري
      // (آخر خلية غير فارغة إلى اليسار) — فيصلح الملفات غير المدمجة التي
      // يظهر فيها اسم الطريقة في أول عمود من المجموعة فقط.
      let label = '';
      for (let r = headerRowIndex - 1; r >= Math.max(0, headerRowIndex - 3); r--) {
        let fill = '';
        const rowCells = grid[r] || [];
        for (let cc = 0; cc <= c; cc++) {
          const v = cellStr(rowCells[cc]);
          if (v) fill = v;
        }
        if (fill) { label = fill; break; }
      }
      if (!label) continue; // «الدرجة» يتيمة بلا ترويسة — تجاهل
      if (label.includes('اسم المقرر') || label.includes('اسم الماده')) continue; // ترويسة علوية عامة ليست طريقة
      const { name, max } = parseRangeLabel(label);
      if (isReservedHeader(normalizeArabic(name))) continue;
      activities.push({ colIdx: c, rawName: label, name, max });
    } else if (isReservedHeader(h)) {
      continue;
    } else {
      const raw = cellStr(headerRow[c]);
      const { name, max } = parseRangeLabel(raw);
      activities.push({ colIdx: c, rawName: raw, name, max });
    }
  }

  // 4) صفوف الطلاب — مع تخطي صفوف الملخص (الدرجة النهائية/المجموع/النسبة/التقدير/العدد)
  const rows = [];
  let ignoredNonNumeric = 0;
  for (let r = headerRowIndex + 1; r < rowsCount; r++) {
    const row = grid[r] || [];
    const rawName = cellStr(row[nameCol]);
    if (!rawName) continue;
    const nName = normalizeArabic(rawName);
    if (isReservedHeader(nName)) continue; // v58 — أي صف/خلية ملخص معروفة
    if (nName.startsWith('عدد الط') || nName.startsWith('اجمالي') || nName.startsWith('إجمالي')) continue;
    const cells = {};
    for (const a of activities) {
      const v = row[a.colIdx];
      if (v === null || v === undefined || cellStr(v) === '') continue; // فارغ → لا يمس شيئاً
      const score = parseScoreCell(v);
      if (score === null) { ignoredNonNumeric++; continue; } // نص غير رقمي («غائب»…)
      cells[a.colIdx] = score;
    }
    rows.push({
      name: rawName,
      // ملفات النظام الرسمي تحيط رقم الجلوس بعلامات تنصيص حرفية ("023002") — تُنزع
      seat: seatCol !== -1 ? cellStr(row[seatCol]).replace(/^"+|"+$/g, '').trim() : '',
      email: emailCol !== -1 ? cellStr(row[emailCol]) : '',
      username: usernameCol !== -1 ? cellStr(row[usernameCol]) : '',
      // v58 — ScholasticId في كشوف النظام الرسمي: جسر مطابقة إضافي مع اسم المستخدم
      scholastic: scholasticCol !== -1 ? cellStr(row[scholasticCol]).replace(/^"+|"+$/g, '').trim() : '',
      cells,
    });
  }

  return {
    headerRowIndex,
    courseName,
    nameCol,
    seatCol,
    emailCol,
    usernameCol,
    scholasticCol,
    activities,
    rows,
    ignoredNonNumeric,
  };
}

// ---------------------------------------------------------------------------
// مطابقة صف الطالب من الملف مع طلاب المقرر المسجلين
// ---------------------------------------------------------------------------

/**
 * الترتيب: بريد ← اسم مستخدم ← رقم جلوس = اسم مستخدم ← اسم مطابق تماماً
 * ← اسم داخل اسم (احتواء فريد) — مع حد أدنى 7 أحرف للاحتواء تفادياً للخلط
 * بين الأسماء القصيرة.
 * يرجع { student, how } أو { ambiguous: [...] } أو null.
 */
export function matchStudentRow(row, students) {
  const nFile = normalizeArabic(row.name);
  if (!nFile) return null;

  const byEmail = row.email ? students.find((s) => normalizeArabic(s.email) === normalizeArabic(row.email)) : null;
  if (byEmail) return { student: byEmail, how: 'email' };

  const byUsername = row.username ? students.find((s) => normalizeArabic(s.username) === normalizeArabic(row.username)) : null;
  if (byUsername) return { student: byUsername, how: 'username' };

  const bySeat = row.seat ? students.find((s) => normalizeArabic(s.username) === normalizeArabic(row.seat)) : null;
  if (bySeat) return { student: bySeat, how: 'seat' };

  // v58 — ScholasticId (عمود الكشوف الرسمية) = اسم المستخدم في المنصة
  const byScholastic = row.scholastic ? students.find((s) => normalizeArabic(s.username) === normalizeArabic(row.scholastic)) : null;
  if (byScholastic) return { student: byScholastic, how: 'scholastic' };

  const exact = students.filter((s) =>
    normalizeArabic(s.nameAr) === nFile || normalizeArabic(s.nameEn || '') === nFile);
  if (exact.length === 1) return { student: exact[0], how: 'name' };
  if (exact.length > 1) return { ambiguous: exact };

  // احتواء فريد (الاسم في الملف جزء من اسم المنصة أو العكس)
  if (nFile.length >= 7) {
    const contains = students.filter((s) => {
      const na = normalizeArabic(s.nameAr);
      const ne = normalizeArabic(s.nameEn || '');
      return (na && (na.includes(nFile) || nFile.includes(na)))
        || (ne && (ne.includes(nFile) || nFile.includes(ne)));
    });
    if (contains.length === 1) return { student: contains[0], how: 'partial' };
    if (contains.length > 1) return { ambiguous: contains };
  }
  return null;
}
