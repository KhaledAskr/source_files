import { useState, useEffect, useCallback } from 'react';
import React from 'react';
import { useLang } from '../contexts/LangContext';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import Sidebar from '../components/Sidebar';
import Header from '../components/Header';
import StatCard from '../components/StatCard';
import Modal from '../components/Modal';
import InputField from '../components/InputField';
import TextAreaField from '../components/TextAreaField';
import api from '../lib/api';
// v30 — أدوات البث الخارجي: اكتشاف المنصة من الرابط + أيقونتها واسمها
import { detectPlatformOf, platformIcon, platformName } from '../utils/embed';
import TestsManager from './teacher/TestsManager';
import TeacherCertificates from './teacher/TeacherCertificates';
import QuestionBankManager from './teacher/QuestionBankManager';
// v92 — «شاشة بنك الأسئلة» حسب المقرر: قائمة بنوك + روابط + حذف بنك/أسئلة (لكل الأدوار)
import CourseBankScreen from './teacher/CourseBankScreen';
import CourseContentManager from './teacher/CourseContentManager';
import StudentsManager from './teacher/StudentsManager';
import StudentsScreen from '../components/StudentsScreen'; // v62 — شاشة الطلاب المستقلة + ملف الطالب
// v121.2 — شاشة «الإيرادات» الشهرية للمدرس
import RevenuesScreen from '../components/RevenuesScreen';

// Lazy load LiveStream (it bundles Agora SDK which is large)
const LiveStream = React.lazy(() => import('../components/LiveStream'));

