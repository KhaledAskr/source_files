import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
import Modal from '../../components/Modal';
import InputField from '../../components/InputField';
import TextAreaField from '../../components/TextAreaField';
// b13 — المعاينة الجانبية (Sidebar) لكل أنواع الملفات — تشمل بطاقة b12 الداخلية
import PreviewSidebar from '../../components/PreviewSidebar';
// b14 — أدوات ملفات الترجمة العربية (SRT/VTT → WebVTT)
import { readSubtitleFile, isSubtitleFileName } from '../../utils/subtitles';
// b19 — منشئ اختبارات الدروس + شاشة النتائج
import TestBuilder from './TestBuilder';
// b21 — نافذة رفع اختبار من ملف (نموذج)
import QuizImportModal from './QuizImportModal';
import TestResults from './TestResults';
// v23 — كشف درجات المقرر (قائمة الطلاب + تسجيل النتائج + أكسل + تقرير PDF)
import GradesRoster from './GradesRoster';
// v30 — عرض فيديو الدرس من رابطه الخارجي + نافذة إضافة مادة رابطية
import MediaEmbed from '../../components/MediaEmbed';
import LinkMaterialModal from './LinkMaterialModal';
// v50 — عرض المحتويات في كل الشاشات بطريقة العرض للطالب:
// عارض المقرر نفسه الذي يراه الطالب (شريط المناهج + لوحة العرض بالشريط المكتبي)
// يُدمج في شاشة الطاقم كوضع عرض افتراضي — وأدوات الإدارة تبقى بنقرة
import CourseViewer from '../student/CourseViewer';

// ---- File type → icon + color mapping ----
const CATEGORY_META = {
  pdf:        { icon: 'fa-file-pdf',       color: '#E11D48', bg: '#FFF1F2' },
  doc:        { icon: 'fa-file-word',      color: '#2563EB', bg: '#EFF6FF' },
  spreadsheet:{ icon: 'fa-file-excel',     color: '#00A291', bg: '#E6FAF6' },
  slides:     { icon: 'fa-file-powerpoint',color: '#A18E06', bg: '#FCF9DE' },
  video:      { icon: 'fa-file-video',     color: '#1B39C9', bg: '#EEF0FD' },
  audio:      { icon: 'fa-file-audio',     color: '#1B39C9', bg: '#EEF1FB' },
  image:      { icon: 'fa-file-image',     color: '#DB2777', bg: '#FDF2F8' },
  other:      { icon: 'fa-file',           color: '#475569', bg: '#F1F5F9' },
};

const STATUS_META = {
  pending:  { labelKey: 'statusPending',  color: 'amber',  bg: 'bg-acc-50',  text: 'text-acc-dark',  dot: 'bg-acc' },
  approved: { labelKey: 'statusApproved', color: 'green',  bg: 'bg-em2-50', text: 'text-em2-dark', dot: 'bg-em2' },
  rejected: { labelKey: 'statusRejected', color: 'red',    bg: 'bg-rose-50',    text: 'text-rose-700',    dot: 'bg-rose-500' },
};

