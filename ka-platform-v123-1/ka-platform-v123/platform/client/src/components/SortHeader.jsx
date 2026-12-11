/**
 * v81 — ترويسة جدول قابلة للنقر لإعادة ترتيب الطلبة
 * ============================================================
 * طلب المالك: إمكانية إعادة ترتيب الطلبة من الهيدر في شاشة الطلاب —
 * بالاسم، البريد، تاريخ التسجيل، التقدم العلمي، تقييم المنصة، عدد
 * المقررات (حسب أعمدة كل جدول) وهكذا.
 *
 * السلوك: نقرة أولى = تصاعدي، نقرة ثانية = تنازلي، نقرة ثالثة =
 * رجوع للترتيب الأصلي القادم من الخادم. عمود فرز واحد لكل جدول،
 * والقيم المفقودة (بلا تاريخ / بلا تقييم) تظل في الآخر صعوداً
 * وهبوطاً، وتعادل القيم يحفظ الترتيب النسبي للخادم (Array.sort
 * مستقر في ES2019+ فلا يحتاج مفتاح تعادل).
 *
 * المستخدم في: StudentsScreen (دليل الطلاب المستقل)، وStudentsManager
 * (طلاب المقرر المفتوح + حسابات كل الطلبة) — بلا أي تغيير خادمي:
 * الفرز محلي على القائمة الجلبة أصلاً في نطاق الدور.
 */

import { useLang } from '../contexts/LangContext'; // v81 — لغة المقارنة النصية وتلميحات الفرز

// مقارنة أساسية: الأرقام رقمياً، والنصوص بمقارنة لغوية بحسب لغة الواجهة
// (locale «ar» يعطي الترتيب الأبجدي العربي الصحيح للأسماء)
function cmpCore(a, b, lang) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), lang === 'ar' ? 'ar' : 'en', {
    sensitivity: 'base',
    numeric: true,
  });
}

/**
 * ترتيب مستقر لقائمة بعد البحث — يعيد نسخة مرتبة ولا يعدل الأصل.
 * sort = { key, dir } — وعند key فارغ يعيد القائمة كما هي (ترتيب الخادم).
 * getVal(item, key) تُعيد قيمة المقارنة: رقم أو نص أو null للفارغ
 * (التواريخ تمر كطابع زمني رقمي، والقيمة غير الصالحة كـ null).
 */
export function applySort(list, sort, getVal, lang) {
  if (!sort || !sort.key) return list;
  const mul = sort.dir === 'desc' ? -1 : 1;
  return [...list].sort((x, y) => {
    const a = getVal(x, sort.key);
    const b = getVal(y, sort.key);
    const empty = (v) => v === null || v === undefined || v === '';
    if (empty(a) && empty(b)) return 0;
    if (empty(a)) return 1; // القيم المفقودة في الآخر في الاتجاهين معاً
    if (empty(b)) return -1;
    const c = cmpCore(a, b, lang);
    return c === 0 ? 0 : c * mul; // التعادل يحفظ ترتيب الخادم (sort مستقر)
  });
}

/** دورة نقر الترويسة: تصاعدي ← تنازلي ← رجوع للترتيب الأصلي */
export function nextSort(prev, colKey) {
  if (!prev || prev.key !== colKey) return { key: colKey, dir: 'asc' };
  if (prev.dir === 'asc') return { key: colKey, dir: 'desc' };
  return { key: null, dir: null };
}

/**
 * خلية <th> قابلة للنقر مع سهم الاتجاه — label جاهز من المستدعي،
 * وclassName إضافي يمر عبره (مثل hidden md:table-cell لأعمدة الجوال).
 */
export default function SortHeader({ label, colKey, sort, onSort, className = '' }) {
  const { lang } = useLang();
  const active = !!(sort && sort.key === colKey && sort.dir);
  const dir = active ? sort.dir : null;
  const title = active
    ? (lang === 'ar'
      ? (dir === 'asc'
        ? 'مرتّب تصاعدياً — اضغط للترتيب التنازلي'
        : 'مرتّب تنازلياً — اضغط للرجوع للترتيب الأصلي')
      : (dir === 'asc'
        ? 'Sorted ascending — click for descending'
        : 'Sorted descending — click to restore default order'))
    : (lang === 'ar' ? 'اضغط لإعادة ترتيب الطلبة بهذا العمود' : 'Click to sort students by this column');
  return (
    <th
      className={`sortable-th cursor-pointer select-none whitespace-nowrap ${className}`}
      onClick={() => onSort(colKey)}
      title={title}
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      <span className="inline-flex items-center gap-1.5">
        {label}
        <i
          className={`fas ${active ? (dir === 'asc' ? 'fa-arrow-up text-pri' : 'fa-arrow-down text-pri') : 'fa-sort sort-arrow-idle'}`}
          aria-hidden="true"
        />
      </span>
    </th>
  );
}
