import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
// v29 — الإجابة المقالية: كتابة نصية + إرفاق ملف (PDF/Word/صورة...)
import EssayAnswerBox, { useAnswerFiles, fileIconFor } from '../../components/EssayAnswerBox';
// v76 — شارة الوقت العائمة الثابتة داخل حاوية منع الغش: تظهر حتى في ملء الشاشة
import ExamTimerPill from '../../components/ExamTimerPill';
// v74 — مرونة الانقطاع: حفظ اللحظة الأخيرة عبر beacon keepalive عند إخفاء الصفحة
import { beaconSaveProgress } from '../../lib/api';

/**
 * b19 — مشغّل الاختبار داخل مشغّل المقرر (بلا مغادرة للصفحة):
 *
 *   ابدأ ← أداء الأسئلة (8 أنواع) ← النتيجة
 *
 * أنواع الأسئلة المدعومة:
 *   single_choice / multiple_choice / true_false  — اختيار (مع خلط اختياري للخيارات)
 *   short_answer / essay                          — نصية (قصيرة/مقالية)
 *   matching                                      — توصيل بين عمودين (قوائم منسدلة)
 *   fill_blank                                    — ملء الفراغات ___
 *   drawing                                       — رسم البيانات على صورة المعلم (canvas)
 *
 * الإعدادات تُحترم من الخادم: الزمن (مؤقّت + تسليم تلقائي)، عدد المحاولات،
 * عدد الأسئلة المعروضة (اختيار عشوائي خادمي لكل محاولة)، خلط الأسئلة/الخيارات
 * (ترتيب المحاولة محفوظ خادمياً فيثبّت عند الاستئناف)، منع الغش.
 */

// ---------- أدوات مساعدة ----------

function fmtTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// خلط ثابت (seeded) — لعرض عمود اليمين في التوصيل بترتيب مختلف لكن ثابت لكل سؤال
function seededShuffle(arr, seedStr) {
  let seed = 0;
  for (let i = 0; i < String(seedStr).length; i++) seed = (seed * 31 + String(seedStr).charCodeAt(i)) >>> 0;
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const j = seed % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// تقسيم نص فراغات: يفصل حول كل ___
function splitBlanks(text) {
  const parts = String(text || '').split('___');
  return parts; // parts.length - 1 = عدد الفراغات
}

// ---------- لوحة الرسم (سؤال الرسم — الطالب يضع البيانات على الصورة) ----------

function DrawingCanvas({ imageUrl, strokes, onChange, readOnly = false, t }) {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const imgRef = useRef(null);
  const drawingRef = useRef(null); // stroke جاري
  const [ready, setReady] = useState(false);
  const [color, setColor] = useState('#dc2626');
  const [width, setWidth] = useState(2.5);

  const strokeList = strokes || [];

  // إعادة الرسم عند أي تغيير
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const box = wrap.getBoundingClientRect();
    if (box.width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(box.width * dpr)) {
      canvas.width = Math.round(box.width * dpr);
      canvas.height = Math.round(box.height * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box.width, box.height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const s of strokeList) {
      if (!s.points?.length) continue;
      ctx.strokeStyle = s.color || '#dc2626';
      ctx.lineWidth = (s.size || 2.5) * 1.4;
      ctx.beginPath();
      s.points.forEach(([nx, ny], i) => {
        const x = nx * box.width, y = ny * box.height;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      if (s.points.length === 1) {
        const [nx, ny] = s.points[0];
        ctx.arc(nx * box.width, ny * box.height, 1.5, 0, Math.PI * 2);
        ctx.fillStyle = s.color || '#dc2626';
        ctx.fill();
      }
      ctx.stroke();
    }
  }, [strokeList]);

  useEffect(() => {
    redraw();
    const ro = new ResizeObserver(() => redraw());
    if (wrapRef.current) ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, [redraw]);

  const posOf = (e) => {
    const box = wrapRef.current.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)),
      Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)),
    ];
  };

  const onPointerDown = (e) => {
    if (readOnly || !onChange) return;
    e.preventDefault();
    canvasRef.current?.setPointerCapture?.(e.pointerId);
    drawingRef.current = { color, size: width, points: [posOf(e)] };
  };
  const onPointerMove = (e) => {
    if (!drawingRef.current) return;
    e.preventDefault();
    drawingRef.current.points.push(posOf(e));
    // رسم مباشر أثناء السحب (أداء أفضل من إعادة رسم كامل)
    redrawLive();
  };
  const onPointerUp = () => {
    if (!drawingRef.current) return;
    const done = drawingRef.current;
    drawingRef.current = null;
    if (done.points.length && onChange) onChange([...strokeList, done]);
  };
  const redrawLive = () => {
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const box = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const ctx = canvas.getContext('2d');
    const s = drawingRef.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.size * 1.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pts = s.points;
    if (pts.length >= 2) {
      ctx.beginPath();
      const [x1, y1] = [pts[pts.length - 2][0] * box.width, pts[pts.length - 2][1] * box.height];
      const [x2, y2] = [pts[pts.length - 1][0] * box.width, pts[pts.length - 1][1] * box.height];
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
  };

  return (
    <div className="space-y-2">
      <div
        ref={wrapRef}
        className="relative w-full rounded-2xl overflow-hidden border border-surface2 bg-white select-none"
        style={{ aspectRatio: '3 / 2', touchAction: readOnly ? 'auto' : 'none' }}
      >
        {imageUrl ? (
          <img
            ref={imgRef}
            src={imageUrl}
            alt=""
            className="absolute inset-0 w-full h-full object-contain pointer-events-none"
            onLoad={() => setReady(true)}
          />
        ) : null}
        <canvas
          ref={canvasRef}
          className={`absolute inset-0 w-full h-full ${readOnly ? '' : 'cursor-crosshair'}`}
          style={{ width: '100%', height: '100%' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerUp}
        />
        {!imageUrl && !strokeList.length && (
          <div className="absolute inset-0 flex items-center justify-center text-surface2">
            <i className="fas fa-chart-line text-5xl" />
          </div>
        )}
      </div>
      {!readOnly && (
        <div className="flex items-center gap-2 flex-wrap">
          {['#dc2626', '#00036B', '#00A291', '#111827'].map(c => (
            <button
              key={c}
              type="button"
              onClick={() => setColor(c)}
              className={`w-7 h-7 rounded-full border-2 transition-all ${color === c ? 'border-dark scale-110' : 'border-transparent'}`}
              style={{ background: c }}
              title={t('quizDrawPen')}
            />
          ))}
          <input
            type="range" min={1} max={6} step={0.5} value={width}
            onChange={e => setWidth(Number(e.target.value))}
            className="w-24 accent-pri"
            title="pen width"
          />
          <button
            type="button"
            onClick={() => onChange?.(strokeList.slice(0, -1))}
            disabled={!strokeList.length}
            className="btn btn-ghost btn-sm"
          >
            <i className="fas fa-rotate-left" />{t('quizUndo')}
          </button>
          <button
            type="button"
            onClick={() => onChange?.([])}
            disabled={!strokeList.length}
            className="btn btn-danger btn-sm"
          >
            <i className="fas fa-eraser" />{t('quizClearDrawing')}
          </button>
        </div>
      )}
      {/* ready تُستخدم لتحفيز إعادة الرسم بعد تحميل الصورة */}
      {ready ? null : null}
    </div>
  );
}

// ---------- المكوّن الرئيسي ----------

export default function QuizPlayer({ quiz, onBack, onFinished }) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const { getTest, startTest, submitTest, saveTestProgress } = useData();

  // quiz: { id, title, description, durationMin, passingScore, attemptsLimit, questionCount, questionsCount, attemptsUsed, bestPercentage, passed, inProgress }
  const [phase, setPhase] = useState('start'); // start | taking | result
  const [testMeta, setTestMeta] = useState(null); // من getTest (بعد الربط بالخادم)
  const [test, setTest] = useState(null); // من startTest (الأسئلة المختارة)
  const [attempt, setAttempt] = useState(null);
  const [responses, setResponses] = useState({});
  // v29 — ملفات الإجابة المرفوعة للأسئلة المقالية (qid → { fileUrl, fileName } | null)
  const fileMgr = useAnswerFiles(attempt);
  const [qIndex, setQIndex] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // v94 — قفل الفتح في تبويب جديد: حجب التبويب الثاني الذي يفتح نفس الاختبار
  const [tabLockedOut, setTabLockedOut] = useState(false);
  const tabIdRef = useRef(`tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);

  const timerRef = useRef(null);
  const takingRef = useRef(null); // حاوية منع الغش
  const antiCheatRef = useRef({
    tabSwitchCount: 0, copyBlockedCount: 0, fullscreenExitCount: 0, events: [], autoSubmitted: false,
  });

  // ---- v74 — مرونة الانقطاع: حفظ تلقائي + نبض حضور + لافتة اتصال + مهلة رجوع ----
  const [offline, setOffline] = useState(false);
  const [graceLeft, setGraceLeft] = useState(null); // ثواني مهلة الرجوع (null = غير مفعّلة)
  const responsesRef = useRef({});     // مرآة الإجابات لأحدث قراءة — يُصلح كلاالاً قديماً كان يُسلّم بالمؤقت إجابات لحظة البدء
  const submittedRef = useRef(false);  // مرآة submitted لصمت النبض بعد التسليم
  const timedRef = useRef(false);
  const saveInFlightRef = useRef(false);
  const savePendingRef = useRef(false);
  const saveDebounceRef = useRef(null);
  const heartbeatRef = useRef(null);
  const graceTimerRef = useRef(null);
  const graceEndsAtRef = useRef(null);
  const lastBeaconRef = useRef(0);

  const questions = useMemo(() => test?.questions || [], [test]);
  const currentQ = questions[qIndex] || null;
  const optionOrders = useMemo(() => attempt?.optionOrders || {}, [attempt]);

  // ---- تحميل معلومات الاختبار (قبل بدء المحاولة — لا تحرق محاولة) ----
  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const meta = await getTest(quiz.id);
        if (alive) setTestMeta(meta);
      } catch (err) {
        show(err.response?.data?.error || t('error'), 'error');
        onBack?.();
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [quiz.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const clearTimer = () => { if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; } };
  useEffect(() => () => clearTimer(), []);

  // v74 — توثيق تعويض الانقطاع في سجل الأحداث (شفافية للطاقم)
  const recordGap = useCallback((sec) => {
    antiCheatRef.current.events.push({ type: 'offline_gap', ts: new Date().toISOString(), sec: Math.round(sec) });
    if (antiCheatRef.current.events.length > 200) antiCheatRef.current.events = antiCheatRef.current.events.slice(-200);
  }, []);

  const fmtDurSec = (sec) => {
    const s = Math.max(1, Math.round(sec));
    if (s < 60) return lang === 'ar' ? `${s} ثانية` : `${s}s`;
    const m = Math.round(s / 60);
    return lang === 'ar' ? `${m} دقيقة` : `${m}m`;
  };

  // v74 — إلغاء مهلة الرجوع (عاد الطالب للاختبار قبل انتهائها)
  const cancelGrace = useCallback(() => {
    graceEndsAtRef.current = null;
    setGraceLeft(null);
    if (graceTimerRef.current) { clearInterval(graceTimerRef.current); graceTimerRef.current = null; }
  }, []);

  // v74 — مهلة رجوع (دقيقة) بدل التسليم الفوري عند تجاوز حد تبديل التبويب:
  // إن عاد الطالب خلالها أُلغي التسليم، والمهلة تتجمد أثناء انقطاع الشبكة
  const startGrace = useCallback(() => {
    show(
      lang === 'ar'
        ? 'تجاوزت حد تبديل التبويب. عُد للاختبار خلال دقيقة وإلا سيُسلَّم تلقائياً — وانقطاع الشبكة لا يُحسب عليك.'
        : "Tab-switch limit reached. Return within 1 minute or it will be submitted — network drops don't count against you.",
      'error'
    );
    graceEndsAtRef.current = Date.now() + 90 * 1000;
    setGraceLeft(90);
    if (graceTimerRef.current) clearInterval(graceTimerRef.current);
    graceTimerRef.current = setInterval(() => {
      if (navigator.onLine === false) {
        graceEndsAtRef.current += 1000; // تجميد المهلة أثناء القطع
        return;
      }
      const left = Math.max(0, Math.ceil((graceEndsAtRef.current - Date.now()) / 1000));
      setGraceLeft(left);
      if (left <= 0) {
        cancelGrace();
        antiCheatRef.current.autoSubmitted = true;
        doSubmit(true, true);
      }
    }, 1000);
  }, [lang, show, cancelGrace]);

  // v74 — مزامنة واحدة: كتابة الإجابات + إعادة ضبط المؤقت من الخادم
  // (الخادم يعوّض زمن القطع منذ آخر نبض فيكمل الطالب باقي وقته عادلاً)
  const syncProgress = useCallback(async () => {
    if (!quiz?.id || submittedRef.current) return;
    if (saveInFlightRef.current) { savePendingRef.current = true; return; }
    saveInFlightRef.current = true;
    try {
      const data = await saveTestProgress(quiz.id, responsesRef.current);
      setOffline(false);
      if (Number(data.compensatedSec) > 0) {
        recordGap(Number(data.compensatedSec));
        show(lang === 'ar'
          ? `عاد الاتصال — رُدّ إليك ${fmtDurSec(data.compensatedSec)} من وقت الاختبار`
          : `Reconnected — ${fmtDurSec(data.compensatedSec)} restored to your time`, 'success');
      }
      if (timedRef.current && typeof data.remainingSec === 'number') {
        setSecondsLeft(Math.max(0, Number(data.remainingSec)));
      }
    } catch (err) {
      // انقطاع شبكة/عطل عابر: لافتة صامتة والنبض يعيد المحاولة — بلا توست مزعج
      if (!err?.response) setOffline(true);
    } finally {
      saveInFlightRef.current = false;
      if (savePendingRef.current && !submittedRef.current) {
        savePendingRef.current = false;
        setTimeout(() => syncProgress(), 300);
      }
    }
  }, [quiz?.id, saveTestProgress, lang, show, recordGap]);

  // ---- منع الغش (أثناء الأداء فقط) ----
  useEffect(() => {
    if (phase !== 'taking') return;
    const ac = antiCheatRef.current;
    const blockIf = test?.blockCopyPaste;
    const detectTab = test?.detectTabSwitch;
    const maxSwitches = test?.maxTabSwitches ?? 3;

    const record = (type) => {
      ac.events.push({ type, ts: new Date().toISOString() });
      if (ac.events.length > 200) ac.events = ac.events.slice(-200);
    };

    const onCopy = (e) => { if (blockIf) { e.preventDefault(); ac.copyBlockedCount++; record('copy_blocked'); } };
    const onCtx = (e) => { if (blockIf) e.preventDefault(); };
    // v74 — المرونة بدل القسوة: انقطاع الشبكة ليس غشاً (offline_hidden لا يُحسب)،
    // وتجاوز الحد يشغّل مهلة رجوع دقيقة تُلغى بالعودة وتتجمد أثناء القطع
    const onVis = () => {
      if (document.visibilityState !== 'hidden') {
        cancelGrace();
        return;
      }
      if (navigator.onLine === false) {
        if (detectTab) record('offline_hidden');
        return;
      }
      if (!detectTab) return;
      ac.tabSwitchCount++;
      record('tab_switch');
      if (maxSwitches > 0 && ac.tabSwitchCount >= maxSwitches && !ac.autoSubmitted) {
        startGrace();
      }
    };
    const onFs = () => {
      if (test?.forceFullscreen && document.fullscreenElement === null && !ac.autoSubmitted) {
        ac.fullscreenExitCount++;
        record('fullscreen_exit');
      }
    };

    // v94 — قفل الفتح في تبويب جديد: حظر فتح أي رابط داخل الاختبار في تبويب
    // جديد (الضغط المركب/الزر الأوسط)، وحظر قائمة الزر الأيمن على الروابط —
    // كل محاولة تُوثّق في سجل الأحداث للطاقم
    const lockNewTabFlag = !!(test?.lockNewTab);
    const onLink = (e) => !!(e.target?.closest?.('a[href]'));
    const blockNewTabClick = (e) => {
      if (!lockNewTabFlag || !onLink(e) || !(e.ctrlKey || e.metaKey || e.shiftKey)) return;
      e.preventDefault();
      e.stopPropagation();
      record('new_tab_blocked');
      show(lang === 'ar' ? 'فتح الروابط في تبويب جديد مقفل أثناء الاختبار' : 'Opening links in a new tab is locked during the test', 'error');
    };
    const blockNewTabAux = (e) => {
      if (!lockNewTabFlag || e.button !== 1 || !onLink(e)) return;
      e.preventDefault();
      e.stopPropagation();
      record('new_tab_blocked');
      show(lang === 'ar' ? 'فتح الروابط في تبويب جديد مقفل أثناء الاختبار' : 'Opening links in a new tab is locked during the test', 'error');
    };
    const blockNewTabCtx = (e) => {
      if (!lockNewTabFlag || !onLink(e)) return;
      e.preventDefault();
      record('new_tab_blocked');
    };

    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('paste', onCopy);
    document.addEventListener('contextmenu', onCtx);
    document.addEventListener('visibilitychange', onVis);
    document.addEventListener('fullscreenchange', onFs);
    // v94 — حرس التبويب الجديد (بالتقاط لنضمن الوقوف قبل المتصفح)
    document.addEventListener('click', blockNewTabClick, true);
    document.addEventListener('auxclick', blockNewTabAux, true);
    document.addEventListener('contextmenu', blockNewTabCtx);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('paste', onCopy);
      document.removeEventListener('contextmenu', onCtx);
      document.removeEventListener('visibilitychange', onVis);
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('click', blockNewTabClick, true);
      document.removeEventListener('auxclick', blockNewTabAux, true);
      document.removeEventListener('contextmenu', blockNewTabCtx);
    };
  }, [phase, cancelGrace, startGrace]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- v94 — قفل الاختبار على تبويب واحد (تشكبوكس «قفل الفتح في تبويب جديد») ----
  // نفس قفل TakeTest: نبض ثانيتين في localStorage — التبويب الثاني يُحجب
  // بشاشة أمان، والمتقادم (60 ثانية = تبويب مات فعلاً) يتسلّمه الثاني.
  useEffect(() => {
    const lockNewTabActive = !!(test?.lockNewTab || testMeta?.lockNewTab);
    if (!lockNewTabActive || phase === 'result' || submittedRef.current) return undefined;
    const key = `ka_test_lock_${quiz.id}`;
    const myTab = tabIdRef.current;
    const read = () => {
      try {
        const raw = window.localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
      } catch { return null; }
    };
    const write = (obj) => {
      try { window.localStorage.setItem(key, JSON.stringify(obj)); } catch { /* ignore */ }
    };
    const release = () => {
      try {
        const cur = read();
        if (cur && cur.tabId === myTab) window.localStorage.removeItem(key);
      } catch { /* ignore */ }
    };
    const acquire = () => {
      const cur = read();
      if (cur && cur.tabId === myTab) return true;
      if (!cur || (Date.now() - (cur.ts || 0)) > 60000) {
        write({ tabId: myTab, ts: Date.now() });
        setTabLockedOut(false);
        return true;
      }
      setTabLockedOut(true);
      return false;
    };
    acquire();
    const h = setInterval(() => {
      if (acquire()) write({ tabId: myTab, ts: Date.now() });
    }, 2000);
    const onPageHide = () => release();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      clearInterval(h);
      window.removeEventListener('pagehide', onPageHide);
      release();
    };
  }, [quiz.id, test?.lockNewTab, testMeta?.lockNewTab, phase]);

  // ---- بدء (أو استئناف) المحاولة ----
  const handleStart = async () => {
    setLoading(true);
    try {
      const data = await startTest(quiz.id);
      setTest(data.test);
      setAttempt(data.attempt);
      // استئناف: ملء الإجابات السابقة
      const pre = {};
      for (const ans of (data.attempt.answers || [])) pre[ans.questionId] = ans.response;
      setResponses(pre);
      responsesRef.current = pre; // v74 — مرآة الإجابات للتسليم والنبض
      submittedRef.current = false;
      // v29 — استئناف: استرجاع الملفات المرفقة سابقاً للأسئلة المقالية
      fileMgr.hydrate(data.attempt.answers);
      setQIndex(0);
      setResult(null);
      antiCheatRef.current = { tabSwitchCount: 0, copyBlockedCount: 0, fullscreenExitCount: 0, events: [], autoSubmitted: false };
      // المؤقّت — v74: الوقت المتبقي من الخادم (المصدر الوحيد للحقيقة) بعد
      // تعويض انقطاعات سابقة، والاحتياطي الحساب القديم
      timedRef.current = data.test.durationMin > 0;
      if (data.test.durationMin > 0) {
        const serverLeft = Number(data.remainingSec);
        const left = Number.isFinite(serverLeft) && serverLeft >= 0
          ? serverLeft
          : Math.max(0, Math.floor(
              (new Date(data.attempt.startedAt).getTime() + data.test.durationMin * 60 * 1000 - Date.now()) / 1000
            ));
        setSecondsLeft(left);
        clearTimer();
        timerRef.current = setInterval(() => {
          setSecondsLeft(prev => {
            if (prev === null) return prev;
            if (prev <= 1) {
              clearTimer();
              antiCheatRef.current.autoSubmitted = true;
              doSubmit(true, true);
              return 0;
            }
            return prev - 1;
          });
        }, 1000);
      } else {
        setSecondsLeft(null);
      }

      // v74 — إن رُدّ وقت لانقطاع سابق (استئناف بعد قطع) أعلِم الطالب بشفافية
      if (Number(data.compensatedSec) > 0) {
        recordGap(Number(data.compensatedSec));
        show(lang === 'ar'
          ? `أُعيد إليك ${fmtDurSec(data.compensatedSec)} من وقتك عن فترة الانقطاع السابقة`
          : `Restored ${fmtDurSec(data.compensatedSec)} of your time for the earlier drop`, 'info');
      }
      if (data.test.forceFullscreen) {
        takingRef.current?.requestFullscreen?.().catch(() => {});
      }
      setPhase('taking');
    } catch (err) {
      show(err.response?.data?.error || t('testCannotStart'), 'error');
    } finally {
      setLoading(false);
    }
  };

  // ---- التسليم ----
  const doSubmit = useCallback(async (auto = false, fromTimer = false) => {
    setSubmitting(true);
    clearTimer();
    try {
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      // v29 — انتظار أي رفع ملف جارٍ حتى لا يضيع ملف إجابة عند التسليم التلقائي
      const answerFiles = await fileMgr.awaitAll();
      const ac = antiCheatRef.current;
      if (auto && !ac.autoSubmitted) ac.autoSubmitted = true;
      const resp = await submitTest(quiz.id, responsesRef.current, { // v74 — أحدث قراءة دائماً
        tabSwitchCount: ac.tabSwitchCount,
        copyBlockedCount: ac.copyBlockedCount,
        fullscreenExitCount: ac.fullscreenExitCount,
        events: ac.events,
        autoSubmitted: ac.autoSubmitted || auto,
      }, answerFiles);
      setResult(resp);
      setAttempt(resp.attempt);
      setPhase('result');
      submittedRef.current = true; // v74 — صمت النبض/الحفظ بعد التسليم
      cancelGrace();
      if (heartbeatRef.current) { clearInterval(heartbeatRef.current); heartbeatRef.current = null; }
      if (saveDebounceRef.current) { clearTimeout(saveDebounceRef.current); saveDebounceRef.current = null; }
      onFinished?.(resp); // يخبر CourseViewer بتحديث التقدم فوراً
      show(fromTimer ? (lang === 'ar' ? 'انتهى الوقت — تم التسليم تلقائياً' : 'Time is up — submitted automatically') : t('testSubmitted'), 'success');
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
      if (fromTimer) setPhase('result');
    } finally {
      setSubmitting(false);
    }
  }, [quiz.id, responses, submitTest, show, t, lang, onFinished, fileMgr]);

  // v29 — هل السؤال مُجاب؟ المقالي: نص مكتوب أو ملف مرفق
  const qAnswered = (q) => (q.type === 'essay'
    ? fileMgr.isAnsweredWithFile(q.id, responses[q.id])
    : isAnswered(responses[q.id]));

  const needsSubmitConfirm = () => {
    const unanswered = questions.filter(q => !qAnswered(q)).length;
    return unanswered > 0;
  };

  const requestSubmit = () => {
    if (needsSubmitConfirm()) setConfirmOpen(true);
    else doSubmit();
  };

  // ---- تحديث إجابة سؤال ----
  const setResponse = (qid, value) => setResponses(prev => {
    const next = { ...prev, [qid]: value };
    responsesRef.current = next; // v74 — أحدث قراءة دائماً للتسليم والنبض
    return next;
  });

  // ---- v74 — حفظ تلقائي: تثبيت ثانيتين بعد كل تغيير إجابة ----
  useEffect(() => {
    if (phase !== 'taking') return;
    if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
    saveDebounceRef.current = setTimeout(() => syncProgress(), 2000);
    return () => { if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current); };
  }, [responses, phase, syncProgress]);

  // ---- v74 — نبض حضور كل 25 ثانية (يحمل الإجابات ويعيد ضبط الوقت من الخادم) ----
  useEffect(() => {
    if (phase !== 'taking') return;
    heartbeatRef.current = setInterval(() => syncProgress(), 25000);
    return () => { if (heartbeatRef.current) clearInterval(heartbeatRef.current); };
  }, [phase, syncProgress]);

  // ---- v74 — لافتة الاتصال: قطع/عودة الشبكة مع مزامنة فورية عند العودة ----
  useEffect(() => {
    const goOffline = () => setOffline(true);
    const goOnline = () => { setOffline(false); syncProgress(); };
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, [syncProgress]);

  // ---- v74 — حفظ اللحظة الأخيرة عند إخفاء الصفحة/الخروج منها (beacon) ----
  useEffect(() => {
    if (phase !== 'taking') return;
    const flush = () => {
      const now = Date.now();
      if (now - lastBeaconRef.current < 3000) return;
      lastBeaconRef.current = now;
      beaconSaveProgress(quiz?.id, responsesRef.current);
    };
    const onVis = () => { if (document.hidden) flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [phase, quiz?.id]);

  // ---- v74 — تنظيف المؤقتات الجديدة عند التفكيك ----
  useEffect(() => () => {
    if (graceTimerRef.current) clearInterval(graceTimerRef.current);
    if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
    if (heartbeatRef.current) clearInterval(heartbeatRef.current);
  }, []);

  // ---- محاولة أخرى ----
  const attemptsLeft = () => {
    const limit = testMeta?.attemptsLimit ?? quiz?.attemptsLimit ?? 1;
    const used = quiz?.attemptsUsed || 0;
    // v53 — السقف الفعلي يشمل المنح الإضافية الممنوحة للطالب
    const extra = quiz?.extraAttempts || 0;
    if (!limit || limit === 0) return true; // غير محدود
    return used < limit + extra;
  };

  // ================================================================
  // العرض
  // ================================================================
  if (loading) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center">
        <i className="fas fa-spinner fa-spin text-pri text-3xl" />
      </div>
    );
  }

  const title = (testMeta?.title || quiz.title)?.[lang] || quiz.title?.ar || '';

  // ---------- v94 — حجب التبويب الثاني: الاختبار مفتوح في تبويب آخر ----------
  // شاشة حجب كاملة بلا أداء — تزول تلقائياً عند إغلاق التبويب الآخر
  if (tabLockedOut && phase !== 'result') {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center p-6">
        <div className="bg-white rounded-3xl p-8 max-w-md w-full text-center border-2 border-rose-100 shadow-lg">
          <div className="w-20 h-20 mx-auto mb-4 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-lock text-rose2 text-3xl" />
          </div>
          <h3 className="text-xl font-black text-dark mb-2">
            {lang === 'ar' ? 'الاختبار مفتوح في تبويب آخر' : 'Test Is Open in Another Tab'}
          </h3>
          <p className="text-muted mb-2">
            {lang === 'ar'
              ? 'هذا الاختبار مقفل على تبويب واحد فقط. أغلق التبويب الآخر المفتوح للاختبار ثم عد إلى هنا.'
              : 'This test is locked to a single tab. Close the other tab where the test is open, then come back here.'}
          </p>
          <p className="text-xs text-muted">
            {lang === 'ar' ? 'إن أُغلق التبويب الآخر فعلًا سيُفتح الاختبار هنا تلقائيًا خلال لحظات.' : 'If the other tab is already closed, the test will unlock here automatically within moments.'}
          </p>
        </div>
      </div>
    );
  }

  // ---------- شاشة النتيجة ----------
  if (phase === 'result' && result) {
    const a = result.attempt || {};
    const graded = a.status === 'graded';
    const pct = Math.round(a.percentage || 0);
    const showAnswers = !!testMeta?.showAnswers;
    return (
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-6 py-8">
          {/* درجة */}
          <div className={`rounded-3xl p-8 text-center border-2 ${graded && a.passed ? 'bg-em2-50 border-em2-100' : graded ? 'bg-rose-50 border-rose-200' : 'bg-acc-50 border-acc-100'}`}>
            <div className={`w-24 h-24 mx-auto rounded-full flex items-center justify-center text-2xl font-black text-white mb-4 ${graded && a.passed ? 'bg-em2' : graded ? 'bg-rose-500' : 'bg-acc'}`}>
              {pct}%
            </div>
            <h2 className="text-xl font-black text-dark">{title}</h2>
            {graded ? (
              <p className={`mt-2 font-bold ${a.passed ? 'text-em2-dark' : 'text-rose-700'}`}>
                <i className={`fas ${a.passed ? 'fa-circle-check' : 'fa-circle-xmark'} me-2`} />
                {a.passed ? t('quizPassed') : t('quizFailed')}
              </p>
            ) : (
              <p className="mt-2 font-bold text-acc-dark">
                <i className="fas fa-hourglass-half me-2" />{t('quizPendingGrading')}
              </p>
            )}
            {/* v77 — درجة ونسبة النجاح المطلوبة حسب إعدادات الاختبار
                (الدرجة تظهر فقط حين تتوفر الدرجة الكلية للمحاولة) */}
            <p className="text-muted text-sm mt-2">
              {t('totalScore')}: <b className="text-dark">{a.score ?? 0}</b> / {a.maxScore ?? 0}
              {(a.maxScore ?? 0) > 0 && (
                <>
                  {' · '}
                  {lang === 'ar' ? 'درجة النجاح المطلوبة' : 'Required to pass'}:{' '}
                  <b className="text-dark">
                    {Math.ceil(((testMeta?.passingScore ?? quiz.passingScore) / 100) * (a.maxScore ?? 0))}{' '}
                    {lang === 'ar' ? 'من' : 'of'} {a.maxScore ?? 0}
                  </b>
                </>
              )}
              {' · '}
              {lang === 'ar' ? 'نسبة النجاح المطلوبة' : 'Required rate'}: {testMeta?.passingScore ?? quiz.passingScore}%
            </p>
          </div>

          {/* تفصيل الأسئلة (إن كان عرض الإجابات مفعلاً) */}
          {showAnswers && (a.answers?.length || 0) > 0 && (
            <div className="mt-6 space-y-4">
              <h3 className="font-extrabold text-dark"><i className="fas fa-list-check text-pri me-2" />{t('quizQuestionsPool')}</h3>
              {a.answers.map((ans, i) => (
                <ResultQuestion key={ans.id || i} ans={ans} idx={i} lang={lang} t={t} />
              ))}
            </div>
          )}

          {/* أزرار */}
          <div className="mt-8 flex items-center justify-center gap-3 flex-wrap">
            {graded && attemptsLeft() && (
              <button onClick={handleStart} disabled={submitting} className="btn btn-pri">
                <i className="fas fa-rotate-right" />{t('quizRetake')}
              </button>
            )}
            <button onClick={() => onBack?.()} className="btn btn-acc">
              {t('quizContinue')}<i className={`fas ${lang === 'ar' ? 'fa-arrow-left' : 'fa-arrow-right'} ms-2`} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ---------- شاشة الأداء ----------
  if (phase === 'taking' && currentQ) {
    const total = questions.length;
    const answeredCount = questions.filter(qAnswered).length;
    return (
      <div ref={takingRef} className="flex-1 min-h-0 flex flex-col" onCopy={(e) => test?.blockCopyPaste && e.preventDefault()}>
        {/* v76 — شارة الوقت العائمة الثابتة داخل حاوية منع الغش (top-24 فوق الرأس):
            كونها داخل هذه الحاوية يجعلها مرئية في ملء الشاشة، وثباتها fixed يجعلها
            فوق الأسئلة مهما تمرّر الطالب — وتبديل الاختبار بلا وقت لا يرسمها */}
        <ExamTimerPill secondsLeft={secondsLeft} topClass="top-24" />
        {/* رأس الأداء: مؤقّت + تقدم */}
        <div className="shrink-0 border-b border-surface2 px-4 py-2.5 flex items-center gap-3 bg-surface/50">
          <div className="flex items-center gap-1.5">
            {questions.map((q, i) => (
              <button
                key={q.id}
                onClick={() => setQIndex(i)}
                className={`w-2.5 h-2.5 rounded-full transition-all ${i === qIndex ? 'bg-pri scale-125' : qAnswered(q) ? 'bg-em2' : 'bg-slate-300'}`}
                title={`${t('quizQuestionOf')} ${i + 1}`}
              />
            ))}
          </div>
          <div className="flex-1 min-w-0 text-center">
            <span className="text-xs font-extrabold text-muted">
              {t('quizQuestionOf')} {qIndex + 1} {lang === 'ar' ? 'من' : 'of'} {total} · {answeredCount}/{total}
            </span>
          </div>
          {/* v76 — بقيت شارة «بلا وقت ∞» فقط لغير المحدّدة بوقت: شارة الاختبارات
              المحدّدة بوقت حذفت من الرأس لأنها صارت مكرّرة مع الشارة العائمة */}
          {secondsLeft === null && (
            <span className="px-3 py-1 rounded-xl bg-surface2 text-muted font-bold text-xs">
              <i className="fas fa-infinity me-1.5" />{t('quizNoTime')}
            </span>
          )}
        </div>

        {/* v74 — لافتة الانقطاع: أكمل عادي وكل شيء يُزامن تلقائياً عند العودة */}
        {offline && (
          <div className="shrink-0 mx-4 mt-2 rounded-2xl border border-acc-100 bg-acc-50 px-4 py-2.5 text-acc-dark font-bold text-xs anim-fade">
            <i className="fas fa-wifi me-2" />
            {lang === 'ar'
              ? 'انقطع الاتصال — لا تقلق: إجاباتك محفوظة حتى الآن، وعند عودة الشبكة يُزامن كل شيء تلقائياً ويُرد إليك باقي وقتك.'
              : "Connection lost — don't worry: your answers are saved so far, and everything syncs automatically (with your time restored) when the network returns."}
          </div>
        )}

        {/* v74 — مهلة الرجوع: عدّاد مرئي قبل التسليم الإجباري بدل التسليم الفوري */}
        {graceLeft !== null && (
          <div className="shrink-0 mx-4 mt-2 rounded-2xl border bg-rose2-50 px-4 py-2.5 text-rose2 font-bold text-xs anim-fade">
            <i className="fas fa-hourglass-half me-2" />
            {lang === 'ar'
              ? `عُد للاختبار خلال ${graceLeft} ثانية وإلا سيُسلَّم تلقائياً — وانقطاع الشبكة يجمّد العدّاد ولا يُحسب عليك.`
              : `Return within ${graceLeft}s or the test will be submitted — network drops freeze this countdown and never count against you.`}
          </div>
        )}

        {/* السؤال */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="max-w-3xl mx-auto px-6 py-6">
            <div className="flex items-center gap-2 mb-2">
              <span className="px-2.5 py-0.5 rounded-full bg-pri-50 text-pri text-[11px] font-extrabold">
                {typeLabel(currentQ.type, t)}
              </span>
              <span className="text-[11px] text-muted font-bold">
                <i className="fas fa-star text-acc me-1" />{currentQ.points} {lang === 'ar' ? 'درجات' : 'pts'}
              </span>
            </div>
            <h3 className="text-[17px] font-extrabold text-dark leading-relaxed whitespace-pre-wrap">
              {currentQ.text?.[lang] || currentQ.text?.ar}
            </h3>
            {currentQ.hint?.[lang] && (
              <p className="mt-2 text-xs text-acc-dark bg-acc-50 border border-acc-100 rounded-xl px-3 py-2">
                <i className="fas fa-lightbulb me-1.5" />{currentQ.hint[lang]}
              </p>
            )}

            <div className="mt-5">
              <QuestionRenderer
                q={currentQ}
                lang={lang}
                t={t}
                value={responses[currentQ.id]}
                optionOrder={optionOrders[currentQ.id] || null}
                onChange={(v) => setResponse(currentQ.id, v)}
                fileMgr={fileMgr}
              />
            </div>
          </div>
        </div>

        {/* تذييل: تنقل + تسليم */}
        <div className="shrink-0 border-t border-surface2 bg-white px-4 py-3 flex items-center justify-between gap-3">
          <button onClick={() => setQIndex(i => Math.max(0, i - 1))} disabled={qIndex === 0} className="btn btn-ghost btn-sm">
            <i className={`fas ${lang === 'ar' ? 'fa-chevron-right' : 'fa-chevron-left'}`} />{t('quizPrevQ')}
          </button>
          {qIndex < total - 1 ? (
            <button onClick={() => setQIndex(i => Math.min(total - 1, i + 1))} className="btn btn-pri btn-sm">
              {t('quizNextQ')}<i className={`fas ${lang === 'ar' ? 'fa-chevron-left' : 'fa-chevron-right'} ms-1.5`} />
            </button>
          ) : (
            <button onClick={requestSubmit} disabled={submitting} className="btn text-white px-6 btn-sm" style={{ background: '#00036B' }}>
              {submitting ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-paper-plane" />{t('quizSubmit')}</>}
            </button>
          )}
        </div>

        {/* تأكيد التسليم مع أسئلة متروكة */}
        {confirmOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-6" style={{ background: 'rgba(15,23,42,0.55)' }} onClick={() => setConfirmOpen(false)}>
            <div className="bg-white rounded-3xl p-6 max-w-md w-full" onClick={e => e.stopPropagation()}>
              <div className="w-14 h-14 rounded-2xl bg-acc-50 text-acc-dark flex items-center justify-center text-2xl mb-3 mx-auto">
                <i className="fas fa-triangle-exclamation" />
              </div>
              <p className="font-extrabold text-dark text-center">
                {lang === 'ar' ? 'لديك أسئلة لم تُجب عليها بعد' : 'You have unanswered questions'}
              </p>
              <p className="text-muted text-sm text-center mt-2">{t('confirmSubmit')}</p>
              <div className="flex gap-3 mt-5">
                <button onClick={() => setConfirmOpen(false)} className="btn btn-ghost flex-1">{t('cancel')}</button>
                <button onClick={() => { setConfirmOpen(false); doSubmit(); }} disabled={submitting} className="btn btn-pri flex-1">
                  {submitting ? <i className="fas fa-spinner fa-spin" /> : t('quizSubmit')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ---------- شاشة البداية ----------
  const meta = testMeta || quiz;
  const poolCount = testMeta?.questions?.length ?? quiz.questionsCount ?? 0;
  const showCount = meta.questionCount > 0 ? Math.min(meta.questionCount, poolCount) : poolCount;
  const limit = meta.attemptsLimit ?? 1;
  const used = quiz.attemptsUsed || 0;
  // v53 — المنح الإضافية المعروضة في بطاقة المحاولات وتلميح المنح
  const extra = quiz.extraAttempts || 0;
  const isResume = quiz.inProgress;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="max-w-3xl mx-auto px-6 py-8">
        <div className="text-center mb-6">
          <div className="w-16 h-16 mx-auto rounded-3xl bg-pri-50 text-pri flex items-center justify-center text-2xl mb-3">
            <i className="fas fa-clipboard-question" />
          </div>
          <h2 className="text-2xl font-black text-dark">{title}</h2>
          {meta.description?.[lang] && (
            <p className="text-muted text-sm mt-2 whitespace-pre-wrap max-w-xl mx-auto">{meta.description[lang]}</p>
          )}
        </div>

        {/* بطاقات المعلومات */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
          <InfoCard icon="fa-list-ol" label={t('quizQuestionsPool')} value={`${showCount}${meta.questionCount > 0 && poolCount > showCount ? ` / ${poolCount}` : ''}`} />
          <InfoCard icon="fa-clock" label={t('quizDuration')} value={meta.durationMin > 0 ? `${meta.durationMin} ${t('quizMinutes')}` : t('quizNoTime')} />
          <InfoCard icon="fa-flag-checkered" label={t('quizPassing')} value={`${meta.passingScore ?? 50}%`} />
          <InfoCard icon="fa-rotate-right" label={t('quizAttemptsInfo')} value={`${used}${limit > 0 ? ` / ${limit + extra}` : ''}`} />
        </div>

        {meta.questionCount > 0 && poolCount > meta.questionCount && (
          <p className="text-xs text-pri bg-pri-50 rounded-xl px-3 py-2 mb-4 text-center font-bold">
            <i className="fas fa-shuffle me-1.5" />{t('quizRandomHint')}
          </p>
        )}
        {hasManualQuestions(testMeta) && (
          <p className="text-xs text-acc-dark bg-acc-50 border border-acc-100 rounded-xl px-3 py-2 mb-4">
            <i className="fas fa-pen-fancy me-1.5" />{t('quizHasManualNote')}
          </p>
        )}
        {quiz.bestPercentage > 0 && (
          <p className="text-xs text-muted mb-4 text-center font-bold">
            <i className="fas fa-medal text-acc me-1.5" />{t('quizBestScore')}: {quiz.bestPercentage}%
          </p>
        )}
        {/* v53 — تلميح: مُنحت محاولات إضافية من المعلم */}
        {extra > 0 && (
          <p className="text-xs text-pri bg-pri-50 rounded-xl px-3 py-2 mb-4 text-center font-bold">
            <i className="fas fa-rotate-right me-1.5" />
            {lang === 'ar' ? `مُنحت ${extra} ${extra === 1 ? 'محاولة إضافية' : 'محاولات إضافية'} من المعلم` : `You were granted ${extra} extra attempt(s) by your teacher`}
          </p>
        )}

        <div className="flex items-center justify-center gap-3">
          <button onClick={handleStart} disabled={submitting} className="btn text-white px-8 py-3 text-base" style={{ background: '#00036B' }}>
            <i className={`fas ${isResume ? 'fa-play' : 'fa-flag-checkered'}`} />
            {isResume ? t('quizResume') : t('quizStart')}
          </button>
          <button onClick={() => onBack?.()} className="btn btn-ghost">{t('cancel')}</button>
        </div>
      </div>
    </div>
  );
}

// ---------- عناصر مساعدة للعرض ----------

function InfoCard({ icon, label, value }) {
  return (
    <div className="rounded-2xl border border-surface2 bg-surface/40 p-3.5 text-center">
      <i className={`fas ${icon} text-pri text-lg mb-1.5`} />
      <p className="text-[11px] text-muted font-bold">{label}</p>
      <p className="text-sm font-black text-dark mt-0.5">{value}</p>
    </div>
  );
}

function isAnswered(r) {
  return !(r === undefined || r === null || r === ''
    || (Array.isArray(r) && r.every(v => v === null || v === undefined || v === '')));
}

function typeLabel(type, t) {
  const map = {
    single_choice: 'questionTypeSingleChoice',
    multiple_choice: 'questionTypeMultipleChoice',
    true_false: 'questionTypeTrueFalse',
    short_answer: 'questionTypeShortAnswer',
    essay: 'questionTypeEssay',
    matching: 'questionTypeMatching',
    fill_blank: 'questionTypeFillBlank',
    drawing: 'questionTypeDrawing',
  };
  return t(map[type] || type);
}

function hasManualQuestions(testMeta) {
  return (testMeta?.questions || []).some(q => q.type === 'essay' || q.type === 'drawing');
}

/** محرّك عرض السؤال أثناء الأداء */
function QuestionRenderer({ q, lang, t, value, optionOrder, onChange, fileMgr }) {
  const text = q.text?.[lang] || q.text?.ar || '';

  // --- اختيار من متعدد / صح وخطأ ---
  if (q.type === 'single_choice' || q.type === 'true_false' || q.type === 'multiple_choice') {
    const opts = q.options || [];
    // ترتيب العرض: displayed[i] = original[perm[i]] — العميل يرسل الفهرس الأصلي
    const perm = optionOrder && opts.length > 1 ? optionOrder : opts.map((_, i) => i);
    const multi = q.type === 'multiple_choice';
    const selected = multi ? (Array.isArray(value) ? value : []) : (value === undefined || value === null ? -1 : Number(value));
    return (
      <div className="space-y-2.5">
        {perm.map((origIdx, dispIdx) => {
          const opt = opts[origIdx];
          if (!opt) return null;
          const optText = opt?.[lang] || opt?.ar || '';
          const isSel = multi ? selected.includes(origIdx) : selected === origIdx;
          return (
            <button
              key={`${origIdx}`}
              type="button"
              onClick={() => {
                if (multi) {
                  const next = isSel ? selected.filter(x => x !== origIdx) : [...selected, origIdx];
                  onChange(next);
                } else {
                  onChange(origIdx);
                }
              }}
              className={`w-full flex items-center gap-3 rounded-2xl border-2 px-4 py-3 text-start transition-all ${isSel ? 'border-pri bg-pri-50' : 'border-surface2 bg-white hover:border-pri/40'}`}
            >
              <span className={`w-6 h-6 rounded-full shrink-0 flex items-center justify-center text-xs font-black ${multi ? 'rounded-lg' : ''} ${isSel ? 'bg-pri text-white' : 'border-2 border-slate-300 text-slate-400'}`}>
                {isSel ? <i className={`fas ${multi ? 'fa-check' : 'fa-dot'}`} /> : String.fromCharCode(65 + dispIdx)}
              </span>
              <span className="flex-1 font-bold text-dark text-[14.5px]">{optText}</span>
            </button>
          );
        })}
      </div>
    );
  }

  // --- إجابة قصيرة ---
  if (q.type === 'short_answer') {
    return (
      <input
        className="field-input !py-3 text-[15px]"
        value={typeof value === 'string' ? value : (value ?? '')}
        onChange={e => onChange(e.target.value)}
        placeholder={t('quizFillPlaceholder')}
      />
    );
  }

  // --- مقالي (v29 — كتابة نصية + إرفاق ملف PDF/Word/صورة... أو الاثنين معاً) ---
  if (q.type === 'essay') {
    return (
      <EssayAnswerBox
        text={value}
        onText={onChange}
        file={fileMgr?.files[q.id]}
        uploadingFile={!!fileMgr?.uploading?.[q.id]}
        onPick={(f) => fileMgr?.pick(q.id, f)}
        onRemove={() => fileMgr?.remove(q.id)}
        placeholder={t('quizEssayPlaceholder')}
      />
    );
  }

  // --- توصيل بين عمودين ---
  if (q.type === 'matching') {
    const opts = q.options || { left: [], right: [] };
    const left = Array.isArray(opts.left) ? opts.left : [];
    const right = Array.isArray(opts.right) ? opts.right : [];
    // عرض اليمين بترتيب مخلوط ثابت (لا يؤثر على التصحيح — نرسل الفهرس الأصلي)
    const displayOrder = useMemo(() => seededShuffle(right.map((_, i) => i), q.id), [q.id, right.length]);
    const resp = Array.isArray(value) ? value : left.map(() => null);
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2.5">
          {left.map((l, i) => {
            const lText = l?.[lang] || l?.ar || '';
            const chosen = resp[i];
            return (
              <div key={i} className="rounded-2xl border-2 border-surface2 bg-white p-3">
                <p className="font-bold text-dark text-sm mb-2">
                  <span className="inline-flex w-6 h-6 rounded-lg bg-pri-50 text-pri items-center justify-center text-xs font-black me-2">{i + 1}</span>
                  {lText}
                </p>
                <select
                  className="field-input !py-2 text-sm"
                  value={chosen === null || chosen === undefined ? '' : String(chosen)}
                  onChange={e => {
                    const next = [...resp];
                    next[i] = e.target.value === '' ? null : Number(e.target.value);
                    onChange(next);
                  }}
                >
                  <option value="">{t('quizMatchSelect')}</option>
                  {displayOrder.map(origIdx => {
                    const r = right[origIdx];
                    return <option key={origIdx} value={String(origIdx)}>{r?.[lang] || r?.ar}</option>;
                  })}
                </select>
              </div>
            );
          })}
        </div>
        <div className="space-y-2.5">
          {displayOrder.map((origIdx, disp) => {
            const r = right[origIdx];
            return (
              <div key={origIdx} className="rounded-2xl border border-surface2 bg-surface/50 p-3">
                <p className="font-bold text-dark text-sm">
                  <span className="inline-flex w-6 h-6 rounded-lg bg-surface2 text-muted items-center justify-center text-xs font-black me-2">{String.fromCharCode(65 + disp)}</span>
                  {r?.[lang] || r?.ar}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // --- ملء الفراغات ---
  if (q.type === 'fill_blank') {
    const parts = splitBlanks(text);
    const blankCount = parts.length - 1;
    const resp = Array.isArray(value) ? value : Array(blankCount).fill('');
    if (blankCount === 0) {
      return <p className="text-xs text-acc-dark bg-acc-50 rounded-xl px-3 py-2">{t('quizNoBlanksWarn')}</p>;
    }
    return (
      <div className="space-y-3">
        <p className="text-[15px] font-bold text-dark leading-loose">
          {parts.map((seg, i) => (
            <span key={i}>
              {seg}
              {i < blankCount && (
                <input
                  className="field-input !py-1.5 !w-40 mx-1 inline-block text-sm"
                  value={resp[i] ?? ''}
                  onChange={e => {
                    const next = [...resp];
                    next[i] = e.target.value;
                    onChange(next);
                  }}
                  placeholder={`${t('quizBlankN')} ${i + 1}`}
                />
              )}
            </span>
          ))}
        </p>
      </div>
    );
  }

  // --- رسم على صورة ---
  if (q.type === 'drawing') {
    let strokes = [];
    try { strokes = Array.isArray(value) ? value : (value ? JSON.parse(value) : []); } catch { strokes = []; }
    return (
      <div>
        <p className="text-xs text-muted mb-2"><i className="fas fa-pen-nib me-1.5 text-pri" />{t('quizDrawHint')}</p>
        <DrawingCanvas
          imageUrl={q.imageUrl}
          strokes={strokes}
          onChange={(next) => onChange(next)}
        />
      </div>
    );
  }

  return <p className="text-muted text-sm">—</p>;
}

/** عرض سؤال في شاشة النتيجة (مع الإجابة الصحيحة إن سمح المعلم) */
function ResultQuestion({ ans, idx, lang, t }) {
  const q = ans.question || {};
  const text = q.text?.[lang] || q.text?.ar || '';
  const correct = q.correctAnswer;
  const resp = ans.response;
  const state = ans.isCorrect === true ? 'ok' : ans.isCorrect === false ? 'bad' : 'na';

  const renderAnswer = () => {
    switch (q.type) {
      case 'single_choice':
      case 'true_false':
        return {
          student: resp !== null && resp !== undefined ? (q.options?.[Number(resp)]?.[lang] || q.options?.[Number(resp)]?.ar || '—') : '—',
          correct: correct !== null && correct !== undefined ? (q.options?.[Number(correct)]?.[lang] || q.options?.[Number(correct)]?.ar || '—') : null,
        };
      case 'multiple_choice':
        return {
          student: Array.isArray(resp) && resp.length ? resp.map(i => q.options?.[Number(i)]?.[lang] || q.options?.[Number(i)]?.ar).filter(Boolean).join('، ') : '—',
          correct: Array.isArray(correct) && correct.length ? correct.map(i => q.options?.[Number(i)]?.[lang] || q.options?.[Number(i)]?.ar).filter(Boolean).join('، ') : null,
        };
      case 'matching': {
        const left = q.options?.left || [];
        const right = q.options?.right || [];
        const fmt = (arr) => Array.isArray(arr) ? arr.map((v, i) => `${left[i]?.[lang] || left[i]?.ar || i + 1} → ${v === null || v === undefined ? '—' : (right[Number(v)]?.[lang] || right[Number(v)]?.ar || '—')}`).join(' | ') : '—';
        const identity = left.map((_, i) => i);
        return { student: fmt(resp), correct: fmt(identity) };
      }
      case 'fill_blank': {
        const fmt = (arr) => Array.isArray(arr) ? arr.map((v, i) => `${t('quizBlankN')} ${i + 1}: ${v || '—'}`).join(' · ') : String(resp ?? '—');
        return { student: fmt(resp), correct: fmt(correct) };
      }
      case 'drawing':
        return { student: null, correct: null, drawing: true };
      default:
        return { student: typeof resp === 'string' ? resp : '—', correct: null };
    }
  };
  const a = renderAnswer();

  return (
    <div className={`rounded-2xl border-2 p-4 ${state === 'ok' ? 'border-em2-100 bg-em2-50/50' : state === 'bad' ? 'border-rose-200 bg-rose-50/50' : 'border-surface2 bg-surface/40'}`}>
      <div className="flex items-start gap-2.5">
        <span className={`w-6 h-6 rounded-full shrink-0 flex items-center justify-center text-[10px] text-white mt-0.5 ${state === 'ok' ? 'bg-em2' : state === 'bad' ? 'bg-rose-500' : 'bg-slate-400'}`}>
          <i className={`fas ${state === 'ok' ? 'fa-check' : state === 'bad' ? 'fa-xmark' : 'fa-hourglass-half'}`} />
        </span>
        <div className="flex-1 min-w-0">
          <p className="font-bold text-dark text-sm">
            <span className="text-muted">{t('questionNumber')} {idx + 1}:</span> {text}
          </p>
          <p className="text-xs text-muted mt-1.5">
            <b className="text-dark">{lang === 'ar' ? 'إجابتك' : 'Your answer'}:</b> {a.student ?? ''}
          </p>
          {/* v29 — الملف المرفوع بالإجابة المقالية */}
          {ans.fileUrl && (
            <p className="text-xs mt-1.5">
              <i className={`fas ${fileIconFor(ans.fileName)} me-1.5 text-pri`} />
              <a href={ans.fileUrl} target="_blank" rel="noreferrer" className="font-bold text-pri hover:underline">
                {ans.fileName || t('quizAnswerFile')}
              </a>
            </p>
          )}
          {a.correct !== null && a.correct !== undefined && (
            <p className="text-xs text-em2-dark font-bold mt-0.5">
              <i className="fas fa-check me-1" />{lang === 'ar' ? 'الصحيح' : 'Correct'}: {a.correct}
            </p>
          )}
          {a.drawing && (
            <div className="mt-2 max-w-md">
              <DrawingCanvas imageUrl={q.imageUrl} strokes={Array.isArray(resp) ? resp : (() => { try { return JSON.parse(resp || '[]'); } catch { return []; } })()} readOnly />
            </div>
          )}
          {ans.teacherComment && (
            <p className="text-xs text-pri mt-1.5"><i className="fas fa-comment-dots me-1" />{ans.teacherComment}</p>
          )}
          <p className="text-[11px] text-muted mt-1">{t('pointsAwarded')}: {ans.pointsAwarded ?? 0} / {q.points ?? 1}</p>
        </div>
      </div>
    </div>
  );
}
