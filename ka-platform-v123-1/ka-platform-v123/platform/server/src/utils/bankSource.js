/**
 * v35 — مصدر بنك الأسئلة الخارجي (Google Drive / رابط مباشر / ملف سحابي)
 *
 * الطلب: «نخللي ملف بنك الأسئلة موجود على درايف ويسمح للمنصة بالدخول على
 * الملف والتعامل معه» + تسريع شاشة الأسئلة.
 *
 * الفكرة: ملف بنك يبقى على Drive (أو يُرفع فيُخزَّن على Cloudinary) — والمنصة
 * تجلب الملف وتحلّله بمحلل القالب المرجعي (v31/v28: parseExcelRows) عند الحاجة
 * فقط، مع كاش بالذاكرة (TTL + إبطال عند التحديث) «بدون» تخزين أسئلة البنك في
 * قاعدة البيانات — مساحة أقل وسرعة أعلى.
 *
 * v92 — أكثر من بنك أسئلة لنفس المقرر + حذف الأسئلة من داخل المنصة:
 *   - CourseBankSource لم يعد سجلاً واحداً لكل مقرر: كل مقرر يملك «قائمة بنوك»
 *     بمفتاح لكل بنك (key) واسم عرض اختياري (name). البنك الأول المهاجر من
 *     v91 يحمل المفتاح 'main'.
 *   - «حذف سؤال» من داخل المنصة يسجّل معرّفه المستقر (stableRowId) في جدول
 *     CourseBankQuestionFlag فيُخفى من كل مسارات المنصة (الشاشة/المعاينة/
 *     السحب للاختبارات/السحب عند فتح الطالب) — الملف الأصلي على Drive لا
 *     يُلمس إطلاقاً، والاستعادة تحذف السجل فيعود السؤال.
 *
 * واجهة الاستخدام الموحدة:
 *   getBankPool(courseId, chapters[], bankKey?) → { rows, origin: 'external'|'none', source?, sources? }
 *     — rows بنفس بنية صفوف البنك (id/chapter/type/textAr/.../
 *       options/correctAnswer/difficulty) ليستمر عمل محرك السحب (v33/v34)
 *       ومنشئ الاختبار و from-bank كما هي — مع حقلي إضافيين _bank/_bankName.
 *     — bankKey محدد → صفوف ذلك البنك فقط؛ غائب → دمج كل بنوك المقرر
 *       (الأسئلة المتطابقة محتواياً تُحسب مرة واحدة).
 *     — origin='external': صفوف من الملفات الخارجية (معرّف مستقر = x+hash
 *       من محتوى السؤال ليمنع تكرار نسخ نفس السؤال عند النسخ للاختبار).
 *     — origin='none': لا توجد بنوك مرتبطة — بنك فارغ.
 */

import crypto from 'crypto';
import * as XLSX from 'xlsx';
import prisma from './prisma.js';
import { parseExcelRows } from '../routes/extras.js';
import { v2 as cloudinary } from 'cloudinary';
import { configureCloudinary } from './cloudDelivery.js';

const CACHE_TTL_MS = 10 * 60 * 1000;   // عمر الكاش 10 دقائق
const MAX_BANK_BYTES = 20 * 1024 * 1024; // سقف حجم ملف البنك 20MB
const FETCH_TIMEOUT_MS = 25 * 1000;

// ─────────────────────────────────────────────────────────────────────────────
// 1) تطبيع روابط Google Drive إلى روابط تنزيل مباشر
// ─────────────────────────────────────────────────────────────────────────────

/**
 * أي رابط Drive يقبل المستخدم يتحول لرابط تنزيل مباشر:
 *   https://drive.google.com/file/d/FILE_ID/view?usp=sharing
 *   https://drive.google.com/open?id=FILE_ID
 *   https://drive.google.com/uc?id=FILE_ID&export=download
 *   https://docs.google.com/spreadsheets/d/FILE_ID/edit?...&rtpof=true ← يدعم نوعين:
 *     (أ) جدول Google Sheets أصلي ← مسار التصدير export?format=xlsx
 *     (ب) ملف Excel مرفوع على Drive يعرضه محرر Sheets (rtpof=true) ← جلب Drive المباشر
 *   https://docs.google.com/document/d/... ← غير مدعوم (يجب xlsx/csv)
 * الروابط المباشرة الأخرى (أي http/https ليس Drive) تمر كما هي (kind=url).
 * يعيد { kind: 'drive'|'url', fileUrl, originalUrl, fileId? } أو يرمي خطأ واضحاً.
 */
