import { useRef, useState } from 'react';
import Modal from './Modal';
import { apiErrorMessage, safeText } from '../lib/api'; // v88 — رسائل نصية آمنة (علاج انهيار React #31)
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';
import { useData } from '../contexts/DataContext';

/**
 * v86 — نافذة استيراد الحسابات من إكسل (نقطة 1 من طلب المالك):
 *   1) اختيار ملف xlsx/xls/csv — الأعمدة: الاسم الكامل* + اسم المستخدم*
 *      + كلمة المرور (اختيارية: تُولَّد وتُجبَر تغييرها أول دخول)
 *      + البريد (اختياري) + المقرر (اختياري: معرف أو عنوان أو كود وصول)
 *      + الدور (للمالك فقط).
 *   2) «فحص أولاً» — تقرير تحقق بلا أي كتابة (dryRun على الخادم).
 *   3) «تنفيذ الاستيراد» — إنشاء الحسابات وتسجيلها، ثم كشف النتائج مع
 *      كلمات المرور المولّدة + زر نسخ الكل + تنزيل CSV.
 * الصلاحيات خادمية: OWNER طالب/مدرس/أدمن — ADMIN طالب/مدرس — TEACHER طالب
 * في مقرراته حصراً.
 *
 * v87 — وضع المقرر (course={id,title}): الاستيراد داخل شاشة طلاب المقرر —
 *   الدور طلاب حصراً والمقرر مفروض، ومعه «مزامنة القائمة» (مفعّلة افتراضياً
 *   بطلب المالك): مَن في الملف يُسجَّل/يبقى، ومَن ليس في الملف يُزال من
 *   المقرر مع الاحتفاظ بأنشطته كلها (محاولات ودرجات وتقدم) دون تغيير —
 *   الفحص يعرض ثلاث قوائم (سيُنشأ/سيُسجَّل/موجود) وقائمة الإزالة الحمراء،
 *   والتنفيذ يتطلب تأكيداً أحمر صريحاً حين هناك مُزالون.
 */
