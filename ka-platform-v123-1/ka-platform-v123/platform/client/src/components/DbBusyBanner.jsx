import { useEffect, useState } from 'react';
import { useLang } from '../contexts/LangContext';

/**
 * v63 — لافتة عالمية لانشغال قاعدة البيانات
 * ---------------------------------------------------------------------------
 * تشخيص حي: قاعدة بطيئة تعطي 500/503 متفرقة أثناء ذروة التصفح، والشاشات
 * كانت تعرض الرسالة الإنجليزية الخام من الخادم («Temporary database issue…»)
 * — رسالة لا يفهمها الطالب ولا المعلم.
 * العلاج: lib/api.js يعيد محاولة الطلبات تلقائياً (مرتان) وعند استنفادها
 * يطلق حدث ka:dbbusy فتظهر هذه اللافتة الثابتة بلغة الواجهة، وعند أول
 * نجاح بعدها (ka:dbok) تختفي تلقائياً. زر «إعادة المحاولة» يعيد تحميل
 * بيانات الشاشة الحالية بأمان (location.reload يفقد التبويب النشط لدى
 * بعض الشاشات — لذا الزر اختياري والتلقائي يكفي غالباً).
 */
export default function DbBusyBanner() {
  const { lang } = useLang();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onBusy = () => setBusy(true);
    const onOk = () => setBusy(false);
    window.addEventListener('ka:dbbusy', onBusy);
    window.addEventListener('ka:dbok', onOk);
    return () => {
      window.removeEventListener('ka:dbbusy', onBusy);
      window.removeEventListener('ka:dbok', onOk);
    };
  }, []);

  if (!busy) return null;

  const ar = lang !== 'en';
  return (
    <div
      role="alert"
      className="fixed top-0 inset-x-0 z-[9999] bg-amber-500/95 text-white shadow-lg"
      style={{ direction: ar ? 'rtl' : 'ltr' }}
    >
      <div className="max-w-6xl mx-auto px-4 py-2 flex items-center gap-3 text-sm font-bold">
        <i className="fas fa-database fa-spin" />
        <span className="flex-1">
          {ar
            ? 'قاعدة البيانات مشغولة حالياً — نعيد المحاولة تلقائياً، وأغلب البيانات تُخدم من الذاكرة المؤقتة. إن استمرت الرسالة أكثر من دقيقة فالخدمة تمر بضغط كبير.'
            : 'The database is busy right now — retrying automatically. Most data is served from cache. If this stays longer than a minute, the service is under heavy load.'}
        </span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="px-3 py-1 rounded-lg bg-white/20 hover:bg-white/30 transition text-xs font-bold whitespace-nowrap"
        >
          {ar ? 'إعادة تحميل الصفحة' : 'Reload page'}
        </button>
      </div>
    </div>
  );
}