export function normalizeBankSourceUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) throw bankError('EMPTY_URL', 'أدخل رابط ملف البنك', 'Enter the bank file URL');
  if (!/^https?:\/\//i.test(raw)) {
    throw bankError('BAD_URL', 'الرابط يجب أن يبدأ بـ http:// أو https://', 'URL must start with http:// or https://');
  }

  let m;
  // ملف عادي على Drive: /file/d/FILE_ID/
  if ((m = raw.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,})/i))) {
    return { kind: 'drive', fileId: m[1], originalUrl: raw, fileUrl: driveDirectUrl(m[1]) };
  }
  // open?id= أو uc?id=
  if ((m = raw.match(/drive\.google\.com\/(?:open|uc)\?(?:[^#]*&)?id=([a-zA-Z0-9_-]{10,})/i))) {
    return { kind: 'drive', fileId: m[1], originalUrl: raw, fileUrl: driveDirectUrl(m[1]) };
  }
  // جدول Google Sheets: /spreadsheets/d/FILE_ID → تصدير xlsx مباشر
  if ((m = raw.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,})/i))) {
    return {
      kind: 'drive', fileId: m[1], originalUrl: raw,
      fileUrl: `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=xlsx`,
    };
  }
  // مستندات/نماذج أخرى على docs.google.com ← غير مدعومة
  if (/docs\.google\.com\/(document|presentation|forms)/i.test(raw)) {
    throw bankError('UNSUPPORTED_GOOGLE_KIND',
      'روابط مستندات/عروض/نماذج Google غير مدعومة — استخدم رابط ملف Excel/CSV على Drive أو رابط Google Sheets',
      'Docs/Slides/Forms links are not supported — use a Drive Excel/CSV file link or a Google Sheets link');
  }
  // رابط مباشر آخر — يمر كما هو
  return { kind: 'url', originalUrl: raw, fileUrl: raw };
}

function driveDirectUrl(fileId) {
  // drive.usercontent.google.com هو مسار التنزيل الحالي الموثوق لملفات Drive
  return `https://drive.usercontent.google.com/download?id=${fileId}&export=download`;
}

/** خطأ موحّد مع كود + رسالة ثنائية اللغة */
function bankError(code, ar, en) {
  const e = new Error(`${ar} | ${en}`);
  e.code = code; e.ar = ar; e.en = en;
  return e;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2) جلب الملف من الرابط المباشر (مع تجاوز صفحة تأكيد Drive للملفات الكبيرة)
// ─────────────────────────────────────────────────────────────────────────────

async function fetchBuffer(url, { timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (KA-Platform; bank-source)' },
    });
    if (!r.ok) {
      throw bankError('FETCH_FAILED',
        `تعذّر جلب الملف من الرابط (HTTP ${r.status}) — تأكد أن الملف «متاح لكل من لديه الرابط»`,
        `Failed to fetch file (HTTP ${r.status}) — make sure the link is set to "Anyone with the link"`);
    }
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BANK_BYTES) {
      throw bankError('TOO_LARGE', 'حجم ملف البنك أكبر من الحد (20MB)', 'Bank file exceeds the 20MB limit');
    }
    // صفحة HTML بدل الملف = صفحة تأكيد/رفض صلاحيات Drive
    const head = buf.subarray(0, 512).toString('utf8').toLowerCase();
    if (head.includes('<!doctype html') || head.includes('<html')) {
      return { buffer: buf, isHtml: true };
    }
    return { buffer: buf, isHtml: false };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw bankError('TIMEOUT', 'انتهت مهلة جلب الملف — تأكد من الرابط وأعد المحاولة', 'Fetch timed out — check the link and retry');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * تمييز صفحة رفض Google لتحويلها لرسالة إصلاح دقيقة بدل «تأكد من المشاركة» العامة:
 *   - «hasn't given you permission to download» = المشاركة تسمح بالمعاينة فقط
 *     وخيار «يمكن للمشاهدين تنزيل الملف» مقفل من الترس في نافذة المشاركة.
 */
function sheetsAccessError(html) {
  const h = String(html || '');
  if (h.includes('hasn&#39;t given you permission') || h.includes("hasn't given you permission") || h.includes('only the owner and editors can download')) {
    return bankError('DRIVE_DOWNLOAD_LOCKED',
      'الملف مفتوح للمعاينة لكن التنزيل مقفل — افتح المشاركة على Drive ← الإعدادات (الترس) ← فعّل «يمكن للمشاهدين تنزيل الملف وطباعته ونسخه» ثم أعد الربط',
      'The file can be previewed but downloading is locked — in the Drive share dialog open Settings (gear) and enable "Viewers can download, print, and copy", then link again');
  }
  return bankError('DRIVE_ACCESS',
    'Drive أعاد صفحة بدل الملف — تأكد أن المشاركة «أي شخص لديه الرابط — مشاهد» وأن تنزيل المشاهدين مفعّل من إعدادات المشاركة ثم أعد الربط',
    'Drive returned a page instead of the file — make sure sharing is "Anyone with the link — Viewer" with viewer downloads enabled, then link again');
}

/**
 * جلب ملف Google Sheets (أو ملف Excel على Drive معروض بمشاهد Sheets):
 *   docs.google.com/spreadsheets/d/FILE_ID يكون أحد اثنين:
 *     (أ) جدولاً أصلياً (Native Sheet) ← مسار التصدير export?format=xlsx يعمل
 *     (ب) ملف Excel مرفوع على Drive (rtpof=true في رابط التحرير) ← التصدير قد
 *         يعيد صفحة دخول، لكن تنزيل Drive المباشر يعمل — لذا نجرّب المسارين.
 *   وردّ رفض التنزيل (قفل المشاهدين) يُترجم فوراً لرسالة إصلاح دقيقة.
 */
