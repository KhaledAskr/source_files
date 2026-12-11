import { useState, useEffect, useRef, useCallback } from 'react';
import { useLang } from '../contexts/LangContext';
// v47/v49 — العارض الداخلي بمحرك pdf.js بأسلوب Office — قلب علاج
// «المعاينة الثابتة» ثم بلاغ «اختفاء شريط أدوات Office»:
//
// v47 كانت تجعل الملفات تُرسم داخل المنصة (بلا واجهة Google وبلا أي زر
// يقفز خارج المنصة) بشريط صغير زرّيه باهت — فجاء بلاغ المالك (Task 50):
// «أزلتَ الميزة التي كانت موجودة في الوراثة الجزيئية وهي شريط أدوات يشبه
// Office لعرض PPTX وكل المقررات صارت بلا شريط. المطلوب الشريط في جميع
// المقررات عند العرض».
//
// v49 يرقّي الشريط إلى شريط مكتبي واضح بأسلوب Office Online نفسه:
//   الأول ⏮ ← السابق ← «صفحة X من Y» (إدخال للقفز) ← التالي ← الأخير ⏭
//   + لوحة الصفحات المصغرة (مثل لوحة شرائح PowerPoint — مفتوحة تلقائياً
//     على الشاشات العريضة) + تكبير/تصغير + ملاءمة العرض + تدوير
//   + تنزيل (إن سمحت سياسة المادة) + ملء الشاشة داخل المنصة.
// كل الأزرار داخل المنصة — لا فتح نوافذ خارجية ولا قفز لأي موقع آخر.
//
// المكوّن يُحمَّل بـ React.lazy من MaterialViewer — كود pdf.js (~350KB
// مضغوطاً) لا يدخل حزمة الإقلاع الأولى إطلاقاً؛ يُجلب فقط عند معاينة PDF.

import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3.5;
const THUMB_WIDTH = 108; // عرض الصفحة المصغرة بالبكسل (الارتفاع يُحسب بالنسبة)

/** مصغرة صفحة واحدة — تُرسم عندما تدخل منطقة الرؤية فقط (أداء آمن لمئات الصفحات) */
function ThumbItem({ doc, pageNum, active, onClick, rotation }) {
  const { lang } = useLang();
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const [visible, setVisible] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setVisible(true); return undefined; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setVisible(true); io.disconnect(); }
    }, { root: el.parentElement, rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !doc || !canvasRef.current) return undefined;
    let cancelled = false;
    let task = null;
    (async () => {
      try {
        const page = await doc.getPage(pageNum);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const scale = THUMB_WIDTH / base.width;
        const viewport = page.getViewport({ scale, rotation: 0 });
        const canvas = canvasRef.current;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        const ctx = canvas.getContext('2d');
        task = page.render({ canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
        await task.promise;
        if (!cancelled) setReady(true);
      } catch { /* إلغاء الرسم عند التفكيك سلوك طبيعي */ }
    })();
    return () => { cancelled = true; try { task?.cancel(); } catch { /* لا شيء جارٍ */ } };
  }, [visible, doc, pageNum, rotation]);

  return (
    <button
      ref={wrapRef}
      data-thumb={pageNum}
      onClick={onClick}
      title={lang === 'ar' ? `صفحة ${pageNum}` : `Page ${pageNum}`}
      className={`relative shrink-0 rounded-lg border-2 overflow-hidden transition-colors bg-white ${active ? 'border-[#00036B] shadow-md' : 'border-surface2 hover:border-pri/50'}`}
      style={{ width: THUMB_WIDTH + 8 }}
    >
      <span className="flex items-center justify-center p-1 min-h-[40px]">
        <canvas ref={canvasRef} className={`max-w-full ${ready ? '' : 'opacity-0'}`} />
        {!ready && <i className="fas fa-spinner fa-spin text-muted text-xs absolute" />}
      </span>
      <span className={`block text-center text-[10px] py-0.5 ${active ? 'bg-[#00036B] text-white font-bold' : 'bg-surface2/60 text-muted'}`}>
        {pageNum}
      </span>
    </button>
  );
}