// b13 — المعاينة متاحة لكل الأنواع: القابلة للعرض تُعرض في الـ Sidebar
// (صورة/فيديو/صوت/PDF) والبقية تعرض لوحة بيانات + تحميل داخل الـ Sidebar نفسه

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0; let v = bytes;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export default function CourseContentManager({ course }) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const {
    getCourseLessons, addLesson, updateLesson, deleteLesson,
    uploadMaterial, deleteMaterial,
    getCourseMaterials, setMaterialDownload, setCourseDownloadPolicy,
    downloadMaterialFile, updateMaterialLinks, getMaterialFileUrl,
    setMaterialSubtitle, setMaterialDownloadAllowList, getCourseStudents,
    setMaterialDownloadMode,
    getCourseTests, deleteTest, updateTest,
    setCourseProtectContent, // v94 — قفل محتوى Drive بنسخ محمية
  } = useData();

  const [lessons, setLessons] = useState([]);
  const [generalMats, setGeneralMats] = useState([]);
  const [loading, setLoading] = useState(true);
  const [expandedLessonId, setExpandedLessonId] = useState(null);
  const [lessonModal, setLessonModal] = useState({ open: false, type: 'add', data: null });
  const [materialModal, setMaterialModal] = useState({ open: false, lessonId: null });
  const [delConfirm, setDelConfirm] = useState({ open: false, type: '', id: '', label: '', lessonId: '' });
  const [uploading, setUploading] = useState(false);
  // v4.6 — مودال تعديل ربط مادة قائمة بالدروس
  const [linkModal, setLinkModal] = useState({ open: false, material: null, lessonIds: [] });
  // b8 — فشل تحميل قائمة المواد يظهر للمستخدم بلافتة (لا قائمة فارغة صامتة توحي أن الرفع وهمي)
  // b9 — نخزن رمز الحالة (HTTP status) بدلاً true لنعرضه في اللافتة للتشخيص الفوري
  const [matsError, setMatsError] = useState(false);
  // b8/b13 — المعاينة الجانبية: نحتفظ بالمادة المطلوبة فقط
  // وجلب المحتوى (موقّع سحابي/blob/محجوب) يتولاه مكوّن PreviewSidebar داخلياً
  const [previewMaterial, setPreviewMaterial] = useState(null);

  // b14 — ترجمة الفيديو: ملف اختياري في مودال الرفع + مودال إرفاق/تعديل للمادة القائمة
  const [uploadSub, setUploadSub] = useState({ vtt: null, name: '' });
  const [subModal, setSubModal] = useState({ open: false, material: null, vtt: null, name: '' });
  const [subBusy, setSubBusy] = useState(false);

  // b17 — انشغال زر تحكم التحميل أثناء حفظ الوضع (تثبيت الواجهة أثناء النداء)
  const [dlBusyId, setDlBusyId] = useState(null);

  // v94 — قفل محتوى Drive بنسخ محمية: حالة التشكبوكس + الانشغال أثناء الحفظ
  // حالة محلية من course.protectContent (الخادم هو المرجع — يحدّثها الحفظ)
  const [protectOn, setProtectOn] = useState(!!course?.protectContent);
  const [protectBusy, setProtectBusy] = useState(false);

  // b16 — استثناءات غلق التحميل: مودال تشيكبوكس الطلاب المسموح لهم بالتحميل
  // رغم canDownload=false — ids محلية حتى «حفظ» ثم PATCH واحد للخادم
  const [excModal, setExcModal] = useState({ open: false, material: null, ids: [], students: [], loading: false, query: '' });
  const [excBusy, setExcBusy] = useState(false);

  // b19 — اختبارات الدروس: قائمة الاختبارات + حالة المنشئ/النتائج
  const [quizzes, setQuizzes] = useState([]);
  // v41 — فشل جلب اختبارات الدروس ليس صامتاً (كان يُخفي الاختبارات بلا أي دليل)
  const [quizzesError, setQuizzesError] = useState(null);
  const [quizBuilder, setQuizBuilder] = useState(null); // { testId?, lessonId, lessonTitle }
  const [quizResultsId, setQuizResultsId] = useState(null);
  // b21 — نافذة رفع اختبار من ملف لدرس محدد
  const [quizImport, setQuizImport] = useState({ open: false, lessonId: '', lessonTitle: '' });
  // v30 — نافذة إضافة مادة رابطية خارجية (Drive/YouTube/…) لدرس محدد أو عامة
  const [linkMatModal, setLinkMatModal] = useState({ open: false, lessonId: null });
  // v23 — وضع عرض شاشة المقرر: المحتوى أو الطلاب والدرجات
  // v50 — وضع ثالث «عرض الطالب» وهو الافتراضي: نفس طريقة العرض التي يراها الطالب
  const [viewMode, setViewMode] = useState('student');

  // ---- Lesson form state ----
  // v33 — chapter: الشابتر الذي يغطيه الدرس (يطابق category في بنك المقرر — أساس الاختيار الآلي)
  const emptyLF = { titleAr: '', titleEn: '', contentAr: '', contentEn: '', videoUrl: '', duration: 0, chapter: '' };
  const [lForm, setLForm] = useState({ ...emptyLF });

  // ---- Material form state ----
  // files: array of File objects (multi-file upload supported)
  // lessonIds: الدروس التي تغطيها المادة — إلزامي (درس واحد على الأقل) — v4.6
  const emptyMF = { titleAr: '', titleEn: '', descAr: '', descEn: '', files: [], lessonIds: [] };
  const [mForm, setMForm] = useState({ ...emptyMF });

  const refresh = useCallback(async () => {
    if (!course?.id) return;
    setLoading(true);
    try {
      let matsFailed = false;
      const [data, gmats] = await Promise.all([
        getCourseLessons(course.id),
        // DEPLOY FIX: فشل قسم المواد لا يمنع عرض الدروس — قائمة فارغة مؤقتاً
        // b8: لكنه لم يعد صامتاً — يفعّل لافتة «إعادة المحاولة» بدل قائمة فارغة توحي بفقدان الملفات
        getCourseMaterials(course.id).catch((e) => {
          matsFailed = e?.response?.status || 'network';
          console.warn('Course materials load failed:', e?.response?.status || e?.message);
          return [];
        }),
      ]);
      setMatsError(matsFailed);
      setLessons(data);
      setGeneralMats(gmats);
      if (data.length > 0 && !expandedLessonId) {
        setExpandedLessonId(data[0].id);
      }
      // b19 — اختبارات الدروس (للعرض في لوحة كل درس) + v41 — فشل غير صامت
      // v42 — الاحتفاظ بكل الاختبارات (حتى غير المرتبطة بدرس) — تُعرض في لوحة
      // «اختبارات غير مرتبطة بدرس» مع ربط فوري بدل إخفائها من الشاشة كلياً
      try {
        const tests = await getCourseTests(course.id);
        setQuizzes(tests || []);
        setQuizzesError(null);
      } catch (e) {
        setQuizzes([]);
        setQuizzesError(e?.response?.status || 'network');
      }
    } catch (err) {
      console.error('Failed to load lessons:', err);
      show(t('error'), 'error');
    } finally {
      setLoading(false);
    }
  }, [course?.id, getCourseLessons, getCourseMaterials, getCourseTests, show, t, expandedLessonId]);

  useEffect(() => { refresh(); }, [refresh]);

  // ---- b19 — إدارة اختبارات الدرس ----
  const quizzesOf = (lessonId) => quizzes.filter(q => q.lessonId === lessonId);
  // v42 — اختبارات بلا ربط درس (منشأة من شاشة الاختبارات) — تُعرض دائماً في
  // لوحة أعلى قائمة الدروس مع ربط فوري بدرس — لا يبقى أي اختبار مخفياً
  const unlinkedQuizzes = quizzes.filter(q => !q.lessonId);
  const [linkSel, setLinkSel] = useState({}); // { quizId: lessonId } — اختيار صف الربط
  const handleLinkQuiz = async (quiz) => {
    const lessonId = linkSel[quiz.id];
    if (!lessonId) return;
    try {
      await updateTest(quiz.id, { lessonId });
      const les = lessons.find(l => l.id === lessonId);
      show(lang === 'ar'
        ? `تم الربط بدرس «${les?.title?.ar || ''}» — الاختبار الآن تحت الدرس في محتويات المقرر`
        : `Linked to "${les?.title?.en || les?.title?.ar || ''}" — the quiz now appears under the lesson`, 'success');
      setLinkSel((p) => ({ ...p, [quiz.id]: '' }));
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };
  const openQuizBuilder = (lessonId, lessonTitle, testId = null) => {
    // v42 — فتح من لوحة الاختبارات غير المرتبطة: lessonId قد يكون null (القائمة تظهر في المنشئ)
    if (lessonId) setExpandedLessonId(lessonId);
    setQuizBuilder({ testId, lessonId: lessonId || null, lessonTitle });
  };
  const handleDeleteQuiz = async (quiz) => {
    try {
      await deleteTest(quiz.id);
      show(t('success'), 'success');
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // v39 — نشر سريع لاختبار الدرس المسودة بلا فتح المنشئ (يظهر للطالب فوراً)
  const handlePublishQuiz = async (quiz) => {
    try {
      await updateTest(quiz.id, { status: 'published' });
      show(lang === 'ar' ? 'تم نشر الاختبار — صار ظاهراً للطلاب' : 'Quiz published — visible to students now', 'success');
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // ---- Lesson handlers ----
  const openAddLesson = () => {
    setLForm({ ...emptyLF });
    setLessonModal({ open: true, type: 'add', data: null });
  };

  const openEditLesson = (lesson) => {
    setLForm({
      titleAr: lesson.title?.ar || '',
      titleEn: lesson.title?.en || '',
      contentAr: lesson.content?.ar || '',
      contentEn: lesson.content?.en || '',
      videoUrl: lesson.videoUrl || '',
      duration: lesson.duration || 0,
      chapter: lesson.chapter || '',
    });
    setLessonModal({ open: true, type: 'edit', data: lesson });
  };

  const handleSaveLesson = async () => {
    if (!lForm.titleAr) { show(t('fieldRequired'), 'error'); return; }
    try {
      const payload = {
        titleAr: lForm.titleAr,
        titleEn: lForm.titleEn || null,
        contentAr: lForm.contentAr || null,
        contentEn: lForm.contentEn || null,
        videoUrl: lForm.videoUrl || null,
        duration: parseInt(lForm.duration, 10) || 0,
        // v33 — الشابتر (نص حر — يُطابق قيم عمود category في بنك المقرر)
        chapter: lForm.chapter || '',
      };
      if (lessonModal.type === 'add') {
        await addLesson(course.id, payload);
        show(t('lessonCreated'));
      } else {
        await updateLesson(course.id, lessonModal.data.id, payload);
        show(t('lessonUpdated'));
      }
      setLessonModal({ open: false, type: 'add', data: null });
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleDeleteLesson = async () => {
    try {
      await deleteLesson(course.id, delConfirm.id);
      show(t('lessonDeleted'));
      setDelConfirm({ open: false, type: '', id: '', label: '', lessonId: '' });
      if (expandedLessonId === delConfirm.id) setExpandedLessonId(null);
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // ---- Material handlers ----
  // v4.6 — الفتح من زر درس محدد يسبق اختيار ذلك الدرس؛ من قسم المواد غير
  // المرتبطة يفتح بلا تحديد ويجب على المستخدم اختيار درس واحد على الأقل
  const openUploadMaterial = (lessonId) => {
    setMForm({ ...emptyMF, lessonIds: lessonId ? [lessonId] : [] });
    setUploadSub({ vtt: null, name: '' }); // b14 — نظّف الترجمة السابقة
    setMaterialModal({ open: true, lessonId });
  };

  const toggleMFormLesson = (id) => {
    setMForm(p => ({
      ...p,
      lessonIds: p.lessonIds.includes(id)
        ? p.lessonIds.filter(x => x !== id)
        : [...p.lessonIds, id],
    }));
  };

  // b8 — إدراج فوري للمواد المرفوعة في القوائم المحلية: إثبات مرئي لحظي أن الرفع حقيقي
  // (الخادم يعيد المادة كاملة في استجابة 201 — لا داعي لانتظار إعادة الجلب لرؤيتها)
  const coveredIdsOf = (m) =>
    (Array.isArray(m.lessonIds) && m.lessonIds.length ? m.lessonIds : (m.lessonId ? [m.lessonId] : []));

  const insertMaterialsLocally = (mats) => {
    if (!Array.isArray(mats) || mats.length === 0) return;
    setLessons(prev => prev.map(l => {
      const mine = mats.filter(m => coveredIdsOf(m).includes(l.id));
      if (mine.length === 0) return l;
      const existing = new Set((l.materials || []).map(x => x.id));
      const fresh = mine.filter(m => !existing.has(m.id));
      if (fresh.length === 0) return l;
      return { ...l, materials: [...(l.materials || []), ...fresh], materialsCount: (l.materialsCount || 0) + fresh.length };
    }));
    const unlinked = mats.filter(m => coveredIdsOf(m).length === 0);
    if (unlinked.length > 0) setGeneralMats(prev => [...unlinked, ...prev]);
  };

  const handleUploadMaterial = async () => {
    if (!mForm.files || mForm.files.length === 0) {
      show(t('chooseFile'), 'error');
      return;
    }
    // v4.6 — قاعدة إلزامية: المادة تغطي درساً واحداً على الأقل
    if (!mForm.lessonIds || mForm.lessonIds.length === 0) {
      show(t('lessonRequired'), 'error');
      return;
    }
    setUploading(true);
    const ok = [];
    const failed = [];
    const uploadedMats = [];
    for (let i = 0; i < mForm.files.length; i++) {
      const f = mForm.files[i];
      // For single-file uploads, use the title the user typed (if any).
      // For multi-file uploads, fall back to the file name as the Arabic title.
      const isFirst = i === 0;
      try {
        const mat = await uploadMaterial(course.id, mForm.lessonIds, f, {
          titleAr: mForm.titleAr && isFirst ? mForm.titleAr : (f.name || ''),
          titleEn: mForm.titleEn && isFirst ? mForm.titleEn : '',
          descAr: mForm.descAr && isFirst ? mForm.descAr : '',
          descEn: mForm.descEn && isFirst ? mForm.descEn : '',
          // b14 — الترجمة تُرفق مع أول ملف فقط (الفيديو الذي اختاره المستخدم)
          ...(isFirst && uploadSub.vtt ? { subtitleVtt: uploadSub.vtt } : {}),
        });
        ok.push(f.name);
        if (mat) uploadedMats.push(mat);
      } catch (err) {
        failed.push({ name: f.name, err });
      }
    }
    if (ok.length > 0) {
      // b8 — الملف يظهر في مكانه فوراً + رسالة النجاح توضح أين وجده
      insertMaterialsLocally(uploadedMats);
      const firstMat = uploadedMats[0];
      const where = firstMat?.lessons?.length
        ? (lang === 'ar'
          ? ` — تجدها تحت: ${firstMat.lessons.map(l => l.title?.ar || '').filter(Boolean).join('، ')}`
          : ` — listed under: ${firstMat.lessons.map(l => l.title?.en || l.title?.ar || '').filter(Boolean).join(', ')}`)
        : '';
      show(
        (lang === 'ar' ? `تم رفع ${ok.length} ملف بنجاح` : `${ok.length} file(s) uploaded successfully`) +
        (failed.length > 0 ? (lang === 'ar' ? ` — فشل ${failed.length}` : ` — ${failed.length} failed`) : '') +
        where,
        failed.length > 0 ? 'error' : 'success'
      );
    } else if (failed.length > 0) {
      show(failed[0].err?.response?.data?.error || t('error'), 'error');
    }
    if (failed.length === 0) {
      setMaterialModal({ open: false, lessonId: null });
    }
    setUploading(false);
    if (ok.length > 0) {
      // b8 — افتح الدرس المستهدف مباشرة ليرى الطاقم الملف في مكانه
      const targetLesson = mForm.lessonIds?.[0];
      if (targetLesson) setExpandedLessonId(targetLesson);
      refresh();
    }
  };

  // v4.6 — حفظ تعديل ربط مادة قائمة بالدروس
  const handleSaveLinks = async () => {
    if (!linkModal.material) return;
    if (linkModal.lessonIds.length === 0) {
      show(t('lessonRequired'), 'error');
      return;
    }
    try {
      await updateMaterialLinks(course.id, linkModal.material.id, linkModal.lessonIds);
      show(t('linksUpdated'));
      setLinkModal({ open: false, material: null, lessonIds: [] });
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleDeleteMaterial = async () => {
    try {
      await deleteMaterial(course.id, delConfirm.id);
      show(t('materialDeleted'));
      setDelConfirm({ open: false, type: '', id: '', label: '', lessonId: '' });
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // ---- صلاحيات التحميل (v4.5) ----
  // b17 — حالة التحميل الثلاثية للمادة تُشتق من بيانات الخادم نفسها:
  //   'all'      → canDownload=true (الجميع)
  //   'selected' → canDownload=false + downloadAllowList غير فارغة (طلاب محددون)
  //   'closed'   → canDownload=false + لا قائمة (مغلق عن الجميع)
  const downloadModeOf = (m) => {
    if (m.canDownload) return 'all';
    return (Array.isArray(m.downloadAllowList) && m.downloadAllowList.length > 0) ? 'selected' : 'closed';
  };

  // b17 — تطبيق الوضع في نداء PATCH واحد على الخادم (الفرض خادمي دائماً):
  // all → فتح للجميع | closed → غلق عن الجميع ومسح القائمة | selected → فتح مودال التشيكبوكس
  const handleDownloadMode = async (material, mode) => {
    if (mode === 'selected') { openExceptions(material); return; }
    setDlBusyId(material.id);
    try {
      const hadList = (Array.isArray(material.downloadAllowList) && material.downloadAllowList.length > 0);
      await setMaterialDownloadMode(course.id, material.id, mode);
      if (mode === 'closed' && hadList) {
        show(lang === 'ar' ? 'تم غلق التحميل عن الجميع ومسح قائمة الطلاب المسموح لهم' : 'Download closed for everyone and the allow-list was cleared');
      }
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
    setDlBusyId(null);
  };

  const handleBulkPolicy = async (canDownload) => {
    try {
      const r = await setCourseDownloadPolicy(course.id, canDownload);
      show(lang === 'ar' ? `تم تحديث ${r.updated} مادة` : `Updated ${r.updated} material(s)`);
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // v94 — تشكبوكس «قفل محتوى Drive بنسخ محمية» على مستوى المقرر:
  // المواد الرابطية (Drive/PDF مباشر) تُسلَّم للطالب نسخة محمية عبر الخادم
  // داخل عارض المنصة — بلا رابط خام وبلا تحميل/نسخ. الطاقم يتجاوز دائماً.
  const handleToggleProtect = async (checked) => {
    setProtectBusy(true);
    try {
      await setCourseProtectContent(course.id, checked);
      setProtectOn(checked);
      show(
        checked
          ? (lang === 'ar'
            ? 'تم قفل المحتوى — مواد الروابط الخارجية تُعرض للطالب نسخة محمية بلا تحميل ولا رابط'
            : 'Content locked — external-link materials are served to students as protected copies (no download, no raw link)')
          : (lang === 'ar'
            ? 'تم فتح المحتوى — مواد الروابط الخارجية تعود لعرضها العادي'
            : 'Content unlocked — external-link materials are back to normal viewing'),
        'success'
      );
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
    setProtectBusy(false);
  };

  // ---- b16 — استثناءات غلق التحميل (تشيكبوكس الطلاب) ----
  // فتح المودال: يحمّل طلاب المقرر (GET /courses/:id/students) ويعيد ضبط الاختيار
  // على القائمة المخزنة للمادة
  const openExceptions = async (m) => {
    setExcModal({ open: true, material: m, ids: Array.isArray(m.downloadAllowList) ? [...m.downloadAllowList] : [], students: [], loading: true, query: '' });
    try {
      const students = await getCourseStudents(course.id);
      setExcModal(p => ({ ...p, students, loading: false }));
    } catch (err) {
      setExcModal(p => ({ ...p, students: [], loading: false }));
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const toggleExcStudent = (id) => {
    setExcModal(p => ({
      ...p,
      ids: p.ids.includes(id) ? p.ids.filter(x => x !== id) : [...p.ids, id],
    }));
  };

  const saveExceptions = async () => {
    const m = excModal.material;
    if (!m) return;
    setExcBusy(true);
    try {
      // b17 — حفظ القائمة يغلق التحميل في نفس النداء (PATCH واحد):
      // مغلق للجميع إلا الطلاب المحددين بتشيكبوكس — حتى لو كانت المادة مفتوحة قبلها
      await setMaterialDownloadMode(course.id, m.id, 'selected', excModal.ids);
      show(t('exceptionsSaved'));
      setExcModal({ open: false, material: null, ids: [], students: [], loading: false, query: '' });
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
    setExcBusy(false);
  };

  // ---- b14 — ترجمة الفيديو (إرفاق/استبدال/إزالة لمادة قائمة) ----
  // تصلح للفيدوهات المرفوعة سابقاً قبل b14 — بلا حاجة لإعادة رفع الملف
  const handleSaveSubtitle = async () => {
    const m = subModal.material;
    if (!m) return;
    if (!subModal.vtt) {
      show(t('subtitleInvalid'), 'error');
      return;
    }
    setSubBusy(true);
    try {
      await setMaterialSubtitle(course.id, m.id, subModal.vtt);
      show(t('subtitleSaved'));
      setSubModal({ open: false, material: null, vtt: null, name: '' });
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('subtitleInvalid'), 'error');
    }
    setSubBusy(false);
  };

  const handleRemoveSubtitle = async () => {
    const m = subModal.material;
    if (!m) return;
    setSubBusy(true);
    try {
      await setMaterialSubtitle(course.id, m.id, null);
      show(t('subtitleRemoved'));
      setSubModal({ open: false, material: null, vtt: null, name: '' });
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
    setSubBusy(false);
  };

  // اختيار ملف ترجمة (يُحوّل SRT→VTT فوراً في المتصفح)
  const pickSubtitleFile = async (file, target) => {
    if (!file) return;
    try {
      const vtt = await readSubtitleFile(file);
      if (target === 'upload') setUploadSub({ vtt, name: file.name });
      else setSubModal(p => ({ ...p, vtt, name: file.name }));
    } catch (e) {
      const key = e?.message === 'too-large' ? 'subtitleInvalid' : 'subtitleInvalid';
      show(t(key), 'error');
    }
  };

  const toggleLesson = (id) => {
    setExpandedLessonId(prev => prev === id ? null : id);
  };

  // ---- تحميل مصادق — b11: السحابي يفتح برابط موقّع مباشرة (بلا XHR عابر
  // للنطاق — المتصفح كان يحجبه مع withCredentials فينهار بـ Network Error)
  // والمضمّن/المحلي يكمل مسار blob المصادق. الفشل → fallback آمن للمسار القديم.
  const handleDownload = async (m) => {
    try {
      const meta = await getMaterialFileUrl(course.id, m, true).catch(() => null);
      if (meta?.mode === 'blocked') {
        // b12 — قيد Cloudinary/فشل تسليم: رسالة واضحة بدل فتح تبويب 401
        show(lang === 'ar' ? (meta.message || t('cloudDeliveryGeneric')) : (meta.messageEn || meta.message || t('cloudDeliveryGeneric')), 'error');
        return;
      }
      if (meta?.mode === 'cloud' && meta.url) {
        window.open(meta.url, '_blank');
        return;
      }
      await downloadMaterialFile(course.id, m);
    } catch (err) {
      // b10 — err.message: رسالة الخادم الحقيقية مفكوكة من blob (DataContext)
      show(err.response?.data?.error || err.message || t('error'), 'error');
    }
  };

  // b8/b13 — فتح المعاينة الجانبية: فورية — الجلب والعرض في PreviewSidebar
  const openPreview = (m) => setPreviewMaterial(m);

  // ---- بطاقة المادة (مشتركة بين الدروس والمواد غير المرتبطة) — تتضمن مفتاح التحميل v4.5 ----
  // v4.6 — تعرض شريحات الدروس التي تغطيها المادة + زر تعديل الربط
  const renderMaterialCard = (m) => {
    const cat = CATEGORY_META[m.category] || CATEGORY_META.other;
    const st = STATUS_META[m.status] || STATUS_META.approved;
    const linkedLessons = Array.isArray(m.lessons) && m.lessons.length > 0
      ? m.lessons
      : (m.lessonTitle ? [{ id: m.lessonId, title: m.lessonTitle }] : []);
    const lessonNumById = new Map(lessons.map((l, i) => [l.id, i + 1]));
    return (
      <div key={m.id} className="bg-white rounded-2xl p-4 border border-surface2 hover:border-pri/30 transition-all">
        <div className="flex items-start gap-3">
          <div className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0" style={{ background: cat.bg, color: cat.color }}>
            <i className={`fas ${cat.icon} text-xl`} />
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-bold text-dark text-sm truncate">
              {m.title?.[lang] || m.originalName}
            </p>
            <p className="text-xs text-muted truncate mt-0.5">{m.originalName}</p>
            <div className="flex items-center gap-3 text-xs text-muted mt-2">
              <span>{m.isLink ? (<span className="text-pri font-bold"><i className="fas fa-link me-1" />{t('externalLinkBadge')}</span>) : formatBytes(m.sizeBytes)}</span>
              <span className={`px-2 py-0.5 rounded-full ${st.bg} ${st.text} font-bold flex items-center gap-1`}>
                <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                {t(st.labelKey)}
              </span>
              {/* b14 — شارة «مترجم» للفيديو الذي له ترجمة عربية */}
              {m.hasSubtitle && (
                <span className="px-2 py-0.5 rounded-full bg-vio-50 text-vio font-bold flex items-center gap-1">
                  <i className="fas fa-closed-captioning" />{t('subtitleBadge')}
                </span>
              )}
            </div>
            {/* الدروس المغطاة (v4.6) — رقم الدرس + عنوانه */}
            {linkedLessons.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {linkedLessons.map(ls => (
                  <span key={ls.id} className="px-2 py-0.5 rounded-full bg-pri-50 text-pri text-[11px] font-bold max-w-full truncate">
                    <i className="fas fa-bookmark me-1" />
                    {t('lessonShort')} {lessonNumById.get(ls.id) || ''}{ls.title ? ` — ${ls.title?.[lang] || ls.title?.ar || ''}` : ''}
                  </span>
                ))}
              </div>
            ) : (
              <span className="inline-block px-2 py-0.5 rounded-full bg-acc-50 text-acc-dark text-[11px] font-bold mt-2">
                <i className="fas fa-link-slash me-1" />{t('unlinkedBadge')}
              </span>
            )}
            {m.reviewNote && m.status === 'rejected' && (
              <p className="text-xs text-rose-600 mt-1">
                <i className="fas fa-comment-dots me-1" />{m.reviewNote}
              </p>
            )}
            {/* b10 — الملفات ذات المسار المحلي القديم مفقودة على الاستضافة السحابية */}
            {m.storage === 'local' && (
              <p className="text-xs text-rose2 mt-1 font-bold">
                <i className="fas fa-triangle-exclamation me-1" />{t('materialMissingWarn')}
              </p>
            )}
          </div>
        </div>
        {/* b17 — تحكم التحميل الثلاثي: ظاهر دائماً على كل مادة بلا خطوة خفية —
            الجميع / مغلق عن الجميع / طلاب محددون (تشيكبوكس) */}
        <div className="mt-3">
          <div className="grid grid-cols-3 gap-1.5" role="group" aria-label={t('dlModeLabel')}>
            <button
              onClick={() => handleDownloadMode(m, 'all')}
              disabled={dlBusyId === m.id}
              title={t('dlModeAllTitle')}
              className={`px-1 py-1.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all border ${downloadModeOf(m) === 'all' ? 'bg-em2 text-white border-em2 shadow-sm' : 'bg-white text-muted border-surface2 hover:border-em2-light hover:text-em2-dark'}`}
            >
              <i className="fas fa-lock-open" />
              <span className="truncate">{t('dlModeAll')}</span>
            </button>
            <button
              onClick={() => handleDownloadMode(m, 'closed')}
              disabled={dlBusyId === m.id}
              title={t('dlModeClosedTitle')}
              className={`px-1 py-1.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all border ${downloadModeOf(m) === 'closed' ? 'bg-rose-600 text-white border-rose-600 shadow-sm' : 'bg-white text-muted border-surface2 hover:border-rose-400 hover:text-rose2'}`}
            >
              <i className="fas fa-lock" />
              <span className="truncate">{t('dlModeClosed')}</span>
            </button>
            <button
              onClick={() => handleDownloadMode(m, 'selected')}
              disabled={dlBusyId === m.id}
              title={t('dlModeSelectedTitle')}
              className={`px-1 py-1.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all border ${downloadModeOf(m) === 'selected' ? 'bg-acc text-white border-acc shadow-sm' : 'bg-white text-muted border-surface2 hover:border-acc-light hover:text-acc-dark'}`}
            >
              <i className="fas fa-user-check" />
              <span className="truncate">
                {t('dlModeSelected')}{(m.downloadAllowList?.length || 0) > 0 ? ` (${m.downloadAllowList.length})` : ''}
              </span>
            </button>
          </div>
          {/* سطر الحالة: يزيل أي لبس عن من يستطيع التحميل الآن */}
          <p className="text-[11px] mt-1.5 flex items-center gap-1.5 text-muted">
            <i className={`fas ${downloadModeOf(m) === 'all' ? 'fa-lock-open text-em2' : downloadModeOf(m) === 'closed' ? 'fa-lock text-rose2' : 'fa-user-check text-acc-dark'}`} />
            {downloadModeOf(m) === 'all'
              ? t('dlStatusAll')
              : downloadModeOf(m) === 'closed'
                ? t('dlStatusClosed')
                : (lang === 'ar'
                    ? `التحميل مغلق إلا عن ${m.downloadAllowList.length} طالب محدد (من قائمة الاستثناءات)`
                    : `Closed except ${m.downloadAllowList.length} selected student(s)`)}
          </p>
        </div>
        <div className="flex gap-2 mt-3 pt-3 border-t border-surface2">
          {/* b8 — زر معاينة حقيقي: يفتح الملف فعلياً من الخادم (إثبات مرئي أن الرفع حقيقي) */}
          <button onClick={() => openPreview(m)} className="btn btn-ghost btn-sm flex-1" title={t('preview')}>
            <i className="fas fa-eye" />{t('preview')}
          </button>
          <button onClick={() => handleDownload(m)} className="btn btn-ghost btn-sm flex-1">
            <i className="fas fa-download" />{t('downloadFile')}
          </button>
          {/* b14 — إرفاق/تعديل الترجمة العربية للفيديو */}
          {(m.category === 'video' || m.mimeType?.startsWith('video/')) && (
            <button
              onClick={() => setSubModal({ open: true, material: m, vtt: null, name: '' })}
              className={`btn btn-ghost btn-sm ${m.hasSubtitle ? 'text-pri' : ''}`}
              title={t('subtitleAttachTitle')}
            >
              <i className="fas fa-closed-captioning" />
            </button>
          )}
          <button
            onClick={() => setLinkModal({ open: true, material: m, lessonIds: (m.lessonIds && m.lessonIds.length ? m.lessonIds : (m.lessonId ? [m.lessonId] : [])) })}
            className="btn btn-ghost btn-sm"
            title={t('editLinking')}
          >
            <i className="fas fa-link" />
          </button>
          <button
            onClick={() => setDelConfirm({ open: true, type: 'material', id: m.id, label: m.title?.[lang] || m.originalName, lessonId: m.lessonId || '' })}
            className="btn btn-ghost btn-sm text-rose2 hover:bg-rose-50"
          >
            <i className="fas fa-trash" />
          </button>
        </div>
      </div>
    );
  };

  // ---- شرائح اختيار الدروس (مشتركة بين مودال الرفع ومودال تعديل الربط) — v4.6 ----
  const renderLessonChips = (selected, onToggle) => (
    <div className="flex flex-wrap gap-2">
      {lessons.length === 0 && (
        <p className="text-xs text-muted">{t('noLessons')}</p>
      )}
      {lessons.map((lesson, idx) => {
        const on = selected.includes(lesson.id);
        const label = lang === 'ar' ? lesson.title?.ar : (lesson.title?.en || lesson.title?.ar);
        return (
          <button
            key={lesson.id}
            type="button"
            onClick={() => onToggle(lesson.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-all max-w-full truncate ${on
              ? 'bg-pri text-white border-pri shadow-sm'
              : 'bg-white text-muted border-surface2 hover:border-pri/50 hover:text-pri'}`}
          >
            <i className={`${on ? 'fas fa-check-circle' : 'far fa-circle'} me-1.5`} />
            {t('lessonShort')} {idx + 1} — {label}
          </button>
        );
      })}
    </div>
  );

  // ---- Render ----
  // b19 — منشئ اختبار الدرس يغطي شاشة المحتوى كلياً (نمط TestsManager)
  if (quizBuilder) {
    return (
      <TestBuilder
        courseId={course.id}
        testId={quizBuilder.testId}
        lessonId={quizBuilder.lessonId}
        lessonTitle={quizBuilder.lessonTitle}
        onDone={() => { setQuizBuilder(null); refresh(); }}
      />
    );
  }

  // b19 — نتائج اختبار درس
  if (quizResultsId) {
    return (
      <TestResults
        testId={quizResultsId}
        onDone={() => { setQuizResultsId(null); refresh(); }}
      />
    );
  }

  return (
    <div className="anim-fade">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-xl font-extrabold text-dark mb-1">
            <i className="fas fa-folder-open text-pri me-2" />
            {t('courseContent')}
          </h2>
          <p className="text-muted text-sm">
            {lang === 'ar' ? course.title?.ar : (course.title?.en || course.title?.ar)}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {/* v23 — مبدّل عرض شاشة المقرر — v50: ثلاثي (عرض الطالب افتراضياً / المحتوى / الطلاب والدرجات):
              عرض الطالب = نفس طريقة العرض التي يراها الطالب في كل الشاشات (بلاغ v50) */}
          <div className="flex rounded-xl border border-surface2 overflow-hidden bg-white flex-wrap">
            <button
              onClick={() => setViewMode('student')}
              className={`px-4 py-2 text-sm font-extrabold flex items-center gap-2 transition-colors ${viewMode === 'student' ? 'text-white' : 'text-muted hover:text-dark'}`}
              style={viewMode === 'student' ? { background: '#00036B' } : {}}
            >
              <i className="fas fa-user-graduate" />{t('studentView')}
            </button>
            <button
              onClick={() => setViewMode('content')}
              className={`px-4 py-2 text-sm font-extrabold flex items-center gap-2 transition-colors ${viewMode === 'content' ? 'text-white' : 'text-muted hover:text-dark'}`}
              style={viewMode === 'content' ? { background: '#00036B' } : {}}
            >
              <i className="fas fa-folder-tree" />{t('courseContent')}
            </button>
            <button
              onClick={() => setViewMode('grades')}
              className={`px-4 py-2 text-sm font-extrabold flex items-center gap-2 transition-colors ${viewMode === 'grades' ? 'text-white' : 'text-muted hover:text-dark'}`}
              style={viewMode === 'grades' ? { background: '#00036B' } : {}}
            >
              <i className="fas fa-clipboard-check" />{lang === 'ar' ? 'الطلاب والدرجات' : 'Students & Grades'}
            </button>
          </div>
          {viewMode === 'content' && (
            <button onClick={openAddLesson} className="btn btn-pri">
              <i className="fas fa-plus" />{t('addLesson')}
            </button>
          )}
        </div>
      </div>

      {/* v50 — وضع «عرض الطالب» (الافتراضي): عارض المقرر نفسه الذي يراه الطالب —
          شريط مناهج + لوحة عرض بالشريط المكتبي الداخلي — بلا أدوات إدارة؛
          زر الرجوع مخفي لأن الشاشة الأم (المالك/الأدمن/المعلم) لها زرها أعلى */}
      {viewMode === 'student' && (
        <CourseViewer course={course} hideBack onBack={() => setViewMode('content')} />
      )}

      {/* v23 — وضع «الطلاب والدرجات»: كشف النتائج يطغى على كتل المحتوى (المودالات تبقى مركّبة لكل الوضعين) */}
      {viewMode === 'grades' ? (
        <GradesRoster course={course} />
      ) : viewMode === 'content' ? (
      <>
      {course.teachers?.length > 1 && (
        <div className="card-flat p-4 mb-5 flex items-center flex-wrap gap-2">
          <span className="text-sm font-bold text-muted"><i className="fas fa-chalkboard-user me-2 text-pri" />{t('teachingTeam')}:</span>
          {course.teachers.map(u => (
            <span key={u.id} className="px-3 py-1 rounded-full text-xs font-bold" style={{ background: `${u.color || '#1B39C9'}1A`, color: u.color || '#1B39C9' }}>
              {u.name?.[lang] || u.name?.ar}
            </span>
          ))}
        </div>
      )}

      {/* b8 — لافتة فشل تحميل قائمة المواد: القائمة الفارغة قد تعني فشل جلب وليس عدم وجود ملفات */}
      {matsError && (
        <div className="card-flat p-4 mb-5 flex items-center justify-between gap-3 flex-wrap" style={{ border: '1px solid #F5EA0E', background: '#FCF9DE' }}>
          <p className="text-sm font-bold" style={{ color: '#6E5F04' }}>
            <i className="fas fa-triangle-exclamation me-2" />
            {lang === 'ar'
              ? `تعذر تحميل قائمة المواد من الخادم${matsError ? ` (رمز الخطأ: ${matsError})` : ''} — الملفات المرفوعة سابقاً محفوظة. إن تكرر الخطأ افتح /api/health وانظر materialsError.`
              : `The materials list failed to load from the server${matsError ? ` (error code: ${matsError})` : ''} — previously uploaded files are safe. If this persists, open /api/health and check materialsError.`}
          </p>
          <button onClick={refresh} className="btn btn-ghost btn-sm shrink-0">
            <i className="fas fa-rotate-right" />{lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      )}

      {/* مفاتيح التحميل الجملية (v4.5) — تطبيق سريع على كل المواد؛ التحكم التفصيلي لكل مادة في بطاقتها */}
      <div className="card-flat p-4 mb-5 flex items-center flex-wrap gap-3">
        <span className="text-sm font-bold text-dark"><i className="fas fa-download me-2 text-pri" />{lang === 'ar' ? 'صلاحية تحميل الطلاب — تطبيق على كل المواد:' : 'Student download permission — apply to all materials:'}</span>
        <button onClick={() => handleBulkPolicy(true)} className="btn btn-ghost btn-sm">
          <i className="fas fa-lock-open text-em2" />{t('allowAllDownloads')}
        </button>
        <button onClick={() => handleBulkPolicy(false)} className="btn btn-ghost btn-sm">
          <i className="fas fa-lock text-rose2" />{t('blockAllDownloads')}
        </button>
      </div>

      {/* v94 — قفل محتوى Drive بنسخ محمية (تشكبوكس على مستوى المقرر): المحتوى
          الرابطي يُعرض للطالب داخل المنصة فقط — بلا رابط خام وبلا تحميل ولا نسخ */}
      <div className="card-flat p-4 mb-5">
        <label className="flex items-start gap-3 cursor-pointer" style={{ opacity: protectBusy ? 0.6 : 1 }}>
          <input
            type="checkbox"
            checked={protectOn}
            disabled={protectBusy}
            onChange={(e) => handleToggleProtect(e.target.checked)}
            className="w-5 h-5 mt-0.5 shrink-0"
          />
          <div>
            <p className="font-bold text-dark text-sm">
              <i className="fas fa-shield-halved text-pri me-2" />
              {lang === 'ar' ? 'قفل محتوى Drive بنسخ محمية' : 'Lock Drive content with protected copies'}
              {protectOn && (
                <span className="ms-2 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-em2-50 text-em2 border border-em2/40 align-middle">
                  <i className="fas fa-lock me-1" />{lang === 'ar' ? 'مقفل' : 'Locked'}
                </span>
              )}
            </p>
            <p className="text-xs text-muted mt-1">
              {lang === 'ar'
                ? 'مواد الروابط الخارجية (Google Drive وملفات PDF المباشرة) تُعرض للطالب داخل المنصة فقط كنسخة محمية عبر الخادم — بلا رابط خارجي خام، وبلا تحميل، وبلا نسخ أو قائمة يمنى. أنت (الطاقم) ترى الروابط كما هي دائماً.'
                : 'External-link materials (Google Drive and direct PDFs) are served to students as protected copies through the server inside the platform viewer — no raw external link, no download, no copy or right-click. Staff always see the links as they are.'}
            </p>
          </div>
        </label>
      </div>

      {/* المواد غير المرتبطة بأي درس (v4.6 — أرشيف/دروس محذوفة) */}
      <div className="card overflow-hidden mb-6">
        <div className="flex items-center justify-between p-5">
          <div>
            <h3 className="font-extrabold text-dark text-[16px]">
              <i className="fas fa-box-open text-acc me-2" />{t('generalMaterials')}
            </h3>
            <p className="text-xs text-muted mt-1">
              ({generalMats.length}) — {lang === 'ar' ? 'استخدم تعديل الربط لربطها بدرس' : 'use Edit Linking to attach them to a lesson'}
            </p>
          </div>
          <button onClick={() => openUploadMaterial(null)} className="btn btn-acc btn-sm">
            <i className="fas fa-upload" />{t('addMaterial')}
          </button>
          {/* v30 — إضافة مادة برابط خارجي من قسم المواد غير المرتبطة */}
          <button onClick={() => setLinkMatModal({ open: true, lessonId: null })} className="btn btn-ghost btn-sm border border-surface2">
            <i className="fas fa-link text-pri" />{t('addLinkMaterial')}
          </button>
        </div>
        {generalMats.length > 0 && (
          <div className="border-t border-surface2 bg-surface/30 p-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {generalMats.map(m => renderMaterialCard(m))}
            </div>
          </div>
        )}
      </div>

      {/* v41 — فشل جلب اختبارات الدروس ليس صامتاً: لافتة إعادة محاولة — كان الفشل
          يُفرّغ قوائم الاختبارات تحت الدروس بلا أي دليل يوضح السبب */}
      {quizzesError && (
        <div className="card p-4 mb-4 border-2 flex items-center justify-between gap-3" style={{ borderColor: 'rgba(200,120,0,.45)', background: 'rgba(255,180,60,.08)' }}>
          <p className="text-sm font-bold text-dark">
            <i className="fas fa-triangle-exclamation me-2" style={{ color: '#c87800' }} />
            {lang === 'ar'
              ? `تعذّر جلب اختبارات الدروس (${quizzesError}) — قد تظهر لوحات الدروس بلا اختبارات خطأً.`
              : `Failed to load lesson quizzes (${quizzesError}) — lesson panels may wrongly show no quizzes.`}
          </p>
          <button onClick={refresh} className="btn btn-sm shrink-0 text-white" style={{ background: '#c87800' }}>
            <i className="fas fa-rotate-right" />{lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      )}

      {/* v42 — اختبارات بلا ربط درس — لوحة دائمة أعلى قائمة الدروس:
          الاختبار المنشأ من شاشة الاختبارات لا يحمل lessonId فلا يمكن أن يظهر
          تحت أي درس (هذا هو سبب «الاختبار لا يظهر في محتويات المقرر») —
          من هنا يُربط بدرسه بنقرة واحدة فينتقل تحت الدرس لدى المعلم والطالب */}
      {!quizzesError && unlinkedQuizzes.length > 0 && (
        <div className="card p-4 mb-4 border-2" style={{ borderColor: 'rgba(200,120,0,.45)', background: 'rgba(255,180,60,.08)' }}>
          <div className="flex items-center gap-2 mb-1">
            <i className="fas fa-link-slash" style={{ color: '#c87800' }} />
            <p className="text-sm font-extrabold text-dark">
              {t('unlinkedQuizzesTitle')} <span className="text-muted font-bold">({unlinkedQuizzes.length})</span>
            </p>
          </div>
          <p className="text-xs text-muted mb-3 leading-relaxed">{t('unlinkedQuizzesHint')}</p>
          <div className="space-y-2">
            {unlinkedQuizzes.map(qz => (
              <div key={qz.id} className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-white border border-surface2">
                <button
                  onClick={() => openQuizBuilder(null, '', qz.id)}
                  className="inline-flex items-center gap-2 text-sm font-bold text-dark hover:text-pri transition-colors min-w-0"
                  title={t('editQuiz')}
                >
                  <i className="fas fa-clipboard-question text-vio shrink-0" />
                  <span className="max-w-[240px] truncate">{qz.title?.[lang] || qz.title?.ar}</span>
                </button>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${qz.status === 'published' ? 'bg-em2-50 text-em2-dark' : qz.status === 'closed' ? 'bg-slate-100 text-slate-600' : 'bg-acc-50 text-acc-dark'}`}>
                  {qz.status === 'published' ? t('testStatusPublished') : qz.status === 'closed' ? t('testStatusClosed') : t('testStatusDraft')}
                </span>
                <span className="text-[11px] text-muted shrink-0"><i className="fas fa-circle-question me-1" />{qz.questionCount || 0}</span>
                <div className="flex items-center gap-2 ms-auto">
                  <select
                    className="field-input !w-auto !py-1.5 text-xs"
                    value={linkSel[qz.id] || ''}
                    onChange={e => setLinkSel(p => ({ ...p, [qz.id]: e.target.value }))}
                  >
                    <option value="">{t('quizChooseLesson')}</option>
                    {lessons.map(l => (
                      <option key={l.id} value={l.id}>{l.title?.[lang] || l.title?.ar}</option>
                    ))}
                  </select>
                  <button
                    onClick={() => handleLinkQuiz(qz)}
                    disabled={!linkSel[qz.id]}
                    className="btn btn-sm text-white disabled:opacity-50 shrink-0"
                    style={{ background: '#00036B' }}
                    title={t('quizLinkBtn')}
                  >
                    <i className="fas fa-link" />{t('quizLinkBtn')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Lessons list */}
      {loading ? (
        <div className="text-center py-16">
          <i className="fas fa-spinner fa-spin text-pri text-3xl" />
        </div>
      ) : lessons.length === 0 ? (
        <div className="card-flat p-12 text-center">
          <i className="fas fa-book text-5xl text-surface2 mb-4" />
          <p className="text-muted text-lg mb-4">{t('noLessons')}</p>
          <button onClick={openAddLesson} className="btn btn-pri">
            <i className="fas fa-plus" />{t('addLesson')}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {lessons.map((lesson, idx) => {
            const isExpanded = expandedLessonId === lesson.id;
            return (
              <div key={lesson.id} className="card overflow-hidden">
                {/* Lesson header (clickable) */}
                <div
                  className="flex items-center gap-4 p-5 cursor-pointer hover:bg-surface2/40 transition-colors"
                  onClick={() => toggleLesson(lesson.id)}
                >
                  <div className="w-12 h-12 rounded-2xl bg-pri-50 text-pri flex items-center justify-center font-black text-lg shrink-0">
                    {idx + 1}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="font-extrabold text-dark text-[16px] truncate">
                      {lang === 'ar' ? lesson.title?.ar : (lesson.title?.en || lesson.title?.ar)}
                    </h3>
                    <div className="flex items-center gap-4 text-xs text-muted mt-1">
                      {lesson.videoUrl && (
                        <span><i className="fas fa-play-circle me-1 text-acc" />{t('lessonVideoUrl')}</span>
                      )}
                      {lesson.duration > 0 && (
                        <span><i className="fas fa-clock me-1" />{lesson.duration} {lang === 'ar' ? 'دقيقة' : 'min'}</span>
                      )}
                      <span><i className="fas fa-paperclip me-1" />{lesson.materialsCount || 0} {t('materialsCount')}</span>
                      {/* v40 — عداد اختبارات الدرس ظاهر في رأس البطاقة حتى وهي مطوية */}
                      {quizzesOf(lesson.id).length > 0 && (
                        <span className="text-vio font-bold"><i className="fas fa-clipboard-question me-1" />{quizzesOf(lesson.id).length}</span>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); openEditLesson(lesson); }}
                    className="w-10 h-10 flex items-center justify-center rounded-xl hover:bg-surface2 text-muted hover:text-pri transition-colors"
                    title={t('editLesson')}
                  >
                    <i className="fas fa-pen" />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setDelConfirm({ open: true, type: 'lesson', id: lesson.id, label: lesson.title?.[lang] || lesson.title?.ar, lessonId: '' });
                    }}
                    className="w-10 h-10 flex items-center justify-center rounded-xl hover:bg-rose-50 text-muted hover:text-rose2 transition-colors"
                    title={t('delete')}
                  >
                    <i className="fas fa-trash" />
                  </button>
                  <i className={`fas fa-chevron-${isExpanded ? 'up' : 'down'} text-muted ms-2`} />
                </div>

                {/* v40 — شريط اختبارات الدرس ظاهر دائماً تحت رأس البطاقة حتى وهي مطوية:
                    كل اختبار زرّ يستخدمه المعلم مباشرة (تعديل/نتائج من اللوحة الموسعة) */}
                {!isExpanded && quizzesOf(lesson.id).length > 0 && (
                  <div className="border-t border-surface2 bg-vio-50/20 px-5 py-3">
                    <div className="flex flex-wrap gap-2">
                      {quizzesOf(lesson.id).map(qz => (
                        <button
                          key={qz.id}
                          onClick={() => openQuizBuilder(lesson.id, lesson.title?.[lang] || lesson.title?.ar, qz.id)}
                          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white border border-surface2 text-xs font-bold text-dark hover:border-pri/50 transition-colors max-w-full"
                          title={t('editQuiz')}
                        >
                          <i className="fas fa-clipboard-question text-vio shrink-0" />
                          <span className="max-w-[220px] truncate">{qz.title?.[lang] || qz.title?.ar}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${qz.status === 'published' ? 'bg-em2-50 text-em2-dark' : qz.status === 'closed' ? 'bg-slate-100 text-slate-600' : 'bg-acc-50 text-acc-dark'}`}>
                            {qz.status === 'published' ? t('testStatusPublished') : qz.status === 'closed' ? t('testStatusClosed') : t('testStatusDraft')}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Expanded content */}
                {isExpanded && (
                  <div className="border-t border-surface2 bg-surface/30 p-5 anim-fade">
                    {/* Lesson text content */}
                    {(lesson.content?.ar || lesson.content?.en) && (
                      <div className="mb-5 p-4 bg-white rounded-2xl border border-surface2">
                        <p className="text-dark text-sm whitespace-pre-wrap leading-relaxed">
                          {lang === 'ar' ? (lesson.content?.ar || '') : (lesson.content?.en || lesson.content?.ar || '')}
                        </p>
                      </div>
                    )}

                    {/* Embedded video — v30: يُعرض من رابطه الخارجي (Drive/YouTube/ملف مباشر) */}
                    {lesson.videoUrl && (
                      <div className="mb-5">
                        <MediaEmbed url={lesson.videoUrl} />
                      </div>
                    )}

                    {/* Materials list */}
                    <div className="flex items-center justify-between mb-3">
                      <h4 className="font-bold text-dark text-sm">
                        <i className="fas fa-paperclip me-2 text-pri" />{t('materialsList')}
                        <span className="text-muted font-normal me-2">({lesson.materials?.length || 0})</span>
                      </h4>
                      <div className="flex gap-2">
                        {/* b6 — زر تعديل بيانات الدرس (بما فيه العنوان) ظاهر بنص واضح —
                            كان أيقونة قلم صغيرة فقط فوق فاتها المستخدم */}
                        <button
                          onClick={() => openEditLesson(lesson)}
                          className="btn btn-ghost btn-sm"
                          title={t('editLesson')}
                        >
                          <i className="fas fa-pen" />{lang === 'ar' ? 'تعديل الدرس' : 'Edit lesson'}
                        </button>
                        <button
                          onClick={() => openUploadMaterial(lesson.id)}
                          className="btn btn-acc btn-sm"
                        >
                          <i className="fas fa-upload" />{t('addMaterial')}
                        </button>
                        {/* v30 — إضافة مادة برابط خارجي بلا رفع ملف */}
                        <button
                          onClick={() => setLinkMatModal({ open: true, lessonId: lesson.id })}
                          className="btn btn-ghost btn-sm border border-surface2"
                          title={t('addLinkMaterial')}
                        >
                          <i className="fas fa-link text-pri" />{t('addLinkMaterial')}
                        </button>
                      </div>
                    </div>

                    {!(lesson.materials || []).length ? (
                      <div className="text-center py-8 bg-white rounded-2xl border border-dashed border-surface2">
                        <i className="fas fa-file text-3xl text-surface2 mb-2" />
                        <p className="text-muted text-sm">{t('noData')}</p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {(lesson.materials || []).map(m => renderMaterialCard(m))}
                      </div>
                    )}

                    {/* b19 — اختبارات الدرس: قائمة + إضافة/تعديل/حذف/نتائج */}
                    <div className="mt-5">
                      <div className="flex items-center justify-between mb-3">
                        <h4 className="font-bold text-dark text-sm">
                          <i className="fas fa-clipboard-question me-2 text-vio" />{t('lessonQuizzes')}
                          <span className="text-muted font-normal me-2">({quizzesOf(lesson.id).length})</span>
                        </h4>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => setQuizImport({ open: true, lessonId: lesson.id, lessonTitle: lesson.title?.[lang] || lesson.title?.ar })}
                            className="btn btn-sm text-white"
                            style={{ background: '#00036B' }}
                            title={t('quizImportHint')}
                          >
                            <i className="fas fa-file-excel" />{t('quizImportShort')}
                          </button>
                          <button
                            onClick={() => openQuizBuilder(lesson.id, lesson.title?.[lang] || lesson.title?.ar, null)}
                            className="btn btn-sm text-white"
                            style={{ background: '#1B39C9' }}
                          >
                            <i className="fas fa-plus" />{t('addQuiz')}
                          </button>
                        </div>
                      </div>
                      {!quizzesOf(lesson.id).length ? (
                        <div className="text-center py-6 bg-white rounded-2xl border border-dashed border-surface2">
                          <i className="fas fa-clipboard-question text-3xl text-surface2 mb-2" />
                          <p className="text-muted text-sm">{t('quizNoQuizzes')}</p>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {quizzesOf(lesson.id).map(qz => (
                            <div key={qz.id} className="flex items-center gap-3 bg-white rounded-2xl border border-surface2 p-3">
                              <div className="w-10 h-10 rounded-xl bg-vio-50 text-vio flex items-center justify-center shrink-0">
                                <i className="fas fa-clipboard-question" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="font-extrabold text-dark text-sm truncate">{qz.title?.[lang] || qz.title?.ar}</p>
                                <p className="text-[11px] text-muted mt-0.5 flex items-center gap-2 flex-wrap">
                                  <span><i className="fas fa-list-ol me-1" />{qz.questionsCount ?? 0}</span>
                                  <span><i className="fas fa-users me-1" />{qz.attemptsCount ?? 0} {t('quizAttemptsBadge')}</span>
                                  <span className={`px-2 py-0.5 rounded-full font-bold ${qz.status === 'published' ? 'bg-em2-50 text-em2-dark' : qz.status === 'closed' ? 'bg-slate-100 text-slate-600' : 'bg-acc-50 text-acc-dark'}`}>
                                    {qz.status === 'published' ? t('testStatusPublished') : qz.status === 'closed' ? t('testStatusClosed') : t('testStatusDraft')}
                                  </span>
                                </p>
                              </div>
                              <button onClick={() => openQuizBuilder(lesson.id, lesson.title?.[lang] || lesson.title?.ar, qz.id)} className="btn btn-ghost btn-sm" title={t('editQuiz')}>
                                <i className="fas fa-pen" />{t('edit')}
                              </button>
                              {/* v39 — نشر سريع للمسودة: الاختبار لا يراه الطالب حتى ينشر */}
                              {qz.status === 'draft' && (
                                <button onClick={() => handlePublishQuiz(qz)} className="btn btn-em2 btn-sm" title={t('publishQuizHint')}>
                                  <i className="fas fa-paper-plane" />{t('publishQuizBtn')}
                                </button>
                              )}
                              <button onClick={() => setQuizResultsId(qz.id)} className="btn btn-ghost btn-sm" title={t('quizResultsShort')}>
                                <i className="fas fa-chart-bar" />{t('quizResultsShort')}
                              </button>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (window.confirm(t('confirmDel'))) handleDeleteQuiz(qz);
                                }}
                                className="w-9 h-9 flex items-center justify-center rounded-xl hover:bg-rose-50 text-muted hover:text-rose2 transition-colors"
                                title={t('delete')}
                              >
                                <i className="fas fa-trash" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      </>
      ) : null}

      {/* Add/Edit Lesson Modal */}
      <Modal
        isOpen={lessonModal.open}
        onClose={() => setLessonModal({ open: false, type: 'add', data: null })}
        title={lessonModal.type === 'add' ? t('addLesson') : t('editLesson')}
      >
        <div className="space-y-4">
          <InputField label={t('lessonTitleAr')} value={lForm.titleAr} onChange={v => setLForm(p => ({ ...p, titleAr: v }))} required />
          <InputField label={t('lessonTitleEn')} value={lForm.titleEn} onChange={v => setLForm(p => ({ ...p, titleEn: v }))} />
          <TextAreaField label={t('lessonContentAr')} value={lForm.contentAr} onChange={v => setLForm(p => ({ ...p, contentAr: v }))} />
          <TextAreaField label={t('lessonContentEn')} value={lForm.contentEn} onChange={v => setLForm(p => ({ ...p, contentEn: v }))} />
          <InputField label={t('lessonVideoUrl')} value={lForm.videoUrl} onChange={v => setLForm(p => ({ ...p, videoUrl: v }))} placeholder="https://..." />
          {/* v30 — تلميح: الرابط الخارجي يُعرض من مصدره بلا رفع أي ملف للخادم */}
          <p className="text-xs text-muted -mt-2 mb-1 flex items-start gap-2">
            <i className="fas fa-circle-info text-pri mt-0.5" />
            <span>{t('lessonVideoUrlHint')}</span>
          </p>
          <InputField label={t('lessonDuration')} type="number" value={lForm.duration} onChange={v => setLForm(p => ({ ...p, duration: v }))} />
          {/* v33 — الشابتر الذي يغطيه الدرس (أساس الاختيار الآلي لأسئلة اختباراته) */}
          <InputField label={lang === 'ar' ? 'الشابتر الذي يغطيه الدرس' : 'Chapter covered by this lesson'} value={lForm.chapter} onChange={v => setLForm(p => ({ ...p, chapter: v }))} placeholder="Chapter 1" />
          <p className="text-xs text-muted -mt-2 mb-1 flex items-start gap-2">
            <i className="fas fa-circle-info text-pri mt-0.5" />
            <span>{lang === 'ar'
              ? 'اكتب الشابتر كما هو في عمود category بملف بنك المقرر (مثال: Chapter 1) — وعند إنشاء اختبار لهذا الدرس يسحب البرنامج أسئلته من هذا الشابتر تلقائياً.'
              : 'Type the chapter exactly as in the category column of the course bank file (e.g. Chapter 1) — tests created for this lesson will auto-pick their questions from that chapter.'}</span>
          </p>
          <div className="flex gap-3 pt-4">
            <button onClick={() => setLessonModal({ open: false, type: 'add', data: null })} className="btn btn-ghost flex-1">{t('cancel')}</button>
            <button onClick={handleSaveLesson} className="btn btn-pri flex-1">{t('save')}</button>
          </div>
        </div>
      </Modal>

      {/* b21 — نافذة رفع اختبار من ملف (نموذج) لدرس هذا المقرر */}
      <QuizImportModal
        open={quizImport.open}
        onClose={() => setQuizImport({ open: false, lessonId: '', lessonTitle: '' })}
        courses={[course]}
        fixedCourseId={course?.id}
        fixedLessonId={quizImport.lessonId}
        onImported={() => refresh()}
      />

      {/* v30 — نافذة إضافة مادة رابطية خارجية (بلا رفع ملف — الرابط هو التخزين) */}
      <LinkMaterialModal
        open={linkMatModal.open}
        onClose={() => setLinkMatModal({ open: false, lessonId: null })}
        course={course}
        lessons={lessons}
        fixedLessonId={linkMatModal.lessonId}
        onSaved={(mat) => { if (mat) insertMaterialsLocally([mat]); }}
      />

      {/* Upload Material Modal */}
      <Modal
        isOpen={materialModal.open}
        onClose={() => !uploading && setMaterialModal({ open: false, lessonId: null })}
        title={t('addMaterial')}
        size="2xl"
      >
        <div className="space-y-4">
          <div className="field-group">
            <label className="field-label">
              {t('chooseFile')} <span className="text-rose2">*</span>
              <span className="text-xs text-muted font-normal ms-2">
                ({lang === 'ar' ? 'يمكنك رفع عدة ملفات دفعة واحدة' : 'multiple files supported'})
              </span>
            </label>
            {/* Large drop zone — click or drag files into it */}
            <div
              className="border-2 border-dashed border-pri/40 rounded-2xl p-8 text-center hover:border-pri hover:bg-pri-50/30 transition-all cursor-pointer"
              onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const dropped = Array.from(e.dataTransfer.files || []);
                if (dropped.length > 0) {
                  setMForm(p => ({ ...p, files: [...(p.files || []), ...dropped] }));
                }
              }}
              onClick={() => document.getElementById('material-file').click()}
            >
              <input
                type="file"
                id="material-file"
                onChange={e => {
                  const picked = Array.from(e.target.files || []);
                  setMForm(p => ({ ...p, files: [...(p.files || []), ...picked] }));
                  // Reset input value so user can re-pick same file again if needed
                  e.target.value = '';
                }}
                className="hidden"
                multiple
                accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.txt,.rtf,.odt,.mp4,.webm,.mov,.avi,.mkv,.mp3,.wav,.ogg,.jpg,.jpeg,.png,.gif,.webp,.zip"
              />
              <i className="fas fa-cloud-upload-alt text-5xl text-pri mb-3" />
              <p className="text-dark font-bold text-lg">
                {lang === 'ar' ? 'اضغط لاختيار ملفات أو اسحبها هنا' : 'Click to choose files or drag them here'}
              </p>
              <p className="text-xs text-muted mt-2">{t('fileTypes')}</p>
            </div>
            {/* Selected files list with remove buttons */}
            {mForm.files && mForm.files.length > 0 && (
              <div className="mt-3 space-y-2">
                {mForm.files.map((f, i) => {
                  const cat = CATEGORY_META[
                    /\.(pdf)$/i.test(f.name) ? 'pdf' :
                    /\.(docx?|odt|rtf)$/i.test(f.name) ? 'doc' :
                    /\.(xlsx?|csv)$/i.test(f.name) ? 'spreadsheet' :
                    /\.(pptx?)$/i.test(f.name) ? 'slides' :
                    /\.(mp4|webm|mov|avi|mkv)$/i.test(f.name) ? 'video' :
                    /\.(mp3|wav|ogg)$/i.test(f.name) ? 'audio' :
                    /\.(jpg|jpeg|png|gif|webp)$/i.test(f.name) ? 'image' :
                    'other'
                  ] || CATEGORY_META.other;
                  return (
                    <div key={i} className="flex items-center gap-3 bg-surface rounded-xl p-3 border border-surface2">
                      <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0" style={{ background: cat.bg, color: cat.color }}>
                        <i className={`fas ${cat.icon}`} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-bold text-dark truncate">{f.name}</p>
                        <p className="text-xs text-muted">{formatBytes(f.size)} · {f.type || '—'}</p>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMForm(p => ({ ...p, files: p.files.filter((_, idx) => idx !== i) }));
                        }}
                        className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-rose-50 text-muted hover:text-rose2 transition-colors"
                        title={t('delete') || 'Remove'}
                      >
                        <i className="fas fa-times" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* b14 — ترجمة عربية اختيارية عندما يكون أول ملف فيديو */}
            {mForm.files && mForm.files.length > 0 && /\.(mp4|webm|mov|avi|mkv)$/i.test(mForm.files[0].name || '') && (
              <div className="mt-3 rounded-2xl border border-vio-50 bg-vio-50/40 p-4">
                <label className="field-label mb-1 flex items-center gap-2">
                  <i className="fas fa-closed-captioning text-vio" />
                  {t('subtitleFile')}
                </label>
                <p className="text-xs text-muted mb-3">{t('subtitleHint')}</p>
                <div className="flex items-center gap-2">
                  <input
                    type="file"
                    id="material-subtitle"
                    onChange={e => {
                      pickSubtitleFile(e.target.files?.[0], 'upload');
                      e.target.value = '';
                    }}
                    className="hidden"
                    accept=".srt,.vtt"
                  />
                  <button
                    type="button"
                    onClick={() => document.getElementById('material-subtitle').click()}
                    className="btn btn-ghost btn-sm"
                  >
                    <i className="fas fa-closed-captioning" />{t('subtitlePick')}
                  </button>
                  {uploadSub.vtt && (
                    <span className="text-xs font-bold text-vio truncate max-w-[16rem]">
                      <i className="fas fa-check me-1" />{uploadSub.name}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* v4.6 — الدروس التي تغطيها المادة (إلزامي: درس واحد على الأقل) */}
          <div className={`rounded-2xl border p-4 ${mForm.lessonIds?.length > 0 ? 'border-pri/30 bg-pri-50/20' : 'border-acc-light bg-acc-50/40'}`}>
            <label className="field-label mb-1">
              <i className="fas fa-bookmark text-pri me-1.5" />
              {t('coveredLessons')} <span className="text-rose2">*</span>
              <span className="text-xs text-muted font-normal ms-2">
                ({lang === 'ar' ? 'درس واحد على الأقل — يمكنك اختيار عدة دروس' : 'at least one lesson — multiple allowed'})
              </span>
            </label>
            {renderLessonChips(mForm.lessonIds || [], toggleMFormLesson)}
            <p className="text-[11px] text-muted mt-2">
              <i className="fas fa-circle-info me-1" />{lang === 'ar'
                ? 'ستظهر المادة تحت كل درس تختاره في عارض الطالب — هذا يربط المادة برقم الدرس'
                : 'The material appears under every selected lesson in the student viewer — this links it to the lesson number'}
            </p>
          </div>

          {/* Optional title / description (applies to first file when multiple) */}
          <details className="bg-surface rounded-2xl border border-surface2">
            <summary className="px-4 py-3 cursor-pointer font-bold text-dark text-sm select-none">
              <i className="fas fa-tag me-2 text-pri" />
              {lang === 'ar' ? 'عنوان ووصف اختياري (اختياري)' : 'Optional title & description'}
            </summary>
            <div className="px-4 pb-4 space-y-3">
              <InputField label={t('titleAr')} value={mForm.titleAr} onChange={v => setMForm(p => ({ ...p, titleAr: v }))} placeholder={mForm.files?.[0]?.name || ''} />
              <InputField label={t('titleEn')} value={mForm.titleEn} onChange={v => setMForm(p => ({ ...p, titleEn: v }))} />
              <TextAreaField label={t('descAr')} value={mForm.descAr} onChange={v => setMForm(p => ({ ...p, descAr: v }))} />
              <TextAreaField label={t('descEn')} value={mForm.descEn} onChange={v => setMForm(p => ({ ...p, descEn: v }))} />
            </div>
          </details>

          {/* Approval notice */}
          <div className="bg-acc-50 border border-acc-100 rounded-2xl p-3 flex items-start gap-2">
            <i className="fas fa-info-circle text-acc-dark mt-0.5" />
            <p className="text-xs text-acc-dark">
              {t('pendingApproval')} — {t('materialUploaded')}
            </p>
          </div>

          <div className="flex gap-3 pt-2 sticky bottom-0 bg-white pb-1">
            <button
              onClick={() => setMaterialModal({ open: false, lessonId: null })}
              className="btn btn-ghost flex-1"
              disabled={uploading}
            >
              {t('cancel')}
            </button>
            <button
              onClick={handleUploadMaterial}
              className="btn btn-pri flex-1"
              disabled={uploading || !mForm.files || mForm.files.length === 0}
            >
              {uploading
                ? <><i className="fas fa-spinner fa-spin me-2" />{t('creating')}</>
                : <><i className="fas fa-upload me-2" />{t('uploadFile')} {mForm.files && mForm.files.length > 1 ? `(${mForm.files.length})` : ''}</>
              }
            </button>
          </div>
        </div>
      </Modal>

      {/* v4.6 — تعديل الربط بالدروس (لمادة قائمة) */}
      <Modal
        isOpen={linkModal.open}
        onClose={() => setLinkModal({ open: false, material: null, lessonIds: [] })}
        title={t('editLinking')}
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">
            <i className="fas fa-file-lines me-2 text-pri" />
            {linkModal.material?.title?.[lang] || linkModal.material?.originalName}
          </p>
          <div className="rounded-2xl border border-surface2 p-4">
            <label className="field-label mb-2">
              <i className="fas fa-bookmark text-pri me-1.5" />
              {t('coveredLessons')} <span className="text-rose2">*</span>
            </label>
            {renderLessonChips(linkModal.lessonIds, (id) => setLinkModal(p => ({
              ...p,
              lessonIds: p.lessonIds.includes(id)
                ? p.lessonIds.filter(x => x !== id)
                : [...p.lessonIds, id],
            })))}
          </div>
          <div className="flex gap-3 pt-2">
            <button
              onClick={() => setLinkModal({ open: false, material: null, lessonIds: [] })}
              className="btn btn-ghost flex-1"
            >
              {t('cancel')}
            </button>
            <button onClick={handleSaveLinks} className="btn btn-pri flex-1">
              <i className="fas fa-check me-2" />{t('save')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Delete confirmation */}
      <Modal
        isOpen={delConfirm.open}
        onClose={() => setDelConfirm({ open: false, type: '', id: '', label: '', lessonId: '' })}
        title={t('delete')}
      >
        <div className="text-center">
          <div className="w-16 h-16 mx-auto rounded-full bg-rose-50 flex items-center justify-center mb-4">
            <i className="fas fa-exclamation-triangle text-rose2 text-2xl" />
          </div>
          <p className="text-dark font-bold mb-2">
            {delConfirm.type === 'lesson' ? t('confirmDeleteLesson') : t('confirmDeleteMaterial')}
          </p>
          <p className="text-muted text-sm mb-6 break-words">{delConfirm.label}</p>
          <div className="flex gap-3">
            <button
              onClick={() => setDelConfirm({ open: false, type: '', id: '', label: '', lessonId: '' })}
              className="btn btn-ghost flex-1"
            >
              {t('cancel')}
            </button>
            <button
              onClick={delConfirm.type === 'lesson' ? handleDeleteLesson : handleDeleteMaterial}
              className="btn flex-1 text-white"
              style={{ background: '#E11D48' }}
            >
              <i className="fas fa-trash me-2" />{t('delete')}
            </button>
          </div>
        </div>
      </Modal>

      {/* b8/b13 — المعاينة الجانبية (Sidebar): صورة/فيديو/صوت/PDF تُعرض داخلياً،
          بطاقة b12 عند قيد التسليم، ولوحة بيانات + تحميل للأنواع غير القابلة للعرض —
          والدرج يبقي محتوى المقرر خلفه مرئياً بدل مودال يغطي الشاشة */}
      {previewMaterial && (
        <PreviewSidebar
          material={previewMaterial}
          course={course}
          onClose={() => setPreviewMaterial(null)}
          onDownload={handleDownload}
          showCheckButton
        />
      )}

      {/* b14 — مودال إرفاق/تعديل/إزالة الترجمة العربية لفيديو قائم */}
      <Modal
        isOpen={subModal.open}
        onClose={() => setSubModal({ open: false, material: null, vtt: null, name: '' })}
        title={t('subtitleAttachTitle')}
      >
        {subModal.material && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 bg-surface rounded-xl p-3 border border-surface2">
              <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0" style={{ background: '#EEF0FD', color: '#1B39C9' }}>
                <i className="fas fa-file-video" />
              </div>
              <p className="text-sm font-bold text-dark truncate flex-1">
                {subModal.material.title?.[lang] || subModal.material.originalName}
              </p>
              {subModal.material.hasSubtitle && !subModal.vtt && (
                <span className="text-xs font-bold text-vio bg-vio-50 px-2 py-0.5 rounded-full shrink-0">
                  <i className="fas fa-check me-1" />{t('subtitleCurrent')}
                </span>
              )}
            </div>

            <p className="text-xs text-muted">{t('subtitleHint')}</p>

            <input
              type="file"
              id="material-sub-modal"
              onChange={e => {
                pickSubtitleFile(e.target.files?.[0], 'modal');
                e.target.value = '';
              }}
              className="hidden"
              accept=".srt,.vtt"
            />
            <div className="flex items-center flex-wrap gap-2">
              <button
                onClick={() => document.getElementById('material-sub-modal').click()}
                className="btn btn-pri"
                disabled={subBusy}
              >
                <i className="fas fa-closed-captioning me-2" />{t('subtitlePick')}
              </button>
              {subModal.vtt && (
                <span className="text-xs font-bold text-vio truncate max-w-[14rem]">
                  <i className="fas fa-check me-1" />{subModal.name}
                </span>
              )}
            </div>

            <div className="flex gap-2 pt-2 border-t border-surface2">
              <button
                onClick={handleSaveSubtitle}
                className="btn btn-pri flex-1"
                disabled={subBusy || !subModal.vtt}
              >
                <i className={`fas ${subBusy ? 'fa-spinner fa-spin' : 'fa-save'} me-2`} />{t('save')}
              </button>
              {subModal.material.hasSubtitle && (
                <button
                  onClick={handleRemoveSubtitle}
                  className="btn btn-ghost text-rose2 hover:bg-rose-50"
                  disabled={subBusy}
                >
                  <i className="fas fa-trash me-2" />{t('subtitleRemove')}
                </button>
              )}
            </div>
          </div>
        )}
      </Modal>
      {/* b16 — مودال استثناءات غلق التحميل: تشيكبوكس لكل طالب مسجل في المقرر —
          المحدد يبقى له حق التحميل رغم أن التحميل مغلقاً للجميع */}
      <Modal
        isOpen={excModal.open}
        onClose={() => setExcModal({ open: false, material: null, ids: [], students: [], loading: false, query: '' })}
        title={t('exceptionsTitle')}
        size="lg"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted flex items-center gap-2">
            <i className="fas fa-lock text-rose2" />
            <span className="truncate font-bold text-dark">
              {excModal.material?.title?.[lang] || excModal.material?.originalName}
            </span>
          </p>
          <p className="text-xs text-muted leading-relaxed">
            <i className="fas fa-circle-info me-1.5 text-pri" />
            {t('exceptionsHint')}
          </p>

          {/* بحث + تحديد/إلغاء الكل */}
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative flex-1 min-w-[12rem]">
              <i className="fas fa-search absolute top-1/2 -translate-y-1/2 start-3 text-muted text-xs" />
              <input
                type="text"
                value={excModal.query}
                onChange={e => setExcModal(p => ({ ...p, query: e.target.value }))}
                placeholder={t('searchStudent')}
                className="w-full ps-9 pe-3 py-2 rounded-xl border border-surface2 bg-surface text-sm text-dark focus:outline-none focus:border-pri"
              />
            </div>
            <button
              type="button"
              onClick={() => setExcModal(p => ({ ...p, ids: p.students.map(s => s.student.id) }))}
              className="btn btn-ghost btn-sm"
            >
              <i className="fas fa-check-double" />{t('selectAllStudents')}
            </button>
            <button
              type="button"
              onClick={() => setExcModal(p => ({ ...p, ids: [] }))}
              className="btn btn-ghost btn-sm"
            >
              <i className="fas fa-eraser" />{t('clearAllStudents')}
            </button>
          </div>

          {/* قائمة الطلاب */}
          {excModal.loading ? (
            <div className="text-center py-8">
              <i className="fas fa-spinner fa-spin text-pri text-2xl" />
            </div>
          ) : excModal.students.length === 0 ? (
            <div className="text-center py-8 text-muted text-sm">
              <i className="fas fa-user-slash text-3xl mb-2 block opacity-40" />
              {t('noEnrolledStudents')}
            </div>
          ) : (
            <div className="rounded-2xl border border-surface2 divide-y divide-surface2 max-h-[45vh] overflow-y-auto">
              {excModal.students
                .filter(s => {
                  const q = excModal.query.trim().toLowerCase();
                  if (!q) return true;
                  const n = s.student.name;
                  return (n?.ar || '').toLowerCase().includes(q)
                    || (n?.en || '').toLowerCase().includes(q)
                    || (s.student.email || '').toLowerCase().includes(q)
                    || (s.student.username || '').toLowerCase().includes(q);
                })
                .map(s => {
                  const checked = excModal.ids.includes(s.student.id);
                  return (
                    <label
                      key={s.student.id}
                      className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors ${checked ? 'bg-em2-50' : 'hover:bg-surface'}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleExcStudent(s.student.id)}
                        className="w-4 h-4 accent-em2 shrink-0"
                      />
                      <div
                        className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
                        style={{ background: s.student.color || '#1B39C9' }}
                      >
                        {(s.student.name?.[lang] || s.student.name?.ar || '?').trim().charAt(0)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-bold text-dark truncate">
                          {s.student.name?.[lang] || s.student.name?.ar}
                        </p>
                        <p className="text-[11px] text-muted truncate">{s.student.email}</p>
                      </div>
                      {checked && (
                        <span className="text-[11px] font-bold text-em2-dark bg-em2-50 border border-em2-100 px-2 py-0.5 rounded-full shrink-0">
                          <i className="fas fa-download me-1" />{t('mayDownload')}
                        </span>
                      )}
                    </label>
                  );
                })}
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-surface2 flex-wrap gap-2">
            <span className="text-xs font-bold text-muted">
              <i className="fas fa-user-check me-1.5 text-em2" />
              {lang === 'ar' ? `المحددون: ${excModal.ids.length}` : `Selected: ${excModal.ids.length}`}
            </span>
            <div className="flex gap-2">
              <button
                onClick={() => setExcModal({ open: false, material: null, ids: [], students: [], loading: false, query: '' })}
                className="btn btn-ghost"
                disabled={excBusy}
              >
                {t('cancel')}
              </button>
              <button onClick={saveExceptions} className="btn btn-pri" disabled={excBusy}>
                <i className={`fas ${excBusy ? 'fa-spinner fa-spin' : 'fa-save'} me-2`} />{t('save')}
              </button>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
