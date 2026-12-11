import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';

const QUESTION_TYPES = [
  { id: 'single_choice', icon: 'fa-circle-dot' },
  { id: 'multiple_choice', icon: 'fa-square-check' },
  { id: 'true_false', icon: 'fa-check-double' },
  { id: 'short_answer', icon: 'fa-pen-to-square' },
  { id: 'essay', icon: 'fa-align-right' },
  // b19 — الأنواع الجديدة
  { id: 'matching', icon: 'fa-arrows-left-right' },
  { id: 'fill_blank', icon: 'fa-keyboard' },
  { id: 'drawing', icon: 'fa-paintbrush' },
];

function emptyQuestion(type = 'single_choice') {
  return {
    id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type,
    textAr: '',
    textEn: '',
    hint: { ar: '', en: '' },
    points: 1,
    options:
      type === 'single_choice' || type === 'multiple_choice'
        ? [{ ar: '', en: '' }, { ar: '', en: '' }]
        : type === 'true_false'
        ? [{ ar: 'صح', en: 'True' }, { ar: 'خطأ', en: 'False' }]
        : type === 'matching'
        ? { left: [{ ar: '', en: '' }, { ar: '', en: '' }], right: [{ ar: '', en: '' }, { ar: '', en: '' }] }
        : [],
    correctAnswer:
      type === 'single_choice' || type === 'true_false'
        ? 0
        : type === 'multiple_choice'
        ? []
        : type === 'short_answer'
        ? []
        : type === 'fill_blank'
        ? [['']]
        : null,
    // b19 — صورة سؤال الرسم
    imageUrl: null,
    // b24 — صعوبة السؤال (أساس سحب نسبة الصعوبة)
    difficulty: '',
  };
}

/**
 * b19 — تصغير صورة سؤال الرسم في المتصفح قبل الحفظ (Data URL ≤ ~400KB):
 * أقصى بُعد 1200px + JPEG بجودة متدرجة — مناسبة للمخططات والرسومات
 */
