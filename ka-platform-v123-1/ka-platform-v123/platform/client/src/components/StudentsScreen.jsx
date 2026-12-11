import { useState, useEffect, useCallback, useMemo } from 'react';
import { useLang } from '../contexts/LangContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import Modal from './Modal';
import BulkPasswordModal from './BulkPasswordModal'; // v79 — الرست/التعديل الجماعي بالتشيك بوكس
import ImportUsersModal from './ImportUsersModal'; // v86 — استيراد الحسابات من إكسل
import TrashModal from './TrashModal'; // v86 — سلة المحذوفات (حذف ناعم 30 يوماً + لقطة Drive)
import SortHeader, { applySort, nextSort } from './SortHeader'; // v81 — إعادة ترتيب الطلبة من رأس الجدول
import { apiErrorMessage } from '../lib/api'; // v88 — رسائل نصية آمنة (علاج انهيار React #31)

/**
 * v62 — شاشة «إدارة الطلاب» المستقلة (بلا المرور عبر المقررات)
 * ============================================================
 * طلب المالك: إدارة الطلاب تاسك بمفردها وليست تحت كل مقرر — البحث عن طالب
 * يكون من شاشة مستقلة مباشرة (بالاسم/اسم المستخدم/البريد)، وصفحة الطالب
 * تعرض كل المقررات المنضم لها مع: نوع المقرر (مجاني/مدفوع)، تاريخ الانضمام،
 * انتهاء الوصول، وتاريخ صلاحية الكود في المقررات المدفوعة وهكذا.
 *
 *   المستوى 1: دليل الطلاب (بحث عام + جدول الحسابات + عدّاد المقررات)
 *   المستوى 2: ملف الطالب — بطاقة الحساب + كل مقرراته بتواريخها وحالة
 *              الوصول للمدفوع (كود سارٍ/منتهي/لم يُفعّل/موقوف/دفع/منحة قديمة)
 *
 * mode="admin": إضافة/تعديل/reset/حذف الحساب (تُدار من لوحة الأدمن بالأحداث)
 * mode="teacher": طلاب مقرراته فقط (نطاق الخادم v54) + تعديل/reset + إزالة من المقرر
 */

// تلوين شارة التقييم حسب النسبة (نظام تقديرات مصري قياسي — مثل كشف الدرجات)
function evalTone(score) {
  if (score === null || score === undefined) {
    return { chip: 'bg-surface2 text-muted', bar: 'bg-surface2', icon: 'fa-minus' };
  }
  if (score >= 90) return { chip: 'bg-em2-50 text-em2-dark', bar: 'bg-em2', icon: 'fa-star' };
  if (score >= 80) return { chip: 'bg-em2-50 text-em2-dark', bar: 'bg-em2', icon: 'fa-thumbs-up' };
  if (score >= 70) return { chip: 'bg-pri-50 text-pri', bar: 'bg-pri', icon: 'fa-check' };
  if (score >= 60) return { chip: 'bg-acc-50 text-acc-dark', bar: 'bg-acc', icon: 'fa-check' };
  if (score >= 50) return { chip: 'bg-amber-50 text-amber-600', bar: 'bg-amber-400', icon: 'fa-triangle-exclamation' };
  return { chip: 'bg-rose2-50 text-rose2', bar: 'bg-rose2', icon: 'fa-circle-xmark' };
}

