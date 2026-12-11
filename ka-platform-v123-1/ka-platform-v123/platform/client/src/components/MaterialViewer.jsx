import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { useLang } from '../contexts/LangContext';
import { useData } from '../contexts/DataContext';
import CloudBlockedCard from './CloudBlockedCard';
// v30 — الروابط الخارجية تُعرض من مصدرها (YouTube/Drive تضميناً، وغير ذلك بطاقة فتح)
import MediaEmbed from './MediaEmbed';

// v120 — رسالة خطأ نصية دائماً (بلا كائنات → بلا انهيار React #31)
import { apiErrorMessage } from '../lib/api';
// v30 — تصنيف الرابط الخارجي (youtube/drive/video/link) لتحديد مرشح البروكسي
import { embedOf } from '../utils/embed';
// v48 — ملفات Office المرفوعة (Word/Excel/PowerPoint) تُعرض بعارض Microsoft
// داخل المنصة بنفس شريط التنقل المعتمد في كل المقررات (توحيد طريقة العرض)
import { officeKindOf } from '../utils/office';
import OfficeViewer from './OfficeViewer';
// v47 — عارض PDF الداخلي (pdf.js) بترقيم صفحات داخل المنصة — يُحمَّل كسكربت
// مستقل عند أول معاينة PDF فقط (لا يدخل حزمة الإقلاع الأولى إطلاقاً)
const PdfPager = lazy(() => import('./PdfPager'));

/**
 * b18 — عارض المادة المضمّن (قلب العرض — استخراج مُهندَل من b13):
 * يملك منطق التسليم b11/b12 كاملاً: السحابي برابط موقّع مباشر داخل العنصر
 * (بلا XHR عابر للنطاق)، والمضمّن بblob مصادق، والفشل يُكتشف قبل العرض
 * (بطاقة b12 بدل iframe أبيض) — إضافة إلى ترجمة الفيديو b14/b15
 * (جلب مستقل + فرض mode='showing' للتراك المُضاف ديناميكياً).
 *
 * يملأ حاويته بالكامل (flex column: flex-1 min-h-0) ويُستخدم في مكانين:
 *   1) مشغّل المقرر b18 — اللوحة الرئيسية عند اختيار عنصر مادة
 *   2) PreviewSidebar b13 — جسم درج المعاينة الجانبي (يحتفظ برأسه/بوابه)
 * تنفيذ تسليم واحد بلا تكرار — أي إصلاح مستقبلي يقع في ملف واحد.
 */

export const CATEGORY_META = {
  pdf:        { icon: 'fa-file-pdf',       color: '#E11D48', bg: '#FFF1F2' },
  doc:        { icon: 'fa-file-word',      color: '#2563EB', bg: '#EFF6FF' },
  spreadsheet:{ icon: 'fa-file-excel',     color: '#00A291', bg: '#E6FAF6' },
  slides:     { icon: 'fa-file-powerpoint',color: '#A18E06', bg: '#FCF9DE' },
  video:      { icon: 'fa-file-video',     color: '#1B39C9', bg: '#EEF0FD' },
  audio:      { icon: 'fa-file-audio',     color: '#1B39C9', bg: '#EEF1FB' },
  image:      { icon: 'fa-file-image',     color: '#DB2777', bg: '#FDF2F8' },
  other:      { icon: 'fa-file',           color: '#475569', bg: '#F1F5F9' },
};

