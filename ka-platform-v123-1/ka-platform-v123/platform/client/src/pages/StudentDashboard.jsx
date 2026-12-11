import { useState, useEffect, useCallback } from 'react';
import React from 'react';
import { useLang } from '../contexts/LangContext';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import Sidebar from '../components/Sidebar';
import Header from '../components/Header';
import StatCard from '../components/StatCard';
import CourseCard from '../components/CourseCard';
import CourseViewer from './student/CourseViewer';
import CheckoutPage from './CheckoutPage';
// v61 — نافذة تفعيل كود الوصول الفردي للمقررات المدفوعة
import AccessCodeModal from '../components/AccessCodeModal';
import StudentTests from './student/StudentTests';
import StudentCertificates from './student/StudentCertificates';
// v30 — أدوات البث الخارجي: أيقونة المنصة واسمها
import { platformIcon, platformName } from '../utils/embed';
// v122.3 — ملخص أرقام المحفظة لكروت التصفح
import { financeApi } from '../lib/financeApi';

// Lazy load LiveStream (it bundles Agora SDK which is large)
const LiveStream = React.lazy(() => import('../components/LiveStream'));

// v122.7 — بطاقة إشعار رقم المحفظة لكروت «نظرة عامة/مقرراتي المسجلة» (نفس عرض
// كارت التصفح CourseCard v122.3): الرقم + الموفّد باسم المنصة، بلا اسم صاحب المحفظة.
function WalletNoticeCard({ notice }) {
  const { t } = useLang();
  if (!notice?.number) return null;
  return (
    <div className="mb-4 border border-em2/40 bg-em2-50 rounded-xl px-4 py-3">
      <p className="text-[11px] font-extrabold text-em2-dark flex items-center gap-1.5 mb-1">
        <i className="fas fa-mobile-screen-button" />
        {t('walletCardNoticeTitle')}{notice.platform ? ` — ${notice.platform}` : ''}
      </p>
      <p dir="ltr" className="text-xl font-black text-em2 tracking-wider select-all leading-none">{notice.number}</p>
      {notice.provider && (
        <p className="text-[11px] text-muted mt-1.5"><i className="fas fa-building-columns me-1" />{notice.provider}</p>
      )}
    </div>
  );
}