async function fetchSheetsFile(fileId) {
  // 1) مسار التصدير (يعمل للجداول الأصلية ذات التنزيل المسموح)
  try {
    const { buffer, isHtml } = await fetchBuffer(`https://docs.google.com/spreadsheets/d/${fileId}/export?format=xlsx`);
    if (!isHtml) return buffer;
    const accessErr = sheetsAccessError(buffer.toString('utf8'));
    // قفل تنزيل المشاهدين حكم نهائي من Google — لا فائدة من مسار آخر
    if (accessErr.code === 'DRIVE_DOWNLOAD_LOCKED') throw accessErr;
  } catch (err) {
    if (err?.code === 'DRIVE_DOWNLOAD_LOCKED') throw err;
    // غير حاسم (401/404/صفحة دخول) — نتابع لمسار Drive
  }
  // 2) مسار تنزيل Drive الكامل (تأكيد uuid + مسار uc الاحتياطي + كشف القفل)
  return fetchDriveFile(fileId);
}

/**
 * جلب ملف Drive مع مساري محاولة:
 *   1) drive.usercontent.google.com/download?id=..&export=download&confirm=t
 *   2) drive.google.com/uc?export=download&id=..  (النسخة القديمة)
 * وإذا ظهرت صفحة تأكيد فيها uuid نستخرجه ونعيد المحاولة.
 */
async function fetchDriveFile(fileId) {
  const candidates = [
    `https://drive.usercontent.google.com/download?id=${fileId}&export=download&confirm=t`,
    `https://drive.google.com/uc?export=download&id=${fileId}`,
  ];
  for (let i = 0; i < candidates.length; i++) {
    const { buffer, isHtml } = await fetchBuffer(candidates[i]);
    if (!isHtml) return buffer;
    // صفحة رفض/تأكيد Drive — قفل التنزيل حكم نهائي برسالة دقيقة
    const html = buffer.toString('utf8');
    const accessErr = sheetsAccessError(html);
    if (accessErr.code === 'DRIVE_DOWNLOAD_LOCKED') throw accessErr;
    // صفحة تأكيد Drive — حاول استخراج معاملات النموذج (confirm/uuid) وأعد المحاولة
    const action = html.match(/action="([^"]+)"/)?.[1] || '';
    const params = new URLSearchParams();
    for (const nm of ['id', 'export', 'confirm', 'uuid']) {
      const v = html.match(new RegExp(`name="${nm}"[^>]*value="([^"]*)"`))?.[1];
      if (v) params.set(nm, v);
    }
    if (action && params.get('id')) {
      const url = action.startsWith('http') ? action : `https://drive.usercontent.google.com${action}`;
      const sep = url.includes('?') ? '&' : '?';
      const retry = await fetchBuffer(url + sep + params.toString());
      if (!retry.isHtml) return retry.buffer;
    }
    if (i === candidates.length - 1) {
      throw bankError('DRIVE_ACCESS',
        'Drive أعاد صفحة بدل الملف — افتح الملف في Drive ← مشاركة ← «أي شخص لديه الرابط» ثم أعد الربط',
        'Drive returned a page instead of the file — set sharing to "Anyone with the link" and link again');
    }
  }
  throw bankError('DRIVE_ACCESS', 'تعذّر تنزيل ملف Drive', 'Could not download the Drive file');
}

/**
 * جلب الملف حسب شكل الرابط الفعلي (وليس فقط kind المخزّن):
 *   - روابط docs.google.com/spreadsheets/d/.. ← مسار Sheets المزدوج (تصدير ← تنزيل Drive)
 *   - drive ← مسار Drive الخاص (id= من الرابط)
 *   - غير ذلك ← جلب مباشر (kind=url)
 * مُصدَّرة للاختبار الوحداتي (b38) — الاستخدام الداخلي عبر setSourceFromUrl/refresh/ensureCache.
 */
export async function fetchBankFile(fileUrl, kind) {
  // روابط Sheets (جدول أصلي أو Excel معروض بمشاهد Sheets) ← مسار خاص قبل Drive العام
  const sheetsId = String(fileUrl).match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,})/i)?.[1];
  if (sheetsId) return fetchSheetsFile(sheetsId);
  if (kind === 'drive') {
    const id = fileUrl.match(/[?&]id=([a-zA-Z0-9_-]+)/)?.[1];
    return fetchDriveFile(id || fileUrl);
  }
  const { buffer, isHtml } = await fetchBuffer(fileUrl);
  if (isHtml) {
    throw bankError('NOT_A_FILE', 'الرابط يعيد صفحة ويب بدل ملف البنك — استخدم رابطاً مباشراً للملف', 'The URL returns a web page instead of the bank file — use a direct file link');
  }
  return buffer;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3) تحليل الملف بمحلل القالب المرجعي (v31) وتحويله لصفوف ببنية البنك
// ─────────────────────────────────────────────────────────────────────────────

function sheetToRows(sheet) {
  const raw = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false });
  if (!raw.length) return [];
  const headerRow = raw[0];
  return raw.map((r, idx) => {
    const o = {};
    headerRow.forEach((h, i) => { o[String(h || '').trim()] = idx === 0 ? String(h || '').trim() : r[i]; });
    return o;
  });
}

/** معرّف مستقر لسؤال الملف الخارجي: x + hash من محتواه — يثبت عبر إعادة الجلب */
function stableRowId(q) {
  const basis = JSON.stringify([q.type, q.textAr, q.points, q.options, q.correctAnswer]);
  return 'x' + crypto.createHash('sha1').update(basis).digest('hex').slice(0, 16);
}

