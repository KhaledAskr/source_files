/**
 * v106/v114 — قواعد العمولة التفصيلية (المالك): قاعدة لكل مقرر أو لكل مدرس، فوق الإعداد العام.
 * أولوية الحسم: مقرر ← مدرس ← عامة (كل المقررات، v122.4) ← عام؛ أول قاعدة مطابقة تحسم. تُركَّب داخل تبويب «العمولة».
 * v114: أُعيدت كتابتها بنمط لوحة التحكم (Tailwind) + ثنائية اللغة + قوائم منسدلة للمقرر/المدرس
 *       (بدل لصق المعرّفات) لتندمج في شاشة العمولة الموحدة مع النسبة العامة.
 * v122.4: نطاق جديد ALL — «قاعدة عامة لكل المقررات» بلا هدف؛ قاعدة المقرر أو المدرس
 *       تسبقها دائمًا، فلا تطبق العامة على مقرر له قاعدة خاصة (طلب المالك).
 * v122.7: تفعيل/إلغاء القواعد من الجدول صار عبر «حفظ التغييرات» الصريح (طلب المالك —
 *       نفس نمط باقي أقسام الصفحة): التعديل يتراكم محليًا مع تلوين الصف، وزر واحد
 *       يحفظ الكل دفعة واحدة، وأي فشل تحميل/حفظ يظهر في شريط خطأ ثابت لا توست يتلاشى.
 */
import { useState, useEffect, useCallback } from 'react';
import { apiErrorMessage } from '../lib/api';
import { financeApi } from '../lib/financeApi';
import { useToast } from '../contexts/ToastContext';

