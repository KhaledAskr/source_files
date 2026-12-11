import { useState, useEffect, useCallback } from 'react';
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
// v98 — صفحة كاملة (تملأ الشاشة) لإضافة/تعديل الأدمن/المدرس/الطالب — طلب المالك:
// استبدال مربع الحوار الضيق بشاشة مثل عرض المقررات
import UserFormPage from '../components/UserFormPage';
import CourseContentManager from './teacher/CourseContentManager';
// v92 — «شاشة بنك الأسئلة» حسب المقرر: قائمة بنوك + روابط + حذف بنك/أسئلة (لكل الأدوار)
import CourseBankScreen from './teacher/CourseBankScreen';
import StudentsManager from './teacher/StudentsManager';
import StudentsScreen from '../components/StudentsScreen'; // v62 — شاشة الطلاب المستقلة + ملف الطالب
import ArchiveScreen from '../components/ArchiveScreen'; // v99 — أرشيف المدرسين/الطلبة/الأدمن/المقررات (طلب المالك)
import AllResults from './admin/AllResults';
import AccessCodesPanel from '../components/AccessCodesPanel'; // v61 — أكواد الوصول للمقررات المدفوعة
import FinanceAdmin from '../components/FinanceAdmin'; // v108 — مالية الأدمن (نسبته/محفظته)
import FinanceAdmins from '../components/FinanceAdmins'; // v108 — إدارة مالية الأدمن (للمالك)
import SmsBridgeScreen from './admin/SmsBridgeScreen'; // v122 — جسر الرسائل: أتمتة المحفظة (استقبال SMS + مطابقة + تفعيل)
// v121.2 — شاشة «الإيرادات» الشهرية للمدرس والأدمن
import RevenuesScreen from '../components/RevenuesScreen';
import FinanceCommissionRules from '../components/FinanceCommissionRules'; // v114 — قواعد العمولة التفصيلية (شاشة موحدة مع النسبة العامة)
import FinanceCommissionPreview from '../components/FinanceCommissionPreview'; // v115 — معاينة حسابية للتقسيم
import FinancePayoutFees from '../components/FinancePayoutFees'; // v115 — شاشة ضبط ومتابعة رسوم التحويل

// v98 — مجموعة الألوان نُقلت إلى UserFormPage (الصفحة الكاملة) مع منتقي اللون
const LEVELS = ['beginner', 'intermediate', 'advanced'];

// ---------------------------------------------------------------------------
// v97 — شجرة الصلاحيات (طلب المالك: كل صلاحية رئيسية تحتها صلاحيات فرعية
// يمكن تفعيل أو تعطيل أي منها — للأدمن من المالك وللمدرس من الأدمن/المالك).
// مرآة مطابقة لشجرة الخادم (middleware/auth.js) — أي تعديل يتطلبه الاثنان.
// التخزين: الرئيسي يُحفظ إن اكتملت فرعياته كلها (أو اختير هو)، وإلا تُحفظ
// الفرعيات المفعّلة فردياً — الرئيسي يشمل فرعياته في كل فحوص الخادم.
// ---------------------------------------------------------------------------
const ADMIN_TREE = [
  { key: 'manage_teachers', subs: ['add_teachers', 'edit_teachers', 'delete_teachers', 'teacher_permissions'] },
  { key: 'manage_students', subs: ['add_students', 'import_students', 'edit_students', 'student_passwords', 'students_trash'] },
  { key: 'manage_courses', subs: ['create_courses', 'lessons_media', 'tests_builder', 'course_bank', 'enrollments'] },
  { key: 'manage_live', subs: ['create_live', 'manage_live_sessions'] },
  { key: 'manage_payments', subs: ['connect_gateways', 'payout_details'] },
  { key: 'view_payments', subs: ['view_payments_list', 'view_subscribers'] },
  { key: 'manage_settings', subs: ['smtp_email', 'general_settings'] },
  { key: 'view_reports', subs: ['view_test_results', 'export_grades'] },
];

const TEACHER_TREE = [
  { key: 'teach_courses', subs: ['create', 'edit_delete', 'lessons_media'] },
  { key: 'teach_students', subs: ['add', 'edit', 'passwords', 'import', 'trash'] },
  { key: 'teach_tests', subs: ['build', 'attempt_monitor', 'results', 'gradebook'] },
  { key: 'teach_questionbank', subs: ['banks', 'questions', 'student_access'] },
  { key: 'teach_certificates', subs: ['view'] },
  { key: 'teach_live', subs: ['create', 'manage'] },
];

// الفرعية التدريسية ← الفرعية الإدارية المقابلة لدى الأدمن (حدود المنح على
// مستوى الفرعيات — مرآة TEACHER_SUB_GRANT_MAP على الخادم).
const TEACHER_PERM_SUB_GRANT_MAP = {
  'teach_courses/create': 'manage_courses/create_courses',
  'teach_courses/edit_delete': 'manage_courses/create_courses',
  'teach_courses/lessons_media': 'manage_courses/lessons_media',
  'teach_students/add': 'manage_students/add_students',
  'teach_students/edit': 'manage_students/edit_students',
  'teach_students/passwords': 'manage_students/student_passwords',
  'teach_students/import': 'manage_students/import_students',
  'teach_students/trash': 'manage_students/students_trash',
  'teach_tests/build': 'manage_courses/tests_builder',
  'teach_tests/attempt_monitor': 'manage_courses/tests_builder',
  'teach_tests/results': 'view_reports/view_test_results',
  'teach_tests/gradebook': 'manage_courses/tests_builder',
  'teach_questionbank/banks': 'manage_courses/course_bank',
  'teach_questionbank/questions': 'manage_courses/course_bank',
  'teach_questionbank/student_access': 'manage_courses/course_bank',
  'teach_certificates/view': null,
  'teach_live/create': 'manage_live/create_live',
  'teach_live/manage': 'manage_live/manage_live_sessions',
};

// v97 — فحص واعٍ للفرعيات (مطابق لـ permListHas على الخادم):
// رئيسي يمر بأي فرعية مفعّلة منه، وفرعي يمرّ بنفسه أو برئيسه، و* = الكل.
const permListHas = (list, key) => {
  if (!Array.isArray(list)) return false;
  if (list.includes('*')) return true;
  if (list.includes(key)) return true;
  const slash = key.indexOf('/');
  if (slash > 0) return list.includes(key.slice(0, slash));
  return list.some((p) => typeof p === 'string' && p.startsWith(`${key}/`));
};

// v97 — هل يملك القائمة المجموعة الإدارية *كاملة*؟ (لحدود منح الرئيسيات
// للمدرسين — مطابق لـ fullyHolds على الخادم): الرئيسي نفسه أو كل فرعياته.
const fullyHolds = (list, parentKey) => {
  if (!Array.isArray(list)) return false;
  if (list.includes(parentKey) || list.includes('*')) return true;
  const g = ADMIN_TREE.find((x) => x.key === parentKey);
  if (!g) return false;
  return g.subs.every((s) => list.includes(`${parentKey}/${s}`));
};