export default function StudentDashboard({ onViewChange, isGuest, onExitGuest }) {
  const { lang, t } = useLang();
  const { user, updateUser } = useAuth();
  const { show } = useToast();
  const {
    getAllCourses, getMyEnrollments, enroll, unenroll, getStats,
    getLiveSessions,
    // v122.3 — اسم المنصة من الإعدادات العامة (بديل اسم صاحب المحفظة على الكارت)
    settings,
    // v53 — أمان الحساب: تغيير كلمة المرور واسم المستخدم لصاحب الحساب بنفسه
    changePassword, changeUsername,
    // v54 — تعديل البيانات الشخصية (الاسم والبريد) لصاحب الحساب بنفسه
    updateMyProfile,
  } = useData();

  const [tab, setTab] = useState('overview');
  const [sideOpen, setSideOpen] = useState(false);

  const [allCourses, setAllCourses] = useState([]);
  const [myEnrollments, setMyEnrollments] = useState([]);
  const [stats, setStats] = useState({ enrolled: 0, completed: 0, inProgress: 0, avgProgress: 0 });
  const [liveSessions, setLiveSessions] = useState([]);
  const [activeLive, setActiveLive] = useState(null);
  const [checkoutCourse, setCheckoutCourse] = useState(null);
  // v61 — نافذة تفعيل كود الوصول الفردي (مقرر مدفوع)
  const [codeModalCourse, setCodeModalCourse] = useState(null);
  // عارض محتوى المقرر (دروس + مواد + تحميل) — v4.5
  const [viewingCourse, setViewingCourse] = useState(null);
  // v122.3 — إشعار رقم المحفظة على كارت المقرر بصفحة التصفح (عام — يعمل للضيف):
  // خريطة courseId ← { number, provider } من نقطة عامة بلا توثيق؛ فشلها محايد
  // (الكروت تبقى بلا إشعار) ولا يظهر للمقررات المجانية شيء أصلاً.
  const [walletBrief, setWalletBrief] = useState({});
  useEffect(() => {
    let alive = true;
    financeApi.getWalletBrief()
      .then((d) => { if (alive && d && typeof d.wallets === 'object') setWalletBrief(d.wallets || {}); })
      .catch(() => { /* محايد — بلا إشعار */ });
    return () => { alive = false; };
  }, []);
  const walletNoticeFor = (c) => {
    // v122.7 — أُسقط شرط priceNumeric>0: كائنات «مقرراتي» (enrollments) تصل بلا
    // سعر رقمي فكان الإشعار يختفي من «نظرة عامة/مقرراتي» رغم ضبط المحفظة.
    // خريطة wallet-brief من الخادم تقتصر أصلًا على المدفوعة المنشورة بوسيلة مفعّلة،
    // والتحقق هنا مجرد حارس (مجاني صريح ← لا إشعار).
    if (!c || c.isFree === true) return null;
    const w = walletBrief[c.id];
    if (!w?.number) return null;
    return { number: w.number, provider: w.provider || null, platform: settings?.platformName?.[lang] || null };
  };

  const refresh = useCallback(async () => {
    try {
      // 1) Endpoint عام — يعمل للضيف والمستخدم المسجل
      const courses = await getAllCourses();
      setAllCourses(courses);

      // 2) وضع الضيف (أو لا توجد جلسة): قيم افتراضية بدون نداءات محمية
      //    (النداءات المحمية كانت ترجع 401 وتفتح سلسلة الأخطاء)
      if (isGuest || !user) {
        setMyEnrollments([]);
        setStats({ enrolled: 0, completed: 0, inProgress: 0, avgProgress: 0 });
        setLiveSessions([]);
        return;
      }

      // 3) المستخدم المسجل: نداءات الحساب الخاصة به
      const [enrs, st] = await Promise.all([getMyEnrollments(), getStats('student')]);
      setMyEnrollments(enrs);
      setStats(st);
      // Also load live sessions for enrolled courses
      try {
        const sessions = await getLiveSessions();
        setLiveSessions(sessions);
      } catch (e) { console.error('Failed to load live sessions:', e); }
    } catch (err) {
      // لا توست على 401 (ضيف/جلسة منتهية) — كان سبب الحلقة اللانهائية
      if (err?.response?.status !== 401) show(t('error'), 'error');
    }
    // ملاحظة: show و t مستبعدتان عمداً من الاعتماديات — تغير هويتهما مع كل
    // توست كان يعيد تشغيل هذا الـ effect بلا نهاية (سبب حلقة الأخطاء)
  }, [getAllCourses, getMyEnrollments, getStats, getLiveSessions, isGuest, user?.id]);

  useEffect(() => { refresh(); }, [refresh]);

  const tabs = [
    { id: 'overview', icon: 'fa-th-large', label: t('overview') },
    { id: 'enrolled', icon: 'fa-book-open', label: t('myEnrolled') },
    { id: 'browse', icon: 'fa-compass', label: t('browse') },
    { id: 'tests', icon: 'fa-clipboard-question', label: t('tests') },
    { id: 'certificates', icon: 'fa-award', label: lang === 'ar' ? 'شهاداتي' : 'Certificates' },
    { id: 'live', icon: 'fa-broadcast-tower', label: t('liveSessions') },
  ];
  // v53 — تبويب «حسابي»: كلمة المرور + اسم المستخدم (للمسجلين فقط — لا للضيف)
  if (!isGuest && user) {
    tabs.push({ id: 'account', icon: 'fa-user-gear', label: lang === 'ar' ? 'حسابي' : 'My Account' });
  }

  const isEnrolled = (courseId) => myEnrollments.some(e => e.course.id === courseId);

  // ==========================================================================
  // v53 — أمان الحساب: تغيير كلمة المرور واسم المستخدم (تبويب «حسابي»)
  // ==========================================================================
  const [passForm, setPassForm] = useState({ currentPassword: '', newP: '', confirm: '' });
  const [passBusy, setPassBusy] = useState(false);
  const [userForm, setUserForm] = useState({ currentPassword: '', username: '' });
  const [userBusy, setUserBusy] = useState(false);

  const handleChangePassword = async () => {
    if (!passForm.currentPassword || !passForm.newP) {
      show(lang === 'ar' ? 'أدخل كلمة المرور الحالية والجديدة' : 'Enter current and new password', 'error');
      return;
    }
    if (passForm.newP.length < 6) {
      show(lang === 'ar' ? 'كلمة المرور الجديدة 6 أحرف على الأقل' : 'New password must be at least 6 characters', 'error');
      return;
    }
    if (passForm.newP !== passForm.confirm) {
      show(lang === 'ar' ? 'تأكيد كلمة المرور لا يطابق' : 'Password confirmation does not match', 'error');
      return;
    }
    setPassBusy(true);
    try {
      await changePassword(passForm.currentPassword, passForm.newP);
      show(lang === 'ar' ? 'تم تغيير كلمة المرور بنجاح' : 'Password changed successfully', 'success');
      setPassForm({ currentPassword: '', newP: '', confirm: '' });
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setPassBusy(false);
    }
  };

  const handleChangeUsername = async () => {
    const clean = (userForm.username || '').trim();
    if (!userForm.currentPassword || !clean) {
      show(lang === 'ar' ? 'أدخل كلمة المرور الحالية واسم المستخدم الجديد' : 'Enter current password and new username', 'error');
      return;
    }
    if (clean.length < 3 || clean.length > 40 || /[\u0000-\u001f\u007f<>@]/.test(clean)) {
      // v70 — المسافات والرموز مسموحة (نفس قاعدة الخادم)؛ المحظور فقط @ < > ومحارف التحكم
      show(lang === 'ar' ? 'اسم المستخدم: 3-40 محرفاً — مسموح بالمسافات والرموز عدا @ و < و >' : 'Username: 3-40 characters — spaces and symbols allowed except @, < and >', 'error');
      return;
    }
    if (clean === user?.username) {
      show(lang === 'ar' ? 'الاسم الجديد مطابق للحالي' : 'New username is the same as the current one', 'error');
      return;
    }
    setUserBusy(true);
    try {
      await changeUsername(userForm.currentPassword, clean);
      updateUser({ username: clean });
      show(lang === 'ar' ? 'تم تغيير اسم المستخدم — استخدمه في الدخول القادم' : 'Username changed — use it on your next login', 'success');
      setUserForm({ currentPassword: '', username: '' });
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setUserBusy(false);
    }
  };

  // ==========================================================================
  // v54 — تعديل البيانات الشخصية (الاسم بالعربي/الإنجليزي + البريد) لصاحب الحساب
  // ==========================================================================
  const [profileForm, setProfileForm] = useState({
    nameAr: user?.nameAr || '', nameEn: user?.nameEn || '', email: user?.email || '',
    phone: user?.phone || '', nationalId: user?.nationalId || '', // v122.5
  });
  const [profileBusy, setProfileBusy] = useState(false);

  // مزامنة النموذج إذا تغيرت بيانات الحساب (دخول/تحديث من مكان آخر)
  useEffect(() => {
    if (user) {
      setProfileForm({ nameAr: user.nameAr || '', nameEn: user.nameEn || '', email: user.email || '', phone: user.phone || '', nationalId: user.nationalId || '' });
    }
  }, [user?.id]);

  const handleSaveProfile = async () => {
    if (!profileForm.nameAr.trim()) {
      show(lang === 'ar' ? 'الاسم بالعربي مطلوب' : 'Arabic name is required', 'error');
      return;
    }
    const email = (profileForm.email || '').trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      show(lang === 'ar' ? 'البريد الإلكتروني غير صالح' : 'Invalid email address', 'error');
      return;
    }
    setProfileBusy(true);
    try {
      const phone = (profileForm.phone || '').trim();
      const nationalId = (profileForm.nationalId || '').trim();
      await updateMyProfile({
        nameAr: profileForm.nameAr.trim(),
        nameEn: (profileForm.nameEn || '').trim() || profileForm.nameAr.trim(),
        email,
        phone,
        nationalId,
      });
      updateUser({
        nameAr: profileForm.nameAr.trim(),
        nameEn: (profileForm.nameEn || '').trim() || profileForm.nameAr.trim(),
        email,
        phone,
        nationalId,
      });
      show(lang === 'ar' ? 'تم تحديث بياناتك بنجاح' : 'Profile updated successfully', 'success');
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setProfileBusy(false);
    }
  };
  // ==========================================================================

  const handleEnroll = async (course) => {
    // v122.4 — إعادة منطق v121-2: !isFree && priceNumeric>0 لتمييز المدفوع.
    if (!course.isFree && course.priceNumeric > 0) {
      setCheckoutCourse(course);
      return;
    }
    // Free course: enroll directly
    try {
      await enroll(course.id);
      show(t('success'));
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleUnenroll = async (courseId) => {
    try {
      await unenroll(courseId);
      show(t('success'));
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // b6 — إجراء كارت التصفح: المسجل يفتح المحتوى مباشرة، المجاني يسجل ثم يفتح،
  // المدفوع يذهب للدفع، والضيف تُعرض له رسالة دخول بدل خطأ 401 صامت
  const handleBrowseAction = async (c) => {
    if (isEnrolled(c.id)) { setViewingCourse(c); return; }
    if (isGuest || !user) {
      show(
        lang === 'ar'
          ? 'سجّل الدخول أو أنشئ حساباً أولاً للتسجيل في المقررات'
          : 'Login or create an account first to enroll in courses'
      );
      return;
    }
    if (!c.isFree && c.priceNumeric > 0) { setCheckoutCourse(c); return; } // v122.4 — منطق v121-2
    try {
      await enroll(c.id);
      show(t('success'));
      setViewingCourse(c);
      refresh();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const studentName = user ? (lang === 'ar' ? user.nameAr : (user.nameEn || user.nameAr)) : '';

  return (
    <div className="min-h-screen bg-surface main-content transition-all">
      {/* b7 — جذر «الشاشة الثابتة»: تبديل أي تبويب يغلق عارض المقرر فوراً
          (كان العارض يبقى مطغياً فوق كل التبويبات ولا خروج إلا زر الرجوع) */}
      <Sidebar items={tabs} activeTab={tab} onTabChange={(id) => { setViewingCourse(null); setTab(id); }} isOpen={sideOpen} onToggle={() => setSideOpen(p => !p)} />
      <Header title={tabs.find(x => x.id === tab)?.label || ''} onMenuToggle={() => setSideOpen(p => !p)} />
      {isGuest && (
        <div className="bg-acc text-white px-6 py-2.5 flex items-center justify-between text-sm font-bold">
          <div className="flex items-center gap-2">
            <i className="fas fa-eye" />
            <span>{lang === 'ar' ? 'أنت تستخدم المنصة كضيف - الموارد محدودة. سجل دخول للوصول الكامل.' : 'You are browsing as guest - limited access. Login for full access.'}</span>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={() => window.location.href = '/'} className="underline hover:no-underline">{lang === 'ar' ? 'تسجيل دخول' : 'Login'}</button>
            {onExitGuest && (
              <button onClick={onExitGuest} className="underline hover:no-underline">{lang === 'ar' ? 'خروج' : 'Exit'}</button>
            )}
          </div>
        </div>
      )}
      <main className="p-6 lg:p-10">
        {/* عارض محتوى المقرر يطغى على التبويبات عند الفتح */}
        {viewingCourse && (
          <CourseViewer
            course={viewingCourse}
            onBack={() => { setViewingCourse(null); refresh(); }}
          />
        )}
        {!viewingCourse && tab === 'overview' && (
          <div className="anim-fade">
            <div className="card-flat p-8 mb-8">
              <div className="flex items-center gap-6">
                <div className="w-20 h-20 rounded-3xl flex items-center justify-center text-white text-3xl font-black shadow-lg" style={{ background: user?.color || '#00A291' }}>
                  {studentName.charAt(0)}
                </div>
                <div>
                  <h2 className="text-2xl font-black text-dark">{t('welcome')}, {studentName}!</h2>
                  <p className="text-muted text-[16px] mt-1">{t('continueLearn')}</p>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 mb-10">
              <StatCard icon="fa-book-open" color="#1B39C9" bgColor="#EEF1FB" label={t('myEnrolled')} value={stats.enrolled} delay={0} accent="#5B72E0" />
              <StatCard icon="fa-spinner" color="#D9C108" bgColor="#FCF9DE" label={t('inProgress') || 'In Progress'} value={stats.inProgress} delay={100} accent="#F5EA0E" />
              <StatCard icon="fa-check-circle" color="#00A291" bgColor="#E6FAF6" label={t('completedCount')} value={stats.completed} delay={200} accent="#00C4AE" />
            </div>
            <h3 className="text-xl font-extrabold text-dark mb-6">{t('myEnrolled')}</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {myEnrollments.map(e => {
                const course = {
                  ...e.course,
                  title: e.course.title,
                  description: e.course.description,
                };
                // v122.7 — إشعار رقم المحفظة على كروت overview مثل كروت التصفح
                const notice = walletNoticeFor(e.course);
                return (
                  <div key={e.id} className="card overflow-hidden">
                    <div className="relative h-44 overflow-hidden">
                      {e.course.image && <img src={e.course.image} alt="" className="w-full h-full object-cover" />}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/40 to-transparent" />
                      <div className="absolute bottom-3 left-3 right-3">
                        <div className="progress-track">
                          <div className="progress-fill" style={{ width: `${e.progress}%` }} />
                        </div>
                        <p className="text-white text-xs font-bold mt-2">{Math.round(e.progress)}% {t('progress') || 'progress'}</p>
                      </div>
                    </div>
                    <div className="p-6">
                      <h4 className="font-extrabold text-dark text-[16px] mb-2 truncate">{e.course.title[lang]}</h4>
                      <p className="text-muted text-sm mb-4">{e.course.teacherName?.[lang]}</p>
                      <div className="flex items-center justify-between text-sm text-muted mb-4">
                        <span><i className="fas fa-play-circle me-2 text-acc" />{e.completedLessons}/{e.totalLessons} {t('lessons')}</span>
                        <span className="text-acc font-extrabold"><i className="fas fa-star me-1" />{e.course.rating?.toFixed?.(1)}</span>
                      </div>
                      {/* v122.7 — إشعار رقم المحفظة (نفس عرض كارت التصفح) */}
                      {notice && <WalletNoticeCard notice={notice} />}
                      <div className="flex gap-2">
                        <button onClick={() => setViewingCourse(e.course)} className="btn btn-pri btn-sm flex-1">
                          <i className="fas fa-book-open" />{t('viewContent')}
                        </button>
                        <button onClick={() => handleUnenroll(e.course.id)} className="btn btn-ghost btn-sm flex-1">
                          <i className="fas fa-times" />{t('unenroll')}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
              {myEnrollments.length === 0 && (
                <div className="col-span-full text-center py-16">
                  <i className="fas fa-book text-5xl text-surface2 mb-4" />
                  <p className="text-muted text-lg">{t('noEnrolled')}</p>
                  <button onClick={() => setTab('browse')} className="btn btn-pri mt-4">
                    <i className="fas fa-compass" />{t('browse')}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {!viewingCourse && tab === 'enrolled' && (
          <div className="anim-fade">
            <h2 className="text-xl font-extrabold text-dark mb-8">{t('myEnrolled')}</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {myEnrollments.map(e => {
                // v122.7 — تحويل إلى جسم كتلي لحساب الإشعار مرة واحدة لكل كارت
                const notice = walletNoticeFor(e.course);
                return (
                  <div key={e.id} className="card overflow-hidden">
                    <div className="relative h-44 overflow-hidden">
                    {e.course.image && <img src={e.course.image} alt="" className="w-full h-full object-cover" />}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/40 to-transparent" />
                    <div className="absolute bottom-3 left-3 right-3">
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${e.progress}%` }} />
                      </div>
                      <p className="text-white text-xs font-bold mt-2">{Math.round(e.progress)}% {t('progress') || 'progress'}</p>
                    </div>
                  </div>
                  <div className="p-6">
                    <h4 className="font-extrabold text-dark text-[16px] mb-2 truncate">{e.course.title[lang]}</h4>
                    <p className="text-muted text-sm mb-4">{e.course.teacherName?.[lang]}</p>
                    <div className="flex items-center justify-between text-sm text-muted mb-4">
                      <span><i className="fas fa-play-circle me-2 text-acc" />{e.completedLessons}/{e.totalLessons} {t('lessons')}</span>
                      <span className="text-acc font-extrabold"><i className="fas fa-star me-1" />{e.course.rating?.toFixed?.(1)}</span>
                    </div>
                    {/* v122.7 — إشعار رقم المحفظة (نفس عرض كارت التصفح) */}
                    {notice && <WalletNoticeCard notice={notice} />}
                    <div className="flex gap-2">
                      <button onClick={() => setViewingCourse(e.course)} className="btn btn-pri btn-sm flex-1">
                        <i className="fas fa-book-open" />{t('viewContent')}
                      </button>
                      <button onClick={() => handleUnenroll(e.course.id)} className="btn btn-ghost btn-sm flex-1">
                        <i className="fas fa-times" />{t('unenroll')}
                      </button>
                    </div>
                  </div>
                </div>
                );
              })}
              {myEnrollments.length === 0 && (
                <div className="col-span-full text-center py-16">
                  <i className="fas fa-book text-5xl text-surface2 mb-4" />
                  <p className="text-muted text-lg">{t('noEnrolled')}</p>
                  <button onClick={() => setTab('browse')} className="btn btn-pri mt-4">
                    <i className="fas fa-compass" />{t('browse')}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {!viewingCourse && tab === 'browse' && (
          <div className="anim-fade">
            <h2 className="text-xl font-extrabold text-dark mb-8">{t('browse')}</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {allCourses.map(c => (
                <CourseCard
                  key={c.id}
                  course={c}
                  showTeacher
                  walletNotice={walletNoticeFor(c)}
                  actionLabel={isEnrolled(c.id) ? t('viewContent') : (!c.isFree && c.priceNumeric > 0 ? t('buyNow') : t('enroll'))}
                  actionColor={isEnrolled(c.id) ? 'btn-acc' : 'btn-pri'}
                  onAction={() => handleBrowseAction(c)}
                />
              ))}
              {allCourses.length === 0 && (
                <p className="text-muted text-lg col-span-full text-center py-16">{t('noData')}</p>
              )}
            </div>
          </div>
        )}

        {!viewingCourse && tab === 'tests' && (
          <div className="anim-fade">
            <StudentTests isGuest={isGuest} />
          </div>
        )}

        {!viewingCourse && tab === 'certificates' && (
          <div className="anim-fade">
            <StudentCertificates isGuest={isGuest} />
          </div>
        )}

        {!viewingCourse && tab === 'live' && (
          <div className="anim-fade">
            {/* If a live session is active, show the LiveStream component */}
            {activeLive ? (
              <div>
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-extrabold text-dark">
                    <i className="fas fa-broadcast-tower text-rose2 me-2" />
                    {t('liveStreamTitle')}{lang === 'ar' ? activeLive.titleAr : (activeLive.titleEn || activeLive.titleAr)}
                  </h2>
                  <button onClick={() => setActiveLive(null)} className="btn btn-ghost btn-sm">
                    <i className="fas fa-arrow-right" />{t('back')}
                  </button>
                </div>
                <React.Suspense fallback={<div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>}>
                  <LiveStream
                    sessionId={activeLive.id}
                    isHost={false}
                    onClose={() => { setActiveLive(null); refresh(); }}
                  />
                </React.Suspense>
              </div>
            ) : (
              <>
                <h2 className="text-xl font-extrabold text-dark mb-8">{t('liveSessions')}</h2>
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
                          <i className="fas fa-user me-1" />
                          {s.teacher ? (lang === 'ar' ? s.teacher.nameAr : (s.teacher.nameEn || s.teacher.nameAr)) : '—'}
                        </p>

                        {/* v30 — شارة منصة البث الخارجية (Zoom/Teams/YouTube/Meet…) */}
                        {s.joinUrl && (
                          <p className="text-xs mb-4 flex items-center gap-2 text-pri font-bold">
                            <i className={`${platformIcon(s.platform)} me-1`} />
                            {platformName(s.platform, lang)}
                          </p>
                        )}

                        {s.joinUrl && (s.status === 'live' || s.status === 'scheduled') ? (
                          /* v30 — جلسة خارجية: الطالب ينضم بالضغط على الرابط */
                          <a
                            href={s.joinUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`btn btn-sm w-full ${s.status === 'live' ? 'btn-danger' : 'btn-pri'}`}
                          >
                            <i className={`${platformIcon(s.platform)}`} />{s.status === 'live' ? t('joinExternalLive') : t('openStreamLink')}
                          </a>
                        ) : (
                          <>
                            {s.status === 'live' && (
                              <button onClick={() => setActiveLive(s)} className="btn btn-pri btn-sm w-full">
                                <i className="fas fa-broadcast-tower" />{t('joinLive')}
                              </button>
                            )}
                            {s.status === 'scheduled' && (
                              <div className="text-center text-muted text-sm py-3">
                                <i className="fas fa-clock me-1" />
                                {new Date(s.scheduledAt).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US')}
                              </div>
                            )}
                          </>
                        )}
                        {s.status === 'ended' && s.recordingUrl && (
                          <a href={s.recordingUrl} target="_blank" rel="noopener noreferrer" className="btn btn-acc btn-sm w-full">
                            <i className="fas fa-play" />{t('watchRecording')}
                          </a>
                        )}
                        {s.status === 'ended' && !s.recordingUrl && (
                          <div className="text-center text-muted text-xs py-3">
                            {t('endedLive')}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {liveSessions.length === 0 && (
                    <div className="col-span-full text-center py-16">
                      <i className="fas fa-broadcast-tower text-5xl text-surface2 mb-4" />
                      <p className="text-muted text-lg">{t('noLiveSessions')}</p>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* v53 — تبويب «حسابي»: بيانات الحساب + تغيير كلمة المرور واسم المستخدم */}
        {!viewingCourse && tab === 'account' && user && (
          <div className="anim-fade max-w-2xl mx-auto">
            {/* بطاقة التعريف */}
            <div className="card-flat p-8 mb-6">
              <div className="flex items-center gap-6">
                <div
                  className="w-20 h-20 rounded-3xl flex items-center justify-center text-white text-3xl font-black shadow-lg shrink-0"
                  style={{ background: user.color || '#1B39C9' }}
                >
                  {(user.nameAr || user.username || '?').charAt(0)}
                </div>
                <div className="min-w-0">
                  <h3 className="text-xl font-black text-dark truncate">{user.nameAr || user.username}</h3>
                  <p className="text-muted text-sm mt-1 truncate">{user.email}</p>
                  <p className="text-muted/70 text-sm mt-0.5 font-mono">@{user.username}</p>
                </div>
              </div>
            </div>

            {/* v54 — تعديل البيانات الشخصية (الاسم والبريد) */}
            <div className="card-flat p-8 mb-6">
              <h3 className="font-extrabold text-dark mb-1">
                <i className="fas fa-user-pen text-pri me-2" />
                {lang === 'ar' ? 'بياناتي الشخصية' : 'My Personal Data'}
              </h3>
              <p className="text-xs text-muted mb-5">
                {lang === 'ar'
                  ? 'عدّل اسمك وبريدك الإلكتروني — الاسم هو ما يظهر للمعلم في النتائج والشهادات.'
                  : 'Edit your name and email — your name is what teachers see in results and certificates.'}
              </p>
              <input
                type="text"
                className="field-input mb-3"
                placeholder={lang === 'ar' ? 'الاسم بالعربي' : 'Name (Arabic)'}
                value={profileForm.nameAr}
                onChange={e => setProfileForm(p => ({ ...p, nameAr: e.target.value }))}
              />
              <input
                type="text"
                className="field-input mb-3"
                placeholder={lang === 'ar' ? 'الاسم بالإنجليزي' : 'Name (English)'}
                value={profileForm.nameEn}
                onChange={e => setProfileForm(p => ({ ...p, nameEn: e.target.value }))}
              />
              <input
                type="email" dir="ltr"
                className="field-input mb-3"
                placeholder={lang === 'ar' ? 'البريد الإلكتروني' : 'Email address'}
                value={profileForm.email}
                onChange={e => setProfileForm(p => ({ ...p, email: e.target.value }))}
              />
              <input
                type="tel" dir="ltr"
                className="field-input mb-3"
                placeholder={t('phone')}
                value={profileForm.phone}
                onChange={e => setProfileForm(p => ({ ...p, phone: e.target.value }))}
              />
              <input
                type="text" dir="ltr"
                className="field-input mb-4"
                placeholder={t('nationalId')}
                value={profileForm.nationalId}
                onChange={e => setProfileForm(p => ({ ...p, nationalId: e.target.value }))}
              />
              <button onClick={handleSaveProfile} disabled={profileBusy} className="btn btn-pri w-full">
                {profileBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-save" />}
                {lang === 'ar' ? 'حفظ التعديلات' : 'Save Changes'}
              </button>
            </div>

            {/* تغيير كلمة المرور */}
            <div className="card-flat p-8 mb-6">
              <h3 className="font-extrabold text-dark mb-1">
                <i className="fas fa-lock text-pri me-2" />
                {lang === 'ar' ? 'تغيير كلمة المرور' : 'Change Password'}
              </h3>
              <p className="text-xs text-muted mb-5">
                {lang === 'ar'
                  ? '6 أحرف على الأقل. ستبقى مسجلاً في هذا الجهاز بعد التغيير.'
                  : 'At least 6 characters. You stay signed in on this device after changing.'}
              </p>
              <input
                type="password" autoComplete="current-password"
                className="field-input mb-3" dir="ltr"
                placeholder={lang === 'ar' ? 'كلمة المرور الحالية' : 'Current password'}
                value={passForm.currentPassword}
                onChange={e => setPassForm(p => ({ ...p, currentPassword: e.target.value }))}
              />
              <input
                type="password" autoComplete="new-password"
                className="field-input mb-3" dir="ltr"
                placeholder={lang === 'ar' ? 'كلمة المرور الجديدة' : 'New password'}
                value={passForm.newP}
                onChange={e => setPassForm(p => ({ ...p, newP: e.target.value }))}
              />
              <input
                type="password" autoComplete="new-password"
                className="field-input mb-4" dir="ltr"
                placeholder={lang === 'ar' ? 'تأكيد كلمة المرور الجديدة' : 'Confirm new password'}
                value={passForm.confirm}
                onChange={e => setPassForm(p => ({ ...p, confirm: e.target.value }))}
              />
              <button onClick={handleChangePassword} disabled={passBusy} className="btn btn-pri w-full">
                {passBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-key" />}
                {lang === 'ar' ? 'حفظ كلمة المرور' : 'Save Password'}
              </button>
            </div>

            {/* تغيير اسم المستخدم */}
            <div className="card-flat p-8">
              <h3 className="font-extrabold text-dark mb-1">
                <i className="fas fa-at text-acc me-2" />
                {lang === 'ar' ? 'تغيير اسم المستخدم' : 'Change Username'}
              </h3>
              <p className="text-xs text-muted mb-5">
                {lang === 'ar'
                  ? '3-40 محرفاً — مسموح بالمسافات والرموز عدا @ و < و >. سيكون اسم دخولك الجديد — تأكد من حفظه.'
                  : '3-40 characters — spaces & symbols allowed except @, < and >. This becomes your login name — keep it safe.'}
              </p>
              <input
                type="text" autoComplete="username"
                className="field-input mb-3" dir="ltr"
                placeholder={lang === 'ar' ? 'اسم المستخدم الجديد' : 'New username'}
                value={userForm.username}
                onChange={e => setUserForm(p => ({ ...p, username: e.target.value }))}
              />
              <input
                type="password" autoComplete="current-password"
                className="field-input mb-4" dir="ltr"
                placeholder={lang === 'ar' ? 'كلمة المرور الحالية (للتأكيد)' : 'Current password (to confirm)'}
                value={userForm.currentPassword}
                onChange={e => setUserForm(p => ({ ...p, currentPassword: e.target.value }))}
              />
              <button onClick={handleChangeUsername} disabled={userBusy} className="btn btn-acc w-full">
                {userBusy ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-user-pen" />}
                {lang === 'ar' ? 'حفظ اسم المستخدم' : 'Save Username'}
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Checkout page (full-screen overlay) */}
      {checkoutCourse && (
        <CheckoutPage
          course={checkoutCourse}
          onSuccess={() => {
            setCheckoutCourse(null);
            refresh();
            show(t('paymentSuccess'), 'success');
          }}
          onCancel={() => setCheckoutCourse(null)}
        />
      )}

      {/* v61 — نافذة تفعيل كود الوصول الفردي (من صفحة الدفع أو غيرها) */}
      {codeModalCourse && (
        <AccessCodeModal
          course={codeModalCourse}
          onSuccess={() => {
            const c = codeModalCourse;
            setCodeModalCourse(null);
            refresh();
            // افتح المقرر فور التفعيل — الطالب دخل فعلاً (الخادم سجّله)
            setViewingCourse(c);
          }}
          onCancel={() => setCodeModalCourse(null)}
        />
      )}
    </div>
  );
}
