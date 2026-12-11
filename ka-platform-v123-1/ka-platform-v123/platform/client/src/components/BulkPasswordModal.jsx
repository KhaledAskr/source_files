import { useState } from 'react';
import { useLang } from '../contexts/LangContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';
import Modal from './Modal';
import { apiErrorMessage } from '../lib/api'; // v88 — رسائل نصية آمنة (علاج انهيار React #31)

/**
 * v80 — نافذة الإجراء الجماعي على كلمات مرور الطلبة (امتداد v79)
 * ============================================================
 * طلب المالك (v79): «إمكانية عمل رست أو تعديل الباسورد لعدد كبير من الطلبة
 * باختيار الطلاب عن طريق تشيك بوكس واختيار جميع الطلبة، وتطبيقها
 * عند تصنيف الطلاب على حسب المقررات».
 *
 * طلب المالك (v80): «نعمل رست لكل الطلبة أو مجموعة من الطلبة أو طلبة مقرر
 * محدد بالإضافة لتعيين لهم كلمة سر افتراضية لها فترة صلاحية وعند دخول
 * الطالب بها يطلب منه إجبارياً تغيير الباسوورد» — إضافات هذه النسخة:
 *
 * 1) النطاقات: selected (تشيك بوكس — سلوك v79) / all (كل الطلبة في نطاق
 *    المستدعي يحددها الخادم) / course (طلاب مقرر محدد) — النطاقان الجديدان
 *    طلب واحد على الخادم بلا تقسيم دفعات.
 * 2) كلمة افتراضية مؤقتة (v80): تفعيل «كلمة مرور افتراضية مؤقتة» مع فترة صلاحية
 *    بالأيام (1..365) — يضبط الخادم mustChangePassword + defaultPasswordExpiresAt
 *    فيجب أن يغيّر الطالب الكلمة إجبارياً عند دخوله (بوابة غير قابلة للتجاوز)،
 *    وبعد انتهاء الصلاحية يُمنع الدخول بها حتى تعيّن الإدارة كلمة جديدة.
 * 3) v91 — الإجبار صار دائماً: أي رست جماعي (بأي وضع) يضبط mustChangePassword=true
 *    حتى بلا فترة صلاحية — بلاغ المالك: «عند دخول الطالب بكلمة المرور الافتراضية
 *    المرسلة عن طريق الإيميل لعمل رست يجب أن يظهر له إجبارياً شاشة تغيير الباسوورد»
 *    — وفترة الصلاحية صارت اختيارية فوق الإجبار (سقف يمنع الدخول بالكلمة بعده).
 *
 * وضعان (تغطية كلمتي الطلب: «رست» و«تعديل الباسورد»):
 *   fixed  — تعديل بكلمة موحدة يحددها الأدمين/المعلم لكل المحددين.
 *   random — رست عشوائي آمن: كلمة مختلفة لكل طالب تُعرض مرة واحدة
 *            في جدول قابل للنسخ (سطر بسطر أو نسخ الكل TSV للصق في أكسل)
 *            — لأن الهاش لا يسمح بعرضها لاحقاً.
 * التطبيق عبر bulkResetPasswords (دفعات 25/طلب) أو bulkResetPasswordsScoped
 * (نطاق all/course بطلب واحد) — والنطاق والصلاحيات يفرضها الخادم بنفس
 * قواعد الإعادة الفردية v54.
 */

const VALIDITY_PRESETS = [7, 14, 30, 60, 90];

