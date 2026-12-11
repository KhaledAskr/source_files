import { useState, useEffect, useCallback, useMemo } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
import Modal from '../../components/Modal';
import InputField from '../../components/InputField';
import BulkPasswordModal from '../../components/BulkPasswordModal'; // v79 — الرست/التعديل الجماعي بالتشيك بوكس
import SortHeader, { applySort, nextSort } from '../../components/SortHeader'; // v81 — إعادة ترتيب الطلبة من رأس الجدول
import ImportUsersModal from '../../components/ImportUsersModal'; // v87 — استيراد طلاب المقرر من إكسل + مزامنة القائمة
import TrashModal from '../../components/TrashModal'; // v87 — سلة المحذوفات داخل شاشة المقرر أيضاً
import { apiErrorMessage } from '../../lib/api'; // v88 — رسائل نصية آمنة (علاج انهيار React #31)

/**
 * v26 — شاشة «إدارة الطلاب» بتصميم الانتقال التفصيلي (drill-down):
 *   المستوى 1: بطاقات المقررات الظاهرة حسب صلاحيات كل دور
 *              (المعلم مقرراته الأساسية والمشتركة، الأدمن حسب نطاقه، المالك الكل —
 *               وتشمل المسودات غير المنشورة بشارة مميزة)
 *   المستوى 2: عند الضغط على المقرر — طلابه المنضمّون ببياناتهم
 *              (الاسم/اسم المستخدم/البريد/تاريخ الانضمام) وتقدمهم الدراسي
 *              وتقييم المنصة لكل طالب حسب درجاته وحضوره لمحتويات المقرر:
 *                 60% درجات (أنشطة كشف الدرجات + متوسط أفضل محاولات الاختبارات)
 *               + 40% حضور المحتوى (نسبة الدروس المكتملة)
 *              مع صف تفاصيل موسّع يفكك مكونات التقييم وآخر نشاط للطالب.
 *   إدارة التسجيل: إضافة طالب بالبريد/اسم المستخدم + إزالة من المقرر.
 *   وضع الأدمن/المالك (mode="admin"): مبدّل لقائمة حسابات كل الطلاب
 *     مع تعديل الحساب وإعادة تعيين كلمة المرور وحذف الحساب نهائياً.
 * v54 — المعلم أيضاً: أزرار تعديل بيانات الطالب وإعادة تعيين كلمة المرور
 *   في صفوف طلاب مقرراته (نطاقه حسب مقرراته — والحذف للأدمن/المالك فقط).
 */

// تلوين شارة التقييم حسب النسبة (نظام تقديرات مصري قياسي)
function evalTone(score) {
  if (score === null || score === undefined) {
    return { chip: 'bg-surface2 text-muted', bar: 'bg-surface2', icon: 'fa-minus' };
  }
  if (score >= 90) return { chip: 'bg-em2-50 text-em2-dark', bar: 'bg-em2', icon: 'fa-star' };
  if (score >= 80) return { chip: 'bg-em2-50 text-em2', bar: 'bg-em2', icon: 'fa-thumbs-up' };
  if (score >= 70) return { chip: 'bg-pri-50 text-pri', bar: 'bg-pri', icon: 'fa-check' };
  if (score >= 60) return { chip: 'bg-acc-50 text-acc-dark', bar: 'bg-acc', icon: 'fa-exclamation' };
  return { chip: 'bg-rose2-50 text-rose2', bar: 'bg-rose2', icon: 'fa-triangle-exclamation' };
}