export default function PdfPager({ src, fileName, onDownload }) {
  const { lang, t } = useLang();

  // ---- حالة العارض ----
  const [state, setState] = useState('loading'); // loading | ready | error
  const [errMsg, setErrMsg] = useState(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [zoom, setZoom] = useState(1); // مضاعف فوق ملاءمة العرض
  const [rotation, setRotation] = useState(0);
  const [isFs, setIsFs] = useState(false);
  const [pageInput, setPageInput] = useState('1');
  // v49 — لوحة الصفحات المصغرة (أسلوب PowerPoint): مفتوحة تلقائياً
  // على الشاشات العريضة عند تعدد الصفحات، ومغلقة على الجوال
  const [showThumbs, setShowThumbs] = useState(false);
  const thumbsAutoDone = useRef(false);

  const docRef = useRef(null);
  const renderTaskRef = useRef(null);
  const canvasRef = useRef(null);
  const wrapRef = useRef(null); // حاوية ملء الشاشة
  const fitScaleRef = useRef(1); // مقياس ملاءمة العرض المحسوب
  const pageAreaRef = useRef(null); // منطقة الرسم (للتمرير عند التنقل)

  // ---- تحميل المستند ----
  useEffect(() => {
    if (!src) return undefined;
    let cancelled = false;
    setState('loading'); setErrMsg(null); setNumPages(0); setPageNum(1); setPageInput('1'); setZoom(1); setRotation(0);
    thumbsAutoDone.current = false;
    const task = pdfjsLib.getDocument({ url: src, withCredentials: false });
    (async () => {
      try {
        const doc = await task.promise;
        if (cancelled) { doc.destroy(); return; }
        docRef.current = doc;
        setNumPages(doc.numPages);
        setState('ready');
      } catch (err) {
        if (cancelled) return;
        setErrMsg(String(err?.message || err).slice(0, 200));
        setState('error');
      }
    })();
    return () => {
      cancelled = true;
      task.destroy?.();
      try { renderTaskRef.current?.cancel(); } catch { /* لا شيء جارٍ */ }
      renderTaskRef.current = null;
      const d = docRef.current;
      docRef.current = null;
      d?.destroy?.();
    };
  }, [src]);

  // v49 — قرار لوحة المصغرات الأولي بعد معرفة عدد الصفحات (مرة واحدة لكل ملف)
  useEffect(() => {
    if (state !== 'ready' || thumbsAutoDone.current || numPages < 1) return;
    thumbsAutoDone.current = true;
    setShowThumbs(numPages >= 2 && (window.innerWidth || 0) >= 1024);
  }, [state, numPages]);

  // ---- ملاءمة العرض: إعادة الحساب عند تغيّر حجم الحاوية ----
  const measureFit = useCallback(async () => {
    const doc = docRef.current;
    const wrap = wrapRef.current;
    if (!doc || !wrap || numPages < 1) return;
    try {
      const page = await doc.getPage(Math.min(pageNum, numPages));
      const base = page.getViewport({ scale: 1, rotation });
      const availW = wrap.clientWidth - 24; // هامش أمان
      if (availW > 100) {
        fitScaleRef.current = Math.max(0.2, availW / base.width);
        renderPage();
      }
    } catch { /* الصفحة قد تكون تغيّرت — العرض القادم يصحح */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numPages, pageNum, rotation]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => { measureFit(); });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [measureFit]);

  // ---- رسم الصفحة الحالية على canvas ----
  const renderPage = useCallback(async () => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || numPages < 1) return;
    try { renderTaskRef.current?.cancel(); } catch { /* لا شيء جارٍ */ }
    try {
      const page = await doc.getPage(Math.min(Math.max(pageNum, 1), numPages));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: fitScaleRef.current * zoom, rotation });
      const ctx = canvas.getContext('2d');
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      const task = page.render({ canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
      renderTaskRef.current = task;
      await task.promise;
    } catch (err) {
      // إلغاء الرسم عند التنقل سلوك طبيعي — لا يُعرض كخطأ
      if (err?.name !== 'RenderingCancelledException' && !/cancel/i.test(String(err?.message || ''))) {
        console.error('PdfPager render error:', err?.message || err);
      }
    }
  }, [pageNum, numPages, zoom, rotation]);

  // إعادة الرسم عند تغيّر المدخلات (fit يتحدث عبر measureFit → renderPage)
  useEffect(() => {
    if (state !== 'ready') return undefined;
    let alive = true;
    (async () => {
      const doc = docRef.current;
      const wrap = wrapRef.current;
      if (!doc || !wrap) return;
      try {
        const page = await doc.getPage(Math.min(Math.max(pageNum, 1), numPages));
        const base = page.getViewport({ scale: 1, rotation });
        const availW = wrap.clientWidth - 24;
        if (availW > 100) fitScaleRef.current = Math.max(0.2, availW / base.width);
      } catch { /* تجاهل — نستخدم آخر مقياس معروف */ }
      if (alive) await renderPage();
    })();
    return () => { alive = false; };
  }, [state, pageNum, zoom, rotation, numPages, renderPage]);

  // مزامنة مربع الإدخال مع الصفحة الفعلية
  useEffect(() => { setPageInput(String(pageNum)); }, [pageNum]);

  // v49 — تمرير منطقة الرسم إلى أعلى الصفحة عند كل تنقل + إبراز المصغرة النشطة
  useEffect(() => {
    if (state !== 'ready') return;
    pageAreaRef.current?.scrollTo?.({ top: 0 });
    const el = wrapRef.current?.querySelector?.(`[data-thumb="${pageNum}"]`);
    el?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [pageNum, state]);

  // ---- التنقل ----
  const go = useCallback((n) => {
    setPageNum((prev) => Math.min(Math.max(n, 1), numPages || 1));
  }, [numPages]);

  // أسهم الكيبورد — اتجاه القراءة يحترم اللغة: في العربية «التالي» يساراً
  useEffect(() => {
    if (state !== 'ready') return undefined;
    const onKey = (e) => {
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      const nextKey = lang === 'ar' ? 'ArrowLeft' : 'ArrowRight';
      const prevKey = lang === 'ar' ? 'ArrowRight' : 'ArrowLeft';
      if (e.key === nextKey) go(pageNum + 1);
      else if (e.key === prevKey) go(pageNum - 1);
      else if (e.key === 'PageDown') go(pageNum + 1);
      else if (e.key === 'PageUp') go(pageNum - 1);
      else if (e.key === 'Home') go(1);
      else if (e.key === 'End') go(numPages);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state, pageNum, numPages, lang, go]);

  // ---- سحب الإصبع (الجوال): سحب لليسار = التالي — مثل قارئات الكتب ----
  const touchX = useRef(null);
  const onTouchStart = (e) => { touchX.current = e.touches?.[0]?.clientX ?? null; };
  const onTouchEnd = (e) => {
    if (touchX.current == null) return;
    const dx = (e.changedTouches?.[0]?.clientX ?? touchX.current) - touchX.current;
    touchX.current = null;
    if (dx <= -48) go(pageNum + 1);
    else if (dx >= 48) go(pageNum - 1);
  };

  // ---- ملء الشاشة داخل المنصة (لا مغادرة لأي موقع خارجي) ----
  useEffect(() => {
    const onFs = () => {
      const active = document.fullscreenElement === wrapRef.current;
      setIsFs(active);
      if (active) setTimeout(() => measureFit(), 150); // إعادة ملاءمة بعد اتساع الحاوية
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, [measureFit]);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else wrapRef.current?.requestFullscreen?.();
  };

  const jumpInput = (e) => {
    e.preventDefault();
    const n = parseInt(pageInput, 10);
    if (Number.isFinite(n)) go(n);
  };

  // ---- الحالات ----
  if (!src) return null;

  if (state === 'error') {
    return (
      <div className="h-full flex items-center justify-center p-6">
        <div className="text-center max-w-md">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-rose-50 flex items-center justify-center mb-4">
            <i className="fas fa-file-circle-exclamation text-rose2 text-2xl" />
          </div>
          <p className="text-dark font-bold mb-1">{t('pdfLoadError')}</p>
          <p className="text-sm text-muted break-words">{errMsg}</p>
        </div>
      </div>
    );
  }

  const iconFlip = lang === 'ar' ? 'fa-arrow-right' : 'fa-arrow-left';
  const iconNext = lang === 'ar' ? 'fa-arrow-left' : 'fa-arrow-right';
  // أيقونات الأول/الأخير تراعي اتجاه القراءة أيضاً
  const iconFirst = lang === 'ar' ? 'fa-angles-right' : 'fa-angles-left';
  const iconLast = lang === 'ar' ? 'fa-angles-left' : 'fa-angles-right';
  const navBtn = 'btn btn-sm shrink-0 border border-surface2 bg-white text-dark hover:bg-surface2/60';

  return (
    <div
      ref={wrapRef}
      className={`flex-1 min-h-0 w-full flex flex-col ${isFs ? 'bg-slate-900' : ''}`}
      style={{ background: isFs ? '#0f172a' : '#F8FAFC' }}
    >
      {/* شريط الأدوات المكتبي — v49: بأسلوب Office، بكل الأزرار داخل المنصة */}
      <div className="shrink-0 flex items-center gap-1 px-2.5 py-2 border-b border-surface2 bg-white overflow-x-auto">
        <button onClick={() => go(1)} disabled={pageNum <= 1} className={navBtn} title={t('pdfFirst')} aria-label={t('pdfFirst')}>
          <i className={`fas ${iconFirst}`} />
        </button>
        <button onClick={() => go(pageNum - 1)} disabled={pageNum <= 1} className={navBtn} title={t('navPrev')} aria-label={t('navPrev')}>
          <i className={`fas ${iconFlip}`} />
        </button>
        <form onSubmit={jumpInput} className="shrink-0 flex items-center gap-1 text-sm px-1">
          <span className="text-muted text-xs">{t('pdfPageLabel')}</span>
          <input
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ''))}
            onBlur={() => setPageInput(String(pageNum))}
            inputMode="numeric"
            className="w-12 text-center border border-surface2 rounded-lg py-0.5 text-dark text-sm font-bold"
            aria-label={t('pdfPageLabel')}
          />
          <span className="text-muted text-xs">{t('pdfOf')} {numPages}</span>
        </form>
        <button onClick={() => go(pageNum + 1)} disabled={pageNum >= numPages} className={navBtn} title={t('navNext')} aria-label={t('navNext')}>
          <i className={`fas ${iconNext}`} />
        </button>
        <button onClick={() => go(numPages)} disabled={pageNum >= numPages} className={navBtn} title={t('pdfLast')} aria-label={t('pdfLast')}>
          <i className={`fas ${iconLast}`} />
        </button>

        <span className="w-px h-5 bg-surface2 shrink-0 mx-1" />

        {/* v49 — لوحة الصفحات المصغرة (مثل لوحة شرائح PowerPoint) */}
        <button
          onClick={() => setShowThumbs((s) => !s)}
          className={`${navBtn} ${showThumbs ? '!bg-[#00036B] !text-white !border-[#00036B]' : ''}`}
          title={t('pdfThumbs')}
          aria-label={t('pdfThumbs')}
          aria-pressed={showThumbs}
        >
          <i className="fas fa-table-columns" />
        </button>

        <span className="w-px h-5 bg-surface2 shrink-0 mx-1" />

        <button onClick={() => setZoom((z) => Math.max(ZOOM_MIN, +(z - 0.15).toFixed(2)))} className={navBtn} title={t('pdfZoomOut')} aria-label={t('pdfZoomOut')}>
          <i className="fas fa-magnifying-glass-minus" />
        </button>
        <button onClick={() => setZoom(1)} className={`${navBtn} text-xs`} title={t('pdfFitWidth')} aria-label={t('pdfFitWidth')}>
          <i className="fas fa-arrows-left-right-to-line" />
        </button>
        <button onClick={() => setZoom((z) => Math.min(ZOOM_MAX, +(z + 0.15).toFixed(2)))} className={navBtn} title={t('pdfZoomIn')} aria-label={t('pdfZoomIn')}>
          <i className="fas fa-magnifying-glass-plus" />
        </button>
        <button onClick={() => setRotation((r) => (r + 90) % 360)} className={navBtn} title={t('pdfRotate')} aria-label={t('pdfRotate')}>
          <i className="fas fa-rotate" />
        </button>

        <span className="flex-1 min-w-2" />
        {fileName && (
          <span className="hidden md:block text-xs text-muted truncate max-w-[180px] shrink-0" title={fileName}>{fileName}</span>
        )}
        {onDownload && (
          <button onClick={onDownload} className={navBtn} title={t('downloadFile')} aria-label={t('downloadFile')}>
            <i className="fas fa-download" />
          </button>
        )}
        <button onClick={toggleFullscreen} className={navBtn} title={isFs ? t('pdfExitFullscreen') : t('pdfFullscreen')} aria-label={isFs ? t('pdfExitFullscreen') : t('pdfFullscreen')}>
          <i className={`fas ${isFs ? 'fa-compress' : 'fa-expand'}`} />
        </button>
      </div>

      {/* الجسم: لوحة المصغرات (v49) + منطقة الصفحة */}
      <div className="flex-1 min-h-0 flex">
        {showThumbs && state === 'ready' && numPages > 0 && (
          <aside
            className="shrink-0 h-full overflow-y-auto border-surface2 bg-white py-2 px-2 flex flex-col items-center gap-2"
            style={{ width: THUMB_WIDTH + 24, borderInlineEndWidth: '1px', borderInlineEndStyle: 'solid' }}
            aria-label={t('pdfThumbs')}
          >
            {Array.from({ length: Math.min(numPages, 500) }, (_, i) => i + 1).map((i) => (
              <ThumbItem
                key={i}
                doc={docRef.current}
                pageNum={i}
                active={i === pageNum}
                onClick={() => go(i)}
                rotation={rotation}
              />
            ))}
            {numPages > 500 && (
              <p className="text-[10px] text-muted text-center px-1">
                {lang === 'ar' ? `تُعرض مصغرات أول 500 صفحة من ${numPages}` : `Thumbnails limited to first 500 of ${numPages} pages`}
              </p>
            )}
          </aside>
        )}

        <div
          ref={pageAreaRef}
          className="flex-1 min-h-0 overflow-auto flex items-start justify-center p-3 relative"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          {state === 'loading' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white/70 z-10">
              <i className="fas fa-spinner fa-spin text-pri text-3xl" />
              <p className="text-sm text-muted">{lang === 'ar' ? 'جارٍ تحضير المعاينة…' : 'Preparing preview…'}</p>
            </div>
          )}
          <canvas ref={canvasRef} className="rounded-lg shadow-lg bg-white max-w-none" />
        </div>
      </div>

      {/* شريط تمرير سريع بين الصفحات */}
      {state === 'ready' && numPages > 1 && (
        <div className="shrink-0 px-4 py-1.5 border-t border-surface2 bg-white flex items-center gap-3">
          <input
            type="range"
            min={1}
            max={numPages}
            value={pageNum}
            onChange={(e) => go(parseInt(e.target.value, 10))}
            className="flex-1 accent-[#00036B]"
            aria-label={t('pdfPageLabel')}
          />
          <span className="text-[11px] text-muted shrink-0">{pageNum} / {numPages}</span>
        </div>
      )}
    </div>
  );
}
