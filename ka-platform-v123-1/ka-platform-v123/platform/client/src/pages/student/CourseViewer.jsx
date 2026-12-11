import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
// v122.5 — طبقة الدفع تُحشر في body عبر createPortal (نمط Modal v43):
// جذر CourseViewer عليه anim-fade (opacity بfill-mode both) — يبقى سياق
// تكديس دائم في Chromium يحبس أي fixed تحته تحت الشريط الجانبي/الرأس (z-50)
// رفع z وحده لا ينفع — التكديس يُقارن على مستوى السياق الأب لا العنصر
import { createPortal } from 'react-dom';
import { useLang } from '../../contexts/LangContext';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
// b18 — عارض المادة المشترك (منطق التسليم b11/b12 + الترجمة b14/b15)
import MaterialViewer, { formatBytes } from '../../components/MaterialViewer';
// b19 — مشغّل الاختبار داخل اللوحة (بلا مغادرة الصفحة)
import QuizPlayer from './QuizPlayer';
// v23 — نتائج الطالب في أنشطة التقييم (مودال + تقرير PDF)
import MyGrades from './MyGrades';
// v61 — شريط صلاحية كود الوصول + نافذة التفعيل/التمديد
import AccessCodeModal from '../../components/AccessCodeModal';
// v119 — صفحة الدفع (overlay) عند إكمال التسجيل لمقرر مدفوع مقفل
import CheckoutPage from '../CheckoutPage';
// v122.5 — رقم المحفظة للطالب على صفحة المقرر (نقطة عامة بلا توثيق — فشلها محايد)
import { financeApi } from '../../lib/financeApi';
// v30 — عرض فيديو الدرس من رابطه الخارجي (Drive/YouTube/ملف مباشر)
import MediaEmbed from '../../components/MediaEmbed';
// v92 — «شاشة بنك الأسئلة» حسب المقرر — ظاهرة للطالب والأدمن والمعلم والمالك
import CourseBankScreen from '../teacher/CourseBankScreen';

/**
 * b18 — مشغّل المقرر (أسلوب منصات التعلم الحديثة — Thinkific-like):
 *
 *   ┌───────────────┬──────────────────────────────┐
 *   │ شريط المناهج  │  رأس: عنوان العنصر + تنقل     │
 *   │ العنوان+تقدم  │  ────────────────────────────│
 *   │ [بحث]        │  محتوى العنصر المحدد          │
 *   │ ▾ قسم 1  0/1 │  (نص/فيديو/PDF/صوت/صورة…)     │
 *   │   ○ عنصر     │  ────────────────────────────│
 *   │   ◉ عنصر     │  [أكمل ومتابعة ←]             │
 *   │ ▸ قسم 2  0/7 │                              │
 *   └───────────────┴──────────────────────────────┘
 *
 * التقدم على مستوى العنصر: كل مادة/محتوى درس يُعلَّم مكتملاً على حدة
 * (POST /enrollments/materials/:id/progress — الشلال الخادمي يكمل الدرس
 * تلقائياً باكتمال كل عناصره ويحدّث تقدم التسجيل بنفس حساب اللوحات).
 * شريط المناهج: عنوان المقرر + نسبة مكتملة + بحث بعنوان الدرس + أقسام
 * قابلة للطي بعداد إتمام لكل قسم + شارة نوع لكل عنصر.
 * المعاينة أصبحت داخل اللوحة الرئيسية (لا درجاً) — درج b13 يبقى لشاشة المعلم.
 */

// شارات نوع العناصر (أيقونة + مفتاح ترجمة) — b18
const BADGE_META = {
  text:        { icon: 'fa-file-lines',       key: 'typeText' },
  video:       { icon: 'fa-file-video',       key: 'typeVideo' },
  audio:       { icon: 'fa-file-audio',       key: 'typeAudio' },
  pdf:         { icon: 'fa-file-pdf',         key: 'typePdf' },
  doc:         { icon: 'fa-file-word',        key: 'typeDoc' },
  spreadsheet: { icon: 'fa-file-excel',       key: 'typeSheet' },
  slides:      { icon: 'fa-file-powerpoint',  key: 'typeSlides' },
  image:       { icon: 'fa-file-image',       key: 'typeImage' },
  other:       { icon: 'fa-file',             key: 'typeFile' },
  // b19 — عنصر اختبار الدرس
  quiz:        { icon: 'fa-clipboard-question', key: 'typeQuiz' },
};

/**
 * v50 — توحيد عرض المحتويات في كل الشاشات بطريقة العرض للطالب:
 * المكوّن نفسه يُستخدم الآن في شاشة الطالب وشاشات المالك/الأدمن/المعلم —
 * وهذه هي «طريقة العرض للطالب» المطلوبة في كل الشاشات.
 * للطاقم: hideBack (الشاشة الأم لها زرها) + تذييل معاينة بدل «سجّل لمتابعة تقدمك».
 */