export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0; let v = bytes;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export default function MaterialViewer({ course, material, onDownload, showCheckButton = false, autoPlay = true }) {
  const { lang, t } = useLang();
  const { previewMaterialFile, getMaterialFileUrl, previewMaterialSubtitle, previewMaterialExternal, previewProtectedFile } = useData();

  const isImage = material?.category === 'image' || material?.mimeType?.startsWith('image/');
  const isVideo = material?.category === 'video' || material?.mimeType?.startsWith('video/');
  const isAudio = material?.category === 'audio' || material?.mimeType?.startsWith('audio/');
  const isPdf   = material?.category === 'pdf'   || material?.mimeType === 'application/pdf';

  // phase: loading | ready | blocked | error
  const [phase, setPhase] = useState('loading');
  const [url, setUrl] = useState(null);
  const [direct, setDirect] = useState(false); // b11 — روابط سحابية موقّعة: لا تُسحب من الذاكرة
  const [blockedMeta, setBlockedMeta] = useState(null);
  const [errMsg, setErrMsg] = useState(null);
  // b14 — نص الترجمة كـ blob URL (عنصر <track> لا يحمل ترويسة مصادقة)
  const [subUrl, setSubUrl] = useState(null);
  const videoRef = useRef(null); // b15 — لفرض إظهار الترجمة بعد إدراجها ديناميكياً
  // v47 — المادة الرابطية: محاولة تسليم PDF عبر بروكسي الخادم للعارض الداخلي
  // extState: 'embed' (تضمين v30 كما هو) | 'pending' (جارٍ المحاولة) | 'pdf' (عارض داخلي)
  const [extState, setExtState] = useState('embed');
  const [extUrl, setExtUrl] = useState(null);
  // v94 — النسخة المحمية: بايتات عبر /protected-file + النوع من ترويسة الخادم
  // protState: 'pending' | 'protected' | 'prot-failed' — بلا أي رابط خام للطالب
  const [protUrl, setProtUrl] = useState(null);
  const [protCtype, setProtCtype] = useState(null);

  // ---- جلب محتوى الملف عند تغيّر المادة (منطق b11/b12 كما هو) ----
  useEffect(() => {
    if (!material) return undefined;
    // v30 — الروابط الخارجية جاهزة فوراً — لا جلب ملفات من الخادم
    if (material.isLink === true || material.storage === 'external') {
      setPhase('ready'); setUrl(null); setDirect(false); setBlockedMeta(null); setErrMsg(null); setSubUrl(null);
      setExtUrl(null); setProtUrl(null); setProtCtype(null);
      // v94 — النسخة المحمية (قفل محتوى Drive): الطالب يقرأ من /protected-file
      // فقط — بلا رابط خام ولا تضمين خارجي ولا أي تسريب للمصدر. النوع من
      // ترويسة الخادم يحدد العارض (PDF/صورة/فيديو/صوت) وفشله بطاقة محمية.
      if (material.isProtected === true) {
        setExtState('pending');
        let protCancelled = false;
        let protObjUrl = null;
        (async () => {
          try {
            const { url: u, contentType } = await previewProtectedFile(course?.id, material);
            if (protCancelled) { window.URL.revokeObjectURL(u); return; }
            protObjUrl = u;
            setProtUrl(u); setProtCtype(contentType); setExtState('protected');
          } catch {
            // 415 النوع غير مدعوم للنسخة المحمية / 413 الحجم / 502 المصدر —
            // بطاقة محمية بلا أي رابط ولا تضمين خارجي (لا يسرب المصدر أصلاً)
            if (!protCancelled) setExtState('prot-failed');
          }
        })();
        return () => {
          protCancelled = true;
          if (protObjUrl) window.URL.revokeObjectURL(protObjUrl);
        };
      }
      // v47/v55 — إن كان الرابط من عائلة Google (ملف Drive أو مستند/عرض/جدول)
      // أو ملف PDF مباشر (Supabase/Archive/jsDelivr/أي CDN — v55) نحاول
      // تسليمه PDF عبر بروكسي الخادم ليُعرض بالعارض الداخلي بترقيم صفحات
      // داخل المنصة. أي فشل/رفض (415 ليس PDF، فيديو، حجم، تعطل)
      // يعيدنا لتضمين v30 بهدوء تام — سلوك النسخ السابقة محفوظ 100%.
      const embKind = embedOf(material.url).kind;
      if (embKind !== 'drive' && embKind !== 'pdf') { setExtState('embed'); return undefined; }
      setExtState('pending');
      let extCancelled = false;
      (async () => {
        try {
          const u = await previewMaterialExternal(course?.id, material);
          if (extCancelled) { window.URL.revokeObjectURL(u); return; }
          setExtUrl(u); setExtState('pdf');
        } catch {
          if (!extCancelled) setExtState('embed');
        }
      })();
      return () => { extCancelled = true; };
    }
    let cancelled = false;
    let objUrl = null;
    setPhase('loading'); setUrl(null); setDirect(false); setBlockedMeta(null); setErrMsg(null); setSubUrl(null);
    setExtState('embed'); setExtUrl(null);
    (async () => {
      try {
        const meta = await getMaterialFileUrl(course?.id, material).catch(() => null);
        if (cancelled) return;
        if (meta?.mode === 'blocked') {
          // b12 — لا iframe أبيض: بطاقة تشخيصية تشرح القيد وخطوات رفعه
          setBlockedMeta(meta); setPhase('blocked'); return;
        }
        if (meta?.mode === 'cloud' && meta.url) {
          // b15 — ملاحظة: لا return مبكر هنا قبل جلب الترجمة — كانت جذر عطل
          // «الترجمة لا تظهر على الفيديو السحابي» (v14). الجلب صار تأثيراً مستقلاً
          // وهذا المسار يكتفي بضبط الرابط والجاهزية.
          setUrl(meta.url); setDirect(true); setPhase('ready'); return;
        }
        objUrl = await previewMaterialFile(course?.id, material);
        if (cancelled) { window.URL.revokeObjectURL(objUrl); return; }
        setUrl(objUrl); setDirect(false); setPhase('ready');
      } catch (err) {
        if (cancelled) return;
        setErrMsg(apiErrorMessage(err, t('error')));
        setPhase('error');
      }
    })();
    return () => {
      cancelled = true;
      // روابط السحابة الموقّعة ليست object URLs — تُترك، والمblob المحلي يُسحب
      if (objUrl) window.URL.revokeObjectURL(objUrl);
    };
  }, [material?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // b15 — الترجمة في تأثير مستقل عن تسليم الملف:
  // تُجلب دائماً لأي مادة تحمل hasSubtitle بغض النظر عن طريق/نتيجة تسليم
  // الملف نفسه، وفشلها صامت لا يفسد المعاينة.
  useEffect(() => {
    if (!material?.hasSubtitle || !course?.id) return undefined;
    let cancelled = false;
    let subObjUrl = null;
    (async () => {
      const u = await previewMaterialSubtitle(course.id, material);
      if (cancelled) {
        if (u) window.URL.revokeObjectURL(u);
        return;
      }
      if (u) { subObjUrl = u; setSubUrl(u); }
    })();
    return () => {
      cancelled = true;
      if (subObjUrl) window.URL.revokeObjectURL(subObjUrl);
    };
  }, [material?.id, material?.hasSubtitle]); // eslint-disable-line react-hooks/exhaustive-deps

  // b15 — بعض المتصفحات لا تفعّل خاصية default للتراك المُضاف ديناميكياً بعد
  // بدء تحميل الفيديو (سلوك المواصفة: default يُفحص أثناء اختيار المصدر فقط) —
  // نفرض mode='showing' عند وصول الترجمة وعند إضافة أي تراك subtitles لاحقاً.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !subUrl) return undefined;
    const show = () => {
      for (let i = 0; i < v.textTracks.length; i++) {
        if (v.textTracks[i].kind === 'subtitles') v.textTracks[i].mode = 'showing';
      }
    };
    show();
    const onAdd = (e) => { if (e.track?.kind === 'subtitles') e.track.mode = 'showing'; };
    v.textTracks.addEventListener?.('addtrack', onAdd);
    const t1 = setTimeout(show, 500);
    return () => {
      v.textTracks.removeEventListener?.('addtrack', onAdd);
      clearTimeout(t1);
    };
  }, [subUrl, url]);

  if (!material) return null;

  // v30 — مادة رابطية خارجية: لا جلب ولا توقيع — التضمين/الفتح من الرابط نفسه
  const isLinkMat = material.isLink === true || material.storage === 'external';
  // v94 — النسخة المحمية: المادة الرابطية تُعرض عبر /protected-file فقط
  // (الرابط الخام لا يصل للمتصفح أصلاً — url=null من الخادم)
  const isProt = material.isProtected === true;
  // نوع النسخة المحمية من ترويسة الخادم (pdf/صورة/فيديو/صوت)
  const protIsPdf = !!protCtype && /pdf/i.test(protCtype);
  const protIsImage = !!protCtype && protCtype.startsWith('image/');
  const protIsVideo = !!protCtype && protCtype.startsWith('video/');
  const protIsAudio = !!protCtype && protCtype.startsWith('audio/');
  const cat = CATEGORY_META[material.category] || CATEGORY_META.other;
  // v48 — تصنيف الرابطية مرة واحدة (drive ليحصل على مقياس مستند كامل الارتفاع)
  // وتصنيف ملفات Office القابلة لعارض Microsoft (السحابي فقط — الرابط العام شرط
  // لأن عارض Microsoft يجلب الملف بنفسه؛ المضمّن في القاعدة يبقى ببطاقة التحميل)
  const linkEmb = isLinkMat ? embedOf(material.url) : null;
  const officeKind = officeKindOf(material);
  const officePublic = !!officeKind && direct === true && !!url;
  // v47 — pending خارج جُمل العرض حتى لا تومض بطاقة التضمين قبل قرار العارض
  if (isLinkMat && extState === 'pending') {
    return (
      <div className="flex-1 min-h-0 w-full flex flex-col items-center justify-center gap-3" style={{ background: '#F8FAFC' }}>
        <i className="fas fa-spinner fa-spin text-pri text-3xl" />
        <p className="text-sm text-muted">
          {lang === 'ar' ? 'جارٍ تحضير المعاينة…' : 'Preparing preview…'}
        </p>
      </div>
    );
  }
  // b16 — الحق الفعلي بالتحميل: الخادم يحسب canIDownload (طاقم/مفتاح مفتوح/
  // مدرج في استثناءات الغلق) — نستخدمه إن وُجد مع سلوك التوافق القديم
  const canDownloadHere = !!onDownload && (
    typeof material.canIDownload === 'boolean'
      ? material.canIDownload
      : material.canDownload !== false
  );

  // b18 — جسم العرض يملأ الحاوية (اللوحة الرئيسية أو درج b13) — بلا بوابة/درج هنا
  return (
    <div className="flex-1 min-h-0 w-full" style={{ background: '#F8FAFC' }}>
      {/* v94 — النسخة المحمية: بايتات عبر الخادم تُعرض داخل المنصة حصراً —
          بلا تحميل (PdfPager بلا onDownload) وبلا نسخ/قص/قائمة يمنى/طباعة،
          وبلا أي شريط رابط خام أسفل العرض */}
      {isProt && phase === 'ready' && extState === 'protected' && protUrl && (
        <div
          className="flex-1 min-h-0 w-full flex flex-col"
          style={{ userSelect: 'none', WebkitUserSelect: 'none', MozUserSelect: 'none' }}
          onCopy={(e) => e.preventDefault()}
          onCut={(e) => e.preventDefault()}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            const k = (e.key || '').toLowerCase();
            if ((e.ctrlKey || e.metaKey) && ['p', 's', 'u', 'c', 'x', 'a'].includes(k)) e.preventDefault();
          }}
        >
          <div className="flex-1 min-h-0 relative bg-white">
            {protIsPdf && (
              <Suspense
                fallback={(
                  <div className="h-full flex flex-col items-center justify-center gap-3">
                    <i className="fas fa-spinner fa-spin text-pri text-3xl" />
                    <p className="text-sm text-muted">{lang === 'ar' ? 'جارٍ تحضير المعاينة…' : 'Preparing preview…'}</p>
                  </div>
                )}
              >
                {/* بلا onDownload → العارض الداخلي يخفي زر التحميل نفسه */}
                <PdfPager src={protUrl} fileName={material.title?.ar || material.title?.en || null} />
              </Suspense>
            )}
            {!protIsPdf && protIsImage && (
              <img
                src={protUrl}
                alt=""
                draggable={false}
                onDragStart={(e) => e.preventDefault()}
                className="absolute inset-0 w-full h-full object-contain p-2"
              />
            )}
            {!protIsPdf && protIsVideo && (
              <video
                src={protUrl}
                controls
                autoPlay={autoPlay}
                playsInline
                controlsList="nodownload noplaybackrate"
                disablePictureInPicture
                onContextMenu={(e) => e.preventDefault()}
                className="absolute inset-0 w-full h-full"
                style={{ objectFit: 'contain', background: '#000' }}
              />
            )}
            {!protIsPdf && !protIsImage && !protIsVideo && protIsAudio && (
              <div className="h-full flex items-center justify-center p-6">
                <div className="text-center w-full max-w-sm">
                  <div className="w-24 h-24 mx-auto rounded-3xl flex items-center justify-center mb-5" style={{ background: cat.bg, color: cat.color }}>
                    <i className="fas fa-headphones text-4xl" />
                  </div>
                  <p className="font-bold text-dark text-sm mb-4 truncate">{material.title?.[lang] || material.originalName}</p>
                  <audio src={protUrl} controls autoPlay={autoPlay} className="w-full" />
                </div>
              </div>
            )}
          </div>
          <p className="shrink-0 text-center text-[11px] text-muted px-3 py-1.5 border-t border-surface2 bg-white">
            <i className="fas fa-shield-halved me-1 text-pri" />
            {lang === 'ar' ? 'نسخة محمية — العرض داخل المنصة فقط (بلا تحميل ولا نسخ)' : 'Protected copy — in-platform viewing only (no download, no copy)'}
          </p>
        </div>
      )}

      {/* v94 — فشل النسخة المحمية (نوع غير مدعوم/حجم أكبر من السقف/المصدر
          غير متاح): بطاقة محمية بلا أي رابط ولا تضمين خارجي لا يُسرّب المصدر */}
      {isProt && phase === 'ready' && extState === 'prot-failed' && (
        <div className="h-full flex items-center justify-center p-6">
          <div className="text-center max-w-md">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-rose-50 flex items-center justify-center mb-4">
              <i className="fas fa-shield-halved text-pri text-2xl" />
            </div>
            <p className="text-dark font-bold mb-1">
              {lang === 'ar' ? 'العرض المحمي غير متاح لهذا المحتوى' : 'Protected viewing is unavailable for this content'}
            </p>
            <p className="text-sm text-muted">
              {lang === 'ar'
                ? 'هذا المحتوى مقفل بالعرض داخل المنصة، ونوعه أو حجمه لا يدعم النسخة المحمية. تواصل مع معلمك إن احتجت نسخة بديل.'
                : 'This content is locked to in-platform viewing, and its type or size does not support a protected copy. Contact your teacher for an alternative.'}
            </p>
          </div>
        </div>
      )}

      {/* v47 — مادة رابطية سُلّمت PDF عبر بروكسي الخادم: العارض الداخلي بترقيم
          صفحات داخل المنصة (بلا واجهة Google وبلا أي زر يقفز خارج المنصة) */}
      {isLinkMat && !isProt && phase === 'ready' && extState === 'pdf' && extUrl && (
        <Suspense
          fallback={(
            <div className="h-full flex flex-col items-center justify-center gap-3">
              <i className="fas fa-spinner fa-spin text-pri text-3xl" />
              <p className="text-sm text-muted">{lang === 'ar' ? 'جارٍ تحضير المعاينة…' : 'Preparing preview…'}</p>
            </div>
          )}
        >
          <PdfPager src={extUrl} fileName={material.title?.ar || material.title?.en || null} onDownload={canDownloadHere ? () => onDownload(material) : undefined} />
        </Suspense>
      )}

      {/* v48/v55 — عرض المادة الرابطية: عائلة Drive (ملفات/مستندات) وملفات
          PDF المباشرة (Supabase/…) بمقياس مستند كامل — ارتفاع اللوحة كاملاً
          بدل صندوق 16:9 الصغير، وهي نفس تجربة معاينة Office الكبيرة المعتمدة.
          لـ PDF المباشر هذا هو المسار الاحتياطي إن فشل البروكسي (iframe أصلي).
          وغيرها (يوتيوب/فيديو مباشر/بطاقة فتح) بسلوك v30 كما هو دون أي تغيير */}
      {isLinkMat && !isProt && phase === 'ready' && extState !== 'pdf' && (linkEmb?.kind === 'drive' || linkEmb?.kind === 'pdf') && (
        <div className="flex-1 min-h-0 w-full flex flex-col">
          <div className="flex-1 min-h-0 relative bg-white">
            <iframe
              src={linkEmb.src}
              title="content-embed"
              className="absolute inset-0 w-full h-full border-0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
              allowFullScreen
            />
          </div>
          {linkEmb?.kind === 'pdf' ? (
            <a
              href={material.url}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 text-center text-[11px] text-muted px-3 py-1.5 border-t border-surface2 bg-white break-all hover:text-pri transition-colors"
            >
              <i className="fas fa-link me-1" />{material.url}
            </a>
          ) : (
            <p className="shrink-0 text-center text-[11px] text-muted px-3 py-1.5 border-t border-surface2 bg-white break-all">
              <i className="fas fa-link me-1" />{material.url}
            </p>
          )}
        </div>
      )}
      {isLinkMat && !isProt && phase === 'ready' && extState !== 'pdf' && linkEmb?.kind !== 'drive' && linkEmb?.kind !== 'pdf' && (
        <div className="h-full overflow-auto flex flex-col items-center justify-center p-4">
          <div className="w-full max-w-4xl">
            <MediaEmbed url={material.url} />
            <p className="text-center text-xs text-muted mt-3 break-all">
              <i className="fas fa-link me-1" />{material.url}
            </p>
          </div>
        </div>
      )}

      {!isLinkMat && phase === 'loading' && (
        <div className="h-full flex flex-col items-center justify-center gap-3">
          <i className="fas fa-spinner fa-spin text-pri text-3xl" />
          <p className="text-sm text-muted">
            {lang === 'ar' ? 'جارٍ تحضير المعاينة…' : 'Preparing preview…'}
          </p>
        </div>
      )}

      {phase === 'error' && (
        <div className="h-full flex items-center justify-center p-6">
          <div className="text-center max-w-md">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-rose-50 flex items-center justify-center mb-4">
              <i className="fas fa-circle-exclamation text-rose2 text-2xl" />
            </div>
            <p className="text-dark font-bold mb-1">{lang === 'ar' ? 'تعذر عرض الملف' : 'Could not display this file'}</p>
            <p className="text-sm text-muted break-words">{errMsg}</p>
          </div>
        </div>
      )}

      {phase === 'blocked' && (
        /* b12 — قيد تسليم سحابي (Untrusted File Access) — بطاقة الإصلاح بدل الأبيض */
        <div className="h-full overflow-auto p-4 flex items-start justify-center">
          <div className="w-full max-w-xl pt-6">
            <CloudBlockedCard meta={blockedMeta} lang={lang} t={t} showCheckButton={showCheckButton} />
          </div>
        </div>
      )}

      {!isLinkMat && phase === 'ready' && (
        <>
          {isImage && (
            <div className="h-full overflow-auto flex items-center justify-center p-4">
              <img src={url} alt="" className="max-w-full max-h-full rounded-2xl shadow-lg" />
            </div>
          )}

          {isVideo && (
            /* b14 — الترجمة العربية: <track> يقرأ WebVTT من الخادم
               (نفس الأصل — لا CORS) وتظهر النصوص فور التشغيل (default + فرض b15) */
            <div className="h-full bg-black flex items-center justify-center relative">
              <video
                ref={videoRef}
                key={url}
                src={url}
                controls
                autoPlay={autoPlay}
                playsInline
                className="w-full h-full"
                style={{ objectFit: 'contain', background: '#000' }}
              >
                {material.hasSubtitle && subUrl && course?.id && (
                  <track
                    kind="subtitles"
                    src={subUrl}
                    srcLang="ar"
                    label={t('subtitleLabel')}
                    default
                  />
                )}
              </video>
              {material.hasSubtitle && (
                <span
                  className="absolute top-3 left-3 z-10 px-2 py-0.5 rounded-full text-xs font-bold bg-white/90 text-dark shadow"
                  title={t('subtitleAttachTitle')}
                >
                  <i className="fas fa-closed-captioning mr-1" />CC
                </span>
              )}
            </div>
          )}

          {isAudio && (
            <div className="h-full flex items-center justify-center p-6">
              <div className="text-center w-full max-w-sm">
                <div className="w-24 h-24 mx-auto rounded-3xl flex items-center justify-center mb-5" style={{ background: cat.bg, color: cat.color }}>
                  <i className="fas fa-headphones text-4xl" />
                </div>
                <p className="font-bold text-dark text-sm mb-4 truncate">{material.title?.[lang] || material.originalName}</p>
                <audio src={url} controls autoPlay={autoPlay} className="w-full" />
              </div>
            </div>
          )}

          {isPdf && (
            /* v47 — عارض PDF الداخلي (pdf.js): ترقيم صفحات + تكبير + تدوير
               + ملء شاشة داخل المنصة — يعمل على كل الأجهزة (iframe الأصلي
               كان يعرض الورقة الأولى ثابتة على الجوال/iOS) */
            <Suspense
              fallback={(
                <div className="h-full flex flex-col items-center justify-center gap-3">
                  <i className="fas fa-spinner fa-spin text-pri text-3xl" />
                  <p className="text-sm text-muted">{lang === 'ar' ? 'جارٍ تحضير المعاينة…' : 'Preparing preview…'}</p>
                </div>
              )}
            >
              <PdfPager src={url} fileName={material.originalName || material.fileName || null} onDownload={canDownloadHere ? () => onDownload(material) : undefined} />
            </Suspense>
          )}

          {!isImage && !isVideo && !isAudio && !isPdf && officePublic && (
            /* v48 — Word/Excel/PowerPoint السحابية: عارض Microsoft داخل المنصة
               بنفس شريط التنقل في كل المقررات (توحيد طريقة العرض) */
            <OfficeViewer
              srcUrl={url}
              fileName={material.originalName || material.fileName || null}
              kind={officeKind}
              onDownload={canDownloadHere ? () => onDownload(material) : undefined}
            />
          )}

          {!isImage && !isVideo && !isAudio && !isPdf && !officePublic && (
            /* أنواع لا يعرضها المتصفح (مضمّنة بلا رابط عام/أرشيف/odt…) — لوحة بيانات + تحميل */
            <div className="h-full flex items-center justify-center p-6">
              <div className="text-center max-w-md">
                <div className="w-20 h-20 mx-auto rounded-2xl flex items-center justify-center mb-4" style={{ background: cat.bg, color: cat.color }}>
                  <i className={`fas ${cat.icon} text-3xl`} />
                </div>
                <p className="font-bold text-dark">{material.originalName}</p>
                <p className="text-xs text-muted mt-1">{formatBytes(material.sizeBytes)}</p>
                <p className="text-sm text-muted mt-3">
                  {lang === 'ar'
                    ? 'هذا النوع من الملفات لا يمكن عرضه داخل المتصفح — لكن الملف موجود ومخزّن فعلياً. حمّله لعرضه على جهازك.'
                    : 'This file type cannot be displayed inside the browser — but the file is safely stored. Download it to view on your device.'}
                </p>
                {canDownloadHere && (
                  <button onClick={() => onDownload(material)} className="btn btn-pri mt-4">
                    <i className="fas fa-download" />{t('downloadFile')}
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
