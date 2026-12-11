import { useState, useEffect, useCallback, useRef } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
// v29 — الإجابة المقالية: كتابة نصية + إرفاق ملف (PDF/Word/صورة...)
import EssayAnswerBox, { useAnswerFiles } from '../../components/EssayAnswerBox';
// v75 — شارة الوقت العائمة الثابتة: الوقت المتبقي مرئي دائماً مهما تمرّر الطالب
import ExamTimerPill from '../../components/ExamTimerPill';
// v74 — مرونة الانقطاع: حفظ اللحظة الأخيرة عبر beacon keepalive عند إخفاء الصفحة
import { beaconSaveProgress } from '../../lib/api';

export default function TakeTest({ testId, onDone }) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const { startTest, submitTest, saveTestProgress } = useData();

  const [test, setTest] = useState(null);
  const [attempt, setAttempt] = useState(null);
  const [responses, setResponses] = useState({});
  // v29 — ملفات الإجابة المرفوعة للأسئلة المقالية (qid → { fileUrl, fileName } | null)
  const fileMgr = useAnswerFiles(attempt);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(null);
  const [submitted, setSubmitted] = useState(false);
  const [certificate, setCertificate] = useState(null);
  const [showStartScreen, setShowStartScreen] = useState(true);
  const [fullscreenPrompt, setFullscreenPrompt] = useState(false);
  // v94 — قفل الفتح في تبويب جديد: حجب التبويب الثاني الذي يفتح نفس الاختبار
  const [tabLockedOut, setTabLockedOut] = useState(false);
  // هوية هذا التبويب لقفل التبويب الواحد (ثابتة طوال عمر المكوّن)
  const tabIdRef = useRef(`tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  const timerRef = useRef(null);

  // ---- v74 — مرونة الانقطاع: حفظ تلقائي + نبض حضور + لافتة اتصال + مهلة رجوع ----
  const [offline, setOffline] = useState(false);
  const [graceLeft, setGraceLeft] = useState(null); // ثواني مهلة الرجوع قبل التسليم الإجباري (null = غير مفعّلة)
  const responsesRef = useRef({});     // مرآة الإجابات لأحدث قراءة — تُصلح كلاالاً قديماً كان يُسلّم بالمؤقت إجابات لحظة البدء
  const submittedRef = useRef(false);  // مرآة submitted لصمت النبض بعد التسليم
  const timedRef = useRef(false);      // هل للاختبار حد زمني؟
  const saveInFlightRef = useRef(false);
  const savePendingRef = useRef(false);
  const saveDebounceRef = useRef(null);
  const heartbeatRef = useRef(null);
  const graceTimerRef = useRef(null);
  const graceEndsAtRef = useRef(null);
  const lastBeaconRef = useRef(0);

  // ---- Anti-cheat state (kept in refs so we don't re-render on every event) ----
  const antiCheatRef = useRef({
    tabSwitchCount: 0,
    copyBlockedCount: 0,
    fullscreenExitCount: 0,
    events: [],
    autoSubmitted: false,
  });
  const [, forceAntiCheatRender] = useState(0);
  const bumpAntiCheat = () => forceAntiCheatRender(n => n + 1);

  const recordEvent = useCallback((type) => {
    antiCheatRef.current.events.push({ type, ts: new Date().toISOString() });
    if (antiCheatRef.current.events.length > 200) {
      antiCheatRef.current.events = antiCheatRef.current.events.slice(-200);
    }
  }, []);

  // v74 — توثيق تعويض الانقطاع في سجل الأحداث يبقى مرئياً للطاقم شفافيةً
  const recordGap = useCallback((sec) => {
    antiCheatRef.current.events.push({ type: 'offline_gap', ts: new Date().toISOString(), sec: Math.round(sec) });
    if (antiCheatRef.current.events.length > 200) {
      antiCheatRef.current.events = antiCheatRef.current.events.slice(-200);
    }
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
  // فلا يُسلَّم طالب صحيح إلا اتصاله (وهو بلاغ المالك حرفياً)
  const startGrace = useCallback((max) => {
    show(
      lang === 'ar'
        ? `تجاوزت حد تبديل التبويب (${max}). عُد للاختبار خلال دقيقة وإلا سيُسلَّم تلقائياً — وانقطاع الشبكة لا يُحسب عليك.`
        : `Tab-switch limit (${max}) reached. Return within 1 minute or it will be submitted — network drops don't count against you.`,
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
        handleSubmit(true, true);
      }
    }, 1000);
  }, [lang, show, cancelGrace]);

  // v74 — مزامنة واحدة: يكتب الإجابات على المحاولة ويعيد ضبط المؤقت من الخادم
  // (الخادم يعوّض زمن القطع منذ آخر نبض فيكمل الطالب باقي وقته عادلاً)
  const syncProgress = useCallback(async () => {
    if (!testId || submittedRef.current) return;
    if (saveInFlightRef.current) { savePendingRef.current = true; return; }
    saveInFlightRef.current = true;
    try {
      const data = await saveTestProgress(testId, responsesRef.current);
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
  }, [testId, saveTestProgress, lang, show, recordGap]);

  const init = useCallback(async () => {
    setLoading(true);
    try {
      const data = await startTest(testId);
      setTest(data.test);
      setAttempt(data.attempt);
      // Pre-fill responses from existing answers (resume case)
      const pre = {};
      for (const ans of (data.attempt.answers || [])) {
        pre[ans.questionId] = ans.response;
      }
      setResponses(pre);
      responsesRef.current = pre; // v74 — مرآة الإجابات للتسليم والنبض
      // v29 — استئناف: استرجاع الملفات المرفقة سابقاً للأسئلة المقالية
      fileMgr.hydrate(data.attempt.answers);

      // Start timer if duration > 0 — v74: الوقت المتبقي من الخادم (المصدر
      // الوحيد للحقيقة) بعد تعويض انقطاعات سابقة، والاحتياطي الحساب القديم
      timedRef.current = data.test.durationMin > 0;
      if (data.test.durationMin > 0) {
        const serverLeft = Number(data.remainingSec);
        const left = Number.isFinite(serverLeft) && serverLeft >= 0
          ? serverLeft
          : Math.max(0, Math.floor(
              (new Date(data.attempt.startedAt).getTime() + data.test.durationMin * 60 * 1000 - Date.now()) / 1000
            ));
        setSecondsLeft(left);
        timerRef.current = setInterval(() => {
          setSecondsLeft(prev => {
            if (prev <= 1) {
              clearInterval(timerRef.current);
              // Auto-submit on time out
              handleSubmit(true, true);
              return 0;
            }
            return prev - 1;
          });
        }, 1000);
      }

      // v74 — إن رُدّ وقت لانقطاع سابق (استئناف بعد قطع) أعلِم الطالب بشفافية
      if (Number(data.compensatedSec) > 0) {
        recordGap(Number(data.compensatedSec));
        show(lang === 'ar'
          ? `أُعيد إليك ${fmtDurSec(data.compensatedSec)} من وقتك عن فترة الانقطاع السابقة`
          : `Restored ${fmtDurSec(data.compensatedSec)} of your time for the earlier drop`, 'info');
      }
    } catch (err) {
      show(err.response?.data?.error || t('testCannotStart'), 'error');
      onDone();
    } finally {
      setLoading(false);
    }
  }, [testId, startTest, show, t, onDone]);

  useEffect(() => { init(); }, [init]);
  useEffect(() => () => { if (timerRef.current) clearInterval(timerRef.current); }, []);

  // ---- Anti-cheat: install event listeners after the test loads ----
  useEffect(() => {
    if (!test || showStartScreen || submitted) return;

    // (1) Block copy / paste / cut / right-click / text selection if enabled
    const blockCopyPaste = test.blockCopyPaste !== false; // default true
    const blockCopy = (e) => {
      if (!blockCopyPaste) return;
      e.preventDefault();
      antiCheatRef.current.copyBlockedCount += 1;
      recordEvent('copy_blocked');
      bumpAntiCheat();
      show(lang === 'ar' ? 'تم حظر النسخ/Lصق أثناء الاختبار' : 'Copy/paste is blocked during the test', 'error');
    };
    const blockContext = (e) => {
      if (!blockCopyPaste) return;
      e.preventDefault();
      antiCheatRef.current.copyBlockedCount += 1;
      recordEvent('copy_blocked');
      bumpAntiCheat();
    };
    const blockSelect = (e) => {
      if (!blockCopyPaste) return;
      // Allow selection inside inputs/textareas (so the student can edit their answer)
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      e.preventDefault();
    };

    // (2) Detect tab switching (visibilitychange)
    const detectTab = test.detectTabSwitch !== false; // default true
    const onVisibility = () => {
      // v74 — المرونة بدل القسوة: انقطاع الشبكة ليس غشاً (offline_hidden يُسجّل
      // ولا يُحسب تبديلاً)، وتجاوز الحد يشغّل مهلة رجوع دقيقة تُلغى بالعودة
      // وتتجمد أثناء القطع — لا تسليم فوري لأحد
      if (!detectTab && navigator.onLine !== false) return;
      if (document.hidden) {
        if (navigator.onLine === false) {
          // الصفحة اختفت مع سقوط الاتصال — انقطاع لا غش
          recordEvent('offline_hidden');
          return;
        }
        antiCheatRef.current.tabSwitchCount += 1;
        recordEvent('tab_switch');
        bumpAntiCheat();
        const max = test.maxTabSwitches || 0;
        if (max > 0 && antiCheatRef.current.tabSwitchCount >= max) {
          // v74 — مهلة رجوع بدل التسليم الفوري
          startGrace(max);
        } else {
          show(
            lang === 'ar'
              ? `تحذير: لقد غادرت التبويب! (${antiCheatRef.current.tabSwitchCount}/${max === 0 ? '∞' : max})`
              : `Warning: you left the tab! (${antiCheatRef.current.tabSwitchCount}/${max === 0 ? '∞' : max})`,
            'error'
          );
        }
      } else {
        // العودة للتبويب تُلغي مهلة الرجوع (إن كانت شغّالة)
        cancelGrace();
      }
    };

    // (3) Detect window blur (extra layer beyond visibilitychange)
    const onBlur = () => {
      if (!detectTab) return;
      // visibilitychange usually fires too — this is a backup
      recordEvent('window_blur');
    };

    // (4) Force fullscreen
    const forceFullscreen = !!test.forceFullscreen;
    const onFullscreenChange = () => {
      if (!forceFullscreen) return;
      const isFs = document.fullscreenElement || document.webkitFullscreenElement;
      if (!isFs && !submitted && !submitting) {
        antiCheatRef.current.fullscreenExitCount += 1;
        recordEvent('fullscreen_exit');
        bumpAntiCheat();
        setFullscreenPrompt(true);
      }
    };

    // (5) Block keyboard shortcuts for copy/print/devtools (Ctrl+C, Ctrl+V, Ctrl+X, Ctrl+P, F12, Ctrl+Shift+I)
    const blockKeys = (e) => {
      if (!blockCopyPaste && !forceFullscreen) return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && ['c', 'v', 'x', 'p', 'a', 's', 'u'].includes(k)) {
        if (k === 'c' || k === 'v' || k === 'x' || k === 'a' || k === 's' || k === 'u') {
          // Allow inside input/textarea (so the student can edit text)
          const tag = (e.target?.tagName || '').toLowerCase();
          if (tag === 'input' || tag === 'textarea') {
            // Still block Ctrl+S (save page) and Ctrl+U (view source) everywhere
            if (k === 's' || k === 'u') { e.preventDefault(); return; }
            return;
          }
          if (k === 'p') { e.preventDefault(); return; }
          e.preventDefault();
          antiCheatRef.current.copyBlockedCount += 1;
          recordEvent('copy_blocked');
          bumpAntiCheat();
        }
      }
      // Block F12 / DevTools shortcuts
      if (e.key === 'F12' || ((e.ctrlKey || e.metaKey) && e.shiftKey && ['i', 'j', 'c'].includes(k))) {
        e.preventDefault();
        recordEvent('copy_blocked');
        bumpAntiCheat();
      }
    };

    // (6) Block beforeunload (warn before closing/refreshing)
    const onBeforeUnload = (e) => {
      if (submitted || submitting) return;
      e.preventDefault();
      e.returnValue = '';
      return '';
    };

    // (7) v94 — قفل الفتح في تبويب جديد: حظر فتح أي رابط داخل الاختبار
    // في تبويب جديد (الضغط المركب Ctrl/Cmd/Shift + الزر الأوسط)، وحظر
    // قائمة الزر الأيمن على الروابط حتى لو كان حظر النسخ مطفأً (هو مسار
    // «فتح في تبويب جديد» الرئيسي) — كل محاولة تُوثَّق في سجل الأحداث
    const lockNewTab = !!test.lockNewTab;
    const onLink = (e) => !!(e.target?.closest?.('a[href]'));
    const blockNewTabClick = (e) => {
      if (!lockNewTab || !onLink(e)) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        recordEvent('new_tab_blocked');
        show(lang === 'ar' ? 'فتح الروابط في تبويب جديد مقفل أثناء الاختبار' : 'Opening links in a new tab is locked during the test', 'error');
      }
    };
    const blockNewTabAux = (e) => {
      if (!lockNewTab || e.button !== 1 || !onLink(e)) return;
      e.preventDefault();
      e.stopPropagation();
      recordEvent('new_tab_blocked');
      show(lang === 'ar' ? 'فتح الروابط في تبويب جديد مقفل أثناء الاختبار' : 'Opening links in a new tab is locked during the test', 'error');
    };
    const blockNewTabCtx = (e) => {
      if (!lockNewTab || !onLink(e)) return;
      e.preventDefault();
      recordEvent('new_tab_blocked');
    };

    document.addEventListener('copy', blockCopy);
    document.addEventListener('paste', blockCopy);
    document.addEventListener('cut', blockCopy);
    document.addEventListener('contextmenu', blockContext);
    document.addEventListener('selectstart', blockSelect);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    document.addEventListener('keydown', blockKeys);
    window.addEventListener('beforeunload', onBeforeUnload);
    // v94 — حرس التبويب الجديد (بالتقاط لنضمن الوقوف قبل المتصفح)
    document.addEventListener('click', blockNewTabClick, true);
    document.addEventListener('auxclick', blockNewTabAux, true);
    document.addEventListener('contextmenu', blockNewTabCtx);

    return () => {
      document.removeEventListener('copy', blockCopy);
      document.removeEventListener('paste', blockCopy);
      document.removeEventListener('cut', blockCopy);
      document.removeEventListener('contextmenu', blockContext);
      document.removeEventListener('selectstart', blockSelect);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      document.removeEventListener('keydown', blockKeys);
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', blockNewTabClick, true);
      document.removeEventListener('auxclick', blockNewTabAux, true);
      document.removeEventListener('contextmenu', blockNewTabCtx);
    };
  }, [test, showStartScreen, submitted, submitting, lang, show, t, recordEvent, cancelGrace, startGrace]);

  // ---- v94 — قفل الاختبار على تبويب واحد (تشكبوكس «قفل الفتح في تبويب جديد») ----
  // قفل حضور في localStorage بنبض ثانيتين: هذا التبويب يفرض ملكيته، وأي
  // تبويب ثانٍ يفتح نفس الاختبار يجد القفل سليماً فيُحجب بشاشة أمان —
  // وإذا مات التبويب الأول فعلاً (نبض متقادم 60 ثانية) يتسلّم الثاني القفل
  // تلقائياً. الإفراج عند الإخفاء النهائي للصفحة وعند مغادرة الشاشة.
  useEffect(() => {
    if (!test?.lockNewTab || !test?.id || submitted || submittedRef.current) return undefined;
    const key = `ka_test_lock_${test.id}`;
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
      // بلا قفل أو قفل متقادم (تبويب مات بلا إفراج) — نستلم القفل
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
  }, [test?.id, test?.lockNewTab, submitted]);

  // ---- v74 — حفظ تلقائي: تثبيت ثانيتين بعد كل تغيير إجابة ----
  useEffect(() => {
    if (!test || showStartScreen || submitted) return;
    if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
    saveDebounceRef.current = setTimeout(() => syncProgress(), 2000);
    return () => { if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current); };
  }, [responses, test, showStartScreen, submitted, syncProgress]);

  // ---- v74 — نبض حضور كل 25 ثانية (يحمل الإجابات ويعيد ضبط الوقت من الخادم) ----
  useEffect(() => {
    if (!test || showStartScreen || submitted) return;
    heartbeatRef.current = setInterval(() => syncProgress(), 25000);
    return () => { if (heartbeatRef.current) clearInterval(heartbeatRef.current); };
  }, [test, showStartScreen, submitted, syncProgress]);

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
    if (!test || showStartScreen || submitted) return;
    const flush = () => {
      const now = Date.now();
      if (now - lastBeaconRef.current < 3000) return;
      lastBeaconRef.current = now;
      beaconSaveProgress(testId, responsesRef.current);
    };
    const onVis = () => { if (document.hidden) flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [test, showStartScreen, submitted, testId]);

  // ---- v74 — تنظيف المؤقتات الجديدة عند التفكيك ----
  useEffect(() => () => {
    if (graceTimerRef.current) clearInterval(graceTimerRef.current);
    if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
    if (heartbeatRef.current) clearInterval(heartbeatRef.current);
  }, []);

  // ---- Request fullscreen when test starts (if forceFullscreen) ----
  const enterFullscreen = useCallback(async () => {
    try {
      const el = document.documentElement;
      if (el.requestFullscreen) await el.requestFullscreen();
      else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
    } catch (e) {
      // Some browsers block fullscreen without user gesture — ignore
    }
  }, []);

  const exitFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
      }
    } catch (e) { /* ignore */ }
  }, []);

  const setResponse = (qId, value) => {
    setResponses(prev => {
      const next = { ...prev, [qId]: value };
      responsesRef.current = next; // v74 — أحدث قراءة دائماً للتسليم والنبض
      return next;
    });
  };

  const handleSubmit = async (auto = false, autoCheat = false) => {
    if (submitting) return;
    if (!auto && !window.confirm(t('confirmSubmit'))) return;
    setSubmitting(true);
    if (timerRef.current) clearInterval(timerRef.current);
    try {
      // v29 — انتظار أي رفع ملف جارٍ حتى لا يضيع ملف إجابة عند التسليم التلقائي
      const answerFiles = await fileMgr.awaitAll();
      const antiCheat = {
        tabSwitchCount: antiCheatRef.current.tabSwitchCount,
        copyBlockedCount: antiCheatRef.current.copyBlockedCount,
        fullscreenExitCount: antiCheatRef.current.fullscreenExitCount,
        events: antiCheatRef.current.events,
        autoSubmitted: autoCheat || antiCheatRef.current.autoSubmitted,
      };
      const result = await submitTest(testId, responsesRef.current, antiCheat, answerFiles);
      setAttempt(result.attempt);
      setCertificate(result.certificate);
      setSubmitted(true);
      submittedRef.current = true; // v74 — صمت النبض/الحفظ بعد التسليم
      cancelGrace();
      if (heartbeatRef.current) { clearInterval(heartbeatRef.current); heartbeatRef.current = null; }
      if (saveDebounceRef.current) { clearTimeout(saveDebounceRef.current); saveDebounceRef.current = null; }
      // Exit fullscreen if we entered it
      if (test?.forceFullscreen) await exitFullscreen();
      show(result.message || t('testSubmitted'));
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>;
  }

  // ---------- Start screen (anti-cheat preview + consent) ----------
  if (test && showStartScreen && !submitted) {
    const totalQuestions = test.questions?.length || 0;
    return (
      <div className="anim-fade max-w-3xl mx-auto">
        <div className="card p-8">
          <div className="text-center mb-6">
            <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-pri-50 flex items-center justify-center">
              <i className="fas fa-clipboard-question text-pri text-3xl" />
            </div>
            <h2 className="text-2xl font-black text-dark mb-2">{test.title[lang]}</h2>
            {test.description?.[lang] && (
              <p className="text-muted">{test.description[lang]}</p>
            )}
          </div>

          {/* Test info */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
            <div className="bg-surface rounded-xl p-3 text-center">
              <p className="text-xs text-muted mb-1">{lang === 'ar' ? 'الأسئلة' : 'Questions'}</p>
              <p className="text-lg font-extrabold text-pri">{totalQuestions}</p>
            </div>
            <div className="bg-surface rounded-xl p-3 text-center">
              <p className="text-xs text-muted mb-1">{lang === 'ar' ? 'المدة' : 'Duration'}</p>
              <p className="text-lg font-extrabold text-acc">{test.durationMin > 0 ? `${test.durationMin}m` : '∞'}</p>
            </div>
            <div className="bg-surface rounded-xl p-3 text-center">
              <p className="text-xs text-muted mb-1">{lang === 'ar' ? 'درجة النجاح' : 'Pass Mark'}</p>
              <p className="text-lg font-extrabold text-em2">{test.passingScore}%</p>
            </div>
            <div className="bg-surface rounded-xl p-3 text-center">
              <p className="text-xs text-muted mb-1">{lang === 'ar' ? 'المحاولات' : 'Attempts'}</p>
              {/* v53 — السقف المعروض يشمل المنح الإضافية الممنوحة للطالب */}
              <p className="text-lg font-extrabold text-pri">{test.attemptsLimit === 0 ? '∞' : test.attemptsLimit + (test.extraAttempts || 0)}</p>
            </div>
          </div>

          {/* Anti-cheat notice */}
          {(test.forceFullscreen || test.blockCopyPaste !== false || test.detectTabSwitch !== false || test.lockNewTab) && (
            <div className="bg-acc-50 border border-acc-100 rounded-2xl p-4 mb-6">
              <p className="font-extrabold text-acc-dark mb-2 flex items-center gap-2">
                <i className="fas fa-shield-halved" />
                {lang === 'ar' ? 'إعدادات منع الغش مفعّلة' : 'Anti-cheat protections enabled'}
              </p>
              <ul className="text-sm text-acc-dark space-y-1 list-disc list-inside">
                {test.forceFullscreen && (
                  <li>{lang === 'ar' ? 'وضع ملء الشاشة إلزامي — الخروج منه سيُسجَّل.' : 'Fullscreen mode is mandatory — exiting will be logged.'}</li>
                )}
                {test.blockCopyPaste !== false && (
                  <li>{lang === 'ar' ? 'النسخ واللصق والقائمة اليمنى محظورة.' : 'Copy / paste / right-click are blocked.'}</li>
                )}
                {test.detectTabSwitch !== false && (
                  <li>
                    {lang === 'ar'
                      ? `تبديل التبويب مُكتشف${test.maxTabSwitches > 0 ? ` (الحد الأقصى ${test.maxTabSwitches} — بعده مهلة رجوع دقيقة تُلغى بالعودة، وانقطاع الشبكة لا يُحسب)` : ' (تحذيرات فقط — بلا تسليم)'}.`
                      : `Tab switching is detected${test.maxTabSwitches > 0 ? ` (max ${test.maxTabSwitches} — then a 1-minute grace to return; network drops don\'t count)` : ' (warnings only — never auto-submits)'}.`}
                  </li>
                )}
                {test.lockNewTab && (
                  <li>{lang === 'ar' ? 'الاختبار مقفل على تبويب واحد — لا يمكن فتحه أو نسخه في تبويب جديد، وفتح الروابط في تبويب جديد محظور.' : 'The test is locked to a single tab — it cannot be opened or duplicated in a new tab, and opening links in a new tab is blocked.'}</li>
                )}
                {/* v74 — الوعد الجديد: لا شيء يضيع بانقطاع الشبكة */}
                <li>{lang === 'ar' ? 'إجاباتك تُحفظ تلقائياً أثناء الحل — لو انقطع النت أو أُغلقت الصفحة تعود من حيث انتهيت ويُرد إليك باقي وقتك.' : 'Your answers are saved automatically — if the network drops or the page closes, you resume where you stopped with your remaining time restored.'}</li>
              </ul>
            </div>
          )}

          <div className="flex gap-3">
            <button onClick={onDone} className="btn btn-ghost flex-1">
              <i className="fas fa-arrow-right" />{t('back')}
            </button>
            <button
              onClick={async () => {
                if (test.forceFullscreen) await enterFullscreen();
                setShowStartScreen(false);
              }}
              className="btn btn-pri flex-1"
            >
              <i className="fas fa-rocket" />{t('takeTest')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ---------- v94 — حجب التبويب الثاني: الاختبار مفتوح في تبويب آخر ----------
  // شاشة حجب كاملة بلا أداء ولا بدء — تزول تلقائياً عند إغلاق التبويب الآخر
  // (أو عند تسلّم هذا التبويب القفل بعد موت الآخر فعلاً).
  if (tabLockedOut && !submitted && test) {
    return (
      <div className="fixed inset-0 bg-dark/90 backdrop-blur-sm z-[60] flex items-center justify-center p-6">
        <div className="bg-white rounded-3xl p-8 max-w-md w-full text-center">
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

  // ---------- Fullscreen re-entry prompt (if forceFullscreen exited) ----------
  if (fullscreenPrompt && !submitted) {
    return (
      <div className="fixed inset-0 bg-dark/80 backdrop-blur-sm z-50 flex items-center justify-center p-6">
        <div className="bg-white rounded-3xl p-8 max-w-md w-full text-center">
          <div className="w-20 h-20 mx-auto mb-4 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-expand text-rose2 text-3xl" />
          </div>
          <h3 className="text-xl font-black text-dark mb-2">
            {lang === 'ar' ? 'الرجوع لملء الشاشة' : 'Return to Fullscreen'}
          </h3>
          <p className="text-muted mb-6">
            {lang === 'ar'
              ? 'لقد خرجت من وضع ملء الشاشة. عد الآن للاستمرار في الاختبار.'
              : 'You exited fullscreen mode. Please return to continue the test.'}
          </p>
          <div className="flex gap-3">
            <button onClick={() => setFullscreenPrompt(false)} className="btn btn-ghost flex-1">
              {lang === 'ar' ? 'متابعة بدون ملء الشاشة' : 'Continue without'}
            </button>
            <button
              onClick={async () => { await enterFullscreen(); setFullscreenPrompt(false); }}
              className="btn btn-pri flex-1"
            >
              <i className="fas fa-expand" />{lang === 'ar' ? 'العودة لملء الشاشة' : 'Back to Fullscreen'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ---------- Submitted view ----------
  if (submitted && attempt) {
    const needsGrading = attempt.status === 'submitted';
    return (
      <div className="anim-fade max-w-3xl mx-auto">
        <div className="card p-8 text-center">
          <div className={`w-20 h-20 mx-auto mb-5 rounded-full flex items-center justify-center ${needsGrading ? 'bg-acc-50' : (attempt.passed ? 'bg-em2-50' : 'bg-rose2-50')}`}>
            <i className={`fas ${needsGrading ? 'fa-hourglass-half text-acc-dark' : (attempt.passed ? 'fa-check-circle text-em2' : 'fa-times-circle text-rose2')} text-4xl`} />
          </div>
          <h2 className="text-2xl font-black text-dark mb-3">
            {needsGrading ? t('testNeedsGrading') : (attempt.passed ? t('testPassed') : t('testFailed'))}
          </h2>
          {!needsGrading && (
            <>
              <div className="grid grid-cols-3 gap-4 my-6 max-w-md mx-auto">
                <div className="bg-surface rounded-xl p-4">
                  <p className="text-xs text-muted mb-1">{t('testScore')}</p>
                  <p className="text-xl font-extrabold text-pri">{attempt.score} / {attempt.maxScore}</p>
                </div>
                <div className="bg-surface rounded-xl p-4">
                  <p className="text-xs text-muted mb-1">{t('testPercentage')}</p>
                  <p className="text-xl font-extrabold text-acc">{attempt.percentage.toFixed(1)}%</p>
                </div>
                <div className="bg-surface rounded-xl p-4">
                  <p className="text-xs text-muted mb-1">{t('testPassed')}</p>
                  <p className={`text-xl font-extrabold ${attempt.passed ? 'text-em2' : 'text-rose2'}`}>
                    {attempt.passed ? t('testPassed') : t('testFailed')}
                  </p>
                </div>
              </div>
              {/* v77 — درجة ونسبة النجاح المطلوبة حسب إعدادات الاختبار
                  (الحد الأدنى للدرجات = نسبة الاجتياز من الدرجة الكلية) */}
              <p className="text-sm font-bold text-muted max-w-md mx-auto -mt-3 mb-5">
                <i className="fas fa-bullseye text-pri me-1.5" />
                {lang === 'ar'
                  ? `درجة النجاح المطلوبة: ${Math.ceil((test.passingScore / 100) * attempt.maxScore)} من ${attempt.maxScore} · نسبة النجاح المطلوبة: ${test.passingScore}%`
                  : `Required to pass: ${Math.ceil((test.passingScore / 100) * attempt.maxScore)} of ${attempt.maxScore} · Required rate: ${test.passingScore}%`}
              </p>
            </>
          )}

          {/* Certificate badge (if auto-issued) */}
          {certificate && (
            <div className="bg-em2-50 border border-em2 rounded-2xl p-4 my-4 flex items-center gap-3 justify-center">
              <i className="fas fa-award text-em2 text-2xl" />
              <div className="text-start">
                <p className="font-extrabold text-em2">
                  {lang === 'ar' ? 'تم إصدار شهادة نجاحك!' : 'Your certificate has been issued!'}
                </p>
                <p className="text-xs text-em2/70">{lang === 'ar' ? 'كود التحقق:' : 'Verification code:'} {certificate.verifyCode}</p>
              </div>
            </div>
          )}

          {/* Anti-cheat summary */}
          {(attempt.tabSwitchCount > 0 || attempt.copyBlockedCount > 0 || attempt.fullscreenExitCount > 0 || attempt.autoSubmitted) && (
            <div className="bg-acc-50 border border-acc-100 rounded-2xl p-4 my-4 text-start">
              <p className="text-sm font-bold text-acc-dark mb-2">
                <i className="fas fa-shield-halved me-1" />
                {lang === 'ar' ? 'ملخص نشاط مكافحة الغش:' : 'Anti-cheat activity summary:'}
              </p>
              <ul className="text-xs text-acc-dark space-y-1">
                {attempt.tabSwitchCount > 0 && (
                  <li>{lang === 'ar' ? `تبديل التبويب: ${attempt.tabSwitchCount}` : `Tab switches: ${attempt.tabSwitchCount}`}</li>
                )}
                {attempt.copyBlockedCount > 0 && (
                  <li>{lang === 'ar' ? `محاولات نسخ محظورة: ${attempt.copyBlockedCount}` : `Blocked copy attempts: ${attempt.copyBlockedCount}`}</li>
                )}
                {attempt.fullscreenExitCount > 0 && (
                  <li>{lang === 'ar' ? `خروج من ملء الشاشة: ${attempt.fullscreenExitCount}` : `Fullscreen exits: ${attempt.fullscreenExitCount}`}</li>
                )}
                {attempt.autoSubmitted && (
                  <li className="font-bold">{lang === 'ar' ? 'تم التسليم التلقائي بسبب مخالفة' : 'Auto-submitted due to violation'}</li>
                )}
              </ul>
            </div>
          )}

          {needsGrading && (
            <p className="text-muted mb-6">
              {lang === 'ar'
                ? 'تم تسليم اختبارك بنجاح. بعض الأسئلة تتطلب تصحيحاً يدوياً من المعلم. ستظهر النتيجة النهائية بعد التصحيح.'
                : 'Your test has been submitted. Some questions require manual grading by the teacher. The final result will appear after grading.'}
            </p>
          )}
          {attempt.feedback?.ar && (
            <div className="bg-surface rounded-2xl p-4 text-start mb-6">
              <p className="text-xs text-muted mb-1"><i className="fas fa-comment-dots me-1" />{t('teacherFeedback')}</p>
              <p className="text-dark">{attempt.feedback[lang] || attempt.feedback.ar}</p>
            </div>
          )}
          <button onClick={onDone} className="btn btn-pri">
            <i className="fas fa-arrow-right" />{t('back')}
          </button>
        </div>
      </div>
    );
  }

  // ---------- Active test view ----------
  if (!test) return null;

  const fmtTime = (s) => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  };

  // Live anti-cheat banner (shows current violations during the test)
  const ac = antiCheatRef.current;
  const acWarnings = ac.tabSwitchCount + ac.copyBlockedCount + ac.fullscreenExitCount;

  return (
    <div className="anim-fade">
      {/* v75 — شارة الوقت العائمة الثابتة (الافتراض top-20): ثابتة فوق المحتوى
          مهما تمرّر الطالب، تتحول للأحمر النابض في آخر دقيقة */}
      <ExamTimerPill secondsLeft={secondsLeft} />
      <div className="flex items-center justify-between mb-6 flex-wrap gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-dark">
            <i className="fas fa-clipboard-question text-pri me-2" />
            {test.title[lang]}
          </h2>
          {test.description?.[lang] && (
            <p className="text-muted text-sm mt-1">{test.description[lang]}</p>
          )}
        </div>
        <div className="flex items-center gap-3">
          {acWarnings > 0 && (
            <div className="px-3 py-2 rounded-2xl font-bold text-sm bg-rose2-50 text-rose2">
              <i className="fas fa-shield-halved me-1" />
              {lang === 'ar' ? `مخالفات: ${acWarnings}` : `Violations: ${acWarnings}`}
            </div>
          )}
          {secondsLeft !== null && (
            <div className={`px-4 py-2 rounded-2xl font-extrabold text-lg ${secondsLeft < 60 ? 'bg-rose2-50 text-rose2 animate-pulse' : 'bg-pri-50 text-pri'}`}>
              <i className="fas fa-clock me-2" />{t('timeRemaining')}: {fmtTime(secondsLeft)}
            </div>
          )}
          <button onClick={() => handleSubmit(false)} disabled={submitting} className="btn btn-pri">
            {submitting ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-paper-plane" />}
            {t('submitTest')}
          </button>
        </div>
      </div>

      {/* v74 — لافتة الانقطاع: الطالب يكتب عادي وكل شيء يُزامن تلقائياً عند العودة */}
      {offline && !submitted && (
        <div className="mb-4 rounded-2xl border border-acc-100 bg-acc-50 px-4 py-3 text-acc-dark font-bold text-sm anim-fade">
          <i className="fas fa-wifi me-2" />
          {lang === 'ar'
            ? 'انقطع الاتصال — لا تقلق: إجاباتك محفوظة حتى الآن، وعند عودة الشبكة يُزامن كل شيء تلقائياً ويُرد إليك باقي وقتك.'
            : "Connection lost — don't worry: your answers are saved so far, and everything syncs automatically (with your time restored) when the network returns."}
        </div>
      )}

      {/* v74 — مهلة الرجوع: عدّاد مرئي قبل التسليم الإجباري بدل التسليم الفوري */}
      {graceLeft !== null && !submitted && (
        <div className="mb-4 rounded-2xl border bg-rose2-50 px-4 py-3 text-rose2 font-bold text-sm anim-fade">
          <i className="fas fa-hourglass-half me-2" />
          {lang === 'ar'
            ? `عُد للاختبار خلال ${graceLeft} ثانية وإلا سيُسلَّم تلقائياً — وانقطاع الشبكة يجمّد العدّاد ولا يُحسب عليك.`
            : `Return within ${graceLeft}s or the test will be submitted — network drops freeze this countdown and never count against you.`}
        </div>
      )}

      <p className="text-xs text-muted mb-4">
        <i className="fas fa-info-circle me-1" />
        {lang === 'ar'
          ? `الدرجة المطلوبة للنجاح: ${test.passingScore}%. عدد الأسئلة: ${test.questions.length}.`
          : `Passing score: ${test.passingScore}%. Questions: ${test.questions.length}.`}
      </p>

      <div className="space-y-5">
        {test.questions.map((q, idx) => (
          <div key={q.id} className="card p-5">
            <div className="flex items-start justify-between mb-3">
              <div className="flex-1">
                <p className="font-extrabold text-dark mb-1">
                  <span className="text-pri">{t('questionNumber')} {idx + 1}</span>
                  <span className="text-muted text-sm ms-2">({q.points} {t('questionPoints')})</span>
                </p>
                <p className="text-dark text-lg mb-2">{q.text[lang]}</p>
                {q.hint?.[lang] && <p className="text-sm text-muted"><i className="fas fa-lightbulb me-1" />{q.hint[lang]}</p>}
              </div>
            </div>

            {/* Single choice / true_false */}
            {(q.type === 'single_choice' || q.type === 'true_false') && (
              <div className="space-y-2">
                {q.options.map((opt, i) => (
                  <label key={i} className={`flex items-center gap-3 p-3 rounded-xl border-2 cursor-pointer transition-all ${responses[q.id] === i ? 'border-pri bg-pri-50' : 'border-surface2 hover:border-pri/30'}`}>
                    <input
                      type="radio"
                      name={`q_${q.id}`}
                      checked={responses[q.id] === i}
                      onChange={() => setResponse(q.id, i)}
                      className="w-5 h-5 accent-pri"
                    />
                    <span className="text-dark font-medium">{opt[lang] || opt.ar}</span>
                  </label>
                ))}
              </div>
            )}

            {/* Multiple choice */}
            {q.type === 'multiple_choice' && (
              <div className="space-y-2">
                {q.options.map((opt, i) => {
                  const checked = Array.isArray(responses[q.id]) && responses[q.id].includes(i);
                  return (
                    <label key={i} className={`flex items-center gap-3 p-3 rounded-xl border-2 cursor-pointer transition-all ${checked ? 'border-pri bg-pri-50' : 'border-surface2 hover:border-pri/30'}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const cur = Array.isArray(responses[q.id]) ? responses[q.id] : [];
                          setResponse(q.id, e.target.checked ? [...cur, i] : cur.filter(x => x !== i));
                        }}
                        className="w-5 h-5 accent-pri"
                      />
                      <span className="text-dark font-medium">{opt[lang] || opt.ar}</span>
                    </label>
                  );
                })}
              </div>
            )}

            {/* Short answer */}
            {q.type === 'short_answer' && (
              <input
                type="text"
                className="field-input"
                value={responses[q.id] || ''}
                onChange={e => setResponse(q.id, e.target.value)}
                placeholder={lang === 'ar' ? 'اكتب إجابتك هنا...' : 'Type your answer here...'}
              />
            )}

            {/* Essay — v29: كتابة نصية + إرفاق ملف PDF/Word/صورة... أو الاثنين معاً */}
            {q.type === 'essay' && (
              <EssayAnswerBox
                text={responses[q.id]}
                onText={v => setResponse(q.id, v)}
                file={fileMgr.files[q.id]}
                uploadingFile={!!fileMgr.uploading?.[q.id]}
                onPick={(f) => fileMgr.pick(q.id, f)}
                onRemove={() => fileMgr.remove(q.id)}
                placeholder={lang === 'ar' ? 'اكتب إجابتك التفصيلية هنا...' : 'Write your detailed answer here...'}
              />
            )}
          </div>
        ))}
      </div>

      <div className="card p-5 mt-5 flex items-center justify-between sticky bottom-4">
        <p className="text-sm text-muted">
          <i className="fas fa-info-circle me-1" />
          {lang === 'ar' ? 'تأكد من الإجابة على كل الأسئلة قبل التسليم.' : 'Make sure to answer all questions before submitting.'}
        </p>
        <button onClick={() => handleSubmit(false)} disabled={submitting} className="btn btn-pri">
          {submitting ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-paper-plane" />}
          {t('submitTest')}
        </button>
      </div>
    </div>
  );
}
