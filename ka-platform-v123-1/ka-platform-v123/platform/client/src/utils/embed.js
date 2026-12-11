/**
 * v30 — الروابط الخارجية: عرض المحتوى من مكانه الأصلي بلا تخزين على خوادمنا.
 *
 * الفكرة: المحتوى العلمي (فيديو الدرس / مواد المقرر) قد يكون رابطاً لمكان
 * تخزين خارجي مجاني — Google Drive أو YouTube مثلاً — بدل رفع الملف إلى
 * Vercel/Cloudinary. هذه الأداة تحوّل الرابط إلى صيغة قابلة للعرض داخل
 * المنصة (embed) أو تقرر أنه رابط يُفتح في نافذة جديدة.
 *
 *   youtube → iframe (youtube.com/embed/ID)
 *   drive   → iframe (drive.google.com/file/d/ID/preview)
 *   video   → <video> ملف مباشر (mp4/webm/…) إن كان الرابط ملفاً مباشراً
 *   pdf     → v55 ملف PDF مباشر (Supabase/Archive/jsDelivr/أي CDN) — يمر
 *             عبر بروكسي الخادم إلى العارض الداخلي PdfPager (v47)
 *   link    → بطاقة «فتح الرابط» لغير القابل للتضمين (Zoom/Teams/أي موقع)
 */

/** أنماط YouTube القابلة للاستخراج: watch?v= / youtu.be/ / shorts/ / embed/ / live/ */
const YT_PATTERNS = [
  /(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/|youtube\.com\/shorts\/|youtube\.com\/embed\/|youtube\.com\/live\/)([\w-]{6,20})/i,
];

/** Google Drive ملف: drive.google.com/file/d/FILE_ID/… (أو open?id= و uc?id=) */
const DRIVE_FILE = /drive\.google\.com\/file\/d\/([\w-]{10,})/i;
const DRIVE_UC = /drive\.google\.com\/(?:open|uc)\?(?:.*&)?id=([\w-]{10,})/i;

/** امتدادات الفيديو المباشر التي يعرفها <video> */
const DIRECT_VIDEO = /\.(mp4|webm|mov|m4v|ogv|ogg)(\?|#|$)/i;

/** v55 — ملف PDF مباشر: الامتداد في نهاية المسار (قبل ? أو #) —
 *  يغطي Supabase Storage وInternet Archive وjsDelivr وأي CDN يقدم
 *  الملف بامتداده. يُفحص على المسار فقط حتى لا يخدعنا ?v=x.pdf في روابط الصفحات */
const DIRECT_PDF = /\.pdf$/i;

/**
 * تصنيف رابط خارجي → { kind, src? }
 *   kind: 'youtube' | 'drive' | 'video' | 'pdf' | 'link'
 *   src : رابط التضمين للـ iframe (youtube/drive فقط)
 */
export function embedOf(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return { kind: 'link', src: null };

  for (const re of YT_PATTERNS) {
    const m = url.match(re);
    if (m) return { kind: 'youtube', src: `https://www.youtube.com/embed/${m[1]}?rel=0` };
  }

  const df = url.match(DRIVE_FILE);
  if (df) return { kind: 'drive', src: `https://drive.google.com/file/d/${df[1]}/preview` };
  const du = url.match(DRIVE_UC);
  if (du) return { kind: 'drive', src: `https://drive.google.com/file/d/${du[1]}/preview` };

  if (DIRECT_VIDEO.test(url)) return { kind: 'video', src: url };

  // v55 — PDF مباشر (Supabase/Archive/jsDelivr/…) — يُعرض بالعارض الداخلي
  // عبر بروكسي الخادم في MaterialViewer، وإن فشل فـ iframe أصلي
  if (DIRECT_PDF.test(url.split(/[?#]/)[0])) return { kind: 'pdf', src: url };

  // docs.google.com (مستند/عرض/جدول منشور للعموم) — تضمين معقول عبر /preview
  if (/docs\.google\.com\/(document|presentation|spreadsheets)\/.+\/(pub|edit)/i.test(url)) {
    const pub = url.replace(/\/(edit|view|mobilebasic).*$/i, '/preview');
    return { kind: 'drive', src: pub };
  }

  return { kind: 'link', src: url };
}

/** أيقونة Font Awesome لمنصة بث خارجية (zoom/teams/youtube/meet/facebook/discord/other) */
export function platformIcon(platform) {
  switch (String(platform || '').toLowerCase()) {
    case 'zoom': return 'fas fa-video';
    case 'teams': return 'fab fa-microsoft';
    case 'youtube': return 'fab fa-youtube';
    case 'meet': return 'fab fa-google';
    case 'facebook': return 'fab fa-facebook';
    case 'discord': return 'fab fa-discord';
    default: return 'fas fa-link';
  }
}

/** اسم المنصة المعروض (عربي/إنجليزي) */
export function platformName(platform, lang = 'ar') {
  const names = {
    zoom: { ar: 'Zoom', en: 'Zoom' },
    teams: { ar: 'Microsoft Teams', en: 'Microsoft Teams' },
    youtube: { ar: 'YouTube', en: 'YouTube' },
    meet: { ar: 'Google Meet', en: 'Google Meet' },
    facebook: { ar: 'Facebook', en: 'Facebook' },
    discord: { ar: 'Discord', en: 'Discord' },
    other: { ar: 'منصة خارجية', en: 'External platform' },
  };
  const n = names[String(platform || '').toLowerCase()] || names.other;
  return n[lang] || n.en;
}

/** اكتشاف المنصة من الرابط — نسخة العميل المطابقة لمنطق الخادم (live.js) */
export function detectPlatformOf(url) {
  const u = String(url || '').toLowerCase();
  if (/zoom\.us|(^|\.)zoom\.com/.test(u)) return 'zoom';
  if (/teams\.microsoft\.com|teams\.live\.com/.test(u)) return 'teams';
  if (/youtube\.com|youtu\.be/.test(u)) return 'youtube';
  if (/meet\.google\.com/.test(u)) return 'meet';
  if (/facebook\.com|fb\.me/.test(u)) return 'facebook';
  if (/discord\.com|discord\.gg/.test(u)) return 'discord';
  return 'other';
}

/** فئة أيقونة مادة رابطية (مطابقة لمنطق الخادم linkCategoryFor) */
export function linkCategoryOf(url) {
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
