/**
 * v48/v49 — توحيد طريقة العرض في كل المقررات: ملفات Office المرفوعة
 * (Word / Excel / PowerPoint) تُعرض بعارض Microsoft Office Online المضمّن
 * داخل المنصة بشريط أدوات Office الكامل.
 *
 * v49 — بلاغ المالك: «أزلتَ الميزة التي كانت في الوراثة الجزيئية (شريط
 * أدوات يشبه Office لعرض PPTX) وكل المقررات صارت بلا شريط». الجذر: v48
 * استخدمت وضع التضمين embed.aspx وهو وضع «بلا شريط أدوات» إطلاقاً
 * (المحتوى وحده) — الصحيح view.aspx: العارض المكتبي الكامل بشريط
 * أدوات Office الحقيقي (الرئيسية/إدراج/عرض + الأول ← السابق ← «شريحة
 * X من Y» ← التالي ← الأخير + البحث + الطباعة + التنزيل) — وهو نفس
 * الشريط الذي رآه المالك في معاينات Drive لملفات PowerPoint.
 *
 * القيد المعروف (مقصود وشفاف): عارض Microsoft يجلب الملف بنفسه من رابط
 * عام قابل للوصول — لذا تُعرض به الملفات السحابية فقط (روابط Cloudinary
 * الموقّعة تصلح لأن التوقيع جزء من الرابط نفسه). أما الملفات المضمّنة في
 * قاعدة البيانات (بلا رابط عام) فتبقى ببطاقة «تحميل الملف» — والسلوك
 * يُقرر لكل مادة على حدة آلياً دون أي إعداد من المعلم.
 */

/** امتدادات Office القابلة للعرض بعارض Microsoft → فئة الأيقونة */
const OFFICE_EXT_KIND = {
  ppt: 'slides',
  pptx: 'slides',
  pps: 'slides',
  ppsx: 'slides',
  doc: 'word',
  docx: 'word',
  xls: 'excel',
  xlsx: 'excel',
};

/** بادئات MIME الخاصة بـ Office → فئة الأيقونة (بترتيب الأدق أولاً) */
const OFFICE_MIME_KIND = [
  ['application/vnd.openxmlformats-officedocument.presentationml', 'slides'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml', 'excel'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml', 'word'],
  ['application/vnd.ms-powerpoint', 'slides'],
  ['application/vnd.ms-excel', 'excel'],
  ['application/msword', 'word'],
];

/**
 * تصنيف مادة ملف إلى فئة Office قابلة للعرض بعارض Microsoft، أو null.
 * يعتمد الامتداد أولاً (الأدق) ثم نوع MIME — ويستبعد صراحةً ما لا يعرضه
 * العارض (pdf/صور/فيديو/نصوص عادية/csv/odt…).
 */
export function officeKindOf(material) {
  if (!material) return null;
  const rawName = material.fileName || material.originalName || '';
  const ext = String(rawName).includes('.')
    ? String(rawName).split('.').pop().toLowerCase()
    : '';
  if (ext === 'pdf' || ext === 'csv' || ext === 'txt' || ext === 'rtf' || ext === 'odt' || ext === 'ods' || ext === 'odp') {
    return null;
  }
  if (OFFICE_EXT_KIND[ext]) return OFFICE_EXT_KIND[ext];
  const mime = String(material.mimeType || '').toLowerCase();
  if (mime) {
    for (const [prefix, kind] of OFFICE_MIME_KIND) {
      if (mime === prefix || mime.startsWith(`${prefix}.`)) return kind;
    }
  }
  return null;
}

/**
 * رابط عارض Microsoft Office Online الكامل (view.aspx) لرابط ملف عام.
 * v49: view.aspx وليس embed.aspx — view.aspx هو العارض المكتبي بشريط
 * أدوات Office الكامل (التنقل بين الصفحات/الشرائح + البحث + الطباعة)،
 * بينما embed.aspx وضع تضمين بلا شريط — كان سبب بلاغ «اختفاء الشريط».
 * يعيد null لأي شيء ليس رابط http/https مطلق — العارض يتطلب رابطاً
 * عاماً يجلب بنفسه (روابط Cloudinary الموقّعة تصلح لأن التوقيع في الرابط).
 */
export function officeEmbedUrlOf(publicUrl) {
  const u = String(publicUrl || '').trim();
  if (!/^https?:\/\//i.test(u)) return null;
  return `https://view.officeapps.live.com/op/view.aspx?src=${encodeURIComponent(u)}`;
}