function fileToResizedDataUrl(file, maxDim = 1200) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read-failed'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('image-failed'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let out = canvas.toDataURL('image/jpeg', 0.72);
        // لو ما زالت كبيرة أنقص الجودة على خطوتين
        if (out.length > 560000) out = canvas.toDataURL('image/jpeg', 0.55);
        if (out.length > 560000) out = canvas.toDataURL('image/jpeg', 0.4);
        resolve(out);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export default function TestBuilder({ courseId, testId, lessonId, lessonTitle, onDone }) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const {
    getTest, createTest, updateTest,
    getQuestionBank, addQuestionBank, deleteQuestionBank,
    importFromBank, importQuestionsFromExcel, downloadImportTemplate,
    // v33 — بنك المقرر + الاختيار الآلي حسب الشابتر/الدرس
    getCourseBank, pickCourseBank, getCourseLessons,
  } = useData();

  const [titleAr, setTitleAr] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [descAr, setDescAr] = useState('');
  const [descEn, setDescEn] = useState('');
  const [durationMin, setDurationMin] = useState(60);
  const [passingScore, setPassingScore] = useState(50);
  const [attemptsLimit, setAttemptsLimit] = useState(1);
  const [showAnswers, setShowAnswers] = useState(false);
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [status, setStatus] = useState('draft');
  // v41 — ربط الاختبار بدرس: متاح حتى من شاشة الاختبارات (كان حكراً على محتويات المقرر)
  // lessonFixed = مفتوح من لوحة درس (الدرس مقفول) — وإلا قائمة اختيار حرية
  const lessonFixed = !!lessonId;
  const [lessonSel, setLessonSel] = useState(lessonId || '');
  const [lessons, setLessons] = useState([]);
  const [questions, setQuestions] = useState([emptyQuestion()]);

  // Anti-cheat
  const [forceFullscreen, setForceFullscreen] = useState(false);
  const [blockCopyPaste, setBlockCopyPaste] = useState(true);
  const [detectTabSwitch, setDetectTabSwitch] = useState(true);
  const [maxTabSwitches, setMaxTabSwitches] = useState(3);
  // v94 — قفل أسئلة الاختبار من الفتح في تبويب جديد
  const [lockNewTab, setLockNewTab] = useState(false);

  // Certificates
  const [autoCertificate, setAutoCertificate] = useState(false);
  const [certificateTitleAr, setCertificateTitleAr] = useState('');
  const [certificateTitleEn, setCertificateTitleEn] = useState('');

  // b19 — العرض العشوائي (اختبارات الدروس)
  const [questionCount, setQuestionCount] = useState(0);
  const [shuffleQuestions, setShuffleQuestions] = useState(false);
  const [shuffleAnswers, setShuffleAnswers] = useState(false);
  // b24 — نسبة الصعوبة المستهدفة ('' = بلا توجيه — سحب عشوائي عادي)
  const [difficultyPercent, setDifficultyPercent] = useState('');

  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(!!testId);
  const [activePanel, setActivePanel] = useState(null); // 'bank' | 'excel' | null
  const [bankItems, setBankItems] = useState([]);
  const [bankFilter, setBankFilter] = useState({ category: '', type: '' });
  const [selectedBankIds, setSelectedBankIds] = useState([]);
  const [importing, setImporting] = useState(false);

  // v33 —— لوحة بنك المقرر: الاختيار الآلي (تبويب افتراضي) + اليدوي (بنك المعلم)
  const [bankTab, setBankTab] = useState('auto'); // 'auto' | 'manual'
  const [bankSummary, setBankSummary] = useState(null); // { total, chapters: [{chapter, count}] }
  const [autoSelected, setAutoSelected] = useState([]); // [] = كل الشابتير
  const [autoCount, setAutoCount] = useState(0);        // 0 = كل أسئلة التحديد
  const [autoPct, setAutoPct] = useState('');           // نسبة الصعوبة (افتراضياً من الاختبار)
  const [autoMode, setAutoMode] = useState('add');      // 'add' | 'replace'
  const [autoBusy, setAutoBusy] = useState(false);
  const [bankLoading, setBankLoading] = useState(false);
  const [lessonChapter, setLessonChapter] = useState(''); // شابتر الدرس المربوط
  // v39 — شابتر الدرس غير موجود في ملف البنك (لا نفلتر به صامتاً — ننبه المعلم)
  const [chapterMismatch, setChapterMismatch] = useState('');
  // v34 — السحب التلقائي عند فتح الاختبار للطالب: افتراضياً مفعّل — لا تُثبّت
  // الأسئلة بل يختارها البرنامج من بنك المقرر عند فتح كل طالب
  const [bankDraw, setBankDraw] = useState(true);
  const [savedBank, setSavedBank] = useState(null); // المعايير المحفوظة {chapters, count}

  const load = useCallback(async () => {
    if (!testId) return;
    try {
      const test = await getTest(testId);
      setTitleAr(test.title.ar);
      setTitleEn(test.title.en || '');
      setDescAr(test.description.ar || '');
      setDescEn(test.description.en || '');
      setDurationMin(test.durationMin);
      setPassingScore(test.passingScore);
      setAttemptsLimit(test.attemptsLimit);
      setShowAnswers(test.showAnswers);
      setStartTime(test.startTime ? new Date(test.startTime).toISOString().slice(0, 16) : '');
      setEndTime(test.endTime ? new Date(test.endTime).toISOString().slice(0, 16) : '');
      setStatus(test.status);
      // v41 — استرجاع الدرس المرتبط عند التعديل (يظهر في قائمة الربط)
      setLessonSel(test.lessonId || '');
      setQuestions(
        test.questions.length
          ? test.questions.map(q => ({
              id: q.id,
              type: q.type,
              textAr: q.text.ar,
              textEn: q.text.en || '',
              hint: q.hint || { ar: '', en: '' },
              points: q.points,
              options: q.options || [],
              correctAnswer: q.correctAnswer,
              imageUrl: q.imageUrl || null,
              difficulty: q.difficulty || '',
            }))
          : [emptyQuestion()]
      );
      // b19 — إعدادات العرض العشوائي
      setQuestionCount(test.questionCount || 0);
      setShuffleQuestions(!!test.shuffleQuestions);
      setShuffleAnswers(!!test.shuffleAnswers);
      // b24 — نسبة الصعوبة المحفوظة
      setDifficultyPercent(test.difficultyPercent != null ? String(test.difficultyPercent) : '');
      // v34 — السحب التلقائي عند الفتح: استرجاع المعايير المحفوظة
      setBankDraw(!!test.bankDraw);
      if (test.bankDraw) {
        const chapters = Array.isArray(test.bankChapters) ? test.bankChapters : [];
        setSavedBank({ chapters, count: test.bankCount || 0 });
        setAutoSelected(chapters);
        setAutoCount(test.bankCount || 0);
      } else {
        setSavedBank(null);
      }
      // Anti-cheat
      setForceFullscreen(!!test.forceFullscreen);
      setBlockCopyPaste(test.blockCopyPaste !== false);
      setDetectTabSwitch(test.detectTabSwitch !== false);
      setMaxTabSwitches(test.maxTabSwitches ?? 3);
      // v94 — قفل الفتح في تبويب جديد
      setLockNewTab(!!test.lockNewTab);
      // Certificates
      setAutoCertificate(!!test.autoCertificate);
      setCertificateTitleAr(test.certificateTitleAr || '');
      setCertificateTitleEn(test.certificateTitleEn || '');
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setLoading(false);
    }
  }, [testId, getTest, show, t]);

  useEffect(() => { load(); }, [load]);

  // v41 — دروس المقرر لقائمة «ربط الاختبار بدرس» (فتح من شاشة الاختبارات)
  useEffect(() => {
    if (!courseId || lessonFixed) return;
    getCourseLessons(courseId)
      .then((ls) => setLessons(Array.isArray(ls) ? ls : []))
      .catch(() => setLessons([]));
  }, [courseId, lessonFixed, getCourseLessons]);

  // Load question bank when panel opens
  const refreshBank = useCallback(async () => {
    try {
      const items = await getQuestionBank(bankFilter);
      setBankItems(items);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  }, [getQuestionBank, bankFilter, show, t]);

  useEffect(() => {
    if (activePanel === 'bank') refreshBank();
  }, [activePanel, refreshBank]);

  // ---- v33 — فتح لوحة البنك: تحميل ملخص بنك المقرر + شابتر الدرس المربوط ----
  const openBankPanel = useCallback(() => {
    setBankTab('auto');
    setActivePanel('bank');
    setBankLoading(true);
    setChapterMismatch(''); // v39 — تصفير تنبيه عدم المطابقة
    setAutoPct(difficultyPercent || ''); // افتراضياً من إعداد الاختبار نفسه
    // v34 — المعايير المحفوظة أولاً؛ وإلا البدء من الصفر وشابتر الدرس يُقترح
    if (savedBank) {
      setAutoSelected(savedBank.chapters || []);
      setAutoCount(savedBank.count || 0);
    } else {
      setAutoSelected([]);
      setAutoCount(0);
    }
    setAutoMode('add');
    (async () => {
      try {
        const [summary, lessonData] = await Promise.all([
          getCourseBank(courseId).catch(() => null),
          lessonSel ? getCourseLessons(courseId).catch(() => null) : Promise.resolve(null),
        ]);
        setBankSummary(summary || { total: 0, chapters: [] });
        if (lessonSel && Array.isArray(lessonData)) {
          // getCourseLessons يعيد مصفوفة الدروس مباشرة
          const les = lessonData.find(l => l.id === lessonSel);
          const ch = les?.chapter || '';
          setLessonChapter(ch);
          // «بناءً على الدرس»: إن كان الدرس مربوطاً بشابتر فاختره تلقائياً —
          // v39: فقط إن كان موجوداً فعلاً في البنك؛ وإلا نبّه بلا فلترة صامتة
          if (ch && !savedBank) {
            const exists = (summary?.chapters || []).some(c => c.chapter === ch);
            if (exists) setAutoSelected([ch]);
            else setChapterMismatch(ch);
          }
        } else {
          setLessonChapter('');
        }
      } finally {
        setBankLoading(false);
      }
    })();
  }, [courseId, lessonSel, getCourseBank, getCourseLessons, difficultyPercent, savedBank]);

  // العدد المتاح في التحديد الحالي ([] = كل الشابتير)
  const autoAvailable = (() => {
    if (!bankSummary) return 0;
    if (!autoSelected.length) return bankSummary.total || 0;
    const map = new Map((bankSummary.chapters || []).map(c => [c.chapter, c.count]));
    return autoSelected.reduce((s, ch) => s + (map.get(ch) || 0), 0);
  })();

  // v33 — الاختيار الآلي: البرنامج يسحب الأسئلة من بنك المقرر حسب الشابتر/الدرس
  const handleAutoPick = async () => {
    setAutoBusy(true);
    try {
      const data = await pickCourseBank(courseId, {
        chapters: autoSelected,
        count: Number(autoCount) || 0,
        difficultyPercent: autoPct === '' ? '' : Number(autoPct),
      });
      const picked = data?.picked || [];
      if (!picked.length) {
        show(lang === 'ar' ? 'لا توجد أسئلة في التحديد الحالي — وسّع الشابتير أو ارفع البنك' : 'No questions for the current selection — widen chapters or upload the bank', 'error');
        return;
      }
      const mapped = picked.map(q => ({
        id: `pick_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        type: q.type,
        textAr: q.textAr,
        textEn: q.textEn || '',
        hint: { ar: q.hintAr || '', en: q.hintEn || '' },
        points: Number(q.points) || 1,
        // matching: كائن {left,right} — البقية: مصفوفة خيارات (أو [] للمقالية/النصية)
        options: q.options || [],
        correctAnswer: q.correctAnswer ?? (q.type === 'essay' ? null : []),
        imageUrl: null,
        difficulty: q.difficulty || '',
        fromChapter: q.chapter || null,
      }));
      if (autoMode === 'replace' && questions.some(q => q.textAr.trim())) {
        const ok = window.confirm(
          lang === 'ar'
            ? `سيتم استبدال أسئلة الاختبار الحالية (${questions.filter(q => q.textAr.trim()).length}) بـ ${mapped.length} سؤالاً يختارها البرنامج من بنك المقرر. متابعة؟`
            : `Replace the current test questions (${questions.filter(q => q.textAr.trim()).length}) with ${mapped.length} questions auto-picked from the course bank? Continue?`
        );
        if (!ok) return;
      }
      setQuestions(prev => {
        if (autoMode === 'replace') return mapped;
        // إضافة: أسقط أي أسئلة فارغة غير مكتملة حتى لا تعيق الحفظ
        const keep = prev.filter(q => q.textAr.trim());
        return [...keep, ...mapped];
      });
      show(
        lang === 'ar'
          ? `اختار البرنامج ${mapped.length} سؤالاً تلقائياً ${autoSelected.length ? `من: ${autoSelected.join('، ')}` : 'من كل الشابتير'} — راجعها ثم احفظ`
          : `Program auto-picked ${mapped.length} questions ${autoSelected.length ? `from: ${autoSelected.join(', ')}` : 'from all chapters'} — review then save`,
        'success'
      );
      setActivePanel(null);
    } catch (err) {
      show(err.response?.data?.error || (lang === 'ar' ? 'فشل السحب من بنك المقرر' : 'Failed to pick from course bank'), 'error');
    } finally {
      setAutoBusy(false);
    }
  };

  const updateQuestion = (qId, field, value) => {
    setQuestions(prev => prev.map(q => q.id === qId ? { ...q, [field]: value } : q));
  };

  const changeQuestionType = (qId, newType) => {
    setQuestions(prev => prev.map(q => {
      if (q.id !== qId) return q;
      if (newType === 'true_false') {
        return { ...q, type: newType, options: [{ ar: 'صح', en: 'True' }, { ar: 'خطأ', en: 'False' }], correctAnswer: 0 };
      }
      if (newType === 'single_choice') {
        return { ...q, type: newType, options: Array.isArray(q.options) && q.options.length ? q.options : [{ ar: '', en: '' }, { ar: '', en: '' }], correctAnswer: typeof q.correctAnswer === 'number' ? q.correctAnswer : 0 };
      }
      if (newType === 'multiple_choice') {
        return { ...q, type: newType, options: Array.isArray(q.options) && q.options.length ? q.options : [{ ar: '', en: '' }, { ar: '', en: '' }], correctAnswer: Array.isArray(q.correctAnswer) ? q.correctAnswer : [] };
      }
      if (newType === 'short_answer') {
        return { ...q, type: newType, options: [], correctAnswer: [] };
      }
      if (newType === 'matching') {
        return {
          ...q, type: newType,
          options: q.options && q.options.left ? q.options : { left: [{ ar: '', en: '' }, { ar: '', en: '' }], right: [{ ar: '', en: '' }, { ar: '', en: '' }] },
          correctAnswer: null,
        };
      }
      if (newType === 'fill_blank') {
        return { ...q, type: newType, options: [], correctAnswer: Array.isArray(q.correctAnswer) && q.correctAnswer.length && Array.isArray(q.correctAnswer[0]) ? q.correctAnswer : [['']] };
      }
      // essay / drawing
      return { ...q, type: newType, options: [], correctAnswer: null };
    }));
  };

  const addOption = (qId) => {
    setQuestions(prev => prev.map(q => q.id === qId ? { ...q, options: [...q.options, { ar: '', en: '' }] } : q));
  };

  const removeOption = (qId, idx) => {
    setQuestions(prev => prev.map(q => {
      if (q.id !== qId) return q;
      const newOpts = q.options.filter((_, i) => i !== idx);
      let newCorrect = q.correctAnswer;
      if (q.type === 'single_choice' || q.type === 'true_false') {
        if (q.correctAnswer === idx) newCorrect = 0;
        else if (q.correctAnswer > idx) newCorrect = q.correctAnswer - 1;
      } else if (q.type === 'multiple_choice') {
        newCorrect = q.correctAnswer
          .filter(i => i !== idx)
          .map(i => i > idx ? i - 1 : i);
      }
      return { ...q, options: newOpts, correctAnswer: newCorrect };
    }));
  };

  const updateOption = (qId, idx, field, value) => {
    setQuestions(prev => prev.map(q => {
      if (q.id !== qId) return q;
      const newOpts = q.options.map((o, i) => i === idx ? { ...o, [field]: value } : o);
      return { ...q, options: newOpts };
    }));
  };

  const setCorrectSingle = (qId, idx) => {
    setQuestions(prev => prev.map(q => q.id === qId ? { ...q, correctAnswer: idx } : q));
  };

  const toggleCorrectMultiple = (qId, idx) => {
    setQuestions(prev => prev.map(q => {
      if (q.id !== qId) return q;
      const cur = Array.isArray(q.correctAnswer) ? q.correctAnswer : [];
      const newCorrect = cur.includes(idx) ? cur.filter(i => i !== idx) : [...cur, idx];
      return { ...q, correctAnswer: newCorrect };
    }));
  };

  const addQuestion = () => {
    setQuestions(prev => [...prev, emptyQuestion()]);
  };

  const removeQuestion = (qId) => {
    setQuestions(prev => prev.length > 1 ? prev.filter(q => q.id !== qId) : prev);
  };

  const moveQuestion = (qId, dir) => {
    setQuestions(prev => {
      const idx = prev.findIndex(q => q.id === qId);
      if (idx < 0) return prev;
      const newIdx = dir === 'up' ? idx - 1 : idx + 1;
      if (newIdx < 0 || newIdx >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[newIdx]] = [copy[newIdx], copy[idx]];
      return copy;
    });
  };

  const validate = () => {
    if (!titleAr.trim()) { show(t('testTitleAr') + ' — ' + t('fieldRequired'), 'error'); return false; }
    // v34 — مع السحب التلقائي عند الفتح يجوز حفظ الاختبار بلا أسئلة مرفقة
    const realQuestions = bankDraw ? questions.filter(q => q.textAr.trim()) : questions;
    for (let i = 0; i < realQuestions.length; i++) {
      const q = realQuestions[i];
      if (!q.textAr.trim()) {
        show(`${t('questionNumber')} ${i + 1}: ${t('questionTextAr')} — ${t('fieldRequired')}`, 'error');
        return false;
      }
      // b19 — تحقق الأنواع الجديدة
      if (q.type === 'matching') {
        const left = q.options?.left || [];
        const right = q.options?.right || [];
        if (left.length < 2) {
          show(`${t('questionNumber')} ${i + 1}: ${t('quizMatchPairsEditor')} — ${t('fieldRequired')}`, 'error');
          return false;
        }
        for (let p = 0; p < left.length; p++) {
          if (!left[p]?.ar?.trim() || !right[p]?.ar?.trim()) {
            show(`${t('questionNumber')} ${i + 1} (${p + 1}): ${t('fieldRequired')}`, 'error');
            return false;
          }
        }
      }
      if (q.type === 'fill_blank') {
        const blanks = (q.textAr.match(/___/g) || []).length;
        if (blanks === 0) {
          show(`${t('questionNumber')} ${i + 1}: ${t('quizNoBlanksWarn')}`, 'error');
          return false;
        }
        const groups = Array.isArray(q.correctAnswer) ? q.correctAnswer : [];
        if (groups.length !== blanks || groups.some(g => !Array.isArray(g) || !g.some(a => String(a).trim()))) {
          show(`${t('questionNumber')} ${i + 1}: ${t('quizAcceptedBlank')} — ${t('fieldRequired')}`, 'error');
          return false;
        }
      }
      if (q.type === 'single_choice' || q.type === 'multiple_choice') {
        if (q.options.length < 2) {
          show(`${t('questionNumber')} ${i + 1}: ${t('questionOptions')} — ${t('fieldRequired')}`, 'error');
          return false;
        }
        for (const o of q.options) {
          if (!o.ar.trim()) {
            show(`${t('questionNumber')} ${i + 1}: ${t('optionTextAr')} — ${t('fieldRequired')}`, 'error');
            return false;
          }
        }
        if (q.type === 'single_choice' && (q.correctAnswer === null || q.correctAnswer === undefined)) {
          show(`${t('questionNumber')} ${i + 1}: ${t('correctAnswer')}`, 'error');
          return false;
        }
        if (q.type === 'multiple_choice' && (!Array.isArray(q.correctAnswer) || q.correctAnswer.length === 0)) {
          show(`${t('questionNumber')} ${i + 1}: ${t('correctAnswers')}`, 'error');
          return false;
        }
      }
    }
    return true;
  };

  // v41 — عنوان الدرس المرتبط (عنوان اللوحة عند الفتح من محتويات المقرر،
  // وإلا من قائمة الدروس عند الربط من شاشة الاختبارات)
  const selLessonTitle = lessonTitle
    || (lessons.find(l => l.id === lessonSel)?.title?.[lang])
    || (lessons.find(l => l.id === lessonSel)?.title?.ar)
    || '';

  const buildPayload = (finalStatus) => {
    return {
      titleAr: titleAr.trim(),
      titleEn: titleEn.trim() || null,
      descAr: descAr.trim() || null,
      descEn: descEn.trim() || null,
      durationMin: Number(durationMin) || 0,
      passingScore: Number(passingScore) || 0,
      attemptsLimit: Number(attemptsLimit) || 0,
      showAnswers,
      startTime: startTime ? new Date(startTime).toISOString() : null,
      endTime: endTime ? new Date(endTime).toISOString() : null,
      status: finalStatus,
      // b19 — وضع اختبار الدرس + العرض العشوائي + b24 نسبة الصعوبة
      // v41 — lessonSel (والصريحة دائماً: null = بلا درس/فك الربط عمداً)
      lessonId: lessonSel || null,
      questionCount: Math.max(0, Number(questionCount) || 0),
      shuffleQuestions,
      shuffleAnswers,
      // b24 — '' = بلا توجيه، والخادم يقيد القيمة إلى 1..100
      difficultyPercent: difficultyPercent === '' ? '' : Number(difficultyPercent),
      // v34 — السحب التلقائي عند فتح الاختبار للطالب (معايير السحب مع الاختبار)
      bankDraw,
      bankChapters: bankDraw ? autoSelected : [],
      bankCount: bankDraw ? (Number(autoCount) || 0) : 0,
      // Anti-cheat
      forceFullscreen,
      blockCopyPaste,
      detectTabSwitch,
      lockNewTab,
      maxTabSwitches: Number(maxTabSwitches) || 0,
      // Certificates
      autoCertificate,
      certificateTitleAr: certificateTitleAr.trim() || null,
      certificateTitleEn: certificateTitleEn.trim() || null,
      questions: (bankDraw ? questions.filter(q => q.textAr.trim()) : questions).map(q => ({
        type: q.type,
        textAr: q.textAr.trim(),
        textEn: q.textEn.trim() || null,
        hint: q.hint && (q.hint.ar || q.hint.en) ? q.hint : undefined,
        points: Number(q.points) || 1,
        options: q.options && (Array.isArray(q.options) ? q.options.length > 0 : (q.options.left?.length > 0)) ? q.options : undefined,
        // b19 — صورة سؤال الرسم
        ...(q.type === 'drawing' ? { imageUrl: q.imageUrl || null } : {}),
        // b24 — صعوبة السؤال
        difficulty: q.difficulty || '',
        correctAnswer: q.correctAnswer ?? null,
      })),
    };
  };

  const handleSave = async (finalStatus) => {
    if (!validate()) return;
    setSaving(true);
    try {
      const payload = buildPayload(finalStatus);
      if (testId) {
        await updateTest(testId, payload);
      } else {
        await createTest(courseId, payload);
      }
      // v39 — تنبيه واضح عند الحفظ كمسودة (لا يراه الطالب حتى النشر)
      if (finalStatus === 'draft') {
        show(lang === 'ar'
          ? 'تم الحفظ كمسودة — لن يظهر الاختبار للطالب حتى نشره (زر «نشر» أعلى المنشئ)'
          : 'Saved as draft — the test is hidden from students until you publish it ("Publish" button above)', 'info');
      } else {
        show(t('success'));
      }
      onDone();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setSaving(false);
    }
  };

  // ---- Question Bank import ----
  const handleImportFromBank = async () => {
    if (!testId) {
      show(lang === 'ar' ? 'احفظ الاختبار أولاً قبل الاستيراد من البنك' : 'Save the test first before importing from bank', 'error');
      return;
    }
    if (selectedBankIds.length === 0) {
      show(lang === 'ar' ? 'اختر أسئلة للاستيراد' : 'Select questions to import', 'error');
      return;
    }
    setImporting(true);
    try {
      const count = await importFromBank(courseId, testId, selectedBankIds);
      show(lang === 'ar' ? `تم استيراد ${count} سؤال` : `${count} questions imported`);
      setActivePanel(null);
      setSelectedBankIds([]);
      // Reload test to get new questions
      await load();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setImporting(false);
    }
  };

  // ---- Excel import ----
  const handleExcelUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    try {
      // Save to bank + add to current test (if test exists, we add; otherwise just save to bank)
      const result = await importQuestionsFromExcel(file, { saveToBank: true });
      show(lang === 'ar'
        ? `تم استيراد ${result.questions.length} سؤال (${result.bankSaved} محفوظ في البنك)`
        : `${result.questions.length} questions parsed (${result.bankSaved} saved to bank)`);
      // If test exists, import from bank into the test
      if (testId && result.questions.length > 0) {
        // The bank IDs aren't returned directly; reload bank and import the most-recent N items
        const items = await getQuestionBank();
        // Match by textAr
        const importedTexts = new Set(result.questions.map(q => q.textAr));
        const matchingIds = items.filter(it => importedTexts.has(it.text.ar)).map(it => it.id);
        if (matchingIds.length > 0) {
          await importFromBank(courseId, testId, matchingIds);
          await load();
        }
      } else if (!testId) {
        // Just append the parsed questions to the local list
        setQuestions(prev => [
          ...prev,
          ...result.questions.map(q => ({
            id: `imp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            type: q.type,
            textAr: q.textAr,
            textEn: q.textEn || '',
            hint: { ar: q.hintAr || '', en: q.hintEn || '' },
            points: q.points,
            options: q.options || [],
            correctAnswer: q.correctAnswer,
            imageUrl: q.imageUrl || null,
            // b24 — الصعوبة تُنقل من القالب إلى قائمة الأسئلة
            difficulty: q.difficulty || '',
          })),
        ]);
      }
      setActivePanel(null);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setImporting(false);
      // Reset input
      e.target.value = '';
    }
  };

  if (loading) {
    return (
      <div className="text-center py-16">
        <i className="fas fa-spinner fa-spin text-pri text-3xl" />
      </div>
    );
  }

  return (
    <div className="anim-fade max-w-5xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-xl font-extrabold text-dark">
          <i className="fas fa-clipboard-question text-pri me-2" />
          {lessonId
            ? <span>{testId ? t('editQuiz') : t('addQuiz')}{lessonTitle ? <span className="text-muted font-bold text-sm ms-2">— {lessonTitle}</span> : null}</span>
            : (testId ? t('editTest') : t('addTest'))}
        </h2>
        {(lessonId || lessonSel) && (
          <span className="px-3 py-1.5 rounded-xl bg-pri-50 text-pri text-xs font-extrabold">
            <i className="fas fa-link me-1.5" />{t('quizBindLesson')}
          </span>
        )}
        <button onClick={onDone} className="btn btn-ghost btn-sm">
          <i className="fas fa-arrow-right" />{t('back')}
        </button>
      </div>

      {/* Test metadata */}
      <div className="card p-6 mb-6">
        <h3 className="font-extrabold text-dark mb-4 pb-2 border-b border-surface2">
          <i className="fas fa-info-circle text-pri me-2" />{t('testTitle')}
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="field-group">
            <label className="field-label">{t('testTitleAr')} *</label>
            <input className="field-input" value={titleAr} onChange={e => setTitleAr(e.target.value)} placeholder="اختبار منتصف الفصل" />
          </div>
          <div className="field-group">
            <label className="field-label">{t('testTitleEn')}</label>
            <input className="field-input" value={titleEn} onChange={e => setTitleEn(e.target.value)} placeholder="Midterm Exam" dir="ltr" />
          </div>
          <div className="field-group">
            <label className="field-label">{t('testDescAr')}</label>
            <textarea className="field-input" rows={2} value={descAr} onChange={e => setDescAr(e.target.value)} />
          </div>
          <div className="field-group">
            <label className="field-label">{t('testDescEn')}</label>
            <textarea className="field-input" rows={2} value={descEn} onChange={e => setDescEn(e.target.value)} dir="ltr" />
          </div>
          <div className="field-group">
            <label className="field-label">{t('testDuration')}</label>
            <input type="number" min={0} className="field-input" value={durationMin} onChange={e => setDurationMin(e.target.value)} />
          </div>
          <div className="field-group">
            <label className="field-label">{t('testPassingScore')}</label>
            <input type="number" min={0} max={100} className="field-input" value={passingScore} onChange={e => setPassingScore(e.target.value)} />
          </div>
          <div className="field-group">
            <label className="field-label">{t('testAttemptsLimit')}</label>
            <input type="number" min={0} className="field-input" value={attemptsLimit} onChange={e => setAttemptsLimit(e.target.value)} />
          </div>
          {/* v41 — ربط الاختبار بدرس: من شاشة الاختبارات أيضاً — المرتبط بدرس
              يظهر تحت الدرس في محتويات المقرر (المعلم + الطالب) */}
          <div className="field-group">
            <label className="field-label">
              <i className="fas fa-link me-1 text-vio" />{t('quizLinkLesson')}
            </label>
            {lessonFixed ? (
              <div className="field-input !py-2 bg-surface2 font-bold truncate">
                <i className="fas fa-lock me-2 text-muted" />{lessonTitle || '—'}
              </div>
            ) : (
              <select className="field-input" value={lessonSel} onChange={e => setLessonSel(e.target.value)}>
                <option value="">{t('quizNoLesson')}</option>
                {lessons.map(l => (
                  <option key={l.id} value={l.id}>{l.title?.[lang] || l.title?.ar}</option>
                ))}
              </select>
            )}
            <p className="text-[11px] text-muted mt-1">{t('quizLinkLessonHint')}</p>
          </div>
          <div className="field-group flex items-end">
            <label className="flex items-center gap-3 cursor-pointer">
              <input type="checkbox" checked={showAnswers} onChange={e => setShowAnswers(e.target.checked)} className="w-5 h-5" />
              <span className="font-bold text-dark">{t('testShowAnswers')}</span>
            </label>
          </div>
          <div className="field-group">
            <label className="field-label">{t('testStartTime')}</label>
            <input type="datetime-local" className="field-input" value={startTime} onChange={e => setStartTime(e.target.value)} />
          </div>
          <div className="field-group">
            <label className="field-label">{t('testEndTime')}</label>
            <input type="datetime-local" className="field-input" value={endTime} onChange={e => setEndTime(e.target.value)} />
          </div>
          {/* b19 — العرض العشوائي (اختبارات الدروس) */}
          <div className="field-group">
            <label className="field-label">{t('quizShowCount')}</label>
            <input type="number" min={0} className="field-input" value={questionCount} onChange={e => setQuestionCount(e.target.value)} />
          </div>
          {/* b24 — نسبة الصعوبة المستهدفة */}
          <div className="field-group">
            <label className="field-label">
              <i className="fas fa-gauge-high me-1 text-pri" />{t('quizDifficultyPercent')}
            </label>
            <input type="number" min={0} max={100} className="field-input" value={difficultyPercent}
              onChange={e => setDifficultyPercent(e.target.value)}
              placeholder={lang === 'ar' ? 'بدون توجيه' : 'no targeting'} />
            <div className="flex gap-1.5 mt-1.5">
              {[
                { v: 30, l: lang === 'ar' ? 'سهل' : 'Easy' },
                { v: 50, l: lang === 'ar' ? 'متوسط' : 'Medium' },
                { v: 70, l: lang === 'ar' ? 'صعب' : 'Hard' },
              ].map(o => (
                <button key={o.v} type="button" onClick={() => setDifficultyPercent(String(o.v))}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors ${Number(difficultyPercent) === o.v ? 'bg-pri text-white border-pri' : 'bg-white border-surface2 text-muted hover:border-pri'}`}>
                  {o.l} {o.v}%
                </button>
              ))}
            </div>
          </div>
          <div className="field-group flex items-end gap-6">
            <label className="flex items-center gap-3 cursor-pointer">
              <input type="checkbox" checked={shuffleQuestions} onChange={e => setShuffleQuestions(e.target.checked)} className="w-5 h-5" />
              <span className="font-bold text-dark text-sm">{t('quizShuffleQuestions')}</span>
            </label>
            <label className="flex items-center gap-3 cursor-pointer">
              <input type="checkbox" checked={shuffleAnswers} onChange={e => setShuffleAnswers(e.target.checked)} className="w-5 h-5" />
              <span className="font-bold text-dark text-sm">{t('quizShuffleAnswers')}</span>
            </label>
          </div>
        </div>
      </div>

      {/* Anti-cheat settings */}
      <div className="card p-6 mb-6">
        <h3 className="font-extrabold text-dark mb-4 pb-2 border-b border-surface2">
          <i className="fas fa-shield-halved text-pri me-2" />
          {lang === 'ar' ? 'إعدادات منع الغش' : 'Anti-Cheat Settings'}
        </h3>
        <div className="space-y-3">
          <label className="flex items-start gap-3 p-3 rounded-xl border-2 border-surface2 cursor-pointer hover:border-pri/30">
            <input type="checkbox" checked={forceFullscreen} onChange={e => setForceFullscreen(e.target.checked)} className="w-5 h-5 mt-0.5" />
            <div>
              <p className="font-bold text-dark">{lang === 'ar' ? 'إلزام ملء الشاشة' : 'Force Fullscreen'}</p>
              <p className="text-xs text-muted">{lang === 'ar' ? 'يُجبر الطالب على البقاء في وضع ملء الشاشة أثناء الاختبار. يُسجَّل الخروج منه.' : 'Forces the student to stay in fullscreen mode during the test. Exits are logged.'}</p>
            </div>
          </label>
          <label className="flex items-start gap-3 p-3 rounded-xl border-2 border-surface2 cursor-pointer hover:border-pri/30">
            <input type="checkbox" checked={blockCopyPaste} onChange={e => setBlockCopyPaste(e.target.checked)} className="w-5 h-5 mt-0.5" />
            <div>
              <p className="font-bold text-dark">{lang === 'ar' ? 'حظر النسخ واللصق' : 'Block Copy / Paste'}</p>
              <p className="text-xs text-muted">{lang === 'ar' ? 'يحظر النسخ واللصق والقائمة اليمنى واختصارات لوحة المفاتيح (Ctrl+C/V/X، F12، Ctrl+Shift+I).' : 'Blocks copy, paste, right-click, and keyboard shortcuts (Ctrl+C/V/X, F12, Ctrl+Shift+I).'}</p>
            </div>
          </label>
          <label className="flex items-start gap-3 p-3 rounded-xl border-2 border-surface2 cursor-pointer hover:border-pri/30">
            <input type="checkbox" checked={detectTabSwitch} onChange={e => setDetectTabSwitch(e.target.checked)} className="w-5 h-5 mt-0.5" />
            <div>
              <p className="font-bold text-dark">{lang === 'ar' ? 'كشف تبديل التبويب' : 'Detect Tab Switching'}</p>
              <p className="text-xs text-muted">{lang === 'ar' ? 'يسجّل كل مرة يغادر فيها الطالب التبويب. عند تجاوز الحد الأقصى يتم التسليم التلقائي.' : 'Logs every time the student leaves the tab. Auto-submits after the max limit is reached.'}</p>
            </div>
          </label>
          {detectTabSwitch && (
            <div className="field-group">
              <label className="field-label">{lang === 'ar' ? 'الحد الأقصى لتبديل التبويب (0 = تحذير فقط)' : 'Max Tab Switches (0 = warn only)'}</label>
              <input type="number" min={0} className="field-input" value={maxTabSwitches} onChange={e => setMaxTabSwitches(e.target.value)} />
            </div>
          )}
          {/* v94 — قفل أسئلة الاختبار من الفتح في تبويب جديد */}
          <label className="flex items-start gap-3 p-3 rounded-xl border-2 border-surface2 cursor-pointer hover:border-pri/30">
            <input type="checkbox" checked={lockNewTab} onChange={e => setLockNewTab(e.target.checked)} className="w-5 h-5 mt-0.5" />
            <div>
              <p className="font-bold text-dark">{lang === 'ar' ? 'قفل الفتح في تبويب جديد' : 'Lock New-Tab Opening'}</p>
              <p className="text-xs text-muted">{lang === 'ar' ? 'يحظر فتح الروابط داخل الاختبار في تبويب جديد (زر أيمن/وسط/الضغط المركب)، ويقفل الاختبار على تبويب واحد فقط — أي تبويب ثانٍ يفتح نفس الاختبار يحصل على شاشة حجب بلا أداء.' : 'Blocks opening in-test links in a new tab (right/middle/ctrl-click) and locks the test to a single tab — any second tab opening the same test gets a blocking screen.'}</p>
            </div>
          </label>
        </div>
      </div>

      {/* Certificate settings */}
      <div className="card p-6 mb-6">
        <h3 className="font-extrabold text-dark mb-4 pb-2 border-b border-surface2">
          <i className="fas fa-award text-acc me-2" />
          {lang === 'ar' ? 'إعدادات الشهادات' : 'Certificate Settings'}
        </h3>
        <div className="space-y-3">
          <label className="flex items-start gap-3 p-3 rounded-xl border-2 border-surface2 cursor-pointer hover:border-pri/30">
            <input type="checkbox" checked={autoCertificate} onChange={e => setAutoCertificate(e.target.checked)} className="w-5 h-5 mt-0.5" />
            <div>
              <p className="font-bold text-dark">{lang === 'ar' ? 'إصدار شهادة PDF تلقائياً للناجحين' : 'Auto-issue PDF certificate to passing students'}</p>
              <p className="text-xs text-muted">{lang === 'ar' ? 'يُصدر شهادة PDF تلقائياً عند اجتياز الاختبار. يمكن للطالب تحميلها من صفحة "شهاداتي".' : 'Automatically generates a PDF certificate on pass. Students can download it from "My Certificates".'}</p>
            </div>
          </label>
          {autoCertificate && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="field-group">
                <label className="field-label">{lang === 'ar' ? 'عنوان الشهادة (عربي)' : 'Certificate Title (Arabic)'}</label>
                <input className="field-input" value={certificateTitleAr} onChange={e => setCertificateTitleAr(e.target.value)} placeholder={lang === 'ar' ? 'شهادة إتمام' : 'Certificate of Completion'} />
              </div>
              <div className="field-group">
                <label className="field-label">{lang === 'ar' ? 'عنوان الشهادة (إنجليزي)' : 'Certificate Title (English)'}</label>
                <input className="field-input" value={certificateTitleEn} onChange={e => setCertificateTitleEn(e.target.value)} placeholder="Certificate of Completion" dir="ltr" />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Questions */}
      <div className="card p-6 mb-6">
        <div className="flex items-center justify-between mb-4 pb-2 border-b border-surface2">
          <h3 className="font-extrabold text-dark">
            <i className="fas fa-list-ol text-pri me-2" />{t('testQuestions')} ({questions.length})
            {/* v34 — شارة وضع السحب التلقائي عند الفتح */}
            {bankDraw && (
              <span className="ms-2 px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-em2-50 text-em2 border border-em2/40 align-middle">
                <i className="fas fa-bolt me-1" />{lang === 'ar' ? 'سحب تلقائي عند الفتح' : 'Auto-draw at open'}
              </span>
            )}
          </h3>
          <div className="flex items-center gap-2 flex-wrap">
            {/* v33 — «من البنك» يفتح لوحة البنك: الاختيار الآلي أولاً ثم اليدوي */}
            <button onClick={openBankPanel} className="btn btn-pri btn-sm">
              <i className="fas fa-wand-magic-sparkles" />{lang === 'ar' ? 'اختيار آلي من البنك' : 'Auto-pick from Bank'}
            </button>
            <button onClick={() => setActivePanel('excel')} className="btn btn-acc btn-sm">
              <i className="fas fa-file-excel" />{lang === 'ar' ? 'Excel' : 'Excel'}
            </button>
            <button onClick={downloadImportTemplate} className="btn btn-ghost btn-sm" title={lang === 'ar' ? 'تحميل قالب Excel' : 'Download Excel template'}>
              <i className="fas fa-download" />{lang === 'ar' ? 'قالب' : 'Template'}
            </button>
            <button onClick={addQuestion} className="btn btn-pri btn-sm">
              <i className="fas fa-plus" />{t('addQuestion')}
            </button>
          </div>
        </div>

        <div className="space-y-5">
          {questions.map((q, qIdx) => (
            <div key={q.id} className="border-2 border-surface2 rounded-2xl p-5 bg-surface">
              <div className="flex items-center justify-between mb-3">
                <span className="font-extrabold text-pri">{t('questionNumber')} {qIdx + 1}</span>
                <div className="flex items-center gap-2">
                  <button onClick={() => moveQuestion(q.id, 'up')} disabled={qIdx === 0} className="btn btn-ghost btn-sm !p-2"><i className="fas fa-arrow-up" /></button>
                  <button onClick={() => moveQuestion(q.id, 'down')} disabled={qIdx === questions.length - 1} className="btn btn-ghost btn-sm !p-2"><i className="fas fa-arrow-down" /></button>
                  <button onClick={() => removeQuestion(q.id)} disabled={questions.length === 1} className="btn btn-danger btn-sm !p-2"><i className="fas fa-trash" /></button>
                </div>
              </div>

              {/* Type + points + difficulty */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-3">
                <div className="field-group !mb-0">
                  <label className="field-label">{t('questionType')}</label>
                  <select className="field-input" value={q.type} onChange={e => changeQuestionType(q.id, e.target.value)}>
                    {QUESTION_TYPES.map(qt => (
                      <option key={qt.id} value={qt.id}>{t('questionType' + qt.id.split('_').map(s => s[0].toUpperCase() + s.slice(1)).join(''))}</option>
                    ))}
                  </select>
                </div>
                <div className="field-group !mb-0">
                  <label className="field-label">{t('questionPoints')}</label>
                  <input type="number" min={0} step={0.5} className="field-input" value={q.points} onChange={e => updateQuestion(q.id, 'points', e.target.value)} />
                </div>
                {/* b24 — صعوبة السؤال */}
                <div className="field-group !mb-0">
                  <label className="field-label">{t('quizDifficultyLevel')}</label>
                  <select className="field-input" value={q.difficulty || ''} onChange={e => updateQuestion(q.id, 'difficulty', e.target.value)}>
                    <option value="">{lang === 'ar' ? 'بدون تحديد (تُعامل كمتوسط)' : 'Unset (treated as medium)'}</option>
                    <option value="1">{lang === 'ar' ? '1 — سهل جداً' : '1 — Very easy'}</option>
                    <option value="2">{lang === 'ar' ? '2 — سهل' : '2 — Easy'}</option>
                    <option value="3">{lang === 'ar' ? '3 — متوسط' : '3 — Medium'}</option>
                    <option value="4">{lang === 'ar' ? '4 — صعب' : '4 — Hard'}</option>
                    <option value="5">{lang === 'ar' ? '5 — صعب جداً' : '5 — Very hard'}</option>
                  </select>
                </div>
              </div>

              {/* Question text */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
                <div className="field-group !mb-0">
                  <label className="field-label">{t('questionTextAr')} *</label>
                  <textarea className="field-input" rows={2} value={q.textAr} onChange={e => updateQuestion(q.id, 'textAr', e.target.value)} />
                </div>
                <div className="field-group !mb-0">
                  <label className="field-label">{t('questionTextEn')}</label>
                  <textarea className="field-input" rows={2} value={q.textEn} onChange={e => updateQuestion(q.id, 'textEn', e.target.value)} dir="ltr" />
                </div>
              </div>

              {/* Hint */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
                <div className="field-group !mb-0">
                  <label className="field-label">{t('hintAr')}</label>
                  <input className="field-input" value={q.hint.ar} onChange={e => updateQuestion(q.id, 'hint', { ...q.hint, ar: e.target.value })} />
                </div>
                <div className="field-group !mb-0">
                  <label className="field-label">{t('hintEn')}</label>
                  <input className="field-input" value={q.hint.en} onChange={e => updateQuestion(q.id, 'hint', { ...q.hint, en: e.target.value })} dir="ltr" />
                </div>
              </div>

              {/* Options for single / multiple / true_false */}
              {(q.type === 'single_choice' || q.type === 'multiple_choice' || q.type === 'true_false') && (
                <div className="bg-white rounded-2xl p-4 border border-surface2">
                  <div className="flex items-center justify-between mb-3">
                    <label className="field-label !mb-0">{t('questionOptions')}</label>
                    {q.type !== 'true_false' && (
                      <button onClick={() => addOption(q.id)} className="btn btn-acc btn-sm">
                        <i className="fas fa-plus" />{t('addOption')}
                      </button>
                    )}
                  </div>
                  <div className="space-y-2">
                    {q.options.map((opt, idx) => (
                      <div key={idx} className="flex items-center gap-3 bg-surface rounded-xl p-3">
                        {q.type === 'single_choice' || q.type === 'true_false' ? (
                          <input
                            type="radio"
                            name={`correct_${q.id}`}
                            checked={q.correctAnswer === idx}
                            onChange={() => setCorrectSingle(q.id, idx)}
                            className="w-5 h-5 accent-em2"
                            title={t('correctAnswer')}
                          />
                        ) : (
                          <input
                            type="checkbox"
                            checked={Array.isArray(q.correctAnswer) && q.correctAnswer.includes(idx)}
                            onChange={() => toggleCorrectMultiple(q.id, idx)}
                            className="w-5 h-5 accent-em2"
                            title={t('correctAnswers')}
                          />
                        )}
                        <input className="field-input !py-2 flex-1" value={opt.ar} onChange={e => updateOption(q.id, idx, 'ar', e.target.value)} placeholder={t('optionTextAr')} />
                        <input className="field-input !py-2 flex-1" value={opt.en} onChange={e => updateOption(q.id, idx, 'en', e.target.value)} placeholder={t('optionTextEn')} dir="ltr" />
                        {q.type !== 'true_false' && q.options.length > 2 && (
                          <button onClick={() => removeOption(q.id, idx)} className="btn btn-danger btn-sm !p-2"><i className="fas fa-times" /></button>
                        )}
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-muted mt-2">
                    <i className="fas fa-info-circle me-1" />
                    {q.type === 'single_choice' || q.type === 'true_false'
                      ? (lang === 'ar' ? 'حدد الإجابة الصحيحة بالنقر على الدائرة' : 'Select the correct answer by clicking the circle')
                      : (lang === 'ar' ? 'حدد كل الإجابات الصحيحة بالنقر على المربعات' : 'Select all correct answers by checking the boxes')}
                  </p>
                </div>
              )}

              {/* Acceptable answers for short_answer */}
              {q.type === 'short_answer' && (
                <div className="bg-white rounded-2xl p-4 border border-surface2">
                  <label className="field-label">{t('acceptableAnswers')}</label>
                  <p className="text-xs text-muted mb-2">
                    <i className="fas fa-info-circle me-1" />
                    {lang === 'ar' ? 'أدخل كل الإجابات المقبولة (مثال: "القاهرة", "Cairo"). سيتم التصحيح التلقائي بمطابقة أي منها.' : 'Enter all acceptable answers. Auto-grading matches any of them (case-insensitive).'}
                  </p>
                  <div className="space-y-2">
                    {(Array.isArray(q.correctAnswer) ? q.correctAnswer : []).map((ans, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          className="field-input !py-2 flex-1"
                          value={ans}
                          onChange={e => {
                            const newList = [...q.correctAnswer];
                            newList[idx] = e.target.value;
                            updateQuestion(q.id, 'correctAnswer', newList);
                          }}
                          placeholder={lang === 'ar' ? 'إجابة مقبولة' : 'Acceptable answer'}
                        />
                        <button onClick={() => updateQuestion(q.id, 'correctAnswer', q.correctAnswer.filter((_, i) => i !== idx))} className="btn btn-danger btn-sm !p-2"><i className="fas fa-times" /></button>
                      </div>
                    ))}
                    <button onClick={() => updateQuestion(q.id, 'correctAnswer', [...(q.correctAnswer || []), ''])} className="btn btn-acc btn-sm">
                      <i className="fas fa-plus" />{lang === 'ar' ? 'إضافة إجابة مقبولة' : 'Add acceptable answer'}
                    </button>
                  </div>
                  <p className="text-xs text-acc-dark mt-2 bg-acc-50 p-2 rounded-lg">
                    <i className="fas fa-exclamation-triangle me-1" />
                    {lang === 'ar' ? 'ملاحظة: إذا تركت القائمة فارغة، سيكون التصحيح يدوياً.' : 'Note: If list is empty, grading will be manual.'}
                  </p>
                </div>
              )}

              {/* Essay info */}
              {q.type === 'essay' && (
                <div className="bg-acc-50 border border-acc-100 rounded-2xl p-4">
                  <p className="text-sm text-acc-dark">
                    <i className="fas fa-info-circle me-1" />
                    {lang === 'ar' ? 'سيقوم المعلم بتصحيح هذا السؤال يدوياً بعد التسليم.' : 'This question will be graded manually by the teacher after submission.'}
                  </p>
                </div>
              )}

              {/* b19 — محرر التوصيل بين عمودين */}
              {q.type === 'matching' && (
                <div className="bg-white rounded-2xl p-4 border border-surface2">
                  <div className="flex items-center justify-between mb-3">
                    <label className="field-label !mb-0">{t('quizMatchPairsEditor')}</label>
                    <button
                      onClick={() => updateQuestion(q.id, 'options', {
                        left: [...(q.options?.left || []), { ar: '', en: '' }],
                        right: [...(q.options?.right || []), { ar: '', en: '' }],
                      })}
                      className="btn btn-acc btn-sm"
                    >
                      <i className="fas fa-plus" />{t('quizAddPair')}
                    </button>
                  </div>
                  <div className="space-y-2">
                    {(q.options?.left || []).map((lItem, idx) => {
                      const rItem = q.options?.right?.[idx] || { ar: '', en: '' };
                      return (
                        <div key={idx} className="flex items-center gap-2 bg-surface rounded-xl p-2.5">
                          <span className="w-7 h-7 rounded-lg bg-pri-50 text-pri flex items-center justify-center text-xs font-black shrink-0">{idx + 1}</span>
                          <input
                            className="field-input !py-2 flex-1"
                            value={lItem.ar}
                            onChange={e => {
                              const L = [...q.options.left];
                              L[idx] = { ...L[idx], ar: e.target.value };
                              updateQuestion(q.id, 'options', { ...q.options, left: L });
                            }}
                            placeholder={`${t('quizPairLeft')} (عربي)`}
                          />
                          <i className="fas fa-arrows-left-right text-muted text-xs shrink-0" />
                          <input
                            className="field-input !py-2 flex-1"
                            value={rItem.ar}
                            onChange={e => {
                              const R = [...q.options.right];
                              R[idx] = { ...R[idx], ar: e.target.value };
                              updateQuestion(q.id, 'options', { ...q.options, right: R });
                            }}
                            placeholder={`${t('quizPairRight')} (عربي)`}
                          />
                          {(q.options?.left?.length || 0) > 2 && (
                            <button
                              onClick={() => updateQuestion(q.id, 'options', {
                                left: q.options.left.filter((_, i2) => i2 !== idx),
                                right: q.options.right.filter((_, i2) => i2 !== idx),
                              })}
                              className="btn btn-danger btn-sm !p-2"
                            ><i className="fas fa-times" /></button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-xs text-muted mt-2">
                    <i className="fas fa-info-circle me-1" />
                    {lang === 'ar' ? 'عند العرض للطالب يُخلط عمود اليمين تلقائياً، والتصحيح تلقائي بمطابقة كل عنصر بتطابقه.' : 'The right column is shuffled for students; grading is automatic by exact matching.'}
                  </p>
                </div>
              )}

              {/* b19 — محرر ملء الفراغات */}
              {q.type === 'fill_blank' && (
                <div className="bg-white rounded-2xl p-4 border border-surface2">
                  <label className="field-label">{t('quizFillBlanksEditor')}</label>
                  <p className="text-xs text-muted mb-3">
                    <i className="fas fa-info-circle me-1" />
                    {lang === 'ar' ? 'مثال: «عاصمة مصر هي ___» — كل ___ يقابلها فراغ واحد.' : 'Example: "The capital of Egypt is ___" — each ___ becomes one blank.'}
                  </p>
                  {(q.textAr.match(/___/g) || []).length === 0 && (
                    <p className="text-xs text-acc-dark bg-acc-50 p-2 rounded-lg mb-3">
                      <i className="fas fa-exclamation-triangle me-1" />{t('quizNoBlanksWarn')}
                    </p>
                  )}
                  <div className="space-y-2">
                    {(() => {
                      const blankCount = (q.textAr.match(/___/g) || []).length;
                      const groups = Array.isArray(q.correctAnswer) ? q.correctAnswer : [];
                      return Array.from({ length: blankCount }).map((_, bi) => (
                        <div key={bi} className="bg-surface rounded-xl p-3">
                          <p className="text-xs font-extrabold text-dark mb-2">
                            <i className="fas fa-keyboard text-pri me-1.5" />{t('quizBlankN')} {bi + 1}
                          </p>
                          <input
                            className="field-input !py-2"
                            value={(groups[bi] || []).join(', ')}
                            onChange={e => {
                              const next = Array.from({ length: blankCount }, (_, k) => groups[k] || []);
                              next[bi] = e.target.value.split(',').map(s => s.trim()).filter(Boolean);
                              updateQuestion(q.id, 'correctAnswer', next);
                            }}
                            placeholder={t('quizAcceptedBlank')}
                          />
                          <p className="text-[10px] text-muted mt-1">{t('quizAcceptedBlank')} — {lang === 'ar' ? 'التصحيح تلقائي (تجاهل حالة الأحرف)' : 'auto-graded (case-insensitive)'}</p>
                        </div>
                      ));
                    })()}
                  </div>
                </div>
              )}

              {/* b19 — محرر سؤال الرسم */}
              {q.type === 'drawing' && (
                <div className="bg-white rounded-2xl p-4 border border-surface2">
                  <label className="field-label">{t('quizDrawingEditor')}</label>
                  <p className="text-xs text-muted mb-3">
                    <i className="fas fa-info-circle me-1" />{t('quizDrawingEditorHint')}
                  </p>
                  {q.imageUrl ? (
                    <div className="flex items-start gap-3">
                      <img src={q.imageUrl} alt="" className="max-h-48 rounded-xl border border-surface2" />
                      <button onClick={() => updateQuestion(q.id, 'imageUrl', null)} className="btn btn-danger btn-sm">
                        <i className="fas fa-trash" />{t('quizRemoveImage')}
                      </button>
                    </div>
                  ) : (
                    <label className="block cursor-pointer">
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          try {
                            const url = await fileToResizedDataUrl(file);
                            updateQuestion(q.id, 'imageUrl', url);
                            show(t('quizImageUploaded'), 'success');
                          } catch {
                            show(t('error'), 'error');
                          }
                          e.target.value = '';
                        }}
                      />
                      <div className="border-2 border-dashed border-pri/30 rounded-2xl p-6 text-center hover:bg-pri-50/50 transition-all">
                        <i className="fas fa-image text-pri text-2xl mb-2" />
                        <p className="font-bold text-dark text-sm">{t('quizUploadImage')}</p>
                        <p className="text-xs text-muted">PNG / JPG — {lang === 'ar' ? 'تُصغَّر تلقائياً' : 'auto-resized'}</p>
                      </div>
                    </label>
                  )}
                  <p className="text-xs text-acc-dark mt-3 bg-acc-50 p-2 rounded-lg">
                    <i className="fas fa-pen-fancy me-1" />{t('quizHasManualNote')}
                  </p>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Save buttons */}
      <div className="card p-5 flex items-center justify-end gap-3 sticky bottom-4">
        <button onClick={() => handleSave('draft')} disabled={saving} className="btn btn-ghost">
          <i className="fas fa-save" />{t('saveDraft')}
        </button>
        <button onClick={() => handleSave('published')} disabled={saving} className="btn btn-pri">
          {saving ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-rocket" />}
          {t('publishTest')}
        </button>
      </div>

      {/* v33 — Bank panel: اختيار آلي (افتراضي) من بنك المقرر + يدوي من بنك المعلم */}
      {activePanel === 'bank' && (
        <div className="fixed inset-0 bg-dark/50 backdrop-blur-sm z-50 flex items-center justify-center p-6" onClick={() => setActivePanel(null)}>
          <div className="bg-white rounded-3xl p-6 max-w-4xl w-full max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-xl font-extrabold text-dark">
                <i className="fas fa-book-bookmark text-pri me-2" />
                {lang === 'ar' ? 'اختيار الأسئلة' : 'Pick Questions'}
              </h3>
              <button onClick={() => setActivePanel(null)} className="btn btn-ghost btn-sm"><i className="fas fa-times" /></button>
            </div>

            {/* التبويبان */}
            <div className="flex gap-2 mb-4">
              {[
                { id: 'auto', icon: 'fa-wand-magic-sparkles', label: lang === 'ar' ? 'تلقائي — بنك المقرر' : 'Auto — Course Bank' },
                { id: 'manual', icon: 'fa-hand-pointer', label: lang === 'ar' ? 'يدوي — بنك المعلم' : 'Manual — My Bank' },
              ].map(tb => (
                <button key={tb.id} type="button" onClick={() => setBankTab(tb.id)}
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-extrabold transition-colors ${bankTab === tb.id ? 'bg-pri text-white' : 'bg-surface2 text-muted hover:text-dark'}`}>
                  <i className={`fas ${tb.icon}`} />{tb.label}
                </button>
              ))}
            </div>

            {bankTab === 'auto' && (
              <div className="flex-1 overflow-y-auto">
                {bankLoading ? (
                  <div className="text-center py-12"><i className="fas fa-spinner fa-spin text-pri text-2xl" /></div>
                ) : !bankSummary || !bankSummary.total ? (
                  <div className="text-center py-10">
                    <i className="fas fa-database text-5xl text-surface2 mb-3" />
                    <p className="font-bold text-dark">{lang === 'ar' ? 'لا يوجد بنك أسئلة لهذا المقرر بعد' : 'No course question bank yet'}</p>
                    <p className="text-sm text-muted mt-2 max-w-md mx-auto">
                      {lang === 'ar'
                        ? 'ارفع ملف بنك أسئلة واحداً لكامل المقرر (نفس قالب النموذج — الشابتر في عمود category) من شاشة إدارة الاختبارات ← زر «بنك المقرر»، ثم سيسحب البرنامج الأسئلة لكل اختبار تلقائياً حسب الشابتر.'
                        : 'Upload one bank file for the whole course (same template — chapter in the category column) from Tests screen → "Course Bank" button. The program will then auto-pick questions for every test by chapter.'}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* v34 — مفتاح السحب التلقائي عند فتح الاختبار للطالب */}
                    <div className={`rounded-2xl p-4 border-2 ${bankDraw ? 'bg-em2-50 border-em2/50' : 'bg-surface border-surface2'}`}>
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-extrabold text-dark text-sm">
                            <i className={`fas ${bankDraw ? 'fa-bolt text-em2' : 'fa-anchor text-muted'} me-2`} />
                            {lang === 'ar' ? 'السحب التلقائي عند فتح الاختبار للطالب' : 'Auto-draw when the student opens the test'}
                          </p>
                          <p className="text-xs text-muted mt-1 leading-relaxed">
                            {bankDraw
                              ? (lang === 'ar'
                                ? 'عند الحفظ لن تُثبّت أسئلة الاختبار — يختار البرنامج لكل طالب أسئلته من بنك المقرر حسب الشابتير والعدد والصعوبة المحددة أدناه، سحباً جديداً عند كل فتح/محاولة. الأسئلة المرفقة بالمنشئ اختيارية: نموذج للمراجعة ونسخة احتياطية إن فارغ البنك.'
                                : 'When saved, test questions are not fixed — the program picks the questions for every student from the course bank by the chapters, count and difficulty below, freshly on every open/attempt. Questions attached in the builder are optional: a sample for review and a fallback if the bank is empty.')
                              : (lang === 'ar'
                                ? 'الأسئلة المرفقة بالمنشئ هي أسئلة الاختبار الثابتة لكل الطلاب (بلا سحب عند الفتح).'
                                : 'The questions attached in the builder are the fixed questions for all students (no draw at open).')}
                          </p>
                        </div>
                        <button type="button" onClick={() => setBankDraw(v => !v)}
                          className={`shrink-0 w-28 rounded-xl border-2 py-2 text-xs font-extrabold transition-colors ${bankDraw ? 'bg-em2 text-white border-em2' : 'bg-white border-surface2 text-muted hover:border-em2'}`}>
                          <i className={`fas ${bankDraw ? 'fa-toggle-on' : 'fa-toggle-off'} me-1.5`} />
                          {bankDraw ? (lang === 'ar' ? 'مفعّل' : 'ON') : (lang === 'ar' ? 'معطّل' : 'OFF')}
                        </button>
                      </div>
                    </div>

                    {/* سياق الدرس — «بناءً على الدرس والشابتر» */}
                    <div className={`rounded-2xl p-3 border-2 text-sm ${lessonChapter ? 'bg-em2-50 border-em2/40' : 'bg-acc-50 border-acc/40'}`}>
                      {lessonSel ? (
                        lessonChapter ? (
                          <p className="font-bold text-dark">
                            <i className="fas fa-link text-em2 me-2" />
                            {lang === 'ar' ? `الدرس «${selLessonTitle}» مربوط بالشابتر:` : `Lesson "${selLessonTitle}" is tagged to chapter:`}{' '}
                            <span className="px-2 py-0.5 rounded-full bg-em2 text-white text-xs font-extrabold">{lessonChapter}</span>
                            {' '}— {lang === 'ar' ? 'اختاره البرنامج تلقائياً (يمكن التعديل)' : 'auto-selected (adjustable)'}
                          </p>
                        ) : (
                          <p className="font-bold text-dark">
                            <i className="fas fa-circle-info text-acc me-2" />
                            {lang === 'ar' ? 'الدرس غير مربوط بشابتر — اختر الشابتير من الأزرار أدناه (يمكن ربط الدرس بشابتر من محرر الدرس).' : 'Lesson has no chapter tag — pick chapters below (tag the lesson from the lesson editor).'}
                          </p>
                        )
                      ) : (
                        <p className="font-bold text-dark">
                          <i className="fas fa-circle-info text-acc me-2" />
                          {lang === 'ar' ? 'اختبار مقرر عام — اختر الشابتير التي يغطيها هذا الاختبار وسيسحب البرنامج الأسئلة منها.' : 'General course test — pick the chapters it covers and the program will draw from them.'}
                        </p>
                      )}
                    </div>

                    {/* v39 — شابتر الدرس غير موجود في البنك: تنبيه صريح بدل فلترة صامتة تفريغ النتائج */}
                    {chapterMismatch && (
                      <div className="rounded-2xl p-3 border-2 bg-acc-50 border-acc/50 text-sm">
                        <p className="font-bold text-dark">
                          <i className="fas fa-triangle-exclamation text-acc me-2" />
                          {lang === 'ar'
                            ? `شابتر الدرس «${chapterMismatch}» غير موجود في ملف البنك — لا توجد أسئلة بهذا الاسم في عمود category.`
                            : `The lesson chapter "${chapterMismatch}" is not in the bank file — no questions carry this name in the category column.`}
                        </p>
                        <p className="text-xs text-muted mt-1">
                          {lang === 'ar'
                            ? `تُركت كل الشابتير محددة حتى لا تُستورد أسئلة صفرية — الشابتير المتاحة في البنك: ${(bankSummary?.chapters || []).map(c => c.chapter || 'بدون شابتر').join('، ') || '—'}. طابق اسم الشابتر في الدرس مع أسماء category في الملف أو اختر يدوياً من الأزرار أدناه.`
                            : `All chapters were left selected so you still get questions — available chapters: ${(bankSummary?.chapters || []).map(c => c.chapter || 'No chapter').join(', ') || '—'}. Match the lesson chapter with the category names in the file or pick manually below.`}
                        </p>
                      </div>
                    )}

                    {/* الشابتير */}
                    <div>
                      <p className="field-label">{lang === 'ar' ? 'الشابتير التي يغطيها الاختبار' : 'Chapters covered by this test'}</p>
                      <div className="flex flex-wrap gap-2 mt-1">
                        <button type="button"
                          onClick={() => setAutoSelected([])}
                          className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border-2 transition-colors ${autoSelected.length === 0 ? 'bg-pri text-white border-pri' : 'bg-white border-surface2 text-muted hover:border-pri'}`}>
                          <i className="fas fa-layer-group me-1.5" />{lang === 'ar' ? 'كل الشابتير' : 'All chapters'} ({bankSummary.total})
                        </button>
                        {(bankSummary.chapters || []).map(c => {
                          const name = c.chapter || (lang === 'ar' ? 'بدون شابتر' : 'No chapter');
                          const active = autoSelected.includes(c.chapter);
                          return (
                            <button key={c.chapter || '_none'} type="button"
                              onClick={() => setAutoSelected(prev => {
                                const key = c.chapter;
                                if (prev.includes(key)) return prev.filter(x => x !== key);
                                return [...prev, key];
                              })}
                              className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border-2 transition-colors ${active ? 'bg-pri text-white border-pri' : 'bg-white border-surface2 text-muted hover:border-pri'}`}>
                              <i className="fas fa-folder me-1.5" />{name} ({c.count})
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* العدد + الصعوبة */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div className="field-group">
                        <label className="field-label">{lang === 'ar' ? 'عدد الأسئلة المطلوب' : 'Questions to pick'}</label>
                        <input type="number" min={0} max={autoAvailable} className="field-input" value={autoCount}
                          onChange={e => setAutoCount(e.target.value)} />
                        <p className="text-[11px] text-muted mt-1">{lang === 'ar' ? '0 = كل أسئلة التحديد' : '0 = all of the selection'}</p>
                      </div>
                      <div className="field-group">
                        <label className="field-label">{lang === 'ar' ? 'نسبة الصعوبة % (اختياري)' : 'Difficulty % (optional)'}</label>
                        <input type="number" min={0} max={100} className="field-input" value={autoPct}
                          onChange={e => setAutoPct(e.target.value)}
                          placeholder={lang === 'ar' ? 'بدون توجيه' : 'no targeting'} />
                        <p className="text-[11px] text-muted mt-1">{autoAvailable} {lang === 'ar' ? 'سؤالاً متاحاً في التحديد' : 'questions available in selection'}</p>
                      </div>
                      <div className="field-group">
                        <label className="field-label">{lang === 'ar' ? 'طريقة الإرفاق' : 'Attach mode'}</label>
                        <div className="grid grid-cols-2 gap-2">
                          {[
                            { v: 'add', label: lang === 'ar' ? 'إضافة' : 'Add', icon: 'fa-plus' },
                            { v: 'replace', label: lang === 'ar' ? 'استبدال' : 'Replace', icon: 'fa-rotate' },
                          ].map(m => (
                            <button key={m.v} type="button" onClick={() => setAutoMode(m.v)}
                              className={`flex items-center justify-center gap-1.5 rounded-xl border-2 py-2.5 text-xs font-extrabold transition-colors ${autoMode === m.v ? 'bg-pri text-white border-pri' : 'bg-white border-surface2 text-muted hover:border-pri'}`}>
                              <i className={`fas ${m.icon}`} />{m.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {bankTab === 'manual' && (
              <>
                <div className="flex gap-2 mb-3 flex-wrap">
                  <input
                    className="field-input !py-2 !w-auto flex-1"
                    placeholder={lang === 'ar' ? 'تصفية بالفئة' : 'Filter by category'}
                    value={bankFilter.category}
                    onChange={e => setBankFilter(prev => ({ ...prev, category: e.target.value }))}
                  />
                  <select
                    className="field-input !py-2 !w-auto"
                    value={bankFilter.type}
                    onChange={e => setBankFilter(prev => ({ ...prev, type: e.target.value }))}
                  >
                    <option value="">{lang === 'ar' ? 'كل الأنواع' : 'All types'}</option>
                    {QUESTION_TYPES.map(qt => (
                      <option key={qt.id} value={qt.id}>{t('questionType' + qt.id.split('_').map(s => s[0].toUpperCase() + s.slice(1)).join(''))}</option>
                    ))}
                  </select>
                  <button onClick={refreshBank} className="btn btn-ghost btn-sm">
                    <i className="fas fa-sync" />{lang === 'ar' ? 'تحديث' : 'Refresh'}
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto bg-surface rounded-2xl p-3">
                  {bankItems.length === 0 ? (
                    <p className="text-center text-muted py-8">
                      {lang === 'ar' ? 'لا توجد أسئلة في بنك المعلم بعد. استورد من Excel أو أضف أسئلة يدوياً.' : 'No questions in your personal bank yet. Import from Excel or add manually.'}
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {bankItems.map(q => (
                        <label key={q.id} className={`flex items-start gap-3 p-3 rounded-xl border-2 cursor-pointer transition-all ${selectedBankIds.includes(q.id) ? 'border-pri bg-pri-50' : 'border-surface2 hover:border-pri/30 bg-white'}`}>
                          <input
                            type="checkbox"
                            checked={selectedBankIds.includes(q.id)}
                            onChange={e => {
                              if (e.target.checked) setSelectedBankIds(prev => [...prev, q.id]);
                              else setSelectedBankIds(prev => prev.filter(id => id !== q.id));
                            }}
                            className="w-5 h-5 mt-0.5 accent-pri"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1">
                              <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-pri-50 text-pri">{q.type}</span>
                              {q.category && <span className="px-2 py-0.5 rounded-full text-xs bg-surface2 text-muted">{q.category}</span>}
                              <span className="text-xs text-muted">{q.points}pt</span>
                            </div>
                            <p className="font-bold text-dark text-sm">{q.text.ar}</p>
                            {q.text.en && <p className="text-xs text-muted">{q.text.en}</p>}
                          </div>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between mt-4 pt-3 border-t border-surface2">
                  <p className="text-sm text-muted">{selectedBankIds.length} {lang === 'ar' ? 'محدد' : 'selected'}</p>
                  {!testId && (
                    <p className="text-xs text-acc-dark bg-acc-50 p-2 rounded-lg">
                      <i className="fas fa-exclamation-triangle me-1" />
                      {lang === 'ar' ? 'احفظ الاختبار أولاً (كمسودة) قبل الاستيراد من بنك المعلم.' : 'Save the test first (as draft) before importing from your bank.'}
                    </p>
                  )}
                  <div className="flex gap-3">
                    <button onClick={() => setActivePanel(null)} className="btn btn-ghost">{t('cancel')}</button>
                    <button
                      onClick={handleImportFromBank}
                      disabled={importing || selectedBankIds.length === 0 || !testId}
                      className="btn btn-pri"
                    >
                      {importing ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-file-import" />}
                      {lang === 'ar' ? `استيراد (${selectedBankIds.length})` : `Import (${selectedBankIds.length})`}
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* تذييل التبويب الآلي */}
            {bankTab === 'auto' && (
              <div className="flex items-center justify-between mt-4 pt-3 border-t border-surface2">
                <p className="text-xs text-muted">
                  <i className="fas fa-circle-info me-1" />
                  {bankDraw
                    ? (lang === 'ar'
                      ? 'المعايير أعلاه تُحفظ مع الاختبار — والسحب الفعلي يحدث لحظة فتح كل طالب للاختبار. زر العيّنة أدناه يعرض شكلاً متوقعاً للسحب فقط.'
                      : 'The criteria above are saved with the test — the actual draw happens the moment each student opens it. The sample button below just previews an expected draw.')
                    : (lang === 'ar'
                      ? 'سحب آلي لا يغيّر شيئاً حتى تضغط «حفظ» — يمكنك مراجعة الأسئلة المختارة وتعديلها قبل الحفظ.'
                      : 'Auto-pick changes nothing until you press Save — review and adjust the picked questions first.')}
                </p>
                <div className="flex gap-3">
                  <button onClick={() => setActivePanel(null)} className="btn btn-ghost">{t('cancel')}</button>
                  <button onClick={handleAutoPick} disabled={autoBusy || bankLoading || !bankSummary || !bankSummary.total}
                    className="btn btn-pri">
                    {autoBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-wand-magic-sparkles" />}
                    {bankDraw
                      ? (lang === 'ar' ? 'أرفق عينة سحب (اختياري)' : 'Attach a sample draw (optional)')
                      : (lang === 'ar' ? 'اختار البرنامج الأسئلة تلقائياً' : 'Auto-pick questions')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Excel import panel */}
      {activePanel === 'excel' && (
        <div className="fixed inset-0 bg-dark/50 backdrop-blur-sm z-50 flex items-center justify-center p-6" onClick={() => setActivePanel(null)}>
          <div className="bg-white rounded-3xl p-6 max-w-2xl w-full" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-extrabold text-dark">
                <i className="fas fa-file-excel text-em2 me-2" />
                {lang === 'ar' ? 'استيراد من Excel' : 'Import from Excel'}
              </h3>
              <button onClick={() => setActivePanel(null)} className="btn btn-ghost btn-sm"><i className="fas fa-times" /></button>
            </div>
            <div className="bg-surface rounded-2xl p-4 mb-4">
              <p className="text-sm text-dark mb-2 font-bold">{lang === 'ar' ? 'الأعمدة المتوقعة (الصيغة المرجعية — 10 أعمدة — كل خيار في عمود مستقل):' : 'Expected columns (reference format — 10 columns — each option in its own column):'}</p>
              <ul className="text-xs text-muted space-y-1 list-disc list-inside mb-3" dir="ltr">
                <li><code>type</code> — single_choice | multiple_choice | true_false | short_answer | fill_blank | matching | essay | drawing</li>
                <li><code>text</code> — question text, Arabic or English <strong>(required)</strong> — use <code>___</code> for each blank</li>
                <li><code>points</code> — numeric points (default 1)</li>
                <li><code>option1..option4</code> — each choice in its own column (up to <code>option9</code>); matching pairs per column: <code>Egypt=Cairo</code></li>
                <li><code>correct</code> — 1-based index e.g. "4" (multiple_choice with a single index = single answer) or "1,3" | true_false: <strong>1</strong>=True, <strong>2</strong>=False | short_answer: pipe-separated accepted answers | fill_blank: blanks "~" + alternatives "|"</li>
                <li><code>category</code>, <code>difficulty</code> — optional metadata (difficulty: 0–1 fraction e.g. 0.5, or percent "30%", or 1–5, or easy/medium/hard)</li>
              </ul>
              <p className="text-[11px] text-muted mb-3">
                {lang === 'ar'
                  ? 'ملاحظة: صعوبة السؤال تُقبل أيضاً كنسبة مئوية مثل 30% أو 50% (نفس طريقة عرض الملف المرجعي) — 30% تعادل 0.3 و50% تعادل 0.5. والصيغ القديمة (عمود options واحد مفصول بـ | أو الصيغة ثنائية اللغة text_ar / text_en / options_ar / left_ar / right_ar ...) ما زالت مقبولة عند الرفع.'
                  : 'Note: question difficulty also accepts a percentage like 30% or 50% (same as the reference file display) — 30% equals 0.3 and 50% equals 0.5. The older formats (a single pipe-separated options column, or the bilingual text_ar / text_en / options_ar / left_ar / right_ar ...) are still accepted on upload.'}
              </p>
              <button onClick={downloadImportTemplate} className="btn btn-acc btn-sm w-full">
                <i className="fas fa-download" />
                {lang === 'ar' ? 'تحميل قالب Excel جاهز' : 'Download Excel template'}
              </button>
            </div>
            <label className="block">
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleExcelUpload}
                disabled={importing}
                className="hidden"
                id="excel-file-input"
              />
              <div className="border-2 border-dashed border-pri/30 rounded-2xl p-8 text-center cursor-pointer hover:bg-pri-50/50 transition-all">
                {importing ? (
                  <>
                    <i className="fas fa-spinner fa-spin text-pri text-3xl mb-3" />
                    <p className="text-muted">{lang === 'ar' ? 'جاري الاستيراد...' : 'Importing...'}</p>
                  </>
                ) : (
                  <>
                    <i className="fas fa-cloud-arrow-up text-pri text-3xl mb-3" />
                    <p className="font-bold text-dark mb-1">{lang === 'ar' ? 'اضغط لاختيار ملف' : 'Click to choose a file'}</p>
                    <p className="text-xs text-muted">.xlsx, .xls, .csv</p>
                  </>
                )}
              </div>
            </label>
            <p className="text-xs text-muted mt-3">
              <i className="fas fa-info-circle me-1" />
              {lang === 'ar'
                ? 'سيتم حفظ الأسئلة في بنكك أيضاً لإعادة استخدامها لاحقاً.'
                : 'Imported questions are also saved to your question bank for future reuse.'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
