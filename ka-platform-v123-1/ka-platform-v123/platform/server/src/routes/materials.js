import { Router } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { Readable, Transform } from 'node:stream';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole, requireTeacherPermission, requireStaffPerm } from '../middleware/auth.js'; // v93+v95 صلاحيات الطاقم
import { uploadMaterial, getUploadRoot, materialMaxMb } from '../middleware/upload.js';
import { isCourseStaff, isEnrolled, loadCourse } from '../utils/courseAccess.js';
// v122.1 — إغلاق ثغرة الدخول الحر للمقررات المدفوعة: بوابة الدفع (paidAccessState)
// كانت مفحوصة في الدروس وحدها — أما المواد فتفتح بالتسجيل فقط، فيدخل غير الدافع
// (منحة إدارية/استيراد/كود منتهٍ) إلى كل الفيديوهات والملفات عبر /file و/file-url.
import { paidAccessState, isPaidCourse } from '../utils/access.js';
import { v2 as cloudinary } from 'cloudinary';
// b12 — أدوات التسليم السحابي المشتركة: تصنيف قيد «Untrusted File Access»
// (Cloudinary تمنع تسليم PDF/ZIP على الحسابات الجديدة غير الموثقة — التوقيع
// لا يتجاوزها) + فحص التسليم قبل إعطاء المتصفح رابطاً سيرى فيه 401
import {
  configureCloudinary,
  signedCloudinaryUrl,
  probeCloudDelivery,
  blockedPayload,
} from '../utils/cloudDelivery.js';

const router = Router({ mergeParams: true });

/**
 * v4.5 — مواد المقرر العلمية (Course Materials)
 *
 * يتيح للمعلم (الأساسي أو المشارك) والأدمن والمالك رفع ملفات المقرر:
 * PDF / Word / PowerPoint / Excel / صور / فيديو مسجل / صوت / أرشيف.
 *
 * طريقان للرفع:
 *   1) multipart/form-data: الخادم يستقبل الملف ويخزنه محلياً أو على
 *      Cloudinary حسب البيئة. مناسب للتشغيل المحلي وRender، لكن على
 *      Vercel يقتصر عملياً على الملفات الصغيرة (حد Lambda ~4.5MB).
 *   2) application/json: المتصفح يرفع الملف مباشرة إلى Cloudinary
 *      بتوقيع من الخادم (GET /api/uploads/signature) ثم يسجّل بيانات
 *      الملف هنا. يتجاوز حد الحجم على Vercel للملفات الكبيرة.
 *
 * صلاحية التحميل (canDownload):
 *   - لكل مادة مفتاح مستقل، ويمكن للمقرر الواحد فتح/غلق التحميل جملةً
 *     عبر POST /download-policy.
 *   - b16 — استثناءات الغلق: downloadAllowList (JSON بمعرفات طلاب) — حين
 *     يكون التحميل مغلقاً ما زال لمن في القائمة حق التحميل (تشيكبوكس
 *     في شاشة المعلم). الطاقم يتجاوز المنع دائماً.
 *   - الطاقم يتجاوز المنع دائماً (هو من يدير المحتوى).
 *   - المعاينة (/file) متاحة للمسجلين حتى لو كان التحميل مغلقاً.
 *
 * قواعد الوصول:
 *   - الرفع/التعديل/الحذف: مالك المنصة، أدمن يملك نطاق هذا المقرر،
 *     المعلم الأساسي، أو معلم مشارك (CourseTeacher).
 *   - العرض/التحميل: الطاقم أعلاه + الطلاب المسجلون في مقرر منشور.
 */

/** ext → فئة الأيقونة في الواجهة (نفس مفاتيح CATEGORY_META في العميل) */
function categoryFor(fileName, mimeType) {
  const ext = path.extname(fileName || '').toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (['.doc', '.docx', '.odt', '.rtf', '.txt'].includes(ext)) return 'doc';
  if (['.xls', '.xlsx', '.csv'].includes(ext)) return 'spreadsheet';
  if (['.ppt', '.pptx'].includes(ext)) return 'slides';
  if (['.mp4', '.webm', '.mov', '.avi', '.mkv'].includes(ext)) return 'video';
  if (['.mp3', '.wav', '.ogg', '.m4a'].includes(ext)) return 'audio';
  if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg'].includes(ext)) return 'image';
  if (mimeType?.startsWith('image/')) return 'image';
  if (mimeType?.startsWith('video/')) return 'video';
  if (mimeType?.startsWith('audio/')) return 'audio';
  return 'other';
}

// ---------------------------------------------------------------------------
// b14 — ترجمة الفيديو العربية (Soft Captions)
//
// كانت المنصة تقبل ملف الفيديو فقط بلا أي دعم للترجمات — من يريد ترجمة
// عربية كان يضطر لحرقها داخل الفيديو قبل الرفع. الآن: ملف .srt/.vtt
// يُحوَّل (عند الحاجة) إلى WebVTT ويُخزن نصاً في صف المادة نفسه
// (subtitleText) ويُبث عبر GET /:id/subtitle بـ text/vtt ليقرأه <track>
// في مشغل الـ Sidebar — بلا كروس أوريجن وبلا تخزين سحابي إضافي.
// ---------------------------------------------------------------------------

/** سقف حجم نص الترجمة (1MB يكفي ترجمة فيلم كامل) */
export const subtitleMaxBytes = 1024 * 1024;

/** تحويل SRT إلى WebVTT (شبكة أمان خادمية — العميل يحوّل هو كذلك):
 *  ترقيم المقاطع يُحذف، وفاصلة أجزاء الثانية 00:00:01,000 → 00:00:01.000
 *  وترويسة WEBVTT تُضاف إن غابت. VTT الأصلي يمر كما هو. */
export function srtToVtt(input) {
  let t = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^\s*WEBVTT/.test(t)) return t.trim();
  // أسطر ترقيم المقاطع في SRT (سطر رقمي مستقل) — صالحة في VTT كمعرّفات
  // لكن حذفها أنظف ويمنع التباس المعرفات مع النص
  t = t.replace(/^\s*\d+\s*$/gm, '');
  // 00:00:01,000 --> 00:00:04,000  →  00:00:01.000 --> 00:00:04.000
  t = t.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2');
  return `WEBVTT\n\n${t.trim()}`;
}

/** تطبيع/تحقق نص الترجمة القادم من العميل → { ok, vtt? , error? } */
export function normalizeSubtitleVtt(raw) {
  if (raw === undefined || raw === null) return { ok: true, vtt: null };
  const s = String(raw);
  if (!s.trim()) return { ok: true, vtt: null };
  if (Buffer.byteLength(s, 'utf8') > subtitleMaxBytes) {
    return { ok: false, error: 'Subtitle file too large — the maximum is 1 MB' };
  }
  const vtt = srtToVtt(s);
  if (!/^WEBVTT/.test(vtt)) {
    return { ok: false, error: 'Invalid subtitle file — expected .srt or .vtt (WebVTT)' };
  }
  if (!/-->/.test(vtt)) {
    return { ok: false, error: 'Invalid subtitle file — no timed cues found (expected lines like 00:00:01.000 --> 00:00:04.000)' };
  }
  return { ok: true, vtt };
}

/** صياغة المادة بشكل الواجهة المستقرة (title/description كائنات ثنائية اللغة)
 *  v4.6: lessonIds (كل الدروس المغطاة) + lessons[] (عناوينها وأرقامها مرتبة)
 *  lessonTitle/lessonId يبقيان للتوافق مع النسخ السابقة (أول درس).
 *  b10: storage — نوع التخزين (cloud/inline/local) ليحذّر العميل من الملفات
 *  ذات المسار المحلي القديم المفقود على الاستضافة الحالية.
 *  b16: viewer = { staff, userId } — يضيف:
 *    - canIDownload: الحق الفعلي للمستدعي (طاقم/مفتاح مفتوح/مدرج في الاستثناءات)
 *      ليستخدمه شاشة الطالب في إظهار زر التحميل بدل مفتاح المادة الخام
 *    - downloadAllowList: قائمة الاستثناءات نفسها — للطاقم فقط (لا تُسرّب لغيرهم)
 *  storageKindOf(url) موجود أسفل التعليق لأن الدالة تعتمد عليها قبل تعريفها. */