export default function AdminDashboard() {
  const { lang, t } = useLang();
  const { user } = useAuth();
  const { show } = useToast();
  const isOwner = user?.role?.toLowerCase() === 'owner';
  const userPerms = user?.permissions || (isOwner ? ['*'] : []);
  // v97 — واعية للفرعيات: تبويب مجموعته مفعّلة بأي فرعية يظهر، وفرعي يمنح
  // الشاشة لنفس المهمة.
  const hasPerm = (p) => isOwner || permListHas(userPerms, p);
  // v100 — بوابات الحذف الجماعي في الواجهة (الفرض الخادمي مطابق):
  // حذف المدرسين جماعاً ← delete_teachers (أو الرئيسي)، وحذف المقررات
  // جماعاً ← manage_courses/create_courses (أو الرئيسي) — مطابقة لبوابات
  // POST /users/teachers/bulk-delete وPOST /courses/bulk-delete.
  const canBulkDeleteTeachers = isOwner || permListHas(userPerms, 'manage_teachers/delete_teachers');
  const canBulkDeleteCourses = isOwner || permListHas(userPerms, 'manage_courses/create_courses');
  const {
    settings, updatePlatformName, changePassword,
    getTeachers, addTeacher, updateTeacher, deleteTeacher,
    bulkDeleteTeachers, // v100 — الإزالة الجماعية للمدرسين (المحددون / كل المدرسين)
    getStudents, addStudent, updateStudent, deleteStudent,
    getAllUsers,
    exportUsersXlsx, // v61 — تقرير بيانات الطلاب المسجلة (أكسل)
    resetUserPassword,
    getAdmins, createAdmin, updateAdmin, deleteAdmin,
    getAllCourses, getManageCourses, addCourse, updateCourse, deleteCourse, // v83
    bulkDeleteCourses, // v100 — الإزالة الجماعية للمقررات (المحددون / كل المقررات)
    getStats,
    getPaymentGateways, updatePaymentGateway,
    createStripeConnectLink, getStripeConnectStatus,
    getAllPayments, getAdminRevenue,
    // Owner-only
    getCommissionSettings, updateCommissionSettings,
    getOwnerSettlements, markAdminSettled,
    getOwnerRevenue,
    getAdminSettings, updateAdminSettings,
    getSmtpSettings, saveSmtpSettings, clearSmtpSettings, testSmtpSettings, // v70 — بريد المنصة
  } = useData();

  const [tab, setTab] = useState('overview');
  const [sideOpen, setSideOpen] = useState(false);
  const [modal, setModal] = useState({ open: false, type: '', data: null });
  // v98 — نموذج الأدمن/المدرس/الطالب أصبح صفحة كاملة تملأ الشاشة (طلب المالك):
  // page = { type, data } — type واحد من: addAdmin/editAdmin/addTeacher/
  // editTeacher/addStudent/editStudent — وnull يعني التبويبات الاعتيادية.
  const [userPage, setUserPage] = useState(null);
  const [delConfirm, setDelConfirm] = useState({ open: false, id: '', type: '', label: '' });
  // v100 — تحديد جماعي بالتشكبوكس لشاشة المدرسين وشاشة المقررات (طلب المالك:
  // «المطلوب إمكانية الحذف الجماعي للمدرسين والطلبة والمقررات من شاشة
  // المالك والأدمن» — حذف الطلبة موجود منذ v84 في شاشة الطلاب نفسها).
  const [tSel, setTSel] = useState(new Set());
  const [tBulkConfirm, setTBulkConfirm] = useState(null); // null | { all: true } | { ids: [..] }
  const [tBulkBusy, setTBulkBusy] = useState(false);
  const [cSel, setCSel] = useState(new Set());
  const [cBulkConfirm, setCBulkConfirm] = useState(null); // null | { all: true } | { ids: [..] }
  const [cBulkBusy, setCBulkBusy] = useState(false);
  const [resetModal, setResetModal] = useState({ open: false, id: '', label: '' });
  // v25 — إشارة تحديث لشاشة إدارة الطلاب بعد تعديل/حذف أي حساب
  const [smSignal, setSmSignal] = useState(0);
  // v62 — عرض إدارة الطلاب: «profiles» = الشاشة المستقلة (الافتراضي) | «courses» = حسب المقررات
  const [studentsView, setStudentsView] = useState('profiles');

  const [teachers, setTeachers] = useState([]);
  const [students, setStudents] = useState([]);
  const [admins, setAdmins] = useState([]);
  const [allCourses, setAllCourses] = useState([]);
  // v83 — شاشة المقررات: فشل التحميل لكل قسم + بحث + قفل زر النشر أثناء التنفيذ
  const [loadErrors, setLoadErrors] = useState({});
  const [courseSearch, setCourseSearch] = useState('');
  const [togglingId, setTogglingId] = useState('');
  const [stats, setStats] = useState({ teachers: 0, courses: 0, students: 0, lessons: 0, avgRating: 0 });
  const [gateways, setGateways] = useState([]);
  const [payments, setPayments] = useState([]);
  const [adminSettings, setAdminSettings] = useState(null);
  // v70 — بريد المنصة (SMTP): الحالة + نموذج الإعداد + الرسالة التجريبية
  const [smtpStatus, setSmtpStatus] = useState(null);
  const [smtpForm, setSmtpForm] = useState({ host: '', port: '587', secure: false, user: '', pass: '', from: '' });
  const [smtpTestTo, setSmtpTestTo] = useState('');
  const [smtpBusy, setSmtpBusy] = useState(false);
  const [gwForms, setGwForms] = useState({ stripe: {}, paymob: {}, wallet: {} });
  const [copiedKey, setCopiedKey] = useState(''); // v104 — مؤشر زر النسخ لروابط النداء
  // Owner-only: commission, settlements, revenue
  const [commission, setCommission] = useState(null);
  const [settlements, setSettlements] = useState([]);
  const [ownerRevenue, setOwnerRevenue] = useState(null);
  const [adminRevenue, setAdminRevenue] = useState(null);

  // v83 — التحميل بالمهمات المتوازية المتسامحة (Promise.allSettled):
  // بلاغ المالك «شاشة المقررات لا يظهر فيها شئ» — كانت Promise.all تُسقط
  // الأربعة معاً عند فشل أي نداء عابر (503…). الآن كل قسم يعرض ما وصل،
  // والمقاطع الفاشلة تُعلَّم loadErrors لعرض لافتة إعادة محاولة مكانها.
  const refreshAll = useCallback(async () => {
    setLoadErrors({});
    const labels = ['teachers', 'students', 'courses', 'stats'];
    const results = await Promise.allSettled([
      getTeachers(),
      getStudents(),
      getManageCourses(), // v83 — الكاتالوج الكامل + المسودات بدل المنشور فقط
      getStats('overview'),
    ]);
    const failed = {};
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        if (i === 0) setTeachers(r.value);
        else if (i === 1) setStudents(r.value);
        else if (i === 2) setAllCourses(r.value);
        else setStats(r.value);
        return;
      }
      // لا لافتة على 401 — انتهاء الجلسة يعالجه AuthContext (منع الحلقة اللانهائية)
      if (r.reason?.response?.status !== 401) {
        failed[labels[i]] = true;
        console.error(`Failed to load ${labels[i]}:`, r.reason?.message || r.reason);
      }
    });
    setLoadErrors(failed);
    if (Object.keys(failed).length > 0) show(t('error'), 'error');
    // show & t مستبعدتان عمداً من الاعتماديات (كسر حلقة إعادة التحميل)
  }, [getTeachers, getStudents, getManageCourses, getStats]);

  // NOTE: loadAdmins MUST be declared BEFORE the useEffects below — the
  // dependency array is evaluated during render, and referencing a `const`
  // before its initialization throws "Cannot access 'loadAdmins' before
  // initialization" (TDZ), crashing the whole owner dashboard to a white screen.
  const loadAdmins = useCallback(async () => {
    try {
      const list = await getAdmins();
      setAdmins(list);
    } catch (err) {
      // Silent: ADMIN cannot access this endpoint (403) — just leave list empty
      console.log('Admins list not available (likely not owner)');
    }
  }, [getAdmins]);

  useEffect(() => { refreshAll(); }, [refreshAll]);
  useEffect(() => { if (isOwner) loadAdmins(); }, [isOwner, loadAdmins]);
  // v98 — عند فتح صفحة النموذج الكاملة ابدأ من أعلى الشاشة (الجدول الطويل خلفها)
  useEffect(() => { if (userPage && typeof window !== 'undefined') window.scrollTo({ top: 0 }); }, [userPage]);

  const tabs = [
    { id: 'overview', icon: 'fa-th-large', label: t('overview') },
    ...(isOwner ? [{ id: 'admins', icon: 'fa-user-shield', label: t('manageAdmins') }] : []),
    { id: 'teachers', icon: 'fa-chalkboard-teacher', label: t('manageTeachers'), perm: 'manage_teachers' },
    // v54 — شاشة الطلاب (تعديل البيانات + reset كلمة المرور) متاحة للأدمن والمالك دائماً
    // بلا اشتراط صلاحية manage_students — طلب صريح من المالك (طلب المالك Task 61)
    { id: 'students', icon: 'fa-graduation-cap', label: t('manageStudents') },
    // v99 — أرشيف المدرسين/الطلبة/الأدمن/المقررات على الدرايف + استعادة بالتشكبوكس
    // (طلب المالك: «في شاشة المالك لا يظهر المدرسين والمفروض يظهر المدرسين ويكون
    //  هناك ارشيف للمدرسين والطلبة والأدمن والمقررات يتم تخزينهم جميعاً علي
    //  الدرايف ويمكن استرجاع أي منها مخصص عن طريق تشكبوكس») — للمالك حصراً.
    ...(isOwner ? [{ id: 'archive', icon: 'fa-box-archive', label: lang === 'ar' ? 'الأرشيف' : 'Archive' }] : []),
    { id: 'courses', icon: 'fa-book-open', label: t('manageCourses'), perm: 'manage_courses' },
    // v92 — شاشة بنك الأسئلة حسب المقرر (قائمة بنوك + روابط + إدارة) — للأدمن والمالك
    { id: 'coursebank', icon: 'fa-database', label: lang === 'ar' ? 'بنك المقرر' : 'Course Bank', perm: 'manage_courses' },
    // v61 — أكواد الوصول للمقررات المدفوعة (توليد وإدارة) — للأدمن والمالك مثل شاشة الطلاب
    { id: 'access-codes', icon: 'fa-key', label: t('accessCodesTab') },
    { id: 'test-results', icon: 'fa-clipboard-check', label: t('allTestResults'), perm: 'view_reports' },
    { id: 'live', icon: 'fa-broadcast-tower', label: t('liveSessions'), perm: 'manage_live' },
    { id: 'payments', icon: 'fa-credit-card', label: t('paymentSettings'), perm: 'view_payments', ownerOnly: false, ownerOnlyTab: false },
    // v108 — مالية الأدمن: نسبته + محفظته + طلب صرف (للأدمن فقط)
    // v121.2 — يتحكم المالك في ظهورها لكل أدمن (تشكبوكس «مالياتي» من شاشة مالية الأدمن)
    ...(!isOwner && user?.canViewFinance !== false
      ? [{ id: 'admin-finance', icon: 'fa-wallet', label: lang === 'ar' ? 'ماليتي' : 'My Finance' }]
      : []),
    // v121.2 — شاشة «الإيرادات» الشهرية للمدرس والأدمن (مستقلة عن مفتاح «مالياتي»)
    ...(!isOwner ? [{ id: 'revenues', icon: 'fa-chart-line', label: lang === 'ar' ? 'الإيرادات' : 'Revenues' }] : []),
    ...(isOwner ? [{ id: 'commission', icon: 'fa-percent', label: t('commissionSettings') || 'Commission' }] : []),
    // v115 — رسوم التحويل: ضبط (feeBearer + رسوم كل قناة) + متابعة الدفعات والرسوم
    ...(isOwner ? [{ id: 'payout-fees', icon: 'fa-money-check-alt', label: lang === 'ar' ? 'رسوم التحويل' : 'Payout Fees' }] : []),
    ...(isOwner ? [{ id: 'settlements', icon: 'fa-handshake', label: t('settlements') || 'Settlements' }] : []),
    ...(isOwner ? [{ id: 'revenue', icon: 'fa-chart-line', label: t('revenue') || 'Revenue' }] : []),
    // v108 — إدارة مالية الأدمن (للمالك): نسبهم ومحافظهم وطلبات صرفهم
    ...(isOwner ? [{ id: 'admins-finance', icon: 'fa-users-cog', label: lang === 'ar' ? 'مالية الأدمن' : 'Admins Finance' }] : []),
    // v122 — جسر الرسائل (للمالك): أتمتة المحفظة — استقبال SMS + مطابقة + تفعيل تلقائي
    ...(isOwner ? [{ id: 'sms-bridge', icon: 'fa-mobile-screen', label: lang === 'ar' ? 'جسر الرسائل' : 'SMS Bridge' }] : []),
    { id: 'settings', icon: 'fa-cog', label: t('platformSettings'), perm: 'manage_settings' },
  ].filter(tab => !tab.perm || hasPerm(tab.perm));

  // v121.2 — لو أخفى المالك «مالياتي» عن هذا الأدمن وهو يفتح التبويب حالياً
  // (بعد سحب الإذن مثلاً) نرجعه للنظرة العامة بدل شاشة بلا بيانات.
  useEffect(() => {
    if (!isOwner && tab === 'admin-finance' && user?.canViewFinance === false) setTab('overview');
  }, [tab, isOwner, user?.canViewFinance]);

  // ---- Teacher / Student form state ----
  // v93 — صلاحيات المدرس: الافتراضي عند الإضافة = كل الصلاحيات مفعّلة،
  // وعند التعديل تُحمَّل من سجل المدرس (المدرس القديم بلا حقل = الكل).
  // FIX (v96): TEACHER_PERMS يجب أن يُعرَّف قبل emptyTF — استخدامه في
  // مصفوفة emptyTF وهو معرَّف أسفلها كان يرمي "Cannot access 'TEACHER_PERMS'
  // before initialization" عند أول رسم للوحة (يظهر مُصغَّراً كـ
  // "Cannot access 'Rt' before initialization") — انهيار شاشة الأدمن/المالك.
  const TEACHER_PERMS = [
    'teach_courses', 'teach_students', 'teach_tests',
    'teach_questionbank', 'teach_certificates', 'teach_live',
  ];
  const emptyTF = { nameAr: '', nameEn: '', username: '', password: '', subjectAr: '', subjectEn: '', bioAr: '', bioEn: '', email: '', color: '#1B39C9', permissions: [...TEACHER_PERMS] };
  const emptySF = { nameAr: '', nameEn: '', username: '', password: '', email: '', color: '#00A291' };
  const [tForm, setTForm] = useState({ ...emptyTF });
  const [resetForm, setResetForm] = useState({ newPassword: '', confirm: '' });

  // ---- Admin form state ----
  const PERM_LABELS = {
    manage_teachers: t('permManageTeachers'),
    manage_students: t('permManageStudents'),
    manage_courses: t('permManageCourses'),
    manage_live: t('permManageLive'),
    manage_payments: t('permManagePayments'),
    view_payments: t('permViewPayments'),
    manage_settings: t('permManageSettings'),
    view_reports: t('permViewReports'),
  };
  // v97 — تسميات الفرعيات (مفتاح الفرعية ← مفتاح الترجمة)
  const PERM_SUB_LABELS = {
    'manage_teachers/add_teachers': t('permSubAddTeachers'),
    'manage_teachers/edit_teachers': t('permSubEditTeachers'),
    'manage_teachers/delete_teachers': t('permSubDeleteTeachers'),
    'manage_teachers/teacher_permissions': t('permSubTeacherPerms'),
    'manage_students/add_students': t('permSubAddStudents'),
    'manage_students/import_students': t('permSubImportStudents'),
    'manage_students/edit_students': t('permSubEditStudents'),
    'manage_students/student_passwords': t('permSubStudentPasswords'),
    'manage_students/students_trash': t('permSubStudentsTrash'),
    'manage_courses/create_courses': t('permSubCreateCourses'),
    'manage_courses/lessons_media': t('permSubLessonsMedia'),
    'manage_courses/tests_builder': t('permSubTestsBuilder'),
    'manage_courses/course_bank': t('permSubCourseBank'),
    'manage_courses/enrollments': t('permSubEnrollments'),
    'manage_live/create_live': t('permSubCreateLive'),
    'manage_live/manage_live_sessions': t('permSubManageLiveSessions'),
    'manage_payments/connect_gateways': t('permSubConnectGateways'),
    'manage_payments/payout_details': t('permSubPayoutDetails'),
    'view_payments/view_payments_list': t('permSubViewPaymentsList'),
    'view_payments/view_subscribers': t('permSubViewSubscribers'),
    'manage_settings/smtp_email': t('permSubSmtpEmail'),
    'manage_settings/general_settings': t('permSubGeneralSettings'),
    'view_reports/view_test_results': t('permSubViewTestResults'),
    'view_reports/export_grades': t('permSubExportGrades'),
  };
  const permLabel = (p) => PERM_LABELS[p] || PERM_SUB_LABELS[p] || p;
  // v93 — صلاحيات المدرس التدريسية: يمنحها الأدمن من شاشة المدرسين بنفس
  // طريقة التشكبوكس، في حدود صلاحيات الأدمن نفسه (خريطة المقابلات أدناه)،
  // والمالك يمنح الكل. الفرض الفعلي على الخادم (serializeTeacherPermissions).
  // FIX (v96): التعريف نفسه نُقل لأعلى emptyTF (TDZ) — الكل المتبقي هنا.
  const TEACHER_PERM_GRANT_MAP = {
    teach_courses: 'manage_courses',
    teach_students: 'manage_students',
    teach_tests: 'manage_courses',
    teach_questionbank: 'manage_courses',
    teach_certificates: 'manage_courses',
    teach_live: 'manage_live',
  };
  const TEACHER_PERM_LABELS = {
    teach_courses: t('permTeachCourses'),
    teach_students: t('permTeachStudents'),
    teach_tests: t('permTeachTests'),
    teach_questionbank: t('permTeachQuestionBank'),
    teach_certificates: t('permTeachCertificates'),
    teach_live: t('permTeachLive'),
    // v97 — فرعيات المدرس
    'teach_courses/create': t('permTSubCreate'),
    'teach_courses/edit_delete': t('permTSubEditDelete'),
    'teach_courses/lessons_media': t('permTSubLessonsMedia'),
    'teach_students/add': t('permTSubStAdd'),
    'teach_students/edit': t('permTSubStEdit'),
    'teach_students/passwords': t('permTSubStPasswords'),
    'teach_students/import': t('permTSubStImport'),
    'teach_students/trash': t('permTSubStTrash'),
    'teach_tests/build': t('permTSubBuild'),
    'teach_tests/attempt_monitor': t('permTSubAttemptMonitor'),
    'teach_tests/results': t('permTSubResults'),
    'teach_tests/gradebook': t('permTSubGradebook'),
    'teach_questionbank/banks': t('permTSubBanks'),
    'teach_questionbank/questions': t('permTSubQuestions'),
    'teach_questionbank/student_access': t('permTSubStudentAccess'),
    'teach_certificates/view': t('permTSubCertificatesView'),
    'teach_live/create': t('permTSubLiveCreate'),
    'teach_live/manage': t('permTSubLiveManage'),
  };
  // v93 — وصف المهام تحت مربع الاختيار الرئيسي (يبقى كتلميح فوق الفرعيات)
  // v97 — يظهر داخل بطاقة الرئيسية كنص تعريفي للمجموعة
  // v97 — هل يستطيع المستخدم الحالي منح هذه الصلاحية (رئيسية أو فرعية) للمدرس؟
  // مطابق لـ teacherPermsGrantableBy على الخادم: الرئيسية إن أحاط المالك
  // بالمجموعة الإدارية المقابلة كاملة (الرئيسي أو كل فرعياته)، والفرعية إن
  // أحاط بالمقابل الفرعي أو المقابل الرئيسي.
  const canGrantTeacherPerm = (perm) => {
    if (isOwner) return true;
    const parent = String(perm).split('/')[0];
    if (fullyHolds(userPerms, TEACHER_PERM_GRANT_MAP[parent])) return true;
    if (String(perm).includes('/')) {
      const eq = TEACHER_PERM_SUB_GRANT_MAP[perm];
      return !!eq && hasPerm(eq);
    }
    return false;
  };
  const emptyAF = { nameAr: '', nameEn: '', username: '', password: '', email: '', color: '#1B39C9', permissions: [] };
  const [aForm, setAForm] = useState({ ...emptyAF });
  const [adminDelConfirm, setAdminDelConfirm] = useState({ open: false, id: '', label: '' });

  // v97 — تبديل المجموعة الرئيسية كاملة: تشغيلها يضع المفتاح الرئيسي (يشمل
  // كل الفرعيات)، وإطفاؤها يزيله ويزيل كل فرعياتها.
  const togglePerm = (key) => {
    const group = ADMIN_TREE.find((g) => g.key === key);
    const subKeys = group ? group.subs.map((s) => `${key}/${s}`) : [];
    setAForm((p) => {
      const on = p.permissions.includes(key) || subKeys.every((k) => p.permissions.includes(k));
      if (on) {
        return { ...p, permissions: p.permissions.filter((x) => x !== key && !subKeys.includes(x)) };
      }
      return { ...p, permissions: [...p.permissions.filter((x) => !subKeys.includes(x)), key] };
    });
  };

  // v97 — تبديل فرعية واحدة: إن كان الرئيسي مفعّلاً يُفكّك إلى كل فرعياته
  // أولاً ثم تُطفأ الفرعية المطلوبة (ثلاثية الحالة الصحيحة).
  const togglePermSub = (key, subKey) => {
    setAForm((p) => {
      const group = ADMIN_TREE.find((g) => g.key === key);
      const subKeys = group ? group.subs.map((s) => `${key}/${s}`) : [];
      const parentOn = p.permissions.includes(key);
      let perms = p.permissions.filter((x) => x !== key);
      if (parentOn) {
        perms = [...perms, ...subKeys.filter((k) => !perms.includes(k))];
      }
      perms = perms.includes(subKey) ? perms.filter((x) => x !== subKey) : [...perms, subKey];
      return { ...p, permissions: perms };
    });
  };

  // v93/v97 — تبديل صلاحية تدريسية (رئيسية) في نموذج المدرس: الإطفاء يزيل
  // الرئيسي وكل فرعياته القابلة للمنح، ويُبقي ما خارج حدود المانح (مقفولاً).
  const toggleTeacherPerm = (key) => {
    const group = TEACHER_TREE.find((g) => g.key === key);
    const subKeys = group ? group.subs.map((s) => `${key}/${s}`) : [];
    setTForm((p) => {
      const cur = p.permissions || [];
      const grantableSubs = subKeys.filter((k) => canGrantTeacherPerm(k));
      const parentGrantable = canGrantTeacherPerm(key);
      const on = (parentGrantable && cur.includes(key)) || grantableSubs.every((k) => cur.includes(k));
      if (on) {
        const removable = new Set([ ...(parentGrantable ? [key] : []), ...grantableSubs ]);
        return { ...p, permissions: cur.filter((x) => !removable.has(x)) };
      }
      if (parentGrantable) {
        return { ...p, permissions: [...cur.filter((x) => !grantableSubs.includes(x)), key] };
      }
      // بلا رئيسية — فعّل الفرعيات القابلة للمنح فقط
      const add = grantableSubs.filter((k) => !cur.includes(k));
      return { ...p, permissions: [...cur, ...add] };
    });
  };

  // v97 — تبديل فرعية تدريسية واحدة: نفس منطق تفكيك الرئيسي مع احترام حدود
  // المانح (المقفول خارج حدوده لا يُمس).
  const toggleTeacherPermSub = (key, subKey) => {
    setTForm((p) => {
      const cur = p.permissions || [];
      const group = TEACHER_TREE.find((g) => g.key === key);
      const subKeys = group ? group.subs.map((s) => `${key}/${s}`) : [];
      const parentOn = cur.includes(key);
      let perms = parentOn ? cur.filter((x) => x !== key) : [...cur];
      if (parentOn) {
        // تفكيك الرئيسي: أضف كل الفرعيات (القابلة للمنح فقط — المقفولة موجودة أصلاً إن أضافها المالك)
        perms = [...perms, ...subKeys.filter((k) => canGrantTeacherPerm(k) && !perms.includes(k))];
      }
      perms = perms.includes(subKey) ? perms.filter((x) => x !== subKey) : [...perms, subKey];
      return { ...p, permissions: perms };
    });
  };

  const openAddA = () => {
    setAForm({ ...emptyAF });
    setUserPage({ type: 'addAdmin', data: null }); // v98 — صفحة كاملة بدل مربع الحوار
  };
  const openEditA = (a) => {
    setAForm({
      nameAr: a.nameAr || '',
      nameEn: a.nameEn || '',
      username: a.username,
      password: '',
      email: a.email || '',
      color: a.color || '#1B39C9',
      permissions: a.permissions || [],
    });
    setUserPage({ type: 'editAdmin', data: a }); // v98
  };

  const handleSaveAdmin = async () => {
    if (!userPage) return; // v98 — الصفحة الكاملة هي المصدر
    const isAdd = userPage.type === 'addAdmin';
    if (!aForm.nameAr || !aForm.username || (!aForm.password && isAdd)) {
      show(t('fieldRequired'), 'error');
      return;
    }
    if (isAdd && aForm.password.length < 8) {
      show(t('passwordTooShort'), 'error');
      return;
    }
    try {
      const payload = {
        nameAr: aForm.nameAr,
        nameEn: aForm.nameEn || aForm.nameAr,
        username: aForm.username,
        email: aForm.email || `${aForm.username}@academy.local`,
        password: aForm.password || undefined,
        color: aForm.color,
        permissions: aForm.permissions,
      };
      if (isAdd) await createAdmin(payload);
      else await updateAdmin(userPage.data.id, payload);
      setUserPage(null); // v98 — العودة للقائمة بعد الحفظ
      show(t('success'));
      loadAdmins();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleDeleteAdmin = async () => {
    try {
      await deleteAdmin(adminDelConfirm.id);
      setAdminDelConfirm({ open: false, id: '', label: '' });
      show(t('success'));
      loadAdmins();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // ---- Course form state ----
  const emptyCF = {
    titleAr: '', titleEn: '', descAr: '', descEn: '',
    level: 'beginner', durationAr: '', durationEn: '',
    priceAr: 'مجاني', priceEn: 'Free', isFree: true, image: '',
    priceAmount: '', currency: 'EGP',
    teacherId: '',
    teacherIds: [], // معلمون مشاركون (تدريس تعاوني — v4.5)
  };
  const [cForm, setCForm] = useState({ ...emptyCF });
  // مدير محتوى المقرر (دروس + مواد) — v4.5
  const [contentCourse, setContentCourse] = useState(null);

  const [setName, setSetName] = useState({ ar: settings.platformName.ar, en: settings.platformName.en, svc: settings.servicesUrl || '' });
  const [passForm, setPassForm] = useState({ old: '', newP: '', confirm: '' });

  useEffect(() => {
    setSetName({ ar: settings.platformName.ar, en: settings.platformName.en, svc: settings.servicesUrl || '' });
  }, [settings]);

  // ---- Modal openers ----
  // v95 — الافتراضي عند الإضافة = ما يستطيع المانح منحه فعلاً (المالك = الكل):
  // لا تُعرض صلاحية مقفلة «مُختارة» زوراً ثم لا تُخزَّن — ما تراه هو ما يُحفظ.
  const defaultTPerms = () => TEACHER_PERMS.filter(canGrantTeacherPerm);
  const openAddT = () => { setTForm({ ...emptyTF, permissions: defaultTPerms() }); setUserPage({ type: 'addTeacher', data: null }); }; // v98
  const openEditT = (tc) => {
    setTForm({
      nameAr: tc.nameAr || '', nameEn: tc.nameEn || '',
      username: tc.username, password: '',
      subjectAr: tc.subjectAr || '', subjectEn: tc.subjectEn || '',
      bioAr: tc.bioAr || '', bioEn: tc.bioEn || '',
      email: tc.email || '', color: tc.color || '#1B39C9',
      // v93 — مدرس بلا صلاحيات مخزّنة (سابقو الإصدار) = افتراضي ما يمكن منحه (v95)
      // v95 — مدرس له صلاحيات مخزّنة: تُعرض كما هي؛ ما يفوق حدود المانح يظهر مقفلاً
      //       والخادم يحفظه (mergeTeacherPermissions) — لا سحب صامت لمُنَح المالك.
      permissions: Array.isArray(tc.permissions) ? [...tc.permissions] : defaultTPerms(),
    });
    setUserPage({ type: 'editTeacher', data: tc }); // v98
  };

  const openAddS = () => { setTForm({ ...emptySF, color: '#00A291' }); setUserPage({ type: 'addStudent', data: null }); }; // v98
  const openEditS = (s) => {
    setTForm({
      nameAr: s.nameAr || '', nameEn: s.nameEn || '',
      username: s.username, password: '',
      email: s.email || '', color: s.color || '#00A291',
    });
    setUserPage({ type: 'editStudent', data: s }); // v98
  };

  const openAddC = () => {
    setCForm({ ...emptyCF, teacherId: teachers[0]?.id || '', teacherIds: [] });
    setModal({ open: true, type: 'addCourse', data: null });
  };
  const openEditC = (c) => {
    setCForm({
      titleAr: c.title?.ar || '', titleEn: c.title?.en || '',
      descAr: c.description?.ar || '', descEn: c.description?.en || '',
      level: (c.level || 'beginner').toLowerCase(),
      durationAr: c.duration?.ar || '', durationEn: c.duration?.en || '',
      priceAr: c.price?.ar || 'مجاني', priceEn: c.price?.en || 'Free',
      isFree: c.isFree !== false, image: c.image || '',
      // v122.8 — السعر الرقمي من priceNumeric (مخرج formatCourse) — كان يُقرأ من
      // c.price وهو كائن {ar,en} فكان الشرط typeof === 'number' خاطئاً دائماً،
      // فيفتح حقل السعر فارغاً عند التعديل ثم لا يُرسل السعر أبداً (حفظ وهمي).
      priceAmount: c.priceNumeric ? String(c.priceNumeric) : '',
      currency: c.currency || 'EGP',
      teacherId: c.teacherId || teachers[0]?.id || '',
      teacherIds: (c.teachers || []).map(u => u.id).filter(id => id !== (c.teacherId || '')),
    });
    setModal({ open: true, type: 'editCourse', data: c });
  };

  const openReset = (id, label) => {
    setResetForm({ newPassword: '', confirm: '' });
    setResetModal({ open: true, id, label });
  };

  // ---- Save handlers ----
  const handleSaveUser = async () => {
    if (!userPage) return; // v98 — الصفحة الكاملة هي المصدر
    const isStudent = userPage.type.includes('Student');
    const isAdd = userPage.type.startsWith('add');
    if (!tForm.nameAr || !tForm.nameEn || !tForm.username || (!tForm.password && isAdd)) {
      show(t('fieldRequired'), 'error');
      return;
    }
    if (!isStudent && (!tForm.subjectAr || !tForm.subjectEn)) {
      show(t('fieldRequired'), 'error');
      return;
    }
    try {
      const payload = {
        name: { ar: tForm.nameAr, en: tForm.nameEn },
        username: tForm.username,
        email: tForm.email,
        color: tForm.color,
      };
      if (!isStudent) {
        payload.subject = { ar: tForm.subjectAr, en: tForm.subjectEn };
        payload.bio = { ar: tForm.bioAr, en: tForm.bioEn };
        // v93 — صلاحيات المدرس تُرسل دائماً بشكل صريح (ما تراه في التشكبوكس هو ما يُخزَّن)
        payload.permissions = Array.isArray(tForm.permissions) ? tForm.permissions : [];
      }
      if (tForm.password) payload.password = tForm.password;

      if (isAdd) {
        if (isStudent) await addStudent(payload);
        else await addTeacher(payload);
      } else {
        if (isStudent) await updateStudent(userPage.data.id, payload);
        else await updateTeacher(userPage.data.id, payload);
      }
      setUserPage(null); // v98 — العودة للقائمة بعد الحفظ
      show(t('success'));
      refreshAll();
      if (isStudent) setSmSignal(x => x + 1); // v25
    } catch (err) {
      const msg = err.response?.data?.error || t('error');
      show(msg, 'error');
    }
  };

  const handleSaveCourse = async () => {
    const isAdd = modal.type === 'addCourse';
    if (!cForm.titleAr || !cForm.titleEn || !cForm.teacherId) {
      show(t('fieldRequired'), 'error');
      return;
    }
    // v122.8 — المقرر المدفوع بلا سعر رقمي موجب = «0 EGP» لدى الطالب
    // (السبب الجذري لبلاغات «لا وسيلة دفع» و«السعر صفر») — نرفض الحفظ صراحةً.
    if (!cForm.isFree && !(Number(cForm.priceAmount) > 0)) {
      show(t('priceAmountRequired'), 'error');
      return;
    }
    try {
      const payload = {
        title: { ar: cForm.titleAr, en: cForm.titleEn },
        description: { ar: cForm.descAr, en: cForm.descEn },
        level: cForm.level,
        duration: { ar: cForm.durationAr, en: cForm.durationEn },
        // v122.8 — المقرر المجاني يُرسل نص السعر المجاني صراحةً (كان يرسل النص
        // القديم «199 ج.م» مع isFree=true فتبدو بطاقة المقرر مدفوعة)
        price: cForm.isFree ? { ar: 'مجاني', en: 'Free' } : { ar: cForm.priceAr, en: cForm.priceEn },
        isFree: cForm.isFree,
        image: cForm.image,
        teacherId: cForm.teacherId,
        teacherIds: cForm.teacherIds, // معلمون مشاركون
      };
      // v122.8 — السعر الرقمي والعملة حقلاً مستقلاً — كانا يُكتبان فوق كائن price
      // (payload.price = Number(...)) فيُفقد نصا العرض معاً، ولم يكن DataContext
      // يرسل الرقم والعملة أصلاً → حفظ وهمي للسعر. الآن يُمرران كما هما.
      if (!cForm.isFree) {
        payload.priceAmount = cForm.priceAmount;
        payload.currency = cForm.currency || 'EGP';
      }
      if (isAdd) await addCourse(payload);
      else await updateCourse(modal.data.id, payload);
      setModal({ open: false, type: '', data: null });
      show(t('success'));
      refreshAll();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleDelete = async () => {
    try {
      if (delConfirm.type === 'course') await deleteCourse(delConfirm.id);
      else if (delConfirm.type === 'student') await deleteStudent(delConfirm.id);
      else await deleteTeacher(delConfirm.id);
      setDelConfirm({ open: false, id: '', type: '', label: '' });
      // v99 — الحذف ناعم: المدرس/الطالب/المقرر يظهر الآن في تبويب «الأرشيف»
      // (شاشة المالك) قابل للاستعادة بالتشكبوكس خلال 30 يوماً.
      show(lang === 'ar' ? 'نُقل إلى الأرشيف — استعده من تبويب «الأرشيف» خلال 30 يوماً' : 'Moved to Archive — restore it from the Archive tab within 30 days', 'success');
      refreshAll();
      if (delConfirm.type === 'student') setSmSignal(x => x + 1); // v25
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // v100 — تنفيذ الحذف الجماعي للمدرسين (المحددون بالتشكبوكس أو الكل) —
  // الحذف ناعم فينتقلون إلى تبويب «الأرشيف» قابلين للاستعادة 30 يوماً،
  // والخارج عن النطاق يرد في skipped بلا فشل كلي (نفس عقد v84 للطلبة).
  const handleBulkDeleteTeachers = async () => {
    if (!tBulkConfirm || tBulkBusy) return;
    setTBulkBusy(true);
    try {
      const payload = tBulkConfirm.all ? { all: true } : { ids: tBulkConfirm.ids };
      const r = await bulkDeleteTeachers(payload);
      const n = r?.trashed ?? r?.deleted ?? 0;
      const skipped = r?.skipped?.length || 0;
      show(lang === 'ar'
        ? `نُقل ${n} من المدرسين إلى الأرشيف${skipped ? ` — تم تجاهل ${skipped} خارج النطاق` : ''}`
        : `Moved ${n} teacher${n === 1 ? '' : 's'} to Archive${skipped ? ` — ${skipped} skipped` : ''}`, 'success');
      setTBulkConfirm(null);
      setTSel(new Set());
      refreshAll();
    } catch (err) {
      show(err?.response?.data?.error || t('error'), 'error');
    } finally {
      setTBulkBusy(false);
    }
  };

  // v100 — تنفيذ الحذف الجماعي للمقررات (المحددون بالتشكبوكس أو الكل) —
  // الحذف ناعم: المقرر بكل علاقاته ينتقل إلى تبويب «الأرشيف» (v99)
  // قابل للاستعادة بالتشكبوكس خلال 30 يوماً.
  const handleBulkDeleteCourses = async () => {
    if (!cBulkConfirm || cBulkBusy) return;
    setCBulkBusy(true);
    try {
      const payload = cBulkConfirm.all ? { all: true } : { ids: cBulkConfirm.ids };
      const r = await bulkDeleteCourses(payload);
      const n = r?.archived ?? r?.deleted ?? 0;
      const skipped = r?.skipped?.length || 0;
      show(lang === 'ar'
        ? `نُقل ${n} من المقررات إلى الأرشيف${skipped ? ` — تم تجاهل ${skipped} خارج النطاق` : ''}`
        : `Moved ${n} course${n === 1 ? '' : 's'} to Archive${skipped ? ` — ${skipped} skipped` : ''}`, 'success');
      setCBulkConfirm(null);
      setCSel(new Set());
      refreshAll();
    } catch (err) {
      show(err?.response?.data?.error || t('error'), 'error');
    } finally {
      setCBulkBusy(false);
    }
  };

  // v83 — نشر/إلغاء نشر مقرر من شاشة إدارة المقررات (الأدمن/المالك)
  const handleTogglePublish = async (c) => {
    setTogglingId(c.id);
    try {
      await updateCourse(c.id, { isPublished: !c.isPublished });
      show(t('success'));
      refreshAll();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setTogglingId('');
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
      setSmSignal(x => x + 1); // v25 — لا يغيّر القوائم لكنه يُبقي الشاشة متزامنة
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleSaveN = async () => {
    if (!setName.ar || !setName.en) { show(t('fieldRequired'), 'error'); return; }
    try {
      // v27 — حفظ الاسم + رابط بوابة الخدمات معاً (نفس نقطة النهاية)
      const svc = (setName.svc || '').trim();
      if (svc && !/^https?:\/\//i.test(svc)) { show(t('servicesUrlInvalid'), 'error'); return; }
      await updateAdminSettings({
        platformNameAr: setName.ar,
        platformNameEn: setName.en,
        servicesUrl: svc || null,
      });
      show(t('success'));
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleChP = async () => {
    if (!passForm.old || !passForm.newP || !passForm.confirm) { show(t('fieldRequired'), 'error'); return; }
    if (passForm.newP !== passForm.confirm) { show(t('passMismatch'), 'error'); return; }
    try {
      await changePassword(passForm.old, passForm.newP);
      setPassForm({ old: '', newP: '', confirm: '' });
      show(t('success'));
    } catch (err) {
      show(err.response?.data?.error || t('wrongPass'), 'error');
    }
  };

  // ---- Payment gateways handlers ----
  const loadGateways = useCallback(async () => {
    try {
      const gws = await getPaymentGateways();
      setGateways(gws);
      // Initialize form state from gateway data
      const forms = {};
      gws.forEach(gw => {
        let config = {};
        try { config = gw.config ? JSON.parse(gw.config) : {}; } catch {}
        forms[gw.name] = {
          isEnabled: gw.isEnabled,
          isSandbox: gw.isSandbox,
          apiKey: gw.apiKey || '',
          secretKey: '', // never pre-fill secrets
          webhookSecret: '',
          // v109 — Paymob: integration_id لكل وسيلة (بطاقة/محفظة/كشك) + iframe
          cardIntegrationId: config.cardIntegrationId || config.integrationId || '',
          walletIntegrationId: config.walletIntegrationId || '',
          kioskIntegrationId: config.kioskIntegrationId || '',
          iframeId: config.iframeId || '',
          // v116 — المحفظة المباشرة (وسيلة مستقلة بدون منصة): رقم/اسم/موفِّد فقط، لا API
          payeeNumber: config.payeeNumber || '',
          payeeName: config.payeeName || '',
          walletProvider: config.provider || '',
        };
      });
      setGwForms(forms);
    } catch (err) {
      console.error('Failed to load gateways:', err);
    }
  }, [getPaymentGateways]);

  const loadPayments = useCallback(async () => {
    try {
      const pays = await getAllPayments();
      setPayments(pays);
    } catch (err) {
      console.error('Failed to load payments:', err);
    }
  }, [getAllPayments]);

  const loadAdminSettings = useCallback(async () => {
    try {
      const s = await getAdminSettings();
      setAdminSettings(s);
    } catch (err) {
      console.error('Failed to load admin settings:', err);
    }
  }, [getAdminSettings]);

  // v70 — تحميل حالة بريد المنصة + ملء النموذج منها (كلمة المرور لا تُعاد أبداً)
  const loadSmtp = useCallback(async () => {
    try {
      const s = await getSmtpSettings();
      setSmtpStatus(s);
      setSmtpForm(p => ({
        ...p,
        host: s.host || p.host,
        port: String(s.port || p.port || '587'),
        secure: s.configured ? Boolean(s.secure) : p.secure,
        user: s.user || p.user,
        from: s.from || p.from,
        pass: '', // لا تُعرض كلمة المرور أبداً — الفارغ = إبقاء القديمة
      }));
    } catch (err) {
      console.error('Failed to load SMTP settings:', err);
    }
  }, [getSmtpSettings]);

  // ---- Owner-only loaders: commission, settlements, revenue ----
  const loadCommission = useCallback(async () => {
    try {
      const cs = await getCommissionSettings();
      setCommission(cs);
    } catch (err) {
      console.error('Failed to load commission:', err);
    }
  }, [getCommissionSettings]);

  const loadSettlements = useCallback(async () => {
    try {
      const s = await getOwnerSettlements();
      setSettlements(s);
    } catch (err) {
      console.error('Failed to load settlements:', err);
    }
  }, [getOwnerSettlements]);

  const loadOwnerRevenue = useCallback(async () => {
    try {
      const r = await getOwnerRevenue();
      setOwnerRevenue(r);
    } catch (err) {
      console.error('Failed to load owner revenue:', err);
    }
  }, [getOwnerRevenue]);

  const loadAdminRevenue = useCallback(async () => {
    try {
      const r = await getAdminRevenue();
      setAdminRevenue(r);
    } catch (err) {
      console.error('Failed to load admin revenue:', err);
    }
  }, [getAdminRevenue]);

  // Load gateway/settings data when switching to those tabs
  useEffect(() => {
    if (tab === 'payments') {
      loadGateways();
      loadPayments();
      if (!isOwner) loadAdminRevenue();
    }
    if (tab === 'live' || tab === 'settings') {
      loadAdminSettings();
      if (tab === 'settings') loadSmtp(); // v70 — حالة بريد المنصة
    }
    if (isOwner) {
      if (tab === 'commission') loadCommission();
      if (tab === 'settlements') loadSettlements();
      if (tab === 'revenue') loadOwnerRevenue();
    }
  }, [tab, loadGateways, loadPayments, loadAdminSettings, isOwner, loadCommission, loadSettlements, loadOwnerRevenue, loadAdminRevenue, loadSmtp]);

  // ---- Owner: save commission settings ----
  const handleSaveCommission = async () => {
    if (!commission) return;
    try {
      await updateCommissionSettings({
        type: commission.type,
        value: Number(commission.value),
        minCommission: Number(commission.minCommission || 0),
        maxCommission: Number(commission.maxCommission || 0),
      });
      show(t('success'));
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // ---- Owner: mark admin's pending settlements as settled ----
  const handleMarkSettled = async (adminId) => {
    try {
      const res = await markAdminSettled(adminId);
      show(`${t('success')} (${res.updated})`);
      loadSettlements();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // v122.6 — يقبل تجاوزات فورية (زر «تفعيل الآن وحفظ» في مؤشر حالة المحفظة)
  const handleSaveGateway = async (name, overrides = {}) => {
    const form = { ...(gwForms[name] || {}), ...overrides };
    if (!gwForms[name]) return;
    try {
      const data = {
        isEnabled: form.isEnabled,
        isSandbox: form.isSandbox,
      };
      if (form.apiKey) data.apiKey = form.apiKey;
      if (form.secretKey) data.secretKey = form.secretKey;
      if (form.webhookSecret) data.webhookSecret = form.webhookSecret;
      // Paymob-specific config — v104: نحافظ على مفاتيح الإعداد الأخرى القائمة
      // (baseUrl إقليمياً مثلاً) ولا نستبدل الكائن كله
      if (name === 'paymob') {
        let prev = {};
        const cur = gateways.find((g) => g.name === name);
        try { prev = cur?.config ? JSON.parse(cur.config) : {}; } catch {}
        data.config = JSON.stringify({
          ...prev,
          cardIntegrationId: form.cardIntegrationId || '',
          walletIntegrationId: form.walletIntegrationId || '',
          kioskIntegrationId: form.kioskIntegrationId || '',
          iframeId: form.iframeId || '',
        });
      }
      // v116 — المحفظة المباشرة: رقم محفظة + اسم + موفِّد فقط (لا API/secretKey). وسيلة مستقلة بدون منصة دفع.
      if (name === 'wallet') {
        data.config = JSON.stringify({
          payeeNumber: form.payeeNumber || '',
          payeeName: form.payeeName || '',
          provider: form.walletProvider || '',
        });
      }
      await updatePaymentGateway(name, data);
      show(t('success'));
      loadGateways(); // refresh
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // v104 — نسخ روابط النداء إلى الحافظة (شاشة Paymob)
  const copyCallbackUrl = (key, url) => {
    try { navigator.clipboard?.writeText(url); } catch { /* حافظة غير متاحة */ }
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((k) => (k === key ? '' : k)), 1800);
  };

  const handleSaveAgora = async () => {
    if (!adminSettings) return;
    try {
      await updateAdminSettings({
        agoraAppId: adminSettings.agoraAppId,
        agoraAppCert: adminSettings.agoraAppCert?.startsWith('••') ? undefined : (adminSettings.agoraAppCert || undefined),
      });
      show(t('success'));
      loadAdminSettings();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  // ---- v70 — بريد المنصة (SMTP): حفظ / مسح / رسالة اختبارية ----
  const handleSaveSmtp = async () => {
    if (!smtpForm.host.trim()) {
      show(lang === 'ar' ? 'أدخل خادم SMTP أولاً (أو امسح الإعداد)' : 'Enter the SMTP host first (or clear the config)', 'error');
      return;
    }
    setSmtpBusy(true);
    try {
      const s = await saveSmtpSettings({
        host: smtpForm.host.trim(),
        port: parseInt(smtpForm.port || '587', 10),
        secure: Boolean(smtpForm.secure),
        user: smtpForm.user.trim(),
        pass: smtpForm.pass, // فارغ أو مُقنَّع = إبقاء المحفوظة
        from: smtpForm.from.trim(),
      });
      setSmtpStatus(s);
      setSmtpForm(p => ({ ...p, pass: '' }));
      show(lang === 'ar' ? 'تم حفظ إعدادات البريد' : 'Mail settings saved');
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setSmtpBusy(false);
    }
  };

  const handleClearSmtp = async () => {
    setSmtpBusy(true);
    try {
      const s = await clearSmtpSettings();
      setSmtpStatus(s);
      setSmtpForm(p => ({ ...p, host: '', pass: '' }));
      show(lang === 'ar' ? 'تم مسح إعداد البريد — عاد الخادم لمتغيرات البيئة إن وُجدت' : 'Mail config cleared — server falls back to env vars if set');
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setSmtpBusy(false);
    }
  };

  const handleTestSmtp = async () => {
    if (!smtpTestTo.trim()) {
      show(lang === 'ar' ? 'أدخل بريد الاستلام للرسالة التجريبية' : 'Enter the recipient email for the test message', 'error');
      return;
    }
    setSmtpBusy(true);
    try {
      await testSmtpSettings(smtpTestTo.trim());
      show(lang === 'ar' ? 'تم الإرسال فعلاً — افحص صندوق البريد (والمزعج أيضاً)' : 'Sent for real — check the inbox (and spam too)', 'success');
    } catch (err) {
      // نص خطأ النقل الحقيقي يظهر للمالك — هذا هو الفرق عن «تم الإرسال» الكاذبة
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setSmtpBusy(false);
    }
  };

  // ---- Render helpers ----
  // v83 — فلتر بحث شاشة المقررات (العنوان أو اسم المعلم)
  const courseQuery = courseSearch.trim().toLowerCase();
  const visibleCourses = courseQuery
    ? allCourses.filter(c => [
        c.title?.ar, c.title?.en, c.teacherName?.ar, c.teacherName?.en,
      ].filter(Boolean).join(' ').toLowerCase().includes(courseQuery))
    : allCourses;

  // v100 — مساعدو التحديد الجماعي لشاشة المدرسين (نمط شاشة الطلاب v79)
  const toggleTSel = (id) => setTSel((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const tAllSelected = teachers.length > 0 && teachers.every((u) => tSel.has(u.id));
  const toggleTAll = () => setTSel(tAllSelected ? new Set() : new Set(teachers.map((u) => u.id)));

  // v100 — مساعدو التحديد الجماعي لشاشة المقررات (على المعروض بعد البحث)
  const toggleCSel = (id) => setCSel((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const cAllSelected = visibleCourses.length > 0 && visibleCourses.every((c) => cSel.has(c.id));
  const toggleCAll = () => setCSel(cAllSelected ? new Set() : new Set(visibleCourses.map((c) => c.id)));
  const renderUserRow = (u, type) => {
    const isStudent = type === 'student';
    return (
      <tr key={u.id} className={tSel.has(u.id) ? 'bg-pri-50/40' : ''}>
        {/* v100 — تشكبوكس التحديد الجماعي لصف المدرس (شاشة المالك/الأدمن) */}
        {!isStudent && canBulkDeleteTeachers && (
          <td className="w-10">
            <input
              type="checkbox"
              checked={tSel.has(u.id)}
              onChange={() => toggleTSel(u.id)}
              className="w-4 h-4 accent-pri shrink-0 cursor-pointer"
              aria-label={lang === 'ar' ? `تحديد ${u.nameAr || u.username}` : `Select ${u.nameAr || u.username}`}
            />
          </td>
        )}
        <td>
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center text-white font-black" style={{ background: u.color || '#1B39C9' }}>
              {(u.nameAr || 'U').charAt(0)}
            </div>
            <span className="font-bold text-dark text-[15px]">{lang === 'ar' ? u.nameAr : (u.nameEn || u.nameAr)}</span>
          </div>
        </td>
        <td className="text-muted font-mono text-sm">{u.username}</td>
        <td className="hidden md:table-cell text-dark2 text-sm">{u.email || '—'}</td>
        {!isStudent && (
          <td className="hidden lg:table-cell text-dark2">
            {lang === 'ar' ? (u.subjectAr || '—') : (u.subjectEn || u.subjectAr || '—')}
          </td>
        )}
        {!isStudent && (
          // v93 — شارات صلاحيات المدرس في جدول شاشة المدرسين
          <td className="hidden lg:table-cell">
            <div className="flex flex-wrap gap-1 max-w-[220px]">
              {(u.permissions || []).map(p => (
                <span key={p} className="px-2 py-0.5 rounded-md bg-vio-50 text-vio text-[10px] font-bold whitespace-nowrap">
                  {TEACHER_PERM_LABELS[p] || p}
                </span>
              ))}
              {(!u.permissions || u.permissions.length === 0) && (
                <span className="text-xs text-muted italic">—</span>
              )}
            </div>
          </td>
        )}
        {isStudent && (
          <td className="hidden lg:table-cell">
            <span className="bg-pri-50 text-pri px-4 py-1.5 rounded-xl text-sm font-extrabold">
              {u._count?.coursesEnrolled || 0}
            </span>
          </td>
        )}
        {!isStudent && (
          <td className="hidden lg:table-cell">
            <span className="bg-pri-50 text-pri px-4 py-1.5 rounded-xl text-sm font-extrabold">
              {u._count?.coursesTaught || 0}
            </span>
          </td>
        )}
        <td>
          <div className="flex items-center gap-2">
            <button
              onClick={() => isStudent ? openEditS(u) : openEditT(u)}
              className="w-10 h-10 rounded-xl bg-acc-50 text-acc hover:bg-acc-100 flex items-center justify-center transition-colors"
              title={t('edit')}
            >
              <i className="fas fa-pen text-sm" />
            </button>
            <button
              onClick={() => openReset(u.id, lang === 'ar' ? u.nameAr : (u.nameEn || u.nameAr))}
              className="w-10 h-10 rounded-xl bg-acc-50 text-acc-dark hover:bg-acc-100 flex items-center justify-center transition-colors"
              title={t('resetPassword')}
            >
              <i className="fas fa-key text-sm" />
            </button>
            <button
              onClick={() => setDelConfirm({
                open: true, id: u.id, type,
                label: lang === 'ar' ? u.nameAr : (u.nameEn || u.nameAr),
              })}
              className="w-10 h-10 rounded-xl bg-rose2-50 text-rose2 hover:bg-rose2-100 flex items-center justify-center transition-colors"
              title={t('delete')}
            >
              <i className="fas fa-trash text-sm" />
            </button>
          </div>
        </td>
      </tr>
    );
  };


  // ---- v98 — أقسام الصلاحيات للصفحة الكاملة (منقولة نصاً من مربعَي الحوار
  // القديمين — نفس أشجار v97 وبنفس حدود المنح وبلا أي تغيير منطقي) ----
  const adminPermsSection = (
    <div className="field-group">
      <label className="field-label">{t('selectPermissions')}</label>
      <div className="bg-vio-50 rounded-xl p-3 mb-3 text-xs text-vio flex items-start gap-2">
        <i className="fas fa-info-circle mt-0.5" />
        <span>{t('adminScopeHint')}</span>
      </div>
      {/* شجرة الصلاحيات (v97): كل صلاحية رئيسية تحتها فرعيات يمكن تفعيل
          أو تعطيل أي منها. مربع الرئيسي ثلاثي الحالة: تفعيله يمنح المجموعة
          كلها، والفرعيات تعمل كلٌّ على حدة. */}
      <div className="flex flex-col gap-2">
        {ADMIN_TREE.map(group => {
          const subKeys = group.subs.map(s => `${group.key}/${s}`);
          const parentOn = aForm.permissions.includes(group.key);
          const subOn = subKeys.filter(k => aForm.permissions.includes(k)).length;
          const allOn = parentOn || subOn === subKeys.length;
          const someOn = parentOn || subOn > 0;
          return (
            <div
              key={group.key}
              className={`rounded-xl border transition-all ${allOn ? 'border-vio-light bg-vio-50/60' : someOn ? 'border-vio-light/60 bg-gray-50' : 'border-gray-200'}`}
            >
              <label className={`flex items-start gap-3 p-3 cursor-pointer`}>
                <input
                  ref={el => { if (el) el.indeterminate = someOn && !allOn; }}
                  type="checkbox"
                  checked={allOn}
                  onChange={() => togglePerm(group.key)}
                  className="w-4 h-4 mt-0.5"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-bold text-dark">{PERM_LABELS[group.key] || group.key}</span>
                  <span className="text-[11px] text-muted leading-snug">
                    {t('permSubsCount').replace('{on}', String(parentOn ? subKeys.length : subOn)).replace('{total}', String(subKeys.length))}
                  </span>
                </span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 px-3 pb-3 ps-9">
                {subKeys.map(sk => (
                  <label
                    key={sk}
                    className={`flex items-center gap-2 p-2 rounded-lg border text-xs cursor-pointer transition-all ${
                      parentOn || aForm.permissions.includes(sk)
                        ? 'border-vio-light bg-vio-50 text-vio font-bold'
                        : 'border-gray-200 bg-white text-dark2 hover:bg-gray-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={parentOn || aForm.permissions.includes(sk)}
                      onChange={() => togglePermSub(group.key, sk)}
                      className="w-3.5 h-3.5"
                    />
                    <span className="leading-snug">{PERM_SUB_LABELS[sk] || sk}</span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  const teacherPermsSection = (
    <div className="field-group">
      <label className="field-label">{t('teacherPermissions')}</label>
      <div className="bg-vio-50 rounded-xl p-3 mb-3 text-xs text-vio flex items-start gap-2">
        <i className="fas fa-info-circle mt-0.5" />
        <span>{t('teacherPermsHint')}</span>
      </div>
      {/* شجرة صلاحيات المدرس (v97): الرئيسية بفرعياتها، كل واحدة تُفعَّل
          على حدة، في حدود صلاحيات الأدمن (المقفول خارج حدوده يظهر
          محفوظاً ولا يُمس — لا سحب صامت). */}
      <div className="flex flex-col gap-2">
        {TEACHER_TREE.map(group => {
          const subKeys = group.subs.map(s => `${group.key}/${s}`);
          const parentGrantable = canGrantTeacherPerm(group.key);
          const parentOn = (tForm.permissions || []).includes(group.key);
          const grantableSubs = subKeys.filter(canGrantTeacherPerm);
          const lockedSubs = subKeys.filter(k => (tForm.permissions || []).includes(k) && !canGrantTeacherPerm(k));
          const onCount = subKeys.filter(k => parentOn || (tForm.permissions || []).includes(k)).length;
          const allOn = onCount === subKeys.length;
          const someOn = onCount > 0;
          return (
            <div
              key={group.key}
              className={`rounded-xl border transition-all ${
                !parentGrantable && grantableSubs.length === 0 && lockedSubs.length === 0
                  ? 'opacity-55 border-gray-200 bg-gray-50'
                  : allOn
                    ? 'border-vio-light bg-vio-50/60'
                    : someOn
                      ? 'border-vio-light/60 bg-gray-50'
                      : 'border-gray-200'
              }`}
            >
              <label
                title={parentGrantable ? '' : t('teacherPermNotGrantable')}
                className={`flex items-start gap-3 p-3 ${parentGrantable ? 'cursor-pointer' : 'cursor-not-allowed'}`}
              >
                <input
                  ref={el => { if (el) el.indeterminate = someOn && !allOn; }}
                  type="checkbox"
                  className="w-4 h-4 mt-0.5"
                  disabled={!parentGrantable}
                  checked={allOn}
                  onChange={() => toggleTeacherPerm(group.key)}
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-bold text-dark">{TEACHER_PERM_LABELS[group.key] || group.key}</span>
                  <span className="text-[11px] text-muted leading-snug">
                    {t('permSubsCount').replace('{on}', String(onCount)).replace('{total}', String(subKeys.length))}
                  </span>
                </span>
                {!parentGrantable && <i className="fas fa-lock text-[10px] text-muted ms-auto mt-1" />}
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 px-3 pb-3 ps-9">
                {subKeys.map(sk => {
                  const grantable = canGrantTeacherPerm(sk);
                  const checked = parentOn || (tForm.permissions || []).includes(sk);
                  return (
                    <label
                      key={sk}
                      title={grantable || lockedSubs.includes(sk) ? '' : t('teacherPermNotGrantable')}
                      className={`flex items-center gap-2 p-2 rounded-lg border text-xs transition-all ${
                        !grantable && !lockedSubs.includes(sk)
                          ? 'opacity-55 cursor-not-allowed border-gray-200 bg-gray-50 text-dark2'
                          : checked
                            ? 'border-vio-light bg-vio-50 text-vio font-bold cursor-pointer'
                            : 'border-gray-200 bg-white text-dark2 hover:bg-gray-50 cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="w-3.5 h-3.5"
                        disabled={!grantable}
                        checked={checked}
                        onChange={() => toggleTeacherPermSub(group.key, sk)}
                      />
                      <span className="leading-snug">{TEACHER_PERM_LABELS[sk] || sk}</span>
                      {!grantable && lockedSubs.includes(sk) && <i className="fas fa-lock text-[10px] text-muted ms-auto" />}
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-surface main-content transition-all">
      <Sidebar items={tabs} activeTab={tab} onTabChange={(id) => { setContentCourse(null); setUserPage(null); setTab(id); }} isOpen={sideOpen} onToggle={() => setSideOpen(p => !p)} />
      <Header title={tabs.find(x => x.id === tab)?.label || ''} onMenuToggle={() => setSideOpen(p => !p)} />
      <main className="p-6 lg:p-10">
        {/* مدير محتوى المقرر يطغى على التبويبات عند الفتح */}
        {contentCourse && (
          <div className="anim-fade">
            <button onClick={() => { setContentCourse(null); refreshAll(); }} className="btn btn-pri btn-sm mb-4">
              <i className="fas fa-arrow-right" />{t('backToDashboard')}
            </button>
            <CourseContentManager course={contentCourse} />
          </div>
        )}

        {/* v98 — صفحة كاملة لإضافة/تعديل الأدمن/المدرس/الطالب (طلب المالك):
            مربع الحوار الضيق استُبدل بشاشة تملأ الصفحة مثل عرض المقررات —
            شجرة الصلاحيات تُبنى هنا نفسها (بكل حدود المنح v97) وتُمرَّر
            للمكوّن العام، والطالب بلا بطاقة صلاحيات. */}
        {!contentCourse && userPage && (
          <UserFormPage
            page={userPage}
            onBack={() => setUserPage(null)}
            onSave={userPage.type.includes('Admin') ? handleSaveAdmin : handleSaveUser}
            form={userPage.type.includes('Admin') ? aForm : tForm}
            setForm={userPage.type.includes('Admin') ? setAForm : setTForm}
            permsTitle={userPage.type.includes('Admin') ? t('selectPermissions') : t('teacherPermissions')}
            permsSection={
              userPage.type.includes('Admin') ? adminPermsSection
                : userPage.type.includes('Student') ? null
                  : teacherPermsSection
            }
          />
        )}
        {!contentCourse && !userPage && tab === 'overview' && (
          <div className="anim-fade">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-6 mb-10">
              <StatCard icon="fa-chalkboard-teacher" color="#1B39C9" bgColor="#EEF1FB" label={t('totalTeachers')} value={stats.teachers} delay={0} accent="#5B72E0" />
              <StatCard icon="fa-book-open" color="#D9C108" bgColor="#FCF9DE" label={t('totalCourses')} value={stats.courses} delay={100} accent="#F5EA0E" />
              <StatCard icon="fa-graduation-cap" color="#E11D48" bgColor="#FFF1F2" label={t('totalStudents')} value={stats.students} delay={200} accent="#FB7185" />
              <StatCard icon="fa-star" color="#00A291" bgColor="#E6FAF6" label={t('avgRating')} value={stats.avgRating?.toFixed?.(1) || '0.0'} delay={300} accent="#00C4AE" />
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-10">
              <div className="card-flat p-7">
                <h3 className="text-lg font-extrabold text-dark mb-5 flex items-center gap-3">
                  <span className="w-10 h-10 rounded-xl bg-acc-50 text-acc flex items-center justify-center"><i className="fas fa-bolt" /></span>
                  {t('quickActions')}
                </h3>
                <div className="flex flex-wrap gap-3">
                  <button onClick={openAddT} className="btn btn-pri"><i className="fas fa-plus" />{t('addTeacher')}</button>
                  <button onClick={openAddS} className="btn btn-acc"><i className="fas fa-plus" />{t('addStudent')}</button>
                  <button onClick={openAddC} className="btn btn-pri"><i className="fas fa-plus" />{t('addCourse')}</button>
                  <button onClick={() => setTab('courses')} className="btn btn-ghost"><i className="fas fa-book" />{t('allCourses')}</button>
                </div>
              </div>
              <div className="card-flat p-7">
                <h3 className="text-lg font-extrabold text-dark mb-5 flex items-center gap-3">
                  <span className="w-10 h-10 rounded-xl bg-pri-50 text-pri flex items-center justify-center"><i className="fas fa-clock" /></span>
                  {t('recentActivity')}
                </h3>
                <div className="space-y-4">
                  {teachers.slice(0, 3).map(tc => (
                    <div key={tc.id} className="flex items-center gap-4">
                      <div className="w-11 h-11 rounded-2xl flex items-center justify-center text-white font-black text-sm" style={{ background: tc.color }}>
                        {(tc.nameAr || 'T').charAt(0)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-[15px] font-bold text-dark truncate">{lang === 'ar' ? tc.nameAr : (tc.nameEn || tc.nameAr)}</p>
                        <p className="text-sm text-muted">{tc._count?.coursesTaught || 0} {t('courses')}</p>
                      </div>
                    </div>
                  ))}
                  {teachers.length === 0 && <p className="text-muted text-center py-8">{t('noData')}</p>}
                </div>
              </div>
            </div>
            <h3 className="text-xl font-extrabold text-dark mb-6">{t('allCourses')}</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {allCourses.slice(0, 6).map(c => (
                <div key={c.id} className="card overflow-hidden">
                  <div className="relative h-36 overflow-hidden">
                    {c.image && <img src={c.image} alt="" className="w-full h-full object-cover" />}
                    {!c.image && <div className="w-full h-full bg-gradient-to-br from-pri to-acc" />}
                  </div>
                  <div className="p-5">
                    <h4 className="font-extrabold text-dark text-[15px] mb-1 truncate">{c.title[lang]}</h4>
                    <p className="text-muted text-sm mb-3">{c.teacherName?.[lang]}</p>
                    <div className="flex items-center justify-between">
                      <span className="text-muted text-xs"><i className="fas fa-users me-1 text-pri" />{c.students}</span>
                      <span className="text-acc font-bold text-sm"><i className="fas fa-star me-1" />{c.rating?.toFixed?.(1)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {!contentCourse && !userPage && tab === 'admins' && isOwner && (
          <div className="anim-fade">
            <div className="flex items-center justify-between mb-8">
              <div>
                <h2 className="text-xl font-extrabold text-dark">{t('manageAdmins')}</h2>
                <p className="text-muted text-sm mt-1">{t('adminScopeHint')}</p>
              </div>
              <button onClick={openAddA} className="btn btn-pri">
                <i className="fas fa-plus" />{t('addAdmin')}
              </button>
            </div>
            <div className="card-flat overflow-hidden">
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t('nameAr')}</th>
                      <th>{t('username')}</th>
                      <th className="hidden md:table-cell">{t('email')}</th>
                      <th>{t('permissions')}</th>
                      <th className="hidden lg:table-cell">{t('createdByMe')}</th>
                      <th>{t('actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {admins.map(a => (
                      <tr key={a.id}>
                        <td>
                          <div className="flex items-center gap-3">
                            <div className="w-11 h-11 rounded-2xl flex items-center justify-center text-white font-black" style={{ background: a.color || '#1B39C9' }}>
                              {(a.nameAr || 'A').charAt(0)}
                            </div>
                            <div>
                              <p className="font-bold text-dark text-sm">{lang === 'ar' ? a.nameAr : (a.nameEn || a.nameAr)}</p>
                              <p className="text-xs text-muted">{t('adminRole')}</p>
                            </div>
                          </div>
                        </td>
                        <td className="font-mono text-sm">{a.username}</td>
                        <td className="hidden md:table-cell text-dark2 text-sm">{a.email}</td>
                        <td>
                          <div className="flex flex-wrap gap-1 max-w-xs">
                            {(a.permissions || []).map(p => (
                              <span key={p} className="px-2 py-0.5 rounded-md bg-vio-50 text-vio text-[10px] font-bold whitespace-nowrap">
                                {permLabel(p)}
                              </span>
                            ))}
                            {(!a.permissions || a.permissions.length === 0) && (
                              <span className="text-xs text-muted italic">—</span>
                            )}
                          </div>
                        </td>
                        <td className="hidden lg:table-cell">
                          <span className="bg-pri-50 text-pri px-3 py-1 rounded-lg text-xs font-bold">
                            {a._count?.createdUsers || 0}
                          </span>
                        </td>
                        <td>
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => openEditA(a)}
                              className="w-10 h-10 rounded-xl bg-acc-50 text-acc hover:bg-acc-100 flex items-center justify-center"
                              title={t('edit')}
                            >
                              <i className="fas fa-pen text-sm" />
                            </button>
                            <button
                              onClick={() => setAdminDelConfirm({
                                open: true, id: a.id,
                                label: lang === 'ar' ? a.nameAr : (a.nameEn || a.nameAr),
                              })}
                              className="w-10 h-10 rounded-xl bg-rose2-50 text-rose2 hover:bg-rose2-100 flex items-center justify-center"
                              title={t('delete')}
                            >
                              <i className="fas fa-trash text-sm" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {admins.length === 0 && (
                      <tr><td colSpan="6" className="text-center py-16 text-muted text-lg">{t('noAdmins')}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {!contentCourse && !userPage && tab === 'teachers' && (
          <div className="anim-fade">
            <div className="flex items-center justify-between mb-8 flex-wrap gap-3">
              <h2 className="text-xl font-extrabold text-dark">
                {t('manageTeachers')}
                <span className="bg-pri-50 text-pri px-3 py-1 rounded-xl text-sm font-extrabold ms-3">{teachers.length}</span>
              </h2>
              <div className="flex items-center gap-3 flex-wrap">
                {/* v100 — الحذف الجماعي للمدرسين: كل المدرسين دفعة واحدة (طلب المالك) */}
                {canBulkDeleteTeachers && teachers.length > 0 && (
                  <button
                    onClick={() => setTBulkConfirm({ all: true, count: teachers.length })}
                    className="btn btn-ghost btn-sm whitespace-nowrap text-rose2"
                  >
                    <i className="fas fa-trash text-rose2" />{lang === 'ar' ? 'حذف كل المدرسين' : 'Delete all teachers'}
                  </button>
                )}
                <button onClick={openAddT} className="btn btn-pri"><i className="fas fa-plus" />{t('addTeacher')}</button>
              </div>
            </div>

            {/* v100 — شريط الإجراء الجماعي للمدرسين المحددين بالتشكبوكس */}
            {canBulkDeleteTeachers && tSel.size > 0 && (
              <div className="card-flat p-4 mb-4 flex items-center justify-between gap-3 flex-wrap border-2 border-pri-100 bg-pri-50/40">
                <span className="font-extrabold text-dark text-sm">
                  <i className="fas fa-user-check text-pri me-2" />
                  {lang === 'ar' ? `تم تحديد ${tSel.size} من المدرسين` : `${tSel.size} teachers selected`}
                </span>
                <div className="flex items-center gap-2 flex-wrap">
                  <button onClick={() => setTBulkConfirm({ ids: [...tSel], count: tSel.size })} className="btn btn-danger btn-sm whitespace-nowrap">
                    <i className="fas fa-trash" />{lang === 'ar' ? 'حذف المحددين' : 'Delete selected'}
                  </button>
                  <button onClick={() => setTSel(new Set())} className="btn btn-ghost btn-sm whitespace-nowrap">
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
                      {canBulkDeleteTeachers && (
                        <th className="w-10">
                          <input
                            type="checkbox"
                            checked={tAllSelected}
                            onChange={toggleTAll}
                            className="w-4 h-4 accent-pri shrink-0 cursor-pointer"
                            title={lang === 'ar' ? 'تحديد الكل' : 'Select all'}
                            aria-label={lang === 'ar' ? 'تحديد كل المدرسين' : 'Select all teachers'}
                          />
                        </th>
                      )}
                      <th>{t('teacherName')}</th>
                      <th>{t('username')}</th>
                      <th className="hidden md:table-cell">{t('email')}</th>
                      <th className="hidden lg:table-cell">{t('subjectAr')}</th>
                      <th className="hidden lg:table-cell">{t('permissions')}</th>
                      <th className="hidden lg:table-cell">{t('courses')}</th>
                      <th>{t('actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {teachers.map(tc => renderUserRow(tc, 'teacher'))}
                    {teachers.length === 0 && (
                      <tr><td colSpan={canBulkDeleteTeachers ? 8 : 7} className="text-center py-16 text-muted text-lg">{t('noData')}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {!contentCourse && !userPage && tab === 'students' && (
          <div className="anim-fade">
            {/* v61 — تقرير بيانات الطلاب المسجلة (أكسل) — طلب المالك رقم 3 */}
            <div className="flex justify-end mb-4 gap-2 flex-wrap">
              {/* v62 — التبديل: الشاشة المستقلة للطلاب (الافتراضي) ↔ العرض حسب المقررات */}
              <button
                onClick={() => setStudentsView(p => p === 'profiles' ? 'courses' : 'profiles')}
                className={`btn ${studentsView === 'courses' ? 'btn-pri' : 'btn-ghost'} btn-sm`}
              >
                <i className={`fas ${studentsView === 'courses' ? 'fa-address-book' : 'fa-layer-group'}`} />
                {studentsView === 'courses' ? t('backToAllStudents') : t('showByCourses')}
              </button>
              <button
                onClick={async () => {
                  try {
                    await exportUsersXlsx();
                    show(t('exportDone'), 'success');
                  } catch (err) {
                    show(err?.message || t('error'), 'error');
                  }
                }}
                className="btn btn-ghost btn-sm"
              >
                <i className="fas fa-file-excel text-em2" />{t('exportExcel')} — {t('studentsReportTitle')}
              </button>
            </div>
            {studentsView === 'courses' ? (
              /* v25 — إدارة الطلاب حسب المقررات (موحّدة للمعلم/الأدمن/المالك) */
              <StudentsManager
                mode="admin"
                refreshSignal={smSignal}
                onAddAccount={openAddS}
                onEditAccount={openEditS}
                onResetPassword={(id, label) => openReset(id, label)}
                onDeleteAccount={(u) => setDelConfirm({
                  open: true, id: u.id, type: 'student',
                  label: lang === 'ar' ? u.nameAr : (u.nameEn || u.nameAr),
                })}
                onAccountsChanged={() => { refreshAll(); setSmSignal(x => x + 1); }} /* v84 — مزامنة بعد الإزالة الجماعية */
              />
            ) : (
              /* v62 — الشاشة المستقلة: بحث عام عن الطالب + ملفه الشامل (طلب المالك) */
              <StudentsScreen
                mode="admin"
                refreshSignal={smSignal}
                onAddAccount={openAddS}
                onEditAccount={openEditS}
                onResetPassword={(id, label) => openReset(id, label)}
                onDeleteAccount={(u) => setDelConfirm({
                  open: true, id: u.id, type: 'student',
                  label: lang === 'ar' ? u.nameAr : (u.nameEn || u.nameAr),
                })}
                onAccountsChanged={() => { refreshAll(); setSmSignal(x => x + 1); }} /* v84 — مزامنة بعد الإزالة الجماعية */
              />
            )}
          </div>
        )}

        {!contentCourse && !userPage && tab === 'archive' && (
          // v99 — أرشيف المدرسين/الطلبة/الأدمن/المقررات (طلب المالك):
          // شاشة واحدة للمالك تعرض كل المحذوفات الأربعة وتخزن لقطاتها على
          // Drive وتعيد أي منها بالتشكبوكس — والمدرسون المحذوفون يظهرون
          // هنا من بابها الخاص (كانت السلة مدفونة داخل شاشة الطلاب فقط).
          <div className="anim-fade">
            <div className="flex items-center justify-between mb-6 flex-wrap gap-2">
              <h2 className="text-xl font-extrabold text-dark">
                <i className="fas fa-box-archive text-pri me-2" />
                {lang === 'ar' ? 'الأرشيف — المدرسون والطلبة والأدمن والمقررات' : 'Archive — Teachers, Students, Admins & Courses'}
              </h2>
            </div>
            <ArchiveScreen onChanged={refreshAll} />
          </div>
        )}

        {!contentCourse && !userPage && tab === 'access-codes' && (
          <div className="anim-fade">
            {/* v61 — توليد وإدارة أكواد الوصول الفردية للمقررات المدفوعة */}
            <AccessCodesPanel />
          </div>
        )}

        {!contentCourse && !userPage && tab === 'courses' && (
          <div className="anim-fade">
            <div className="flex items-center justify-between mb-6 flex-wrap gap-4">
              <h2 className="text-xl font-extrabold text-dark">
                {t('manageCourses')}
                <span className="bg-pri-50 text-pri px-3 py-1 rounded-xl text-sm font-extrabold ms-3">{allCourses.length}</span>
              </h2>
              <div className="flex items-center gap-3 flex-wrap">
                {/* v83 — بحث بعنوان المقرر أو المعلم مثل شاشة الطلاب */}
                <div className="relative">
                  <i className="fas fa-search absolute top-1/2 -translate-y-1/2 start-4 text-muted" />
                  <input
                    type="text"
                    value={courseSearch}
                    onChange={(e) => setCourseSearch(e.target.value)}
                    placeholder={t('searchCoursesPh')}
                    className="field-input ps-12 w-64"
                  />
                </div>
                {/* v100 — تحديد الكل على المعروض بعد البحث (طلب المالك: حذف جماعي للمقررات) */}
                {canBulkDeleteCourses && visibleCourses.length > 0 && (
                  <button onClick={toggleCAll} className="btn btn-ghost btn-sm whitespace-nowrap">
                    <i className={`fas ${cAllSelected ? 'fa-square-check text-pri' : 'fa-list-check'}`} />
                    {cAllSelected ? (lang === 'ar' ? 'إلغاء تحديد الكل' : 'Deselect all') : (lang === 'ar' ? 'تحديد الكل' : 'Select all')}
                  </button>
                )}
                {/* v100 — الحذف الجماعي للمقررات: كل المقررات دفعة واحدة (طلب المالك) */}
                {canBulkDeleteCourses && allCourses.length > 0 && (
                  <button
                    onClick={() => setCBulkConfirm({ all: true, count: allCourses.length })}
                    className="btn btn-ghost btn-sm whitespace-nowrap text-rose2"
                  >
                    <i className="fas fa-trash text-rose2" />{lang === 'ar' ? 'حذف كل المقررات' : 'Delete all courses'}
                  </button>
                )}
                <button onClick={openAddC} className="btn btn-pri"><i className="fas fa-plus" />{t('addCourse')}</button>
              </div>
            </div>
            {/* v83 — لافتة فشل تحميل المقررات + إعادة المحاولة (بأسلوب شاشة الطلاب) */}
            {loadErrors.courses && (
              <div className="card-flat p-4 mb-5 flex items-center justify-between gap-3 flex-wrap" style={{ border: '1px solid #F5EA0E', background: '#FCF9DE' }}>
                <p className="text-sm font-bold" style={{ color: '#6E5F04' }}>
                  <i className="fas fa-triangle-exclamation me-2" />
                  {t('coursesLoadFailed')}
                </p>
                <button onClick={refreshAll} className="btn btn-ghost btn-sm shrink-0">
                  <i className="fas fa-rotate-right" />{t('retry')}
                </button>
              </div>
            )}
            {/* v100 — شريط الإجراء الجماعي للمقررات المحددة بالتشكبوكس */}
            {canBulkDeleteCourses && cSel.size > 0 && (
              <div className="card-flat p-4 mb-4 flex items-center justify-between gap-3 flex-wrap border-2 border-pri-100 bg-pri-50/40">
                <span className="font-extrabold text-dark text-sm">
                  <i className="fas fa-square-check text-pri me-2" />
                  {lang === 'ar' ? `تم تحديد ${cSel.size} من المقررات` : `${cSel.size} courses selected`}
                </span>
                <div className="flex items-center gap-2 flex-wrap">
                  <button onClick={() => setCBulkConfirm({ ids: [...cSel], count: cSel.size })} className="btn btn-danger btn-sm whitespace-nowrap">
                    <i className="fas fa-trash" />{lang === 'ar' ? 'حذف المحددين' : 'Delete selected'}
                  </button>
                  <button onClick={() => setCSel(new Set())} className="btn btn-ghost btn-sm whitespace-nowrap">
                    <i className="fas fa-xmark" />{lang === 'ar' ? 'إلغاء التحديد' : 'Clear selection'}
                  </button>
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {visibleCourses.map(c => (
                <div key={c.id} className="card overflow-hidden">
                  <div className="relative h-44 overflow-hidden">
                    {/* v100 — تشكبوكس تحديد المقرر للإجراء الجماعي */}
                    {canBulkDeleteCourses && (
                      <label className="absolute top-3 end-3 z-10 bg-white/95 rounded-lg p-1.5 shadow cursor-pointer flex items-center justify-center">
                        <input
                          type="checkbox"
                          checked={cSel.has(c.id)}
                          onChange={() => toggleCSel(c.id)}
                          className="w-5 h-5 accent-pri cursor-pointer"
                          aria-label={lang === 'ar' ? `تحديد مقرر ${c.title?.[lang] || ''}` : `Select course ${c.title?.[lang] || ''}`}
                        />
                      </label>
                    )}
                    {c.image && <img src={c.image} alt="" className="w-full h-full object-cover" />}
                    {!c.image && <div className="w-full h-full bg-gradient-to-br from-pri to-acc" />}
                    {/* v83 — شارة المسودة: المقررات غير المنشورة كانت مخفية تماماً عن هذه الشاشة */}
                    {!c.isPublished && (
                      <span className="absolute top-3 start-3 bg-[#FCF9DE] text-[#8A7A00] px-3 py-1 rounded-full text-xs font-extrabold shadow">
                        <i className="fas fa-pencil me-1" />{t('courseDraft')}
                      </span>
                    )}
                  </div>
                  <div className="p-6">
                    <h4 className="font-extrabold text-dark text-[16px] mb-2 truncate">{c.title[lang]}</h4>
                    <p className="text-muted text-sm mb-4">{c.teacherName?.[lang]}{c.teachers?.length > 1 ? ` +${c.teachers.length - 1}` : ''} · {c.teacherSubject?.[lang]}</p>
                    <div className="flex items-center justify-between mb-5">
                      <span className="text-muted text-sm"><i className="fas fa-users me-2 text-pri" />{c.students} {t('enrolled')}</span>
                      <span className="text-acc font-extrabold"><i className="fas fa-star me-1" />{c.rating?.toFixed?.(1)}</span>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => setContentCourse(c)} className="btn btn-pri btn-sm flex-1">
                        <i className="fas fa-folder-open" />{t('courseContent')}
                      </button>
                      <button onClick={() => openEditC(c)} className="btn btn-acc btn-sm flex-1">
                        <i className="fas fa-pen" />{t('edit')}
                      </button>
                      <button
                        onClick={() => setDelConfirm({
                          open: true, id: c.id, type: 'course',
                          label: c.title[lang],
                        })}
                        className="btn btn-danger btn-sm flex-1"
                      >
                        {t('delete')}
                      </button>
                    </div>
                    {/* v83 — نشر/إلغاء نشر بضغطة واحدة (PATCH isPublished كان مدعوماً خادمياً بلا مستفيد من العميل) */}
                    <button
                      onClick={() => handleTogglePublish(c)}
                      disabled={togglingId === c.id}
                      className={`btn btn-sm w-full mt-2 ${c.isPublished ? 'btn-ghost' : 'btn-acc'}`}
                    >
                      <i className={`fas ${c.isPublished ? 'fa-eye-slash' : 'fa-eye'}`} />
                      {c.isPublished ? t('unpublishCourse') : t('publishCourse')}
                    </button>
                  </div>
                </div>
              ))}
              {allCourses.length === 0 && !loadErrors.courses && (
                <div className="col-span-full text-center py-16">
                  <i className="fas fa-book text-5xl text-surface2 mb-4" />
                  <p className="text-muted text-lg mb-1">{t('noCoursesYet')}</p>
                  <p className="text-muted text-sm mb-4">
                    {lang === 'ar'
                      ? 'أنشئ أول مقرر الآن — ثم أضف الدروس والاختبارات من محتوى المقرر.'
                      : 'Create your first course now — then add lessons and tests from course content.'}
                  </p>
                  <button onClick={openAddC} className="btn btn-pri"><i className="fas fa-plus" />{t('addCourse')}</button>
                </div>
              )}
              {allCourses.length > 0 && visibleCourses.length === 0 && (
                <p className="text-muted text-center py-16 col-span-full">{t('noSearchResults')}</p>
              )}
            </div>
          </div>
        )}

        {/* v92 — شاشة بنك الأسئلة حسب المقرر: قائمة بنوك + روابط + حذف بنك/أسئلة + إنشاء اختبار */}
        {!contentCourse && !userPage && tab === 'coursebank' && (
          <div className="anim-fade">
            <CourseBankScreen />
          </div>
        )}

        {!contentCourse && !userPage && tab === 'test-results' && (
          <div className="anim-fade">
            <AllResults />
          </div>
        )}

        {!contentCourse && !userPage && tab === 'live' && (
          <div className="anim-fade max-w-2xl mx-auto space-y-6">
            <div className="card-flat p-8">
              <h3 className="text-lg font-extrabold text-dark mb-2 flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl bg-rose2-50 text-rose2 flex items-center justify-center"><i className="fas fa-broadcast-tower" /></span>
                {t('agoraConfig')}
              </h3>
              <p className="text-muted text-sm mb-3">
                {t('agoraAppCertHint')}
              </p>
              {/* v30 — Agora أصبح اختيارياً: البث يعمل أيضاً بروابط منصات خارجية مجانية */}
              <div className="bg-pri-50 rounded-xl p-4 mb-6 text-sm text-dark2 flex items-start gap-3">
                <i className="fas fa-up-right-from-square text-pri mt-0.5" />
                <p>{t('agoraExternalHint')}</p>
              </div>

              {adminSettings ? (
                <>
                  <InputField
                    label={t('agoraAppId')}
                    value={adminSettings.agoraAppId || ''}
                    onChange={v => setAdminSettings(p => ({ ...p, agoraAppId: v }))}
                    placeholder="e.g. 9c84f3b2e1..."
                  />
                  <InputField
                    label={t('agoraAppCert')}
                    value={adminSettings.agoraAppCert || ''}
                    onChange={v => setAdminSettings(p => ({ ...p, agoraAppCert: v }))}
                    placeholder={adminSettings.hasAgoraCert ? '•••••••• (leave empty to keep)' : 'Paste your App Certificate'}
                    type="password"
                  />
                  <div className="bg-acc-50 rounded-xl p-4 mt-2 text-sm text-dark2 flex items-start gap-3">
                    <i className="fas fa-info-circle text-acc mt-0.5" />
                    <div>
                      <p className="font-bold mb-1">{t('howToGetAgoraKeys') || 'How to get Agora keys:'}</p>
                      <ol className="list-decimal list-inside text-muted space-y-1 text-xs">
                        <li>Register at <a href="https://agora.io" target="_blank" rel="noopener noreferrer" className="text-pri underline">agora.io</a> (free tier: 10,000 minutes/month)</li>
                        <li>Create a project in Agora Console</li>
                        <li>Copy the App ID and App Certificate</li>
                        <li>Paste them above and click Save</li>
                      </ol>
                    </div>
                  </div>
                  <button onClick={handleSaveAgora} className="btn btn-pri mt-4">
                    <i className="fas fa-save" />{t('save')}
                  </button>
                </>
              ) : (
                <p className="text-muted text-center py-8"><i className="fas fa-spinner fa-spin" /></p>
              )}
            </div>
          </div>
        )}

        {!contentCourse && !userPage && tab === 'payments' && (
          <div className="anim-fade max-w-5xl mx-auto space-y-6">
            {/* Payment Gateways Configuration — OWNER only (v108.2: الأدمن يرى بوّابتيه في «ماليتي» إن سمح المالك) */}
            {isOwner && (
            <div className="space-y-6">
              <h2 className="text-xl font-extrabold text-dark">{t('paymentGateways')}</h2>

              {gateways.map(gw => {
                const form = gwForms[gw.name] || {};
                const setForm = (k, v) => setGwForms(p => ({ ...p, [gw.name]: { ...p[gw.name], [k]: v } }));
                // v104 — روابط النداء لشاشة Paymob (تُبنى من أصل الصفحة الحالي)
                const API_BASE = import.meta.env?.VITE_API_URL || '/api';
                const paymobWebhookUrl = API_BASE.startsWith('http')
                  ? `${API_BASE}/payments/webhook/paymob`
                  : `${window.location.origin}${API_BASE}/payments/webhook/paymob`;
                const clientBase = String(import.meta.env.BASE_URL || '/');
                const paymobReturnUrl = `${window.location.origin}${clientBase}payment/success`.replace(/([^:])\/{2,}/g, '$1/');
                return (
                  <div key={gw.name} className="card-flat p-8">
                    <div className="flex items-center justify-between mb-6">
                      <h3 className="text-lg font-extrabold text-dark flex items-center gap-3">
                        <span className={`w-10 h-10 rounded-xl flex items-center justify-center ${gw.isEnabled ? 'bg-em2-50 text-em2' : 'bg-gray-100 text-gray-500'}`}>
                          <i className={gw.name === 'stripe' ? 'fab fa-stripe' : 'fas fa-wallet'} />
                        </span>
                        {gw.displayName}
                        {gw.isEnabled && (
                          <span className="px-2 py-0.5 rounded-full bg-em2-100 text-em2-dark text-xs font-bold">
                            {form.isSandbox ? t('sandboxMode') : 'Production'}
                          </span>
                        )}
                      </h3>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.isEnabled || false}
                          onChange={e => setForm('isEnabled', e.target.checked)}
                          className="w-5 h-5"
                        />
                        <span className="font-bold text-dark">{t('enableGateway')}</span>
                      </label>
                    </div>

                    {gw.name !== 'wallet' && (
                    <label className="flex items-center gap-2 mb-4 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.isSandbox || false}
                        onChange={e => setForm('isSandbox', e.target.checked)}
                        className="w-4 h-4"
                      />
                      <span className="text-sm text-dark2">{t('sandboxModeHint')}</span>
                    </label>
                    )}

                    {gw.name === 'stripe' && (
                      <div className="bg-pri-50 rounded-xl p-3 mb-4 text-xs text-pri flex items-start gap-2">
                        <i className="fas fa-info-circle mt-0.5" />
                        <span>{t('stripeConfigHint')}</span>
                      </div>
                    )}
                    {gw.name === 'paymob' && (
                      <div className="bg-em2-50 rounded-xl p-3 mb-4 text-xs text-em2-dark flex items-start gap-2">
                        <i className="fas fa-info-circle mt-0.5" />
                        <span>{t('paymobConfigHint')}</span>
                      </div>
                    )}

                    {gw.name !== 'wallet' && (
                      <>
                        <InputField
                          label={t('apiKey')}
                          value={form.apiKey || ''}
                          onChange={v => setForm('apiKey', v)}
                          placeholder={gw.apiKey ? `Current: ${gw.apiKey.slice(0, 8)}...` : 'Enter API key'}
                        />
                        <InputField
                          label={t('secretKey')}
                          value={form.secretKey || ''}
                          onChange={v => setForm('secretKey', v)}
                          placeholder={gw.secretKey ? '•••••••• (enter new to replace)' : 'Enter secret key'}
                          type="password"
                        />
                      </>
                    )}
                    {/* v116 — المحفظة المباشرة: رقم محفظة + اسم + موفِّد فقط (لا API/Paymob) */}
                    {gw.name === 'wallet' && (
                      <>
                        <div className="bg-em2-50 rounded-xl p-3 mb-4 text-xs text-em2-dark flex items-start gap-2">
                          <i className="fas fa-info-circle mt-0.5" />
                          <span>{lang === 'ar'
                            ? 'وسيلة دفع مستقلة بدون منصة: أدخل رقم محفظتك فقط (فودافون كاش / اتصالات / أورانج / WE). لا تحتاج أي API أو مفتاح — الطالب يحوّل لهذا الرقم مباشرةً (تحويل P2P عادي خارج النظام) ثم تُؤكَّد الدفعة فيُفعَّل المقرر تلقائيًا. v122.10: هذه المحفظة هي الافتراضية للمنصة — تسري على مقرراتك وعلى كل مقررات الأدمن والمدرس الذين لا يملكون وسيلة خاصة مفعّلة أو وقف المالك إذنهم.'
                            : 'Standalone method (no gateway): enter just your wallet number (Vodafone/Etisalat/Orange/WE). No API or key needed — the student transfers to this number directly (ordinary P2P, outside the system); once you confirm the payment, the course auto-activates. v122.10: this wallet is the platform default — it also applies to every course whose admin has no enabled method of his own or whose gateway permission you suspended.'}</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <InputField
                            label={lang === 'ar' ? 'رقم المحفظة' : 'Wallet number'}
                            value={form.payeeNumber || ''}
                            onChange={v => setForm('payeeNumber', v)}
                            placeholder="01012345678"
                          />
                          <InputField
                            label={lang === 'ar' ? 'الاسم المسجَّل على المحفظة' : 'Registered name'}
                            value={form.payeeName || ''}
                            onChange={v => setForm('payeeName', v)}
                          />
                          <div>
                            <label className="block text-xs font-bold text-dark2 mb-1">{lang === 'ar' ? 'الموفِّد' : 'Provider'}</label>
                            <select
                              className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:border-pri focus:outline-none"
                              value={form.walletProvider || ''}
                              onChange={e => setForm('walletProvider', e.target.value)}
                            >
                              <option value="">{lang === 'ar' ? '— الموفِّد —' : '— Provider —'}</option>
                              <option value="فودافون كاش">فودافون كاش</option>
                              <option value="اتصالات كاش">اتصالات كاش</option>
                              <option value="أورانج كاش">أورانج كاش</option>
                              <option value="WE كاش">WE كاش</option>
                              <option value="أخرى">{lang === 'ar' ? 'أخرى' : 'Other'}</option>
                            </select>
                          </div>
                        </div>
                      </>
                    )}
                    {/* v122.6 — مؤشر حالة المحفظة للمالك: يمنع فخ «رقم محفوظ + وسيلة غير مفعّلة»
                        الذي يظهر للطالب «لا توجد وسيلة دفع متاحة» رغم أن الرقم مضبوط */}
                    {gw.name === 'wallet' && (() => {
                      const num = String(form.payeeNumber || '').trim();
                      if (!form.isEnabled && num) return (
                        <div className="mt-4 rounded-xl border border-rose2/40 bg-rose2-50 px-4 py-3 flex flex-wrap items-center gap-3">
                          <p className="text-rose2-dark text-sm font-bold flex-1 min-w-[240px]">
                            {lang === 'ar'
                              ? 'تنبيه: الرقم محفوظ لكن الوسيلة غير مفعّلة — لن يراها الطلاب إطلاقاً (صفحة الدفع ستظهر لهم «لا توجد وسيلة دفع متاحة»).'
                              : 'Warning: the number is saved but the method is NOT enabled — students will see "no payment method available".'}
                          </p>
                          <button onClick={() => handleSaveGateway(gw.name, { isEnabled: true })} className="btn btn-pri btn-sm shrink-0">
                            <i className="fas fa-toggle-on" />{lang === 'ar' ? 'تفعيل الآن وحفظ' : 'Enable now & save'}
                          </button>
                        </div>
                      );
                      if (form.isEnabled && !num) return (
                        <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
                          <p className="text-amber-800 text-sm font-bold">
                            {lang === 'ar'
                              ? 'تنبيه: الوسيلة مفعّلة لكن رقم المحفظة فاضي — أدخل الرقم واضغط «حفظ» وإلا لن يجد الطالب رقماً يحوّل عليه.'
                              : 'Warning: enabled but the wallet number is empty — enter it and save, or students will have no number to pay to.'}
                          </p>
                        </div>
                      );
                      if (form.isEnabled && num) return (
                        <div className="mt-4 rounded-xl border border-em2/40 bg-em2-50 px-4 py-3">
                          <p className="text-em2-dark text-sm font-bold">
                            {lang === 'ar'
                              ? `مفعّلة وظاهرة للطلاب — سيحوّل الطالب على ${num} ثم تؤكّد الدفعة ليُفعّل المقرر تلقائياً.`
                              : `Enabled and visible to students — they transfer to ${num}, then you confirm the payment to auto-activate.`}
                          </p>
                        </div>
                      );
                      return null;
                    })()}
                    {gw.name === 'stripe' && (
                      <InputField
                        label={t('webhookSecret')}
                        value={form.webhookSecret || ''}
                        onChange={v => setForm('webhookSecret', v)}
                        placeholder="whsec_..."
                        type="password"
                      />
                    )}

                    {/* Stripe Connect onboarding (admin connects own Stripe account) */}
                    {gw.name === 'stripe' && (
                      <div className="mt-4 p-4 rounded-xl bg-gradient-to-r from-pri-50 to-vio-50 border border-pri-100">
                        <div className="flex items-center justify-between flex-wrap gap-3">
                          <div>
                            <p className="font-extrabold text-dark2 text-sm flex items-center gap-2">
                              <i className="fas fa-link text-pri-light" />
                              Stripe Connect
                            </p>
                            <p className="text-xs text-muted mt-1">
                              {lang === 'ar'
                                ? 'اربط حساب Stripe الخاص بك لتستقبل المدفوعات مباشرة. سيتم خصم عمولة المنصة تلقائياً.'
                                : 'Connect your own Stripe account to receive payments directly. Platform commission is auto-deducted.'}
                            </p>
                          </div>
                          <button
                            onClick={async () => {
                              try {
                                const returnUrl = window.location.href;
                                const { url } = await createStripeConnectLink(returnUrl);
                                if (url) window.location.href = url;
                              } catch (err) {
                                show(err.response?.data?.error || (lang === 'ar' ? 'فشل الاتصال' : 'Connect failed'), 'error');
                              }
                            }}
                            className="btn btn-pri text-sm"
                          >
                            <i className="fab fa-stripe" />
                            {lang === 'ar' ? 'ربط حساب Stripe' : 'Connect Stripe Account'}
                          </button>
                        </div>
                      </div>
                    )}
                    {gw.name === 'paymob' && (
                      <>
                        <div className="grid grid-cols-2 gap-4">
                          <InputField
                            label={t('paymobIntegrationId')}
                            value={form.cardIntegrationId || ''}
                            onChange={v => setForm('cardIntegrationId', v)}
                            placeholder="e.g. 12345"
                          />
                          <InputField
                            label={t('paymobIframeId')}
                            value={form.iframeId || ''}
                            onChange={v => setForm('iframeId', v)}
                            placeholder="e.g. 67890"
                          />
                          <InputField
                            label="معرّف المحفظة (Wallet ID)"
                            value={form.walletIntegrationId || ''}
                            onChange={v => setForm('walletIntegrationId', v)}
                            placeholder="e.g. 22345"
                          />
                          <InputField
                            label="معرّف الكشك (Kiosk ID)"
                            value={form.kioskIntegrationId || ''}
                            onChange={v => setForm('kioskIntegrationId', v)}
                            placeholder="e.g. 32345"
                          />
                        </div>
                        <div className="mt-2">
                          <InputField
                            label={t('paymobHmacSecret')}
                            value={form.webhookSecret || ''}
                            onChange={v => setForm('webhookSecret', v)}
                            placeholder={gw.webhookSecret ? '•••••••• (enter new to replace)' : 'hmac_...'}
                            type="password"
                          />
                        </div>
                        {/* v104 — روابط النداء: انسخها إلى إعدادات التكامل في لوحة Paymob */}
                        <div className="mt-5 rounded-xl border border-gray-200 bg-gray-50 p-4">
                          <p className="font-extrabold text-dark2 text-sm mb-3 flex items-center gap-2">
                            <i className="fas fa-link text-em2" />{t('paymobCallbacksTitle')}
                          </p>
                          {[
                            { key: 'processed', label: t('paymobProcessedCallback'), url: paymobWebhookUrl },
                            { key: 'response', label: t('paymobResponseCallback'), url: paymobReturnUrl },
                          ].map((row) => (
                            <div key={row.key} className="flex items-center gap-3 mb-2 last:mb-0">
                              <div className="flex-1 min-w-0">
                                <p className="text-xs text-muted mb-1">{row.label}</p>
                                <p dir="ltr" className="text-xs font-mono text-pri break-all bg-white border border-gray-200 rounded-lg px-2 py-1.5">{row.url}</p>
                              </div>
                              <button
                                onClick={() => copyCallbackUrl(row.key, row.url)}
                                className="btn btn-ghost text-xs shrink-0"
                                title={t('copy')}
                              >
                                <i className={`fas ${copiedKey === row.key ? 'fa-check text-em2' : 'fa-copy'}`} />
                                {copiedKey === row.key ? t('copied') : t('copy')}
                              </button>
                            </div>
                          ))}
                          <p className="text-xs text-muted mt-3 flex items-start gap-1.5">
                            <i className="fas fa-circle-info mt-0.5" />
                            <span>{lang === 'ar'
                              ? 'ضع الرابط الأول في «Transaction processed callback» والثاني في «Transaction response callback» ثم انسخ سر HMAC من نفس الصفحة إلى الحقل أعلاه.'
                              : 'Paste the first URL into "Transaction processed callback" and the second into "Transaction response callback", then copy the HMAC secret from the same page into the field above.'}</span>
                          </p>
                        </div>
                      </>
                    )}

                    <button onClick={() => handleSaveGateway(gw.name)} className="btn btn-pri mt-2">
                      <i className="fas fa-save" />{t('save')}
                    </button>
                  </div>
                );
              })}
              {gateways.length === 0 && (
                <div className="card-flat p-8 text-center text-muted">
                  <i className="fas fa-spinner fa-spin text-2xl mb-3" />
                </div>
              )}
            </div>
            )}

            {/* Payment History — OWNER + ADMIN with view_payments */}
            <div className="card-flat overflow-hidden">
              <h3 className="text-lg font-extrabold text-dark p-6 pb-4">{t('allPayments')}</h3>
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t('paymentDate')}</th>
                      <th>{t('student')}</th>
                      <th>{t('courses')}</th>
                      <th>{t('paymentAmount')}</th>
                      <th>{t('paymentGateways')}</th>
                      <th>{t('paymentStatus')}</th>
                      <th>{t('transactionId')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map(p => (
                      <tr key={p.id}>
                        <td className="text-muted text-sm">
                          {new Date(p.createdAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US')}
                        </td>
                        <td>
                          <p className="font-bold text-dark text-sm">
                            {lang === 'ar' ? p.user.nameAr : (p.user.nameEn || p.user.nameAr)}
                          </p>
                          <p className="text-muted text-xs font-mono">{p.user.username}</p>
                        </td>
                        <td className="text-dark2 text-sm">
                          {lang === 'ar' ? p.course.titleAr : (p.course.titleEn || p.course.titleAr)}
                        </td>
                        <td className="font-bold text-dark">
                          {p.amount} <span className="text-muted text-xs">{p.currency}</span>
                        </td>
                        <td>
                          <span className="px-2 py-1 rounded-lg bg-gray-100 text-dark2 text-xs font-bold capitalize">
                            {p.gateway}
                          </span>
                        </td>
                        <td>
                          <span className={`px-2 py-1 rounded-full text-xs font-bold ${
                            p.status === 'completed' ? 'bg-em2-100 text-em2-dark' :
                            p.status === 'pending' ? 'bg-acc-100 text-acc-dark' :
                            p.status === 'failed' ? 'bg-rose2-100 text-rose2' :
                            'bg-gray-100 text-gray-600'
                          }`}>
                            {t(p.status) || p.status}
                          </span>
                        </td>
                        <td className="text-muted text-xs font-mono">{p.transactionId || '—'}</td>
                      </tr>
                    ))}
                    {payments.length === 0 && (
                      <tr><td colSpan="7" className="text-center py-16 text-muted text-lg">{t('noPayments')}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ---- v108: ADMIN — My Finance ---- */}
        {!contentCourse && !userPage && tab === 'admin-finance' && !isOwner && (
          <FinanceAdmin />
        )}
        {/* ---- v121.2: ADMIN — Monthly Revenues (شاشة «الإيرادات») ---- */}
        {!contentCourse && !userPage && tab === 'revenues' && !isOwner && (
          <RevenuesScreen />
        )}
        {/* ---- v108: OWNER — Admins Finance ---- */}
        {!contentCourse && !userPage && tab === 'admins-finance' && isOwner && (
          <FinanceAdmins />
        )}

        {/* ---- v122: OWNER — SMS Bridge (جسر الرسائل) ---- */}
        {!contentCourse && !userPage && tab === 'sms-bridge' && isOwner && (
          <SmsBridgeScreen />
        )}

        {/* ---- OWNER: Commission Settings ---- */}
        {!contentCourse && !userPage && tab === 'commission' && isOwner && (
          <div className="anim-fade space-y-6">
            {/* v115 — معاينة حسابية للتقسيم (أول بطاقة: جرّب مبلغًا ومقررًا فورًا) */}
            <div className="max-w-4xl mx-auto">
              <FinanceCommissionPreview lang={lang} courses={allCourses} />
            </div>
            <div className="max-w-2xl mx-auto">
            <div className="card-flat p-8">
              <h3 className="text-lg font-extrabold text-dark mb-2 flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl bg-acc-50 text-acc-dark flex items-center justify-center">
                  <i className="fas fa-percent" />
                </span>
                {lang === 'ar' ? 'إعدادات العمولة' : 'Commission Settings'}
              </h3>
              <p className="text-sm text-muted mb-6">
                {lang === 'ar'
                  ? 'تحديد نسبة أو مبلغ ثابت يتم خصمه من كل عملية دفع وتحويله لحسابك كمالك للمنصة.'
                  : 'Set a percentage or fixed amount to deduct from each payment as your platform commission.'}
              </p>

              {!commission ? (
                <div className="text-center text-muted py-8">
                  <i className="fas fa-spinner fa-spin text-2xl" />
                </div>
              ) : (
                <>
                  <div className="mb-4">
                    <label className="block text-sm font-bold text-dark2 mb-2">
                      {lang === 'ar' ? 'نوع العمولة' : 'Commission Type'}
                    </label>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        onClick={() => setCommission({ ...commission, type: 'percentage' })}
                        className={`p-4 rounded-xl border-2 text-left transition ${commission.type === 'percentage' ? 'border-pri bg-pri-50' : 'border-gray-200'}`}
                      >
                        <i className="fas fa-percent text-pri mb-1" />
                        <p className="font-bold text-dark text-sm">{lang === 'ar' ? 'نسبة مئوية' : 'Percentage'}</p>
                        <p className="text-xs text-muted">{lang === 'ar' ? 'مثال: 10%' : 'e.g. 10%'}</p>
                      </button>
                      <button
                        onClick={() => setCommission({ ...commission, type: 'fixed' })}
                        className={`p-4 rounded-xl border-2 text-left transition ${commission.type === 'fixed' ? 'border-pri bg-pri-50' : 'border-gray-200'}`}
                      >
                        <i className="fas fa-money-bill-wave text-pri mb-1" />
                        <p className="font-bold text-dark text-sm">{lang === 'ar' ? 'مبلغ ثابت' : 'Fixed Amount'}</p>
                        <p className="text-xs text-muted">{lang === 'ar' ? 'مثال: 50 EGP' : 'e.g. 50 EGP'}</p>
                      </button>
                    </div>
                  </div>

                  <InputField
                    label={commission.type === 'percentage'
                      ? (lang === 'ar' ? 'النسبة (%)' : 'Percentage (%)')
                      : (lang === 'ar' ? 'المبلغ الثابت' : 'Fixed Amount')}
                    value={String(commission.value ?? 0)}
                    onChange={v => setCommission({ ...commission, value: v })}
                    type="number"
                    placeholder="0"
                  />

                  {commission.type === 'percentage' && (
                    <div className="grid grid-cols-2 gap-4 mt-4">
                      <InputField
                        label={lang === 'ar' ? 'حد أدنى للعمولة' : 'Minimum Commission'}
                        value={String(commission.minCommission ?? 0)}
                        onChange={v => setCommission({ ...commission, minCommission: v })}
                        type="number"
                        placeholder="0"
                      />
                      <InputField
                        label={lang === 'ar' ? 'حد أقصى للعمولة (0=بدون)' : 'Max Commission (0=none)'}
                        value={String(commission.maxCommission ?? 0)}
                        onChange={v => setCommission({ ...commission, maxCommission: v })}
                        type="number"
                        placeholder="0"
                      />
                    </div>
                  )}

                  <div className="bg-pri-50 rounded-xl p-4 mt-6 text-sm text-pri-dark">
                    <i className="fas fa-info-circle mr-2" />
                    {lang === 'ar'
                      ? 'عمولة Stripe يتم خصمها تلقائياً. عمولة Paymob تُسجّل كمستحقات يتم تسويتها يدوياً.'
                      : 'Stripe commission is auto-deducted. Paymob commission is tracked as pending settlements for manual clearing.'}
                  </div>

                  <button onClick={handleSaveCommission} className="btn btn-pri mt-4">
                    <i className="fas fa-save" />{t('save')}
                  </button>
                </>
              )}
            </div>
            </div>
            {/* v114 — قواعد العمولة التفصيلية (لكل مقرر/مدرس) مدمجة في شاشة العمولة الموحدة */}
            <div className="max-w-4xl mx-auto">
              <FinanceCommissionRules lang={lang} courses={allCourses} teachers={teachers} />
            </div>
          </div>
        )}

        {/* ---- OWNER: Payout Fees (ضبط + متابعة) — v115 ---- */}
        {!contentCourse && !userPage && tab === 'payout-fees' && isOwner && (
          <FinancePayoutFees lang={lang} />
        )}

        {/* ---- OWNER: Settlements (pending commissions per admin) ---- */}
        {!contentCourse && !userPage && tab === 'settlements' && isOwner && (
          <div className="anim-fade space-y-6">
            <div className="card-flat p-8">
              <h3 className="text-lg font-extrabold text-dark mb-2 flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl bg-em2-50 text-em2 flex items-center justify-center">
                  <i className="fas fa-handshake" />
                </span>
                {lang === 'ar' ? 'مستحقات العمولة' : 'Commission Settlements'}
              </h3>
              <p className="text-sm text-muted mb-6">
                {lang === 'ar'
                  ? 'المدفوعات المستحقة لك من كل أدمن (بوابات Paymob تحديداً، حيث لا يوجد خصم تلقائي).'
                  : 'Outstanding commission payments owed by each admin (primarily Paymob, which has no auto-split).'}
              </p>

              {settlements.length === 0 ? (
                <div className="text-center text-muted py-8">
                  <i className="fas fa-check-circle text-3xl text-em2-light mb-2" />
                  <p>{lang === 'ar' ? 'لا توجد مستحقات حالياً' : 'No pending settlements'}</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>{lang === 'ar' ? 'الأدمن' : 'Admin'}</th>
                        <th>{lang === 'ar' ? 'إجمالي العمولات' : 'Total Commission'}</th>
                        <th>{lang === 'ar' ? 'مسدد' : 'Settled'}</th>
                        <th>{lang === 'ar' ? 'مستحق' : 'Pending'}</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {settlements.map(s => (
                        <tr key={s.adminId}>
                          <td>
                            <p className="font-bold text-dark text-sm">
                              {s.admin ? (lang === 'ar' ? s.admin.nameAr : (s.admin.nameEn || s.admin.nameAr)) : '—'}
                            </p>
                            <p className="text-muted text-xs">{s.admin?.email || s.adminId}</p>
                          </td>
                          <td className="font-bold text-dark">
                            {s.totalAmount} <span className="text-muted text-xs">EGP</span>
                          </td>
                          <td className="text-em2 font-bold">
                            {s.settledAmount} <span className="text-muted text-xs">EGP</span>
                            <p className="text-xs text-muted">({s.settledCount} {lang === 'ar' ? 'عملية' : 'payments'})</p>
                          </td>
                          <td className="text-acc-dark font-bold">
                            {s.pendingAmount} <span className="text-muted text-xs">EGP</span>
                            <p className="text-xs text-muted">({s.pendingCount} {lang === 'ar' ? 'عملية' : 'payments'})</p>
                          </td>
                          <td>
                            {s.pendingAmount > 0 && (
                              <button
                                onClick={() => handleMarkSettled(s.adminId)}
                                className="btn btn-pri text-xs"
                              >
                                <i className="fas fa-check" />
                                {lang === 'ar' ? 'تعليم كمُسدّد' : 'Mark Settled'}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ---- OWNER: Revenue Reports ---- */}
        {!contentCourse && !userPage && tab === 'revenue' && isOwner && (
          <div className="anim-fade space-y-6">
            <div className="card-flat p-8">
              <h3 className="text-lg font-extrabold text-dark mb-6 flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl bg-vio-50 text-vio flex items-center justify-center">
                  <i className="fas fa-chart-line" />
                </span>
                {lang === 'ar' ? 'تقرير الإيرادات' : 'Revenue Report'}
              </h3>

              {!ownerRevenue ? (
                <div className="text-center text-muted py-8">
                  <i className="fas fa-spinner fa-spin text-2xl" />
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                    <div className="bg-gradient-to-br from-pri-50 to-pri-100 rounded-2xl p-5">
                      <p className="text-xs text-pri font-bold mb-1">{lang === 'ar' ? 'إجمالي المعاملات' : 'Total Payments'}</p>
                      <p className="text-2xl font-extrabold text-dark">{ownerRevenue.totalAmount}</p>
                      <p className="text-xs text-muted">{ownerRevenue.totalPayments} {lang === 'ar' ? 'عملية' : 'transactions'}</p>
                    </div>
                    <div className="bg-gradient-to-br from-em2-50 to-em2-100 rounded-2xl p-5">
                      <p className="text-xs text-em2-dark font-bold mb-1">{lang === 'ar' ? 'إيراداتك (العمولة)' : 'Your Revenue (Commission)'}</p>
                      <p className="text-2xl font-extrabold text-em2-dark">{ownerRevenue.totalOwnerShare}</p>
                      <p className="text-xs text-muted">EGP</p>
                    </div>
                    <div className="bg-gradient-to-br from-acc-50 to-acc-100 rounded-2xl p-5">
                      <p className="text-xs text-acc-dark font-bold mb-1">{lang === 'ar' ? 'إيرادات الأدمنز' : 'Admins Revenue'}</p>
                      <p className="text-2xl font-extrabold text-acc-dark">{ownerRevenue.totalAdminShare}</p>
                      <p className="text-xs text-muted">EGP</p>
                    </div>
                  </div>

                  <h4 className="font-extrabold text-dark mb-3">{lang === 'ar' ? 'حسب البوابة' : 'By Gateway'}</h4>
                  <div className="grid grid-cols-2 gap-4 mb-6">
                    {Object.entries(ownerRevenue.byGateway || {}).map(([gw, data]) => (
                      <div key={gw} className="bg-gray-50 rounded-xl p-4">
                        <p className="font-bold text-dark text-sm capitalize mb-2">{gw}</p>
                        <p className="text-lg font-extrabold text-dark">{data.amount} <span className="text-xs text-muted">EGP</span></p>
                        <p className="text-xs text-muted">{data.count} {lang === 'ar' ? 'عملية' : 'payments'}</p>
                        <p className="text-xs text-em2 font-bold mt-1">{lang === 'ar' ? 'عمولتك:' : 'Your cut:'} {data.owner} EGP</p>
                      </div>
                    ))}
                  </div>

                  <h4 className="font-extrabold text-dark mb-3">{lang === 'ar' ? 'شهرياً' : 'Monthly'}</h4>
                  <div className="overflow-x-auto">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>{lang === 'ar' ? 'الشهر' : 'Month'}</th>
                          <th>{lang === 'ar' ? 'عدد العمليات' : 'Count'}</th>
                          <th>{lang === 'ar' ? 'الإجمالي' : 'Total'}</th>
                          <th>{lang === 'ar' ? 'عمولتك' : 'Your Cut'}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(ownerRevenue.byMonth || {}).sort((a, b) => b[0].localeCompare(a[0])).map(([month, data]) => (
                          <tr key={month}>
                            <td className="font-bold text-dark">{month}</td>
                            <td>{data.count}</td>
                            <td className="font-bold">{data.amount} EGP</td>
                            <td className="text-em2 font-bold">{data.owner} EGP</td>
                          </tr>
                        ))}
                        {Object.keys(ownerRevenue.byMonth || {}).length === 0 && (
                          <tr><td colSpan={4} className="text-center text-muted py-6">{lang === 'ar' ? 'لا توجد بيانات' : 'No data'}</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {!contentCourse && !userPage && tab === 'settings' && (
          <div className="anim-fade max-w-2xl mx-auto space-y-6">
            {/* v73 — «كل أدمن منصة مستقلة»: توضيح نطاق الإعدادات للمتصل */}
            {!isOwner ? (
              <div className="bg-pri-50 border border-pri/20 rounded-2xl p-5 flex items-start gap-3">
                <i className="fas fa-layer-group text-pri mt-1" />
                <div className="text-sm leading-relaxed text-dark2">
                  <p className="font-extrabold text-dark mb-1">{lang === 'ar' ? 'منصتك المستقلة أنت' : 'Your own independent platform'}</p>
                  <p>{lang === 'ar' ? 'كل ما تضبطه هنا — اسم المنصة، والبث المباشر، والعملة، ورابط الخدمات، وبريد SMTP — يخص منصتك أنت فقط: طلابك ومعلميك الذين أنشأتهم. ولا تمس إعدادات المالك ولا باقي الأدمنية — كل أدمن يعمل كمنصة كاملة بذاتها باسمها وبريدها وبثّها.' : 'Everything you configure here — platform name, live streaming, currency, services URL and SMTP mail — belongs to your platform only: your own students and teachers. It never touches owner settings or other admins — every admin runs as a full platform with its own name, mail and streaming.'}</p>
                </div>
              </div>
            ) : (
              <p className="text-muted text-sm -mb-3">{lang === 'ar' ? 'هذه إعدادات المنصة الرئيسية (العامة) — ولكل أدمن إعدادات منصته المستقلة الخاصة لا تمس هذه.' : 'These are the main (global) platform settings — each admin has their own independent platform settings that never touch these.'}</p>
            )}
            <div className="card-flat p-8">
              <h3 className="text-lg font-extrabold text-dark mb-6 flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl bg-pri-50 text-pri flex items-center justify-center"><i className="fas fa-building" /></span>
                {t('platformName')}
              </h3>
              <InputField label={t('platformNameAr')} value={setName.ar} onChange={v => setSetName(p => ({ ...p, ar: v }))} />
              <InputField label={t('platformNameEn')} value={setName.en} onChange={v => setSetName(p => ({ ...p, en: v }))} />
              {/* v27 — رابط بوابة الخدمات البحثية (صفحة هبوط مستقلة + أزرار الدخول) */}
              <InputField
                label={t('servicesPortalUrl')}
                value={setName.svc}
                onChange={v => setSetName(p => ({ ...p, svc: v }))}
                placeholder="https://your-services-portal.onrender.com/research-tools/landing.php"
              />
              <p className="text-muted text-xs mb-2 -mt-2"><i className="fas fa-circle-info me-1 text-acc" />{t('servicesPortalUrlHint')}</p>
              <button onClick={handleSaveN} className="btn btn-pri mt-2"><i className="fas fa-save" />{t('save')}</button>
            </div>

            {/* v122.5 — الحقول الإجبارية عند التسجيل (يضبطها المالك/الأدمن لطلابه) */}
            <div className="card-flat p-8">
              <h3 className="text-lg font-extrabold text-dark mb-2 flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl bg-acc-50 text-acc flex items-center justify-center"><i className="fas fa-list-check" /></span>
                {lang === 'ar' ? 'الحقول الإجبارية عند التسجيل' : 'Required Registration Fields'}
              </h3>
              <p className="text-muted text-sm mb-4 leading-relaxed">
                {lang === 'ar'
                  ? 'تحكّم في الحقول التي يجب على الطالب تعبئتها عند التسجيل الذاتي. الحقل غير المُفعّل يصبح اختياريًا.'
                  : 'Control which fields a student must fill during self-registration. A disabled field becomes optional.'}
              </p>
              <label className="flex items-center gap-3 py-2 cursor-pointer">
                <input type="checkbox" className="w-5 h-5 accent-pri"
                  checked={adminSettings?.registrationFields?.phone ?? true}
                  onChange={e => setAdminSettings(p => ({ ...p, registrationFields: { ...(p?.registrationFields || {}), phone: e.target.checked } }))} />
                <span className="font-semibold text-dark2">{t('phone')}</span>
              </label>
              <label className="flex items-center gap-3 py-2 cursor-pointer">
                <input type="checkbox" className="w-5 h-5 accent-pri"
                  checked={adminSettings?.registrationFields?.nationalId ?? true}
                  onChange={e => setAdminSettings(p => ({ ...p, registrationFields: { ...(p?.registrationFields || {}), nationalId: e.target.checked } }))} />
                <span className="font-semibold text-dark2">{t('nationalId')}</span>
              </label>
              <button
                onClick={async () => {
                  try {
                    await updateAdminSettings({ registrationFields: adminSettings?.registrationFields || { phone: true, nationalId: true } });
                    show(lang === 'ar' ? 'تم حفظ حقول التسجيل' : 'Registration fields saved', 'success');
                  } catch (e) { show(e.response?.data?.error || t('error'), 'error'); }
                }}
                className="btn btn-pri mt-2"><i className="fas fa-save" />{t('save')}</button>
            </div>

            {/* v70 — بريد المنصة (SMTP): ليعمل «نسيت كلمة المرور» بريداً حقيقياً
                — الإعداد من اللوحة بلا إعادة نشر، وتحقق فوري برسالة اختبارية */}
            <div className="card-flat p-8">
              <h3 className="text-lg font-extrabold text-dark mb-2 flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl bg-em2-50 text-em2-dark flex items-center justify-center"><i className="fas fa-envelope-open-text" /></span>
                {lang === 'ar' ? 'بريد المنصة (SMTP)' : 'Platform Mail (SMTP)'}
                {smtpStatus && (
                  <span className={`text-xs font-bold px-3 py-1 rounded-full ${smtpStatus.configured ? 'bg-em2/15 text-em2-dark' : 'bg-rose2/15 text-rose2'}`}>
                    {smtpStatus.configured
                      ? (lang === 'ar' ? (smtpStatus.source === 'db' ? 'مُفعّل — إعدادات اللوحة' : 'مُفعّل — متغيرات البيئة') : (smtpStatus.source === 'db' ? 'Enabled — panel config' : 'Enabled — env vars'))
                      : (lang === 'ar' ? 'غير مُفعّل' : 'Not enabled')}
                  </span>
                )}
              </h3>
              <p className="text-muted text-sm mb-4 leading-relaxed">
                {lang === 'ar'
                  ? 'تخدم «نسيت كلمة المرور» وأي بريد من المنصة. بدونها يرى الطالب أن رسالة أُرسل ولا يُرسل شيء فعلاً — والآن تُعلَم بذلك بصدق حتى تفعّل البريد هنا.'
                  : 'Serves "Forgot Password" and any platform email. Without it, students were told an email was sent while nothing actually went out — now they are told honestly until you enable mail here.'}
              </p>

              {smtpStatus && !smtpStatus.configured && (
                <div className="bg-rose2/10 rounded-xl p-4 mb-5 text-sm text-rose2 flex items-start gap-3">
                  <i className="fas fa-triangle-exclamation mt-0.5" />
                  <p className="font-bold">
                    {lang === 'ar'
                      ? 'البريد معطّل حالياً: طلبات استعادة كلمة المرور لن ترسل شيئاً. اضبط الإعدادات أدناه ثم أرسل رسالة اختبارية للتحقق.'
                      : 'Mail is currently off: password-reset requests send nothing. Configure below, then send a test message to verify.'}
                  </p>
                </div>
              )}
              {/* v73 — للأدمن: السقوط الصادق على بريد المالك العام حتى يضبط بريده الخاص */}
              {!isOwner && smtpStatus && !smtpStatus.configured && smtpStatus.inheritedFromGlobal && (
                <div className="bg-pri-50 rounded-xl p-4 mb-5 text-sm text-dark2 flex items-start gap-3">
                  <i className="fas fa-circle-info text-pri mt-0.5" />
                  <p className="font-bold">
                    {lang === 'ar'
                      ? 'لم تضبط بريد منصتك الخاص بعد — طلابك يُرسل لهم حالياً عبر بريد المنصة العام للمالك. اضبط إعداداتك أدناه ليخرج بريد طلابك من منصتك أنت باسمها.'
                      : 'Your own platform mail is not set yet — your students currently fall back to the owner global mail. Configure below so their mail goes out from your own platform and name.'}
                  </p>
                </div>
              )}
              {smtpStatus?.configured && (
                <div className="bg-em2/10 rounded-xl p-4 mb-5 text-sm text-dark2 flex items-start gap-3">
                  <i className="fas fa-circle-check text-em2-dark mt-0.5" />
                  <p className="font-bold">
                    {lang === 'ar'
                      ? `البريد يعمل عبر ${smtpStatus.host}:${smtpStatus.port} — جرّب الزر «رسالة اختبارية» بالأسفل للتأكد أن الرسائل تصل فعلاً.`
                      : `Mail runs via ${smtpStatus.host}:${smtpStatus.port} — use the "Test message" button below to confirm delivery for real.`}
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2">
                  <InputField
                    label={lang === 'ar' ? 'خادم SMTP' : 'SMTP host'}
                    value={smtpForm.host}
                    onChange={v => setSmtpForm(p => ({ ...p, host: v }))}
                    placeholder="smtp.gmail.com"
                  />
                </div>
                <InputField
                  label={lang === 'ar' ? 'المنفذ' : 'Port'}
                  value={smtpForm.port}
                  onChange={v => setSmtpForm(p => ({ ...p, port: v }))}
                  placeholder="587"
                />
              </div>
              <label className="flex items-center gap-3 text-sm text-dark2 font-semibold my-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={Boolean(smtpForm.secure)}
                  onChange={e => setSmtpForm(p => ({ ...p, secure: e.target.checked }))}
                  className="w-4 h-4 accent-[#0891B2]"
                />
                {lang === 'ar' ? 'اتصال SSL/TLS مباشر (اضبطه مع المنفذ 465)' : 'Direct SSL/TLS connection (use with port 465)'}
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <InputField
                  label={lang === 'ar' ? 'اسم المستخدم (بريد المرسل)' : 'Username (sender email)'}
                  value={smtpForm.user}
                  onChange={v => setSmtpForm(p => ({ ...p, user: v }))}
                  placeholder="you@gmail.com"
                />
                <InputField
                  label={lang === 'ar' ? 'كلمة مرور البريد' : 'Mail password'}
                  value={smtpForm.pass}
                  onChange={v => setSmtpForm(p => ({ ...p, pass: v }))}
                  type="password"
                  placeholder={
                    smtpStatus?.hasPassword
                      ? (lang === 'ar' ? '•••••••• (اتركه فارغاً للإبقاء عليها)' : '•••••••• (leave empty to keep)')
                      : (lang === 'ar' ? 'App Password أو كلمة مرور المزود' : 'Provider app-password')
                  }
                />
              </div>
              {/* v71 — تلميح يمنع أشيع خطأ فعلي: Gmail يرفض اسم المستخدم المختصر
                  وكلمة المرور العادية برفض 535 Invalid login (بلاغ المالك) */}
              <p className="text-[11px] text-muted leading-relaxed mt-1">
                {lang === 'ar'
                  ? 'Gmail تحديداً: «اسم المستخدم» = بريد Gmail كاملاً (مثل scrieg.org@gmail.com وليس اسماً مختصراً) — و«كلمة المرور» = «كلمة مرور التطبيقات» App Password من 16 حرفاً من حساب Google بعد تفعيل التحقق بخطوتين، وليس كلمة المرور العادية.'
                  : 'Gmail specifically: "Username" = the full Gmail address (not a short name) — and "Password" = a 16-char App Password from your Google account after enabling 2-Step Verification, not the regular password.'}
              </p>
              <InputField
                label={lang === 'ar' ? 'المرسل يظهر باسم (From) — اختياري' : 'From header (optional)'}
                value={smtpForm.from}
                onChange={v => setSmtpForm(p => ({ ...p, from: v }))}
                placeholder={'"منصة أكاديمية المعرفة" <no-reply@yourdomain.com>'}
              />

              <div className="flex flex-wrap items-center gap-3 mt-4">
                <button onClick={handleSaveSmtp} disabled={smtpBusy} className="btn btn-pri">
                  <i className="fas fa-save" />{lang === 'ar' ? 'حفظ إعدادات البريد' : 'Save mail settings'}
                </button>
                {smtpStatus?.configured && smtpStatus?.source === 'db' && (
                  <button onClick={handleClearSmtp} disabled={smtpBusy} className="text-rose2 text-sm font-bold hover:underline">
                    <i className="fas fa-trash-can me-1" />{lang === 'ar' ? 'مسح إعداد اللوحة' : 'Clear panel config'}
                  </button>
                )}
              </div>

              <hr className="border-slate-200 my-6" />

              <h4 className="font-extrabold text-dark mb-3 text-sm">
                <i className="fas fa-vial me-2 text-acc" />{lang === 'ar' ? 'رسالة اختبارية — تحقق حقيقي فوري' : 'Test message — real instant verification'}
              </h4>
              <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
                <div className="flex-1">
                  <InputField
                    label={lang === 'ar' ? 'بريد الاستلام' : 'Recipient email'}
                    value={smtpTestTo}
                    onChange={v => setSmtpTestTo(v)}
                    placeholder="you@example.com"
                  />
                </div>
                <button onClick={handleTestSmtp} disabled={smtpBusy || !smtpStatus?.configured} className="btn btn-acc disabled:opacity-50">
                  <i className={`${smtpBusy ? 'fas fa-spinner fa-spin' : 'fas fa-paper-plane'}`} />
                  {lang === 'ar' ? 'إرسال وافحص الوصول' : 'Send & verify'}
                </button>
              </div>

              <div className="bg-pri-50 rounded-xl p-4 mt-5 text-sm text-dark2 flex items-start gap-3">
                <i className="fas fa-lightbulb text-pri mt-0.5" />
                <div className="leading-relaxed">
                  <p className="font-bold mb-1">{lang === 'ar' ? 'أسرع طريقتين مجانيتين:' : 'Two fastest free options:'}</p>
                  <ol className="list-decimal list-inside text-xs text-muted space-y-1">
                    <li>{lang === 'ar' ? 'Gmail: فعّل التحقق بخطوتين ثم أنشئ «App Password» (16 حرفاً)، واجعل اسم المستخدم بريد Gmail كاملاً مع smtp.gmail.com:587 — وإن ظهر 535 فراجع التلميح أعلى الزر.' : 'Gmail: enable 2-Step Verification then create an App Password (16 chars), use the full Gmail address as username with smtp.gmail.com:587 — if you see 535, check the hint above the button.'}</li>
                    <li>{lang === 'ar' ? 'Brevo (مجاني 300 رسالة/يوم): سجّل وانسخ بيانات SMTP من لوحتهم مباشرة.' : 'Brevo (300 free emails/day): sign up and copy their SMTP credentials directly.'}</li>
                  </ol>
                  <p className="text-xs text-muted mt-2">
                    {lang === 'ar'
                      ? 'الإعدادات تُحفظ في قاعدة المنصة فتسري فوراً بلا إعادة نشر — ومتغيرات البيئة (SMTP_HOST…) تبقى مدعومة إن كنت تفضلها.'
                      : 'Settings are stored in the platform database and apply instantly without redeploying — env vars (SMTP_HOST…) remain supported if you prefer them.'}
                  </p>
                </div>
              </div>
            </div>

            <div className="card-flat p-8">
              <h3 className="text-lg font-extrabold text-dark mb-6 flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl bg-acc-50 text-acc flex items-center justify-center"><i className="fas fa-key" /></span>
                {t('changePass')}
              </h3>
              <InputField label={t('currentPass')} value={passForm.old} onChange={v => setPassForm(p => ({ ...p, old: v }))} type="password" />
              <InputField label={t('newPass')} value={passForm.newP} onChange={v => setPassForm(p => ({ ...p, newP: v }))} type="password" />
              <InputField label={t('confirmPass')} value={passForm.confirm} onChange={v => setPassForm(p => ({ ...p, confirm: v }))} type="password" />
              <button onClick={handleChP} className="btn btn-acc mt-2"><i className="fas fa-save" />{t('save')}</button>
            </div>
          </div>
        )}
      </main>

      {/* ---- Course modal ---- */}
      <Modal
        isOpen={modal.open && modal.type.includes('Course')}
        onClose={() => setModal({ open: false, type: '', data: null })}
        title={modal.type === 'addCourse' ? t('addCourse') : t('editCourse')}
      >
        <div className="field-group">
          <label className="field-label">{t('selectTeacher')} <span className="text-rose2">*</span></label>
          <select
            value={cForm.teacherId}
            onChange={e => setCForm(p => ({ ...p, teacherId: e.target.value }))}
            className="field-input"
          >
            <option value="">{t('selectTeacher')}</option>
            {teachers.map(tc => (
              <option key={tc.id} value={tc.id}>
                {tc.nameAr} — {tc.nameEn || tc.nameAr}
              </option>
            ))}
          </select>
          {teachers.length === 0 && <p className="text-rose2 text-xs mt-1">{t('noTeachers')}</p>}
        </div>
        {/* معلمون مشاركون (تدريس تعاوني — v4.5) */}
        <div className="field-group">
          <label className="field-label">
            {lang === 'ar' ? 'معلمون مشاركون (اختياري)' : 'Co-teachers (optional)'}
            <span className="text-xs text-muted font-normal ms-2">
              ({lang === 'ar' ? 'يمكن إسناد المقرر لأكثر من معلم' : 'assign multiple teachers to this course'})
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            {teachers.filter(tc => tc.id !== cForm.teacherId).map(tc => {
              const active = cForm.teacherIds.includes(tc.id);
              return (
                <button
                  key={tc.id}
                  type="button"
                  onClick={() => setCForm(p => ({
                    ...p,
                    teacherIds: p.teacherIds.includes(tc.id)
                      ? p.teacherIds.filter(x => x !== tc.id)
                      : [...p.teacherIds, tc.id],
                  }))}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-all ${active ? 'text-white border-transparent' : 'bg-white text-muted border-surface2 hover:border-pri/40'}`}
                  style={active ? { background: tc.color || '#1B39C9' } : {}}
                >
                  <i className={`fas ${active ? 'fa-check' : 'fa-plus'} me-1`} />
                  {tc.nameAr}
                </button>
              );
            })}
            {teachers.filter(tc => tc.id !== cForm.teacherId).length === 0 && (
              <p className="text-muted text-xs">{lang === 'ar' ? 'لا يوجد معلمون آخرون للإسناد' : 'No other teachers to assign'}</p>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <InputField label={t('titleAr')} value={cForm.titleAr} onChange={v => setCForm(p => ({ ...p, titleAr: v }))} required />
          <InputField label={t('titleEn')} value={cForm.titleEn} onChange={v => setCForm(p => ({ ...p, titleEn: v }))} required />
        </div>
        <TextAreaField label={t('descAr')} value={cForm.descAr} onChange={v => setCForm(p => ({ ...p, descAr: v }))} />
        <TextAreaField label={t('descEn')} value={cForm.descEn} onChange={v => setCForm(p => ({ ...p, descEn: v }))} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="field-group">
            <label className="field-label">{t('level')}</label>
            <select
              value={cForm.level}
              onChange={e => setCForm(p => ({ ...p, level: e.target.value }))}
              className="field-input"
            >
              {LEVELS.map(l => <option key={l} value={l}>{t(l)}</option>)}
            </select>
          </div>
          <InputField label={t('imageUrl')} value={cForm.image} onChange={v => setCForm(p => ({ ...p, image: v }))} placeholder="https://..." />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <InputField label={t('durationAr')} value={cForm.durationAr} onChange={v => setCForm(p => ({ ...p, durationAr: v }))} placeholder="مثال: 12 ساعة" />
          <InputField label={t('durationEn')} value={cForm.durationEn} onChange={v => setCForm(p => ({ ...p, durationEn: v }))} placeholder="e.g. 12 hours" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <InputField label={t('priceAr')} value={cForm.priceAr} onChange={v => setCForm(p => ({ ...p, priceAr: v }))} disabled={cForm.isFree} />
          <InputField label={t('priceEn')} value={cForm.priceEn} onChange={v => setCForm(p => ({ ...p, priceEn: v }))} disabled={cForm.isFree} />
        </div>
        {!cForm.isFree && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <InputField
              label={t('priceAmount') + ' (numeric)'}
              value={cForm.priceAmount}
              onChange={v => setCForm(p => ({ ...p, priceAmount: v }))}
              type="number"
              placeholder="e.g. 99.99"
              required={!cForm.isFree}
            />
            <div className="field-group">
              <label className="field-label">{t('currency')}</label>
              <select
                value={cForm.currency}
                onChange={e => setCForm(p => ({ ...p, currency: e.target.value }))}
                className="field-input"
              >
                <option value="EGP">EGP - جنيه مصري</option>
                <option value="USD">USD - US Dollar</option>
                <option value="EUR">EUR - Euro</option>
                <option value="SAR">SAR - ريال سعودي</option>
                <option value="AED">AED - درهم إماراتي</option>
              </select>
            </div>
          </div>
        )}
        <div className="field-group flex items-center gap-3">
          <input
            type="checkbox"
            id="isFree"
            checked={cForm.isFree}
            onChange={e => setCForm(p => ({ ...p, isFree: e.target.checked }))}
            className="w-5 h-5"
          />
          <label htmlFor="isFree" className="field-label !mb-0 cursor-pointer">{t('isFree')}</label>
        </div>
        <div className="flex gap-4 mt-6">
          <button onClick={handleSaveCourse} className="btn btn-pri flex-1"><i className="fas fa-save" />{t('save')}</button>
          <button onClick={() => setModal({ open: false, type: '', data: null })} className="btn btn-ghost flex-1">{t('cancel')}</button>
        </div>
      </Modal>

      {/* ---- Delete confirmation ---- */}
      <Modal
        isOpen={delConfirm.open}
        onClose={() => setDelConfirm({ open: false, id: '', type: '', label: '' })}
        title={
          delConfirm.type === 'course' ? t('delete')
          : delConfirm.type === 'student' ? t('deleteStudent')
          : t('deleteTeacher')
        }
      >
        <div className="text-center py-4">
          <div className="w-20 h-20 mx-auto mb-5 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-exclamation-triangle text-rose2 text-3xl" />
          </div>
          <p className="text-dark text-[15px] font-bold mb-2">{delConfirm.label}</p>
          <p className="text-muted text-[14px] leading-relaxed mb-8">
            {delConfirm.type === 'course' ? t('confirmDeleteCourse') : t('confirmDeleteUser')}
          </p>
          <div className="flex gap-4">
            <button onClick={handleDelete} className="btn btn-danger flex-1">{t('yes')}</button>
            <button onClick={() => setDelConfirm({ open: false, id: '', type: '', label: '' })} className="btn btn-ghost flex-1">{t('no')}</button>
          </div>
        </div>
      </Modal>

      {/* ---- Reset password modal ---- */}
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

      {/* ---- Admin delete confirmation ---- */}
      <Modal
        isOpen={adminDelConfirm.open}
        onClose={() => setAdminDelConfirm({ open: false, id: '', label: '' })}
        title={t('deleteAdmin')}
      >
        <div className="text-center py-4">
          <div className="w-20 h-20 mx-auto mb-5 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-exclamation-triangle text-rose2 text-3xl" />
          </div>
          <p className="text-dark text-[15px] font-bold mb-2">{adminDelConfirm.label}</p>
          <p className="text-muted text-[14px] leading-relaxed mb-8">
            {t('confirmDeleteUser')}
          </p>
          <div className="flex gap-4">
            <button onClick={handleDeleteAdmin} className="btn btn-danger flex-1">{t('yes')}</button>
            <button onClick={() => setAdminDelConfirm({ open: false, id: '', label: '' })} className="btn btn-ghost flex-1">{t('no')}</button>
          </div>
        </div>
      </Modal>

      {/* ---- v100 — تأكيد الحذف الجماعي للمدرسين (طلب المالك) ---- */}
      <Modal
        isOpen={!!tBulkConfirm}
        onClose={() => setTBulkConfirm(null)}
        title={lang === 'ar' ? 'حذف جماعي للمدرسين' : 'Bulk delete teachers'}
      >
        <div className="text-center py-4">
          <div className="w-20 h-20 mx-auto mb-5 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-chalkboard-teacher text-rose2 text-3xl" />
          </div>
          <p className="text-dark text-[15px] font-bold mb-2">
            {tBulkConfirm?.all
              ? (lang === 'ar' ? `حذف كل المدرسين (${teachers.length})` : `Delete all teachers (${teachers.length})`)
              : (lang === 'ar' ? `حذف المدرسين المحددين (${tBulkConfirm?.ids?.length || 0})` : `Delete selected teachers (${tBulkConfirm?.ids?.length || 0})`)}
          </p>
          <p className="text-muted text-[14px] leading-relaxed mb-8">
            {lang === 'ar'
              ? 'الحذف ناعم: الحسابات تنتقل إلى تبويب «الأرشيف» وتظل قابلة للاستعادة بالتشكبوكس خلال 30 يوماً مع نسخة من بياناتها على Google Drive.'
              : 'Soft delete: accounts move to the Archive tab and stay restorable via checkboxes for 30 days, with a copy of their data on Google Drive.'}
          </p>
          <div className="flex gap-4">
            <button onClick={handleBulkDeleteTeachers} disabled={tBulkBusy} className="btn btn-danger flex-1">
              <i className={`fas ${tBulkBusy ? 'fa-spinner fa-spin' : 'fa-trash'}`} />{t('yes')}
            </button>
            <button onClick={() => setTBulkConfirm(null)} className="btn btn-ghost flex-1">{t('no')}</button>
          </div>
        </div>
      </Modal>

      {/* ---- v100 — تأكيد الحذف الجماعي للمقررات (طلب المالك) ---- */}
      <Modal
        isOpen={!!cBulkConfirm}
        onClose={() => setCBulkConfirm(null)}
        title={lang === 'ar' ? 'حذف جماعي للمقررات' : 'Bulk delete courses'}
      >
        <div className="text-center py-4">
          <div className="w-20 h-20 mx-auto mb-5 rounded-full bg-rose2-50 flex items-center justify-center">
            <i className="fas fa-book-open text-rose2 text-3xl" />
          </div>
          <p className="text-dark text-[15px] font-bold mb-2">
            {cBulkConfirm?.all
              ? (lang === 'ar' ? `حذف كل المقررات (${allCourses.length})` : `Delete all courses (${allCourses.length})`)
              : (lang === 'ar' ? `حذف المقررات المحددة (${cBulkConfirm?.ids?.length || 0})` : `Delete selected courses (${cBulkConfirm?.ids?.length || 0})`)}
          </p>
          <p className="text-muted text-[14px] leading-relaxed mb-8">
            {lang === 'ar'
              ? 'الحذف ناعم: المقررات تنتقل إلى تبويب «الأرشيف» بدروسها وموادها واختباراتها وتسجيلاتها، وتظل قابلة للاستعادة بالتشكبوكس خلال 30 يوماً مع نسخة على Google Drive.'
              : 'Soft delete: courses move to the Archive tab with lessons, materials, tests and enrollments, and stay restorable via checkboxes for 30 days, with a copy on Google Drive.'}
          </p>
          <div className="flex gap-4">
            <button onClick={handleBulkDeleteCourses} disabled={cBulkBusy} className="btn btn-danger flex-1">
              <i className={`fas ${cBulkBusy ? 'fa-spinner fa-spin' : 'fa-trash'}`} />{t('yes')}
            </button>
            <button onClick={() => setCBulkConfirm(null)} className="btn btn-ghost flex-1">{t('no')}</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