export default function StudentsManager({
  mode = 'teacher',        // 'teacher' | 'admin'
  refreshSignal = 0,       // admin/teacher(v54): يرتفع بعد أي تعديل/حذف حساب فيلوحة الأدمن
  onEditAccount,           // admin/teacher(v54): (student) => void — تعديل بيانات الطالب
  onResetPassword,         // admin/teacher(v54): (id, label) => void — reset كلمة المرور
  onDeleteAccount,         // admin: (student) => void
  onAddAccount,            // admin: () => void
  onAccountsChanged,       // v84 — admin: () => void (إزالة جماعية: مزامنة عدادات اللوحة)
}) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const { getStaffCourses, getCourseStudents, enrollStudentToCourse, removeStudentFromCourse, getStudents, exportCourseStudentsXlsx, bulkDeleteStudents } = useData(); // v61 — التصدير + v84 الإزالة الجماعية
  const isAdmin = mode === 'admin';
  const { bulkDeleteMyStudents } = useData(); // v85 — نقطة المعلم لنطاق طلابه (الجماعي فقط)

  // ── المستوى 1: بطاقات المقررات ──
  const [courses, setCourses] = useState([]);
  const [coursesLoading, setCoursesLoading] = useState(true);
  const [courseSearch, setCourseSearch] = useState('');

  // ── المستوى 2: مقرر مفتوح وطلابه ──
  const [viewingCourse, setViewingCourse] = useState(null);
  const [roster, setRoster] = useState({ list: [], loading: false });
  // v44 — خطأ جلب القائمة يظهر في لافتة دائمة (لا توست عابر يفوت) مع إعادة المحاولة
  const [rosterError, setRosterError] = useState(null);
  const [studentSearch, setStudentSearch] = useState('');
  // v81 — الفرز من رأس جدول طلاب المقرر (الاسم/البريد/الانضمام/التقدم/التقييم)
  const [rosterSort, setRosterSort] = useState({ key: null, dir: null });
  const [evalOpenId, setEvalOpenId] = useState(null); // enrollmentId للصف الموسّع

  // ── إضافة / إزالة ──
  const [addCourse, setAddCourse] = useState(null); // course row
  const [addQuery, setAddQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [removeConfirm, setRemoveConfirm] = useState(null); // { course, row }

  // ── وضع الأدمن: قائمة الحسابات الكاملة ──
  const [accountsView, setAccountsView] = useState(false);
  const [accounts, setAccounts] = useState([]);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [accSearch, setAccSearch] = useState('');
  // v81 — الفرز من رأس جدول حسابات كل الطلبة
  const [accSort, setAccSort] = useState({ key: null, dir: null });

  // ── v79 — التحديد الجماعي (تشيك بوكس لكل طالب + تحديد الكل) في السطحين:
  // جدول حسابات كل الطلبة وجدول طلاب المقرر — ثم نافذة الرست/التعديل الجماعي
  const [selAccounts, setSelAccounts] = useState(() => new Set());
  const [selRoster, setSelRoster] = useState(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  // v80 — نطاق النافذة الجماعية: null = المحددون بالتشيك بوكس،
  // { type: 'all' } = كل الطلبة، { type: 'course', courseId, title } = طلاب المقرر المفتوح
  const [bulkScope, setBulkScope] = useState(null);

  // ── v84 — الإزالة الجماعية لحسابات الطلاب (طلب المالك) — السطحان: الحسابات وطلاب المقرر ──
  // delConfirmBulk: null أو { ids: [..], count, surface: 'accounts' | 'roster' }
  const [delConfirmBulk, setDelConfirmBulk] = useState(null);
  const [deleting, setDeleting] = useState(false);

  // ── v87 — طلب المالك: أزرار الاستيراد/السلة داخل شاشة طلاب المقرر أيضاً ──
  // (كانت في دليل الطلاب المستقل حصراً) + حذف كل طلاب المقرر (للسلة)
  const [importOpen, setImportOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);

  const loadCourses = useCallback(async () => {
    setCoursesLoading(true);
    try {
      const list = await getStaffCourses();
      setCourses(list);
    } catch (err) {
      if (err?.response?.status !== 401) show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setCoursesLoading(false);
    }
  }, [getStaffCourses, show, t]);

  useEffect(() => { loadCourses(); }, [loadCourses]);

  const loadRoster = useCallback(async (courseId) => {
    setRoster(prev => ({ list: prev.list, loading: true }));
    setRosterError(null);
    setSelRoster(new Set()); // v79 — تحديد جديد مع قائمة جديدة
    try {
      const list = await getCourseStudents(courseId);
      setRoster({ list, loading: false });
    } catch (err) {
      setRoster({ list: [], loading: false });
      const msg = apiErrorMessage(err, t('error')); // v88 — نص دائماً
      setRosterError(msg); // v44 — لافتة دائمة برسالة الخادم الحقيقية
      if (err?.response?.status !== 401) show(msg, 'error');
    }
  }, [getCourseStudents, show, t]);

  // فتح مقرر (المستوى 2) — يجلب قائمة طلابه وتقييمهم
  const openCourse = useCallback((course) => {
    setEvalOpenId(null);
    setStudentSearch('');
    setRosterSort({ key: null, dir: null }); // v81 — سطح جديد = ترتيب نظيف
    setRosterError(null);
    setSelRoster(new Set()); // v79 — سطح جديد = تحديد نظيف
    setViewingCourse(course);
    loadRoster(course.id);
  }, [loadRoster]);

  const closeCourse = useCallback(() => {
    setViewingCourse(null);
    setEvalOpenId(null);
    setStudentSearch('');
    setSelRoster(new Set()); // v79 — نظافة التحديد عند الخروج
  }, []);

  // ── إضافة / إزالة ──
  const handleAdd = async () => {
    if (!addCourse || !addQuery.trim()) return;
    setAdding(true);
    try {
      await enrollStudentToCourse(addCourse.id, addQuery.trim());
      show(t('studentAdded'), 'success');
      setAddCourse(null);
      setAddQuery('');
      // تحديث عدّاد البطاقة + إعادة تحميل القائمة إذا المقرر مفتوح حالياً
      setCourses(prev => prev.map(c => (
        c.id === addCourse.id ? { ...c, studentsCount: (c.studentsCount || 0) + 1 } : c
      )));
      if (viewingCourse?.id === addCourse.id) await loadRoster(addCourse.id);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setAdding(false);
    }
  };

  const handleRemove = async () => {
    const { course, row } = removeConfirm || {};
    if (!course || !row) return;
    try {
      await removeStudentFromCourse(course.id, row.student.id);
      show(t('studentRemoved'), 'success');
      setRemoveConfirm(null);
      setCourses(prev => prev.map(c => (
        c.id === course.id ? { ...c, studentsCount: Math.max(0, (c.studentsCount || 1) - 1) } : c
      )));
      if (viewingCourse?.id === course.id) await loadRoster(course.id);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // ── وضع الأدمن: الحسابات ──
  const loadAccounts = useCallback(async () => {
    setAccountsLoading(true);
    setSelAccounts(new Set()); // v79 — تحديد جديد مع قائمة جديدة
    setAccSort({ key: null, dir: null }); // v81 — قائمة جديدة = ترتيب نظيف
    try {
      setAccounts(await getStudents());
    } catch (err) {
      if (err?.response?.status !== 401) show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setAccountsLoading(false);
    }
  }, [getStudents, show, t]);

  useEffect(() => {
    if (isAdmin && accountsView) loadAccounts();
  }, [isAdmin, accountsView, loadAccounts]);

  // v25/v26 — مزامنة الشاشة بعد تعديل/حذف حساب من نوافذ لوحة الأدمن
  useEffect(() => {
    if (refreshSignal > 0) {
      loadCourses();
      if (viewingCourse) loadRoster(viewingCourse.id);
      if (isAdmin && accountsView) loadAccounts();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  const fmtDate = (d) => {
    try {
      return new Date(d).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US');
    } catch {
      return '—';
    }
  };

  // تسمية التقييم حسب النسبة (مطابقة لنظام كشف الدرجات)
  const evalLabel = (score) => {
    if (score === null || score === undefined) return t('evalNoData');
    if (score >= 90) return t('evalExcellent');
    if (score >= 80) return t('evalVeryGood');
    if (score >= 70) return t('evalGood');
    if (score >= 60) return t('evalAcceptable');
    if (score >= 50) return t('evalWeak');
    return t('evalFailing');
  };

  // ── إحصاءات المستوى 1 ──
  const totalEnrollments = useMemo(
    () => courses.reduce((s, c) => s + (c.studentsCount || 0), 0),
    [courses]
  );

  // بحث المستوى 1: بالاسم أو المعلم
  const cq = courseSearch.trim().toLowerCase();
  const filteredCourses = useMemo(() => {
    if (!cq) return courses;
    return courses.filter(c =>
      c.title?.ar?.toLowerCase().includes(cq) ||
      c.title?.en?.toLowerCase().includes(cq) ||
      c.teacherName?.ar?.toLowerCase().includes(cq) ||
      c.teacherName?.en?.toLowerCase().includes(cq)
    );
  }, [courses, cq]);

  // ── إحصاءات وبحث المستوى 2 ──
  const stats = useMemo(() => {
    const list = roster.list;
    const n = list.length;
    const avgProgress = n ? Math.round(list.reduce((s, r) => s + (r.progress || 0), 0) / n) : 0;
    const scored = list.filter(r => r.evaluation?.score !== null && r.evaluation?.score !== undefined);
    const avgEval = scored.length
      ? Math.round(scored.reduce((s, r) => s + r.evaluation.score, 0) / scored.length * 10) / 10
      : null;
    return { n, avgProgress, avgEval };
  }, [roster.list]);

  const sq = studentSearch.trim().toLowerCase();
  const filteredRoster = useMemo(() => {
    if (!sq) return roster.list;
    return roster.list.filter(r =>
      r.student.username?.toLowerCase().includes(sq) ||
      r.student.email?.toLowerCase().includes(sq) ||
      r.student.name?.ar?.toLowerCase().includes(sq) ||
      r.student.name?.en?.toLowerCase().includes(sq)
    );
  }, [roster.list, sq]);

  // v81 — الترتيب من الترويسة لطلاب المقرر بعد البحث (الفارغ دائماً في الآخر)
  const sortedRoster = useMemo(() => applySort(filteredRoster, rosterSort, (r, key) => {
    switch (key) {
      case 'name': return r.student.name?.[lang] || r.student.name?.ar || r.student.username || '';
      case 'email': return r.student.email || '';
      case 'enrolledAt': return r.enrolledAt ? (new Date(r.enrolledAt).getTime() || null) : null;
      case 'progress': return typeof r.progress === 'number' ? r.progress : null;
      case 'evaluation': return r.evaluation?.score ?? null;
      default: return null;
    }
  }, lang), [filteredRoster, rosterSort, lang]);
  // v81 — دورة نقر الترويسة للسطحين
  const onRosterSort = useCallback((k) => setRosterSort((p) => nextSort(p, k)), []);

  // ── v79 — إصلاح عطل قديم موروث من إصدارات سابقة: جدول «حسابات كل الطلبة»
  // كان يستخدم filteredAccounts دون تعريفه فينهار فور فتحه (ReferenceError).
  // التعريف هنا يعيد الشاشة للحياة — بحث بالاسم/اسم المستخدم/البريد (حقول مسطحة
  // nameAr/nameEn من getStudents — مختلفة عن كائن name المتشعّب في roster).
  const aq = accSearch.trim().toLowerCase();
  const filteredAccounts = useMemo(() => {
    if (!aq) return accounts;
    return accounts.filter(u =>
      u.username?.toLowerCase().includes(aq) ||
      u.email?.toLowerCase().includes(aq) ||
      u.nameAr?.toLowerCase().includes(aq) ||
      u.nameEn?.toLowerCase().includes(aq)
    );
  }, [accounts, aq]);

  // v81 — الترتيب من الترويسة لحسابات الطلبة بعد البحث
  const sortedAccounts = useMemo(() => applySort(filteredAccounts, accSort, (u, key) => {
    switch (key) {
      case 'name': return (lang === 'ar' ? u.nameAr : (u.nameEn || u.nameAr)) || u.username || '';
      case 'email': return u.email || '';
      case 'courses': return u._count?.coursesEnrolled ?? 0;
      case 'joinDate': return (u.joinDate || u.createdAt) ? (new Date(u.joinDate || u.createdAt).getTime() || null) : null;
      default: return null;
    }
  }, lang), [filteredAccounts, accSort, lang]);
  const onAccSort = useCallback((k) => setAccSort((p) => nextSort(p, k)), []);

  // ── v79 — مساعدو التحديد الجماعي (تشيك بوكس لكل طالب + تحديد الكل) ──
  const toggleAccountSel = (id) => setSelAccounts(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleRosterSel = (id) => setSelRoster(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  // تحديد الكل مرتبط بالمعروض بعد البحث — الكلمة الموحّدة للمالك «اختيار جميع الطلبة»
  const allAccountsSelected = filteredAccounts.length > 0 && filteredAccounts.every(u => selAccounts.has(u.id));
  const toggleAllAccounts = () => {
    setSelAccounts(allAccountsSelected ? new Set() : new Set(filteredAccounts.map(u => u.id)));
  };
  const allRosterSelected = filteredRoster.length > 0 && filteredRoster.every(r => selRoster.has(r.student.id));
  const toggleAllRoster = () => {
    setSelRoster(allRosterSelected ? new Set() : new Set(filteredRoster.map(r => r.student.id)));
  };
  // قائمة المحددين بأسمائهم للنافذة الجماعية (من القائمة الأصلية — التحديد لا يزول بالبحث)
  const bulkAccountsList = useMemo(
    () => accounts.filter(u => selAccounts.has(u.id)).map(u => ({ id: u.id, name: u.nameAr || u.username, username: u.username })),
    [accounts, selAccounts]
  );
  const bulkRosterList = useMemo(
    () => roster.list.filter(r => selRoster.has(r.student.id)).map(r => ({ id: r.student.id, name: r.student.name?.ar || r.student.username, username: r.student.username })),
    [roster.list, selRoster]
  );

  // ── v84 — تنفيذ الإزالة الجماعية للحسابات (المحددون بالتشيك بوكس) ثم تحديث القوائم ──
  const handleBulkDelete = async () => {
    if (!delConfirmBulk || deleting) return;
    setDeleting(true);
    try {
      const r = await (isAdmin
        ? bulkDeleteStudents({ ids: delConfirmBulk.ids }) // v84 — المالك/الأدمن عبر /users/bulk-delete
        : bulkDeleteMyStudents({ ids: delConfirmBulk.ids })); // v85 — المعلم عبر /users/my-students/bulk-delete
      const n = r?.trashed ?? r?.deleted ?? 0;
      const skipped = r?.skipped?.length || 0;
      show(lang === 'ar'
        ? `نُقل ${n} من الطلبة إلى سلة المحذوفات${skipped ? ` — تم تجاهل ${skipped} خارج النطاق` : ''}`
        : `Moved ${n} student${n === 1 ? '' : 's'} to trash${skipped ? ` — ${skipped} skipped` : ''}`, 'success');
      setDelConfirmBulk(null);
      setSelAccounts(new Set());
      setSelRoster(new Set());
      if (delConfirmBulk.surface === 'roster' && viewingCourse) loadRoster(viewingCourse.id);
      else if (isAdmin) loadAccounts();
      onAccountsChanged?.(); // مزامنة لوحة الأدمن (عدادات الطلاب)
    } catch (err) {
      show(err?.response?.data?.error || t('error'), 'error');
    } finally {
      setDeleting(false);
    }
  };

  // صف الطالب في جدول المقرر المفتوح
  const renderStudentRow = (course, row) => {
    const ev = row.evaluation || {};
    const tone = evalTone(ev.score);
    const isOpen = evalOpenId === row.enrollmentId;
    return (
      <RosterRow
        key={row.enrollmentId}
        row={row} course={course} lang={lang} t={t} isAdmin={isAdmin}
        onEditAccount={onEditAccount} onResetPassword={onResetPassword} onDeleteAccount={onDeleteAccount}
        fmtDate={fmtDate} evalLabel={evalLabel} tone={tone} isOpen={isOpen}
        onToggle={() => setEvalOpenId(isOpen ? null : row.enrollmentId)}
        onRemove={() => setRemoveConfirm({ course, row })}
        // v79 — التحديد الجماعي
        selChecked={selRoster.has(row.student.id)}
        onToggleSel={() => toggleRosterSel(row.student.id)}
      />
    );
  };

  return (
    <div className="anim-fade">
      {/* ── الترويسة ── */}
      <div className="flex items-center justify-between mb-2 flex-wrap gap-4">
        <h2 className="text-xl font-extrabold text-dark">
          <i className={`fas ${isAdmin ? 'fa-users-gear' : 'fa-users'} text-pri me-2`} />
          {isAdmin ? t('manageStudents') : t('myStudents')}
        </h2>
        <div className="flex items-center gap-3 flex-wrap">
          {/* v80 — رست لكل الطلبة: نطاق شامل يحدده الخادم بنطاق صلاحية المستدعي
              (الأدمن: من أنشأهم + المسجلون ذاتياً — المعلم: طلاب مقرراته) */}
          <button
            onClick={() => { setBulkScope({ type: 'all' }); setBulkOpen(true); }}
            className="btn btn-ghost btn-sm whitespace-nowrap"
            disabled={isAdmin ? accountsLoading || accounts.length === 0 : coursesLoading || courses.length === 0}
          >
            <i className="fas fa-key text-pri" />
            {isAdmin ? (lang === 'ar' ? 'رست لكل الطلبة' : 'Reset all students') : (lang === 'ar' ? 'رست لكل طلابي' : 'Reset all my students')}
          </button>
          {isAdmin && (
            <>
              <button onClick={onAddAccount} className="btn btn-ghost">
                <i className="fas fa-user-plus" />{t('addStudent')}
              </button>
              <button
                onClick={() => setAccountsView(p => !p)}
                className={`btn ${accountsView ? 'btn-pri' : 'btn-ghost'}`}
              >
                <i className={`fas ${accountsView ? 'fa-layer-group' : 'fa-address-book'}`} />
                {accountsView ? t('showByCourses') : t('showAccounts')}
              </button>
            </>
          )}
        </div>
      </div>
      <p className="text-muted text-sm mb-6">
        <i className="fas fa-circle-info me-1 text-acc" />
        {accountsView ? t('accountsViewHint') : t('studentsByCourseHint')}
      </p>

      {/* ══════════ وضع الأدمن: قائمة الحسابات الكاملة ══════════ */}
      {isAdmin && accountsView ? (
        <div className="anim-fade">
          <div className="relative mb-4 max-w-md">
            <i className="fas fa-search absolute top-1/2 -translate-y-1/2 start-4 text-muted" />
            <input
              type="text"
              value={accSearch}
              onChange={e => setAccSearch(e.target.value)}
              placeholder={t('searchStudents')}
              className="field-input ps-12"
            />
          </div>

          {/* v79 — شريط الإجراء الجماعي: يظهر عند تحديد أي طالب بالتشيك بوكس */}
          {selAccounts.size > 0 && (
            <div className="card-flat p-4 mb-4 flex items-center justify-between gap-3 flex-wrap border-2 border-pri-100 bg-pri-50/40">
              <span className="font-extrabold text-dark text-sm">
                <i className="fas fa-user-check text-pri me-2" />
                {lang === 'ar' ? `تم تحديد ${selAccounts.size} من الطلبة` : `${selAccounts.size} students selected`}
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                <button onClick={() => { setBulkScope(null); setBulkOpen(true); }} className="btn btn-pri btn-sm whitespace-nowrap">
                  <i className="fas fa-key" />{lang === 'ar' ? 'رست / تعديل كلمة المرور' : 'Reset / change password'}
                </button>
                {/* v85 — الحذف الجماعي متاح للأدمن والمعلم (النطاق خادمي) */}
                <button onClick={() => setDelConfirmBulk({ ids: [...selAccounts], count: selAccounts.size, surface: 'accounts' })} className="btn btn-danger btn-sm whitespace-nowrap">
                  <i className="fas fa-trash" />{lang === 'ar' ? 'حذف المحددين' : 'Delete selected'}
                </button>
                <button onClick={() => setSelAccounts(new Set())} className="btn btn-ghost btn-sm whitespace-nowrap">
                  <i className="fas fa-xmark" />{lang === 'ar' ? 'إلغاء التحديد' : 'Clear selection'}
                </button>
              </div>
            </div>
          )}
          <div className="card-flat overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    {/* v79 — تحديد الكل: تشيك بوكس في الترويسة (على المعروض بعد البحث) */}
                    <th className="w-10">
                      <input
                        type="checkbox"
                        checked={allAccountsSelected}
                        onChange={toggleAllAccounts}
                        className="w-4 h-4 accent-pri shrink-0 cursor-pointer"
                        title={lang === 'ar' ? 'تحديد الكل' : 'Select all'}
                        aria-label={lang === 'ar' ? 'تحديد كل الطلبة' : 'Select all students'}
                      />
                    </th>
                    {/* v81 — ترويسة قابلة للنقر لإعادة الترتيب (حسابات كل الطلبة) */}
                    <SortHeader label={lang === 'ar' ? 'الطالب' : 'Student'} colKey="name" sort={accSort} onSort={onAccSort} />
                    <SortHeader label={t('email')} colKey="email" sort={accSort} onSort={onAccSort} className="hidden md:table-cell" />
                    <SortHeader label={t('enrolledStudents')} colKey="courses" sort={accSort} onSort={onAccSort} />
                    <SortHeader label={t('joinDate')} colKey="joinDate" sort={accSort} onSort={onAccSort} className="hidden lg:table-cell" />
                    <th>{t('actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {accountsLoading ? (
                    <tr><td colSpan="6" className="text-center py-12"><i className="fas fa-spinner fa-spin text-pri text-2xl" /></td></tr>
                  ) : sortedAccounts.map(u => (
                    <tr key={u.id} className={selAccounts.has(u.id) ? 'bg-pri-50/40' : undefined}>
                      {/* v79 — تشيك بوكس اختيار الطالب */}
                      <td>
                        <input
                          type="checkbox"
                          checked={selAccounts.has(u.id)}
                          onChange={() => toggleAccountSel(u.id)}
                          className="w-4 h-4 accent-pri shrink-0 cursor-pointer"
                          aria-label={lang === 'ar' ? `تحديد ${u.nameAr || u.username}` : `Select ${u.nameAr || u.username}`}
                        />
                      </td>
                      <td>
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white font-black shrink-0" style={{ background: u.color || '#1B39C9' }}>
                            {(u.nameAr || 'U').charAt(0)}
                          </div>
                          <div className="min-w-0">
                            <p className="font-bold text-dark text-sm truncate">{lang === 'ar' ? u.nameAr : (u.nameEn || u.nameAr)}</p>
                            <p className="text-muted text-xs font-mono">@{u.username}</p>
                          </div>
                        </div>
                      </td>
                      <td className="hidden md:table-cell text-dark2 text-sm">{u.email || '—'}</td>
                      <td>
                        <span className="bg-pri-50 text-pri px-3 py-1 rounded-xl text-sm font-extrabold">
                          {u._count?.coursesEnrolled || 0}
                        </span>
                      </td>
                      <td className="hidden lg:table-cell text-dark2 text-sm">{fmtDate(u.joinDate || u.createdAt)}</td>
                      <td>
                        <div className="flex items-center gap-2">
                          {onEditAccount && (
                            <button onClick={() => onEditAccount(u)} className="w-9 h-9 rounded-xl bg-acc-50 text-acc hover:bg-acc-100 flex items-center justify-center transition-colors" title={t('editStudent')}>
                              <i className="fas fa-pen text-sm" />
                            </button>
                          )}
                          {onResetPassword && (
                            <button onClick={() => onResetPassword(u.id, u.nameAr)} className="w-9 h-9 rounded-xl bg-acc-50 text-acc-dark hover:bg-acc-100 flex items-center justify-center transition-colors" title={t('resetPassword')}>
                              <i className="fas fa-key text-sm" />
                            </button>
                          )}
                          {onDeleteAccount && (
                            <button
                              onClick={() => onDeleteAccount({ id: u.id, nameAr: u.nameAr, nameEn: u.nameEn })}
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
                  {!accountsLoading && filteredAccounts.length === 0 && (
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
        </div>
      ) : viewingCourse ? (
        /* ══════════ المستوى 2: طلاب المقرر المفتوح ══════════ */
        <div className="anim-fade">
          {/* زر العودة للمقررات */}
          <button onClick={closeCourse} className="btn btn-ghost btn-sm mb-4">
            <i className={`fas fa-arrow-${lang === 'ar' ? 'right' : 'left'}`} />{t('allCoursesBack')}
          </button>

          {/* رأس المقرر */}
          <div className="card-flat p-5 mb-5 flex items-center gap-4 flex-wrap">
            {viewingCourse.image ? (
              <img src={viewingCourse.image} alt="" className="w-16 h-16 rounded-2xl object-cover shrink-0" />
            ) : (
              <div className="w-16 h-16 rounded-2xl shrink-0 flex items-center justify-center text-white text-2xl" style={{ background: 'linear-gradient(135deg, #00036B, #1B39C9)' }}>
                <i className="fas fa-book" />
              </div>
            )}
            <div className="flex-1 min-w-[200px]">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-extrabold text-dark text-lg">{viewingCourse.title[lang]}</h3>
                {!viewingCourse.isPublished && (
                  <span className="bg-acc-50 text-acc-dark px-2 py-0.5 rounded-full text-[11px] font-bold">
                    {t('draftCourse')}
                  </span>
                )}
              </div>
              {viewingCourse.teacherName && (
                <p className="text-muted text-sm mt-1">
                  <i className="fas fa-chalkboard-teacher me-1" />{viewingCourse.teacherName[lang]}
                </p>
              )}
            </div>
            <button
              onClick={async () => {
                // v61 — تقرير بيانات طلاب المقرر (أكسل) — لطاقم المقرر
                try {
                  await exportCourseStudentsXlsx(viewingCourse.id);
                  show(t('exportDone'), 'success');
                } catch (err) {
                  show(err?.message || t('error'), 'error');
                }
              }}
              className="btn btn-ghost btn-sm whitespace-nowrap"
            >
              <i className="fas fa-file-excel text-em2" />{t('exportExcel')}
            </button>
            <button
              onClick={() => { setBulkScope({ type: 'course', courseId: viewingCourse.id, title: viewingCourse.title?.[lang] || '' }); setBulkOpen(true); }}
              className="btn btn-ghost btn-sm whitespace-nowrap"
              disabled={roster.loading || roster.list.length === 0}
            >
              <i className="fas fa-key text-pri" />{lang === 'ar' ? 'رست لطلاب هذا المقرر' : 'Reset all course students'}
            </button>
            <button
              onClick={() => { setAddCourse(viewingCourse); setAddQuery(''); }}
              className="btn btn-pri btn-sm whitespace-nowrap"
            >
              <i className="fas fa-user-plus" />{t('addStudentToCourse')}
            </button>
            {/* v87 — طلب المالك: نفس شريط دليل الطلاب داخل المقرر — استيراد من إكسل
                (مع مزامنة القائمة: حذف غير الموجودين في الملف مع حفظ الأنشطة)،
                سلة المحذوفات، وحذف كل طلاب المقرر (إلى السلة) */}
            <button
              onClick={() => setImportOpen(true)}
              className="btn btn-ghost btn-sm whitespace-nowrap"
              disabled={roster.loading}
            >
              <i className="fas fa-file-excel text-em2" />{lang === 'ar' ? 'استيراد من إكسل' : 'Import from Excel'}
            </button>
            <button
              onClick={() => setTrashOpen(true)}
              className="btn btn-ghost btn-sm whitespace-nowrap"
            >
              <i className="fas fa-trash-can text-rose2" />{lang === 'ar' ? 'سلة المحذوفات' : 'Trash'}
            </button>
            <button
              onClick={() => setDelConfirmBulk({ ids: roster.list.map((r) => r.student.id), count: roster.list.length, surface: 'roster' })}
              className="btn btn-ghost btn-sm whitespace-nowrap text-rose2"
              disabled={roster.loading || roster.list.length === 0}
            >
              <i className="fas fa-trash text-rose2" />{lang === 'ar' ? 'حذف كل طلاب المقرر' : 'Delete all course students'}
            </button>
          </div>

          {/* شارات الإحصاء */}
          <div className="flex items-center gap-3 mb-5 flex-wrap">
            <span className="bg-pri-50 text-pri px-4 py-1.5 rounded-xl text-sm font-extrabold">
              <i className="fas fa-users me-2" />{stats.n} {t('studentsCount')}
            </span>
            <span className="bg-surface2 text-dark2 px-4 py-1.5 rounded-xl text-sm font-extrabold">
              <i className="fas fa-chart-line me-2 text-pri" />{t('avgProgress')}: {stats.avgProgress}%
            </span>
            {stats.avgEval !== null && (() => {
              const tone = evalTone(stats.avgEval);
              return (
                <span className={`${tone.chip} px-4 py-1.5 rounded-xl text-sm font-extrabold`}>
                  <i className={`fas ${tone.icon} me-2`} />{t('avgEvaluation')}: {stats.avgEval}% — {evalLabel(stats.avgEval)}
                </span>
              );
            })()}
          </div>

          {/* بحث داخل طلاب المقرر */}
          <div className="relative mb-5 max-w-md">
            <i className="fas fa-search absolute top-1/2 -translate-y-1/2 start-4 text-muted" />
            <input
              type="text"
              value={studentSearch}
              onChange={e => setStudentSearch(e.target.value)}
              placeholder={t('searchStudents')}
              className="field-input ps-12"
            />
          </div>

          {/* v44 — لافتة فشل جلب قائمة الطلاب: برسالة الخادم الحقيقية وزر إعادة المحاولة */}
          {rosterError && (
            <div className="card-flat p-4 mb-5 flex items-center justify-between gap-3 flex-wrap" style={{ border: '1px solid #F5EA0E', background: '#FCF9DE' }}>
              <p className="text-sm font-bold" style={{ color: '#6E5F04' }}>
                <i className="fas fa-triangle-exclamation me-2" />
                {lang === 'ar'
                  ? `تعذر تحميل قائمة الطلاب المنضمين — السبب: ${rosterError}`
                  : `Failed to load the enrolled students list — reason: ${rosterError}`}
              </p>
              <button onClick={() => viewingCourse && loadRoster(viewingCourse.id)} className="btn btn-ghost btn-sm shrink-0">
                <i className="fas fa-rotate-right" />{lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}
              </button>
            </div>
          )}

          {/* v79 — شريط الإجراء الجماعي لطلاب المقرر: رست/تعديل باسورد بالتشيك بوكس
              (تطبيق الطلب على تصنيف الطلاب حسب المقررات — متاح للأدمن والمعلم
              والنطاق الصلاحيات يفرضها الخادم) */}
          {selRoster.size > 0 && (
            <div className="card-flat p-4 mb-4 flex items-center justify-between gap-3 flex-wrap border-2 border-pri-100 bg-pri-50/40">
              <span className="font-extrabold text-dark text-sm">
                <i className="fas fa-user-check text-pri me-2" />
                {lang === 'ar' ? `تم تحديد ${selRoster.size} من طلاب المقرر` : `${selRoster.size} course students selected`}
              </span>
              <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => { setBulkScope(null); setBulkOpen(true); }} className="btn btn-pri btn-sm whitespace-nowrap"
            >
              <i className="fas fa-key" />{lang === 'ar' ? 'رست / تعديل كلمة المرور' : 'Reset / change password'}
            </button>
            {/* v85 — الحذف الجماعي متاح للأدمن والمعلم (النطاق خادمي) */}
            <button onClick={() => setDelConfirmBulk({ ids: [...selRoster], count: selRoster.size, surface: 'roster' })} className="btn btn-danger btn-sm whitespace-nowrap">
              <i className="fas fa-trash" />{lang === 'ar' ? 'حذف المحددين' : 'Delete selected'}
            </button>
                <button onClick={() => setSelRoster(new Set())} className="btn btn-ghost btn-sm whitespace-nowrap">
                  <i className="fas fa-xmark" />{lang === 'ar' ? 'إلغاء التحديد' : 'Clear selection'}
                </button>
              </div>
            </div>
          )}

          {/* جدول الطلاب */}
          <div className="card-flat overflow-hidden">
            {roster.loading ? (
              <div className="text-center py-14"><i className="fas fa-spinner fa-spin text-pri text-2xl" /></div>
            ) : filteredRoster.length === 0 ? (
              <div className="text-center py-14 text-muted">
                <i className="fas fa-users text-3xl text-surface2 block mb-3" />
                {roster.list.length === 0 ? (
                  <>
                    <p>{t('noStudentsYet')}</p>
                    <p className="text-xs mt-2">{t('addStudentHint')}</p>
                  </>
                ) : t('noMatchInCourses')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      {/* v79 — تحديد الكل لطلاب المقرر المفتوح */}
                      <th className="w-10">
                        <input
                          type="checkbox"
                          checked={allRosterSelected}
                          onChange={toggleAllRoster}
                          className="w-4 h-4 accent-pri shrink-0 cursor-pointer"
                          title={lang === 'ar' ? 'تحديد الكل' : 'Select all'}
                          aria-label={lang === 'ar' ? 'تحديد كل طلاب المقرر' : 'Select all course students'}
                        />
                      </th>
                      {/* v81 — ترويسة قابلة للنقر لإعادة الترتيب (طلاب المقرر) */}
                      <SortHeader label={lang === 'ar' ? 'الطالب' : 'Student'} colKey="name" sort={rosterSort} onSort={onRosterSort} />
                      <SortHeader label={t('email')} colKey="email" sort={rosterSort} onSort={onRosterSort} className="hidden md:table-cell" />
                      <SortHeader label={t('enrolledOn')} colKey="enrolledAt" sort={rosterSort} onSort={onRosterSort} />
                      <SortHeader label={t('academicProgress')} colKey="progress" sort={rosterSort} onSort={onRosterSort} />
                      <SortHeader label={t('platformEvaluation')} colKey="evaluation" sort={rosterSort} onSort={onRosterSort} />
                      <th>{t('actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRoster.map(row => renderStudentRow(viewingCourse, row))}
                    <tr>
                      <td colSpan="7" className="text-muted text-sm">
                        <i className="fas fa-users me-2 text-pri" />
                        {filteredRoster.length} {t('studentsCount')}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ══════════ المستوى 1: بطاقات المقررات ══════════ */
        <>
          {/* شارات الإحصاء */}
          <div className="flex items-center gap-3 mb-5 flex-wrap">
            <span className="bg-pri-50 text-pri px-4 py-1.5 rounded-xl text-sm font-extrabold">
              <i className="fas fa-book me-2" />{courses.length} {t('courses')}
            </span>
            <span className="bg-em2-50 text-em2-dark px-4 py-1.5 rounded-xl text-sm font-extrabold">
              <i className="fas fa-user-check me-2" />{totalEnrollments} {t('enrollmentsTotal')}
            </span>
          </div>

          {/* بحث المقررات */}
          <div className="relative mb-5 max-w-md">
            <i className="fas fa-search absolute top-1/2 -translate-y-1/2 start-4 text-muted" />
            <input
              type="text"
              value={courseSearch}
              onChange={e => setCourseSearch(e.target.value)}
              placeholder={t('searchCourses')}
              className="field-input ps-12"
            />
          </div>

          {coursesLoading ? (
            <div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>
          ) : courses.length === 0 ? (
            <div className="card-flat p-10 text-center text-muted">
              <i className="fas fa-book text-3xl mb-3 text-surface2" />
              <p className="text-lg">{t('noCoursesYet')}</p>
            </div>
          ) : filteredCourses.length === 0 ? (
            <div className="card-flat p-10 text-center text-muted">
              <i className="fas fa-magnifying-glass text-3xl mb-3 text-surface2" />
              <p className="text-lg">{t('noCoursesMatch')}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
              {filteredCourses.map(c => (
                <div
                  key={c.id}
                  onClick={() => openCourse(c)}
                  className="card-flat overflow-hidden cursor-pointer hover:shadow-lg hover:-translate-y-0.5 transition-all group"
                >
                  {/* صورة المقرر */}
                  {c.image ? (
                    <img src={c.image} alt="" className="w-full h-32 object-cover" />
                  ) : (
                    <div className="w-full h-32 flex items-center justify-center text-white text-3xl" style={{ background: 'linear-gradient(135deg, #00036B, #1B39C9)' }}>
                      <i className="fas fa-book" />
                    </div>
                  )}
                  <div className="p-4">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-extrabold text-dark leading-snug line-clamp-2">{c.title[lang]}</p>
                      {!c.isPublished && (
                        <span className="bg-acc-50 text-acc-dark px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap shrink-0">
                          {t('draftCourse')}
                        </span>
                      )}
                    </div>
                    {c.teacherName && (
                      <p className="text-muted text-xs mt-1.5 truncate">
                        <i className="fas fa-chalkboard-teacher me-1" />{c.teacherName[lang]}
                      </p>
                    )}
                    <div className="flex items-center justify-between mt-3 pt-3 border-t border-surface2">
                      <span className="bg-pri-50 text-pri px-3 py-1 rounded-xl text-xs font-extrabold">
                        <i className="fas fa-users me-1.5" />{c.studentsCount} {t('enrolledCount')}
                      </span>
                      <span className="text-pri text-sm font-bold flex items-center gap-1.5 group-hover:gap-2.5 transition-all">
                        {t('viewStudents')}
                        <i className={`fas fa-chevron-${lang === 'ar' ? 'left' : 'right'} text-xs`} />
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* نافذة إضافة طالب للمقرر */}
      <Modal isOpen={!!addCourse} onClose={() => setAddCourse(null)} title={t('addStudentToCourse')}>
        <p className="text-muted text-sm mb-4">
          <i className="fas fa-circle-info me-1 text-acc" />
          {addCourse?.title?.[lang] || ''}
        </p>
        <InputField
          label={t('studentEmailOrUsername')}
          value={addQuery}
          onChange={v => setAddQuery(v)}
          placeholder="student@email.com"
        />
        <div className="flex gap-4 mt-6">
          <button onClick={handleAdd} className="btn btn-pri flex-1" disabled={adding || !addQuery.trim()}>
            <i className={`fas ${adding ? 'fa-spinner fa-spin' : 'fa-user-plus'}`} />
            {t('addStudent')}
          </button>
          <button onClick={() => setAddCourse(null)} className="btn btn-ghost flex-1">{t('cancel')}</button>
        </div>
      </Modal>

      {/* تأكيد الإزالة من المقرر */}
      <Modal isOpen={!!removeConfirm} onClose={() => setRemoveConfirm(null)} title={isAdmin ? t('manageStudents') : t('myStudents')}>
        <div className="text-center py-4">
          <div className="w-20 h-20 mx-auto mb-5 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-user-minus text-rose2 text-3xl" />
          </div>
          <p className="text-dark text-[16px] font-bold leading-relaxed mb-2">
            {removeConfirm?.row?.student?.name?.[lang]}
          </p>
          <p className="text-muted text-sm mb-2">{removeConfirm?.course?.title?.[lang]}</p>
          <p className="text-muted text-sm mb-8">{t('removeStudentQ')}</p>
          <div className="flex gap-4">
            <button onClick={handleRemove} className="btn btn-danger flex-1">{t('yes')}</button>
            <button onClick={() => setRemoveConfirm(null)} className="btn btn-ghost flex-1">{t('no')}</button>
          </div>
        </div>
      </Modal>

      {/* v84 — تأكيد الإزالة الجماعية للحسابات (سطح الحسابات أو سطح طلاب المقرر):
          v86 — الحذف ناعم: انتقال للسلة 30 يوماً قابل للاستعادة + لقطة Drive
          عند التنقية — والخادم يفرض بوابة OWNER/ADMIN ونطاق الدور ويقفز
          الخارج عن النطاق في skipped */}
      <Modal
        isOpen={!!delConfirmBulk}
        onClose={() => { if (!deleting) setDelConfirmBulk(null); }}
        title={isAdmin ? t('manageStudents') : t('myStudents')}
      >
        <div className="text-center py-4">
          <div className="w-20 h-20 mx-auto mb-5 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-trash text-rose2 text-3xl" />
          </div>
          <p className="text-dark text-[16px] font-bold leading-relaxed mb-2">
            {lang === 'ar' ? `حذف الطلبة المحددين (${delConfirmBulk?.count ?? 0})` : `Delete selected students (${delConfirmBulk?.count ?? 0})`}
          </p>
          <p className="text-muted text-sm mb-8 leading-relaxed">
            {lang === 'ar'
              ? 'سينتقل حساب الطالب إلى سلة المحذوفات ويختفي من كل الشاشات فوراً — بياناته كاملة (تسجيلات وتقدم ونتائج) قابلة للاستعادة من السلة خلال 30 يوماً، وبعد ذلك يُحذف نهائياً مع رفع لقطة على Google Drive.'
              : 'Student accounts move to the trash and disappear from every screen immediately — all data stays restorable from the trash for 30 days, then is purged with a Google Drive snapshot.'}
          </p>
          <div className="flex gap-4">
            <button onClick={handleBulkDelete} disabled={deleting} className="btn btn-danger flex-1">
              {deleting ? <i className="fas fa-spinner fa-spin" /> : t('yes')}
            </button>
            <button onClick={() => setDelConfirmBulk(null)} disabled={deleting} className="btn btn-ghost flex-1">{t('no')}</button>
          </div>
        </div>
      </Modal>

      {/* v79+v80 — نافذة الرست/التعديل الجماعي: نطاق المحددين بالتشيك بوكس
          أو «كل الطلبة» أو «طلاب المقرر المفتوح» (bulkScope) — والخادم يفرض
          نطاق صلاحية الدور، وبعد التطبيق تُحدَّث القوائم المعنية ويُفرَّغ التحديد */}
      <BulkPasswordModal
        isOpen={bulkOpen}
        onClose={() => setBulkOpen(false)}
        selected={selAccounts.size > 0 ? bulkAccountsList : bulkRosterList}
        scope={bulkScope}
        scopeCount={bulkScope?.type === 'all'
          ? accounts.length
          : (bulkScope?.type === 'course' ? roster.list.length : 0)}
        scopeLabel={selAccounts.size > 0
          ? (lang === 'ar' ? 'كل الطلبة' : 'All students')
          : (viewingCourse?.title?.[lang] || '')}
        onApplied={() => {
          // تحديث القوائم المعنية خلف النافذة فوراً + تفريغ التحديد
          if (bulkScope?.type === 'course') {
            if (viewingCourse) loadRoster(viewingCourse.id);
          } else if (bulkScope?.type === 'all') {
            if (isAdmin) loadAccounts();
            if (viewingCourse) loadRoster(viewingCourse.id);
          } else {
            if (selAccounts.size > 0) loadAccounts();
            if (selRoster.size > 0 && viewingCourse) loadRoster(viewingCourse.id);
          }
          setSelAccounts(new Set());
          setSelRoster(new Set());
        }}
      />

      {/* v87 — استيراد طلاب المقرر من إكسل: وضع المقرر مع مزامنة القائمة
          (تسجيل من في الملف وإزالة من ليس فيه مع حفظ الأنشطة) — وبعد
          التنفيذ تُحدّث قائمة المقرر وعدّادات بطاقات المقررات */}
      <ImportUsersModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        course={viewingCourse ? { id: viewingCourse.id, title: viewingCourse.title?.[lang] || '' } : null}
        onImported={() => {
          if (viewingCourse) loadRoster(viewingCourse.id);
          loadCourses(); // عدّادات بطاقات المقررات
        }}
      />

      {/* v87 — سلة المحذوفات من داخل شاشة المقرر (نفس السلة العالمية) */}
      <TrashModal
        isOpen={trashOpen}
        onClose={() => setTrashOpen(false)}
        onChanged={() => {
          // المحذوف من السلة قد يكون من طلاب المقرر المفتوح — حدّث القوائم
          if (viewingCourse) loadRoster(viewingCourse.id);
          loadCourses();
        }}
      />
    </div>
  );
}

/**
 * صف طالب في جدول المقرر المفتوح — مع صف تفاصيل موسّع يفكك
 * مكونات تقييم المنصة (الدرجات/الاختبارات/حضور المحتوى/آخر نشاط).
 */
function RosterRow({ row, course, lang, t, isAdmin, onEditAccount, onResetPassword, onDeleteAccount, fmtDate, evalLabel, tone, isOpen, onToggle, onRemove, selChecked, onToggleSel }) {
  const ev = row.evaluation || {};
  return (
    <>
      <tr className={isOpen ? 'bg-pri-50/40' : undefined}>
        {/* v79 — تشيك بوكس اختيار الطالب من طلاب المقرر */}
        <td>
          <input
            type="checkbox"
            checked={!!selChecked}
            onChange={onToggleSel}
            className="w-4 h-4 accent-pri shrink-0 cursor-pointer"
            aria-label={lang === 'ar' ? `تحديد ${row.student.name?.ar || row.student.username}` : `Select ${row.student.name?.ar || row.student.username}`}
          />
        </td>
        <td>
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center text-white font-black shrink-0"
              style={{ background: row.student.color || '#1B39C9' }}
            >
              {row.student.name[lang]?.charAt(0) || '?'}
            </div>
            <div className="min-w-0">
              <p className="font-bold text-dark text-sm truncate">{row.student.name[lang]}</p>
              <p className="text-muted text-xs font-mono">@{row.student.username}</p>
            </div>
          </div>
        </td>
        <td className="hidden md:table-cell text-dark2 text-sm">{row.student.email || '—'}</td>
        <td className="text-dark2 text-sm whitespace-nowrap">
          <i className="far fa-calendar me-1 text-muted" />
          {fmtDate(row.enrolledAt)}
        </td>
        {/* التقدم الدراسي: شريط + نسبة */}
        <td>
          <div className="flex items-center gap-2 min-w-[100px]">
            <div className="progress-track flex-1">
              <div className={`progress-fill ${row.progress >= 100 ? 'bg-em2' : ''}`} style={{ width: `${row.progress}%` }} />
            </div>
            <span className="text-pri font-black text-sm">{row.progress}%</span>
          </div>
        </td>
        {/* تقييم المنصة: شارة ملونة قابلة للتوسيع */}
        <td>
          <button
            onClick={onToggle}
            className={`${tone.chip} px-3 py-1.5 rounded-xl text-sm font-extrabold whitespace-nowrap inline-flex items-center gap-2 hover:opacity-80 transition-opacity`}
            title={t('evalDetails')}
          >
            <i className={`fas ${tone.icon} text-xs`} />
            {ev.score === null || ev.score === undefined ? (
              evalLabel(ev.score)
            ) : (
              <>{ev.score}% — {evalLabel(ev.score)}</>
            )}
            <i className={`fas fa-chevron-${isOpen ? 'up' : 'down'} text-[10px] opacity-70`} />
          </button>
        </td>
        <td>
          <div className="flex items-center gap-2">
            {/* v54 — التعديل وإعادة التعيين متاحان للمعلم أيضاً (حسب وجود المُمرّر) */}
            {onEditAccount && (
              <button
                onClick={() => onEditAccount({
                  id: row.student.id, username: row.student.username,
                  email: row.student.email, nameAr: row.student.name.ar,
                  nameEn: row.student.name.en, color: row.student.color,
                })}
                className="w-9 h-9 rounded-xl bg-acc-50 text-acc hover:bg-acc-100 flex items-center justify-center transition-colors"
                title={t('editStudent')}
              >
                <i className="fas fa-pen text-sm" />
              </button>
            )}
            {onResetPassword && (
              <button
                onClick={() => onResetPassword(row.student.id, row.student.name.ar)}
                className="w-9 h-9 rounded-xl bg-acc-50 text-acc-dark hover:bg-acc-100 flex items-center justify-center transition-colors"
                title={t('resetPassword')}
              >
                <i className="fas fa-key text-sm" />
              </button>
            )}
            <button
              onClick={onRemove}
              className="btn btn-danger btn-sm"
              title={t('removeStudentQ')}
            >
              <i className="fas fa-user-minus" />
            </button>
            {/* v54 — حذف الحساب نهائياً يبقى للأدمن/المالك حصراً */}
            {isAdmin && onDeleteAccount && (
              <button
                onClick={() => onDeleteAccount({
                  id: row.student.id,
                  nameAr: row.student.name.ar,
                  nameEn: row.student.name.en,
                })}
                className="w-9 h-9 rounded-xl bg-rose2-50 text-rose2 hover:bg-rose2-100 flex items-center justify-center transition-colors"
                title={t('deleteStudent')}
              >
                <i className="fas fa-trash text-sm" />
              </button>
            )}
          </div>
        </td>
      </tr>
      {/* صف تفاصيل التقييم الموسّع */}
      {isOpen && (
        <tr className="bg-surface2/30">
          <td colSpan="7" className="px-4 py-4">
            <div className="anim-fade">
              <p className="font-extrabold text-dark text-sm mb-3">
                <i className="fas fa-chart-simple me-2 text-pri" />{t('evalDetails')} — {row.student.name[lang]}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
                {/* درجات الأنشطة */}
                <div className="bg-white rounded-2xl p-3 border border-surface2">
                  <p className="text-muted text-xs mb-1.5">
                    <i className="fas fa-clipboard-check me-1 text-acc" />{t('activityGrades')}
                  </p>
                  {ev.gradesPct !== null && ev.gradesPct !== undefined ? (
                    <p className="font-extrabold text-dark">
                      {ev.gradesPct}%
                      <span className="text-muted text-xs font-bold ms-2">
                        ({ev.gradesTotal} / {ev.gradesMax})
                      </span>
                    </p>
                  ) : (
                    <p className="text-muted font-bold">—</p>
                  )}
                </div>
                {/* متوسط الاختبارات */}
                <div className="bg-white rounded-2xl p-3 border border-surface2">
                  <p className="text-muted text-xs mb-1.5">
                    <i className="fas fa-file-circle-question me-1 text-pri" />{t('testsAverage')}
                  </p>
                  {ev.testsPct !== null && ev.testsPct !== undefined ? (
                    <p className="font-extrabold text-dark">
                      {ev.testsPct}%
                      <span className="text-muted text-xs font-bold ms-2">
                        ({ev.testsTaken} {t('testsTakenCount')})
                      </span>
                    </p>
                  ) : (
                    <p className="text-muted font-bold">—</p>
                  )}
                </div>
                {/* حضور المحتوى */}
                <div className="bg-white rounded-2xl p-3 border border-surface2">
                  <p className="text-muted text-xs mb-1.5">
                    <i className="fas fa-book-open-reader me-1 text-em2" />{t('contentAttendance')}
                  </p>
                  <p className="font-extrabold text-dark">
                    {ev.contentPct ?? row.progress}%
                    <span className="text-muted text-xs font-bold ms-2">
                      ({row.completedLessons} / {row.totalLessons} {t('lessonsCountUnit')})
                    </span>
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-4 flex-wrap text-xs text-muted">
                <span>
                  <i className="far fa-clock me-1" />{t('lastActivity')}: {row.lastActivityAt ? fmtDate(row.lastActivityAt) : '—'}
                </span>
                {ev.hasGrades === false && ev.score !== null && ev.score !== undefined && (
                  <span className="bg-acc-50 text-acc-dark px-3 py-1 rounded-xl font-bold">
                    <i className="fas fa-circle-info me-1" />{t('evalPreliminaryHint')}
                  </span>
                )}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
