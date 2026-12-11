import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';

/**
 * v92 — CourseBankScreen: «شاشة بنك الأسئلة» حسب المقرر — لكل الأدوار
 *
 * «يوجد في المنصة بنك اسئلة موجود علي جوجل درايف وعند عمل اختبار يتم اختيار
 *  الأسئلة من البنك… عايز إمكانية حذف البنك من المنصة وكذلك حذف الأسئلة
 *  ويكون رابط البنك موجود في شاشة بنك الأسئلة حسب المقرر ويظهر للطالب
 *  والأدمن والمعلم والمالك ويكون هناك إمكانية إضافة أكثر من بنك أسئلة
 *  لنفس المقرر»
 *
 * ما تعرضه الشاشة:
 *   - قائمة بنوك المقرر (أكثر من بنك): اسم البنك + رابط الملف (زر فتح + نسخ)
 *     + حالة المصدر + عدد الأسئلة الحي + ملخص الشابتير + تاريخ التحديث.
 *   - الطالب المسجل: عرض للقراءة فقط (روابط وعدادات — بلا نصوص أسئلة ولا
 *     إجابات) — الإدارة على الخادم (viewerGuard).
 *   - الطاقم (المالك/الأدمن/المعلم): إدارة كاملة —
 *       • إضافة بنك: رابط Drive/مباشر أو رفع ملف (أكثر من بنك لنفس المقرر)
 *       • تحديث البنك من الملف بعد تعديله على Drive (بنك واحد أو الكل)
 *       • حذف بنك من المنصة (فصل الربط — الملف الأصلي يبقى على Drive)
 *       • حذف سؤال من بنك المقرر من داخل المنصة (يُخفى من الشاشة ومن سحب
 *         الاختبارات فوراً — الملف الأصلي لا يُلمس) مع قسم «الأسئلة المحذوفة»
 *         وزر استعادة لكل سؤال.
 *       • تبويب «إنشاء اختبار»: السحب التلقائي من كل بنوك المقرر حسب الشابتر.
 *
 * Props:
 *   courseId    : مقرر ثابت (من شاشة الاختبارات / عارض المقرر) — اختياري
 *   courseTitle : عنوان المقرر للعرض
 *   courses     : قائمة مقررات لاختيار المقرر داخل الشاشة (لوحات الطاقم)
 *   onBack      : زر رجوع اختياري
 *   onImported  : (data) => void — بعد إنشاء اختبار من البنك
 *   hideCreate  : إخفاء تبويب إنشاء الاختبار (مثلاً في عارض المقرر)
 */

/** رسالة خطأ آمنة للعرض (علاج React #31 — لا تُمرَّر كائنات كأطفال React) */
const bankErrMsg = (err, fallback) => {
  const d = err?.response?.data || err || {};
  const pick = (v) => (typeof v === 'string' && v.trim() ? v : null);
  return pick(d.ar) || pick(d.en) || pick(d.error) || pick(d.message) || (typeof err?.message === 'string' ? err.message : null) || fallback;
};