export default function BulkPasswordModal({
  isOpen, onClose,
  selected = [],              // v79 — المحددون بالتشيك بوكس (نطاق ids)
  scope = null,               // v80 — null = نطاق المحددين | { type: 'all' } | { type: 'course', courseId, title }
  scopeCount = 0,             // v80 — عدد طلاب النطاق all/course للعرض
  scopeLabel = '',
  onApplied,
}) {
  const { lang, t } = useLang();
  const { show } = useToast();
  const { bulkResetPasswords, bulkResetPasswordsScoped } = useData();

  const [mode, setMode] = useState('fixed');            // 'fixed' | 'random'
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [step, setStep] = useState('form');             // 'form' | 'progress' | 'result'
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [outcome, setOutcome] = useState(null);         // { changed, results, failed }
  // v80 — الكلمة الافتراضية المؤقتة وفترة صلاحيتها
  const [temp, setTemp] = useState(false);
  const [days, setDays] = useState('7');

  const ar = lang === 'ar';
  const isScoped = !!(scope && (scope.type === 'all' || scope.type === 'course'));
  const count = isScoped ? (Number(scopeCount) || 0) : selected.length;

  const reset = () => {
    setMode('fixed');
    setPassword('');
    setConfirm('');
    setStep('form');
    setProgress({ done: 0, total: 0 });
    setOutcome(null);
    setTemp(false);
    setDays('7');
  };

  const close = () => {
    onClose();
    reset();
  };

  const daysValid = () => {
    if (!temp) return null;
    const n = Math.floor(Number(days));
    if (!Number.isFinite(n) || n < 1 || n > 365) return null;
    return n;
  };

  const apply = async () => {
    if (count === 0) return;
    if (mode === 'fixed') {
      if (!password || password.length < 6) {
        show(t('passwordTooShort'), 'error');
        return;
      }
      if (password !== confirm) {
        show(t('passwordMismatch'), 'error');
        return;
      }
    }
    // v82 — القصّ الفعلي للكلمة يجري في طبقة الإرسال (DataContext) وعلى الخادم
    // (normalizeSetPassword) فلا تُخزَّن مسافة طرفية بالخطأ تفشل مطابقة الدخول لدى الطالب
    const vd = daysValid();
    if (temp && vd === null) {
      show(ar ? 'فترة الصلاحية يجب أن تكون رقماً بين 1 و365 يوماً' : 'Validity period must be 1–365 days', 'error');
      return;
    }
    setStep('progress');
    try {
      let out;
      if (isScoped) {
        // v80 — نطاق جماعي (كل الطلبة / طلاب مقرر): طلب واحد يحدده الخادم
        out = await bulkResetPasswordsScoped(scope, mode, password, vd);
      } else {
        // v79 — المحددون بالتشيك بوكس: دفعات 25/طلب مع تتبع تقدم
        setProgress({ done: 0, total: count });
        out = await bulkResetPasswords(
          selected.map((s) => s.id),
          mode,
          password,
          (done, total) => setProgress({ done, total }),
          vd
        );
      }
      setOutcome(out);
      setStep('result');
      // تحديث القوائم خلف النافذة فوراً — الجدول النتيجي يبقى معروضاً للنسخ
      if (typeof onApplied === 'function') onApplied(out);
    } catch (err) {
      show(apiErrorMessage(err, t('error')), 'error'); // v88 — نص دائماً
      setStep('form');
    }
  };

  // نسخ جدول الكلمات العشوائية كاملاً (TSV — يُلصق مباشرة في أكسل)
  const copyAll = async () => {
    if (!outcome?.results?.length) return;
    const header = ar ? 'الطالب\tاسم المستخدم\tكلمة المرور' : 'Student\tUsername\tPassword';
    const rows = outcome.results.map((r) => `${r.nameAr || ''}\t@${r.username || ''}\t${r.password || ''}`);
    try {
      await navigator.clipboard.writeText([header, ...rows].join('\n'));
      show(ar ? 'نُسخ الجدول كاملاً — الصقه مباشرة في أكسل' : 'Table copied — paste directly into Excel', 'success');
    } catch { /* الحجب في بعض المتصفحات — النسخ الفردي متاح */ }
  };

  const copyOne = async (r) => {
    try {
      await navigator.clipboard.writeText(r.password || '');
      show(ar ? `نُسخت كلمة الطالب @${r.username}` : `Copied password for @${r.username}`, 'success');
    } catch { /* لا شيء */ }
  };

  return (
    <Modal isOpen={isOpen} onClose={step === 'progress' ? () => {} : close} title={ar ? 'إجراء جماعي على كلمات مرور الطلبة' : 'Bulk password action'} size="2xl">
      {/* ── الخطوة 1: اختيار النمط وإدخال كلمة المرور ── */}
      {step === 'form' && (
        <>
          <div className="flex items-center justify-between gap-3 flex-wrap mb-5">
            <p className="text-dark font-bold text-sm">
              <i className="fas fa-user-check text-pri me-2" />
              {isScoped
                ? (ar
                  ? (scope.type === 'all' ? 'النطاق: كل الطلبة في نطاق صلاحيتك' : `النطاق: طلاب مقرر «${scope.title || ''}»`)
                  : (scope.type === 'all' ? 'Scope: all students within your permissions' : `Scope: students of «${scope.title || ''}»`))
                : (ar ? `تم تحديد ${count} من الطلبة` : `${count} students selected`)}
            </p>
            {(scopeLabel || isScoped) && (
              <span className="bg-surface2 text-muted px-3 py-1 rounded-xl text-xs font-bold">
                <i className="fas fa-layer-group me-1.5" />
                {isScoped ? (ar ? `يُطبَّق على ${count} طالباً` : `Applies to ${count} students`) : scopeLabel}
              </span>
            )}
          </div>

          {/* وضع 1: كلمة موحدة */}
          <button
            type="button"
            onClick={() => setMode('fixed')}
            className={`w-full text-start p-4 rounded-2xl border-2 mb-3 transition-colors ${mode === 'fixed' ? 'border-pri bg-pri-50/50' : 'border-surface2 bg-white hover:border-pri-100'}`}
          >
            <p className="font-extrabold text-dark text-sm flex items-center gap-2">
              <i className={`fas ${mode === 'fixed' ? 'fa-circle-dot text-pri' : 'fa-circle text-surface2'}`} />
              {ar ? 'تعديل كلمة المرور — كلمة موحدة لكل المحددين' : 'Change password — one password for all selected'}
            </p>
            <p className="text-muted text-xs mt-1.5 ms-6">
              {ar ? 'ستصبح كلمة مرور كل الطلبة المستهدفين هي هذه الكلمة — تناسب دفعة واحدة تعرف كلمتها (مثلاً أول الفصل)' : 'Every targeted student gets this exact password — ideal for a batch you will inform together'}
            </p>
          </button>

          {/* وضع 2: رست عشوائي لكل طالب */}
          <button
            type="button"
            onClick={() => setMode('random')}
            className={`w-full text-start p-4 rounded-2xl border-2 mb-5 transition-colors ${mode === 'random' ? 'border-pri bg-pri-50/50' : 'border-surface2 bg-white hover:border-pri-100'}`}
          >
            <p className="font-extrabold text-dark text-sm flex items-center gap-2">
              <i className={`fas ${mode === 'random' ? 'fa-circle-dot text-pri' : 'fa-circle text-surface2'}`} />
              {ar ? 'رست عشوائي آمن — كلمة مختلفة لكل طالب' : 'Secure random reset — different password per student'}
            </p>
            <p className="text-muted text-xs mt-1.5 ms-6">
              {ar ? 'كلمة آمنة من 8 خانات لكل طالب — تُعرض في جدول قابل للنسخ بعد التطبيق ثم لا تُعرض مرة أخرى' : 'An 8-character secure password per student — shown once in a copyable table after applying'}
            </p>
          </button>

          {/* v91 — الإجبار دائم في كل رست؛ مربع الاختيار يضيف سقف صلاحية اختيارياً */}
          <div className={`rounded-2xl border-2 mb-5 transition-colors ${temp ? 'border-em2 bg-em2-50/40' : 'border-surface2 bg-white'}`}>
            <button
              type="button"
              onClick={() => setTemp(!temp)}
              className="w-full text-start p-4"
              aria-pressed={temp}
            >
              <p className="font-extrabold text-dark text-sm flex items-center gap-2">
                <i className={`fas ${temp ? 'fa-square-check text-em2' : 'fa-regular fa-square text-muted'}`} />
                {ar ? 'فترة صلاحية للكلمة الافتراضية (اختياري)' : 'Validity period for the default password (optional)'}
              </p>
              <p className="text-muted text-xs mt-1.5 ms-6 leading-relaxed">
                {ar
                  ? 'كل كلمة رست تُجبَر تغييرها عند الدخول دائماً — تظهر للطالب شاشة تغيير إجبارية قبل المتابعة. تفعيل هذا الخيار يضيف سقف صلاحية: بعد انتهائه يُمنع الدخول بالكلمة حتى تعيّن الإدارة كلمة جديدة'
                  : 'Every reset password is always forced to be changed at login — a non-dismissable screen appears before continuing. Enabling this adds a deadline: after it ends, sign-in with it is blocked until the admin issues a new one'}
              </p>
            </button>
            {temp && (
              <div className="px-4 pb-4 ms-6">
                <label className="field-label">{ar ? 'فترة الصلاحية (أيام)' : 'Validity period (days)'}</label>
                <div className="flex gap-2 flex-wrap items-center">
                  {VALIDITY_PRESETS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDays(String(d))}
                      className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-colors ${String(d) === days ? 'bg-em2 text-white' : 'bg-surface2 text-dark2 hover:bg-surface2/70'}`}
                    >
                      {d}
                    </button>
                  ))}
                  <input
                    type="number"
                    min="1"
                    max="365"
                    value={days}
                    onChange={(e) => setDays(e.target.value)}
                    className="field-input !w-28 !py-1.5 text-xs font-mono"
                    dir="ltr"
                    placeholder="1-365"
                    aria-label={ar ? 'فترة صلاحية مخصصة بالأيام' : 'Custom validity in days'}
                  />
                </div>
                <p className="text-muted text-xs mt-2">
                  <i className="fas fa-circle-info text-acc me-1.5" />
                  {ar ? 'مثال: 7 أيام = يجب أن يغيّر الطالب الكلمة خلال أسبوع وإلا يُمنع من الدخول بها' : 'Example: 7 days = the student must change it within a week or sign-in is blocked'}
                </p>
              </div>
            )}
          </div>

          {/* حقول كلمة المرور — نمط fixed فقط */}
          {mode === 'fixed' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-5">
              <div className="field-group">
                <label className="field-label">{ar ? 'كلمة المرور الجديدة' : 'New password'}</label>
                <input
                  type="text"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="field-input font-mono"
                  dir="ltr"
                  placeholder="••••••"
                  autoComplete="off"
                />
              </div>
              <div className="field-group">
                <label className="field-label">{ar ? 'تأكيد كلمة المرور' : 'Confirm password'}</label>
                <input
                  type="text"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  className="field-input font-mono"
                  dir="ltr"
                  placeholder="••••••"
                  autoComplete="off"
                />
              </div>
            </div>
          )}

          {/* تنبيه عدم التراجع */}
          <div className="bg-acc-50/60 border border-acc-100 rounded-2xl p-3.5 mb-6">
            <p className="text-acc-dark text-xs font-bold leading-relaxed">
              <i className="fas fa-triangle-exclamation me-1.5" />
              {ar
                ? `سيتم تغيير كلمة المرور لـ ${count} طالباً فوراً ولا يمكن التراجع — وسيُجبَرون على تغييرها عند دخولهم القادم${temp ? ` مع سقف صلاحية ${daysValid() || days} يوم` : ''}. تأكد من النطاق قبل التطبيق — الصلاحيات يفرضها الخادم.`
                : `Passwords of ${count} students will change immediately and cannot be undone — they must change it at next login${temp ? ` with a ${daysValid() || days}-day deadline` : ''}. Verify the scope first — permissions are enforced by the server.`}
            </p>
          </div>

          <div className="flex gap-4">
            <button onClick={apply} className="btn btn-pri flex-1" disabled={count === 0}>
              <i className="fas fa-key" />{ar ? 'تطبيق الآن' : 'Apply now'}
            </button>
            <button onClick={close} className="btn btn-ghost flex-1">{t('cancel')}</button>
          </div>
        </>
      )}

      {/* ── الخطوة 2: مؤشر التقدم (دفعات 25/طلب أو طلب نطاق واحد) ── */}
      {step === 'progress' && (
        <div className="text-center py-10">
          <i className="fas fa-spinner fa-spin text-pri text-3xl mb-5" />
          <p className="font-extrabold text-dark text-lg mb-2">
            {ar ? 'جارٍ تحديث كلمات المرور…' : 'Updating passwords…'}
          </p>
          <p className="text-muted text-sm font-bold" dir="ltr">
            {isScoped ? '…' : `${progress.done} / ${progress.total}`}
          </p>
        </div>
      )}

      {/* ── الخطوة 3: النتيجة ── */}
      {step === 'result' && outcome && (
        <>
          <div className="text-center py-5">
            <div className="w-20 h-20 mx-auto mb-4 rounded-full bg-em2-50 flex items-center justify-center">
              <i className="fas fa-check text-em2 text-3xl" />
            </div>
            <p className="font-extrabold text-dark text-lg">
              {ar
                ? `تم تحديث كلمة المرور لـ ${outcome.changed} طالباً بنجاح`
                : `Password updated for ${outcome.changed} students`}
            </p>
            {outcome.changed > 0 && (
              <p className="text-dark2 text-sm font-bold mt-2">
                <i className="fas fa-user-lock text-em2 me-1.5" />
                {ar
                  ? (temp
                    ? `سيُجبر الطالب على تغيير الكلمة عند دخوله — وهي صالحة ${daysValid() || days} يوم وبعدها يُمنع الدخول بها`
                    : 'سيُجبر الطالب على تغيير الكلمة عند دخوله القادم (شاشة تغيير إجبارية)')
                  : (temp
                    ? `The student must change it at login — valid for ${daysValid() || days} days, then sign-in is blocked`
                    : 'The student must change it at next login (forced change screen)')}
              </p>
            )}
            {outcome.failed?.length > 0 && (
              <p className="text-rose2 text-sm font-bold mt-2">
                <i className="fas fa-circle-exclamation me-1.5" />
                {ar ? `${outcome.failed.length} لم تُحدَّث — السبب مذكور في القائمة أدناه` : `${outcome.failed.length} not updated — reason listed below`}
              </p>
            )}
          </div>

          {/* جدول الكلمات العشوائية — عرضها مرة واحدة */}
          {mode === 'random' && outcome.results?.length > 0 && (
            <>
              <div className="bg-rose2-50 border border-rose2-100 rounded-2xl p-3.5 mb-4">
                <p className="text-rose2 text-xs font-bold leading-relaxed">
                  <i className="fas fa-triangle-exclamation me-1.5" />
                  {ar
                    ? 'احفظ هذه الكلمات الآن — مُشوَّرة في قاعدة البيانات ولا يمكن استعادتها أو عرضها مرة أخرى.'
                    : 'Save these passwords now — they are stored hashed and cannot be retrieved or shown again.'}
                </p>
              </div>
              <div className="card-flat overflow-hidden mb-4">
                <div className="overflow-x-auto max-h-72">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>{ar ? 'الطالب' : 'Student'}</th>
                        <th>{ar ? 'اسم المستخدم' : 'Username'}</th>
                        <th>{ar ? 'كلمة المرور الجديدة' : 'New password'}</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {outcome.results.map((r) => (
                        <tr key={r.id}>
                          <td className="font-bold text-dark text-sm">{r.nameAr || '—'}</td>
                          <td className="text-muted text-sm font-mono" dir="ltr">@{r.username}</td>
                          <td className="font-mono font-extrabold text-pri text-sm" dir="ltr">{r.password}</td>
                          <td>
                            <button onClick={() => copyOne(r)} className="btn btn-ghost btn-sm whitespace-nowrap">
                              <i className="far fa-copy" />{ar ? 'نسخ' : 'Copy'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="flex justify-center mb-4">
                <button onClick={copyAll} className="btn btn-ghost btn-sm">
                  <i className="far fa-copy" />{ar ? 'نسخ الكل (جاهز للصق في أكسل)' : 'Copy all (paste-ready for Excel)'}
                </button>
              </div>
            </>
          )}

          {/* قائمة الفاشل بالأسباب */}
          {outcome.failed?.length > 0 && (
            <div className="card-flat overflow-hidden mb-5">
              <div className="overflow-x-auto max-h-40">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{ar ? 'الطالب' : 'Student'}</th>
                      <th>{ar ? 'السبب' : 'Reason'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outcome.failed.map((f) => (
                      <tr key={f.id}>
                        <td className="font-bold text-dark text-sm">{f.nameAr || f.username || f.id}</td>
                        <td className="text-muted text-xs">{f.error}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <button onClick={close} className="btn btn-pri w-full">
            <i className="fas fa-check" />{ar ? 'تم' : 'Done'}
          </button>
        </>
      )}
    </Modal>
  );
}
