import { useLang } from '../contexts/LangContext';
import { embedOf } from '../utils/embed';

/**
 * v30 — عارض الوسائط الخارجية الموحّد: يعرض فيديو الدرس أو المادة الرابطية
 * من مكانها الأصلي (Google Drive / YouTube / ملف مباشر) بلا تخزين على خوادمنا:
 *   - youtube / drive → iframe تضمين بنسبة 16:9
 *   - ملف فيديو مباشر → <video> كما في النسخ السابقة
 *   - غير قابل للتضمين → بطاقة «فتح الرابط» في نافذة جديدة
 */
export default function MediaEmbed({ url, className = '', autoPlay = false }) {
  const { lang, t } = useLang();
  if (!url) return null;
  const emb = embedOf(url);

  if (emb.kind === 'youtube' || emb.kind === 'drive') {
    return (
      <div
        className={`w-full rounded-2xl overflow-hidden bg-black relative ${className}`}
        style={{ aspectRatio: '16 / 9' }}
      >
        <iframe
          src={emb.src + (emb.kind === 'youtube' && autoPlay ? '&autoplay=1' : '')}
          title="content-embed"
          className="absolute inset-0 w-full h-full border-0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
        />
      </div>
    );
  }

  if (emb.kind === 'video') {
    return (
      <video
        src={emb.src}
        controls
        playsInline
        autoPlay={autoPlay}
        className={`w-full rounded-2xl bg-black max-h-[480px] ${className}`}
      />
    );
  }

  // رابط غير قابل للتضمين — بطاقة فتح
  return (
    <a
      href={emb.src}
      target="_blank"
      rel="noopener noreferrer"
      className={`block w-full rounded-2xl border border-dashed border-pri/40 bg-pri-50/40 hover:bg-pri-50 transition-colors p-6 text-center ${className}`}
    >
      <i className="fas fa-up-right-from-square text-2xl text-pri mb-2" />
      <p className="font-bold text-dark text-sm">{t('openExternalLink')}</p>
      <p className="text-xs text-muted mt-1 break-all">{emb.src}</p>
    </a>
  );
}