export default function FinanceCommissionRules({ lang = 'ar', courses = [], teachers = [] }) {
  const toast = useToast();
  const [rules, setRules] = useState([]);
  // v122.7 — تفعيل/إلغاء مجمع بزر صريح: ruleId ← القيمة الجديدة المطلوبة
  const [pending, setPending] = useState({});
  const [saving, setSaving] = useState(false);
  // v122.7 — أخطاء ثابتة داخل البطاقة (كانت توستات تتلاشى فتضيع الرسالة)
  const [loadErr, setLoadErr] = useState('');
  const [saveErr, setSaveErr] = useState('');
  const [form, setForm] = useState({
    scope: 'COURSE', courseId: '', teacherId: '',
    type: 'percentage', value: '', minCommission: '', maxCommission: '', enabled: true,
  });

  const T = (ar, en) => (lang === 'ar' ? ar : en);
  const courseLabel = (c) => c?.title?.[lang] || c?.title?.ar || c?.title?.en || c?.id || '—';
  const teacherLabel = (tc) => tc?.nameAr || tc?.nameEn || tc?.username || tc?.id || '—';
  const inputCls = 'w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:border-pri focus:outline-none';

  const load = useCallback(async () => {
    try {
      const { rules } = await financeApi.listRules();
      setRules(rules);
      setLoadErr('');
    } catch (e) {
      const msg = apiErrorMessage(e, T('تعذّر تحميل القواعد', 'Failed to load rules'));
      setLoadErr(msg);
      toast.show(msg, 'error');
    }
  }, [toast, lang]);

  useEffect(() => { load(); }, [load]);

  async function create() {
    if ((form.scope === 'COURSE' && !form.courseId) || (form.scope === 'TEACHER' && !form.teacherId)) {
      return toast.show(T('اختر المقرر أو المدرس', 'Select a course or teacher'), 'error');
    }
    const data = {
      scope: form.scope,
      type: form.type,
      value: Number(form.value) || 0,
      minCommission: Number(form.minCommission) || 0,
      maxCommission: Number(form.maxCommission) || 0,
      enabled: form.enabled,
    };
    if (form.scope === 'COURSE') data.courseId = form.courseId;
    else if (form.scope === 'TEACHER') data.teacherId = form.teacherId;
    // scope ALL → بلا هدف: تُرسل بلا courseId/teacherId
    try {
      await financeApi.createRule(data);
      toast.show(T('أُنشئت القاعدة', 'Rule created'), 'success');
      setForm({ ...form, courseId: '', teacherId: '', value: '', minCommission: '', maxCommission: '' });
      load();
    } catch (e) {
      toast.show(apiErrorMessage(e, T('فشل إنشاء القاعدة', 'Create failed')), 'error');
    }
  }

  // v122.7 — قيمة «مفعّلة» المعروضة: التراكمي المحلي إن وجد وإلا قيمة الخادم
  const enabledOf = (r) => (pending[r.id] !== undefined ? pending[r.id] : !!r.enabled);
  const pendingCount = Object.keys(pending).length;

  function toggle(rule) {
    setSaveErr('');
    setPending({ ...pending, [rule.id]: !enabledOf(rule) });
  }

  async function discardPending() {
    setPending({});
    setSaveErr('');
  }

  // v122.7 — زر «حفظ التغييرات»: يرسل كل التفعيل/الإلغاء المتراكم دفعة واحدة
  async function saveToggles() {
    const ids = Object.keys(pending);
    if (ids.length === 0) return;
    setSaving(true);
    setSaveErr('');
    try {
      await Promise.all(ids.map((id) => financeApi.updateRule(id, { enabled: pending[id] })));
      setPending({});
      toast.show(T('تم حفظ التغييرات بنجاح', 'Changes saved successfully'), 'success');
      load();
    } catch (e) {
      const msg = apiErrorMessage(e, T('فشل حفظ التغييرات', 'Failed to save changes'));
      // التراكمي يبقى كما هو ليتمكن المالك من إعادة المحاولة بعد معالجة السبب
      setSaveErr(`${msg} — ${T('تأكد من تحديث خادم المنصة لآخر إصدار ثم أعد المحاولة.', 'make sure the platform server is updated to the latest release, then retry.')}`);
      toast.show(msg, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function remove(id) {
    if (!confirm(T('حذف القاعدة؟', 'Delete this rule?'))) return;
    try {
      await financeApi.deleteRule(id);
      // v122.7 — تنظيف التراكمي المحلي للقاعدة المحذوفة إن وُجد
      setPending((p) => { if (!p[id]) return p; const { [id]: _, ...rest } = p; return rest; });
      toast.show(T('حُذفت القاعدة', 'Deleted'), 'success');
      load();
    } catch (e) { toast.show(apiErrorMessage(e), 'error'); }
  }

  return (
    <div className="card-flat p-8">
      <h3 className="text-lg font-extrabold text-dark mb-2 flex items-center gap-3">
        <span className="w-10 h-10 rounded-xl bg-acc-50 text-acc-dark flex items-center justify-center">
          <i className="fas fa-layer-group" />
        </span>
        {T('قواعد العمولة التفصيلية', 'Detailed Commission Rules')}
      </h3>
      <p className="text-sm text-muted mb-6">
        {T(
          'خصّص نسبة لكل مقرر أو لكل مدرس، أو ضع قاعدة عامة تُطبَّق على كل المقررات مرة واحدة. ترتيب الحسم: مقرر ← مدرس ← قاعدة كل المقررات ← الإعداد العام؛ أول قاعدة مطابقة تحسم — فالمقرر الذي له قاعدة خاصة لا تطبق عليه العامة.',
          'Override per course or per teacher, or set one general rule applied to ALL courses at once. Priority: course → teacher → all-courses rule → general setting; first match wins — a course with its own rule never falls back to the general one.',
        )}
      </p>

      {/* نموذج الإنشاء */}
      <div className="bg-gray-50 rounded-xl p-4 mb-6">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-bold text-dark2 mb-1">{T('النطاق', 'Scope')}</label>
            <select
              className={inputCls}
              value={form.scope}
              onChange={(e) => setForm({ ...form, scope: e.target.value, courseId: '', teacherId: '' })}
            >
              <option value="COURSE">{T('قاعدة لمقرر', 'Per course')}</option>
              <option value="TEACHER">{T('قاعدة لمدرس', 'Per teacher')}</option>
              <option value="ALL">{T('قاعدة عامة لكل المقررات', 'General rule — all courses')}</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-dark2 mb-1">{T('الهدف', 'Target')}</label>
            {form.scope === 'ALL' ? (
              <div className={`${inputCls} bg-gray-100 text-muted flex items-center gap-2`}>
                <i className="fas fa-globe" />
                <span>{T('تُطبَّق على كل المقررات', 'Applies to every course')}</span>
              </div>
            ) : form.scope === 'COURSE' ? (
              courses.length > 0 ? (
                <select className={inputCls} value={form.courseId}
                  onChange={(e) => setForm({ ...form, courseId: e.target.value })}>
                  <option value="">{T('— اختر المقرر —', '— Select course —')}</option>
                  {courses.map((c) => <option key={c.id} value={c.id}>{courseLabel(c)}</option>)}
                </select>
              ) : (
                <input className={inputCls} placeholder={T('معرّف المقرر', 'Course ID')} value={form.courseId}
                  onChange={(e) => setForm({ ...form, courseId: e.target.value })} />
              )
            ) : (
              teachers.length > 0 ? (
                <select className={inputCls} value={form.teacherId}
                  onChange={(e) => setForm({ ...form, teacherId: e.target.value })}>
                  <option value="">{T('— اختر المدرس —', '— Select teacher —')}</option>
                  {teachers.map((tc) => <option key={tc.id} value={tc.id}>{teacherLabel(tc)}</option>)}
                </select>
              ) : (
                <input className={inputCls} placeholder={T('معرّف المدرس', 'Teacher ID')} value={form.teacherId}
                  onChange={(e) => setForm({ ...form, teacherId: e.target.value })} />
              )
            )}
          </div>

          <div>
            <label className="block text-xs font-bold text-dark2 mb-1">{T('النوع', 'Type')}</label>
            <select className={inputCls} value={form.type}
              onChange={(e) => setForm({ ...form, type: e.target.value })}>
              <option value="percentage">{T('نسبة %', 'Percentage %')}</option>
              <option value="fixed">{T('مبلغ ثابت ج.م', 'Fixed EGP')}</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-dark2 mb-1">{T('القيمة', 'Value')}</label>
            <input className={inputCls} type="number" placeholder="0" value={form.value}
              onChange={(e) => setForm({ ...form, value: e.target.value })} />
          </div>

          {form.type === 'percentage' && (
            <>
              <div>
                <label className="block text-xs font-bold text-dark2 mb-1">{T('حد أدنى', 'Minimum')}</label>
                <input className={inputCls} type="number" placeholder="0" value={form.minCommission}
                  onChange={(e) => setForm({ ...form, minCommission: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs font-bold text-dark2 mb-1">{T('حد أقصى (0=بدون)', 'Maximum (0=none)')}</label>
                <input className={inputCls} type="number" placeholder="0" value={form.maxCommission}
                  onChange={(e) => setForm({ ...form, maxCommission: e.target.value })} />
              </div>
            </>
          )}
        </div>

        <div className="flex items-center gap-4 mt-4">
          <label className="flex items-center gap-2 text-sm font-bold text-dark2 cursor-pointer">
            <input type="checkbox" checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
            {T('مفعّلة', 'Enabled')}
          </label>
          <button onClick={create} className="btn btn-pri">
            <i className="fas fa-plus" /> {T('إضافة القاعدة', 'Add rule')}
          </button>
        </div>
      </div>

      {/* جدول القواعد */}
      {/* v122.7 — فشل التحميل يظهر شريطًا ثابتًا: جدول فارغ + خطأ صامت كان يوحي أن القواعد فُقدت */}
      {loadErr && (
        <div className="bg-rose2-50 border border-rose2/30 rounded-xl p-3 mb-4 text-xs text-rose2-dark font-bold">
          <i className="fas fa-triangle-exclamation me-1" />
          {loadErr} — {T('تأكد من تحديث خادم المنصة لآخر إصدار ثم أعد فتح الصفحة.', 'make sure the platform server is updated to the latest release, then reopen this page.')}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm" style={{ minWidth: 540 }}>
          <thead>
            <tr className="text-xs text-muted border-b">
              <th className="text-right py-2 px-2 font-bold">{T('النطاق', 'Scope')}</th>
              <th className="text-right py-2 px-2 font-bold">{T('الهدف', 'Target')}</th>
              <th className="text-right py-2 px-2 font-bold">{T('النوع', 'Type')}</th>
              <th className="text-right py-2 px-2 font-bold">{T('القيمة', 'Value')}</th>
              <th className="text-right py-2 px-2 font-bold">{T('مفعّلة', 'Enabled')}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rules.length === 0 && (
              <tr>
                <td colSpan={6} className="text-center text-muted py-6">
                  {T('لا قواعد بعد — بدونها يُطبَّق الإعداد العام للعمولة.', 'No rules yet — the general rate applies.')}
                </td>
              </tr>
            )}
            {rules.map((r) => {
              const target = r.scope === 'COURSE'
                ? (r.course?.titleAr || r.course?.titleEn || r.courseId)
                : r.scope === 'TEACHER'
                  ? (r.teacher?.nameAr || r.teacher?.nameEn || r.teacher?.username || r.teacherId)
                  : T('كل المقررات', 'All courses');
              const changed = pending[r.id] !== undefined;
              return (
                <tr key={r.id} className={`border-b ${changed ? 'bg-amber-50' : ''}`}>
                  <td className="py-2 px-2">{r.scope === 'COURSE' ? T('مقرر', 'Course') : r.scope === 'TEACHER' ? T('مدرس', 'Teacher') : T('عامة', 'General')}</td>
                  <td className="py-2 px-2 truncate max-w-[220px]">{target || '—'}</td>
                  <td className="py-2 px-2">{r.type === 'percentage' ? T('نسبة', 'Pct') : T('ثابت', 'Fixed')}</td>
                  <td className="py-2 px-2 font-bold">{r.value}{r.type === 'percentage' ? ' %' : ' ج.م'}</td>
                  <td className="py-2 px-2">
                    <input type="checkbox" checked={enabledOf(r)} onChange={() => toggle(r)} />
                  </td>
                  <td className="py-2 px-2 text-left">
                    <button className="text-rose2 hover:underline text-xs" onClick={() => remove(r.id)}>
                      <i className="fas fa-trash" /> {T('حذف', 'Delete')}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* v122.7 — شريط «حفظ التغييرات» الصريح (نفس نمط باقي أقسام الصفحة) */}
      {pendingCount > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 mt-4 flex flex-wrap items-center gap-3">
          <p className="text-xs font-bold text-amber-800 flex-1 min-w-[200px]">
            <i className="fas fa-pen-to-square me-1" />
            {T(`لديك ${pendingCount} ${pendingCount === 1 ? 'تغيير' : 'تغييرات'} في تفعيل/إلغاء القواعد لم تُحفظ بعد.`, `You have ${pendingCount} unsaved rule enable/disable change${pendingCount === 1 ? '' : 's'}.`)}
          </p>
          <button onClick={saveToggles} disabled={saving} className="btn btn-pri btn-sm">
            {saving ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-floppy-disk" />}
            {T('حفظ التغييرات', 'Save changes')}
          </button>
          <button onClick={discardPending} disabled={saving} className="btn btn-ghost btn-sm">
            {T('تراجع', 'Discard')}
          </button>
        </div>
      )}
      {saveErr && (
        <div className="bg-rose2-50 border border-rose2/30 rounded-xl p-3 mt-3 text-xs text-rose2-dark font-bold">
          <i className="fas fa-triangle-exclamation me-1" />
          {saveErr}
        </div>
      )}

      <div className="bg-pri-50 rounded-xl p-3 mt-4 text-xs text-pri-dark">
        <i className="fas fa-info-circle mr-1" />
        {T(
          'النسبة تُلتقط لحظة الدفع على سجلّه فلا تتأثر العمليات السابقة بأي تعديل لاحق. القاعدة العامة (كل المقررات) تُطبَّق على مدفوعات المقررات فقط؛ وما دون ذلك يبقى على الإعداد العام.',
          'The rate is snapshotted at payment time, so later edits never affect past transactions. The all-courses rule applies to course payments only; anything else keeps the general setting.',
        )}
      </div>
    </div>
  );
}