/** ترتيب طبيعي للشابتير (Chapter 2 قبل Chapter 10) */
export function chapterSummary(rows) {
  const counts = new Map();
  for (const r of rows) {
    const key = r.chapter || '';
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const nat = (s) => String(s).split(/(\d+)/).map(x => (/^\d+$/.test(x) ? Number(x).toString().padStart(8, '0') : x)).join('');
  return [...counts.entries()]
    .sort((a, b) => nat(a[0]).localeCompare(nat(b[0])))
    .map(([chapter, count]) => ({ chapter: chapter || null, count }));
}

/** دمج ملخصات الشابتير لعدة بنوك (v93 — مُصدَّر لفلترة بنوك الطالب) */
export function mergeChapterSummaries(summaries) {
  const counts = new Map();
  for (const s of summaries || []) {
    for (const { chapter, count } of s || []) {
      const key = chapter || '';
      counts.set(key, (counts.get(key) || 0) + (count || 0));
    }
  }
  const nat = (s) => String(s).split(/(\d+)/).map(x => (/^\d+$/.test(x) ? Number(x).toString().padStart(8, '0') : x)).join('');
  return [...counts.entries()]
    .sort((a, b) => nat(a[0]).localeCompare(nat(b[0])))
    .map(([chapter, count]) => ({ chapter: chapter || null, count }));
}

/** تحليل بايتات ملف البنك (xlsx/xls/csv) ← صفوف بنك ببنية موحدة */
export function parseBankBuffer(buffer) {
  let wb;
  try {
    wb = XLSX.read(buffer, { type: 'buffer' });
  } catch {
    throw bankError('PARSE_FAILED', 'تعذّر قراءة الملف — الصيغ المدعومة: xlsx / xls / csv', 'Could not read the file — supported: xlsx / xls / csv');
  }
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw bankError('EMPTY_SHEET', 'الملف لا يحتوي أوراق عمل', 'The file has no worksheets');
  const rows = sheetToRows(sheet);
  const parsed = parseExcelRows(rows);
  if (!parsed.length) {
    throw bankError('NO_QUESTIONS',
      'لم يُعثر على أسئلة صالحة — تحقق من أعمدة القالب (type/text/points/option1..option4/correct/category/difficulty) — كل خيار في عمود مستقل',
      'No valid questions found — check the template columns (type/text/points/option1..option4/correct/category/difficulty) — each option in its own column');
  }
  const bankRows = parsed.map(q => ({
    id: stableRowId(q),
    chapter: q.category || null,
    type: q.type,
    textAr: q.textAr,
    textEn: q.textEn || null,
    hintAr: q.hintAr || null,
    hintEn: q.hintEn || null,
    points: Number(q.points) || 1,
    options: q.options ? JSON.stringify(q.options) : null,
    correctAnswer: q.correctAnswer !== undefined && q.correctAnswer !== null ? JSON.stringify(q.correctAnswer) : null,
    difficulty: q.difficulty || null,
  }));
  // إزالة التكرار بالمعرّف المستقر (سطران متطابقان في الملف = سؤال واحد)
  const seen = new Set();
  const unique = bankRows.filter(r => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  return { rows: unique, summary: chapterSummary(unique) };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4) الكاش بالذاكرة (لكل عملية خادم — يُبنى من المصدر عند الحاجة)
//    v92 — مفتاح الكاش = courseId::bankKey (كل بنك بملفه وكاشه)
// ─────────────────────────────────────────────────────────────────────────────

// `${courseId}::${bankKey}` → { version, rows, summary, loadedAt }
const cache = new Map();

export function invalidateBankCache(courseId) {
  const prefix = `${String(courseId)}::`;
  for (const k of [...cache.keys()]) {
    if (k.startsWith(prefix)) cache.delete(k);
  }
}

async function ensureCache(source) {
  const key = `${String(source.courseId)}::${String(source.key || 'main')}`;
  const hit = cache.get(key);
  if (hit && hit.version === source.version && (Date.now() - hit.loadedAt) < CACHE_TTL_MS) {
    return hit;
  }
  const buffer = await fetchBankFile(source.fileUrl, source.kind);
  const { rows, summary } = parseBankBuffer(buffer);
  const entry = { version: source.version, rows, summary, loadedAt: Date.now() };
  cache.set(key, entry);
  return entry;
}

// ─────────────────────────────────────────────────────────────────────────────
// 5) الواجهة الموحدة لبنوك المقرر (v92 — قائمة بنوك بدل بنك واحد)
// ─────────────────────────────────────────────────────────────────────────────

/** كل بنوك المقرر مرتبة (الأقدم أولاً — البنك الأول = main بعد الترقية) */
export async function loadSourceRows(courseId) {
  try {
    return await prisma.courseBankSource.findMany({
      where: { courseId: String(courseId) },
      orderBy: { createdAt: 'asc' },
    });
  } catch {
    // جدول v35 غير موجود بعد (قبل db push) — تجاهل بلطف
    return [];
  }
}

/** صف بنك محدد (افتراضي main) أو أول بنك للمقرر — توافق خلفي مع v35 */
export async function loadSourceRow(courseId, key = 'main') {
  try {
    const rows = await prisma.courseBankSource.findMany({
      where: { courseId: String(courseId) },
      orderBy: { createdAt: 'asc' },
    });
    if (!rows.length) return null;
    return rows.find(r => (r.key || 'main') === String(key)) || rows[0];
  } catch {
    return null;
  }
}

/** مجموعة حقجب الأسئلة المحذوفة: Set بصيغة `${bankKey}::${questionId}` */
async function loadFlagSet(courseId) {
  try {
    const flags = await prisma.courseBankQuestionFlag.findMany({
      where: { courseId: String(courseId) },
      select: { key: true, questionId: true },
    });
    return new Set(flags.map(f => `${String(f.key || 'main')}::${String(f.questionId)}`));
  } catch {
    // جدول v92 غير موجود بعد (قبل db push) — بلا حجب
    return new Set();
  }
}

/** مفتاح جديد لبنك إضافي (url-safe — يختلف عن 'main' المهاجر) */
function newBankKey() {
  return 'b' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

/** اسم افتراضي للبنك */
function defaultBankName(norm, fileName) {
  if (fileName) return fileName;
  return norm?.kind === 'drive' ? 'Google Drive bank' : decodeURIComponent((norm?.fileUrl || '').split('/').pop() || 'bank.xlsx');
}

/**
 * حمّالة الأسئلة الموحدة (v92 — دمج بنوك المقرر):
 *   - بنوك جاهزة → صفوف ملفاتها الخارجية (مفلترة بالشابتير ثم بالمحذوف ثم
 *     بإزالة التطابق المحتوائي بين البنوك) وكل صف يحمل _bank/_bankName.
 *   - bankKey محدد → ذلك البنك فقط.
 *   - لا بنوك → بنك فارغ (origin: 'none').
 *   - بنك فشل جلبه لا يُسقط البقية (يُعلَّم error ويُتخطى) — وإن فشل الجميع
 *     الجاهزون يُرمى أول خطأ (كما كان سلوك بنك واحد).
 */
export async function getBankPool(courseId, chapters = [], bankKey = null) {
  const sources = await loadSourceRows(courseId);
  const scoped = bankKey ? sources.filter(s => (s.key || 'main') === String(bankKey)) : sources;
  const ready = scoped.filter(s => s.status === 'ready');

  const flagSet = await loadFlagSet(courseId);
  const collected = [];
  const errors = [];
  let fetched = 0;

  for (const source of ready) {
    try {
      const entry = await ensureCache(source);
      const rows = entry.rows.map(r => ({
        ...r,
        _bank: String(source.key || 'main'),
        _bankName: source.name || source.fileName || null,
      }));
      collected.push(...rows);
      fetched++;
    } catch (err) {
      // علّم البنك خطأ وتخطَّه — باقي البنوك تعمل
      prisma.courseBankSource.update({
        where: { id: source.id },
        data: { status: 'error', lastError: String(err?.message || err).slice(0, 300) },
      }).catch(() => {});
      invalidateBankCache(courseId);
      errors.push(err);
    }
  }

  // فلترة الشابتير → حجب المحذوف → إزالة التطابق المحتوائي بين البنوك (أول نسخة تفوز)
  let rows = collected;
  if (Array.isArray(chapters) && chapters.length) {
    const set = new Set(chapters.map(c => String(c || '').trim()).filter(Boolean));
    rows = rows.filter(r => set.has(r.chapter || ''));
  }
  rows = rows.filter(r => !flagSet.has(`${r._bank}::${r.id}`));
  const seenIds = new Set();
  rows = rows.filter(r => (seenIds.has(r.id) ? false : (seenIds.add(r.id), true)));

  if (!fetched && errors.length) throw errors[0];

  const origin = scoped.length ? 'external' : 'none';
  return {
    rows,
    origin,
    source: serializeSource(scoped[0] || null),
    sources: scoped.map(serializeSource),
  };
}

/** ربط بنك برابط (Drive أو رابط مباشر): جلب + تحليل + تخزين بيانات وصفية
 *  v92 — bankKey محدد → يستبدل ذلك البنك؛ غائب → بنك جديد (والأول = main) */
export async function setSourceFromUrl(courseId, inputUrl, name, bankKey = null) {
  const norm = normalizeBankSourceUrl(inputUrl);
  const buffer = await fetchBankFile(norm.fileUrl, norm.kind);
  const { rows, summary } = parseBankBuffer(buffer);
  const existing = await loadSourceRows(courseId);
  const key = String(bankKey || '').trim() || (existing.length ? newBankKey() : 'main');
  const prev = existing.find(r => (r.key || 'main') === key);
  const data = {
    kind: norm.kind,
    originalUrl: norm.originalUrl,
    fileUrl: norm.fileUrl,
    fileName: defaultBankName(norm, null),
    questionCount: rows.length,
    chapters: JSON.stringify(summary),
    status: 'ready',
    lastError: null,
    version: (prev?.version || 0) + 1,
  };
  const source = await prisma.courseBankSource.upsert({
    where: { courseId_key: { courseId: String(courseId), key } },
    create: { courseId: String(courseId), key, name: String(name || '').trim() || null, ...data },
    update: { ...data, ...(String(name || '').trim() ? { name: String(name).trim() } : {}) },
  });
  cache.set(`${String(courseId)}::${key}`, { version: source.version, rows, summary, loadedAt: Date.now() });
  return { source, rows, summary };
}

/** ربط بنك بملف مرفوع: يُخزَّن على Cloudinary (raw) ثم يُعامل كرابط مباشر */
export async function setSourceFromFile(courseId, file, name = '', bankKey = null) {
  if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) {
    throw bankError('NO_CLOUD',
      'لا توجد مفاتيح تخزين سحابي — استخدم رابط Drive أو أضف مفاتيح Cloudinary',
      'Cloud storage keys are missing — use a Drive link or configure Cloudinary');
  }
  configureCloudinary(cloudinary);
  const existing = await loadSourceRows(courseId);
  const key = String(bankKey || '').trim() || (existing.length ? newBankKey() : 'main');
  const safeId = String(courseId).replace(/[^a-zA-Z0-9_-]/g, '').slice(-24) || 'course';
  const ext = (file.originalname.match(/\.(xlsx|xls|csv)$/i)?.[1] || 'xlsx').toLowerCase();
  const publicId = `knowledge-academy/banks/bank-${safeId}-${key}.${ext}`;
  const uploadResult = await new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: 'raw',
        folder: 'knowledge-academy/banks',
        public_id: `bank-${safeId}-${key}.${ext}`,
        overwrite: true,
        invalidate: true,
        discard_original_filename: true,
        filename_override: file.originalname,
      },
      (err, res) => (err ? reject(err) : resolve(res)),
    );
    stream.end(file.buffer);
  });
  const fileUrl = uploadResult?.secure_url || uploadResult?.url;
  if (!fileUrl) throw bankError('UPLOAD_FAILED', 'فشل رفع الملف إلى التخزين السحابي', 'Cloud upload failed');
  // الملف على Cloudinary يُجلب كرابط مباشر (kind=url على fileUrl السحابي)
  const buffer = await fetchBankFile(fileUrl, 'url');
  const { rows, summary } = parseBankBuffer(buffer);
  const prev = existing.find(r => (r.key || 'main') === key);
  const data = {
    kind: 'file',
    originalUrl: fileUrl,
    fileUrl,
    fileName: file.originalname,
    questionCount: rows.length,
    chapters: JSON.stringify(summary),
    status: 'ready',
    lastError: null,
    version: (prev?.version || 0) + 1,
  };
  const source = await prisma.courseBankSource.upsert({
    where: { courseId_key: { courseId: String(courseId), key } },
    create: { courseId: String(courseId), key, name: String(name || '').trim() || null, ...data },
    update: { ...data, ...(String(name || '').trim() ? { name: String(name).trim() } : {}) },
  });
  cache.set(`${String(courseId)}::${key}`, { version: source.version, rows, summary, loadedAt: Date.now() });
  return { source, rows, summary };
}