export default function ImportUsersModal({ isOpen, onClose, onImported, isAdminArea, course }) {
  const { lang } = useLang();
  const { show } = useToast();
  const { importUsers } = useData();
  const ar = lang === 'ar';
  const fileRef = useRef(null);

  const [file, setFile] = useState(null);
  const [role, setRole] = useState('STUDENT');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);   // نتيجة الفحص (dryRun)
  const [result, setResult] = useState(null);     // نتيجة التنفيذ
  const [copied, setCopied] = useState(false);
  // v87 — المزامنة في وضع المقرر (افتراضي مفعّل بطلب المالك: رفع القائمة
  // داخل المقرر يعني مزامنتها) — إلغاؤها يعني «تسجيل من الملف فقط»
  const [sync, setSync] = useState(true);
  const [confirmRemove, setConfirmRemove] = useState(false); // تأكيد التنفيذ حين هناك مُزالون

  const courseMode = !!course;
  const syncOn = courseMode && sync;

  const reset = () => {
    setFile(null);
    setPreview(null);
    setResult(null);
    setCopied(false);
    setConfirmRemove(false);
    setSync(true);
    if (fileRef.current) fileRef.current.value = '';
  };

  const pickFile = (e) => {
    const f = e.target?.files?.[0] || null;
    setFile(f);
    setPreview(null);
    setResult(null);
    setConfirmRemove(false);
  };

  const runImport = async (dryRun) => {
    if (!file) { show(ar ? 'اختر ملف الإكسل أولاً' : 'Choose the Excel file first', 'error'); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const data = await importUsers(fd, {
        dryRun,
        role: courseMode ? '' : (isAdminArea ? role : 'STUDENT'), // وضع المقرر: طلاب حصراً
        courseId: courseMode ? course.id : '',
        sync: syncOn,
      });
      if (dryRun) {
        setPreview(data);
        setConfirmRemove(false);
        if (syncOn) {
          show(ar
            ? `الفحص: ${data.valid} سيُعالج، ${data.removedCount} سيُزال من المقرر، ${data.failed} فاشل`
            : `Check: ${data.valid} to process, ${data.removedCount} will be removed, ${data.failed} failed`, 'info');
        } else {
          show(ar
            ? `الفحص: ${data.valid} صالح، ${data.skipped} متجاوز، ${data.failed} فاشل`
            : `Check: ${data.valid} valid, ${data.skipped} skipped, ${data.failed} failed`, 'info');
        }
      } else {
        setResult(data);
        onImported?.();
        if (syncOn) {
          const parts = [];
          if (data.created) parts.push(ar ? `أُنشئ ${data.created}` : `created ${data.created}`);
          if (data.enrolled) parts.push(ar ? `سُجِّل ${data.enrolled}` : `enrolled ${data.enrolled}`);
          if (data.restored) parts.push(ar ? `استُعيد من السلة ${data.restored}` : `restored ${data.restored}`); // v89
          if (data.kept) parts.push(ar ? `بقي ${data.kept}` : `kept ${data.kept}`);
          if (data.removed) parts.push(ar ? `أُزيل من المقرر ${data.removed}` : `removed ${data.removed}`);
          if (data.courseTotalAfter !== undefined) parts.push(ar ? `عدد طلاب المقرر الآن: ${data.courseTotalAfter}` : `course total now: ${data.courseTotalAfter}`); // v90
          show(ar ? `تمت المزامنة: ${parts.join(' — ')}` : `Sync done: ${parts.join(' — ')}`, 'success');
        } else {
          show(ar ? `تم إنشاء ${data.created} حساباً` : `Created ${data.created} accounts`, 'success');
        }
      }
    } catch (err) {
      // v88 — الرسالة نص دائماً (جسم منصة الاستضافة قد يحمل error ككائن {code,message})
      show(apiErrorMessage(err, ar ? 'تعذر الاستيراد' : 'Import failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  // كلمات المرور المولّدة (التنفيذ فقط) — للنسخ والتنزيل
  // v88 — safeText في كل الحقول المعروضة والتصدير: أي شكل غير متوقع يظهر نصاً لا يُسقط العرض
  const pwRows = (result?.results || []).filter((r) => r.status === 'created');
  const copyAll = async () => {
    const text = pwRows.map((r) => `${safeText(r.nameAr)}\t${safeText(r.username)}\t${safeText(r.password)}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard مرفوض — الشاشة تعرض القيم للنسخ اليدوي */ }
  };
  const downloadCsv = () => {
    const BOM = '\uFEFF';
    const head = 'الاسم الكامل,اسم المستخدم,كلمة المرور,الدور,المقرر,الحالة\n';
    const label = (r) => {
      if (r.status === 'created') return 'أُنشئ';
      if (r.status === 'restored') return r.reactivated ? 'استُعاد من السلة (عاد بكل أنشطته)' : 'استُعاد من السلة'; // v89
      if (r.status === 'enrolled') return r.reactivated ? 'سُجِّل (عاد بكل أنشطته)' : 'سُجِّل';
      if (r.status === 'kept') return 'موجود — بقي';
      if (r.status === 'valid') return r.action === 'kept' ? 'موجود — بقي' : r.action === 'restore' ? 'سيُستعاد من السلة ثم يُسجَّل' : r.action === 'enroll' ? 'سيُسجَّل' : r.action === 'create' ? 'سيُنشأ' : 'صالح'; // v89
      if (r.status === 'skipped') return 'متجاوز';
      if (r.status === 'removed') return 'أُزيل من المقرر (أنشطته محفوظة)';
      return 'فاشل: ' + (r.reason || '');
    };
    const rowLine = (r) => [safeText(r.nameAr), safeText(r.username), safeText(r.password), safeText(r.role), safeText(r.course), safeText(label(r))]
      .map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',');
    const lines = [
      ...(result?.results || []).map(rowLine),
      // v87 — قائمة الإزالة في تقرير التنفيذ (سجل مَن أُزيل ومتى أُضيف لاحقاً)
      ...(result?.removedList || []).map((x) => rowLine({ nameAr: x.nameAr, username: x.username, course: result.course?.title, status: 'removed' })),
    ];
    const blob = new Blob([BOM + head + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `import-report-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const rows = preview?.results || result?.results || [];
  const removedList = (preview || result)?.removedList || [];
  const removedCount = (preview || result)?.removedCount || 0;
  const actionCount = (r, a) => (r.results || []).filter((x) => x.status === 'valid' && x.action === a).length;
  const statusChip = (s) => s === 'valid' || s === 'created' || s === 'enrolled' || s === 'kept' || s === 'restored' // v89 — الاستعادة إيجابية
    ? 'bg-em2-50 text-em2-dark'
    : s === 'skipped' ? 'bg-amber-50 text-amber-700' : 'bg-rose2-50 text-rose2';
  const statusLabel = (r) => {
    if (r.status === 'valid') {
      if (r.action === 'kept') return ar ? 'موجود — بقي' : 'Already in';
      if (r.action === 'restore') return ar ? 'سيُستعاد من السلة' : 'Will restore from trash'; // v89
      if (r.action === 'enroll') return ar ? 'سيُسجَّل' : 'Will enroll';
      if (r.action === 'create') return ar ? 'سيُنشأ' : 'Will create';
      return ar ? 'صالح' : 'Valid';
    }
    if (r.status === 'created') return ar ? 'أُنشئ' : 'Created';
    if (r.status === 'restored') return r.reactivated ? (ar ? 'استُعاد من السلة (عاد بكل أنشطته)' : 'Restored from trash') : (ar ? 'استُعاد من السلة' : 'Restored from trash'); // v89
    if (r.status === 'enrolled') return r.reactivated ? (ar ? 'سُجِّل (عاد بكل أنشطته)' : 'Enrolled (restored)') : (ar ? 'سُجِّل' : 'Enrolled');
    if (r.status === 'kept') return ar ? 'موجود — بقي' : 'Already in';
    if (r.status === 'skipped') return ar ? 'متجاوز' : 'Skipped';
    return ar ? 'فاشل' : 'Failed';
  };

  return (
    <Modal isOpen={isOpen} onClose={() => { reset(); onClose(); }} size="4xl"
      title={courseMode
        ? (ar ? `استيراد طلاب المقرر من إكسل — ${course.title}` : `Import course students from Excel — ${course.title}`)
        : (ar ? 'استيراد الحسابات من إكسل' : 'Import accounts from Excel')}>
      {/* شرح الأعمدة */}
      <div className="bg-surface2/60 rounded-2xl p-4 text-sm text-muted leading-relaxed mb-4">
        <p className="font-extrabold text-dark mb-1">
          <i className="fas fa-file-lines text-pri me-2" />{ar ? 'أعمدة الملف المقبولة' : 'Accepted columns'}
        </p>
        {courseMode ? (
          <p>
            {ar ? (
              syncOn
                ? <>«الاسم الكامل» و«اسم المستخدم» إجباريان — بقية الأعمدة اختيارية. <b className="text-dark">المزامنة مفعّلة</b>: مَن في الملف يُسجَّل أو يبقى كما هو، ومَن ليس في الملف يُزال من المقرر مع الاحتفاظ بأنشطته كلها (محاولاته ودرجاته وتقدمه) — وإعادة تسجيله تعيده بكل بياناته. الحسابات القائمة لا تُمس (لا كلمة مرور ولا بيانات). <b className="text-dark">معالجة ذكية (v90)</b>: الخلايا النجم «*» تعامل كفراغ، وصف بلا اسم مستخدم يُطابَق بالبريد ثم بالاسم الكامل، وحين لا مطابقة يُنشأ له اسم فريد تلقائياً (من البريد أو الاسم) — وأسماء المستخدم المتقاربة (مثل Shahd/shahd) لا تُسقط أحداً: كل صف يأخذ حسابه ببريده أو اسمه أو اسماً بديلاً فريداً، وعمود <b className="text-dark">«كلمة المرور» أو «كلمة السر الافتراضية»</b> يُعتمد ككلمة افتراضية مؤقتة للحسابات الجديدة — كلمة الملف أو المولَّدة كلاهما تُجبَر تغييرها أول دخول (v91).</>
                : <>«الاسم الكامل» و«اسم المستخدم» إجباريان — بقية الأعمدة اختيارية. بدون مزامنة: التسجيل من الملف فقط بلا أي إزالة. الحساب القائم لا يُنشأ ثانية ويُسجَّل في المقرر فقط. <b className="text-dark">معالجة ذكية (v90)</b>: الخلايا النجم «*» تعامل كفراغ، والبريد في عمود اسم المستخدم يُعتمد منه الجزء قبل @ تلقائياً، والبريد المطابق لحساب قائم يُسجِّل صاحبه.</>
            ) : (
              syncOn
                ? <>"Full name" and "Username" are required — other columns optional. <b className="text-dark">Sync is on</b>: students in the file get enrolled (or stay), students not in the file are removed from the course keeping all their activities (attempts, grades, progress) — re-enrolling restores everything. Existing accounts are never modified. <b className="text-dark">Smart handling (v90)</b>: "*" cells are treated as empty, rows without a username match by email then full name (or get a generated unique username), and a "Password" column sets the temporary default password for newly created accounts — file-provided or generated, it is always forced to be changed at first login (v91).</>
                : <>"Full name" and "Username" are required — other columns optional. Without sync: enroll from the file only, nothing is removed. Existing accounts are enrolled, never recreated. <b className="text-dark">Smart handling (v90)</b>: "*" cells are treated as empty and an email in the username column uses the part before @.</>
            )}
          </p>
        ) : (
          <p>
            {ar ? (
              <>«الاسم الكامل» و«اسم المستخدم» إجباريان — «كلمة المرور» اختيارية (عمود «كلمة المرور» أو «كلمة السر الافتراضية/المؤقتة» — كلمة الملف أو المولَّدة تلقائياً كلاهما كلمة افتراضية مؤقتة تُجبَر تغييرها أول دخول — v91) — «البريد» اختياري — «المقرر» اختياري (معرف المقرر أو عنوانه العربي أو كود وصول) — «الدور» للمالك فقط. الصيغ: xlsx / xls / csv — حتى 1000 صف.</>
            ) : (
              <>"Full name" and "Username" are required — "Password" optional (column "Password" or "Default/Temporary password" — file-provided or auto-generated, it is a temporary default password forced to be changed at first login — v91) — "Email" optional — "Course" optional (course id, Arabic title, or access code) — "Role" for owner only. Formats: xlsx / xls / csv — up to 1000 rows.</>
            )}
          </p>
        )}
      </div>

      {/* v87 — مبدّل المزامنة في وضع المقرر */}
      {courseMode && (
        <label className="flex items-start gap-3 mb-4 cursor-pointer bg-pri-50/40 border-2 border-pri-100 rounded-2xl p-4">
          <input type="checkbox" checked={sync} onChange={(e) => { setSync(e.target.checked); setConfirmRemove(false); }}
            className="w-5 h-5 accent-pri mt-0.5 shrink-0 cursor-pointer" />
          <span className="text-sm leading-relaxed">
            <span className="font-extrabold text-dark block">
              <i className="fas fa-arrows-rotate text-pri me-2" />
              {ar ? 'مزامنة قائمة المقرر مع الملف' : 'Sync the course roster with the file'}
            </span>
            <span className="text-muted">
              {ar
                ? 'حذف من ليس في الملف من المقرر مع الاحتفاظ بأنشطته كما هي دون تغيير — إلغاء التفعيل يعني التسجيل من الملف فقط بلا أي إزالة.'
                : 'Remove students not in the file from the course keeping their activities untouched — turning this off means enroll-from-file only, nothing is removed.'}
            </span>
          </span>
        </label>
      )}

      {/* اختيار الملف + الدور */}
      <div className="flex items-center gap-3 flex-wrap mb-4">
        <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" onChange={pickFile}
          className="field-input flex-1 min-w-[220px]" />
        {isAdminArea && !courseMode && (
          <select value={role} onChange={(e) => setRole(e.target.value)} className="field-input w-auto">
            <option value="STUDENT">{ar ? 'طلاب' : 'Students'}</option>
            {role !== 'STUDENT' && <option value="TEACHER">{ar ? 'مدرسين' : 'Teachers'}</option>}
            {role === 'ADMIN' && <option value="ADMIN">{ar ? 'أدمن' : 'Admins'}</option>}
          </select>
        )}
      </div>
      {isAdminArea && !courseMode && (
        <p className="text-xs text-muted mb-4">
          {ar
            ? 'القائمة تعرض الأدوار المسموحة لك: الطلاب دائماً، والمدرسين/الأدمن للمالك (دور الملف للمالك فقط أيضاً).'
            : 'The list shows roles allowed for you: students always; teachers/admins for the owner only.'}
        </p>
      )}

      {/* أزرار الفحص والتنفيذ */}
      <div className="flex items-center gap-3 flex-wrap mb-4">
        <button onClick={() => runImport(true)} disabled={!file || busy} className="btn btn-ghost btn-sm">
          <i className="fas fa-clipboard-check text-pri" />{ar ? 'فحص أولاً (بلا كتابة)' : 'Validate first (no writes)'}
        </button>
        {!syncOn && (
          <button onClick={() => runImport(false)} disabled={!file || busy || (!preview && result === null)}
            className="btn btn-pri btn-sm" title={ar ? 'نفّذ الفحص أولاً لتأكيد الصفوف' : 'Validate first to confirm rows'}>
            <i className="fas fa-cloud-arrow-up" />{ar ? 'تنفيذ الاستيراد' : 'Run import'}
          </button>
        )}
        {syncOn && removedCount > 0 && preview && !confirmRemove && (
          <button onClick={() => setConfirmRemove(true)} disabled={busy}
            className="btn btn-danger btn-sm" title={ar ? 'راجع قائمة الإزالة الحمراء أولاً' : 'Review the red removal list first'}>
            <i className="fas fa-triangle-exclamation" />{ar ? `تنفيذ المزامنة (سيُزال ${removedCount})` : `Run sync (${removedCount} will be removed)`}
          </button>
        )}
        {syncOn && (removedCount === 0 || !preview || confirmRemove) && (
          <button onClick={() => runImport(false)} disabled={!file || busy || (!preview && result === null)}
            className={`btn btn-sm ${confirmRemove ? 'btn-danger' : 'btn-pri'}`}
            title={ar ? 'نفّذ الفحص أولاً لتأكيد الصفوف' : 'Validate first to confirm rows'}>
            <i className="fas fa-cloud-arrow-up" />{ar ? (confirmRemove ? 'تأكيد التنفيذ والإزالة' : 'تنفيذ المزامنة') : (confirmRemove ? 'Confirm & remove' : 'Run sync')}
          </button>
        )}
        {busy && <span className="text-sm text-muted"><i className="fas fa-spinner fa-spin me-2" />{ar ? 'جارٍ المعالجة…' : 'Processing…'}</span>}
        {(preview || result) && (
          <button onClick={reset} className="btn btn-ghost btn-sm"><i className="fas fa-rotate" />{ar ? 'ملف آخر' : 'Another file'}</button>
        )}
      </div>

      {/* v87 — صندوق تأكيد الإزالة الصريح */}
      {confirmRemove && preview && removedCount > 0 && (
        <div className="bg-rose2-50 border-2 border-rose2 rounded-2xl p-4 mb-4 text-sm leading-relaxed">
          <p className="font-extrabold text-rose2 mb-1">
            <i className="fas fa-triangle-exclamation me-2" />
            {ar ? `سيُزال ${removedCount} من طلاب المقرر` : `${removedCount} students will be removed from this course`}
          </p>
          <p className="text-dark2 mb-3">
            {ar
              ? 'الإزالة من المقرر فقط — حساباتهم وأنشطتهم كلها (محاولاتهم ودرجاتهم وتقدمهم) تبقى محفوظة كما هي دون أي تغيير، وإعادة تسجيل أي منهم تعيده بكل بياناته.'
              : 'Removal is from this course only — accounts and all activities (attempts, grades, progress) stay untouched; re-enrolling restores everything.'}
          </p>
          <p className="text-muted text-xs">
            {ar ? 'راجع قائمة «سيُزال من المقرر» الحمراء أدناه قبل التأكيد.' : 'Review the red "will be removed" list below before confirming.'}
          </p>
        </div>
      )}

      {/* ملخص */}
      {(preview || result) && (
        <div className="flex items-center gap-2 flex-wrap mb-3 text-sm font-extrabold">
          {syncOn ? (
            <>
              {preview && (
                <>
                  <span className="px-3 py-1 rounded-lg bg-em2-50 text-em2-dark">{ar ? `سيُنشأ: ${actionCount(preview, 'create')}` : `Will create: ${actionCount(preview, 'create')}`}</span>
                  <span className="px-3 py-1 rounded-lg bg-pri-50 text-pri">{ar ? `سيُسجَّل: ${actionCount(preview, 'enroll')}` : `Will enroll: ${actionCount(preview, 'enroll')}`}</span>
                  <span className="px-3 py-1 rounded-lg bg-pri-50 text-pri">{ar ? `سيُستعاد من السلة: ${actionCount(preview, 'restore')}` : `Will restore: ${actionCount(preview, 'restore')}`}</span> // v89
                  <span className="px-3 py-1 rounded-lg bg-surface2 text-dark2">{ar ? `موجود — بقي: ${actionCount(preview, 'kept')}` : `Already in: ${actionCount(preview, 'kept')}`}</span>
                  <span className={`px-3 py-1 rounded-lg ${removedCount > 0 ? 'bg-rose2-50 text-rose2' : 'bg-surface2 text-dark2'}`}>{ar ? `سيُزال من المقرر: ${removedCount}` : `Will be removed: ${removedCount}`}</span>
                  <span className="px-3 py-1 rounded-lg bg-pri-50 text-pri font-extrabold">{ar ? `عدد المقرر بعد المزامنة: ${preview.expectedTotal ?? '—'}` : `Course total after sync: ${preview.expectedTotal ?? '—'}`}</span> {/* v90 */}
                </>
              )}
              {result && (
                <>
                  <span className="px-3 py-1 rounded-lg bg-em2-50 text-em2-dark">{ar ? `أُنشئ: ${result.created}` : `Created: ${result.created}`}</span>
                  <span className="px-3 py-1 rounded-lg bg-pri-50 text-pri">{ar ? `سُجِّل: ${result.enrolled}` : `Enrolled: ${result.enrolled}`}</span>
                  <span className="px-3 py-1 rounded-lg bg-pri-50 text-pri">{ar ? `استُعيد من السلة: ${result.restored || 0}` : `Restored: ${result.restored || 0}`}</span> // v89
                  <span className="px-3 py-1 rounded-lg bg-surface2 text-dark2">{ar ? `بقي: ${result.kept}` : `Kept: ${result.kept}`}</span>
                  <span className={`px-3 py-1 rounded-lg ${(result.removed || 0) > 0 ? 'bg-rose2-50 text-rose2' : 'bg-surface2 text-dark2'}`}>{ar ? `أُزيل من المقرر: ${result.removed || 0}` : `Removed: ${result.removed || 0}`}</span>
                  <span className="px-3 py-1 rounded-lg bg-pri-50 text-pri font-extrabold">{ar ? `عدد طلاب المقرر الآن: ${result.courseTotalAfter ?? '—'}` : `Course total now: ${result.courseTotalAfter ?? '—'}`}</span> {/* v90 */}
                </>
              )}
            </>
          ) : (
            preview && (
              <>
                <span className="px-3 py-1 rounded-lg bg-em2-50 text-em2-dark">{ar ? `صالح: ${preview.valid}` : `Valid: ${preview.valid}`}</span>
                <span className="px-3 py-1 rounded-lg bg-amber-50 text-amber-700">{ar ? `متجاوز: ${preview.skipped}` : `Skipped: ${preview.skipped}`}</span>
                <span className="px-3 py-1 rounded-lg bg-rose2-50 text-rose2">{ar ? `فاشل: ${preview.failed}` : `Failed: ${preview.failed}`}</span>
              </>
            )
          )}
          {result && (
            <>
              {!syncOn && (
                <span className="px-3 py-1 rounded-lg bg-em2-50 text-em2-dark">{ar ? `أُنشئ: ${result.created}` : `Created: ${result.created}`}</span>
              )}
              {!syncOn && (
                <span className="px-3 py-1 rounded-lg bg-amber-50 text-amber-700">{ar ? `متجاوز: ${result.skipped}` : `Skipped: ${result.skipped}`}</span>
              )}
              <span className="px-3 py-1 rounded-lg bg-rose2-50 text-rose2">{ar ? `فاشل: ${result.failed}` : `Failed: ${result.failed}`}</span>
              <button onClick={copyAll} className="btn btn-ghost btn-sm ms-auto" disabled={pwRows.length === 0}>
                <i className={`fas ${copied ? 'fa-check text-em2' : 'fa-copy'}`} />{ar ? 'نسخ كلمات المرور' : 'Copy passwords'}
              </button>
              <button onClick={downloadCsv} className="btn btn-ghost btn-sm">
                <i className="fas fa-download" />{ar ? 'تنزيل التقرير CSV' : 'Download CSV report'}
              </button>
            </>
          )}
        </div>
      )}

      {/* جدول النتائج */}
      {rows.length > 0 && (
        <div className="border border-surface2 rounded-2xl overflow-hidden mb-4">
          <div className="max-h-[30vh] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface2/70 sticky top-0">
                <tr className="text-dark">
                  <th className="p-2 text-start">#</th>
                  <th className="p-2 text-start">{ar ? 'الحالة' : 'Status'}</th>
                  <th className="p-2 text-start">{ar ? 'الاسم' : 'Name'}</th>
                  <th className="p-2 text-start">{ar ? 'اسم المستخدم' : 'Username'}</th>
                  <th className="p-2 text-start">{ar ? 'المقرر' : 'Course'}</th>
                  {(result) && <th className="p-2 text-start">{ar ? 'كلمة المرور' : 'Password'}</th>}
                  <th className="p-2 text-start">{ar ? 'السبب' : 'Reason'}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-t border-surface2">
                    <td className="p-2 text-muted">{safeText(r.row, '')}</td>
                    <td className="p-2"><span className={`px-2 py-0.5 rounded-lg text-xs font-extrabold ${statusChip(r.status)}`}>
                      {statusLabel(r)}
                    </span></td>
                    <td className="p-2 text-dark">{safeText(r.nameAr, '')}</td>
                    <td className="p-2 text-muted font-mono" dir="ltr">{safeText(r.username, '')}</td>
                    <td className="p-2 text-muted">{safeText(r.course, '—') || '—'}</td>
                    {result && <td className="p-2 font-mono text-pri" dir="ltr">{safeText(r.password, '—') || '—'}</td>}
                    <td className="p-2 text-xs">
                      {r.reason
                        ? <span className="text-rose2">{safeText(r.reason, '')}</span>
                        : (r.note ? <span className="text-pri">{safeText(r.note, '')}</span> : '')} // v89 — ملاحظة المعالجة الذكية
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* v87 — قائمة الإزالة الحمراء (فحصاً وتنفيذاً) */}
      {syncOn && removedList.length > 0 && (
        <div className="border-2 border-rose2 rounded-2xl overflow-hidden">
          <div className="bg-rose2-50 px-4 py-2 text-sm font-extrabold text-rose2">
            <i className="fas fa-user-minus me-2" />
            {ar
              ? `سيُزال من المقرر (${removedList.length}) — الأنشطة كلها تبقى محفوظة`
              : `Will be removed from the course (${removedList.length}) — all activities stay saved`}
          </div>
          <div className="max-h-[22vh] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface2/70 sticky top-0">
                <tr className="text-dark">
                  <th className="p-2 text-start">{ar ? 'الاسم' : 'Name'}</th>
                  <th className="p-2 text-start">{ar ? 'اسم المستخدم' : 'Username'}</th>
                </tr>
              </thead>
              <tbody>
                {removedList.map((x, i) => (
                  <tr key={i} className="border-t border-surface2">
                    <td className="p-2 text-dark">{safeText(x.nameAr, '')}</td>
                    <td className="p-2 text-muted font-mono" dir="ltr">{safeText(x.username, '')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* تحذير التنفيذ */}
      {preview && (syncOn ? actionCount(preview, 'create') + actionCount(preview, 'enroll') > 0 : preview.valid > 0) && (
        <p className="text-xs text-muted mt-3">
          <i className="fas fa-circle-info text-pri me-1" />
          {syncOn
            ? (ar ? 'الفحص لا يكتب شيئاً — زر التنفيذ هو ما يُسجّل ويُزال فعلاً. المُزالون يحتفظون بكل أنشطتهم.'
                 : 'Validation writes nothing — the run button is what enrolls/removes. Removed students keep every activity.')
            : (ar ? 'الفحص لا يكتب شيئاً — زر «تنفيذ الاستيراد» هو ما ينشئ الحسابات فعلاً.' : 'Validation writes nothing — "Run import" is what creates the accounts.')}
        </p>
      )}
    </Modal>
  );
}