export default function CourseBankScreen({
  courseId = '',
  courseTitle = '',
  courses = null,
  onBack,
  onImported,
  hideCreate = false,
}) {
  const { lang, t } = useLang();
  const { role, user } = useAuth();
  const { show } = useToast();
  const {
    getManageCourses, getCourseBanks, linkCourseBankSource, uploadCourseBankSource,
    refreshCourseBankSource, deleteCourseBankSource,
    getCourseBankQuestions, deleteCourseBankQuestion, restoreCourseBankQuestion,
    getCourseBankDeleted, createTestFromBank, downloadImportTemplate,
    updateCourseBankAccess,
  } = useData();

  const isStaff = role === 'owner' || role === 'admin' || role === 'teacher';

  // ---- اختيار المقرر (لوحات الطاقم عند تمرير courses أو جلبها داخلياً) ----
  const [courseList, setCourseList] = useState(courses || []);
  const [activeCourseId, setActiveCourseId] = useState(courseId || (courses?.[0]?.id ?? ''));
  const effectiveCourseId = courseId || activeCourseId;
  const effectiveTitle = courseTitle
    || (courseList.find(c => c.id === effectiveCourseId)?.title?.[lang] ?? '');

  // ---- قائمة البنوك + الملخص ----
  const [banks, setBanks] = useState([]);
  const [summary, setSummary] = useState({ total: 0, chapters: [], canManage: false });
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [accessDenied, setAccessDenied] = useState(false);
  // v102 — تحميل قائمة المقررات الداخلية جارٍ (لحرس «طاقم بلا مقررات مرتبطة»)
  const [coursesLoading, setCoursesLoading] = useState(false);

  // ---- إضافة بنك ----
  const [tab, setTab] = useState('bank'); // 'bank' | 'create'
  const [srcUrl, setSrcUrl] = useState('');
  const [srcName, setSrcName] = useState('');
  const [file, setFile] = useState(null);
  const [srcBusy, setSrcBusy] = useState(false);
  const [delConfirmKey, setDelConfirmKey] = useState(''); // مفتاح البنك تحت التأكيد

  // ---- مستعرض الأسئلة (طاقم) ----
  const [qBank, setQBank] = useState('');      // '' = كل البنوك
  const [qChapter, setQChapter] = useState('');
  const [qSearch, setQSearch] = useState('');
  const [qPage, setQPage] = useState(1);
  const [qData, setQData] = useState({ questions: [], filtered: 0, pageSize: 20 });
  const [qBusy, setQBusy] = useState(false);
  const [qOpen, setQOpen] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  const [delItems, setDelItems] = useState([]);
  const [delBusy, setDelBusy] = useState(false);

  // ---- v93 — صلاحيات الطالب لكل بنك (تشكبوكسات الطاقم) ----
  // مسودة التحرير لكل بنك: التشكبوكسات الثلاثة + المدة (عدد + وحدة)
  const emptyAccessDraft = { studentVisible: false, allowCopy: false, allowDownload: false, amount: 7, unit: 'days' };
  const [accessDraft, setAccessDraft] = useState({});   // key → مسودة
  const [accessBusyKey, setAccessBusyKey] = useState('');

  // ---- v93 — «فتح البنك» للطالب: قائمة أسئلة البنك الظاهر داخل الشاشة ----
  const [openBankKey, setOpenBankKey] = useState('');
  const [stuQ, setStuQ] = useState({ questions: [], filtered: 0, page: 1, pageSize: 10, loading: false });

  // ---- إنشاء اختبار (طاقم) ----
  const [selectedChapters, setSelectedChapters] = useState([]);
  const [pickCount, setPickCount] = useState(0);
  const [title, setTitle] = useState('');
  const [durationMin, setDurationMin] = useState(60);
  const [passingScore, setPassingScore] = useState(50);
  const [attemptsLimit, setAttemptsLimit] = useState(1);
  const [questionCount, setQuestionCount] = useState(0);
  const [difficultyPercent, setDifficultyPercent] = useState('');
  const [shuffleQuestions, setShuffleQuestions] = useState(true);
  const [shuffleAnswers, setShuffleAnswers] = useState(false);
  const [status, setStatus] = useState('published');
  const [busy, setBusy] = useState(false);

  // ---- تحميل قائمة البنوك (للطاقم والطالب المسجل عبر الحرس الخادمي) ----
  const loadBanks = useCallback(async (cid) => {
    if (!cid) return;
    setLoading(true);
    setLoadError('');
    try {
      const data = await getCourseBanks(cid);
      setBanks(data?.banks || []);
      setSummary({ total: data?.total || 0, chapters: data?.chapters || [], canManage: !!data?.canManage });
      setAccessDenied(false);
    } catch (err) {
      const st = err?.response?.status;
      if (st === 403 || st === 401) {
        setAccessDenied(true);
        setBanks([]);
        setSummary({ total: 0, chapters: [], canManage: false });
      } else {
        setLoadError(bankErrMsg(err, t('error')));
      }
    } finally {
      setLoading(false);
    }
  }, [getCourseBanks, t]);

  // لوحات الطاقم بلا courseId: اجلب المقررات داخلياً واختر الأول
  // v102 — getManageCourses بدل الكاتالوج العام: نطاق الطاقم الصحيح
  // (المعلم: مقرراته الأساسية والمشاركة — والأدمن/المالك بنطاقهما) وتشمل
  // المسودات غير المنشورة — كانت تُخفى سابقاً عن مبدّل المقرر فلا يستطيع
  // المعلم إدارة بنك مقرر غير منشور بعد.
  useEffect(() => {
    if (courseId || courses || !isStaff || !user) return;
    let alive = true;
    setCoursesLoading(true);
    (async () => {
      try {
        const all = await getManageCourses();
        if (!alive) return;
        const mine = role === 'teacher'
          ? all.filter(c => c.teacherId === user.id || (c.teachers || []).some(u => u.id === user.id))
          : all;
        setCourseList(mine);
        setActiveCourseId(prev => prev || (mine[0]?.id ?? ''));
      } catch { /* الرسالة عبر حالة الخطأ العامة */ }
      finally { if (alive) setCoursesLoading(false); }
    })();
    return () => { alive = false; };
  }, [courseId, courses, isStaff, user, role, getManageCourses]);

  useEffect(() => { loadBanks(effectiveCourseId); }, [effectiveCourseId, loadBanks]);

  // v93 — مزامنة مسودات الصلاحيات مع البنوك المحمّلة (الجديد فقط — لا نكتب فوق تعديلات قيد التحرير)
  // بنك ظاهر بالفعل ← المدة المُعبأة مسبقاً = المتبقي من نافذته (تقريب لأعلى)
  // حتى لا يمدّد حفظ عادي (تغيير نسخ/تحميل) النافذة دون قصد
  useEffect(() => {
    setAccessDraft(prev => {
      const next = { ...prev };
      let changed = false;
      for (const b of banks) {
        if (!next[b.key]) {
          let amount = 7, unit = 'days';
          if (b.studentVisible && b.visibleUntil) {
            const remH = (new Date(b.visibleUntil).getTime() - Date.now()) / 3600e3;
            if (Number.isFinite(remH) && remH > 0) {
              if (remH >= 24) { amount = Math.max(1, Math.ceil(remH / 24)); unit = 'days'; }
              else { amount = Math.max(1, Math.ceil(remH)); unit = 'hours'; }
            }
          }
          next[b.key] = {
            studentVisible: !!b.studentVisible,
            allowCopy: !!b.allowCopy,
            allowDownload: !!b.allowDownload,
            amount, unit,
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [banks]);

  // ---- مستعرض الأسئلة ----
  const loadQuestions = useCallback(async (cid, page, chapter, q, bank) => {
    if (!cid) return;
    setQBusy(true);
    try {
      const data = await getCourseBankQuestions(cid, {
        page, pageSize: 10, chapter: chapter || undefined, q: q || undefined, bank: bank || undefined,
      });
      setQData({ questions: data?.questions || [], filtered: data?.filtered || 0, pageSize: data?.pageSize || 10 });
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
      setQData({ questions: [], filtered: 0, pageSize: 10 });
    } finally {
      setQBusy(false);
    }
  }, [getCourseBankQuestions, show, t]);

  const loadDeleted = useCallback(async (cid) => {
    if (!cid) return;
    setDelBusy(true);
    try {
      const data = await getCourseBankDeleted(cid);
      setDelItems(data?.deleted || []);
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
    } finally {
      setDelBusy(false);
    }
  }, [getCourseBankDeleted, show, t]);

  // ---- إضافة بنك (رابط) ----
  const handleLinkSource = async () => {
    if (!srcUrl.trim()) { show(t('bankSourceUrlRequired'), 'error'); return; }
    setSrcBusy(true);
    try {
      const data = await linkCourseBankSource(effectiveCourseId, srcUrl.trim(), srcName.trim());
      show(lang === 'ar'
        ? `تم ربط بنك الأسئلة — ${data.total} سؤالاً من الملف الخارجي`
        : `Bank linked — ${data.total} questions from the external file`, 'success');
      setSrcUrl('');
      setSrcName('');
      await loadBanks(effectiveCourseId);
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
    } finally {
      setSrcBusy(false);
    }
  };

  // ---- إضافة بنك (رفع ملف) ----
  const handleUploadSource = async () => {
    if (!file) { show(t('quizImportNoFile'), 'error'); return; }
    setSrcBusy(true);
    try {
      const data = await uploadCourseBankSource(effectiveCourseId, file, srcName.trim());
      show(lang === 'ar'
        ? `رُفع بنك الأسئلة إلى التخزين السحابي — ${data.total} سؤالاً`
        : `Bank uploaded to cloud storage — ${data.total} questions`, 'success');
      setFile(null);
      setSrcName('');
      await loadBanks(effectiveCourseId);
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
    } finally {
      setSrcBusy(false);
    }
  };

  // ---- تحديث بنك (أو الكل) ----
  const handleRefreshSource = async (bankKey = '') => {
    setSrcBusy(true);
    try {
      const data = await refreshCourseBankSource(effectiveCourseId, bankKey);
      show(lang === 'ar' ? `تحديث من الملف — ${data.total} سؤالاً` : `Refreshed from file — ${data.total} questions`, 'success');
      await loadBanks(effectiveCourseId);
      if (qOpen) loadQuestions(effectiveCourseId, qPage, qChapter, qSearch, qBank);
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
    } finally {
      setSrcBusy(false);
    }
  };

  // ---- حذف بنك من المنصة ----
  const handleDeleteBank = async (bankKey) => {
    setSrcBusy(true);
    try {
      await deleteCourseBankSource(effectiveCourseId, bankKey);
      show(lang === 'ar' ? 'حُذف البنك من المنصة (الملف الأصلي على Drive كما هو)' : 'Bank removed from the platform (the Drive file itself is untouched)', 'success');
      setDelConfirmKey('');
      if (qBank === bankKey) setQBank('');
      await loadBanks(effectiveCourseId);
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
    } finally {
      setSrcBusy(false);
    }
  };

  // ---- حذف سؤال من البنك ----
  const handleDeleteQuestion = async (q) => {
    if (!window.confirm(lang === 'ar'
      ? 'حذف هذا السؤال من بنك المقرر؟ سيختفي من الشاشة ومن أي سحب لاختبارات جديدة — والملف الأصلي على Drive لا يُلمس (يمكن الاستعادة من «الأسئلة المحذوفة»).'
      : 'Delete this question from the course bank? It disappears from the screen and from new test draws — the original Drive file is untouched (restore from "Deleted questions").')) return;
    try {
      await deleteCourseBankQuestion(effectiveCourseId, q.id, q.bank);
      show(lang === 'ar' ? 'حُذف السؤال من البنك' : 'Question deleted from the bank', 'success');
      const maxPage = Math.max(1, Math.ceil((qData.filtered - 1) / (qData.pageSize || 10)));
      const p = Math.min(qPage, maxPage);
      setQPage(p);
      await loadQuestions(effectiveCourseId, p, qChapter, qSearch, qBank);
      await loadBanks(effectiveCourseId);
      if (delOpen) loadDeleted(effectiveCourseId);
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
    }
  };

  // ---- استعادة سؤال محذوف ----
  const handleRestoreQuestion = async (item) => {
    try {
      await restoreCourseBankQuestion(effectiveCourseId, item.questionId, item.key);
      show(lang === 'ar' ? 'عاد السؤال إلى البنك' : 'Question restored to the bank', 'success');
      await loadDeleted(effectiveCourseId);
      await loadBanks(effectiveCourseId);
      if (qOpen) loadQuestions(effectiveCourseId, qPage, qChapter, qSearch, qBank);
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
    }
  };

  // ---- نسخ الرابط ----
  const handleCopyLink = async (url) => {
    try {
      await navigator.clipboard.writeText(String(url || ''));
      show(lang === 'ar' ? 'نُسخ رابط البنك' : 'Bank link copied', 'success');
    } catch {
      show(lang === 'ar' ? 'تعذّر النسخ — انسخ الرابط يدوياً' : 'Copy failed — copy the link manually', 'error');
    }
  };

  // ───── v93 — صلاحيات الطالب لكل بنك (تشكبوكسات المعلم/الأدمن/المالك) ─────

  const patchAccessDraft = (key, patch) => {
    setAccessDraft(prev => ({
      ...prev,
      [key]: { ...(emptyAccessDraft), ...(prev[key] || {}), ...patch },
    }));
  };

  // حفظ الصلاحيات: الظهور بمدة (يُعاد حساب نافذة الظهور من «الآن» عند كل حفظ
  // بها = تمديد صريح) — وإطفاء الظهور يخفي البنك فوراً ويمحو النافذة
  const handleSaveAccess = async (bankKey) => {
    const d = accessDraft[bankKey] || emptyAccessDraft;
    const patch = {
      studentVisible: !!d.studentVisible,
      allowCopy: !!d.allowCopy,
      allowDownload: !!d.allowDownload,
    };
    if (d.studentVisible) {
      const amount = Number(d.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        show(lang === 'ar' ? 'أدخل مدة ظهور صحيحة أكبر من صفر' : 'Enter a valid visibility duration (> 0)', 'error');
        return;
      }
      patch.visibleHours = d.unit === 'days' ? amount * 24 : amount;
    }
    setAccessBusyKey(bankKey);
    try {
      const data = await updateCourseBankAccess(effectiveCourseId, bankKey, patch);
      const until = data?.bank?.visibleUntil;
      show(lang === 'ar'
        ? (patch.studentVisible && until
          ? `حُفظت الصلاحيات — ظاهر للطالب حتى ${new Date(until).toLocaleString('ar-EG')}`
          : 'حُفظت صلاحيات الطالب — البنك مخفي عن الطلاب')
        : (patch.studentVisible && until
          ? `Access saved — visible to students until ${new Date(until).toLocaleString('en-GB')}`
          : 'Student access saved — bank hidden from students'), 'success');
      await loadBanks(effectiveCourseId);
      if (qOpen) loadQuestions(effectiveCourseId, qPage, qChapter, qSearch, qBank);
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
    } finally {
      setAccessBusyKey('');
    }
  };

  // متبقي نافذة الظهور — نص عربي/إنجليزي مختصر
  const remainingLabel = (until) => {
    if (!until) return '';
    const ms = new Date(until).getTime() - Date.now();
    if (ms <= 0) return lang === 'ar' ? 'انتهت المدة' : 'expired';
    const mins = Math.floor(ms / 60000);
    const hours = Math.floor(mins / 60);
    const days = Math.floor(hours / 24);
    if (days >= 1) return lang === 'ar' ? `متبقي ${days === 1 ? 'يوم واحد' : days === 2 ? 'يومان' : `${days} أيام`}` : `${days} day${days > 1 ? 's' : ''} left`;
    if (hours >= 1) return lang === 'ar' ? `متبقي ${hours === 1 ? 'ساعة واحدة' : hours === 2 ? 'ساعتان' : `${hours} ساعات`}` : `${hours} hour${hours > 1 ? 's' : ''} left`;
    return lang === 'ar' ? `متبقي ${Math.max(1, mins)} دقيقة` : `${Math.max(1, mins)} min left`;
  };

  // ───── v93 — «فتح البنك» للطالب: أسئلة البنك الظاهر داخل الشاشة ─────

  const loadStudentBankQ = async (bankKey, page) => {
    if (!effectiveCourseId) return;
    setStuQ(s => ({ ...s, loading: true }));
    try {
      const data = await getCourseBankQuestions(effectiveCourseId, { page, pageSize: 10, bank: bankKey });
      setStuQ({ questions: data?.questions || [], filtered: data?.filtered || 0, page, pageSize: data?.pageSize || 10, loading: false });
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
      setStuQ(s => ({ ...s, loading: false }));
    }
  };

  const toggleStudentBank = (b) => {
    if (openBankKey === b.key) { setOpenBankKey(''); return; }
    setOpenBankKey(b.key);
    loadStudentBankQ(b.key, 1);
  };

  // نسخ نص السؤال — للطالب فقط عند تفعيل «السماح بالنسخ» لهذا البنك
  const handleCopyQuestion = async (q) => {
    try {
      await navigator.clipboard.writeText(String(q.text?.ar || q.text?.en || ''));
      show(lang === 'ar' ? 'نُسخ نص السؤال' : 'Question copied', 'success');
    } catch {
      show(lang === 'ar' ? 'تعذّر النسخ — انسخ النص يدوياً' : 'Copy failed — copy the text manually', 'error');
    }
  };

  // ---- إنشاء اختبار من البنك (سحب تلقائي عند الفتح) ----
  const chapterCountOf = (ch) => summary.chapters.find(c => c.chapter === ch)?.count || 0;
  const poolOfSelection = selectedChapters.length
    ? selectedChapters.reduce((s, ch) => s + chapterCountOf(ch), 0)
    : summary.total;

  const toggleChapter = (ch) => {
    setSelectedChapters(prev => prev.includes(ch) ? prev.filter(x => x !== ch) : [...prev, ch]);
  };

  const handleCreate = async () => {
    if (poolOfSelection === 0) { show(t('courseBankEmptySelection'), 'error'); return; }
    setBusy(true);
    try {
      const data = await createTestFromBank(effectiveCourseId, {
        titleAr: title,
        chapters: selectedChapters,
        pickCount,
        durationMin,
        passingScore,
        attemptsLimit,
        questionCount,
        difficultyPercent: difficultyPercent === '' ? '' : Number(difficultyPercent),
        shuffleQuestions,
        shuffleAnswers,
        status,
      });
      const base = data?.published ? t('courseBankTestCreated') : t('courseBankTestDraft');
      show(`${base} (${data.imported} ${lang === 'ar' ? 'سؤالاً من' : 'questions from'} ${data.bankTotal})`, 'success');
      onImported?.(data);
    } catch (err) {
      show(bankErrMsg(err, t('error')), 'error');
    } finally {
      setBusy(false);
    }
  };

  const tabBtn = (id, icon, label) => (
    <button type="button" onClick={() => setTab(id)}
      className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-extrabold transition-colors ${tab === id ? 'bg-pri text-white' : 'bg-surface2 text-muted hover:text-dark'}`}>
      <i className={`fas ${icon}`} />{label}
    </button>
  );

  const kindIcon = (kind) => (kind === 'drive' ? 'fab fa-google-drive' : kind === 'file' ? 'fa-cloud-arrow-up' : 'fa-link');
  const kindLabel = (kind) => (kind === 'drive' ? t('bankSourceKindDrive') : kind === 'file' ? t('bankSourceKindFile') : t('bankSourceKindUrl'));

  // ---------- العرض ----------
  return (
    <div className="anim-fade">
      {/* رأس الشاشة: رجوع + عنوان + اختيار المقرر + التبويبات */}
      <div className="flex items-center justify-between mb-5 flex-wrap gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {onBack && (
            <button onClick={onBack} className="btn btn-ghost btn-sm shrink-0">
              <i className="fas fa-arrow-right" />{t('back')}
            </button>
          )}
          <span className="w-9 h-9 rounded-xl bg-pri-50 text-pri flex items-center justify-center shrink-0"><i className="fas fa-database" /></span>
          <div className="min-w-0">
            <h2 className="text-lg font-extrabold text-dark leading-tight">{t('courseBankTitle')}</h2>
            <p className="text-xs text-muted truncate">{effectiveTitle || '—'}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {!courseId && courseList.length > 0 && (
            <select className="field-input !w-auto !py-2" value={activeCourseId} onChange={e => { setActiveCourseId(e.target.value); setQBank(''); setQChapter(''); setQPage(1); setSelectedChapters([]); }}>
              {courseList.map(c => <option key={c.id} value={c.id}>{c.title?.[lang] || c.title?.ar}</option>)}
            </select>
          )}
          {isStaff && !hideCreate && (
            <div className="flex gap-2">
              {tabBtn('bank', 'fa-database', t('courseBankTabBank'))}
              {tabBtn('create', 'fa-wand-magic-sparkles', t('courseBankTabCreate'))}
            </div>
          )}
        </div>
      </div>

      {loading ? (
        <div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>
      ) : accessDenied ? (
        <div className="card-flat p-10 text-center text-muted">
          <i className="fas fa-lock text-4xl mb-3 text-surface2" />
          <p className="text-lg font-bold text-dark">{lang === 'ar' ? 'بنك الأسئلة متاح لطاقم المقرر والطلاب المسجلين' : 'The question bank is available to course staff and enrolled students'}</p>
          <p className="text-sm mt-2">{lang === 'ar' ? 'سجّل الدخول بحساب مسجل في هذا المقرر لعرض روابط البنوك.' : 'Sign in with an account enrolled in this course to view bank links.'}</p>
        </div>
      ) : loadError ? (
        <div className="card-flat p-10 text-center text-muted">
          <i className="fas fa-triangle-exclamation text-4xl mb-3 text-rose2" />
          <p className="text-dark font-bold">{loadError}</p>
        </div>
      ) : isStaff && !coursesLoading && !effectiveCourseId ? (
        /* v102 — طاقم بلا مقررات مرتبطة: توضيح صريح بدل لوحة إضافة بنك لا تعمل
           (معلم بلا مقرر مسند إليه / أدمن أو مالك بلا مقررات منشأة بعد) */
        <div className="card-flat p-10 text-center text-muted">
          <i className="fas fa-book text-5xl mb-3 text-surface2" />
          <p className="text-lg font-bold text-dark">{lang === 'ar' ? 'لا توجد مقررات مرتبطة بحسابك بعد' : 'No courses linked to your account yet'}</p>
          <p className="text-sm mt-2 max-w-lg mx-auto">
            {role === 'teacher'
              ? (lang === 'ar'
                ? 'بنك المقرر (ربط لينك Drive أو رفع ملف إلى السحابة) يُضاف بعد إسناد مقرر إلى حسابك من لوحة المالك أو الأدمن — ثم تعود لهذه الشاشة فتظهر إمكانيات الرفع والربط كما للأدمن والمالك.'
                : 'The course bank (Drive link or cloud file upload) can be added once a course is assigned to your account from the owner/admin dashboard — then this screen shows the same upload/link capabilities as admins and the owner.')
              : (lang === 'ar'
                ? 'أنشئ مقرراً من «إدارة المقررات» أولاً — ثم أضف بنك أسئلته من هذه الشاشة برابط Drive أو برفع ملف.'
                : 'Create a course from "Manage Courses" first — then add its question bank from this screen via a Drive link or file upload.')}
          </p>
        </div>
      ) : tab === 'create' && isStaff && !hideCreate ? (
        /* ─────────── تبويب إنشاء اختبار (طاقم) ─────────── */
        <div className="space-y-4">
          {/* الشابتير */}
          <div className="bg-surface rounded-2xl p-4 border border-surface2">
            <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
              <p className="font-extrabold text-dark text-sm">
                <i className="fas fa-list-check me-2 text-pri" />{t('courseBankPickChapters')}
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setSelectedChapters([])}
                  className={`px-3 py-1 rounded-lg text-xs font-bold border transition-colors ${selectedChapters.length === 0 ? 'bg-pri text-white border-pri' : 'bg-white border-surface2 text-muted hover:border-pri'}`}>
                  {t('courseBankAllChapters')}
                </button>
                {summary.chapters.length > 0 && (
                  <button type="button" onClick={() => setSelectedChapters(summary.chapters.map(c => c.chapter).filter(Boolean))}
                    className="px-3 py-1 rounded-lg text-xs font-bold border bg-white border-surface2 text-muted hover:border-pri transition-colors">
                    {t('courseBankSelectByChapter')}
                  </button>
                )}
              </div>
            </div>
            {summary.total === 0 ? (
              <p className="text-muted text-sm text-center py-6">{t('courseBankCreateEmptyHint')}</p>
            ) : (
              <div className="flex flex-wrap gap-2 mb-3">
                {summary.chapters.map(c => {
                  const on = selectedChapters.includes(c.chapter);
                  return (
                    <button key={c.chapter || '_none'} type="button" onClick={() => toggleChapter(c.chapter)}
                      className={`inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-sm border transition-colors ${on ? 'bg-pri text-white border-pri' : 'bg-white border-surface2 text-dark hover:border-pri'}`}>
                      <i className={`fas ${on ? 'fa-square-check' : 'fa-square'} text-xs`} />
                      {c.chapter || t('courseBankNoChapter')}
                      <span className={`text-xs font-black rounded-lg px-2 py-0.5 ${on ? 'bg-white/20' : 'bg-pri-50 text-pri'}`}>{c.count}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <p className="text-xs text-muted">
              {t('courseBankPoolSize')}: <span className="font-black text-pri">{poolOfSelection}</span>
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
              <div className="field-group !mb-0">
                <label className="field-label text-pri"><i className="fas fa-cubes-stacked me-1" />{t('courseBankPickCount')}</label>
                <input type="number" min={0} max={poolOfSelection} className="field-input" value={pickCount}
                  onChange={e => setPickCount(e.target.value)} />
                <p className="text-[11px] text-muted mt-1">{t('courseBankPickCountHint')}</p>
              </div>
              <div className="field-group !mb-0">
                <label className="field-label text-pri"><i className="fas fa-gauge-high me-1" />{t('quizDifficultyPercent')}</label>
                <input type="number" min={0} max={100} className="field-input" value={difficultyPercent}
                  onChange={e => setDifficultyPercent(e.target.value)}
                  placeholder={lang === 'ar' ? 'بدون توجيه' : 'no targeting'} />
                <p className="text-[11px] text-muted mt-1">{t('quizDifficultyHintShort')}</p>
              </div>
            </div>
            <p className="text-[11px] mt-3 text-em2 font-bold bg-em2-50 border border-em2/40 rounded-xl px-3 py-2">
              <i className="fas fa-bolt me-1" />
              {lang === 'ar'
                ? 'يُنشأ الاختبار بوضع «السحب التلقائي عند الفتح»: يختار البرنامج لكل طالب أسئلته من كل بنوك المقرر في الشابتير المختارة لحظة فتحه للاختبار — سحباً جديداً لكل طالب/محاولة.'
                : 'The test is created in "auto-draw at open" mode: each student\'s questions are picked from all course banks in the selected chapters the moment they open the test — a fresh draw per student/attempt.'}
            </p>
          </div>

          {/* إعدادات الاختبار */}
          <div className="bg-surface rounded-2xl p-4 border border-surface2">
            <p className="font-extrabold text-dark text-sm mb-3">
              <i className="fas fa-sliders me-2 text-pri" />{t('quizSettings')}
            </p>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-3">
              <div className="field-group col-span-2 md:col-span-3">
                <label className="field-label">{t('quizImportTitleField')}</label>
                <input className="field-input" value={title} onChange={e => setTitle(e.target.value)}
                  placeholder={lang === 'ar' ? 'مثال: اختبار الفصل الأول' : 'e.g. Chapter 1 test'} />
              </div>
              <div className="field-group">
                <label className="field-label">{t('testDuration')}</label>
                <input type="number" min={1} className="field-input" value={durationMin} onChange={e => setDurationMin(e.target.value)} />
              </div>
              <div className="field-group">
                <label className="field-label">{t('testPassingScore')}</label>
                <input type="number" min={0} max={100} className="field-input" value={passingScore} onChange={e => setPassingScore(e.target.value)} />
              </div>
              <div className="field-group">
                <label className="field-label">{t('testAttemptsLimit')}</label>
                <input type="number" min={0} className="field-input" value={attemptsLimit} onChange={e => setAttemptsLimit(e.target.value)} />
              </div>
              <div className="field-group md:col-span-2">
                <label className="field-label">{t('quizShowCount')}</label>
                <input type="number" min={0} className="field-input" value={questionCount} onChange={e => setQuestionCount(e.target.value)} />
                <p className="text-[11px] text-muted mt-1">{t('quizShowCountHint')}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" className="w-4 h-4 accent-pri" checked={shuffleQuestions}
                  onChange={e => setShuffleQuestions(e.target.checked)} />
                <span className="text-dark font-bold">{t('quizShuffleQuestions')}</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" className="w-4 h-4 accent-pri" checked={shuffleAnswers}
                  onChange={e => setShuffleAnswers(e.target.checked)} />
                <span className="text-dark font-bold">{t('quizShuffleAnswers')}</span>
              </label>
            </div>
          </div>

          {/* النشر */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[
              { v: 'published', icon: 'fa-rocket', label: t('quizPublishNow'), active: 'bg-em2-50 border-em2 text-em2-dark' },
              { v: 'draft', icon: 'fa-pencil', label: t('quizSaveAsDraft'), active: 'bg-acc-50 border-acc text-acc-dark' },
            ].map(opt => (
              <button key={opt.v} type="button"
                onClick={() => setStatus(opt.v)}
                className={`flex items-center justify-center gap-2 rounded-2xl border-2 py-3 font-extrabold text-sm transition-all ${status === opt.v ? opt.active : 'bg-white border-surface2 text-muted hover:border-pri'}`}>
                <i className={`fas ${opt.icon}`} />{opt.label}
              </button>
            ))}
          </div>

          <button onClick={handleCreate} disabled={busy || summary.total === 0 || poolOfSelection === 0} className="btn btn-pri w-full">
            {busy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-wand-magic-sparkles" />}
            {t('courseBankCreateBtn')}
          </button>
        </div>
      ) : (
        /* ─────────── تبويب البنك (الكل — إدارة للطاقم فقط) ─────────── */
        <div className="space-y-4">
          {/* إضافة بنك (طاقم) — أكثر من بنك لنفس المقرر */}
          {isStaff && (
            <div className="bg-pri-50 rounded-2xl p-4 border border-pri/20">
              <p className="font-extrabold text-pri text-sm mb-1">
                <i className="fab fa-google-drive me-2" />{t('bankAddTitle')}
              </p>
              <p className="text-xs text-muted mb-3">{t('bankSourceHint')}</p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2 mb-2">
                <input className="field-input md:col-span-1" placeholder={t('bankNameLabel')}
                  value={srcName} onChange={e => setSrcName(e.target.value)} />
                <div className="md:col-span-2 relative">
                  <i className="fas fa-link absolute top-1/2 -translate-y-1/2 start-3 text-muted text-sm" />
                  <input dir="ltr" className="field-input !ps-9" placeholder={t('bankSourceUrlPlaceholder')}
                    value={srcUrl} onChange={e => setSrcUrl(e.target.value)} />
                </div>
              </div>
              <div className="flex justify-end mb-3">
                <button onClick={handleLinkSource} disabled={srcBusy || !srcUrl.trim()} className="btn btn-pri btn-sm">
                  {srcBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-link" />}
                  {t('bankSourceLinkBtn')}
                </button>
              </div>
              <p className="text-[11px] text-muted -mt-2 mb-2">
                {t('bankSourceUrlHelp')}
                <button type="button" onClick={downloadImportTemplate} className="text-pri font-bold hover:underline ms-2">
                  <i className="fas fa-download me-1" />{t('quizDownloadTemplate')}
                </button>
              </p>

              {/* أو رفع الملف (يُخزَّن سحابياً) */}
              <div className="flex items-center gap-3 bg-white rounded-2xl border-2 border-dashed border-surface2 p-3">
                <div className="w-9 h-9 rounded-xl bg-em2-50 text-em2 flex items-center justify-center text-base shrink-0">
                  <i className={`fas ${file ? 'fa-file-excel' : 'fa-cloud-arrow-up'}`} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-dark text-xs truncate">{file ? file.name : t('bankSourcePickFile')}</p>
                  <p className="text-[11px] text-muted mt-0.5">xlsx / xls / csv — {t('bankSourceUploadNote')}</p>
                </div>
                <span className="btn btn-ghost btn-sm shrink-0"><i className="fas fa-folder-open" />{t('chooseFile')}</span>
                <input type="file" accept=".xlsx,.xls,.csv" className="hidden"
                  onChange={e => setFile(e.target.files?.[0] || null)} />
                <button onClick={handleUploadSource} disabled={srcBusy || !file} className="btn btn-pri btn-sm shrink-0">
                  {srcBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-cloud-arrow-up" />}
                  {t('bankSourceUploadBtn')}
                </button>
              </div>
            </div>
          )}

          {/* عدادات عامة */}
          <div className="flex items-center justify-between flex-wrap gap-2 px-1">
            <p className="font-extrabold text-dark text-sm">
              <i className="fas fa-layer-group me-2 text-acc" />
              {lang === 'ar' ? `البنوك: ${banks.length} — الأسئلة: ${summary.total}` : `Banks: ${banks.length} — Questions: ${summary.total}`}
            </p>
            {isStaff && summary.total > 0 && (
              <div className="flex gap-2">
                <button onClick={() => handleRefreshSource('')} disabled={srcBusy} className="btn btn-ghost btn-sm">
                  <i className={`fas fa-arrows-rotate ${srcBusy ? 'fa-spin' : ''}`} />{lang === 'ar' ? 'تحديث كل البنوك' : 'Refresh all banks'}
                </button>
                <button onClick={() => { setQOpen(v => !v); if (!qOpen) loadQuestions(effectiveCourseId, 1, qChapter, qSearch, qBank); }} className="btn btn-ghost btn-sm">
                  <i className={`fas ${qOpen ? 'fa-eye-slash' : 'fa-eye'}`} />{t('bankPreviewBtn')}
                </button>
              </div>
            )}
          </div>

          {/* قائمة البنوك */}
          {banks.length === 0 ? (
            <div className="card-flat p-10 text-center text-muted">
              <i className="fas fa-database text-5xl mb-3 text-surface2" />
              <p className="text-lg font-bold text-dark">{isStaff
                ? (lang === 'ar' ? 'لا يوجد بنك أسئلة مرتبط بهذا المقرر بعد' : 'No question bank linked to this course yet')
                : (lang === 'ar' ? 'لا توجد بنوك أسئلة ظاهرة لك حالياً' : 'No question banks are visible to you right now')}</p>
              <p className="text-sm mt-2">{isStaff
                ? (lang === 'ar' ? 'أضف بنكاً برابط Drive أو برفع ملف — ويمكن إضافة أكثر من بنك لنفس المقرر.' : 'Add a bank via a Drive link or file upload — you can add multiple banks per course.')
                : (lang === 'ar' ? 'تظهر بنوك المقرر هنا عندما يفعّلها لك المعلم/الإدارة (تشكبوكس «ظاهر للطالب» بمدة أيام أو ساعات).' : 'Course banks appear here once the teacher/admin enables them for you (the "visible to students" checkbox with a days/hours window).')}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {banks.map(b => {
                const d = accessDraft[b.key] || emptyAccessDraft;
                const accessOn = !!b.studentVisible && !!b.visibleUntil && new Date(b.visibleUntil) > new Date();
                return (
                <div key={b.key} className={`card p-4 ${b.status !== 'ready' ? 'border border-rose2/40' : ''}`}>
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${b.kind === 'drive' ? 'bg-em2-50 text-em2' : 'bg-acc-50 text-acc'}`}>
                        <i className={`${kindIcon(b.kind)} text-lg`} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="font-extrabold text-dark text-sm truncate">
                          {b.name || b.fileName || t('bankSourceUntitled')}
                          <span className="ms-2 text-[10px] font-black text-muted bg-surface2 rounded-lg px-2 py-0.5">{kindLabel(b.kind)}</span>
                          {b.status !== 'ready' && <span className="ms-2 text-[10px] font-black text-rose2 bg-rose2-50 rounded-lg px-2 py-0.5">{t('bankSourceErrorState')}</span>}
                          {/* v93 — حالة ظهور البنك للطالب */}
                          {isStaff && (accessOn ? (
                            <span className="ms-2 text-[10px] font-black text-em2 bg-em2-50 rounded-lg px-2 py-0.5">
                              <i className="fas fa-eye me-1 text-[9px]" />{lang === 'ar' ? 'ظاهر للطالب' : 'visible to students'}
                              {remainingLabel(b.visibleUntil) && ` — ${remainingLabel(b.visibleUntil)}`}
                            </span>
                          ) : (
                            <span className="ms-2 text-[10px] font-black text-muted bg-white border border-surface2 rounded-lg px-2 py-0.5">
                              <i className="fas fa-eye-slash me-1 text-[9px]" />{lang === 'ar' ? 'غير ظاهر للطالب' : 'hidden from students'}
                            </span>
                          ))}
                          {!isStaff && b.visibleUntil && (
                            <span className="ms-2 text-[10px] font-black text-em2 bg-em2-50 rounded-lg px-2 py-0.5">
                              <i className="fas fa-hourglass-half me-1 text-[9px]" />{remainingLabel(b.visibleUntil)}
                            </span>
                          )}
                        </p>
                        {/* رابط البنك — للطاقم دائماً؛ وللطالب فقط مع صلاحية «السماح بالتحميل»
                            (الحرس خادمي: الخادم لا يرسل الرابط للطالب بلا الصلاحية — v93) */}
                        {b.originalUrl && (
                          <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                            <a href={b.originalUrl} target="_blank" rel="noreferrer" dir="ltr"
                              className="inline-flex items-center gap-1.5 text-xs font-bold text-pri hover:underline max-w-full truncate"
                              title={isStaff ? t('bankCopyLink') : t('bankDownloadPerm')}>
                              <i className="fas fa-arrow-up-right-from-square text-[10px]" />
                              <span className="truncate max-w-[320px] sm:max-w-[420px]">{b.originalUrl}</span>
                            </a>
                            <button onClick={() => handleCopyLink(b.originalUrl)} className="btn btn-ghost btn-sm !p-1.5 !px-2 text-[11px]" title={t('bankCopyLink')}>
                              <i className="fas fa-copy" />{t('bankCopyLink')}
                            </button>
                            {!isStaff && (
                              <span className="text-[10px] font-black text-em2 bg-em2-50 rounded-lg px-2 py-0.5">
                                <i className="fas fa-download me-1 text-[9px]" />{t('bankDownloadPerm')}
                              </span>
                            )}
                          </div>
                        )}
                        <p className="text-[11px] text-muted mt-1.5">
                          {t('bankSourceUpdated')}: {b.updatedAt ? new Date(b.updatedAt).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB') : '—'}
                          {' · '}<span className="font-black text-pri">{b.total} {lang === 'ar' ? 'سؤالاً' : 'questions'}</span>
                          {b.lastError && <span className="block text-rose2 mt-0.5">{b.lastError}</span>}
                        </p>
                        {(b.chapters || []).length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {b.chapters.slice(0, 12).map(c => (
                              <span key={c.chapter || '_none'} className="inline-flex items-center gap-1 bg-white border border-surface2 rounded-lg px-2 py-0.5 text-[11px]">
                                <i className="fas fa-bookmark text-acc text-[9px]" />
                                <span className="font-bold text-dark">{c.chapter || t('courseBankNoChapter')}</span>
                                <span className="bg-pri-50 text-pri text-[10px] font-black rounded px-1">{c.count}</span>
                              </span>
                            ))}
                            {b.chapters.length > 12 && <span className="text-[11px] text-muted self-center">+{b.chapters.length - 12}</span>}
                          </div>
                        )}
                      </div>
                    </div>
                    {/* أزرار البطاقة: للطاقم الإدارة — وللطالب «فتح البنك» (v93) */}
                    {isStaff ? (
                      <div className="flex gap-2 shrink-0 items-start">
                        <button onClick={() => handleRefreshSource(b.key)} disabled={srcBusy} className="btn btn-ghost btn-sm" title={t('bankSourceRefreshHint')}>
                          <i className={`fas fa-arrows-rotate ${srcBusy ? 'fa-spin' : ''}`} />{t('bankSourceRefresh')}
                        </button>
                        {delConfirmKey === b.key ? (
                          <>
                            <button onClick={() => handleDeleteBank(b.key)} disabled={srcBusy} className="btn btn-danger btn-sm">{t('yes')}</button>
                            <button onClick={() => setDelConfirmKey('')} className="btn btn-ghost btn-sm">{t('no')}</button>
                          </>
                        ) : (
                          <button onClick={() => setDelConfirmKey(b.key)} className="btn btn-ghost btn-sm text-rose2" title={t('bankDelete')}>
                            <i className="fas fa-trash" />{t('bankDelete')}
                          </button>
                        )}
                      </div>
                    ) : (
                      <button onClick={() => toggleStudentBank(b)} className={`btn btn-sm shrink-0 ${openBankKey === b.key ? 'btn-pri' : 'btn-ghost border border-surface2'}`} title={t('bankOpenStudent')}>
                        <i className={`fas ${openBankKey === b.key ? 'fa-eye-slash' : 'fa-folder-open'}`} />
                        {openBankKey === b.key ? t('bankClose') : t('bankOpenStudent')}
                      </button>
                    )}
                  </div>

                  {/* v93 — لوحة صلاحيات الطالب (طاقم: تشكبوكسات + مدة الظهور) */}
                  {isStaff && (
                    <div className="mt-3 rounded-xl border border-surface2 bg-surface2/30 p-3">
                      <p className="text-xs font-extrabold text-dark mb-2 flex items-center flex-wrap gap-2">
                        <span><i className="fas fa-user-graduate me-1.5 text-pri" />{t('bankAccessTitle')}</span>
                        {accessOn ? (
                          <span className="text-[10px] font-black text-em2 bg-em2-50 rounded-lg px-2 py-0.5">
                            {t('bankAccessUntil')} {new Date(b.visibleUntil).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB')} — {remainingLabel(b.visibleUntil)}
                          </span>
                        ) : (
                          <span className="text-[10px] font-black text-muted bg-white border border-surface2 rounded-lg px-2 py-0.5">{t('bankAccessHidden')}</span>
                        )}
                      </p>
                      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input type="checkbox" className="w-4 h-4 accent-pri" checked={d.studentVisible}
                            onChange={e => patchAccessDraft(b.key, { studentVisible: e.target.checked })} />
                          <span className="text-dark font-bold">{t('bankAccessVisible')}</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input type="checkbox" className="w-4 h-4 accent-pri" checked={d.allowCopy}
                            onChange={e => patchAccessDraft(b.key, { allowCopy: e.target.checked })} />
                          <span className="text-dark font-bold">{t('bankAccessCopy')}</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input type="checkbox" className="w-4 h-4 accent-pri" checked={d.allowDownload}
                            onChange={e => patchAccessDraft(b.key, { allowDownload: e.target.checked })} />
                          <span className="text-dark font-bold">{t('bankAccessDownload')}</span>
                        </label>
                      </div>
                      {d.studentVisible && (
                        <div className="flex items-end gap-2 mt-2 flex-wrap">
                          <div className="field-group !mb-0">
                            <label className="field-label !text-[11px]">{t('bankAccessDuration')}</label>
                            <input type="number" min={1} className="field-input !w-24 !py-1.5" value={d.amount}
                              onChange={e => patchAccessDraft(b.key, { amount: e.target.value })} />
                          </div>
                          <select className="field-input !w-auto !py-1.5 text-xs" value={d.unit}
                            onChange={e => patchAccessDraft(b.key, { unit: e.target.value })}>
                            <option value="hours">{t('bankAccessHours')}</option>
                            <option value="days">{t('bankAccessDays')}</option>
                          </select>
                          <span className="text-[11px] text-muted pb-2">{t('bankAccessDurationHint')}</span>
                        </div>
                      )}
                      <div className="flex items-center gap-3 mt-2 flex-wrap">
                        <button onClick={() => handleSaveAccess(b.key)} disabled={accessBusyKey === b.key} className="btn btn-pri btn-sm">
                          {accessBusyKey === b.key ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-floppy-disk" />}
                          {t('bankAccessSave')}
                        </button>
                        <span className="text-[11px] text-muted">{t('bankAccessHint')}</span>
                      </div>
                    </div>
                  )}

                  {/* v93 — «فتح البنك» للطالب: أسئلة البنك الظاهر داخل الشاشة
                      (نص السؤال فقط بلا خيارات ولا إجابات — النسخ بحسب صلاحية البنك) */}
                  {!isStaff && openBankKey === b.key && (
                    <div className="mt-3 border-t border-surface2 pt-3">
                      <p className="text-xs font-extrabold text-dark mb-2 flex items-center flex-wrap gap-2">
                        <span><i className="fas fa-rectangle-list me-1.5 text-pri" />{t('bankOpenTitle')}</span>
                        <span className="text-xs text-muted font-bold">{stuQ.filtered} {lang === 'ar' ? 'سؤالاً' : 'questions'}</span>
                        <span className={`text-[10px] font-black rounded-lg px-2 py-0.5 ${b.canCopy ? 'text-em2 bg-em2-50' : 'text-muted bg-white border border-surface2'}`}>
                          <i className={`fas ${b.canCopy ? 'fa-copy' : 'fa-lock'} me-1 text-[9px]`} />
                          {b.canCopy ? t('bankCopyEnabled') : t('bankCopyDisabled')}
                        </span>
                      </p>
                      {stuQ.loading ? (
                        <div className="text-center py-4"><i className="fas fa-spinner fa-spin text-pri" /></div>
                      ) : stuQ.questions.length === 0 ? (
                        <p className="text-muted text-xs text-center py-4">{t('bankPreviewEmpty')}</p>
                      ) : (
                        <div className="space-y-2">
                          {stuQ.questions.map(q => (
                            <div key={`${q.bank}::${q.id}`} className={`flex items-start gap-2 bg-white border border-surface2 rounded-xl px-3 py-2 ${b.canCopy ? '' : 'select-none'}`}>
                              <span className="text-[10px] font-black text-pri bg-pri-50 rounded-lg px-1.5 py-0.5 shrink-0 mt-0.5">{q.chapter || t('courseBankNoChapter')}</span>
                              <div className="flex-1 min-w-0">
                                <p className="text-xs text-dark">{q.text?.ar || q.text?.en}</p>
                                <p className="text-[10px] text-muted mt-0.5">{q.type}</p>
                              </div>
                              {b.canCopy && (
                                <button onClick={() => handleCopyQuestion(q)} className="btn btn-ghost btn-sm !p-1.5 !px-2 text-[11px] shrink-0" title={t('bankCopyQ')}>
                                  <i className="fas fa-copy" />{t('bankCopyQ')}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {/* ترقيم الصفحات */}
                      <div className="flex items-center justify-between mt-3">
                        <p className="text-[11px] text-muted">{t('bankPreviewCount')}: {stuQ.filtered}</p>
                        <div className="flex gap-2 items-center">
                          <button onClick={() => loadStudentBankQ(b.key, Math.max(1, stuQ.page - 1))}
                            disabled={stuQ.page <= 1 || stuQ.loading} className="btn btn-ghost btn-sm"><i className="fas fa-chevron-right" /></button>
                          <span className="text-xs font-black text-dark">{stuQ.page}</span>
                          <button onClick={() => loadStudentBankQ(b.key, stuQ.page + 1)}
                            disabled={stuQ.loading || stuQ.page * stuQ.pageSize >= stuQ.filtered} className="btn btn-ghost btn-sm"><i className="fas fa-chevron-left" /></button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          )}

          {/* ملاحظة للطالب (v93 — صلاحيات النسخ/التحميل والمدة) */}
          {!isStaff && banks.length > 0 && (
            <p className="text-[11px] text-muted bg-surface rounded-2xl px-4 py-3 border border-surface2">
              <i className="fas fa-circle-info text-pri me-1.5" />
              {lang === 'ar'
                ? 'البنوك الظاهرة لك هنا يفعّلها المعلم/الإدارة بمدة أيام أو ساعات — «فتح البنك» يعرض أسئلة البنك داخل المنصة، والنسخ والتحميل متاحان فقط إذا فُعّلا لكل بنك.'
                : 'The banks visible here are enabled for you by the teacher/admin for a days/hours window — "Open bank" lists its questions in the platform, while copy and download work only if enabled per bank.'}
            </p>
          )}

          {/* مستعرض الأسئلة (طاقم): حذف سؤال + الأسئلة المحذوفة */}
          {isStaff && qOpen && (
            <div className="bg-surface rounded-2xl p-4 border border-surface2">
              <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
                <p className="font-extrabold text-dark text-sm">
                  <i className="fas fa-rectangle-list me-2 text-pri" />{t('bankPreviewBtn')}
                  <span className="ms-2 text-xs text-muted font-bold">{qData.filtered} {lang === 'ar' ? 'سؤالاً' : 'questions'}</span>
                </p>
                <button onClick={() => { setDelOpen(v => !v); if (!delOpen) loadDeleted(effectiveCourseId); }} className="btn btn-ghost btn-sm text-rose2">
                  <i className="fas fa-trash-can" />{t('bankDeletedQ')}
                  {delItems.length > 0 && <span className="ms-1 bg-rose2-50 text-rose2 rounded-lg px-1.5 text-[10px] font-black">{delItems.length}</span>}
                </button>
              </div>

              {/* فلاتر: بنك + شابتر + بحث */}
              <div className="flex gap-2 flex-wrap mb-3">
                <select className="field-input !w-auto text-xs" value={qBank}
                  onChange={e => { setQBank(e.target.value); setQPage(1); loadQuestions(effectiveCourseId, 1, qChapter, qSearch, e.target.value); }}>
                  <option value="">{lang === 'ar' ? 'كل البنوك' : 'All banks'}</option>
                  {banks.map(b => <option key={b.key} value={b.key}>{b.name || b.fileName || b.key}</option>)}
                </select>
                <select className="field-input !w-auto text-xs" value={qChapter}
                  onChange={e => { setQChapter(e.target.value); setQPage(1); loadQuestions(effectiveCourseId, 1, e.target.value, qSearch, qBank); }}>
                  <option value="">{t('courseBankAllChapters')}</option>
                  {summary.chapters.map(c => (
                    <option key={c.chapter || '_none'} value={c.chapter || ''}>{c.chapter || t('courseBankNoChapter')} ({c.count})</option>
                  ))}
                </select>
                <input className="field-input !w-44 text-xs" placeholder={t('bankPreviewSearch')} value={qSearch}
                  onChange={e => setQSearch(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { setQPage(1); loadQuestions(effectiveCourseId, 1, qChapter, qSearch, qBank); } }} />
                <button onClick={() => { setQPage(1); loadQuestions(effectiveCourseId, 1, qChapter, qSearch, qBank); }} className="btn btn-ghost btn-sm">
                  <i className="fas fa-search" />
                </button>
              </div>

              {qBusy ? (
                <div className="text-center py-4"><i className="fas fa-spinner fa-spin text-pri" /></div>
              ) : qData.questions.length === 0 ? (
                <p className="text-muted text-xs text-center py-4">{t('bankPreviewEmpty')}</p>
              ) : (
                <div className="space-y-2">
                  {qData.questions.map(q => (
                    <div key={`${q.bank}::${q.id}`} className="flex items-start gap-2 bg-white border border-surface2 rounded-xl px-3 py-2">
                      <span className="text-[10px] font-black text-pri bg-pri-50 rounded-lg px-1.5 py-0.5 shrink-0 mt-0.5">{q.chapter || t('courseBankNoChapter')}</span>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-dark line-clamp-2">{q.text?.ar || q.text?.en}</p>
                        <p className="text-[10px] text-muted mt-0.5">
                          {q.type}{q.bankName ? ` · ${q.bankName}` : ''}
                        </p>
                      </div>
                      <button onClick={() => handleDeleteQuestion(q)} className="btn btn-danger btn-sm !p-1.5 shrink-0" title={t('bankDeleteQ')}>
                        <i className="fas fa-trash text-xs" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* ترقيم الصفحات */}
              <div className="flex items-center justify-between mt-3">
                <p className="text-[11px] text-muted">{t('bankPreviewCount')}: {qData.filtered}</p>
                <div className="flex gap-2 items-center">
                  <button onClick={() => { const p = Math.max(1, qPage - 1); setQPage(p); loadQuestions(effectiveCourseId, p, qChapter, qSearch, qBank); }}
                    disabled={qPage <= 1 || qBusy} className="btn btn-ghost btn-sm"><i className="fas fa-chevron-right" /></button>
                  <span className="text-xs font-black text-dark">{qPage}</span>
                  <button onClick={() => { const p = qPage + 1; setQPage(p); loadQuestions(effectiveCourseId, p, qChapter, qSearch, qBank); }}
                    disabled={qBusy || qPage * qData.pageSize >= qData.filtered} className="btn btn-ghost btn-sm"><i className="fas fa-chevron-left" /></button>
                </div>
              </div>

              {/* الأسئلة المحذوفة + الاستعادة */}
              {delOpen && (
                <div className="mt-4 border-t border-surface2 pt-3">
                  <p className="text-xs font-extrabold text-rose2 mb-2">
                    <i className="fas fa-trash-can me-1.5" />{t('bankDeletedQ')}
                    <span className="ms-2 font-bold text-muted normal-case">{t('bankDeletedHint')}</span>
                  </p>
                  {delBusy ? (
                    <div className="text-center py-3"><i className="fas fa-spinner fa-spin text-rose2" /></div>
                  ) : delItems.length === 0 ? (
                    <p className="text-muted text-xs text-center py-3">{t('bankNoDeleted')}</p>
                  ) : (
                    <div className="space-y-2">
                      {delItems.map(it => (
                        <div key={it.id} className="flex items-start gap-2 bg-white border border-rose2/30 rounded-xl px-3 py-2">
                          <span className="text-[10px] font-black text-pri bg-pri-50 rounded-lg px-1.5 py-0.5 shrink-0 mt-0.5">{it.chapter || t('courseBankNoChapter')}</span>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs text-dark line-clamp-2">{it.text?.ar || it.text?.en || (lang === 'ar' ? '— غير موجودة في الملف الحالي —' : '— not in the current file —')}</p>
                            <p className="text-[10px] text-muted mt-0.5">
                              {it.type ? `${it.type} · ` : ''}{lang === 'ar' ? 'البنك' : 'Bank'}: {banks.find(b => b.key === it.key)?.name || it.key}
                              {it.createdAt ? ` · ${new Date(it.createdAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB')}` : ''}
                            </p>
                          </div>
                          <button onClick={() => handleRestoreQuestion(it)} className="btn btn-ghost btn-sm !py-1 text-[11px] text-em2 shrink-0" title={t('bankRestoreQ')}>
                            <i className="fas fa-rotate-left" />{t('bankRestoreQ')}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