export default function TeacherDashboard() {
  const { lang, t } = useLang();
  const { user, updateUser } = useAuth();
  const { show } = useToast();
  const {
    getAllCourses, addCourse, updateCourse, deleteCourse, getStats,
    getLiveSessions, createLiveSession, updateLiveSession, deleteLiveSession,
    // v54 — تعديل بيانات الطالب وإعادة تعيين كلمة المرور من نطاق مقررات المعلم
    updateStudent, resetUserPassword,
  } = useData();

  const [tab, setTab] = useState('overview');
  const [sideOpen, setSideOpen] = useState(false);
  const [modal, setModal] = useState({ open: false, type: '', data: null });
  const [delConfirm, setDelConfirm] = useState({ open: false, id: '' });
  // v62 — عرض الطلاب: «profiles» = الشاشة المستقلة (الافتراضي) | «courses» = حسب المقررات
  const [studentsView, setStudentsView] = useState('profiles');

  const [myCourses, setMyCourses] = useState([]);
  // b6 — كل المقررات لتبويب التصفح (المعلم كان عاجزاً عن الوصول لأي مقرر ليس له)
  const [allCourses, setAllCourses] = useState([]);
  const [stats, setStats] = useState({ courses: 0, lessons: 0, students: 0, enrollments: 0, avgRating: 0 });
  const [liveSessions, setLiveSessions] = useState([]);
  const [activeLive, setActiveLive] = useState(null); // session being streamed
  // مدير محتوى المقرر (دروس + مواد) — v4.5
  const [contentCourse, setContentCourse] = useState(null);

  // b6 — هل المقرر من مقررات هذا المعلم (أساسي أو مشارك)؟
  const isMine = useCallback((c) => c.teacherId === user.id || (c.teachers || []).some(u => u.id === user.id), [user.id]);

  const refresh = useCallback(async () => {
    try {
      const [allCourses, st] = await Promise.all([
        getAllCourses(),
        getStats('teacher'),
      ]);
      // المعلم الأساسي أو مشارك في التدريس (تعدد المعلمين)
      setAllCourses(allCourses);
      setMyCourses(allCourses.filter(c => isMine(c)));
      setStats(st);
      // Also load live sessions
      try {
        const sessions = await getLiveSessions();
        setLiveSessions(sessions);
      } catch (e) { console.error('Failed to load live sessions:', e); }
    } catch (err) {
      // لا توست على 401 — كان يفتح حلقة توست/إعادة تحميل لا نهائية
      if (err?.response?.status !== 401) show(t('error'), 'error');
    }
    // show & t مستبعدتان عمداً من الاعتماديات (كسر حلقة إعادة التحميل)
  }, [user.id, isMine, getAllCourses, getStats, getLiveSessions]);

  useEffect(() => { refresh(); }, [refresh]);

  // ==========================================================================
  // v93 — صلاحيات المدرس التدريسية تتحكم في تبويبات لوحة المدرس.
  //   - المدرس بلا صلاحيات مخزّنة (سابقو الإصدار / ذاكرة جلسة قديمة) يرى كل شيء
  //     — توافق رجعي؛ والمصفوفة المخزّنة هي الحكم النهائي حتى لو كانت [].
  //   - الفرض الفعلي على الخادم عبر requireTeacherPermission على مسارات التدريس.
  // ==========================================================================
  const tPerms = user?.permissions;
  // v97 — واعية للفرعيات (مطابق لـ permListHas على الخادم): مفتاح رئيسي
  // يظهر تبويبه بأي فرعية مفعّلة منه، وفرعي يفتح التبويب بنفسه أو برئيسه.
  const hasTPerm = (p) => {
    if (!Array.isArray(tPerms)) return true;
    if (tPerms.includes('*')) return true;
    if (tPerms.includes(p)) return true;
    const slash = p.indexOf('/');
    if (slash > 0) return tPerms.includes(p.slice(0, slash));
    return tPerms.some((x) => typeof x === 'string' && x.startsWith(`${p}/`));
  };

  const tabs = [
    { id: 'overview', icon: 'fa-th-large', label: t('myStats') },
    { id: 'courses', icon: 'fa-book-open', label: t('myCourses'), perm: 'teach_courses' },
    // b7 — إدارة طلاب المعلم (عرض/إضافة/إزالة + متابعة التقدم)
    { id: 'students', icon: 'fa-users', label: t('myStudents'), perm: 'teach_students' },
    // b6 — تصفح كل المقررات: فتح محتوى مقرراته + رؤية باقي المقررات معلوماتياً
    { id: 'browse', icon: 'fa-compass', label: t('browse') },
    { id: 'tests', icon: 'fa-clipboard-question', label: t('tests'), perm: 'teach_tests' },
    { id: 'questionbank', icon: 'fa-book-bookmark', label: lang === 'ar' ? 'بنك الأسئلة' : 'Question Bank', perm: 'teach_questionbank' },
    // v92 — شاشة بنك الأسئلة حسب المقرر (قائمة بنوك + روابط + إدارة)
    { id: 'coursebank', icon: 'fa-database', label: lang === 'ar' ? 'بنك المقرر' : 'Course Bank', perm: 'teach_questionbank' },
    { id: 'certificates', icon: 'fa-award', label: lang === 'ar' ? 'الشهادات' : 'Certificates', perm: 'teach_certificates' },
    { id: 'live', icon: 'fa-broadcast-tower', label: t('liveSessions'), perm: 'teach_live' },
    // v121.2 — إيرادات المدرس شهرياً بتفاصيلها (طلب المالك) — لكل مدرس بلا شرط صلاحية
    { id: 'revenues', icon: 'fa-chart-line', label: lang === 'ar' ? 'الإيرادات' : 'Revenues' },
    { id: 'profile', icon: 'fa-user', label: t('profile') },
  ].filter(tb => !tb.perm || hasTPerm(tb.perm));

  // v93 — لو حُجب التبويب الحالي بصلاحيات المدرس نرجع للنظرة العامة
  useEffect(() => {
    if (tab === 'overview' || tab === 'profile' || tab === 'browse') return;
    const need = {
      courses: 'teach_courses',
      students: 'teach_students',
      tests: 'teach_tests',
      questionbank: 'teach_questionbank',
      coursebank: 'teach_questionbank',
      certificates: 'teach_certificates',
      live: 'teach_live',
    }[tab];
    if (need && !hasTPerm(need)) setTab('overview');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const emptyCF = { titleAr: '', titleEn: '', descAr: '', descEn: '', level: 'beginner', durationAr: '', durationEn: '', priceAr: '', priceEn: '' };
  const [cForm, setCForm] = useState({ ...emptyCF });
  const openAddC = () => { setCForm({ ...emptyCF }); setModal({ open: true, type: 'addCourse', data: null }); };
  const openEditC = (c) => {
    setCForm({
      titleAr: c.title.ar, titleEn: c.title.en,
      descAr: c.description.ar, descEn: c.description.en,
      level: c.level || 'beginner',
      durationAr: c.duration.ar, durationEn: c.duration.en,
      priceAr: c.price.ar, priceEn: c.price.en,
    });
    setModal({ open: true, type: 'editCourse', data: c });
  };

  const handleSaveC = async () => {
    if (!cForm.titleAr || !cForm.titleEn) { show(t('fieldRequired'), 'error'); return; }
    try {
      const payload = {
        title: { ar: cForm.titleAr, en: cForm.titleEn },
        description: { ar: cForm.descAr, en: cForm.descEn },
        level: cForm.level,
        duration: { ar: cForm.durationAr, en: cForm.durationEn },
        price: { ar: cForm.priceAr || t('free'), en: cForm.priceEn || 'Free' },
      };
      if (modal.type === 'addCourse') await addCourse(payload);
      else await updateCourse(modal.data.id, payload);
      setModal({ open: false, type: '', data: null });
      show(t('success'));
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleDelC = async () => {
    try {
      await deleteCourse(delConfirm.id);
      setDelConfirm({ open: false, id: '' });
      show(t('success'));
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // ---- Live session form ----
  // v30 — وضع البث: داخل المنصة (Agora) أو رابط خارجي (Zoom/Teams/YouTube/Meet…)
  const emptyLF = { courseId: '', titleAr: '', titleEn: '', descAr: '', descEn: '', scheduledAt: '', duration: 60, mode: 'inside', joinUrl: '', platform: '' };
  const [lForm, setLForm] = useState({ ...emptyLF });
  const [liveModal, setLiveModal] = useState({ open: false, type: '', data: null });

  // ==========================================================================
  // v54 — تعديل بيانات الطالب + إعادة تعيين كلمة المرور (نطاق مقررات المعلم)
  // ==========================================================================
  const [smSignal, setSmSignal] = useState(0); // مزامنة قوائم الطلاب بعد أي تعديل
  const emptySForm = { nameAr: '', nameEn: '', username: '', email: '', password: '' };
  const [sForm, setSForm] = useState({ ...emptySForm });
  const [studentModal, setStudentModal] = useState({ open: false, data: null });
  const [resetModal, setResetModal] = useState({ open: false, id: '', label: '' });
  const [resetForm, setResetForm] = useState({ newPassword: '', confirm: '' });

  const openEditStudent = (s) => {
    setSForm({
      nameAr: s.nameAr || '', nameEn: s.nameEn || '',
      username: s.username || '', email: s.email || '', password: '',
    });
    setStudentModal({ open: true, data: s });
  };

  const handleSaveStudent = async () => {
    const cleanUser = (sForm.username || '').trim();
    if (!sForm.nameAr || !cleanUser) {
      show(t('fieldRequired'), 'error');
      return;
    }
    if (cleanUser.length < 3 || cleanUser.length > 40 || /[\u0000-\u001f\u007f<>@]/.test(cleanUser)) {
      // v70 — المسافات والرموز مسموحة (نفس قاعدة الخادم)؛ المحظور فقط @ < > ومحارف التحكم
      show(lang === 'ar' ? 'اسم المستخدم: 3-40 محرفاً — مسموح بالمسافات والرموز عدا @ و < و >' : 'Username: 3-40 characters — spaces and symbols allowed except @, < and >', 'error');
      return;
    }
    if (sForm.password && sForm.password.length < 6) {
      show(t('passwordTooShort'), 'error');
      return;
    }
    try {
      await updateStudent(studentModal.data.id, {
        name: { ar: sForm.nameAr, en: sForm.nameEn || sForm.nameAr },
        username: cleanUser,
        email: sForm.email,
        password: sForm.password || undefined,
      });
      setStudentModal({ open: false, data: null });
      show(t('success'));
      setSmSignal(x => x + 1); // إعادة تحميل قائمة الطلاب بالبيانات الجديدة
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleResetPass = async () => {
    if (!resetForm.newPassword || resetForm.newPassword.length < 6) {
      show(t('passwordTooShort'), 'error');
      return;
    }
    if (resetForm.newPassword !== resetForm.confirm) {
      show(t('passwordMismatch'), 'error');
      return;
    }
    try {
      await resetUserPassword(resetModal.id, resetForm.newPassword);
      setResetModal({ open: false, id: '', label: '' });
      show(t('resetPassSuccess'));
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };
  // ==========================================================================

  const openAddL = () => {
    setLForm({ ...emptyLF, courseId: myCourses[0]?.id || '' });
    setLiveModal({ open: true, type: 'addLive', data: null });
  };
  const openEditL = (s) => {
    setLForm({
      courseId: s.courseId,
      titleAr: s.titleAr, titleEn: s.titleEn || '',
      descAr: s.descriptionAr || '', descEn: s.descriptionEn || '',
      scheduledAt: new Date(s.scheduledAt).toISOString().slice(0, 16),
      duration: s.duration,
      mode: s.joinUrl ? 'external' : 'inside',
      joinUrl: s.joinUrl || '',
      platform: s.platform || '',
    });
    setLiveModal({ open: true, type: 'editLive', data: s });
  };

  // v30 — لصق الرابط يكتشف المنصة تلقائياً (المعلم يستطيع تغييرها بعدها)
  const handleJoinUrlInput = (v) => {
    setLForm(p => ({ ...p, joinUrl: v, platform: v.trim() ? detectPlatformOf(v.trim()) : '' }));
  };

  const handleSaveL = async () => {
    if (!lForm.courseId || !lForm.titleAr || !lForm.scheduledAt) {
      show(t('fieldRequired'), 'error');
      return;
    }
    // v30 — الوضع الخارجي يتطلب رابطاً صالحاً
    const isExternal = lForm.mode === 'external';
    const url = String(lForm.joinUrl || '').trim();
    if (isExternal && !/^https?:\/\/\S+$/i.test(url)) {
      show(t('liveJoinUrlRequired'), 'error');
      return;
    }
    try {
      const payload = {
        courseId: lForm.courseId,
        titleAr: lForm.titleAr,
        titleEn: lForm.titleEn || undefined,
        descriptionAr: lForm.descAr || undefined,
        descriptionEn: lForm.descEn || undefined,
        scheduledAt: new Date(lForm.scheduledAt).toISOString(),
        duration: Number(lForm.duration) || 60,
        // v30 — رابط البث: null في الوضع الداخلي يُلغي أي رابط سابق
        joinUrl: isExternal ? url : null,
        platform: isExternal ? (lForm.platform || detectPlatformOf(url)) : null,
      };
      if (liveModal.type === 'addLive') await createLiveSession(payload);
      else await updateLiveSession(liveModal.data.id, payload);
      setLiveModal({ open: false, type: '', data: null });
      show(t('success'));
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // v30 — فتح رابط البث الخارجي: يفتح المنصة الخارجية في نافذة جديدة،
  // وجلسة مجدولة تتحول إلى «مباشر الآن» تلقائياً (سلوك بدء البث)
  const handleOpenExternal = async (session) => {
    try {
      if (session.status === 'scheduled') await updateLiveSession(session.id, { status: 'live' });
    } catch { /* فتح الرابط أهم من تعديل الحالة */ }
    window.open(session.joinUrl, '_blank', 'noopener,noreferrer');
    refresh();
  };

  const handleStartLive = (session) => {
    setActiveLive(session);
  };

  const handleEndLive = async (sessionId) => {
    try {
      await updateLiveSession(sessionId, { status: 'ended' });
      show(t('success'));
      setActiveLive(null);
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleDeleteL = async (id) => {
    try {
      await deleteLiveSession(id);
      show(t('success'));
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleSaveRecording = async (id, url) => {
    try {
      await updateLiveSession(id, { recordingUrl: url });
      show(t('success'));
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const [pForm, setPForm] = useState({
    nameAr: user?.nameAr || '', nameEn: user?.nameEn || '',
    subjectAr: user?.subjectAr || '', subjectEn: user?.subjectEn || '',
    bioAr: user?.bioAr || '', bioEn: user?.bioEn || '',
    email: user?.email || '',
  });

  useEffect(() => {
    if (user) {
      setPForm({
        nameAr: user.nameAr || '', nameEn: user.nameEn || '',
        subjectAr: user.subjectAr || '', subjectEn: user.subjectEn || '',
        bioAr: user.bioAr || '', bioEn: user.bioEn || '',
        email: user.email || '',
      });
    }
  }, [user]);

  const handleSaveP = async () => {
    if (!pForm.nameAr || !pForm.nameEn) { show(t('fieldRequired'), 'error'); return; }
    try {
      const resp = await api.patch('/auth/me', {
        nameAr: pForm.nameAr, nameEn: pForm.nameEn,
        subjectAr: pForm.subjectAr, subjectEn: pForm.subjectEn,
        bioAr: pForm.bioAr, bioEn: pForm.bioEn,
        email: pForm.email,
      });
      updateUser(resp.data.user);
      show(t('success'));
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const teacherName = user ? (lang === 'ar' ? user.nameAr : (user.nameEn || user.nameAr)) : '';
  const teacherSubject = user ? (lang === 'ar' ? user.subjectAr : (user.subjectEn || user.subjectAr)) : '';
  // v83 — بلاغ المالك: «جميع المقررات يمكن حذفها» — أُلغيت بوابة
  // isOnlyParticipant التي كانت تخفي زر الحذف عن المعلم المشارك في
  // التدريس، والمشارك الآن يحذف مثل الأساسي (خادمياً أيضاً عبر isCourseStaff).

  return (
    <div className="min-h-screen bg-surface main-content transition-all">
      <Sidebar items={tabs} activeTab={tab} onTabChange={(id) => { setContentCourse(null); setTab(id); }} isOpen={sideOpen} onToggle={() => setSideOpen(p => !p)} />
      <Header title={tabs.find(x => x.id === tab)?.label || ''} onMenuToggle={() => setSideOpen(p => !p)} />
      <main className="p-6 lg:p-10">
        {/* مدير محتوى المقرر يطغى على التبويبات عند الفتح */}
        {contentCourse && (
          <div className="anim-fade">
            <button onClick={() => { setContentCourse(null); refresh(); }} className="btn btn-pri btn-sm mb-4">
              <i className="fas fa-arrow-right" />{t('backToDashboard')}
            </button>
            <CourseContentManager course={contentCourse} />
          </div>
        )}
        {!contentCourse && tab === 'overview' && (
          <div className="anim-fade">
            <div className="card-flat p-8 mb-8">
              <div className="flex items-center gap-6">
                <div className="w-20 h-20 rounded-3xl flex items-center justify-center text-white text-3xl font-black shadow-lg" style={{ background: user?.color || '#1B39C9' }}>
                  {teacherName.charAt(0)}
                </div>
                <div>
                  <h2 className="text-2xl font-black text-dark">{teacherName}</h2>
                  <p className="text-muted text-[16px] mt-1">{teacherSubject} · {t('joinDate')}: {user?.joinDate?.split('T')[0]}</p>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 mb-10">
              <StatCard icon="fa-book-open" color="#D9C108" bgColor="#FCF9DE" label={t('myCourses')} value={stats.courses} delay={0} accent="#F5EA0E" />
              <StatCard icon="fa-users" color="#E11D48" bgColor="#FFF1F2" label={t('enrolledStudents')} value={stats.students} delay={100} accent="#FB7185" />
              <StatCard icon="fa-star" color="#00A291" bgColor="#E6FAF6" label={t('avgRating')} value={(stats.avgRating || 0).toFixed(1)} delay={200} accent="#00C4AE" />
            </div>
            {/* b7 — إجراءات سريعة: كل قدرات المعلم على بُعد نقرة من الشاشة الرئيسية */}
            <h3 className="text-xl font-extrabold text-dark mb-4">{t('quickActions')}</h3>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-10">
              <button onClick={openAddC} className="card-flat p-5 text-start hover:shadow-lg transition-all group">
                <div className="w-12 h-12 rounded-2xl bg-acc-50 text-acc-dark flex items-center justify-center text-xl mb-3 group-hover:scale-110 transition-transform"><i className="fas fa-plus" /></div>
                <p className="font-extrabold text-dark text-sm">{t('qaCreateCourse')}</p>
                <p className="text-muted text-xs mt-1">{t('qaCreateCourseD')}</p>
              </button>
              <button onClick={() => setTab('courses')} className="card-flat p-5 text-start hover:shadow-lg transition-all group">
                <div className="w-12 h-12 rounded-2xl bg-pri-50 text-pri-light flex items-center justify-center text-xl mb-3 group-hover:scale-110 transition-transform"><i className="fas fa-folder-open" /></div>
                <p className="font-extrabold text-dark text-sm">{t('qaContent')}</p>
                <p className="text-muted text-xs mt-1">{t('qaContentD')}</p>
              </button>
              <button onClick={() => setTab('tests')} className="card-flat p-5 text-start hover:shadow-lg transition-all group">
                <div className="w-12 h-12 rounded-2xl bg-vio-50 text-vio flex items-center justify-center text-xl mb-3 group-hover:scale-110 transition-transform"><i className="fas fa-clipboard-question" /></div>
                <p className="font-extrabold text-dark text-sm">{t('qaTests')}</p>
                <p className="text-muted text-xs mt-1">{t('qaTestsD')}</p>
              </button>
              <button onClick={() => setTab('students')} className="card-flat p-5 text-start hover:shadow-lg transition-all group">
                <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center text-xl mb-3 group-hover:scale-110 transition-transform"><i className="fas fa-users" /></div>
                <p className="font-extrabold text-dark text-sm">{t('qaStudents')}</p>
                <p className="text-muted text-xs mt-1">{t('qaStudentsD')}</p>
              </button>
            </div>
            <h3 className="text-xl font-extrabold text-dark mb-6">{t('myCourses')}</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {myCourses.map(c => (
                <div key={c.id} className="card overflow-hidden">
                  <div className="relative h-44 overflow-hidden">
                    {c.image && <img src={c.image} alt="" className="w-full h-full object-cover" />}
                  </div>
                  <div className="p-6">
                    <h4 className="font-extrabold text-dark text-[16px] mb-2 truncate">{c.title[lang]}</h4>
                    <p className="text-muted text-sm mb-4">{c.students} {t('enrolled')}</p>
                    {c.teachers?.length > 1 && (
                      <p className="text-xs text-pri font-bold mb-3">
                        <i className="fas fa-users me-1" />{t('coTeacher')}
                      </p>
                    )}
                    <div className="flex items-center justify-between text-sm text-muted mb-5">
                      <span><i className="fas fa-users me-2 text-pri" />{c.students}</span>
                      <span className="text-acc font-extrabold"><i className="fas fa-star me-1" />{c.rating?.toFixed?.(1)}</span>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => setContentCourse(c)} className="btn btn-pri btn-sm flex-1">
                        <i className="fas fa-folder-open" />{t('courseContent')}
                      </button>
                      <button onClick={() => openEditC(c)} className="btn btn-acc btn-sm flex-1">
                        <i className="fas fa-pen" />{t('edit')}
                      </button>
                      {/* v83 — زر الحذف على كل بطاقات مقرراتي (الأساسي والمشارك) */}
                      <button onClick={() => setDelConfirm({ open: true, id: c.id })} className="btn btn-danger btn-sm flex-1">
                        <i className="fas fa-trash" />{t('delete')}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
              {myCourses.length === 0 && <p className="text-muted text-lg col-span-full text-center py-16">{t('noCoursesYet')}</p>}
            </div>
          </div>
        )}

        {!contentCourse && tab === 'courses' && (
          <div className="anim-fade">
            <div className="flex items-center justify-between mb-8">
              <h2 className="text-xl font-extrabold text-dark">{t('myCourses')}</h2>
              <button onClick={openAddC} className="btn btn-pri"><i className="fas fa-plus" />{t('addCourse')}</button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {myCourses.map(c => (
                <div key={c.id} className="card overflow-hidden">
                  <div className="relative h-44 overflow-hidden">
                    {c.image && <img src={c.image} alt="" className="w-full h-full object-cover" />}
                  </div>
                  <div className="p-6">
                    <h4 className="font-extrabold text-dark text-[16px] mb-2 truncate">{c.title[lang]}</h4>
                    {c.teachers?.length > 1 && (
                      <p className="text-xs text-pri font-bold mb-3">
                        <i className="fas fa-users me-1" />{t('coTeacher')}
                      </p>
                    )}
                    <div className="flex items-center justify-between text-sm text-muted mb-5">
                      <span><i className="fas fa-users me-2 text-pri" />{c.students}</span>
                      <span className="text-acc font-extrabold"><i className="fas fa-star me-1" />{c.rating?.toFixed?.(1)}</span>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => setContentCourse(c)} className="btn btn-pri btn-sm flex-1">
                        <i className="fas fa-folder-open" />{t('courseContent')}
                      </button>
                      <button onClick={() => openEditC(c)} className="btn btn-acc btn-sm flex-1">
                        <i className="fas fa-pen" />{t('edit')}
                      </button>
                      {/* v83 — الحذف متاح للأساسي والمشارك على حد سواء */}
                      <button onClick={() => setDelConfirm({ open: true, id: c.id })} className="btn btn-danger btn-sm flex-1">
                        <i className="fas fa-trash" />{t('delete')}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
              {myCourses.length === 0 && (
                <div className="col-span-full text-center py-16">
                  <i className="fas fa-book text-5xl text-surface2 mb-4" />
                  <p className="text-muted text-lg mb-1">{t('noCoursesYet')}</p>
                  <p className="text-muted text-sm mb-4">
                    {lang === 'ar'
                      ? 'أنشئ مقررك العلمي الأول الآن — ثم أضف الدروس وارفع المحتوى والاختبارات من محتوى المقرر.'
                      : 'Create your first course now — then add lessons, upload content and tests from course content.'}
                  </p>
                  <div className="flex items-center justify-center gap-3 flex-wrap">
                    <button onClick={openAddC} className="btn btn-pri">
                      <i className="fas fa-plus" />{t('createFirstCourse')}
                    </button>
                    <button onClick={() => setTab('browse')} className="btn btn-ghost">
                      <i className="fas fa-compass" />{t('browse')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* b6 — تصفح كل المقررات: فتح محتوى مقرراته + رؤية الباقي معلوماتياً */}
        {!contentCourse && tab === 'browse' && (
          <div className="anim-fade">
            <h2 className="text-xl font-extrabold text-dark mb-2">{t('browse')}</h2>
            <p className="text-muted text-sm mb-8">
              {lang === 'ar'
                ? 'مقرراتك تظهر عليها أزرار المحتوى والتعديل — أما بقية المقررات فتظهر للمعرفة فقط وإدارتها لدى مالكها.'
                : 'Your courses show content/edit buttons — other courses are view-only and managed by their owners.'}
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {allCourses.map(c => (
                <div key={c.id} className="card overflow-hidden">
                  <div className="relative h-44 overflow-hidden">
                    {c.image && <img src={c.image} alt="" className="w-full h-full object-cover" />}
                  </div>
                  <div className="p-6">
                    <h4 className="font-extrabold text-dark text-[16px] mb-2 truncate">{c.title[lang]}</h4>
                    {!isMine(c) && (
                      <p className="text-xs text-muted font-bold mb-3">
                        <i className="fas fa-chalkboard-user me-1" />
                        {c.teacherName?.[lang] || (c.teacher?.name?.[lang] ?? '')}
                      </p>
                    )}
                    <div className="flex items-center justify-between text-sm text-muted mb-5">
                      <span><i className="fas fa-users me-2 text-pri" />{c.students}</span>
                      <span className="text-acc font-extrabold"><i className="fas fa-star me-1" />{c.rating?.toFixed?.(1)}</span>
                    </div>
                    {isMine(c) ? (
                      <div className="flex gap-2">
                        <button onClick={() => setContentCourse(c)} className="btn btn-pri btn-sm flex-1">
                          <i className="fas fa-folder-open" />{t('courseContent')}
                        </button>
                        <button onClick={() => openEditC(c)} className="btn btn-acc btn-sm flex-1">
                          <i className="fas fa-pen" />{t('edit')}
                        </button>
                        {/* v83 — الحذف في التصفح أيضاً لمقرراته (الأساسي والمشارك) */}
                        <button onClick={() => setDelConfirm({ open: true, id: c.id })} className="btn btn-danger btn-sm flex-1">
                          <i className="fas fa-trash" />{t('delete')}
                        </button>
                      </div>
                    ) : (
                      <div className="px-3 py-2 rounded-xl bg-surface2 text-center text-xs font-bold text-muted">
                        <i className="fas fa-lock me-1" />
                        {lang === 'ar' ? 'غير مسند إليك — الإدارة تضيفك من تعديل المقرر' : 'Not assigned to you — admins add you via course edit'}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {allCourses.length === 0 && <p className="text-muted text-lg col-span-full text-center py-16">{t('noData')}</p>}
            </div>
          </div>
        )}

        {!contentCourse && tab === 'students' && (
          <div className="anim-fade">
            {/* v62 — التبديل: الشاشة المستقلة للطلاب (الافتراضي) ↔ العرض حسب المقررات */}
            <div className="flex justify-end mb-4">
              <button
                onClick={() => setStudentsView(p => p === 'profiles' ? 'courses' : 'profiles')}
                className={`btn ${studentsView === 'courses' ? 'btn-pri' : 'btn-ghost'} btn-sm`}
              >
                <i className={`fas ${studentsView === 'courses' ? 'fa-address-book' : 'fa-layer-group'}`} />
                {studentsView === 'courses' ? t('backToAllStudents') : t('showByCourses')}
              </button>
            </div>
            {studentsView === 'courses' ? (
              /* v54 — المعلم يعدل بيانات طلابه ويعيد تعيين كلمات مرورهم من صفوف مقرراته */
              <StudentsManager
                mode="teacher"
                refreshSignal={smSignal}
                onEditAccount={openEditStudent}
                onResetPassword={(id, label) => { setResetForm({ newPassword: '', confirm: '' }); setResetModal({ open: true, id, label }); }}
                onAccountsChanged={refresh} /* v85 — مزامنة عدادات المعلم بعد الإزالة الجماعية */
              />
            ) : (
              /* v62 — الشاشة المستقلة: بحث عام بين طلاب مقررات المعلم + ملف الطالب الشامل */
              <StudentsScreen
                mode="teacher"
                refreshSignal={smSignal}
                onEditAccount={openEditStudent}
                onResetPassword={(id, label) => { setResetForm({ newPassword: '', confirm: '' }); setResetModal({ open: true, id, label }); }}
                onAccountsChanged={refresh} /* v85 — مزامنة عدادات المعلم بعد الإزالة الجماعية */
              />
            )}
          </div>
        )}

        {!contentCourse && tab === 'tests' && (
          <div className="anim-fade">
            <TestsManager />
          </div>
        )}

        {!contentCourse && tab === 'questionbank' && (
          <div className="anim-fade">
            <QuestionBankManager />
          </div>
        )}

        {/* v92 — شاشة بنك الأسئلة حسب المقرر: قائمة بنوك + روابط + حذف بنك/أسئلة + إنشاء اختبار */}
        {!contentCourse && tab === 'coursebank' && (
          <div className="anim-fade">
            <CourseBankScreen />
          </div>
        )}

        {!contentCourse && tab === 'certificates' && (
          <div className="anim-fade">
            <TeacherCertificates />
          </div>
        )}

        {/* v121.2 — شاشة «الإيرادات» الشهرية للمدرس */}
        {!contentCourse && tab === 'revenues' && (
          <div className="anim-fade">
            <RevenuesScreen />
          </div>
        )}

        {!contentCourse && tab === 'live' && (
          <div className="anim-fade">
            {/* If a live session is active, show the LiveStream component */}
            {activeLive ? (
              <div>
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-extrabold text-dark">
                    <i className="fas fa-broadcast-tower text-rose2 me-2" />
                    {t('liveStreamTitle')}{activeLive.titleAr}
                  </h2>
                  <button onClick={() => setActiveLive(null)} className="btn btn-ghost btn-sm">
                    <i className="fas fa-arrow-right" />{t('back')}
                  </button>
                </div>
                <React.Suspense fallback={<div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>}>
                  <LiveStream
                    sessionId={activeLive.id}
                    isHost={true}
                    onClose={() => { setActiveLive(null); refresh(); }}
                  />
                </React.Suspense>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between mb-8">
                  <h2 className="text-xl font-extrabold text-dark">{t('manageLive')}</h2>
                  <button onClick={openAddL} className="btn btn-pri" disabled={myCourses.length === 0}>
                    <i className="fas fa-plus" />{t('addLiveSession')}
                  </button>
                </div>

                {myCourses.length === 0 && (
                  <div className="card-flat p-6 mb-6 text-center text-muted">
                    <i className="fas fa-info-circle text-acc me-2" />
                    {t('noCoursesYet')} — {t('noTeachers')}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
                  {liveSessions.map(s => {
                    const statusColor = {
                      scheduled: 'bg-pri-50 text-pri',
                      live: 'bg-rose2-50 text-rose2 animate-pulse',
                      ended: 'bg-gray-100 text-gray-600',
                      cancelled: 'bg-acc-50 text-acc-dark',
                    }[s.status] || 'bg-gray-100 text-gray-600';
                    const statusLabel = {
                      scheduled: t('upcoming'),
                      live: t('liveNow'),
                      ended: t('endedLive'),
                      cancelled: t('cancelled'),
                    }[s.status] || s.status;
                    return (
                      <div key={s.id} className="card-flat p-6">
                        <div className="flex items-start justify-between mb-3">
                          <span className={`px-3 py-1 rounded-full text-xs font-bold ${statusColor}`}>
                            {statusLabel}
                          </span>
                          <span className="text-xs text-muted">
                            {new Date(s.scheduledAt).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US')}
                          </span>
                        </div>
                        <h4 className="font-extrabold text-dark text-[16px] mb-2">
                          {lang === 'ar' ? s.titleAr : (s.titleEn || s.titleAr)}
                        </h4>
                        <p className="text-muted text-sm mb-3">
                          <i className="fas fa-book me-1 text-pri" />
                          {s.course ? (lang === 'ar' ? s.course.titleAr : (s.course.titleEn || s.course.titleAr)) : '—'}
                        </p>
                        <p className="text-muted text-xs mb-4">
                          <i className="fas fa-clock me-1" />{s.duration} {t('durationMin')}
                        </p>

                        {/* v30 — شارة المنصة الخارجية لجلسات الرابط */}
                        {s.joinUrl && (
                          <p className="text-xs mb-4 flex items-center gap-2 text-pri font-bold">
                            <i className={`${platformIcon(s.platform)} me-1`} />
                            {platformName(s.platform, lang)}
                            <span className="text-muted font-normal truncate">— {s.joinUrl}</span>
                          </p>
                        )}

                        <div className="flex gap-2 flex-wrap">
                          {s.joinUrl && (s.status === 'scheduled' || s.status === 'live') ? (
                            /* v30 — جلسة خارجية: الزر يفتح رابط المنصة الخارجية */
                            <button onClick={() => handleOpenExternal(s)} className={`btn btn-sm flex-1 ${s.status === 'live' ? 'btn-danger' : 'btn-pri'}`}>
                              <i className={`${platformIcon(s.platform)} me-1`} />{s.status === 'live' ? t('joinExternalLive') : t('openStreamLink')}
                            </button>
                          ) : (
                            <>
                              {s.status === 'scheduled' && (
                                <button onClick={() => handleStartLive(s)} className="btn btn-pri btn-sm flex-1">
                                  <i className="fas fa-broadcast-tower" />{t('startLive')}
                                </button>
                              )}
                              {s.status === 'live' && (
                                <button onClick={() => handleStartLive(s)} className="btn btn-danger btn-sm flex-1">
                                  <i className="fas fa-broadcast-tower" />{t('liveNow')}
                                </button>
                              )}
                            </>
                          )}
                          <button onClick={() => openEditL(s)} className="btn btn-acc btn-sm">
                            <i className="fas fa-pen" />
                          </button>
                          <button onClick={() => handleDeleteL(s.id)} className="btn btn-danger btn-sm">
                            <i className="fas fa-trash" />
                          </button>
                        </div>

                        {s.status === 'ended' && s.recordingUrl && (
                          <a href={s.recordingUrl} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm w-full mt-2">
                            <i className="fas fa-play" />{t('watchRecording')}
                          </a>
                        )}

                        {s.status === 'ended' && !s.recordingUrl && (
                          <RecordingUrlEditor
                            sessionId={s.id}
                            onSave={(url) => handleSaveRecording(s.id, url)}
                            t={t}
                          />
                        )}
                      </div>
                    );
                  })}
                  {liveSessions.length === 0 && (
                    <p className="text-muted text-lg col-span-full text-center py-16">{t('noLiveSessions')}</p>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {!contentCourse && tab === 'profile' && (
          <div className="anim-fade max-w-2xl mx-auto">
            <div className="card-flat p-8">
              <div className="flex items-center gap-6 mb-8 pb-8 border-b border-surface2">
                <div className="w-24 h-24 rounded-3xl flex items-center justify-center text-white text-4xl font-black shadow-lg" style={{ background: user?.color || '#1B39C9' }}>
                  {teacherName.charAt(0)}
                </div>
                <div>
                  <h3 className="text-2xl font-black text-dark">{teacherName}</h3>
                  <p className="text-muted text-[16px] mt-1">{teacherSubject}</p>
                  <p className="text-muted/60 text-sm mt-1 font-mono">@{user?.username}</p>
                </div>
              </div>
              <InputField label={t('nameAr')} value={pForm.nameAr} onChange={v => setPForm(p => ({ ...p, nameAr: v }))} />
              <InputField label={t('nameEn')} value={pForm.nameEn} onChange={v => setPForm(p => ({ ...p, nameEn: v }))} />
              <div className="grid grid-cols-2 gap-4">
                <InputField label={t('subjectAr')} value={pForm.subjectAr} onChange={v => setPForm(p => ({ ...p, subjectAr: v }))} />
                <InputField label={t('subjectEn')} value={pForm.subjectEn} onChange={v => setPForm(p => ({ ...p, subjectEn: v }))} />
              </div>
              <InputField label={t('email')} value={pForm.email} onChange={v => setPForm(p => ({ ...p, email: v }))} type="email" />
              <TextAreaField label={t('bioAr')} value={pForm.bioAr} onChange={v => setPForm(p => ({ ...p, bioAr: v }))} />
              <TextAreaField label={t('bioEn')} value={pForm.bioEn} onChange={v => setPForm(p => ({ ...p, bioEn: v }))} />
              <button onClick={handleSaveP} className="btn btn-pri mt-2"><i className="fas fa-save" />{t('save')}</button>
            </div>
          </div>
        )}
      </main>

      <Modal isOpen={modal.open && modal.type.includes('Course')} onClose={() => setModal({ open: false, type: '', data: null })} title={modal.type === 'addCourse' ? t('addCourse') : t('editCourse')}>
        <InputField label={t('titleAr')} value={cForm.titleAr} onChange={v => setCForm(p => ({ ...p, titleAr: v }))} required />
        <InputField label={t('titleEn')} value={cForm.titleEn} onChange={v => setCForm(p => ({ ...p, titleEn: v }))} required />
        <TextAreaField label={t('descAr')} value={cForm.descAr} onChange={v => setCForm(p => ({ ...p, descAr: v }))} />
        <TextAreaField label={t('descEn')} value={cForm.descEn} onChange={v => setCForm(p => ({ ...p, descEn: v }))} />
        <div className="field-group">
          <label className="field-label">{t('level')}</label>
          <select value={cForm.level} onChange={e => setCForm(p => ({ ...p, level: e.target.value }))} className="field-input">
            <option value="beginner">{t('beginner')}</option>
            <option value="intermediate">{t('intermediate')}</option>
            <option value="advanced">{t('advanced')}</option>
          </select>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <InputField label={t('duration') + ' (عربي)'} value={cForm.durationAr} onChange={v => setCForm(p => ({ ...p, durationAr: v }))} />
          <InputField label={t('duration') + ' (EN)'} value={cForm.durationEn} onChange={v => setCForm(p => ({ ...p, durationEn: v }))} />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <InputField label={t('price') + ' (عربي)'} value={cForm.priceAr} onChange={v => setCForm(p => ({ ...p, priceAr: v }))} placeholder={t('free')} />
          <InputField label={t('price') + ' (EN)'} value={cForm.priceEn} onChange={v => setCForm(p => ({ ...p, priceEn: v }))} placeholder="Free" />
        </div>
        <div className="flex gap-4 mt-6">
          <button onClick={handleSaveC} className="btn btn-pri flex-1"><i className="fas fa-save" />{t('save')}</button>
          <button onClick={() => setModal({ open: false, type: '', data: null })} className="btn btn-ghost flex-1">{t('cancel')}</button>
        </div>
      </Modal>

      <Modal isOpen={delConfirm.open} onClose={() => setDelConfirm({ open: false, id: '' })} title={t('deleteCourse')}>
        <div className="text-center py-4">
          <div className="w-20 h-20 mx-auto mb-5 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-exclamation-triangle text-rose2 text-3xl" />
          </div>
          <p className="text-dark text-[16px] font-bold leading-relaxed mb-8">{t('confirmDel')}</p>
          <div className="flex gap-4">
            <button onClick={handleDelC} className="btn btn-danger flex-1">{t('yes')}</button>
            <button onClick={() => setDelConfirm({ open: false, id: '' })} className="btn btn-ghost flex-1">{t('no')}</button>
          </div>
        </div>
      </Modal>

      {/* ---- Live session modal ---- */}
      <Modal
        isOpen={liveModal.open}
        onClose={() => setLiveModal({ open: false, type: '', data: null })}
        title={liveModal.type === 'addLive' ? t('addLiveSession') : t('editLiveSession')}
      >
        <div className="field-group">
          <label className="field-label">{t('selectCourseLive')} <span className="text-rose2">*</span></label>
          <select
            value={lForm.courseId}
            onChange={e => setLForm(p => ({ ...p, courseId: e.target.value }))}
            className="field-input"
          >
            <option value="">{t('selectCourseLive')}</option>
            {myCourses.map(c => (
              <option key={c.id} value={c.id}>
                {c.title.ar} — {c.title.en || c.title.ar}
              </option>
            ))}
          </select>
        </div>
        <InputField label={t('titleLiveAr')} value={lForm.titleAr} onChange={v => setLForm(p => ({ ...p, titleAr: v }))} required />
        <InputField label={t('titleLiveEn')} value={lForm.titleEn} onChange={v => setLForm(p => ({ ...p, titleEn: v }))} />
        <TextAreaField label={t('descLiveAr')} value={lForm.descAr} onChange={v => setLForm(p => ({ ...p, descAr: v }))} />
        <TextAreaField label={t('descLiveEn')} value={lForm.descEn} onChange={v => setLForm(p => ({ ...p, descEn: v }))} />
        <div className="grid grid-cols-2 gap-4">
          <div className="field-group">
            <label className="field-label">{t('scheduledAt')} <span className="text-rose2">*</span></label>
            <input
              type="datetime-local"
              value={lForm.scheduledAt}
              onChange={e => setLForm(p => ({ ...p, scheduledAt: e.target.value }))}
              className="field-input"
              required
            />
          </div>
          <InputField
            label={t('durationMin')}
            value={String(lForm.duration)}
            onChange={v => setLForm(p => ({ ...p, duration: v }))}
            type="number"
          />
        </div>

        {/* v30 — منصة البث: داخل المنصة (Agora) أو رابط منصة خارجية مجانية */}
        <div className="field-group">
          <label className="field-label">{t('livePlatformMode')}</label>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setLForm(p => ({ ...p, mode: 'inside' }))}
              className={`rounded-xl border p-3 text-center transition-all ${lForm.mode === 'inside' ? 'border-pri bg-pri-50 text-pri font-bold' : 'border-surface2 text-muted hover:border-pri/40'}`}
            >
              <i className="fas fa-broadcast-tower text-lg block mb-1" />
              <span className="text-xs">{t('liveModeInside')}</span>
            </button>
            <button
              type="button"
              onClick={() => setLForm(p => ({ ...p, mode: 'external' }))}
              className={`rounded-xl border p-3 text-center transition-all ${lForm.mode === 'external' ? 'border-pri bg-pri-50 text-pri font-bold' : 'border-surface2 text-muted hover:border-pri/40'}`}
            >
              <i className="fas fa-up-right-from-square text-lg block mb-1" />
              <span className="text-xs">{t('liveModeExternal')}</span>
            </button>
          </div>
          <p className="text-xs text-muted mt-2">
            {lForm.mode === 'inside' ? t('liveModeInsideHint') : t('liveModeExternalHint')}
          </p>
        </div>

        {lForm.mode === 'external' && (
          <>
            <InputField
              label={t('liveJoinUrl')}
              value={lForm.joinUrl}
              onChange={handleJoinUrlInput}
              placeholder="https://zoom.us/j/... أو https://teams.microsoft.com/..."
              required
            />
            <div className="field-group">
              <label className="field-label">{t('livePlatform')}</label>
              <select
                value={lForm.platform || 'other'}
                onChange={e => setLForm(p => ({ ...p, platform: e.target.value }))}
                className="field-input"
              >
                <option value="zoom">Zoom</option>
                <option value="teams">Microsoft Teams</option>
                <option value="youtube">YouTube</option>
                <option value="meet">Google Meet</option>
                <option value="facebook">Facebook</option>
                <option value="discord">Discord</option>
                <option value="other">{t('livePlatformOther')}</option>
              </select>
              <p className="text-xs text-muted mt-1 flex items-center gap-2">
                <i className="fas fa-wand-magic-sparkles text-pri" />{t('livePlatformAutoDetect')}
              </p>
            </div>
          </>
        )}
        <div className="flex gap-4 mt-6">
          <button onClick={handleSaveL} className="btn btn-pri flex-1"><i className="fas fa-save" />{t('save')}</button>
          <button onClick={() => setLiveModal({ open: false, type: '', data: null })} className="btn btn-ghost flex-1">{t('cancel')}</button>
        </div>
      </Modal>

      {/* v54 — نافذة تعديل بيانات الطالب (نطاق مقررات المعلم) */}
      <Modal
        isOpen={studentModal.open}
        onClose={() => setStudentModal({ open: false, data: null })}
        title={t('editStudent')}
      >
        <InputField label={t('nameAr')} value={sForm.nameAr} onChange={v => setSForm(p => ({ ...p, nameAr: v }))} required />
        <InputField label={t('nameEn')} value={sForm.nameEn} onChange={v => setSForm(p => ({ ...p, nameEn: v }))} required />
        <div className="grid grid-cols-2 gap-4">
          <InputField label={t('username')} value={sForm.username} onChange={v => setSForm(p => ({ ...p, username: v }))} required />
          <InputField
            label={t('newPassword')}
            value={sForm.password}
            onChange={v => setSForm(p => ({ ...p, password: v }))}
            type="password"
            placeholder={t('passwordResetHint')}
          />
        </div>
        <InputField label={t('email')} value={sForm.email} onChange={v => setSForm(p => ({ ...p, email: v }))} type="email" />
        <div className="flex gap-4 mt-6">
          <button onClick={handleSaveStudent} className="btn btn-pri flex-1"><i className="fas fa-save" />{t('save')}</button>
          <button onClick={() => setStudentModal({ open: false, data: null })} className="btn btn-ghost flex-1">{t('cancel')}</button>
        </div>
      </Modal>

      {/* v54 — نافذة إعادة تعيين كلمة مرور الطالب (reset مباشر بلا كلمة المرور القديمة) */}
      <Modal
        isOpen={resetModal.open}
        onClose={() => setResetModal({ open: false, id: '', label: '' })}
        title={t('resetPassword')}
      >
        <div className="text-center mb-5">
          <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-acc-50 flex items-center justify-center">
            <i className="fas fa-key text-acc-dark text-2xl" />
          </div>
          <p className="text-dark font-bold text-[15px]">{t('resetPassFor')}</p>
          <p className="text-acc font-extrabold text-[16px] mt-1">{resetModal.label}</p>
        </div>
        <InputField
          label={t('newPassword')}
          value={resetForm.newPassword}
          onChange={v => setResetForm(p => ({ ...p, newPassword: v }))}
          type="password"
          required
        />
        <InputField
          label={t('confirmPassword')}
          value={resetForm.confirm}
          onChange={v => setResetForm(p => ({ ...p, confirm: v }))}
          type="password"
          required
        />
        {/* v91 — الإجبار على تغيير كلمة الرست عند الدخول القادم */}
        <p className="text-acc-dark text-xs font-bold bg-acc-50/60 border border-acc-100 rounded-2xl p-3 leading-relaxed mt-1">
          <i className="fas fa-user-lock me-1.5" />{t('resetForceHint')}
        </p>
        <div className="flex gap-4 mt-6">
          <button onClick={handleResetPass} className="btn btn-pri flex-1"><i className="fas fa-key" />{t('resetPassBtn')}</button>
          <button onClick={() => setResetModal({ open: false, id: '', label: '' })} className="btn btn-ghost flex-1">{t('cancel')}</button>
        </div>
      </Modal>
    </div>
  );
}

// ---- Helper component for adding a recording URL after a session ends ----
function RecordingUrlEditor({ sessionId, onSave, t }) {
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState('');

  if (!editing) {
    return (
      <button onClick={() => setEditing(true)} className="btn btn-ghost btn-sm w-full mt-2">
        <i className="fas fa-plus" />{t('saveRecordingUrl')}
      </button>
    );
  }

  return (
    <div className="mt-2 space-y-2">
      <input
        type="url"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder={t('recordingUrl')}
        className="field-input text-sm"
        autoFocus
      />
      <div className="flex gap-2">
        <button
          onClick={() => { if (url) { onSave(url); setEditing(false); } }}
          className="btn btn-pri btn-sm flex-1"
          disabled={!url}
        >
          <i className="fas fa-save" />{t('save')}
        </button>
        <button onClick={() => setEditing(false)} className="btn btn-ghost btn-sm">
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}
