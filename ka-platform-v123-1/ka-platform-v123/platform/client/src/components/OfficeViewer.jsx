import { useState, useEffect, useRef } from 'react';
import { useLang } from '../contexts/LangContext';
// v48 — بناء رابط تضمين عارض Microsoft Office من الرابط العام للملف
import { officeEmbedUrlOf } from '../utils/office';
// v48 — عارض ملفات Office داخل المنصة (توحيد طريقة العرض في كل المقررات):
//
// بلاغ المالك: «في شاشة مقرر الوراثة الجزيئية توجد أزرار للتحرك في الملف
// لا توجد في باقي المقررات — المطلوب نفس طريقة العرض في كل المقررات سواء
// الموجودة أو التي ستُرفع مستقبلاً». تلك الأزرار هي شريط عارض Microsoft
// Office (الأول/السابق/«صفحة X من Y»/التالي/الأخير + بحث + طباعة + تنزيل)
// الذي تظهر به معاينات Drive لملفات PowerPoint — والآن يُمنح لكل ملف
// Office مرفوع على Cloudinary عبر تضمين عارض Microsoft Online بنفس
// الشريط، داخل المنصة وبملء لوحة المعاينة (لا صندوق 16:9 صغير).
//
// شريط المنصة العلوي يضيف ما لا يملكه iframe عابر للنطاق:
//   ملء الشاشة داخل المنصة (document.fullscreen على الحاوية — بلا أي
//   قفز خارج المنصة ولا نوافذ خارجية إطلاقاً) + زر تحميل إن سمحت سياسة المادة.
//
// المكوّن صغير بلا تبعيات — يُستورد مباشرة (لا Lazy مثل PdfPager).

const KIND_ICON = {
  slides: 'fa-file-powerpoint',
  word: 'fa-file-word',
  excel: 'fa-file-excel',
};

const KIND_COLOR = {
  slides: '#A18E06',
  word: '#2563EB',
  excel: '#00A291',
};

export default function OfficeViewer({ srcUrl, fileName, kind = 'slides', onDownload }) {
  const { t } = useLang();
  const [isFs, setIsFs] = useState(false);
  const wrapRef = useRef(null);

  // v48 — ملء الشاشة داخل المنصة (نمط PdfPager حرفياً)
  useEffect(() => {
    const onFs = () => setIsFs(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else wrapRef.current?.requestFullscreen?.();
  };

  const embedUrl = officeEmbedUrlOf(srcUrl);
  if (!embedUrl) return null;

  const icon = KIND_ICON[kind] || 'fa-file';
  const color = KIND_COLOR[kind] || '#475569';

  return (
    <div
      ref={wrapRef}
      className="flex-1 min-h-0 w-full flex flex-col"
      style={{ background: isFs ? '#0f172a' : '#F8FAFC' }}
    >
      {/* شريط المنصة: هوية الملف + إرشاد قصير + ملء شاشة + تحميل (إن سُمح) */}
      <div className="shrink-0 flex items-center gap-2 px-3 py-2 border-b border-surface2 bg-white">
        <span
          className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
          style={{ background: `${color}1A`, color }}
        >
          <i className={`fas ${icon} text-xs`} />
        </span>
        {fileName && (
          <span className="text-xs font-bold text-dark truncate max-w-[160px] shrink-0" title={fileName}>
            {fileName}
          </span>
        )}
        <span className="hidden md:block text-[11px] text-muted truncate">
          <i className="fas fa-circle-info me-1" />{t('officePreviewHint')}
        </span>
        <span className="flex-1 min-w-2" />
        {onDownload && (
          <button onClick={onDownload} className="btn btn-ghost btn-sm shrink-0" title={t('downloadFile')} aria-label={t('downloadFile')}>
            <i className="fas fa-download" />
          </button>
        )}
        <button
          onClick={toggleFullscreen}
          className="btn btn-ghost btn-sm shrink-0"
          title={isFs ? t('pdfExitFullscreen') : t('pdfFullscreen')}
          aria-label={isFs ? t('pdfExitFullscreen') : t('pdfFullscreen')}
        >
          <i className={`fas ${isFs ? 'fa-compress' : 'fa-expand'}`} />
        </button>
      </div>

      {/* جسم العارض — بارتفاع اللوحة كاملاً (مقياس مستند لا فيديو) */}
      <div className="flex-1 min-h-0 relative bg-white">
        <iframe
          src={embedUrl}
          title={fileName || 'office-preview'}
          className="absolute inset-0 w-full h-full border-0"
          allow="fullscreen"
          allowFullScreen
        />
      </div>
    </div>
  );
}