export default function CourseViewer({ course, onBack, hideBack = false }) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const { user, role } = useAuth();
  const { settings } = useData();
  const {
    getCourseLessons, getCourseMaterials, getMyEnrollments,
    markLessonComplete, markMaterialComplete,
    downloadMaterialFile, getMaterialFileUrl,
    getCourseTests, getStudentQuizProgress,
    // v61 — حالة وصول الطالب للمقرر المدفوع (صلاحية الكود)
    getMyAccessStatus,
  } = useData();

  const [lessons, setLessons] = useState([]);
  const [generalMats, setGeneralMats] = useState([]);
  const [loading, setLoading] = useState(true);
  // b18 — التقدم على مستوى العنصر
  const [completedLessons, setCompletedLessons] = useState(new Set());
  const [completedMats, setCompletedMats] = useState(new Set());
  const [enrolled, setEnrolled] = useState(false);
  // b19 — اختبارات الدروس + حالة الطالب فيها (اجتياز/محاولات/أفضل نتيجة)
  const [quizzes, setQuizzes] = useState([]);
  const [quizDone, setQuizDone] = useState(new Set());
  const [quizProg, setQuizProg] = useState({});
  // العنصر النشط (مفتاح ثابت `type:id`) + الأقسام المفتوحة + البحث + درج الجوال
  const [activeKey, setActiveKey] = useState(null);
  const [expanded, setExpanded] = useState(new Set());
  const [query, setQuery] = useState('');
  const [sideOpen, setSideOpen] = useState(false);
  const [marking, setMarking] = useState(false);
  const [isFs, setIsFs] = useState(false);
  // v23 — مودال «نتائجي» للطالب المسجل
  const [gradesOpen, setGradesOpen] = useState(false);
  // v61 — حالة كود الوصول للمقرر المدفوع + نافذة التفعيل/التمديد
  const [accessStatus, setAccessStatus] = useState(null);
  const [codeModalOpen, setCodeModalOpen] = useState(false);
  // v119 — overlay صفحة الدفع عند إكمال التسجيل لمقرر مدفوع مقفل
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  // v122.5 — رقم المحفظة على شريط المقرر المدفوع (باسم المنصة — بلا اسم صاحب المحفظة)
  const [walletBrief, setWalletBrief] = useState(null);
  const [showWallet, setShowWallet] = useState(false);
  // v92 — عرض شاشة بنك الأسئلة بدل لوحة المحتوى
  const [bankView, setBankView] = useState(false);
  const paneRef = useRef(null);

  const isStudent = !!user && (!role || role === 'student');
  const canTrack = isStudent && enrolled;
  // v61 — مقرر مدفوع من منظور الطالب؟
  // v120 — طبقة تحصين: الاعتماد على priceNumeric وحده كان يُفشل الكشف حين
  // يأتي كائن المقرر من «مقرراتي» (/api/enrollments/me) بلا priceNumeric،
  // فلا يظهر شريط «أكمل التسجيل/تفعيل كود» إطلاقاً رغم القفل. الآن: السعر
  // الرقمي أو حكم الخادم الرسمي accessStatus.paid — أي منهما يكفي.
  // v122.4 — إعادة منطق v121-2: isFree مصدر الحقيقة (لا priceNumeric وحده).
  const isPaidForStudent = isStudent && course && !course.isFree &&
    (Number(course.priceNumeric || 0) > 0 || accessStatus?.paid === true);
  // v119 — هل المحتوى مقفل على الطالب؟ (مقرر مدفوع بلا دفع مكتمل/كود سارٍ)
  const lockedOut = isPaidForStudent && accessStatus && !accessStatus.hasAccess;

  // ---- تحميل البيانات: دروس (مدمجة مع موادها) + مواد يتيمة + تقدمي ----
  const refresh = useCallback(async () => {
    if (!course?.id) return;
    setLoading(true);
    try {
      const [ls, enrs, gmats] = await Promise.all([
        getCourseLessons(course.id),
        // فشل المصادقة (ضيف) لا يمنع عرض الهيكل أبداً (حماية b5 نفسها)
        getMyEnrollments().catch(() => []),
        getCourseMaterials(course.id).catch(() => []),
      ]);
      setLessons(ls);
      setGeneralMats(gmats);

      const enr = (enrs || []).find(e => e.course?.id === course.id);
      setEnrolled(!!enr);
      const doneL = new Set();
      const doneM = new Set();
      // b18 — completedLessonIds من الخادم (كانت صفوف lessonProgress لا تُرسل
      // أبداً — شريط التقدم القديم بقي 0%؛ الصفوف تُقرأ كاحتياط توافق)
      if (Array.isArray(enr?.completedLessonIds)) {
        for (const id of enr.completedLessonIds) doneL.add(id);
      } else if (Array.isArray(enr?.lessonProgress)) {
        for (const lp of enr.lessonProgress) if (lp.completed) doneL.add(lp.lessonId);
      }
      if (Array.isArray(enr?.completedMaterials)) {
        for (const id of enr.completedMaterials) doneM.add(id);
      }
      setCompletedLessons(doneL);
      setCompletedMats(doneM);

      // b19 — اختبارات الدروس + v40 — لأي مستخدم مسجل (وليس الطالب المسجل فقط):
      // الخادم نفسه يحدد ما يُرى — الطالب المسجل: المنشور فقط، والمعلم/الإدارة:
      // كل اختبارات الدرس (بشارة مسودة) أثناء معاينة الشاشة، والضيف: لا شيء (401)
      if (user) {
        const enrolledStudent = isStudent && !!enr;
        const [tests, qps] = await Promise.all([
          getCourseTests(course.id).catch(() => []),
          enrolledStudent
            ? getStudentQuizProgress(course.id).catch(() => [])
            : Promise.resolve([]),
        ]);
        // v42 — الاحتفاظ بكل اختبارات المقرر (المرتبط بدرس وغير المرتبط):
        // غير المرتبط يُعرض في قسم «اختبارات المقرر» الختامي بدل اختفائه كلياً —
        // هو سبب بلاغ «الاختبار لا يظهر في محتويات المقرر إطلاقاً»
        setQuizzes(tests || []);
        const doneQ = new Set();
        const prog = {};
        if (enrolledStudent) {
          for (const q of (qps || [])) {
            prog[q.testId] = q;
            if (q.completed || q.passed) doneQ.add(q.testId);
          }
          // احتياط: اختبارات مجتازة من enrollment (توافق مع خادم قديم)
          if (Array.isArray(enr?.completedQuizzes)) {
            for (const id of enr.completedQuizzes) doneQ.add(id);
          }
        }
        setQuizDone(doneQ);
        setQuizProg(prog);
      } else {
        setQuizzes([]);
        setQuizDone(new Set());
        setQuizProg({});
      }
    } catch (err) {
      console.error('Failed to load course content:', err);
      show(t('error'), 'error');
    } finally {
      setLoading(false);
    }
  }, [course?.id, getCourseLessons, getCourseMaterials, getMyEnrollments, show, t, user, isStudent]);

  useEffect(() => { refresh(); }, [refresh]);

  // v122.5 — رقم المحفظة لشريط المقرر المدفوع: نفس النقطة العامة المستخدمة
  // في كروت التصفح (GET /payments/public/wallet-brief) — بلا اسم صاحب المحفظة
  // إطلاقاً، والفشل محايد (الشريط يظهر بلا سطر المحفظة). يُجلب فقط للطالب
  // المقفل على مقرر مدفوع (حيث يظهر شريط إكمال التسجيل أصلاً).
  useEffect(() => {
    if (!lockedOut) { setWalletBrief(null); setShowWallet(false); return; }
    let alive = true;
    financeApi.getWalletBrief()
      .then((d) => {
        if (!alive) return;
        const w = d?.wallets?.[course.id];
        if (w?.number) setWalletBrief({ number: w.number, provider: w.provider || null });
        else setWalletBrief(null);
      })
      .catch(() => { if (alive) setWalletBrief(null); });
    return () => { alive = false; };
  }, [lockedOut, course?.id]);

  // v122.5 — نسخ رقم المحفظة من الشريط
  async function copyWalletNumber() {
    try {
      await navigator.clipboard.writeText(String(walletBrief?.number || ''));
      show(t('copied'), 'success');
    } catch { /* المتصفح يمنع الحافظة — يبقى الرقم ظاهراً للنسخ اليدوي */ }
  }

  // v61 — حالة صلاحية كود الوصول للمقررات المدفوعة (شريط «يتبقى X يوم» /
  // تنبيه انتهاء الصلاحية + زر التفعيل). الفشل غير حرج — لا شريط بلا حالة.
  // v120 — كان الشرط «isPaidForStudent» دوّارًا بلا مخرج: الكشف يعتمد
  // priceNumeric المتغيب من «مقرراتي» فلا يُجلب أصلاً حالة الخادم. الآن
  // يُجلب لحالة كل مقرر غير مجاني للطالب، وaccessStatus.paid هي المرجع
  // الخادمي الرسمي الذي يكمل الكشف مهما كان مصدر كائن المقرر.
  useEffect(() => {
    if (!course?.id || course.isFree || !isStudent) { setAccessStatus(null); return; }
    let alive = true;
    getMyAccessStatus(course.id)
      .then((st) => { if (alive) setAccessStatus(st); })
      .catch(() => { if (alive) setAccessStatus(null); });
    return () => { alive = false; };
  }, [course?.id, course?.isFree, isStudent, getMyAccessStatus, enrolled]);

  const courseTitle = lang === 'ar' ? course.title?.ar : (course.title?.en || course.title?.ar);
  // v122.5 — الاسم المعلن للمنصة على كل ما يصل للطالب (بدل اسم صاحب المحفظة)
  const platformLabel = settings?.platformName?.[lang] || (lang === 'ar' ? 'المنصة' : 'the platform');

  // هل العنصر مكتمل؟ (محتوى درس ← LessonProgress / مادة ← MaterialProgress /
  // اختبار b19 ← اجتياز الاختبار)
  const itemDone = useCallback((it) => (
    it.type === 'lesson' ? completedLessons.has(it.id)
      : it.type === 'quiz' ? quizDone.has(it.id)
      : completedMats.has(it.id)
  ), [completedLessons, completedMats, quizDone]);

  // ---- بناء أقسام شريط المناهج (القسم = درس / العناصر = محتواه + مواده) ----
  const sections = useMemo(() => {
    const secs = lessons.map((l) => {
      const title = lang === 'ar' ? l.title?.ar : (l.title?.en || l.title?.ar);
      if (l.locked) return { id: l.id, title, locked: true, kind: 'lesson', items: [] };
      const mats = l.materials || [];
      const hasContent = !!(l.content?.ar || l.content?.en || l.videoUrl);
      const items = [];
      // عنصر محتوى الدرس (نص/فيديو) — أو درس بلا أي مواد (يضمن عنصراً واحداً على الأقل)
      if (hasContent || mats.length === 0) {
        items.push({
          key: `lesson:${l.id}`, type: 'lesson', id: l.id, lessonId: l.id,
          lessonTitle: title, title, badge: l.videoUrl ? 'video' : 'text',
        });
      }
      for (const m of mats) {
        items.push({
          key: `mat:${m.id}`, type: 'material', id: m.id, lessonId: l.id,
          lessonTitle: title, material: m,
          title: m.title?.[lang] || m.originalName, badge: m.category,
        });
      }
      // b19 — اختبارات الدرس (عناصر مشغّل من نوع اختبار)
      for (const qz of quizzes.filter(q => q.lessonId === l.id)) {
        items.push({
          key: `quiz:${qz.id}`, type: 'quiz', id: qz.id, lessonId: l.id,
          lessonTitle: title, quiz: qz, meta: quizProg[qz.id] || null,
          title: qz.title?.[lang] || qz.title?.ar, badge: 'quiz',
        });
      }
      return { id: l.id, title, locked: false, kind: 'lesson', items };
    });
    // مواد غير مرتبطة بدرس — قسم ختامي «مواد عامة»
    if (generalMats.length > 0) {
      secs.push({
        id: '__general__', title: t('generalMaterials'), locked: false, kind: 'general',
        items: generalMats.map((m) => ({
          key: `gen:${m.id}`, type: 'general', id: m.id, lessonId: null,
          lessonTitle: t('generalMaterials'), material: m,
          title: m.title?.[lang] || m.originalName, badge: m.category,
        })),
      });
    }
    // v42 — اختبارات غير مرتبطة بدرس — قسم ختامي «اختبارات المقرر»:
    // الاختبار المنشأ من شاشة الاختبارات بلا ربط درس يظهر هنا دائماً
    // (الطالب المسجل: المنشور فقط — الخادم هو من يفلتر؛ موظف المعاينة:
    // يراه بشارة مسودة) ويبدأ من نفس مشغّل الاختبار — بدل الاختفاء التام
    const courseQzs = quizzes.filter(q => !q.lessonId);
    if (courseQzs.length > 0) {
      secs.push({
        id: '__courseQuizzes__', title: t('courseQuizzes'), locked: false, kind: 'general',
        items: courseQzs.map((qz) => ({
          key: `quiz:${qz.id}`, type: 'quiz', id: qz.id, lessonId: null,
          lessonTitle: t('courseQuizzes'), quiz: qz, meta: quizProg[qz.id] || null,
          title: qz.title?.[lang] || qz.title?.ar, badge: 'quiz',
        })),
      });
    }
    return secs;
  }, [lessons, generalMats, lang, t, quizzes, quizProg]);

  // الترتيب المسطح للتنقل (السابق/التالي/أكمل ومتابعة)
  const flat = useMemo(() => sections.flatMap(s => s.items), [sections]);

  // فلترة البحث: قسم يطابق بالعنوان → كل عناصره؛ وإلا العناصر المطابقة فقط
  const visibleSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sections.map(s => ({ ...s, filteredItems: s.items }));
    return sections
      .map((s) => {
        const secMatch = (s.title || '').toLowerCase().includes(q);
        const items = secMatch ? s.items : s.items.filter((it) => (
          (it.title || '').toLowerCase().includes(q)
          || (it.material?.originalName || '').toLowerCase().includes(q)
        ));
        return { ...s, filteredItems: items };
      })
      .filter(s => s.locked || s.filteredItems.length > 0);
  }, [sections, query]);

  // العنصر النشط + فهرسه في الترتيب
  const activeItem = useMemo(() => flat.find(it => it.key === activeKey) || null, [flat, activeKey]);
  const activeIdx = useMemo(() => flat.findIndex(it => it.key === activeKey), [flat, activeKey]);
  const activeLesson = activeItem?.lessonId ? lessons.find(l => l.id === activeItem.lessonId) : null;

  // الإجماليات: نسبة الإتمام على مستوى العناصر
  const doneCount = useMemo(() => flat.filter(itemDone).length, [flat, itemDone]);
  const percent = flat.length ? Math.round((doneCount / flat.length) * 100) : 0;
  const allDone = flat.length > 0 && doneCount === flat.length;

  // اختيار افتراضي: أول عنصر في المقرر + فتح أول قسم به عناصر
  useEffect(() => {
    if (loading || activeKey || flat.length === 0) return;
    setActiveKey(flat[0].key);
  }, [loading, flat, activeKey]);
  useEffect(() => {
    if (loading || expanded.size > 0 || sections.length === 0) return;
    const first = sections.find(s => s.items.length > 0) || sections[0];
    if (first) setExpanded(new Set([first.id]));
  }, [loading, sections, expanded.size]);

  const toggleSection = useCallback((id) => {
    setExpanded((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  }, []);

  const selectItem = useCallback((it) => {
    setActiveKey(it.key);
    if (it.lessonId) setExpanded(prev => new Set([...prev, it.lessonId]));
    setSideOpen(false);
  }, []);

  const step = useCallback((dir) => {
    const idx = flat.findIndex(it => it.key === activeKey);
    const nxt = flat[idx + dir];
    if (!nxt) return;
    setActiveKey(nxt.key);
    if (nxt.lessonId) setExpanded(prev => new Set([...prev, nxt.lessonId]));
  }, [flat, activeKey]);

  // «أكمل ومتابعة»: تعليم العنصر الحالي مكتملاً ثم الانتقال للتالي —
  // الشلال الخادمي يعيد lessonCompletedIds عند اكتمال أي درس كاملاً
  const handleCompleteAndContinue = async () => {
    if (!activeItem || marking) return;
    setMarking(true);
    try {
      if (activeItem.type === 'lesson') {
        if (!completedLessons.has(activeItem.id)) {
          await markLessonComplete(activeItem.id, true);
          setCompletedLessons(prev => new Set([...prev, activeItem.id]));
        }
      } else if (!completedMats.has(activeItem.id)) {
        const resp = await markMaterialComplete(activeItem.id);
        setCompletedMats(prev => new Set([...prev, activeItem.id]));
        const lids = Array.isArray(resp?.lessonCompletedIds) ? resp.lessonCompletedIds : [];
        if (lids.length) setCompletedLessons(prev => new Set([...prev, ...lids]));
      }
      show(t('success'), 'success');
      if (activeIdx >= 0 && activeIdx < flat.length - 1) step(1);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setMarking(false);
    }
  };

  // b19 — انتهاء تفاعل الطالب مع الاختبار (تسليم/نتيجة): تحديث التقدم
  // (الاجتياز يُكمل الدرس خادمياً عبر الشلال الموحّد)
  const handleQuizFinished = useCallback(() => {
    refresh();
  }, [refresh]);

  // b19 — «متابعة» من مشغّل الاختبار: انتقل للعنصر التالي إن وُجد
  const handleQuizBack = useCallback(() => {
    if (activeIdx >= 0 && activeIdx < flat.length - 1) step(1);
  }, [activeIdx, flat.length, step]);

  // تحميل مصادق — يمر عبر /download فيطبق canDownload والاستثناءات من الخادم
  const handleDownload = useCallback(async (m) => {
    try {
      const meta = await getMaterialFileUrl(course.id, m, true).catch(() => null);
      if (meta?.mode === 'blocked') {
        show(lang === 'ar' ? (meta.message || t('cloudDeliveryGeneric')) : (meta.messageEn || meta.message || t('cloudDeliveryGeneric')), 'error');
        return;
      }
      if (meta?.mode === 'cloud' && meta.url) {
        window.open(meta.url, '_blank');
        return;
      }
      await downloadMaterialFile(course.id, m);
    } catch (err) {
      show(err.response?.data?.error || err.message || t('error'), 'error');
    }
  }, [course?.id, getMaterialFileUrl, downloadMaterialFile, lang, show, t]);

  // ملء الشاشة للوحة المحتوى (زر التوسيع في الرأس — كما في الصورة المرجعية)
  useEffect(() => {
    const onFs = () => setIsFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else paneRef.current?.requestFullscreen?.();
  };

  const canDownloadItem = (m) => (
    typeof m.canIDownload === 'boolean' ? m.canIDownload : m.canDownload !== false
  );

  const prevIcon = lang === 'ar' ? 'fa-chevron-right' : 'fa-chevron-left';
  const nextIcon = lang === 'ar' ? 'fa-chevron-left' : 'fa-chevron-right';

  // ---- لوحة شريط المناهج (تُعرض في العمود الجانبي ودرج الجوال) ----
  const curriculumPanel = (
    <div className="bg-white rounded-2xl border border-surface2 shadow-sm overflow-hidden flex flex-col h-full">
      {/* رأس اللوحة: عنوان المقرر + نسبة مكتملة + بحث */}
      <div className="p-4 pb-3 border-b border-surface2 shrink-0">
        <h3
          className="font-black text-dark text-[16px] leading-snug"
          style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
        >
          {courseTitle}
        </h3>
        <div className="mt-3">
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-dark font-extrabold">
              {percent}% <span className="text-muted font-bold">{t('pctComplete')}</span>
            </span>
            <span className="text-muted font-bold">{doneCount}/{flat.length}</span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${percent}%` }} />
          </div>
        </div>
        <div className="relative mt-3">
          <i className="fas fa-search absolute top-1/2 -translate-y-1/2 start-3 text-muted text-xs pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('searchLesson')}
            className="field-input w-full ps-9 text-sm"
          />
        </div>
      </div>

      {/* الأقسام (الدروس) وعناصرها */}
      <div className="flex-1 overflow-y-auto min-h-0">
        {visibleSections.length === 0 && (
          <div className="text-center py-10 px-4">
            <i className="fas fa-book text-3xl text-surface2 mb-2" />
            <p className="text-muted text-sm">{query.trim() ? t('noData') : t('noLessons')}</p>
          </div>
        )}
        {visibleSections.map((s, si) => {
          const isOpen = query.trim() ? true : expanded.has(s.id);
          const secDone = s.items.filter(itemDone).length;
          const secComplete = s.items.length > 0 && secDone === s.items.length;
          const hasActive = s.items.some(it => it.key === activeKey);
          return (
            <div key={s.id} className={si > 0 ? 'border-t border-surface2' : ''}>
              <button
                onClick={() => toggleSection(s.id)}
                className={`w-full flex items-center gap-2.5 px-4 py-3 text-start transition-colors ${hasActive ? 'bg-slate-50' : 'hover:bg-surface/70'}`}
              >
                {s.locked ? (
                  <i className="fas fa-lock text-muted text-sm w-5 text-center shrink-0" />
                ) : (
                  <span className={`w-5 h-5 rounded-full shrink-0 flex items-center justify-center text-[9px] ${secComplete ? 'bg-em2 text-white' : 'border-2 border-slate-300 bg-white'}`}>
                    {secComplete && <i className="fas fa-check" />}
                  </span>
                )}
                <span className="flex-1 min-w-0 font-bold text-[13.5px] text-dark truncate">{s.title}</span>
                {!s.locked && (
                  <span className="text-[11px] text-muted shrink-0 font-extrabold">{secDone}/{s.items.length}</span>
                )}
                <i className={`fas fa-chevron-down text-[10px] text-muted transition-transform duration-200 shrink-0 ${isOpen ? 'rotate-180' : ''}`} />
              </button>

              {isOpen && !s.locked && (
                <div className="ms-[26px] border-s-2 border-surface2 pb-2">
                  {s.filteredItems.length === 0 && (
                    <p className="text-xs text-muted py-2 ps-4">{t('noData')}</p>
                  )}
                  {s.filteredItems.map((it) => {
                    const done = itemDone(it);
                    const act = it.key === activeKey;
                    const bm = BADGE_META[it.badge] || BADGE_META.other;
                    const sizeLabel = it.material ? ` · ${formatBytes(it.material.sizeBytes)}` : '';
                    // b19 — سطر معلومات الاختبار: المحاولات المستخدمة + أفضل نتيجة
                    // v40 — شارة «مسودة» للمعلم/الإدارة أثناء المعاينة (الخادم لا يرسل
                    // المسودات للطلاب أصلاً فلا تظهر لهم)
                    const quizMeta = it.type === 'quiz' ? (it.meta || null) : null;
                    const quizDraft = it.type === 'quiz' && it.quiz?.status === 'draft';
                    const quizLabel = [
                      quizMeta
                        ? ` · ${t('quizAttemptsBadge')} ${quizMeta.attemptsUsed || 0}${quizMeta.bestPercentage ? ` · ${quizMeta.bestPercentage}%` : ''}`
                        : '',
                      quizDraft ? ` · ${t('testStatusDraft')}` : '',
                    ].join('');
                    return (
                      <button
                        key={it.key}
                        onClick={() => {
                          // v40 — بدء الاختبار للطلاب المسجلين فقط (خادم start يقصرها على
                          // STUDENT) — المعلم/الإدارة في وضع المعاينة يرون العنصر مع شارته
                          // بدل خطأ 403 صامت
                          if (it.type === 'quiz' && !canTrack) {
                            show(t('quizStaffPreview'), 'error');
                            return;
                          }
                          selectItem(it);
                        }}
                        className={`w-full flex items-start gap-2.5 ps-4 pe-3 py-2 text-start transition-colors ${act ? 'bg-pri-50' : 'hover:bg-slate-50'}`}
                      >
                        <span className={`w-4 h-4 rounded-full shrink-0 mt-0.5 flex items-center justify-center text-[8px] ${done ? 'bg-em2 text-white' : 'border-2 border-slate-300 bg-white'}`}>
                          {done && <i className="fas fa-check" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={`block text-[12.5px] leading-snug truncate ${act ? 'text-pri font-extrabold' : 'text-dark font-semibold'}`}>
                            {it.title}
                          </span>
                          <span className="block text-[10px] font-bold uppercase tracking-wide text-muted mt-0.5">
                            <i className={`fas ${bm.icon} me-1`} />{t(bm.key)}{sizeLabel}{quizLabel}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {isOpen && s.locked && (
                <p className="text-xs text-muted py-2 ps-4 pe-4 flex items-center gap-2">
                  <i className="fas fa-lock shrink-0" />{t('lockedContent')}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  if (loading) {
    return (
      <div className="text-center py-16">
        <i className="fas fa-spinner fa-spin text-pri text-3xl" />
      </div>
    );
  }

  const paneHeight = isFs ? '100%' : 'calc(100vh - 12rem)';

  return (
    <div className="anim-fade">
      {/* شريط علوي: رجوع + فتح شريط المناهج على الجوال */}
      <div className="flex items-center justify-between gap-3 mb-4">
        {!hideBack && (
          <button onClick={onBack} className="btn btn-ghost btn-sm">
            <i className="fas fa-arrow-right" />{t('backToDashboard')}
          </button>
        )}
        <button onClick={() => setSideOpen(true)} className="btn btn-ghost btn-sm lg:hidden">
          <i className="fas fa-list-ul" />{t('curriculum')}
        </button>
        {isStudent && enrolled && (
          <button onClick={() => setGradesOpen(true)} className="btn btn-ghost btn-sm" title={t('myGrades')}>
            <i className="fas fa-chart-bar" />{t('myGrades')}
          </button>
        )}
        {/* v92 — زر «بنك الأسئلة»: يظهر للطالب والأدمن والمعلم والمالك (الحرس خادمي) */}
        <button
          onClick={() => setBankView(v => !v)}
          className={`btn btn-sm ${bankView ? 'btn-pri' : 'btn-ghost border border-surface2'}`}
          title={t('courseBankTitle')}
        >
          <i className="fas fa-database" />{t('courseBankTitle')}
        </button>
      </div>

      {/* v61 — شريط صلاحية كود الوصول للمقرر المدفوع:
          منتهي/مقفل → تنبيه أحمر + زر تفعيل كود؛ سارٍ عبر كود ويتبقى ≤ 7 أيام
          → تنبيه كهرماني بالتمديد؛ الدفع الإلكتروني → شارة هادئة */}
      {isPaidForStudent && accessStatus && (
        accessStatus.hasAccess ? (
          accessStatus.viaCode && accessStatus.daysLeft != null && accessStatus.daysLeft <= 7 ? (
            <div className="mb-4 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3 flex items-center justify-between gap-3">
              <p className="text-amber-800 text-sm font-bold">
                <i className="fas fa-hourglass-half me-2" />
                {(t('accessCodeDaysLeft') || '').replace('{n}', accessStatus.daysLeft)}
              </p>
              <button onClick={() => setCodeModalOpen(true)} className="btn btn-ghost btn-sm shrink-0">
                <i className="fas fa-key" />{t('accessCodeTab')}
              </button>
            </div>
          ) : accessStatus.viaPayment ? (
            <div className="mb-4 rounded-2xl border border-em2/20 bg-[#E6FAF6] px-5 py-3">
              <p className="text-[#0E8273] text-sm font-bold">
                <i className="fas fa-circle-check me-2" />{t('accessCodeViaPayment')}
              </p>
            </div>
          ) : null
        ) : (
          <div className="mb-4 rounded-2xl border border-rose2/30 bg-rose2-50 px-5 py-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-rose2-dark text-sm font-bold">
              <i className="fas fa-lock me-2" />{t('paidAccessRequired')}
            </p>
            <div className="flex items-center gap-2 shrink-0">
              {/* v119 — زر إكمال التسجيل بالدفع الإلكتروني */}
              <button onClick={() => setCheckoutOpen(true)} className="btn btn-pri btn-sm shrink-0">
                <i className="fas fa-credit-card" />{t('completeEnrollment')}
              </button>
              <button onClick={() => setCodeModalOpen(true)} className="btn btn-ghost btn-sm shrink-0 border border-surface2">
                <i className="fas fa-key" />{t('accessCodeTab')}
              </button>
            </div>
            {/* v122.5 — رقم المحفظة تحت اسم المنصة: مخفي حتى الضغط (طلب المالك:
                أيقون/لينك باسم المنصة — عند الضغط يظهر رقم المحفظة التي سيتم
                الدفع عليها) — بلا اسم صاحب المحفظة إطلاقاً */}
            {walletBrief?.number && (
              <div className="w-full pt-3 border-t border-rose2/20">
                {!showWallet ? (
                  <button
                    onClick={() => setShowWallet(true)}
                    className="flex items-center gap-2 text-sm font-extrabold text-em2-dark hover:underline"
                    title={t('tapToRevealWallet')}
                  >
                    <i className="fas fa-mobile-screen-button" />
                    {platformLabel}
                    <span className="text-[11px] font-bold text-muted">— {t('tapToRevealWallet')}</span>
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                    <span className="text-xs font-extrabold text-rose2-dark">
                      <i className="fas fa-mobile-screen-button me-1" />{platformLabel}
                    </span>
                    <span dir="ltr" className="text-xl font-black text-em2 tracking-wider select-all leading-none">
                      {walletBrief.number}
                    </span>
                    {walletBrief.provider && (
                      <span className="text-xs text-muted">
                        <i className="fas fa-building-columns me-1" />{walletBrief.provider}
                      </span>
                    )}
                    <button onClick={copyWalletNumber} className="btn btn-ghost btn-sm">
                      <i className="fas fa-copy" />{t('copy')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )
      )}

      {/* v92 — وضع «بنك الأسئلة»: يستبدل لوحة المحتوى بشاشة البنك
          (روابط البنوك لكل الأدوار — الإدارة للطاقم عبر الحرس الخادمي) */}
      {bankView ? (
        <CourseBankScreen
          courseId={course.id}
          courseTitle={courseTitle}
          hideCreate={true}
          onBack={() => setBankView(false)}
        />
      ) : (
      <div className="flex gap-5 items-stretch" style={{ height: isFs ? '100vh' : 'calc(100vh - 12rem)', minHeight: 540 }}>
        {/* شريط المناهج — ثابت على الشاشات الكبيرة (عمود بعرض 330px) */}
        <aside className="hidden lg:block w-[330px] shrink-0 h-full min-h-0">
          {curriculumPanel}
        </aside>

        {/* لوحة المحتوى الرئيسية */}
        <section
          ref={paneRef}
          className="flex-1 min-w-0 bg-white rounded-2xl border border-surface2 shadow-sm flex flex-col overflow-hidden"
          style={{ height: paneHeight, minHeight: 540 }}
        >
          {/* رأس اللوحة: عنوان العنصر + تنقل + تحميل + ملء الشاشة */}
          <div className="flex items-center gap-2 px-4 py-3 border-b border-surface2 shrink-0">
            <div className="min-w-0 flex-1">
              <p className="font-extrabold text-dark text-sm truncate">
                {activeItem ? activeItem.title : courseTitle}
              </p>
              {activeItem && activeItem.type !== 'lesson' && activeItem.lessonTitle && (
                <p className="text-[11px] text-muted truncate mt-0.5">{activeItem.lessonTitle}</p>
              )}
            </div>
            {activeItem?.material && canDownloadItem(activeItem.material) && (
              <button onClick={() => handleDownload(activeItem.material)} className="btn btn-ghost btn-sm shrink-0" title={t('downloadFile')}>
                <i className="fas fa-download" />
              </button>
            )}
            <button onClick={() => step(-1)} disabled={activeIdx <= 0} className="btn btn-ghost btn-sm shrink-0" title={t('navPrev')}>
              <i className={`fas ${prevIcon}`} />
            </button>
            <button onClick={() => step(1)} disabled={activeIdx < 0 || activeIdx >= flat.length - 1} className="btn btn-ghost btn-sm shrink-0" title={t('navNext')}>
              <i className={`fas ${nextIcon}`} />
            </button>
            <button onClick={toggleFullscreen} className="btn btn-ghost btn-sm shrink-0" title={t('fullscreen')}>
              <i className={`fas ${isFs ? 'fa-compress' : 'fa-expand'}`} />
            </button>
          </div>

          {/* محتوى العنصر النشط */}
          {!activeItem ? (
            <div className="flex-1 min-h-0 flex items-center justify-center">
              <div className="text-center">
                <i className="fas fa-hand-pointer text-5xl text-surface2 mb-4" />
                <p className="text-muted">{t('openLesson')}</p>
              </div>
            </div>
          ) : activeItem.type === 'lesson' ? (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <div className="max-w-3xl mx-auto px-6 py-8 lg:px-10 lg:py-10">
                <h2 className="text-2xl font-black text-dark">{activeItem.title}</h2>
                <p className="text-xs text-muted mt-2 mb-7">
                  <i className="fas fa-book-open me-2 text-pri" />{t('lessonContent')}
                </p>
                {activeLesson?.content?.[lang] && (
                  <div className="text-dark text-[15px] leading-relaxed whitespace-pre-wrap">
                    {activeLesson.content[lang]}
                  </div>
                )}
                {activeLesson?.videoUrl && (
                  /* v30 — الرابط الخارجي يُعرض من مصدره (Drive/YouTube تضميناً،
                     أو <video> للملف المباشر، أو بطاقة فتح لغير القابل للتضمين) */
                  <MediaEmbed url={activeLesson.videoUrl} className="mt-6" />
                )}
                {!activeLesson?.content?.[lang] && !activeLesson?.videoUrl && (
                  /* v119 — عند القفل: بطاقة إكمال التسجيل/تفعيل كود بدل الحالة الفارغة */
                  lockedOut ? (
                    <div className="text-center py-12 bg-rose2-50/60 rounded-2xl border border-rose2/20">
                      <i className="fas fa-lock text-5xl text-rose2 mb-4" />
                      <p className="text-dark font-extrabold text-lg mb-1">{t('paidAccessRequired')}</p>
                      <p className="text-muted text-sm mb-6">{t('paidAccessRequiredHint')}</p>
                      <div className="flex items-center justify-center gap-2 flex-wrap">
                        <button onClick={() => setCheckoutOpen(true)} className="btn btn-pri">
                          <i className="fas fa-credit-card" />{t('completeEnrollment')}
                        </button>
                        <button onClick={() => setCodeModalOpen(true)} className="btn btn-ghost border border-surface2">
                          <i className="fas fa-key" />{t('accessCodeTab')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-10 bg-surface/50 rounded-2xl">
                      <i className="fas fa-file text-3xl text-surface2 mb-2" />
                      <p className="text-muted text-sm">{t('noData')}</p>
                    </div>
                  )
                )}
              </div>
            </div>
          ) : activeItem.type === 'quiz' ? (
            /* b19 — اختبار الدرس: مشغّل الاختبار داخل اللوحة (بلا مغادرة الصفحة)
                — شاشة بدء/أداء/نتيجة + مؤقّت + منع غش + كل أنواع الأسئلة */
            <QuizPlayer
              quiz={{
                ...activeItem.quiz,
                inProgress: activeItem.meta?.inProgress || false,
                attemptsUsed: activeItem.meta?.attemptsUsed || 0,
                bestPercentage: activeItem.meta?.bestPercentage || 0,
              }}
              onBack={handleQuizBack}
              onFinished={handleQuizFinished}
            />
          ) : (
            /* مادة: عارض مشترك داخل اللوحة (فيديو بترجمته / PDF / صورة / صوت / بطاقة b12) */
            <MaterialViewer
              course={course}
              material={activeItem.material}
              onDownload={handleDownload}
              showCheckButton={false}
              autoPlay
            />
          )}

          {/* تذييل: أكمل ومتابعة — (عناصر الاختبار لها تدفقها داخل المشغّل) */}
          <div className="shrink-0 border-t border-surface2 bg-white px-4 py-3 flex items-center justify-center">
            {activeItem?.type === 'quiz' ? null : allDone ? (
              <div className="px-5 py-2 rounded-xl bg-em2-50 text-em2-dark font-extrabold text-sm text-center">
                <i className="fas fa-trophy me-2" />{t('courseAllDone')}
              </div>
            ) : canTrack ? (
              <button
                onClick={handleCompleteAndContinue}
                disabled={marking || !activeItem}
                className="btn text-white px-6 disabled:opacity-60"
                style={{ background: '#00036B' }}
              >
                {marking ? <i className="fas fa-spinner fa-spin" /> : <>{t('completeAndContinue')}<i className={`fas ${lang === 'ar' ? 'fa-arrow-left' : 'fa-arrow-right'} ms-2`} /></>}
              </button>
            ) : isStudent ? (
              <div className="px-4 py-2 rounded-xl bg-acc-50 text-acc-dark font-bold text-sm text-center">
                <i className="fas fa-user-lock me-2" />{t('enrollToTrack')}
              </div>
            ) : (
              /* v50 — الطاقم (المالك/الأدمن/المعلم) يرى العرض نفسه الذي يراه الطالب
                 — والتذييل يوضح أن التتبع حكر على حساب الطالب المسجل */
              <div className="px-4 py-2 rounded-xl bg-pri-50 text-pri font-bold text-sm text-center">
                <i className="fas fa-user-graduate me-2" />{t('staffPreviewNote')}
              </div>
            )}
          </div>
        </section>
      </div>
      )}

      {/* v23 — مودال نتائج الطالب (درجات أنشطة التقييم + تقرير PDF) */}
      <MyGrades course={course} open={gradesOpen} onClose={() => setGradesOpen(false)} />

      {/* درج شريط المناهج — الجوال */}
      {sideOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          style={{ background: 'rgba(15,23,42,0.55)' }}
          onClick={() => setSideOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="absolute top-0 bottom-0 start-0 w-[min(360px,92vw)] bg-surface p-3 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-end mb-2 shrink-0">
              <button className="btn btn-ghost btn-sm" onClick={() => setSideOpen(false)}>
                <i className="fas fa-times" />
              </button>
            </div>
            <div className="flex-1 min-h-0">{curriculumPanel}</div>
          </div>
        </div>
      )}

      {/* v61 — نافذة تفعيل/تمديد كود الوصول — عند النجاح تُعاد القراءة فيفتح
          المحتوى فوراً بلا مغادرة مشغّل المقرر */}
      {codeModalOpen && (
        <AccessCodeModal
          course={{ id: course.id, title: course.title }}
          onSuccess={async () => {
            setCodeModalOpen(false);
            await refresh();
            getMyAccessStatus(course.id).then(setAccessStatus).catch(() => {});
          }}
          onCancel={() => setCodeModalOpen(false)}
        />
      )}

      {/* v119 — overlay صفحة الدفع: عند نجاحه يُعاد جلب التسجيلات وحالة الوصول
          فيُفتح المحتوى فوراً بلا مغادرة عارض المقرر.
          v122.5 — إصلاح «الضغط لا يفعل شيئاً» (عاملان):
          1) CheckoutPage صفحة مستقلة (min-h-screen في مجرى المستند) — كانت
             تُصيَّر آخر الصفحة خارج الشاشة فبدت وكأن الزر ميّت.
          2) حشسها في fixed داخل الشجرة لا يكفي: جذر عارض المقرر عليه anim-fade
             (fill-mode both) فيبقى سياق تكديس يحبس الطبقة تحت الشريط الجانبي.
          الحل النهائي: createPortal إلى body (نمط Modal v43) + طبقة z-[90]
          ملء الشاشة تُفتح أعلى الشاشة مباشرة وتتمرر داخلياً — والمسار المستقل
          (اشترِ الآن) غير متأثر لأن الغلاف في CourseViewer فقط. */}
      {checkoutOpen && createPortal(
        <div
          className="fixed inset-0 z-[90] overflow-y-auto bg-surface"
          role="dialog"
          aria-modal="true"
        >
          <CheckoutPage
            course={course}
            onSuccess={async () => {
              setCheckoutOpen(false);
              await refresh();
              getMyAccessStatus(course.id).then(setAccessStatus).catch(() => {});
            }}
            onCancel={() => setCheckoutOpen(false)}
          />
        </div>,
        document.body
      )}
    </div>
  );
}