/** إعادة جلب بنك (أو كل البنوك) — version++ لإبطال الكاش. يعيد تجميعاً */
export async function refreshSource(courseId, bankKey = null) {
  const sources = await loadSourceRows(courseId);
  const scoped = bankKey ? sources.filter(s => (s.key || 'main') === String(bankKey)) : sources;
  if (!scoped.length) throw bankKey
    ? bankError('NO_SOURCE', 'لا يوجد بنك بهذا المفتاح في هذا المقرر', 'No bank with this key for this course')
    : bankError('NO_SOURCE', 'لا يوجد مصدر بنك مرتبط بهذا المقرر', 'No bank source linked for this course');

  const results = [];
  let firstError = null;
  for (const source of scoped) {
    try {
      const buffer = await fetchBankFile(source.fileUrl, source.kind === 'drive' ? 'drive' : 'url');
      const { rows, summary } = parseBankBuffer(buffer);
      const updated = await prisma.courseBankSource.update({
        where: { id: source.id },
        data: {
          questionCount: rows.length,
          chapters: JSON.stringify(summary),
          status: 'ready',
          lastError: null,
          version: source.version + 1,
        },
      });
      cache.set(`${String(courseId)}::${String(updated.key || 'main')}`, { version: updated.version, rows, summary, loadedAt: Date.now() });
      results.push({ source: updated, rows, summary });
    } catch (err) {
      await prisma.courseBankSource.update({
        where: { id: source.id },
        data: { status: 'error', lastError: String(err?.message || err).slice(0, 300) },
      }).catch(() => {});
      invalidateBankCache(courseId);
      if (!firstError) firstError = err;
    }
  }
  if (!results.length && firstError) throw firstError;

  // تجميع النتيجة للتوافق مع متصل واحد (total/chapters مجمّعة + source أول بنك)
  const allRows = results.flatMap(r => r.rows.map(x => ({ ...x, _bank: String(r.source.key || 'main') })));
  return {
    source: results[0]?.source || null,
    rows: results[0]?.rows || [],
    summary: mergeChapterSummaries(results.map(r => r.summary)),
    total: allRows.length,
    results: results.map(r => ({
      key: String(r.source.key || 'main'),
      name: r.source.name || r.source.fileName,
      total: r.rows.length,
      chapters: r.summary,
    })),
  };
}