export default function StudentsScreen({
  mode = 'admin',          // 'admin' | 'teacher'
  refreshSignal = 0,       // يرتفع بعد أي تعديل/حذف حساب من نوافذ لوحة الأدمن
  onAddAccount,            // admin: () => void
  onEditAccount,           // admin/teacher(v54): (student) => void
  onResetPassword,         // admin/teacher(v54): (id, label) => void
  onDeleteAccount,         // admin: (student) => void
  onAccountsChanged,       // v84 — admin: () => void (يزال جماعي: مزامنة عدادات اللوحة)
}) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const { getStudentsDirectory, getStudentProfile, removeStudentFromCourse, bulkDeleteStudents } = useData();
  const isAdmin = mode === 'admin';
  const { bulkDeleteMyStudents } = useData(); // v85 — نقطة المعلم لنطاق طلابه (الجماعي فقط)
  // v86 — نافذتا الاستيراد من إكسل وسلة المحذوفات (متاحتان للمالك/الأدمن/المعلم)
  const [importOpen, setImportOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);

  // ── المستوى 1: دليل الطلاب ──
  const [students, setStudents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(null);
  const [search, setSearch] = useState('');
  // v81 — الفرز من رأس الجدول: نقرة تصاعدي ← نقرة تنازلي ← نقرة رجوع للترتيب الأصلي
  const [sort, setSort] = useState({ key: null, dir: null });
  const onSortClick = useCallback((k) => setSort((p) => nextSort(p, k)), []);

  // ── المستوى 2: ملف الطالب ──
  const [profileId, setProfileId] = useState(null);
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState(null);
  const [copiedCode, setCopiedCode] = useState(null);
  const [removeConfirm, setRemoveConfirm] = useState(null); // { courseId, courseTitle, studentId, studentName }

  // ── v79 — التحديد الجماعي في دليل الطلاب (تشيك بوكس لكل طالب + تحديد الكل)
  // ثم نافذة الرست/تعديل كلمة المرور الجماعية
  const [sel, setSel] = useState(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  // v80 — نطاق النافذة الجماعية: null = المحددون بالتشيك بوكس، { type: 'all' } = كل الطلبة
  const [bulkScope, setBulkScope] = useState(null);

  // ── v84 — الإزالة الجماعية لحسابات الطلاب (طلب المالك) ──
  // delConfirm: null أو { all: true, count } أو { ids: [..], count }
  const [delConfirm, setDelConfirm] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const loadStudents = useCallback(async () => {
    setLoading(true);
    setListError(null);
    try {
      setStudents(await getStudentsDirectory());
    } catch (err) {
      setStudents([]);
      const msg = apiErrorMessage(err, t('error')); // v88 — نص دائماً
      setListError(msg); // v44 — لافتة دائمة برسالة الخادم الحقيقية + إعادة محاولة
      if (err?.response?.status !== 401) show(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [getStudentsDirectory, show, t]);

  const loadProfile = useCallback(async (studentId) => {
    setProfileLoading(true);
    setProfileError(null);
    try {
      setProfile(await getStudentProfile(studentId));
    } catch (err) {
      setProfile(null);
      const msg = apiErrorMessage(err, t('error')); // v88 — نص دائماً
      setProfileError(msg);
      if (err?.response?.status !== 401) show(msg, 'error');
    } finally {
      setProfileLoading(false);
    }
  }, [getStudentProfile, show, t]);

  useEffect(() => { loadStudents(); }, [loadStudents]);

  // فتح/إغلاق الملف
  const openProfile = useCallback((id) => {
    setProfileId(id);
    setProfile(null);
    setProfileError(null);
    loadProfile(id);
  }, [loadProfile]);
  const closeProfile = useCallback(() => {
    setProfileId(null);
    setProfile(null);
    setProfileError(null);
  }, []);

  // مزامنة بعد تعديل/حذف حساب من نوافذ لوحة الأدمن
  useEffect(() => {
    if (refreshSignal > 0) {
      loadStudents();
      if (profileId) loadProfile(profileId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  const fmtDate = (d) => {
    if (!d) return '—';
    try {
      return new Date(d).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US');
    } catch {
      return '—';
    }
  };

  const evalLabel = (score) => {
    if (score === null || score === undefined) return t('evalNoData');
    if (score >= 90) return t('evalExcellent');
    if (score >= 80) return t('evalVeryGood');
    if (score >= 70) return t('evalGood');
    if (score >= 60) return t('evalAcceptable');
    if (score >= 50) return t('evalWeak');
    return t('evalFailing');
  };

  const copyCode = async (code) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      show(t('accessCodeCopied'), 'success');
      setTimeout(() => setCopiedCode(null), 1600);
    } catch { /* الحجب في بعض المتصفحات — لا شيء */ }
  };

  // بحث المستوى 1 (محلي — القائمة كلها في نطاق الدور أصلاً)
  const q = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!q) return students;
    return students.filter((u) =>
      u.username?.toLowerCase().includes(q) ||
      u.email?.toLowerCase().includes(q) ||
      u.name?.ar?.toLowerCase().includes(q) ||
      u.name?.en?.toLowerCase().includes(q)
    );
  }, [students, q]);

  // v81 — الترتيب من الترويسة بعد البحث (الفارغ دائماً في الآخر، والتعادل يحفظ ترتيب الخادم)
  const sorted = useMemo(() => applySort(filtered, sort, (u, key) => {
    switch (key) {
      case 'name': return u.name?.[lang] || u.name?.ar || u.username || '';
      case 'email': return u.email || '';
      case 'courses': return u.coursesCount ?? 0;
      case 'joinDate': return u.joinDate ? (new Date(u.joinDate).getTime() || null) : null;
      default: return null;
    }
  }, lang), [filtered, sort, lang]);

  // إحصاءات المستوى 1
  const dirStats = useMemo(() => {
    const enrolled = students.filter((u) => (u.coursesCount || 0) > 0).length;
    return { total: students.length, enrolled };
  }, [students]);

  // ── v79 — مساعدو التحديد الجماعي في دليل الطلاب ──
  const toggleSel = (id) => setSel(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  // تحديد الكل على المعروض بعد البحث — «اختيار جميع الطلبة» للمالك
  const allSelected = filtered.length > 0 && filtered.every((u) => sel.has(u.id));
  const toggleAll = () => {
    setSel(allSelected ? new Set() : new Set(filtered.map((u) => u.id)));
  };
  // قائمة المحددين بأسمائهم للنافذة الجماعية (التحديد لا يزول بالبحث)
  const bulkList = useMemo(
    () => students.filter((u) => sel.has(u.id)).map((u) => ({ id: u.id, name: u.name?.ar || u.username, username: u.username })),
    [students, sel]
  );

  const handleRemoveFromCourse = async () => {
    if (!removeConfirm) return;
    try {
      await removeStudentFromCourse(removeConfirm.courseId, removeConfirm.studentId);
      show(t('studentRemoved'), 'success');
      const sid = removeConfirm.studentId;
      setRemoveConfirm(null);
      loadProfile(sid); // تحديث الملف بعد الإزالة
    } catch (err) {
      show(err?.response?.data?.error || t('error'), 'error');
    }
  };

  // ── v84 — تنفيذ الإزالة الجماعية (المحددون أو كل الطلبة) ثم تحديث القائمة ومزامنة اللوحة ──
  const handleBulkDelete = async () => {
    if (!delConfirm || deleting) return;
    setDeleting(true);
    try {
      const payload = delConfirm.all ? { all: true } : { ids: delConfirm.ids };
      const r = await (isAdmin
        ? bulkDeleteStudents(payload) // v84 — المالك/الأدمن عبر /users/bulk-delete
        : bulkDeleteMyStudents(payload)); // v85 — المعلم عبر /users/my-students/bulk-delete في نطاق طلابه
      const n = r?.trashed ?? r?.deleted ?? 0;
      const skipped = r?.skipped?.length || 0;
      show(lang === 'ar'
        ? `نُقل ${n} من الطلبة إلى سلة المحذوفات${skipped ? ` — تم تجاهل ${skipped} خارج النطاق` : ''}`
        : `Moved ${n} student${n === 1 ? '' : 's'} to trash${skipped ? ` — ${skipped} skipped` : ''}`, 'success');
      setDelConfirm(null);
      setSel(new Set());
      loadStudents();
      onAccountsChanged?.(); // مزامنة لوحة الأدمن (عدادات الطلاب)
    } catch (err) {
      show(err?.response?.data?.error || t('error'), 'error');
    } finally {
      setDeleting(false);
    }
  };

  // ══════════════════════ المستوى 2: ملف الطالب ══════════════════════
  if (profileId) {
    const u = profile?.user;
    const sum = profile?.summary;
    return (
      <div className="anim-fade">
        {/* العودة للدليل */}
        <button onClick={closeProfile} className="btn btn-ghost btn-sm mb-4">
          <i className={`fas fa-arrow-${lang === 'ar' ? 'right' : 'left'}`} />{t('backToAllStudents')}
        </button>

        {profileLoading && (
          <div className="card-flat p-16 text-center">
            <i className="fas fa-spinner fa-spin text-pri text-3xl" />
          </div>
        )}

        {/* v44 — لافتة فشل جلب الملف: رسالة الخادم الحقيقية + إعادة محاولة */}
        {profileError && !profileLoading && (
          <div className="card-flat p-4 mb-5 flex items-center justify-between gap-3 flex-wrap" style={{ border: '1px solid #F5EA0E', background: '#FCF9DE' }}>
            <p className="text-sm font-bold" style={{ color: '#6E5F04' }}>
              <i className="fas fa-triangle-exclamation me-2" />
              {t('studentLoadFail')} {profileError}
            </p>
            <button onClick={() => loadProfile(profileId)} className="btn btn-ghost btn-sm shrink-0">
              <i className="fas fa-rotate-right" />{lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}
            </button>
          </div>
        )}

        {profile && u && (
          <>
            {/* ── بطاقة الحساب ── */}
            <div className="card-flat p-6 mb-5 flex items-center gap-5 flex-wrap">
              <div
                className="w-20 h-20 rounded-2xl flex items-center justify-center text-white font-black text-3xl shrink-0"
                style={{ background: u.color || '#1B39C9' }}
              >
                {(u.name?.ar || 'U').charAt(0)}
              </div>
              <div className="flex-1 min-w-[220px]">
                <h3 className="text-xl font-extrabold text-dark">{u.name?.[lang]}</h3>
                <p className="text-muted text-sm mt-1 font-mono">@{u.username}</p>
                <p className="text-muted text-sm mt-0.5">
                  <i className="fas fa-envelope me-1" />{u.email || '—'}
                  <span className="mx-3 text-surface2">|</span>
                  <i className="fas fa-calendar me-1" />{t('joinDate')}: {fmtDate(u.joinDate)}
                </p>
                <p className="text-muted text-sm mt-0.5">
                  <i className="fas fa-phone me-1" />{u.phone || '—'}
                  <span className="mx-3 text-surface2">|</span>
                  <i className="fas fa-id-card me-1" />{u.nationalId || '—'}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {onEditAccount && (
                  <button onClick={() => onEditAccount({ id: u.id, nameAr: u.name.ar, nameEn: u.name.en, username: u.username, email: u.email, phone: u.phone, nationalId: u.nationalId, color: u.color })} className="btn btn-acc btn-sm">
                    <i className="fas fa-pen" />{t('editStudent')}
                  </button>
                )}
                {onResetPassword && (
                  <button onClick={() => onResetPassword(u.id, u.name?.ar)} className="btn btn-ghost btn-sm">
                    <i className="fas fa-key" />{t('resetPassword')}
                  </button>
                )}
                {isAdmin && onDeleteAccount && (
                  <button
                    onClick={() => onDeleteAccount({ id: u.id, nameAr: u.name.ar, nameEn: u.name.en })}
                    className="btn btn-danger btn-sm"
                  >
                    <i className="fas fa-trash" />{t('deleteStudent')}
                  </button>
                )}
              </div>
            </div>

            {/* ── شارات الملخص ── */}
            <div className="flex items-center gap-3 mb-6 flex-wrap">
              <span className="bg-pri-50 text-pri px-4 py-1.5 rounded-xl text-sm font-extrabold">
                <i className="fas fa-book me-2" />{sum?.courses || 0} {t('profileCoursesCount')}
              </span>
              <span className="bg-em2-50 text-em2-dark px-4 py-1.5 rounded-xl text-sm font-extrabold">
                <i className="fas fa-unlock me-2" />{t('freeCoursesLbl')}: {sum?.free || 0}
              </span>
              <span className="bg-amber-50 text-amber-600 px-4 py-1.5 rounded-xl text-sm font-extrabold">
                <i className="fas fa-lock me-2" />{t('paidCoursesLbl')}: {sum?.paid || 0}
              </span>
              <span className="bg-surface2 text-dark2 px-4 py-1.5 rounded-xl text-sm font-extrabold">
                <i className="fas fa-chart-line me-2 text-pri" />{t('profileAvgProgress')}: {sum?.avgProgress || 0}%
              </span>
            </div>

            {/* ── المقررات المنضم لها ── */}
            <h4 className="text-lg font-extrabold text-dark mb-4">
              <i className="fas fa-layer-group text-pri me-2" />{t('profileCourses')}
            </h4>

            {(profile.enrollments || []).length === 0 && (
              <div className="card-flat p-16 text-center">
                <i className="fas fa-book text-4xl text-surface2 block mb-3" />
                <p className="text-muted text-lg">{t('noCoursesYet')}</p>
              </div>
            )}

            <div className="space-y-4">
              {(profile.enrollments || []).map((en) => (
                <ProfileCourseCard
                  key={en.enrollmentId}
                  en={en}
                  lang={lang}
                  t={t}
                  fmtDate={fmtDate}
                  evalLabel={evalLabel}
                  copiedCode={copiedCode}
                  onCopyCode={copyCode}
                  onRemove={() => setRemoveConfirm({
                    courseId: en.course.id,
                    courseTitle: en.course.title?.[lang],
                    studentId: u.id,
                    studentName: u.name?.[lang],
                  })}
                />
              ))}
            </div>

            {profile.evaluationUnavailable && (
              <p className="text-muted text-xs mt-5">
                <i className="fas fa-circle-info me-1" />{t('evalUnavailableNote')}
              </p>
            )}
          </>
        )}

        {/* تأكيد الإزالة من المقرر */}
        <Modal isOpen={!!removeConfirm} onClose={() => setRemoveConfirm(null)} title={isAdmin ? t('manageStudents') : t('myStudents')}>
          <div className="text-center py-4">
            <div className="w-20 h-20 mx-auto mb-5 rounded-full bg-rose2-50 flex items-center justify-center">
              <i className="fas fa-user-minus text-rose2 text-3xl" />
            </div>
            <p className="text-dark text-[16px] font-bold leading-relaxed mb-2">{removeConfirm?.studentName}</p>
            <p className="text-muted text-sm mb-2">{removeConfirm?.courseTitle}</p>
            <p className="text-muted text-sm mb-8">{t('removeStudentQ')}</p>
            <div className="flex gap-4">
              <button onClick={handleRemoveFromCourse} className="btn btn-danger flex-1">{t('yes')}</button>
              <button onClick={() => setRemoveConfirm(null)} className="btn btn-ghost flex-1">{t('no')}</button>
            </div>
          </div>
        </Modal>
      </div>
    );
  }

  // ══════════════════════ المستوى 1: دليل الطلاب ══════════════════════
  return (
    <div className="anim-fade">
      {/* الترويسة */}
      <div className="flex items-center justify-between mb-2 flex-wrap gap-4">
        <h2 className="text-xl font-extrabold text-dark">
          <i className="fas fa-address-book text-pri me-2" />
          {isAdmin ? t('manageStudents') : t('myStudents')}
        </h2>
        <div className="flex items-center gap-3 flex-wrap">
          {isAdmin && onAddAccount && (
            <button onClick={onAddAccount} className="btn btn-ghost">
              <i className="fas fa-user-plus" />{t('addStudent')}
            </button>
          )}
        </div>
      </div>
      <p className="text-muted text-sm mb-6">
        <i className="fas fa-circle-info me-1 text-acc" />
        {t('studentsScreenHint')}
      </p>

      {/* شارات الإحصاء */}
      <div className="flex items-center gap-3 mb-5 flex-wrap">
        <span className="bg-pri-50 text-pri px-4 py-1.5 rounded-xl text-sm font-extrabold">
          <i className="fas fa-users me-2" />{dirStats.total} {t('studentsCount')}
        </span>
        <span className="bg-surface2 text-dark2 px-4 py-1.5 rounded-xl text-sm font-extrabold">
          <i className="fas fa-book me-2 text-pri" />{t('enrolledCount')}: {dirStats.enrolled}
        </span>
      </div>

      {/* البحث العام — بالاسم أو اسم المستخدم أو البريد */}
      <div className="relative mb-4 max-w-md">
        <i className="fas fa-search absolute top-1/2 -translate-y-1/2 start-4 text-muted" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('searchStudents')}
          className="field-input ps-12"
        />
      </div>

      {/* v80 — رست لكل الطلبة: نطاق شامل يحدده الخادم بنطاق صلاحية المستدعي
          (المالك: كل الطلاب، الأدمن: من أنشأهم + المسجلون ذاتياً) — طلب واحد
          بلا تشيك بوكس، مع كلمة افتراضية مؤقتة بفترة صلاحية اختيارية */}
      <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
        <span className="bg-pri-50 text-pri px-4 py-1.5 rounded-xl text-sm font-extrabold">
          <i className="fas fa-users me-2" />{students.length} {t('studentsCount')}
        </span>
        <button
          onClick={() => setImportOpen(true)}
          className="btn btn-ghost btn-sm whitespace-nowrap"
          disabled={loading}
        >
          <i className="fas fa-file-excel text-em2" />{lang === 'ar' ? 'استيراد من إكسل' : 'Import from Excel'}
        </button>
        {/* v86 — سلة المحذوفات: كل الحذوفات هنا قابلة للاستعادة 30 يوماً */}
        <button
          onClick={() => setTrashOpen(true)}
          className="btn btn-ghost btn-sm whitespace-nowrap"
        >
          <i className="fas fa-trash-can text-rose2" />{lang === 'ar' ? 'سلة المحذوفات' : 'Trash'}
        </button>
        <button
          onClick={() => { setBulkScope({ type: 'all' }); setBulkOpen(true); }}
          className="btn btn-ghost btn-sm whitespace-nowrap"
          disabled={loading || students.length === 0}
        >
          <i className="fas fa-key text-pri" />{lang === 'ar' ? 'رست لكل الطلبة' : 'Reset all students'}
        </button>
        {/* v85 — الحذف الجماعي متاح للأدمن والمعلم (النطاق خادمي) */}
        <button
          onClick={() => setDelConfirm({ all: true, count: students.length })}
          className="btn btn-ghost btn-sm whitespace-nowrap text-rose2"
          disabled={loading || students.length === 0}
        >
          <i className="fas fa-trash text-rose2" />{lang === 'ar' ? (isAdmin ? 'حذف كل الطلبة' : 'حذف كل طلابي') : (isAdmin ? 'Delete all students' : 'Delete all my students')}
        </button>
      </div>

      {/* v79 — شريط الإجراء الجماعي: رست/تعديل كلمة المرور للمحددين بالتشيك بوكس */}
      {sel.size > 0 && (
        <div className="card-flat p-4 mb-4 flex items-center justify-between gap-3 flex-wrap border-2 border-pri-100 bg-pri-50/40">
          <span className="font-extrabold text-dark text-sm">
            <i className="fas fa-user-check text-pri me-2" />
            {lang === 'ar' ? `تم تحديد ${sel.size} من الطلبة` : `${sel.size} students selected`}
          </span>
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={() => { setBulkScope(null); setBulkOpen(true); }} className="btn btn-pri btn-sm whitespace-nowrap">
              <i className="fas fa-key" />{lang === 'ar' ? 'رست / تعديل كلمة المرور' : 'Reset / change password'}
            </button>
            {/* v85 — الحذف الجماعي متاح للأدمن والمعلم (النطاق خادمي) */}
            <button onClick={() => setDelConfirm({ ids: [...sel], count: sel.size })} className="btn btn-danger btn-sm whitespace-nowrap">
              <i className="fas fa-trash" />{lang === 'ar' ? 'حذف المحددين' : 'Delete selected'}
            </button>
            <button onClick={() => setSel(new Set())} className="btn btn-ghost btn-sm whitespace-nowrap">
              <i className="fas fa-xmark" />{lang === 'ar' ? 'إلغاء التحديد' : 'Clear selection'}
            </button>
          </div>
        </div>
      )}

      {/* v44 — لافتة فشل جلب القائمة */}
      {listError && (
        <div className="card-flat p-4 mb-5 flex items-center justify-between gap-3 flex-wrap" style={{ border: '1px solid #F5EA0E', background: '#FCF9DE' }}>
          <p className="text-sm font-bold" style={{ color: '#6E5F04' }}>
            <i className="fas fa-triangle-exclamation me-2" />
            {t('studentsLoadFail')} {listError}
          </p>
          <button onClick={loadStudents} className="btn btn-ghost btn-sm shrink-0">
            <i className="fas fa-rotate-right" />{lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      )}

      {/* جدول الطلاب */}
      <div className="card-flat overflow-hidden">
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                {/* v79 — تحديد الكل في دليل الطلاب */}
                <th className="w-10">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    className="w-4 h-4 accent-pri shrink-0 cursor-pointer"
                    title={lang === 'ar' ? 'تحديد الكل' : 'Select all'}
                    aria-label={lang === 'ar' ? 'تحديد كل الطلبة' : 'Select all students'}
                  />
                </th>
                {/* v81 — ترويسة قابلة للنقر لإعادة الترتيب */}
                <SortHeader label={lang === 'ar' ? 'الطالب' : 'Student'} colKey="name" sort={sort} onSort={onSortClick} />
                <SortHeader label={t('email')} colKey="email" sort={sort} onSort={onSortClick} className="hidden md:table-cell" />
                <SortHeader label={t('profileCoursesCount')} colKey="courses" sort={sort} onSort={onSortClick} />
                <SortHeader label={t('joinDate')} colKey="joinDate" sort={sort} onSort={onSortClick} className="hidden lg:table-cell" />
                <th>{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="6" className="text-center py-12"><i className="fas fa-spinner fa-spin text-pri text-2xl" /></td></tr>
              ) : sorted.map((u) => (
                <tr key={u.id} className={profileId === u.id ? 'bg-pri-50/40' : (sel.has(u.id) ? 'bg-pri-50/40' : '')}>
                  {/* v79 — تشيك بوكس اختيار الطالب */}
                  <td>
                    <input
                      type="checkbox"
                      checked={sel.has(u.id)}
                      onChange={() => toggleSel(u.id)}
                      className="w-4 h-4 accent-pri shrink-0 cursor-pointer"
                      aria-label={lang === 'ar' ? `تحديد ${u.name?.ar || u.username}` : `Select ${u.name?.ar || u.username}`}
                    />
                  </td>
                  <td>
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white font-black shrink-0" style={{ background: u.color || '#1B39C9' }}>
                        {(u.name?.ar || 'U').charAt(0)}
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold text-dark text-sm truncate">{u.name?.[lang]}</p>
                        <p className="text-muted text-xs font-mono">@{u.username}</p>
                      </div>
                    </div>
                  </td>
                  <td className="hidden md:table-cell text-dark2 text-sm">
                    <div>{u.email || '—'}</div>
                    {u.phone && <div className="text-xs text-muted"><i className="fas fa-phone me-1" />{u.phone}</div>}
                    {u.nationalId && <div className="text-xs text-muted"><i className="fas fa-id-card me-1" />{u.nationalId}</div>}
                  </td>
                  <td>
                    <span className="bg-pri-50 text-pri px-3 py-1 rounded-xl text-sm font-extrabold">
                      {u.coursesCount || 0}
                    </span>
                  </td>
                  <td className="hidden lg:table-cell text-dark2 text-sm">{fmtDate(u.joinDate)}</td>
                  <td>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => openProfile(u.id)}
                        className="btn btn-pri btn-sm whitespace-nowrap"
                        title={t('viewProfile')}
                      >
                        <i className="fas fa-id-card" />{t('viewProfile')}
                      </button>
                      {onEditAccount && (
                        <button onClick={() => onEditAccount({ id: u.id, nameAr: u.name?.ar, nameEn: u.name?.en, username: u.username, email: u.email, phone: u.phone, nationalId: u.nationalId, color: u.color })} className="w-9 h-9 rounded-xl bg-acc-50 text-acc hover:bg-acc-100 flex items-center justify-center transition-colors" title={t('editStudent')}>
                          <i className="fas fa-pen text-sm" />
                        </button>
                      )}
                      {onResetPassword && (
                        <button onClick={() => onResetPassword(u.id, u.name?.ar)} className="w-9 h-9 rounded-xl bg-acc-50 text-acc-dark hover:bg-acc-100 flex items-center justify-center transition-colors" title={t('resetPassword')}>
                          <i className="fas fa-key text-sm" />
                        </button>
                      )}
                      {isAdmin && onDeleteAccount && (
                        <button
                          onClick={() => onDeleteAccount({ id: u.id, nameAr: u.name?.ar, nameEn: u.name?.en })}
                          className="w-9 h-9 rounded-xl bg-rose2-50 text-rose2 hover:bg-rose2-100 flex items-center justify-center transition-colors"
                          title={t('deleteStudent')}
                        >
                          <i className="fas fa-trash text-sm" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!loading && filtered.length === 0 && (
                <tr>
                  <td colSpan="6" className="text-center py-16 text-muted text-lg">
                    <i className="fas fa-users text-4xl text-surface2 block mb-3" />
                    {t('noStudents')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* v79+v80 — نافذة الرست/التعديل الجماعي: نطاق المحددين بالتشيك بوكس
          أو «كل الطلبة» (bulkScope) — والخادم يفرض نطاق صلاحية الدور */}
      <BulkPasswordModal
        isOpen={bulkOpen}
        onClose={() => setBulkOpen(false)}
        selected={bulkList}
        scope={bulkScope}
        scopeCount={bulkScope?.type === 'all' ? students.length : 0}
        scopeLabel={isAdmin ? (lang === 'ar' ? 'كل الطلبة' : 'All students') : ''}
        onApplied={() => {
          loadStudents(); // تحديث القائمة خلف النافذة
          setSel(new Set());
        }}
      />

      {/* v86 — نافذة استيراد الحسابات من إكسل: فحص أولاً ثم تنفيذ،
          وكشف نتائج بكلمات المرور المولّدة ونسخها وتنزيلها */}
      <ImportUsersModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        isAdminArea={isAdmin}
        onImported={() => {
          loadStudents();
          onAccountsChanged?.();
        }}
      />

      {/* v86 — نافذة سلة المحذوفات: استعادة فردي/جماعي بكل البيانات،
          تنقية نهائية بعد لقطة Drive، وتنزيل اللقطة */}
      <TrashModal
        isOpen={trashOpen}
        onClose={() => setTrashOpen(false)}
        onChanged={() => {
          loadStudents();
          onAccountsChanged?.();
        }}
      />

      {/* v84 — تأكيد الإزالة الجماعية (المحددون بالتشيك بوكس أو كل الطلبة):
          v86 — الحذف ناعم الآن: انتقال للسلة 30 يوماً قابل للاستعادة + لقطة
          Drive عند التنقية — والخادم يفرض بوابة OWNER/ADMIN ونطاق الدور
          ويقفز الخارج عن النطاق في skipped
          — v85: للمعلم نقطة خاصة بنطاق طلابه /my-students/bulk-delete */}
      <Modal
        isOpen={!!delConfirm}
        onClose={() => { if (!deleting) setDelConfirm(null); }}
        title={isAdmin ? t('manageStudents') : t('myStudents')}
      >
        <div className="text-center py-4">
          <div className="w-20 h-20 mx-auto mb-5 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-trash text-rose2 text-3xl" />
          </div>
          <p className="text-dark text-[16px] font-bold leading-relaxed mb-2">
            {delConfirm?.all
              ? (lang === 'ar'
                ? `${isAdmin ? 'حذف كل الطلبة' : 'حذف كل طلابي'} (${delConfirm?.count ?? students.length})`
                : `${isAdmin ? 'Delete all students' : 'Delete all my students'} (${delConfirm?.count ?? students.length})`)
              : (lang === 'ar' ? `حذف الطلبة المحددين (${delConfirm?.count ?? 0})` : `Delete selected students (${delConfirm?.count ?? 0})`)}
          </p>
          <p className="text-muted text-sm mb-8 leading-relaxed">
            {lang === 'ar'
              ? 'سينتقل حساب الطالب إلى سلة المحذوفات ويختفي من كل الشاشات فوراً — بياناته كاملة (تسجيلات وتقدم ونتائج) قابلة للاستعادة من السلة خلال 30 يوماً، وبعد ذلك يُحذف نهائياً مع رفع لقطة على Google Drive.'
              : 'Student accounts move to the trash and disappear from every screen immediately — all data (enrollments, progress, results) stays restorable from the trash for 30 days, then is purged with a Google Drive snapshot.'}
          </p>
          <div className="flex gap-4">
            <button onClick={handleBulkDelete} disabled={deleting} className="btn btn-danger flex-1">
              {deleting ? <i className="fas fa-spinner fa-spin" /> : t('yes')}
            </button>
            <button onClick={() => setDelConfirm(null)} disabled={deleting} className="btn btn-ghost flex-1">{t('no')}</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

// ══════════════════════ بطاقة مقرر داخل ملف الطالب ══════════════════════
function ProfileCourseCard({ en, lang, t, fmtDate, evalLabel, copiedCode, onCopyCode, onRemove }) {
  const c = en.course;
  const acc = en.access || { paid: false };
  const ev = en.evaluation;
  const tone = evalTone(ev?.score);

  // حالة الوصول: مجاني دائم — مدفوع حسب (كود سارٍ/دفع/منحة/منتهي/موقوف/لم يُفعّل)
  let accessChip;
  if (!acc.paid) {
    accessChip = { cls: 'bg-em2-50 text-em2-dark', icon: 'fa-unlock', text: t('permanentAccess') };
  } else if (acc.viaCode && acc.status === 'active') {
    accessChip = {
      cls: 'bg-em2-50 text-em2-dark', icon: 'fa-key',
      text: `${t('codeValidUntil')} ${fmtDate(acc.expiresAt)}`,
      extra: (acc.daysLeft !== null && acc.daysLeft !== undefined) ? `${acc.daysLeft} ${t('daysLeftShort')}` : null,
    };
  } else if (acc.viaPayment) {
    accessChip = { cls: 'bg-pri-50 text-pri', icon: 'fa-credit-card', text: t('viaPaymentAccess') };
  } else if (acc.legacyGrant && acc.hasAccess) {
    accessChip = { cls: 'bg-surface2 text-dark2', icon: 'fa-gift', text: t('legacyGrantAccess') };
  } else if (acc.status === 'expired') {
    accessChip = { cls: 'bg-rose2-50 text-rose2', icon: 'fa-clock', text: `${t('codeExpiredOn')} — ${fmtDate(acc.expiresAt || acc.code?.expiresAt)}` };
  } else if (acc.status === 'revoked') {
    accessChip = { cls: 'bg-rose2-50 text-rose2', icon: 'fa-ban', text: t('codeRevokedLbl') };
  } else if (acc.status === 'unused') {
    accessChip = { cls: 'bg-amber-50 text-amber-600', icon: 'fa-hourglass-half', text: t('codeNotActivated') };
  } else {
    accessChip = { cls: 'bg-rose2-50 text-rose2', icon: 'fa-lock', text: t('codeExpiredOn') };
  }

  const codeStatusLabel = (s) => s === 'active' ? t('statusActive')
    : s === 'expired' ? t('statusExpired')
    : s === 'revoked' ? t('statusRevoked')
    : t('statusUnused');
  const codeStatusCls = (s) => s === 'active' ? 'bg-em2-50 text-em2-dark'
    : s === 'expired' ? 'bg-rose2-50 text-rose2'
    : s === 'revoked' ? 'bg-rose2-50 text-rose2'
    : 'bg-surface2 text-muted';

  return (
    <div className="card-flat p-5">
      {/* الصف 1: المقرر + النوع */}
      <div className="flex items-start gap-4 flex-wrap">
        {c.image ? (
          <img src={c.image} alt="" className="w-14 h-14 rounded-2xl object-cover shrink-0" />
        ) : (
          <div className="w-14 h-14 rounded-2xl shrink-0 flex items-center justify-center text-white" style={{ background: 'linear-gradient(135deg, #00036B, #1B39C9)' }}>
            <i className="fas fa-book" />
          </div>
        )}
        <div className="flex-1 min-w-[180px]">
          <div className="flex items-center gap-2 flex-wrap">
            <h5 className="font-extrabold text-dark">{c.title?.[lang]}</h5>
            {c.type === 'paid' ? (
              <span className="bg-amber-50 text-amber-600 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold">
                <i className="fas fa-lock me-1" />{t('typePaid')}
              </span>
            ) : (
              <span className="bg-em2-50 text-em2-dark px-2.5 py-0.5 rounded-full text-[11px] font-extrabold">
                <i className="fas fa-unlock me-1" />{t('free')}
              </span>
            )}
            {!c.isPublished && (
              <span className="bg-acc-50 text-acc-dark px-2 py-0.5 rounded-full text-[11px] font-bold">{t('typeDraft')}</span>
            )}
          </div>
          {c.teacherName?.[lang] && (
            <p className="text-muted text-xs mt-1">
              <i className="fas fa-chalkboard-teacher me-1" />{c.teacherName[lang]}
              {c.type === 'paid' && c.priceText?.[lang] ? <span className="mx-2 text-surface2">|</span> : null}
              {c.type === 'paid' && c.priceText?.[lang] ? <span className="font-bold">{c.priceText[lang]}</span> : null}
            </p>
          )}
        </div>
        <button onClick={onRemove} className="w-9 h-9 rounded-xl bg-rose2-50 text-rose2 hover:bg-rose2-100 flex items-center justify-center transition-colors shrink-0" title={t('removeStudentFromCourseBtn')}>
          <i className="fas fa-user-minus text-sm" />
        </button>
      </div>

      {/* الصف 2: التواريخ */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-4">
        <DateCell icon="fa-calendar-plus" label={t('enrolledAtDate')} value={fmtDate(en.enrolledAt)} />
        <DateCell icon="fa-flag-checkered" label={t('accessEnd')} value={
          !acc.paid
            ? t('permanentAccess')
            : (acc.expiresAt && acc.status === 'active' ? fmtDate(acc.expiresAt) : (acc.viaPayment ? t('permanentAccess') : '—'))
        } />
        <DateCell icon="fa-clock-rotate-left" label={t('lastActivity')} value={en.lastActivityAt ? fmtDate(en.lastActivityAt) : '—'} />
        <DateCell icon="fa-trophy" label={t('completedOnLbl')} value={en.completedAt ? fmtDate(en.completedAt) : '—'} />
      </div>

      {/* الصف 3: شريط حالة الوصول + الكود للمدفوع */}
      {acc.paid && (
        <div className="mt-4 rounded-2xl bg-surface2/60 p-3.5 flex items-center gap-3 flex-wrap">
          <span className={`${accessChip.cls} px-3 py-1.5 rounded-xl text-xs font-extrabold`}>
            <i className={`fas ${accessChip.icon} me-1.5`} />{accessChip.text}
            {accessChip.extra ? <span className="mx-1.5 opacity-70">· {accessChip.extra}</span> : null}
          </span>
          {acc.code && (
            <>
              <span className="text-xs text-muted font-bold">{t('accessCodeLbl')}:</span>
              <code className="font-mono text-sm font-extrabold text-dark bg-white border border-surface2 rounded-lg px-2.5 py-1 tracking-wider" dir="ltr">{acc.code.code}</code>
              <span className={`${codeStatusCls(acc.code.status)} px-2.5 py-1 rounded-lg text-[11px] font-extrabold`}>
                {codeStatusLabel(acc.code.status)}
              </span>
              <button
                onClick={() => onCopyCode(acc.code.code)}
                className="w-8 h-8 rounded-lg bg-white border border-surface2 text-muted hover:text-pri flex items-center justify-center transition-colors"
                title={t('copyCode')}
              >
                <i className={`fas ${copiedCode === acc.code.code ? 'fa-check text-em2' : 'fa-copy'} text-xs`} />
              </button>
            </>
          )}
        </div>
      )}

      {/* الصف 4: التقدم والتقييم */}
      <div className="mt-4 flex items-center gap-4 flex-wrap">
        <div className="flex-1 min-w-[160px]">
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-muted font-bold">{t('progress')}</span>
            <span className="text-dark2 font-extrabold">{en.progress}% · {en.completedLessons}/{en.totalLessons} {t('lessons')}</span>
          </div>
          <div className="h-2 bg-surface2 rounded-full overflow-hidden">
            <div className="h-full bg-pri rounded-full transition-all" style={{ width: `${en.progress}%` }} />
          </div>
        </div>
        <span className={`${tone.chip} px-3 py-1.5 rounded-xl text-xs font-extrabold`}>
          <i className={`fas ${tone.icon} me-1.5`} />
          {t('platformEvaluation')}: {ev?.score !== null && ev?.score !== undefined ? `${ev.score}%` : '—'}
          {ev?.score !== null && ev?.score !== undefined ? ` — ${evalLabel(ev.score)}` : ''}
        </span>
      </div>
    </div>
  );
}

function DateCell({ icon, label, value }) {
  return (
    <div className="rounded-xl bg-surface2/50 px-3 py-2.5">
      <p className="text-[11px] text-muted font-bold mb-0.5">
        <i className={`fas ${icon} me-1 text-pri`} />{label}
      </p>
      <p className="text-sm font-extrabold text-dark2">{value}</p>
    </div>
  );
}
