/**
 * v66 — مساعدات عرض ثنائية اللغة آمنة (بلا JSX — قابلة لفحص الوحدات مباشرة بـ node)
 *
 * علاج انهيار شاشة «جميع نتائج الاختبارات» للأدمن:
 *   Unexpected UI error — Cannot read properties of undefined (reading 'en')
 *
 * السبب الجذري: نقطة /api/users ترجع صفوفاً خامدة (nameAr/nameEn) بلا كائن
 * name المجمّع، بينما كانت شاشة النتائج تقرأ t.name[lang] مباشرة — فانهارت
 * عند أول معلم في القائمة (reading 'en' بواجهة إنجليزية / 'ar' بعربية).
 *
 * القاعدة هنا: أي عرض لقيمة ثنائية اللغة مصدرها خادم أو صف مستخدم يمرّ عبر
 * هذين المساعدين — لا ينهار مهما كان الشكل (كائن/نص/خامد/ناقص/null).
 */

/**
 * اسم مستخدم آمن للعرض — يقبل الشكلين:
 *  - الصف الخام من /api/users: { nameAr, nameEn, username, ... }
 *  - الكائن المجمّع من مسارات المحاولات: { name: { ar, en }, username, ... }
 * @param {object|null|undefined} row صف المستخدم بأي شكل
 * @param {'ar'|'en'} lang لغة الواجهة الحالية
 * @returns {string} الاسم الجاهز للعرض — لا يعيد undefined أبداً
 */
export function userName(row, lang = 'ar') {
  if (!row || typeof row !== 'object') return '—';
  const username = typeof row.username === 'string' && row.username.trim() ? row.username.trim() : null;
  // الشكل المجمّع { name: { ar, en } } — من مسارات الاختبارات/المحاولات
  const nameObj = row.name && typeof row.name === 'object' ? row.name : null;
  if (nameObj) {
    const picked = lang === 'ar' ? nameObj.ar : (nameObj.en || nameObj.ar);
    return (typeof picked === 'string' && picked.trim()) || nameObj.ar || nameObj.en || username || '—';
  }
  // الشكل الخام { nameAr, nameEn } — من /api/users
  const nameAr = typeof row.nameAr === 'string' ? row.nameAr.trim() : '';
  const nameEn = typeof row.nameEn === 'string' ? row.nameEn.trim() : '';
  const ar = nameAr || username || '—';
  if (lang === 'ar') return ar;
  return nameEn || ar;
}

/**
 * نص ثنائي اللغة آمن — يقبل { ar, en } أو نصاً خاماً أو null/undefined.
 * @param {{ar?:string,en?:string}|string|null|undefined} value القيمة بأي شكل
 * @param {'ar'|'en'} lang لغة الواجهة الحالية
 * @param {string} [fallback='—'] ما يُعرض عند غياب كل شيء
 * @returns {string} النص الجاهز للعرض — لا يعيد undefined أبداً
 */
export function biText(value, lang = 'ar', fallback = '—') {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') return value.trim() ? value : fallback;
  if (typeof value !== 'object') return fallback;
  const picked = lang === 'ar' ? value.ar : (value.en || value.ar);
  if (typeof picked === 'string' && picked.trim()) return picked;
  if (typeof value.ar === 'string' && value.ar.trim()) return value.ar;
  if (typeof value.en === 'string' && value.en.trim()) return value.en;
  return fallback;
}