/** حذف بنك من المنصة (فصل الربط + مسح حقجبه) — bankKey غائب = كل البنوك */
export async function deleteSource(courseId, bankKey = null) {
  const where = bankKey ? { courseId: String(courseId), key: String(bankKey) } : { courseId: String(courseId) };
  await prisma.courseBankSource.deleteMany({ where }).catch(() => {});
  await prisma.courseBankQuestionFlag.deleteMany({
    where: bankKey ? { courseId: String(courseId), key: String(bankKey) } : { courseId: String(courseId) },
  }).catch(() => {});
  invalidateBankCache(courseId);
  return true;
}

/**
 * ملخص موحد لشاشة البنك (v92 — قائمة بنوك):
 *   external → { origin:'external', total, chapters, source, banks: [{key,name,fileName,kind,originalUrl,status,updatedAt,total,chapters,lastError}] }
 *   none     → { origin:'none', total:0, chapters:[], source:null, banks:[] }
 * العدادات «حيّة»: بعد حذف أسئلة من داخل المنصة تنخفض فوراً دون لمس الملف.
 */
export async function bankSummaryFor(courseId) {
  const sources = await loadSourceRows(courseId);
  if (!sources.length) {
    return { origin: 'none', total: 0, chapters: [], source: null, banks: [] };
  }
  const flagSet = await loadFlagSet(courseId);
  const banks = [];
  for (const source of sources) {
    const bkey = String(source.key || 'main');
    const base = {
      ...serializeSource(source),
      key: bkey,
      name: source.name || source.fileName || null,
    };
    if (source.status === 'ready') {
      try {
        const entry = await ensureCache(source);
        const live = entry.rows.filter(r => !flagSet.has(`${bkey}::${r.id}`));
        banks.push({ ...base, total: live.length, chapters: chapterSummary(live) });
      } catch (err) {
        banks.push({
          ...base, status: 'error',
          lastError: String(err?.message || err).slice(0, 300),
          total: source.questionCount || 0,
          chapters: safeParseChapters(source.chapters),
        });
      }
    } else {
      banks.push({
        ...base,
        total: source.questionCount || 0,
        chapters: safeParseChapters(source.chapters),
      });
    }
  }
  const total = banks.reduce((s, b) => s + (b.total || 0), 0);
  return {
    origin: 'external',
    total,
    chapters: mergeChapterSummaries(banks.map(b => b.chapters)),
    source: banks[0] || null,
    banks,
  };
}