function storageKindOf(url) {
  if (/^https?:\/\/res\.cloudinary\.com\//.test(url || '')) return 'cloud';
  // v30 — رابط خارجي (Google Drive / YouTube / أي استضافة مجانية) — لا ملف على
  // الخادم إطلاقاً: العرض والتحميل مجرد فتح/تحويل للرابط نفسه
  if (/^https?:\/\//.test(url || '')) return 'external';
  if ((url || '') === 'db:inline') return 'inline';
  return 'local';
}

/** v30 — فئة المادة الرابطية من شكل الرابط نفسه (لأيقونة معقولة في القوائم) */
export function linkCategoryFor(url) {
  const u = String(url || '').toLowerCase();
  if (/youtube\.com|youtu\.be|vimeo\.com/.test(u)) return 'video';
  // v55 — ملف PDF مباشر (Supabase/Archive/…) — أيقونة PDF الحمراء في القوائم
  if (/\.pdf$/i.test(u.split(/[?#]/)[0])) return 'pdf';
  if (/docs\.google\.com\/document/.test(u)) return 'doc';
  if (/docs\.google\.com\/presentation/.test(u)) return 'slides';
  if (/docs\.google\.com\/spreadsheets/.test(u)) return 'spreadsheet';
  if (/docs\.google\.com\/(forms|drawings)/.test(u)) return 'image';
  return 'other';
}

// ---------------------------------------------------------------------------
// v47 — بروكسي ملفات Drive/Docs الخارجية — قلب علاج «المعاينة تفتح صفحة جوجل»:
// كان الرابط الخارجي يُسلَّم للمتصفح خاماً فيعرض iframe واجهة Google Drive
// (بلا ترقيم صفحات داخلي موثوق + زر فتح في نافذة خارجية يقفز بالمستخدم خارج
// المنصة). الآن يجلب الخادم بايتات الملف بنفسه (مع رقصة تأكيد Drive للملفات
// الممسوحة ضوئياً) ويسققها من نفس الأصل — فيعرضها العارض الداخلي الجديد
// (PdfPager في العميل) بترقيم صفحات خاص بالمنصة. ما ليس PDF (فيديو Drive
// مثلاً) يُرفض باكراً من ترويسة content-type فيعود العميل لتضمين v30.
// ---------------------------------------------------------------------------

/** قاعدة جلب Drive قابلة للتجاوز في الاختبارات (b47) — الافتراضي الرسمي */
export const DRIVE_UC_BASE = process.env.DRIVE_UC_BASE
  || 'https://drive.google.com/uc?export=download&id=';

/** v49 — قاعدة الجلب الثانية (فرصة ثانية): حين تعيد drive.google.com/uc صفحة
 *  HTML وسيطة بلا نموذج تأكيد (حائط كوكيز/إحالة)، مضيف drive.usercontent
 *  بنفس المعرّف وconfirm=t يسلّم البايتات مباشرة لكثير من الملفات العامة —
 *  فيصل أبناء أكثر المواد إلى العارض الداخلي الموحد بشريط الأدوات.
 *  قابل للتجاوز في الاختبارات؛ وإن كان DRIVE_UC_BASE متجاوزاً (وضع اختبار)
 *  فتُستخدم نفس القاعدة لتجنب أي شبكة حقيقية */
export const DRIVE_UC2_BASE = process.env.DRIVE_UC2_BASE
  || (process.env.DRIVE_UC_BASE
    ? DRIVE_UC_BASE
    : 'https://drive.usercontent.google.com/download?id=');

/** استخراج معرف ملف Google Drive من صيغ الروابط الشائعة أو null */
export function driveFileIdOf(url) {
  const u = String(url || '');
  let m = u.match(/drive\.google\.com\/file\/d\/([\w-]{10,})/i);
  if (m) return m[1];
  m = u.match(/drive\.google\.com\/(?:open|uc)\?(?:[^#]*&)?id=([\w-]{10,})/i);
  if (m) return m[1];
  return null;
}

/** تحويل رابط Google Docs/Slides/Sheets إلى رابط تصدير PDF إن أمكن أو null
 *  v47 — الأساس قابل للتجاوز بالبيئة (DOCS_EXPORT_BASE) ليختبر الاختبار
 *  الدورة كاملة محلياً بلا شبكة حقيقية */
export function docsExportPdfUrl(url) {
  const u = String(url || '');
  const base = (process.env.DOCS_EXPORT_BASE || 'https://docs.google.com').replace(/\/+$/, '');
  let m = u.match(/docs\.google\.com\/document\/d\/([\w-]{10,})/i);
  if (m) return `${base}/document/d/${m[1]}/export?format=pdf`;
  m = u.match(/docs\.google\.com\/presentation\/d\/([\w-]{10,})/i);
  if (m) return `${base}/presentation/d/${m[1]}/export/pdf`;
  m = u.match(/docs\.google\.com\/spreadsheets\/d\/([\w-]{10,})/i);
  if (m) return `${base}/spreadsheets/d/${m[1]}/export?format=pdf`;
  return null;
}

/** v55 — رابط PDF مباشر (Supabase Storage / Internet Archive / jsDelivr /
 *  أي CDN يقدم الملف بامتداده): يعيد الرابط كما هو إن كان مساره ينتهي
 *  بـ .pdf (قبل ? أو #) — الفحص على المسار فقط حتى لا يخدعنا ?v=x.pdf
 *  في روابط الصفحات. null لغير ذلك */
export function directPdfUrlOf(url) {
  const u = String(url || '').split(/[?#]/)[0];
  return (/\.pdf$/i.test(u)) ? String(url) : null;
}

/** v47 — استخراج رابط تنزيل التأكيد من صفحة Drive الوسيطة (فحص الفيروسات):
 *  الصفحة تحتوي نموذجاً بعنوان drive.usercontent.google.com/download وحقول
 *  مخفية (id/export/confirm/uuid) — نبني منه رابطاً جاهزاً؛ وإن لم نجد النموذج
 *  نلتقط أول رابط تحميل صريح في الصفحة. null إن لم يوجد شيء. */
export function confirmUrlFromHtml(html) {
  const s = String(html || '');
  const action = s.match(/<form[^>]*action="([^"]*drive\.usercontent\.google\.com\/download[^"]*)"[^>]*>/i)
    || s.match(/<form[^>]*action="(https?:\/\/[^"]*\/download[^"]*)"[^>]*>/i);
  if (action) {
    try {
      const u = new URL(action[1].replace(/&amp;/g, '&'));
      const hidden = s.matchAll(/<input[^>]*type="hidden"[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/gi);
      for (const h of hidden) u.searchParams.set(h[1], h[2].replace(/&amp;/g, '&'));
      if (!u.searchParams.get('confirm')) u.searchParams.set('confirm', 't');
      return u.toString();
    } catch { /* نموذج تالف — نجرب النمط الثاني */ }
  }
  const href = s.match(/https?:\/\/drive\.usercontent\.google\.com\/download\?[^"'\s<>]+/i);
  if (href) {
    const u = new URL(href[0].replace(/&amp;/g, '&'));
    if (!u.searchParams.get('confirm')) u.searchParams.set('confirm', 't');
    return u.toString();
  }
  return null;
}

/** هل هذا الرابط الخارجي قابلاً للتسليم كبايتات عبر بروكسي الخادم؟
 *  (Drive/Docs — v55: يشمل ملفات PDF المباشرة Supabase/Archive/…) */
export function externalDeliverableOf(url) {
  return driveFileIdOf(url) || docsExportPdfUrl(url) || directPdfUrlOf(url);
}

/** سقف حجم البروكسي (MB) — قابل للضبط للاختبار، والافتراضي سقف المواد نفسه */
export const externalProxyMaxMb = Number(process.env.EXTERNAL_PROXY_MAX_MB) || materialMaxMb;

function formatMaterial(m, lang = 'ar', lessonMap = null, viewer = null) {
  const ids = storedLessonIds(m);
  const lessons = lessonMap
    ? ids.map(id => lessonMap.get(id)).filter(Boolean)
        .map(l => ({ id: l.id, title: { ar: l.titleAr, en: l.titleEn || l.titleAr }, order: l.order }))
    : [];
  const first = lessons[0] || (m.lesson
    ? { id: m.lesson.id, title: { ar: m.lesson.titleAr, en: m.lesson.titleEn || m.lesson.titleAr }, order: null }
    : null);
  // b9 — الصفوف القديمة قد تحمل titleAr = NULL (ترميم b9 يملؤها، وهنا
  // شبكة أمان إضافية): لا نُرسل عنواناً فارغاً للواجهة أبداً
  const safeTitleAr = m.titleAr || m.titleEn || m.fileName || 'مادة';
  // v94 — قفل محتوى Drive بنسخ محمية: للطالب (غير الطاقم) حين يفعّل الطاقم
  // «قفل المحتوى» على المقرر — الرابط الخارجي الخام لا يغادر الخادم إطلاقاً:
  // url=null + isProtected=true، والمحتوى يُسلَّم عبر /protected-file فقط
  // (نسخة محمية عبر بروكسي الخادم داخل عارض المنصة — بلا تحميل ولا نسخ)
  const protectOn = !viewer?.staff && viewer?.protectContent === true
    && storageKindOf(m.url) === 'external';
  return {
    id: m.id,
    courseId: m.courseId,
    lessonId: first?.id || null,
    lessonTitle: first?.title || null,
    lessonIds: ids,
    lessons,
    title: { ar: safeTitleAr, en: m.titleEn || safeTitleAr },
    description: { ar: m.descAr, en: m.descEn },
    url: protectOn ? null : m.url,
    originalName: m.fileName,
    fileName: m.fileName,
    mimeType: m.mimeType,
    sizeBytes: m.size,
    size: m.size,
    category: m.category,
    status: m.status,
    reviewNote: m.reviewNote,
    canDownload: protectOn ? false : m.canDownload,
    // v30 — مادة رابطية (Drive/YouTube/…) — العميل يعرض embed أو بطاقة رابط
    isLink: storageKindOf(m.url) === 'external',
    // v94 — المادة الرابطية تُسلَّم للطالب نسخة محمية (بلا رابط خام)
    isProtected: protectOn,
    // b16 — الحق الفعلي للمستدعي بالتحميل (طاقم/مفتوح/مدرج في الاستثناءات).
    // شاشة الطالب تستخدمه إن وُجد بدل canDownload الخام — بلا كسر للعملاء الأقدم.
    canIDownload: protectOn ? false : studentMayDownload(m, viewer, viewer?.userId),
    // b16 — قائمة الاستثناءات تُرسل للطاقم فقط (معرفات الطلاب ليست لغيرهم)
    ...(viewer?.staff ? { downloadAllowList: storedAllowIds(m) } : {}),
    order: m.order,
    storage: storageKindOf(m.url),
    // b14 — هل للفيديو ترجمة عربية؟ (النص نفسه لا يُرسل في القوائم —
    // يُبث عبر /:id/subtitle عند طلب المشغّل له)
    hasSubtitle: !!m.subtitleText,
    uploadedAt: m.createdAt,
    uploadedBy: m.uploadedBy
      ? { id: m.uploadedBy.id, name: lang === 'ar' ? m.uploadedBy.nameAr : (m.uploadedBy.nameEn || m.uploadedBy.nameAr) }
      : null,
  };
}

const MATERIAL_INCLUDE = {
  lesson: { select: { id: true, titleAr: true, titleEn: true } },
  uploadedBy: { select: { id: true, nameAr: true, nameEn: true } },
};

// v4.6 — الحد الأقصى لحجم الملف المضمّن في قاعدة البيانات (base64).
// 3MB ملف ≈ 4MB base64 < حد جسم الطلب 4.5MB على Vercel — الآمن.
export const inlineMaterialMaxMb = 3;

/** قراءة lessonIds من الجسم (مصفوفة أو نص JSON من multipart) → مصفوفة نظيفة */
function parseLessonIds(raw) {
  if (!raw) return null;
  let arr = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch { return null; }
  }
  if (!Array.isArray(arr)) return null;
  return [...new Set(arr.map(x => String(x || '').trim()).filter(Boolean))];
}

/** قراءة lessonIds المخزنة في قاعدة البيانات (JSON string) → مصفوفة */
function storedLessonIds(m) {
  if (!m.lessonIds) return m.lessonId ? [m.lessonId] : [];
  try {
    const arr = JSON.parse(m.lessonIds);
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
  } catch { /* قيمة تالفة — نستخدم lessonId */ }
  return m.lessonId ? [m.lessonId] : [];
}

// ---------------------------------------------------------------------------
// b16 — استثناءات غلق التحميل (downloadAllowList)
// ---------------------------------------------------------------------------

/** سقف عدد الطلاب في قائمة الاستثناءات (حماية من حمولات شاذة) */
export const downloadAllowListMax = 500;

/** قراءة downloadAllowList من الجسم (مصفوفة أو نص JSON) → مصفوفة نظيفة أو null */
export function parseAllowList(raw) {
  if (raw === undefined) return null;
  let arr = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch { return null; }
  }
  if (!Array.isArray(arr)) return null;
  const clean = [...new Set(arr.map(x => String(x || '').trim()).filter(Boolean))];
  if (clean.length > downloadAllowListMax) return null;
  return clean;
}

/** قراءة قائمة الاستثناءات المخزنة (JSON string) → مصفوفة */
export function storedAllowIds(m) {
  if (!m.downloadAllowList) return [];
  try {
    const arr = JSON.parse(m.downloadAllowList);
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
  } catch { /* قيمة تالفة = بلا استثناءات */ }
  return [];
}

/** الحق الفعلي للتحميل:
 *   - الطاقم يتجاوز دائماً (يدير المحتوى ويحتاج اختبار ما يراه طلابه)
 *   - canDownload مفتوح → الجميع
 *   - مغلقاً → من في قائمة الاستثناءات فقط */
function studentMayDownload(material, access, userId) {
  if (access?.staff) return true;
  if (material.canDownload) return true;
  return storedAllowIds(material).includes(String(userId || ''));
}

/** خريطة دروس المقرر لإثراء المواد بالعناوين والأرقام */
async function lessonMapFor(courseId, ids = []) {
  const lessons = await prisma.lesson.findMany({
    where: { courseId, ...(ids.length ? { id: { in: ids } } : {}) },
    select: { id: true, titleAr: true, titleEn: true, order: true },
    orderBy: { order: 'asc' },
  });
  return new Map(lessons.map(l => [l.id, l]));
}

/** التحقق أن قائمة الدروس كلها من هذا المقرر → يرجع المصفوفة النظيفة أو null */
async function validateLessonIds(courseId, ids) {
  if (!ids || ids.length === 0) return null;
  const found = await prisma.lesson.findMany({
    where: { id: { in: ids }, courseId },
    select: { id: true },
  });
  if (found.length !== ids.length) return null;
  return ids;
}

/** حذف ملف محلي مؤرخ من فشل الطلب حتى لا يتراكم في القرص */
function unlinkLocal(p) {
  if (p && !/^https?:\/\//.test(p)) {
    try { fs.unlinkSync(p); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// b10 — التسليم السحابي الموقّع
//
// اكتُشف على النشر الفعلي أن حساب Cloudinary يمنع التسليم العام
// (x-cld-error: "deny or ACL failure" → 401) — فالتحويل (redirect) لرابط
// التسليم غير الموقّع كان يجعل كل معاينة/تحميل لملف سحابي تفشل برسالة خطأ
// أو شاشة فارغة. الحل: بناء رابط تسليم موقّع (s--...) بمفتاح الحساب نفسه
// المستخدم في الرفع، والتحقق منه خادمياً ثم:
//   1) نجح الفحص → redirect للرابط الموقّع (CDN مباشرة — أسرع وأخف)
//   2) فشل الفحص → بث الملف عبر الخادم من الرابط الموقّع (proxy)
//   3) لا يمكن التوقيع (لا سر/رابط خارجي) → السلوك القديم redirect
// ---------------------------------------------------------------------------
/** بث الملف السحابي — b12: توقيع → فحص تسليم رخيص ثم:
 *   1) نجح الفحص → redirect للرابط الموقّع (CDN)
 *   2) فشل بسبب قيد «Untrusted File Access» (PDF/ZIP لحساب غير موثق) →
 *      422 JSON برسالة إصلاح واضحة — تحويل المتصفح لرابط 401 ينتج صفحة
 *      بيضاء/خطأ Chrome «HTTP ERROR 401» وهذا ما عاناه المستخدم
 *   3) فشل آخر → بث عبر الخادم (proxy) → fallback للسلوك القديم */
async function sendCloudFile(res, material, mode) {
  const storedUrl = material.url;
  const canSign = configureCloudinary(cloudinary);
  const signedUrl = canSign
    ? signedCloudinaryUrl(cloudinary, storedUrl, { forDownload: mode === 'download' })
    : null;

  if (signedUrl) {
    const probe = await probeCloudDelivery(signedUrl);
    if (probe.ok) return res.redirect(signedUrl);
    if (probe.restricted) {
      console.error('Cloud delivery blocked by account policy:', probe.xCldError || probe.status);
      return res.status(422).json(blockedPayload('restricted-media', { ...probe, url: signedUrl }));
    }
    // فشل غير مصنّف — نجرّب البث عبر الخادم بنفس الرابط الموقّع
    try {
      const upstream = await fetch(signedUrl);
      if (upstream.ok && upstream.body) {
        res.setHeader('Content-Type', upstream.headers.get('content-type') || material.mimeType || 'application/octet-stream');
        const len = upstream.headers.get('content-length');
        if (len) res.setHeader('Content-Length', len);
        const name = encodeURIComponent(material.fileName || 'file');
        res.setHeader('Content-Disposition', `${mode === 'download' ? 'attachment' : 'inline'}; filename="${name}"`);
        // b11 — upstream.body على Node 18+ هو Web ReadableStream بلا .pipe —
        // التغليف بـ Readable.fromWeb كان يجعل مسار البث يرمي TypeError صامتاً
        const nodeStream = Readable.fromWeb(upstream.body);
        nodeStream.pipe(res);
        return await new Promise((resolve, reject) => {
          nodeStream.on('end', resolve);
          nodeStream.on('error', reject);
          res.on('error', reject);
        });
      }
    } catch (e) {
      console.error('Signed cloud delivery failed, falling back to plain redirect:', e?.message || e);
    }
  } else {
    // بلا أسرار توقيع: نفحص الرابط الخام نفسه — إن كان مقيّداً فلا معنى للتحويل
    // (فشل الشبكة لا يحجب — سلوك legacy كما هو)
    const probe = await probeCloudDelivery(storedUrl);
    if (probe.restricted) {
      return res.status(422).json(blockedPayload('restricted-media', { ...probe, url: storedUrl }));
    }
  }
  // السلوك القديم — يبقى صحيحاً للحسابات غير المقيّدة والروابط الخارجية
  return res.redirect(storedUrl);
}

/** بث ملف محلي (basename يمنع تجاوز المسار) أو تحويل للرابط السحابي الموقّع
 *  v4.6: يدعم الملفات المضمّنة في قاعدة البيانات (url = db:inline) */
async function sendMaterialFile(res, material, mode) {
  // v30 — رابط خارجي: لا توقيع ولا فحص سحابي — تحويل مباشر للرابط نفسه
  // (مكان التخزين الفعلي هو Drive/YouTube/… وليس خوادمنا)
  if (/^https?:\/\//.test(material.url || '') && storageKindOf(material.url) === 'external') {
    return res.redirect(material.url);
  }
  // تخزين سحابي (Cloudinary): b10 — تسليم موقّع بدل التحويل الأعمى
  if (/^https?:\/\//.test(material.url || '')) {
    return sendCloudFile(res, material, mode);
  }
  // v4.6 — تخزين مضمّن في قاعدة البيانات (رفع بلا Cloudinary على Vercel)
  if ((material.url || '') === 'db:inline') {
    const blobRow = await prisma.courseMaterialBlob.findUnique({ where: { materialId: material.id } });
    if (!blobRow) return res.status(404).json({ error: 'File missing on server storage' });
    const buf = Buffer.from(blobRow.data, 'base64');
    res.setHeader('Content-Type', material.mimeType || 'application/octet-stream');
    if (mode === 'download') {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(material.fileName || 'file')}"`);
    } else {
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(material.fileName || 'file')}"`);
    }
    return res.send(buf);
  }
  // تخزين محلي
  const filePath = path.join(getUploadRoot(), path.basename(material.url || ''));
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File missing on server storage' });
  }
  if (mode === 'download') {
    return res.download(filePath, material.fileName || path.basename(filePath));
  }
  // inline للمعاينة
  res.setHeader('Content-Type', material.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(material.fileName || 'file')}"`);
  return res.sendFile(path.resolve(filePath));
}

/**
 * التحقق أن الطالب المستدعي يملك الوصول لعرض مواد هذا المقرر.
 * v122.1 — توحيد البوابة مع الدروس (lessons.js): المقرر المدفوع يتطلّب
 * دفعًا مكتملًا أو كود وصول سارٍياً — التسجيل وحده (منحة إدارية/استيراد/
 * كود منتهٍ) لم يَعُد يكفي لفتح المواد. كان هذا باب الدخول الحر: الطالب
 * غير الدافع يفتح الفيديو/PDF مباشرة رغم قفل شاشة الدروس.
 */
async function canViewMaterials(req, course) {
  if (await isCourseStaff(req.user, course)) return { staff: true };
  if (!course.isPublished) return { error: 'Course not published' };
  if (!(await isEnrolled(req.user.id, course.id))) {
    return { error: 'Enroll in the course to access its materials' };
  }
  // v122.1/v122.2 — المقرر المدفوع: نفس باب الدروس (دفع مكتمل أو كود سارٍ).
  // مصدر الحقيقة هو السعر الرقمي لا علم isFree — لتطابق lessons.js/courses.js.
  if (Number(course.price) > 0) {
    const st = await paidAccessState(prisma, req.user.id, course.id);
    if (!st.hasAccess) {
      return { error: 'Payment required — complete the checkout or redeem your access code', code: 'PAYMENT_REQUIRED' };
    }
  }
  return { staff: false };
}

/**
 * التقاط أخطاء multer وتحويلها لرسائل مفهومة بدل 500 غامضة:
 *   - تجاوز الحجم → 413 مع الحد المسموح
 *   - امتداد غير مسموح → 400 مع قائمة الأنواع
 */
function materialUploadError(err, _req, res, next) {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({
      error: `File too large — the maximum allowed size is ${materialMaxMb} MB (MATERIAL_MAX_MB)`,
    });
  }
  if (err.message?.includes('File type')) {
    return res.status(400).json({ error: err.message });
  }
  if (err.message?.includes('Cloudinary upload failed')) {
    console.error('Material cloud upload error:', err.message);
    return res.status(502).json({ error: 'Cloud storage rejected the file — check CLOUDINARY_* env vars' });
  }
  // v4.6 — قرص Vercel للقراءة فقط: الرفع عبر الخادم يتطلب Cloudinary،
  // أو استخدم الملفات الصغيرة (تُخزن في قاعدة البيانات تلقائياً من الواجهة)
  if (err.code === 'EROFS' || /read-only|EROFS/i.test(String(err?.message || ''))) {
    console.error('Material upload to read-only FS (Vercel without Cloudinary)');
    return res.status(501).json({
      error: 'Server file storage is not available on this host — configure CLOUDINARY_* env vars (files over 3 MB) or redeploy this version which stores small files in the database',
    });
  }
  console.error('Material upload middleware error:', err);
  const detail = err?.message ? ` — ${String(err.message).slice(0, 160)}` : '';
  return res.status(500).json({ error: `Failed to receive the uploaded file${detail}` });
}

/**
 * GET /api/courses/:courseId/materials
 * الطاقم دائماً؛ الطلاب المسجلون إذا كان المقرر منشوراً.
 */
router.get('/', requireAuth, async (req, res) => {
  try {
    const { courseId } = req.params;
    const lang = req.query.lang || 'ar';
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const access = await canViewMaterials(req, course);
    if (access.error) return res.status(403).json({ error: access.error });

    const materials = await prisma.courseMaterial.findMany({
      where: { courseId },
      orderBy: [{ order: 'asc' }, { createdAt: 'desc' }],
      include: MATERIAL_INCLUDE,
    });
    // v4.6 — إثراء المواد بعناوين كل الدروس المغطاة (استعلام واحد)
    const allIds = [...new Set(materials.flatMap(m => storedLessonIds(m)))];
    const lessonMap = await lessonMapFor(courseId, allIds);
    // b16 — نمرر هوية المستدعي ليحسب الخادم canIDownload لكل طالب ويُرسل
    // قائمة الاستثناءات للطاقم فقط
    // v94 — مع سياسة القفل: المواد الرابطية تُقنّع روابطها عن غير الطاقم
    return res.json({ materials: materials.map(m => formatMaterial(m, lang, lessonMap, { staff: access.staff, userId: req.user.id, protectContent: !!course.protectContent })) });
  } catch (err) {
    console.error('List materials error:', err);
    return res.status(500).json({ error: 'Failed to fetch materials' });
  }
});

/**
 * POST /api/courses/:courseId/materials
 * v4.6 — lessonIds إلزامي (درس واحد على الأقل أو عدة دروس تغطيها المادة)
 *   - multipart/form-data: file (مطلوب) + titleAr/titleEn/descAr/descEn
 *     + lessonIds (JSON string) — lessonId مفرد ما زال مقبولاً للتوافق
 *   - application/json (رفع سحابي مباشر): url + fileName + mimeType + size
 *     + titleAr/titleEn/descAr/descEn + lessonIds
 *   - application/json (رفع مضمّن — بلا Cloudinary): dataBase64 + fileName
 *     + mimeType + lessonIds — الملف ≤ 3MB يُخزن في قاعدة البيانات
 */
router.post(
  '/',
  requireAuth,
  requireRole('ADMIN', 'TEACHER', 'OWNER'),
  requireStaffPerm('teach_courses/lessons_media', 'manage_courses/lessons_media'), // v97 — بالفرعيات (كان v93)
  uploadMaterial.single('file'),
  materialUploadError,
  async (req, res) => {
    try {
      const { courseId } = req.params;
      const course = await loadCourse(courseId);
      if (!course) return res.status(404).json({ error: 'Course not found' });

      if (!(await isCourseStaff(req.user, course))) {
        unlinkLocal(req.file?.path);
        return res.status(403).json({ error: 'You cannot manage this course content' });
      }

      const { titleAr, titleEn, descAr, descEn, lessonId, lessonIds, dataBase64, subtitleVtt } = req.body;
      // b14 — ترجمة عربية اختيارية تُرفق مع المادة (فيديو عادة): .vtt مباشرة
      // أو .srt يُحوّل خادمياً إلى WebVTT — تخزين نص في صف المادة نفسه
      const sub = normalizeSubtitleVtt(subtitleVtt);
      if (!sub.ok) {
        unlinkLocal(req.file?.path);
        return res.status(400).json({ error: sub.error });
      }
      let url = null;
      let fileName = null;
      let mimeType = null;
      let size = null;
      let inlineData = null;

      if (req.file) {
        // ---- وضع multipart (تخزين محلي أو سحابي عبر الخادم) ----
        const isRemote = /^https?:\/\//.test(req.file.path || '');
        url = isRemote
          ? req.file.path
          : `/uploads/${path.basename(req.file.path)}`;
        fileName = req.file.originalname;
        mimeType = req.file.mimetype;
        // b10 — لا نمرر null أبداً لعمود إلزامي (P2011)
        size = req.file.size ?? 0;
      } else if (req.body?.url) {
        // ---- وضع JSON ----
        const rawUrl = String(req.body.url);
        if (/^https:\/\/res\.cloudinary\.com\//.test(rawUrl)) {
          // الملف رُفع مباشرة إلى Cloudinary من المتصفح
          url = rawUrl;
          fileName = String(req.body.fileName || 'file').slice(0, 255);
          mimeType = req.body.mimeType ? String(req.body.mimeType).slice(0, 120) : null;
          const parsedSize = parseInt(req.body.size, 10);
          // b10 — size عمود إلزامي @default(0): تمرير null كان يفجّر P2011 و500
          // عند تسجيل رفع مباشر بلا حقل size — الصواب الافتراض إلى 0
          size = Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : 0;
          if (size && size > materialMaxMb * 1024 * 1024) {
            return res.status(413).json({
              error: `File too large — the maximum allowed size is ${materialMaxMb} MB (MATERIAL_MAX_MB)`,
            });
          }
        } else if (/^https?:\/\/\S+$/.test(rawUrl) && rawUrl.length <= 1000 && !/^(java|vb|ecma)script:|^data:/i.test(rawUrl)) {
          // v30 — مادة رابطية خارجية (Google Drive / YouTube / أي رابط تخزين مجاني):
          // لا ملف يُرفع إلى Vercel إطلاقاً — المكان الفعلي للمحتوى هو الرابط نفسه
          url = rawUrl.trim();
          fileName = null;
          mimeType = null;
          size = 0;
        } else {
          return res.status(400).json({ error: 'Invalid file URL — direct uploads must point to Cloudinary, or send a valid external http(s) link' });
        }
      } else if (dataBase64) {
        // ---- وضع JSON مضمّن (v4.6): الملف ≤ 3MB يُخزن في قاعدة البيانات ----
        // يتيح الرفع على Vercel بدون Cloudinary (القرص للقراءة فقط هناك)
        const b64 = String(dataBase64).replace(/^data:[^;]+;base64,/, '').trim();
        if (!/^[A-Za-z0-9+/\s]+={0,2}$/.test(b64)) {
          return res.status(400).json({ error: 'Invalid base64 payload' });
        }
        const buf = Buffer.from(b64, 'base64');
        if (buf.length === 0) {
          return res.status(400).json({ error: 'Empty file payload' });
        }
        if (buf.length > inlineMaterialMaxMb * 1024 * 1024) {
          return res.status(413).json({
            error: `File too large for database storage — the maximum is ${inlineMaterialMaxMb} MB without Cloudinary. Configure CLOUDINARY_* env vars for larger files.`,
          });
        }
        inlineData = b64.replace(/\s+/g, '');
        url = 'db:inline';
        fileName = String(req.body.fileName || 'file').slice(0, 255);
        mimeType = req.body.mimeType ? String(req.body.mimeType).slice(0, 120) : null;
        size = buf.length;
      } else {
        return res.status(400).json({ error: 'No file uploaded (field name: file)' });
      }

      // v30 — الرابطية بلا اسم ملف: العنوان الاحتياطي يكون اسم النطاق نفسه
      const linkFallback = storageKindOf(url) === 'external'
        ? (() => { try { return new URL(url).hostname; } catch { return 'رابط'; } })()
        : null;
      const finalTitleAr = (titleAr && String(titleAr).trim()) || fileName || linkFallback || 'مادة';
      if (finalTitleAr.length > 200) {
        unlinkLocal(req.file?.path);
        return res.status(400).json({ error: 'Title too long (max 200 chars)' });
      }

      // v4.6 — الربط بالدروس إلزامي: درس واحد على الأقل أو عدة دروس
      let validLessonIds = null;
      if (lessonIds) {
        const parsed = parseLessonIds(lessonIds);
        if (!parsed || parsed.length === 0) {
          unlinkLocal(req.file?.path);
          return res.status(400).json({ error: 'lessonIds must be a non-empty array of lesson ids' });
        }
        validLessonIds = await validateLessonIds(courseId, parsed);
        if (!validLessonIds) {
          unlinkLocal(req.file?.path);
          return res.status(400).json({ error: 'One or more lessons do not belong to this course' });
        }
      } else if (lessonId) {
        // توافق مع العملاء الأقدم: lessonId مفرد
        const lesson = await prisma.lesson.findFirst({
          where: { id: lessonId, courseId },
          select: { id: true },
        });
        if (!lesson) {
          unlinkLocal(req.file?.path);
          return res.status(400).json({ error: 'Lesson does not belong to this course' });
        }
        validLessonIds = [lessonId];
      } else {
        unlinkLocal(req.file?.path);
        return res.status(400).json({
          error: 'Material must cover at least one lesson — send lessonIds (array) with the lesson(s) it covers',
        });
      }

      const lastOrder = await prisma.courseMaterial.findFirst({
        where: { courseId },
        orderBy: { order: 'desc' },
        select: { order: true },
      });

      const material = await prisma.courseMaterial.create({
        data: {
          courseId,
          lessonId: validLessonIds[0],
          lessonIds: JSON.stringify(validLessonIds),
          uploadedById: req.user.id,
          titleAr: finalTitleAr.trim(),
          titleEn: titleEn && String(titleEn).trim() ? String(titleEn).trim() : null,
          descAr: descAr && String(descAr).trim() ? String(descAr).trim() : null,
          descEn: descEn && String(descEn).trim() ? String(descEn).trim() : null,
          url,
          fileName,
          mimeType,
          size,
          // v30 — الرابطية تأخذ فئتها من شكل الرابط (youtube→video، docs→doc…) —
          // والبقية كما كانت من اسم الملف/النوع
          category: storageKindOf(url) === 'external' ? linkCategoryFor(url) : categoryFor(fileName, mimeType),
          status: 'approved',
          canDownload: true,
          order: (lastOrder?.order || 0) + 1,
          // v4.6 — المحتوى المضمّن يُخزن في جدول منفصل (لا يُسحب في القوائم)
          ...(inlineData ? { blob: { create: { data: inlineData } } } : {}),
          // b14 — الترجمة العربية إن وُجدت
          ...(sub.vtt ? { subtitleText: sub.vtt } : {}),
        },
        include: MATERIAL_INCLUDE,
      });

      const lessonMap = await lessonMapFor(courseId, validLessonIds);
      return res.status(201).json({ material: formatMaterial(material, 'ar', lessonMap, { staff: true, userId: req.user.id }) });
    } catch (err) {
      // b5 — رسالة تشمل كود Prisma لتبسيط التشخيص (مثال: P2003 FK / P2011 NOT NULL)
      const code = err?.code ? ` (${err.code})` : '';
      console.error('Create material error:', err);
      return res.status(500).json({ error: `Failed to upload material${code} — ${(err?.message || 'unknown').slice(0, 200)}` });
    }
  }
);

/**
 * POST /api/courses/:courseId/materials/download-policy
 * فتح/غلق التحميل لكل مواد المقرر دفعة واحدة.
 * Body: { canDownload?: boolean, protectContent?: boolean }
 *   - canDownload     — مفتاح التحميل الجماعي (v4.5)
 *   - protectContent  — v94 قفل محتوى Drive بنسخ محمية (سياسة المقرر كلها:
 *     المواد الرابطية تُسلَّم للطالب نسخة محمية عبر الخادم بلا رابط خام)
 *   مفتاح واحد على الأقل إلزامي. الطاقم فقط.
 */
router.post('/download-policy', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm('teach_courses', 'manage_courses'), async (req, res) => {
  try {
    const { courseId } = req.params;
    const { canDownload, protectContent } = req.body;
    if (typeof canDownload !== 'boolean' && typeof protectContent !== 'boolean') {
      return res.status(400).json({ error: 'canDownload or protectContent (boolean) is required' });
    }
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'You cannot manage this course content' });
    }

    let updated = 0;
    if (typeof canDownload === 'boolean') {
      const result = await prisma.courseMaterial.updateMany({
        where: { courseId },
        data: { canDownload },
      });
      updated = result.count;
    }
    // v94 — سياسة القفل على المقرر نفسه (عمود Course.protectContent)
    let savedProtect = course.protectContent;
    if (typeof protectContent === 'boolean') {
      await prisma.course.update({ where: { id: courseId }, data: { protectContent } });
      savedProtect = protectContent;
    }
    return res.json({ ok: true, updated, canDownload: canDownload ?? null, protectContent: savedProtect });
  } catch (err) {
    console.error('Download policy error:', err);
    return res.status(500).json({ error: 'Failed to update the download policy' });
  }
});

/**
 * GET /api/courses/:courseId/materials/:materialId/download
 * نفس قواعد العرض + احترام canDownload مع استثناءات b16
 * (من في downloadAllowList ما زال له الحق) — الطاقم يتجاوز المنع.
 */
router.get('/:materialId/download', requireAuth, async (req, res) => {
  try {
    const { courseId, materialId } = req.params;
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const access = await canViewMaterials(req, course);
    if (access.error) return res.status(403).json({ error: access.error });

    const material = await prisma.courseMaterial.findFirst({
      where: { id: materialId, courseId },
    });
    if (!material) return res.status(404).json({ error: 'Material not found' });

    // b16 — الغلق يحترم قائمة الاستثناءات: من فيها ما زال يحمّل
    if (!studentMayDownload(material, access, req.user.id)) {
      return res.status(403).json({ error: 'Downloading this material is disabled' });
    }

    // v94 — قفل المحتوى: المواد الرابطية في مقرر «مقفل المحتوى» لا تُحمَّل
    // للطالب إطلاقاً (النسخة المحمية تُعرض فقط داخل المنصة) — الطاقم يتجاوز
    if (!access.staff && course.protectContent && storageKindOf(material.url) === 'external') {
      return res.status(403).json({ error: 'This content is protected — viewing inside the platform only' });
    }

    return sendMaterialFile(res, material, 'download');
  } catch (err) {
    console.error('Download material error:', err);
    return res.status(500).json({ error: 'Failed to download material' });
  }
});

/**
 * GET /api/courses/:courseId/materials/:materialId/file
 * معاينة داخلية (inline) — متاحة للمسجلين حتى لو كان التحميل مغلقاً.
 */
router.get('/:materialId/file', requireAuth, async (req, res) => {
  try {
    const { courseId, materialId } = req.params;
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const access = await canViewMaterials(req, course);
    if (access.error) return res.status(403).json({ error: access.error });

    const material = await prisma.courseMaterial.findFirst({
      where: { id: materialId, courseId },
    });
    if (!material) return res.status(404).json({ error: 'Material not found' });

    return sendMaterialFile(res, material, 'inline');
  } catch (err) {
    console.error('Preview material error:', err);
    return res.status(500).json({ error: 'Failed to preview material' });
  }
});

/**
 * GET /api/courses/:courseId/materials/:materialId/file-url?mode=preview|download
 * b11 — الجذر الحقيقي لفشل «Network error»: المتصفح يجلب /file عبر XHR
 * مصادق (withCredentials لتمرير كوكي التجديد) — وعند متابعة التحويل
 * العابر للنطاق إلى Cloudinary يرفض المتصفح access-control-allow-origin:*
 * مع الطلبات المصادقة حكماً → حجب تام بلا أي رسالة مفهومة.
 *
 * الحل هنا: لا XHR عابر للنطاق أصلاً —
 *   - سحابي: نبني الرابط الموقّع محلياً (تشفير بحت، بلا أي نداء شبكة)
 *     ونعيده JSON — العميل يضعه مباشرة في iframe/img/video أو window.open،
 *     والرابط الموقّع نفسه هو التصريح (بلا كوكيز ولا CORS).
 *   - مضمّن/محلي: يعيد { mode:'blob' } ليكمل العميل مسار /file المصادق
 *     (نفس الأصل — لا مشكلة CORS فيه مطلقاً).
 */
router.get('/:materialId/file-url', requireAuth, async (req, res) => {
  try {
    const { courseId, materialId } = req.params;
    const mode = req.query.mode === 'download' ? 'download' : 'preview';
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const access = await canViewMaterials(req, course);
    if (access.error) return res.status(403).json({ error: access.error });

    const material = await prisma.courseMaterial.findFirst({
      where: { id: materialId, courseId },
    });
    if (!material) return res.status(404).json({ error: 'Material not found' });

    // b16 — الغلق يحترم قائمة الاستثناءات هنا أيضاً (التحميل عبر الرابط الموقع)
    if (mode === 'download' && !studentMayDownload(material, access, req.user.id)) {
      return res.status(403).json({ error: 'Downloading this material is disabled' });
    }

    if (/^https?:\/\//.test(material.url || '')) {
      // v94 — قفل المحتوى: الطالب لا يحصل على أي رابط خارجي خام —
      // المعاينة عبر /protected-file (نسخة محمية عبر الخادم) والتحميل ممنوع
      if (!access.staff && course.protectContent) {
        if (mode === 'download') {
          return res.status(403).json({ error: 'This content is protected — viewing inside the platform only' });
        }
        return res.json({ mode: 'protected', fileName: material.fileName, mimeType: material.mimeType });
      }
      const canSign = configureCloudinary(cloudinary);
      const url = canSign
        ? (signedCloudinaryUrl(cloudinary, material.url, { forDownload: mode === 'download' }) || material.url)
        : material.url;
      // b12 — فحص واحد رخيص (أول بايتين) قبل تسليم الرابط:
      //   - رد قاطع من Cloudinary (401 Untrusted File Access على PDF/ZIP،
      //     أو 404 ملف محذوف) يعني أن المتصفح سيرى فشلاً مؤكداً
      //     (صفحة بيضاء في المعاينة / صفحة خطأ في التحميل) — نعيد حالة
      //     blocked برسالة إصلاح واضحة يعرضها العميل كبطاقة داخل المودال
      //   - فشل شبكة من الخادم (DNS/انقطاع عابر) لا يحجب — نعيد الرابط
      //     كسلوك b11 (المتصفح قد ينجح من شبكته)
      const probe = await probeCloudDelivery(url);
      if (probe.ok || probe.status === 0) {
        return res.json({
          mode: 'cloud',
          url,
          fileName: material.fileName,
          mimeType: material.mimeType,
        });
      }
      console.error('file-url delivery blocked:', probe.restricted ? (probe.xCldError || 'restricted') : probe.status);
      return res.json(blockedPayload(probe.restricted ? 'restricted-media' : 'delivery-error', { ...probe, url }));
    }
    return res.json({ mode: 'blob', fileName: material.fileName, mimeType: material.mimeType });
  } catch (err) {
    console.error('Resolve file URL error:', err);
    return res.status(500).json({ error: 'Failed to resolve material URL' });
  }
});

// ---------------------------------------------------------------------------
// v47 — GET /:materialId/external-file — بروكسي PDF للروابط الخارجية
//
// الجذر: مادة Drive كانت تُعرض بواجهة Google داخل iframe — بلا ترقيم صفحات
// داخلي موثوق (أول ورقة ثابتة خصوصاً على الجوال) + زر «فتح في نافذة جديدة»
// يقفز بالمستخدم خارج المنصة إلى صفحة Google. لا يمكن إخفاء أزرار واجهة
// داخل iframe عابر للنطاق — لذا نستبدل الواجهة كلها: الخادم يجلب بايتات
// الملف بنفسه (Drive مباشرة أو تصدير Docs إلى PDF) ويسققها من نفس الأصل،
// فيرسمها العارض الداخلي PdfPager (pdf.js) بترقيم صفحات خاص بالمنصة.
//
// v55 — التوسع لغير Google: أي مادة رابطية مسارها ينتهي بـ .pdf (Supabase
// Storage وInternet Archive وjsDelivr وأي CDN) يُجلب مباشرة بالرابط نفسه —
// فتُعرض ملفات التخزين المجاني بدون كارت بالعارض الداخلي كملفات الخادم،
// بدل بطاقة «فتح في نافذة جديدة». فحوصات النوع (%PDF) والسقف كما هي.
//
// العقد مع العميل:
//   200 application/pdf  → بايتات الملف (يرسمها PdfPager)
//   415 { notPdf:true }  → المحتوى ليس PDF (فيديو Drive مثلاً) — يعود
//                          العميل لتضمين v30 (iframe) فوراً وبلا هدر
//   413                  → أكبر من السقف — fallback لتضمين v30
//   502                  → المصدر الخارجي غير متاح — fallback لتضمين v30
// حق الوصول: نفس قواعد المعاينة /file (المسجَّل يعاين حتى لو التحميل
// مغلق — هذه معاينة لا تحميل)؛ وواجهة Google الأصلية تظل صالحة دائماً.
// ---------------------------------------------------------------------------

/** سقف انتظار المصدر الخارجي (ms) — Vercel lambda لا يحتمل التعليق */
export const EXTERNAL_FETCH_TIMEOUT_MS = Number(process.env.EXTERNAL_FETCH_TIMEOUT_MS) || 25000;

/** جلب بسيط بمهلة زمنية وترويسة متصفح معقولة */
async function fetchExternal(url) {
  return fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS),
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; KAPlatform/1.0; +material-preview)' },
  });
}

// ---------------------------------------------------------------------------
// v94 — جلب بايتات المادة الرابطية من مصدرها الخارجي (رقصة Drive كاملة):
// resolve المصدر (Drive/Docs/PDF مباشر) → جلب → حائط HTML → فرصة ثانية
// (drive.usercontent) → تأكيد النموذج → تخزين مؤقت بسقف الحجم.
// منطق واحد مشترك بين /external-file (v47، PDF حصراً) و /protected-file
// (v94، النسخة المحمية — pdf/صورة/فيديو/صوت) — بلا تكرار وبلا انحراف سلوك.
// options.rejectCtypes: رفض مبكر من ترويسة النوع قبل تحميل الجسم (توفير كامل)
// يعيد { ok:true, ctype, buf, total } أو { ok:false, status, payload }.
// ---------------------------------------------------------------------------
async function fetchExternalDeliverable(rawUrl, { rejectCtypes = null } = {}) {
  const driveId = driveFileIdOf(rawUrl);
  const docsExportUrl = driveId ? null : docsExportPdfUrl(rawUrl);
  const directPdfUrl = (driveId || docsExportUrl) ? null : directPdfUrlOf(rawUrl);
  if (!driveId && !docsExportUrl && !directPdfUrl) {
    return { ok: false, status: 415, payload: { notPdf: true, reason: 'no-deliverable' } };
  }
  const deliverable = driveId ? DRIVE_UC_BASE + driveId : (docsExportUrl || directPdfUrl);

  // جلب أول — قد تعيد Drive صفحة تأكيد الفحص الضوئي (HTML) بدل الملف
  let upstream = await fetchExternal(deliverable)
    .catch((e) => { console.error('external fetch failed:', e?.message || e); return null; });
  if (!upstream) return { ok: false, status: 502, payload: { error: 'External source unavailable' } };

  // مصدر رفض الطلب أصلاً (404/403/…) — غير متاح، بغض النظر عن نوع المحتوى
  if (!upstream.ok) {
    console.error('external upstream status:', upstream.status);
    return { ok: false, status: 502, payload: { error: 'External source unavailable' } };
  }

  let ctype = (upstream.headers.get('content-type') || '').toLowerCase();
  if (/text\/html/i.test(ctype)) {
    // رقصة التأكيد: استخراج رابط التنزيل الحقيقي من النموذج ثم إعادة الجلب.
    // صفحة HTML بلا رابط تأكيد = صفحة Drive لأخطاء الوصول أو حائط كوكيز —
    // v49: قبل الاستسلام نجرّب الفرصة الثانية (drive.usercontent بنفس
    // المعرف وconfirm=t) فهي تُسلّم البايتات لكثير من الملفات العامة
    // التي يحجبها uc بحائط HTML — فيصل المزيد من المواد للعارض الداخلي
    let html = await upstream.text().catch(() => '');
    let nextUrl = confirmUrlFromHtml(html);
    if (!nextUrl && driveId) {
      upstream = await fetchExternal(`${DRIVE_UC2_BASE}${driveId}&export=download&confirm=t`)
        .catch((e) => { console.error('external second-chance failed:', e?.message || e); return null; });
      if (!upstream) return { ok: false, status: 502, payload: { error: 'External source unavailable' } };
      if (upstream.ok && !/text\/html/i.test((upstream.headers.get('content-type') || '').toLowerCase())) {
        html = null; nextUrl = null; // الفرصة الثانية سلّمت بايتات — نكمل مسار التسليم العادي
      } else if (upstream.ok) {
        // حتى لو أعاد HTML ثانية — نجرّب رقصة التأكيد عليها كمحاولة أخيرة
        const html2 = await upstream.text().catch(() => '');
        nextUrl = confirmUrlFromHtml(html2);
        if (!nextUrl) return { ok: false, status: 415, payload: { notPdf: true, reason: 'html-interstitial' } };
        upstream = await fetchExternal(nextUrl)
          .catch((e) => { console.error('external confirm fetch failed:', e?.message || e); return null; });
        if (!upstream) return { ok: false, status: 502, payload: { error: 'External source unavailable' } };
      } else {
        console.error('external second-chance status:', upstream.status);
        return { ok: false, status: 502, payload: { error: 'External source unavailable' } };
      }
    } else if (!nextUrl) {
      return { ok: false, status: 415, payload: { notPdf: true, reason: 'html-interstitial' } };
    } else {
      upstream = await fetchExternal(nextUrl)
        .catch((e) => { console.error('external confirm fetch failed:', e?.message || e); return null; });
      if (!upstream) return { ok: false, status: 502, payload: { error: 'External source unavailable' } };
    }
  }

  if (!upstream.ok) {
    console.error('external confirm status:', upstream.status);
    return { ok: false, status: 502, payload: { error: 'External source unavailable' } };
  }

  // رفض مبكر من الترويسة إن طُلب (الوسائط لـ /external-file، والنصوص لـ /protected-file)
  ctype = (upstream.headers.get('content-type') || '').toLowerCase();
  if (rejectCtypes && rejectCtypes.test(ctype)) {
    try { upstream.body?.cancel?.(); } catch { /* ignore */ }
    return { ok: false, status: 415, payload: { notPdf: true, reason: ctype } };
  }

  // سقف الحجم من الترويسة أولاً ثم عدّاد فعلي أثناء التخزين المؤقت
  const capBytes = externalProxyMaxMb * 1024 * 1024;
  const clen = parseInt(upstream.headers.get('content-length') || '0', 10);
  if (clen > capBytes) {
    try { upstream.body?.cancel?.(); } catch { /* ignore */ }
    return { ok: false, status: 413, payload: { error: `External file too large — max ${externalProxyMaxMb} MB` } };
  }

  const chunks = [];
  let total = 0;
  let overflow = false;
  try {
    for await (const chunk of upstream.body) {
      total += chunk.length;
      if (total > capBytes) { overflow = true; break; }
      chunks.push(chunk);
    }
  } catch (e) {
    console.error('external body read failed:', e?.message || e);
    return { ok: false, status: 502, payload: { error: 'External source unavailable' } };
  }
  if (overflow) {
    return { ok: false, status: 413, payload: { error: `External file too large — max ${externalProxyMaxMb} MB` } };
  }

  return { ok: true, ctype, buf: Buffer.concat(chunks), total };
}

router.get('/:materialId/external-file', requireAuth, async (req, res) => {
  try {
    const { courseId, materialId } = req.params;
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const access = await canViewMaterials(req, course);
    if (access.error) return res.status(403).json({ error: access.error });

    const material = await prisma.courseMaterial.findFirst({
      where: { id: materialId, courseId },
    });
    if (!material) return res.status(404).json({ error: 'Material not found' });

    // البروكسي للروابط الخارجية فقط — الملفات المرفوعة لها مسارها (/file)
    if (storageKindOf(material.url) !== 'external') {
      return res.status(400).json({ error: 'Not an external-link material' });
    }

    // v94 — المنطق المشترك (سلوك v47 محفوظ حرفياً): رفض الوسائط مبكراً
    // قبل تحميل الجسم ثم حصر التسليم في PDF الحقيقي فقط
    const fetched = await fetchExternalDeliverable(material.url, { rejectCtypes: /^(video|audio|image)\// });
    if (!fetched.ok) return res.status(fetched.status).json(fetched.payload);

    // الحكم النهائي: بصمة %PDF في البداية أو ترويسة application/pdf
    const looksPdf = fetched.buf.subarray(0, 5).toString('latin1') === '%PDF-'
      || /application\/pdf/i.test(fetched.ctype);
    if (!looksPdf || fetched.total === 0) {
      return res.status(415).json({ notPdf: true, reason: fetched.ctype || 'unknown' });
    }

    const name = (material.fileName || material.titleAr || 'material').replace(/["\\\r\n]/g, '');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(fetched.total));
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(name)}.pdf"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.send(fetched.buf);
  } catch (err) {
    console.error('External file proxy error:', err);
    return res.status(502).json({ error: 'Failed to deliver the external file' });
  }
});

// ---------------------------------------------------------------------------
// v94 — GET /:materialId/protected-file — «النسخة المحمية» عبر الخادم
//
// حين يفعّل الطاقم تشكبوكس «قفل محتوى Drive بنسخ محمية» على المقرر:
//   - formatMaterial يقنّع الرابط الخام عن غير الطاقم (url=null + isProtected)
//   - والطالب يقرأ المحتوى من هذا المسار فقط: بايتات الملف تُسقَّق من
//     نفس الأصل عبر الخادم (بلا أي إحالة إلى المصدر وبلا رابط خام)
//   - يقبل PDF/صورة/فيديو/صوت — وما عداها (أرشيف/ملف تنفيذي…) 415
//     فيعرض العميل بطاقة «العرض المحمي غير متاح لهذا النوع» بلا أي رابط
//   - التسليم inline بلا attachment وبلا تخزين مؤقت عام (private, no-store)
// حق الوصول: نفس قواعد المعاينة /file (المسجَّل يعاين حتى لو التحميل مغلق)
// والطاقم يتجاوز القفل دائماً (يحتاج التحقق مما يراه طلابه).
// ---------------------------------------------------------------------------
router.get('/:materialId/protected-file', requireAuth, async (req, res) => {
  try {
    const { courseId, materialId } = req.params;
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const access = await canViewMaterials(req, course);
    if (access.error) return res.status(403).json({ error: access.error });

    const material = await prisma.courseMaterial.findFirst({
      where: { id: materialId, courseId },
    });
    if (!material) return res.status(404).json({ error: 'Material not found' });

    if (storageKindOf(material.url) !== 'external') {
      return res.status(400).json({ error: 'Not an external-link material' });
    }
    // هذا المسار لخدمة «النسخة المحمية» — الطاقم يتجاوز، والطالب فقط والقفل مفعّل
    if (!access.staff && !course.protectContent) {
      return res.status(400).json({ error: 'Content protection is not enabled for this course' });
    }

    const fetched = await fetchExternalDeliverable(material.url, { rejectCtypes: /^text\// });
    if (!fetched.ok) return res.status(fetched.status).json(fetched.payload);

    // الحكم النهائي على النوع: بصمة %PDF تتقدم على الترويسة، وما عدا
    // pdf/image/video/audio يُرفض — بطاقة محمية للطالب بلا أي محتوى
    let ctype = fetched.ctype || 'application/octet-stream';
    const looksPdf = fetched.buf.subarray(0, 5).toString('latin1') === '%PDF-'
      || /application\/pdf/i.test(ctype);
    if (looksPdf) {
      ctype = 'application/pdf';
    } else if (!/^(image|video|audio)\//.test(ctype) || fetched.total === 0) {
      return res.status(415).json({ notProtected: true, reason: ctype || 'unknown' });
    }

    const name = (material.fileName || material.titleAr || 'material').replace(/["\\\r\n]/g, '');
    res.setHeader('Content-Type', ctype);
    res.setHeader('Content-Length', String(fetched.total));
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(name)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(fetched.buf);
  } catch (err) {
    console.error('Protected file proxy error:', err);
    return res.status(502).json({ error: 'Failed to deliver the protected file' });
  }
});

/**
 * PATCH /api/courses/:courseId/materials/:materialId
 * تعديل بيانات وصفية و/أو مفتاح التحميل — دون إعادة رفع.
 */
router.patch('/:materialId', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm('teach_courses/lessons_media', 'manage_courses/lessons_media'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { courseId, materialId } = req.params;
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'You cannot manage this course content' });
    }

    const material = await prisma.courseMaterial.findFirst({
      where: { id: materialId, courseId },
    });
    if (!material) return res.status(404).json({ error: 'Material not found' });

    const { titleAr, titleEn, descAr, descEn, canDownload, lessonId, lessonIds } = req.body;
    const data = {};
    if (typeof titleAr === 'string' && titleAr.trim()) data.titleAr = titleAr.trim().slice(0, 200);
    if (typeof titleEn === 'string') data.titleEn = titleEn.trim().slice(0, 200) || null;
    if (typeof descAr === 'string') data.descAr = descAr.trim() || null;
    if (typeof descEn === 'string') data.descEn = descEn.trim() || null;
    if (typeof canDownload === 'boolean') data.canDownload = canDownload;

    // b16 — استثناءات غلق التحميل: مصفوفة معرفات طلاب مسجلين في هذا المقرر
    // ([] أو null = مسح الاستثناءات). التحقق يمنع إدراج غير المسجلين.
    if ('downloadAllowList' in req.body) {
      const parsed = parseAllowList(req.body.downloadAllowList);
      if (parsed === null) {
        return res.status(400).json({
          error: `downloadAllowList must be an array of at most ${downloadAllowListMax} student ids`,
        });
      }
      if (parsed.length > 0) {
        const enrolled = await prisma.enrollment.findMany({
          where: { courseId, studentId: { in: parsed }, removedAt: null }, // v87 — قائمة التنزيل للقُمّلاء المسجلين فقط
          select: { studentId: true },
        });
        const enrolledSet = new Set(enrolled.map(e => e.studentId));
        const unknown = parsed.filter(id => !enrolledSet.has(id));
        if (unknown.length > 0) {
          return res.status(400).json({
            error: 'downloadAllowList contains student(s) not enrolled in this course',
            notEnrolled: unknown,
          });
        }
        data.downloadAllowList = JSON.stringify(parsed);
      } else {
        data.downloadAllowList = null;
      }
    }
    if ('lessonIds' in req.body) {
      // v4.6 — تعديل قائمة الدروس المغطاة (درس واحد على الأقل)
      const parsed = parseLessonIds(lessonIds);
      if (!parsed || parsed.length === 0) {
        return res.status(400).json({ error: 'Material must cover at least one lesson — lessonIds must be a non-empty array' });
      }
      const valid = await validateLessonIds(courseId, parsed);
      if (!valid) return res.status(400).json({ error: 'One or more lessons do not belong to this course' });
      data.lessonIds = JSON.stringify(valid);
      data.lessonId = valid[0];
    } else if ('lessonId' in req.body) {
      // توافق مع العملاء الأقدم: lessonId مفرد
      if (lessonId) {
        const lesson = await prisma.lesson.findFirst({
          where: { id: lessonId, courseId },
          select: { id: true },
        });
        if (!lesson) return res.status(400).json({ error: 'Lesson does not belong to this course' });
        data.lessonId = lessonId;
        data.lessonIds = JSON.stringify([lessonId]);
      } else {
        data.lessonId = null;
        data.lessonIds = '[]';
      }
    }

    const updated = await prisma.courseMaterial.update({
      where: { id: material.id },
      data,
      include: MATERIAL_INCLUDE,
    });
    const lessonMap = await lessonMapFor(courseId, storedLessonIds(updated));
    return res.json({ material: formatMaterial(updated, 'ar', lessonMap, { staff: true, userId: req.user.id }) });
  } catch (err) {
    console.error('Update material error:', err);
    return res.status(500).json({ error: 'Failed to update material' });
  }
});

// ---------------------------------------------------------------------------
// b14 — ترجمة الفيديو
// ---------------------------------------------------------------------------

/**
 * GET /api/courses/:courseId/materials/:materialId/subtitle
 * بث الترجمة (WebVTT) — يقرأها <track> في مشغل الـ Sidebar مباشرة.
 * نفس صلاحيات /file: الطاقم + الطلاب المسجلون (المعاينة متاحة حتى لو
 * كان التحميل مغلقاً — الترجمة جزء من العرض لا من التحميل).
 * المصدر قاعدة البيانات نفسها → نفس الأصل (same-origin) بلا CORS
 * وبلا روابط موقعة — أضمن مسار ممكن لعنصر <track>.
 */
router.get('/:materialId/subtitle', requireAuth, async (req, res) => {
  try {
    const { courseId, materialId } = req.params;
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const access = await canViewMaterials(req, course);
    if (access.error) return res.status(403).json({ error: access.error });

    const material = await prisma.courseMaterial.findFirst({
      where: { id: materialId, courseId },
      select: { subtitleText: true },
    });
    if (!material) return res.status(404).json({ error: 'Material not found' });
    if (!material.subtitleText) return res.status(404).json({ error: 'No subtitle attached to this material' });

    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'private, max-age=30');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(material.subtitleText);
  } catch (err) {
    console.error('Get subtitle error:', err);
    return res.status(500).json({ error: 'Failed to load subtitle' });
  }
});

/**
 * PUT /api/courses/:courseId/materials/:materialId/subtitle
 * إرفاق/استبدال/إزالة ترجمة مادة قائمة (فيدوهات مرفوعة سابقاً —
 * بلا حاجة لإعادة رفع الملف نفسه).
 *   - { subtitleVtt: "WEBVTT…" } أو نص SRT يُحوّل خادمياً
 *   - { subtitleVtt: null } أو { remove: true } → إزالة الترجمة
 * الطاقم فقط.
 */
router.put('/:materialId/subtitle', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm('teach_courses/lessons_media', 'manage_courses/lessons_media'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { courseId, materialId } = req.params;
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'You cannot manage this course content' });
    }

    const material = await prisma.courseMaterial.findFirst({
      where: { id: materialId, courseId },
      select: { id: true },
    });
    if (!material) return res.status(404).json({ error: 'Material not found' });

    const wantsRemove = req.body?.remove === true || req.body?.subtitleVtt == null;
    if (wantsRemove) {
      const updated = await prisma.courseMaterial.update({
        where: { id: materialId },
        data: { subtitleText: null },
        include: MATERIAL_INCLUDE,
      });
      return res.json({ material: formatMaterial(updated, 'ar', null, { staff: true, userId: req.user.id }) });
    }

    const sub = normalizeSubtitleVtt(req.body?.subtitleVtt);
    if (!sub.ok) return res.status(400).json({ error: sub.error });
    if (!sub.vtt) return res.status(400).json({ error: 'subtitleVtt (SRT/VTT text) is required' });

    const updated = await prisma.courseMaterial.update({
      where: { id: materialId },
      data: { subtitleText: sub.vtt },
      include: MATERIAL_INCLUDE,
    });
    return res.json({ material: formatMaterial(updated, 'ar', null, { staff: true, userId: req.user.id }) });
  } catch (err) {
    console.error('Set subtitle error:', err);
    return res.status(500).json({ error: 'Failed to save subtitle' });
  }
});

/**
 * DELETE /api/courses/:courseId/materials/:materialId
 * الطاقم فقط. يحذف السجل دائماً، والملف المحلي إن وُجد،
 * ومورد Cloudinary إن أمكن (best-effort).
 */
router.delete('/:materialId', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), requireStaffPerm('teach_courses/lessons_media', 'manage_courses/lessons_media'), async (req, res) => { // v97 — بالفرعيات
  try {
    const { courseId, materialId } = req.params;
    const course = await loadCourse(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'You cannot manage this course content' });
    }

    const material = await prisma.courseMaterial.findFirst({
      where: { id: materialId, courseId },
    });
    if (!material) return res.status(404).json({ error: 'Material not found' });

    await prisma.courseMaterial.delete({ where: { id: material.id } });

    if (!/^https?:\/\//.test(material.url || '')) {
      // ملف محلي: نحذفه من القرص (basename يمنع تجاوز المسار)
      const filePath = path.join(getUploadRoot(), path.basename(material.url || ''));
      try { fs.unlinkSync(filePath); } catch { /* الملف قد يكون حُذف مسبقاً */ }
    } else {
      // مورد سحابي: محاولة حذف منهجة (best-effort) — لا نفشل العملية عند الخطأ
      try {
        const match = material.url.match(/\/upload\/(?:v\d+\/)?(.+)\.([a-zA-Z0-9]+)$/);
        if (match && process.env.CLOUDINARY_API_SECRET) {
          const { v2: cloudinary } = await import('cloudinary');
          await cloudinary.uploader.destroy(decodeURIComponent(match[1]), { resource_type: 'auto' });
        }
      } catch (e) {
        console.error('Cloudinary destroy failed (non-fatal):', e?.message || e);
      }
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error('Delete material error:', err);
    return res.status(500).json({ error: 'Failed to delete material' });
  }
});

export default router;
