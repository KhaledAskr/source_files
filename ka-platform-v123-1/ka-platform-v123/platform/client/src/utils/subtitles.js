/**
 * b14 — أدوات ملفات الترجمة العربية للفيديو
 *
 * المنصة كانت تقبل الفيديو فقط؛ الآن يمكن إرفاق ملف ترجمة
 * (.srt أو .vtt) مع الفيديو فيُخزن نصاً على الخادم ويُبث بـ
 * text/vtt لعنصر <track> في مشغل الـ Sidebar.
 *
 * SRT وVTT يتشابهان تقريباً — الفروق الثلاثة:
 *   1) VTT يبدأ بترويسة WEBVTT
 *   2) الفواصل الزمنية تستخدم نقطة 00:00:01.000 بدل فاصلة 00:00:01,000
 *   3) ترقيم المقاطع في SRT (سطر رقمي مستقل) يُحذف في VTT نظيفاً
 */

/** هل الاسم امتداده ملف ترجمة مقبول؟ */
export function isSubtitleFileName(name) {
  return /\.(srt|vtt)$/i.test(String(name || ''));
}

/** تحويل SRT → WebVTT. ملف VTT أصلي يمر كما هو (بعد التقليم). */
export function srtToVtt(input) {
  let t = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^\s*WEBVTT/.test(t)) return t.trim();
  t = t.replace(/^\s*\d+\s*$/gm, '');               // سطور ترقيم المقاطع
  t = t.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2'); // الفاصلة → نقطة
  return `WEBVTT\n\n${t.trim()}`;
}

/** قراءة ملف ترجمة من <input type=file> وتحويله لنص WebVTT جاهز للتخزين */
export function readSubtitleFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error('no-file'));
    if (!isSubtitleFileName(file.name)) {
      return reject(new Error('invalid-type'));
    }
    if (file.size > 1024 * 1024) {
      return reject(new Error('too-large'));
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || '');
        if (!text.trim()) return reject(new Error('empty'));
        resolve(srtToVtt(text));
      } catch (e) { reject(e); }
    };
    reader.onerror = () => reject(new Error('read-failed'));
    reader.readAsText(file, 'utf-8');
  });
}