function safeParseChapters(json) {
  try { return JSON.parse(json || '[]'); } catch { return []; }
}

/** شكل مختصر آمن للبنك للعميل (v92 — مع key/name لعرض الرابط وإدارته)
 *  v93 — يضيف صلاحيات ظهور البنك للطالب (تشكبوكسات الطاقم + نافذة المدة) */
export function serializeSource(source) {
  if (!source) return null;
  return {
    key: String(source.key || 'main'),
    name: source.name || source.fileName || null,
    kind: source.kind,
    originalUrl: source.originalUrl || null,
    fileUrl: source.fileUrl || null,
    fileName: source.fileName || null,
    questionCount: source.questionCount || 0,
    status: source.status,
    lastError: source.lastError || null,
    version: source.version,
    updatedAt: source.updatedAt,
    // v93 — صلاحيات الطالب (تُفسَّر على العميل كما هي؛ الفلترة الفعلية خادمية)
    studentVisible: !!source.studentVisible,
    allowCopy: !!source.allowCopy,
    allowDownload: !!source.allowDownload,
    visibleUntil: source.visibleUntil || null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// v93 — صلاحيات ظهور البنك للطالب (تشكبوكسات المعلم/الأدمن/المالك)
// ─────────────────────────────────────────────────────────────────────────────

/** الظهور الفعلي للطالب: التشكبوكس مفعّل ونافذة المدة لم تنتهِ بعد */
export function isStudentVisibleNow(source, now = new Date()) {
  if (!source?.studentVisible || !source?.visibleUntil) return false;
  const until = new Date(source.visibleUntil);
  return !Number.isNaN(until.getTime()) && until > now;
}

/** أقصى مدة ظهور: 366 يوماً (8784 ساعة) — حماية من القيم الخاطئة */
const MAX_VISIBILITY_HOURS = 8784;

/**
 * v93 — تحديث صلاحيات الطالب لبنك محدد (من شاشة بنك الأسئلة — طاقم المقرر):
 *   { studentVisible, allowCopy, allowDownload, visibleHours? }
 * studentVisible=true ← visibleUntil = الآن + visibleHours (إعادة الحساب من
 * «الآن» عند كل حفظ مع مدة — تمديد صريح ومتوقع). studentVisible=false ←
 * يُطفئ الظهور ويمحو النافذة. allowCopy/allowDownload تُخزَّن كما هي وتنفع
 * مع الظهور فقط عند فتح الطالب للبنك.
 */
export async function updateBankAccess(courseId, bankKey, patch = {}) {
  const key = String(bankKey || 'main').trim();
  const rows = await loadSourceRows(courseId);
  const row = rows.find(r => (r.key || 'main') === key);
  if (!row) {
    throw bankError('NO_SOURCE', 'لا يوجد بنك بهذا المفتاح في هذا المقرر', 'No bank with this key for this course');
  }
  const data = {};
  if ('allowCopy' in patch) data.allowCopy = !!patch.allowCopy;
  if ('allowDownload' in patch) data.allowDownload = !!patch.allowDownload;
  if ('studentVisible' in patch) {
    const on = !!patch.studentVisible;
    data.studentVisible = on;
    if (!on) {
      data.visibleUntil = null;
    } else {
      const hours = Number(patch.visibleHours);
      if (!Number.isFinite(hours) || hours <= 0) {
        throw bankError('BAD_DURATION', 'مدة الظهور مطلوبة بالساعات (عدد أكبر من صفر)', 'Visibility duration in hours is required (> 0)');
      }
      const capped = Math.min(MAX_VISIBILITY_HOURS, Math.round(hours));
      data.visibleUntil = new Date(Date.now() + capped * 3600 * 1000);
    }
  } else if ('visibleHours' in patch) {
    // v93 — تمديد/إعادة ضبط نافذة بنك «ظاهر للطالب» حالياً بلا مساس
    // بالتشكبوكسات (وإن لم يكن ظاهراً فالتمديد لا معنى له → خطأ واضح)
    if (!row.studentVisible) {
      throw bankError('BAD_DURATION', 'البنك غير ظاهر للطالب — فعّل «ظاهر للطالب» بمدة أولاً', 'Bank is not visible to students — enable visibility with a duration first');
    }
    const hours = Number(patch.visibleHours);
    if (!Number.isFinite(hours) || hours <= 0) {
      throw bankError('BAD_DURATION', 'مدة الظهور مطلوبة بالساعات (عدد أكبر من صفر)', 'Visibility duration in hours is required (> 0)');
    }
    const capped = Math.min(MAX_VISIBILITY_HOURS, Math.round(hours));
    data.visibleUntil = new Date(Date.now() + capped * 3600 * 1000);
  }
  if (!Object.keys(data).length) {
    throw bankError('EMPTY_PATCH', 'لا يوجد تغيير في الصلاحيات', 'No access changes supplied');
  }
  const updated = await prisma.courseBankSource.update({
    where: { id: row.id },
    data,
  }).catch(async (e) => {
    // fallback بالمعرّف المركّب لو اختلفت الخريطة بين البيئات
    return prisma.courseBankSource.update({
      where: { courseId_key: { courseId: String(courseId), key } },
      data,
    });
  });
  // لا كاش للصلاحيات — لكن نضمن أن أي كاش أسئلة لا يعاد تفسيره هنا
  return updated;
}

// ─────────────────────────────────────────────────────────────────────────────
// 6) v92 — حذف/استعادة أسئلة بنك المقرر من داخل المنصة
//    (حجب بالمعرّف المستقر — الملف الخارجي لا يُلمس)
// ─────────────────────────────────────────────────────────────────────────────

/** حذف (حجب) سؤال من بنك محدد — يختفي من كل مسارات المنصة فوراً */
export async function deleteBankQuestion(courseId, bankKey, questionId, deletedById = null) {
  const key = String(bankKey || 'main');
  const qid = String(questionId || '').trim();
  if (!qid) throw bankError('BAD_QUESTION', 'معرّف السؤال مطلوب', 'Question id is required');
  const existing = await loadSourceRows(courseId);
  if (!existing.some(r => (r.key || 'main') === key)) {
    throw bankError('NO_SOURCE', 'لا يوجد بنك بهذا المفتاح في هذا المقرر', 'No bank with this key for this course');
  }
  await prisma.courseBankQuestionFlag.upsert({
    where: { courseId_key_questionId: { courseId: String(courseId), key, questionId: qid } },
    create: { courseId: String(courseId), key, questionId: qid, deletedById: deletedById || null },
    update: { deletedById: deletedById || null },
  });
  return true;
}

/** استعادة سؤال محذوف — يزول الحجب فيعود للبنك فوراً */
export async function restoreBankQuestion(courseId, bankKey, questionId) {
  const key = String(bankKey || 'main');
  const qid = String(questionId || '').trim();
  if (!qid) throw bankError('BAD_QUESTION', 'معرّف السؤال مطلوب', 'Question id is required');
  await prisma.courseBankQuestionFlag.deleteMany({
    where: { courseId: String(courseId), key, questionId: qid },
  }).catch(() => {});
  return true;
}

/**
 * قائمة الأسئلة المحذوفة لكل بنوك المقرر — مع نص السؤال الحالي من كاش الملف
 * (إن ما زال موجوداً في الملف الخارجي: found=true — وإلا flag يتيم يظهر للتنظيف)
 */
export async function listBankDeleted(courseId) {
  let flags = [];
  try {
    flags = await prisma.courseBankQuestionFlag.findMany({
      where: { courseId: String(courseId) },
      orderBy: { createdAt: 'desc' },
    });
  } catch {
    return [];
  }
  const sources = await loadSourceRows(courseId);
  const rowsByBank = new Map();
  for (const source of sources) {
    const bkey = String(source.key || 'main');
    if (source.status !== 'ready') { rowsByBank.set(bkey, []); continue; }
    try {
      const entry = await ensureCache(source);
      rowsByBank.set(bkey, entry.rows);
    } catch {
      rowsByBank.set(bkey, []);
    }
  }
  return flags.map(f => {
    const bkey = String(f.key || 'main');
    const row = (rowsByBank.get(bkey) || []).find(r => r.id === f.questionId) || null;
    return {
      id: f.id,
      key: bkey,
      questionId: f.questionId,
      found: !!row,
      chapter: row?.chapter || null,
      type: row?.type || null,
      text: row ? { ar: row.textAr, en: row.textEn || row.textAr } : null,
      deletedById: f.deletedById || null,
      createdAt: f.createdAt,
    };
  });
}
