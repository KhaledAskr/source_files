import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useLang } from '../contexts/LangContext';
// b18 — جسم العرض (منطق التسليم b11/b12 + الترجمة b14/b15) استُخرج إلى
// MaterialViewer ليستخدمه مشغّل المقرر في اللوحة الرئيسية والدرج معاً —
// تنفيذ تسليم واحد. هذا الملف يحتفظ بصدَفة الدرج b13 كما هي:
// Portal إلى body + انزلاق من جهة نهاية القراءة + رأس بالاسم والتحميل.
import MaterialViewer, { CATEGORY_META, formatBytes } from './MaterialViewer';

/**
 * b13 — المعاينة الجانبية (Sidebar) بدل المودال/الصفحة الجديدة:
 * درج ينزلق من جهة نهاية القراءة (يسار في RTL) ويبقي المحتوى خلفه مرئياً،
 * ويعرض كل أنواع الملفات: صورة/فيديو (تشغيل داخلي)/صوت/PDF مباشرة،
 * وبطاقة «التسليم محجوب» (b12) عند قيد Cloudinary، ولوحة بيانات + تحميل
 * للأنواع التي لا يعرضها المتصفح (Word/Excel/PPT/ZIP).
 */

export default function PreviewSidebar({ material, course, onClose, onDownload, showCheckButton = false }) {
  const { lang, t } = useLang();

  // ---- Esc يغلق + قفل تمرير الخلفية أثناء الفتح (سلوك b13 كما هو) ----
  useEffect(() => {
    if (!material) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose, material]);

  if (!material) return null;

  const cat = CATEGORY_META[material.category] || CATEGORY_META.other;
  // b16 — الحق الفعلي بالتحميل: الخادم يحسب canIDownload (طاقم/مفتاح مفتوح/
  // مدرج في استثناءات الغلق) — نستخدمه إن وُجد مع سلوك التوافق القديم
  const canDownloadHere = !!onDownload && (
    typeof material.canIDownload === 'boolean'
      ? material.canIDownload
      : material.canDownload !== false
  );

  const isRtl = lang === 'ar';
  const slideAnim = isRtl ? 'psb-slide-rtl' : 'psb-slide-ltr';

  // b13 — Portal إلى body: بعض أسلاف الصفحة تحمل transform فيخضع fixed لها
  // (قِسنا top=-318) — الPortal يثبّت الدرج على إطار النافذة الحقيقي
  return createPortal(
    <div
      className="fixed inset-0 z-50"
      style={{ background: 'rgba(15,23,42,0.55)', animation: 'psb-fade .2s ease-out' }}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <style>{`
        @keyframes psb-fade { from { opacity: 0; } to { opacity: 1; } }
        @keyframes psb-slide-rtl { from { transform: translateX(-100%); } to { transform: translateX(0); } }
        @keyframes psb-slide-ltr { from { transform: translateX(100%); } to { transform: translateX(0); } }
      `}</style>

      {/* لوح الدرج — ينزلق من جهة النهاية (يسار في RTL / يمين في LTR) */}
      <div
        className="absolute top-0 bottom-0 bg-white shadow-2xl flex flex-col"
        style={{
          [isRtl ? 'left' : 'right']: 0,
          width: 'min(760px, 96vw)',
          animation: `${slideAnim} .28s cubic-bezier(0.22, 1, 0.36, 1)`,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* رأس الدرج: أيقونة النوع + الاسم + الحجم + تحميل + إغلاق */}
        <div className="flex items-center gap-3 p-4 border-b border-surface2 shrink-0">
          <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0" style={{ background: cat.bg, color: cat.color }}>
            <i className={`fas ${cat.icon} text-lg`} />
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-bold text-dark truncate text-sm">
              {material.title?.[lang] || material.originalName}
            </p>
            <p className="text-xs text-muted truncate mt-0.5">
              {material.originalName} · {formatBytes(material.sizeBytes)}
            </p>
          </div>
          {canDownloadHere && (
            <button onClick={() => onDownload(material)} className="btn btn-ghost btn-sm shrink-0" title={t('downloadFile')}>
              <i className="fas fa-download" />
            </button>
          )}
          <button onClick={onClose} className="btn btn-ghost btn-sm shrink-0" title="Esc">
            <i className="fas fa-times" />
          </button>
        </div>

        {/* جسم الدرج — b18: MaterialViewer المشترك مع مشغّل المقرر */}
        <MaterialViewer
          course={course}
          material={material}
          onDownload={canDownloadHere ? onDownload : undefined}
          showCheckButton={showCheckButton}
          autoPlay
        />
      </div>
    </div>,
    document.body
  );
}
