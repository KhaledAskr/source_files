/**
 * v115 — معاينة حسابية لتقسيم مبلغ دفعة (منصة/أدمن/مدرس) وفق الإعدادات العامة + القواعد التفصيلية.
 * تستدعي /finance/commission-preview التي تشغّل solveCommissionForCourse نفسها المستخدمة عند الدفع الحقيقي
 * → تطابق تام مع الواقع (أولوية القواعد + الأرضية/السقف + نصيب الأدمن).
 * تُركَّب في تبويب «العمولة» للمالك.
 */
import { useState, useEffect, useCallback } from 'react';
import { apiErrorMessage } from '../lib/api';
import { financeApi } from '../lib/financeApi';
import { useToast } from '../contexts/ToastContext';

const COLORS = { owner: '#0F2027', admin: '#E67E22', teacher: '#16A085' };

export default function FinanceCommissionPreview({ lang = 'ar', courses = [] }) {
  const toast = useToast();
  const [amount, setAmount] = useState('');
  const [courseId, setCourseId] = useState('');
  // v121.2 — اختيار أدمن بعينه: تُحسب حصته بنسبته المضبوطة من شاشة «ماليتي»
  const [adminId, setAdminId] = useState('');
  const [admins, setAdmins] = useState([]);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);

  const T = (ar, en) => (lang === 'ar' ? ar : en);
  const inputCls = 'w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:border-pri focus:outline-none';
  const courseLabel = (c) => c?.title?.[lang] || c?.title?.ar || c?.title?.en || c?.id || '—';
  const fmt = (n) => `${(Number(n) || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${T('ج.م', 'EGP')}`;

  const sourceLabel = (s) => ({
    course_rule: T('قاعدة المقرر', 'Course rule'),
    teacher_rule: T('قاعدة المدرس', 'Teacher rule'),
    all_rule: T('القاعدة العامة (كل المقررات)', 'All-courses rule'),
    global: T('الإعداد العام', 'Global setting'),
  }[s] || s);

  // v121.2 — قائمة الأدمن ونسبهم (حصة الأدمن تُحسب بنسبته من شاشة «مالياتي»)
  const loadAdmins = useCallback(async () => {
    try {
      const r = await financeApi.listAdmins();
      setAdmins(Array.isArray(r?.rows) ? r.rows : []);
    } catch { /* غير متاح → يبقى الاختيار تلقائياً من المقرر */ }
  }, []);

  useEffect(() => { loadAdmins(); }, [loadAdmins]);

  async function calc() {
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) return toast.show(T('أدخل مبلغًا صحيحًا', 'Enter a valid amount'), 'error');
    setLoading(true); setPreview(null);
    try {
      const { preview } = await financeApi.commissionPreview({
        amount: amt,
        courseId: courseId || undefined,
        adminId: adminId || undefined,
      });
      setPreview(preview);
    } catch (e) { toast.show(apiErrorMessage(e, T('تعذّر الحساب', 'Calculation failed')), 'error'); }
    finally { setLoading(false); }
  }

  const amt = preview?.amount || 0;
  const pct = (v) => (amt > 0 ? Math.max(0, Math.min(100, (v / amt) * 100)) : 0);

  return (
    <div className="card-flat p-8">
      <h3 className="text-lg font-extrabold text-dark mb-2 flex items-center gap-3">
        <span className="w-10 h-10 rounded-xl bg-acc-50 text-acc-dark flex items-center justify-center">
          <i className="fas fa-calculator" />
        </span>
        {T('معاينة حسابية للتقسيم', 'Commission Split Preview')}
      </h3>
      <p className="text-sm text-muted mb-6">
        {T(
          'أدخل مبلغ دفعة ومقررًا لرؤية تقسيمها الفوري وفق كل القواعد المفعّلة (منصة/أدمن/مدرس). واختر أدمنًا لتُحسب حصته بنسبته المضبوطة من شاشة «ماليتي» الخاصة به.',
          'Enter a payment amount and a course to see the live split across all active rules (platform/admin/teacher). Pick an admin to compute their share using the rate set in their own finance screen.',
        )}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <div>
          <label className="block text-xs font-bold text-dark2 mb-1">{T('المبلغ (ج.م)', 'Amount (EGP)')}</label>
          <input className={inputCls} type="number" placeholder="1000" value={amount}
            onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div>
          <label className="block text-xs font-bold text-dark2 mb-1">{T('المقرر (اختياري)', 'Course (optional)')}</label>
          <select className={inputCls} value={courseId} onChange={(e) => setCourseId(e.target.value)}>
            <option value="">{T('— الإعداد العام فقط —', '— Global only —')}</option>
            {courses.map((c) => <option key={c.id} value={c.id}>{courseLabel(c)}</option>)}
          </select>
        </div>
        {/* v121.2 — الأدمن: تُحسب حصته بنسبته المضبوطة من شاشة «مالياتي» الخاصة به */}
        <div>
          <label className="block text-xs font-bold text-dark2 mb-1">{T('الأدمن (اختياري)', 'Admin (optional)')}</label>
          <select className={inputCls} value={adminId} onChange={(e) => setAdminId(e.target.value)}>
            <option value="">{T('— تلقائي من المقرر —', '— Auto from course —')}</option>
            {admins.map((a) => (
              <option key={a.id} value={a.id}>
                {(a.nameAr || a.username) + ' — ' + (Number(a.adminSharePercent) || 0) + '%'}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-end">
          <button onClick={calc} disabled={loading} className="btn btn-pri w-full">
            <i className={loading ? 'fas fa-spinner fa-spin' : 'fas fa-calculator'} /> {T('احسب التقسيم', 'Calculate')}
          </button>
        </div>
      </div>

      {preview && (
        <div className="space-y-4">
          {/* شريط التقسيم */}
          <div className="flex h-8 rounded-lg overflow-hidden border border-gray-200">
            <div style={{ width: `${pct(preview.ownerShare)}%`, background: COLORS.owner }} title={T('المنصة', 'Platform')} />
            <div style={{ width: `${pct(preview.adminCommission)}%`, background: COLORS.admin }} title={T('الأدمن', 'Admin')} />
            <div style={{ width: `${pct(preview.teacherShare)}%`, background: COLORS.teacher }} title={T('المدرس', 'Teacher')} />
          </div>
          <div className="flex gap-4 text-xs text-muted">
            <span><i className="fas fa-square" style={{ color: COLORS.owner }} /> {T('المنصة', 'Platform')}</span>
            <span><i className="fas fa-square" style={{ color: COLORS.admin }} /> {T('الأدمن', 'Admin')}</span>
            <span><i className="fas fa-square" style={{ color: COLORS.teacher }} /> {T('المدرس', 'Teacher')}</span>
          </div>

          {/* بطاقات التقسيم */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl p-4" style={{ background: '#F0F4F8', borderRight: `4px solid ${COLORS.owner}` }}>
              <div className="text-xs text-muted font-bold mb-1">{T('منصة (العمولة)', 'Platform (Commission)')}</div>
              <div className="text-xl font-extrabold text-dark">{fmt(preview.ownerShare)}</div>
              <div className="text-xs text-muted mt-1">
                {preview.commissionType === 'percentage'
                  ? `${preview.commissionRate}% · ${sourceLabel(preview.source)}`
                  : `${T('ثابت', 'Fixed')} ${fmt(preview.commissionRate)} · ${sourceLabel(preview.source)}`}
              </div>
            </div>
            <div className="rounded-xl p-4" style={{ background: '#FDF3E7', borderRight: `4px solid ${COLORS.admin}` }}>
              <div className="text-xs text-muted font-bold mb-1">{T('الأدمن', 'Admin')}</div>
              <div className="text-xl font-extrabold text-dark">{fmt(preview.adminCommission)}</div>
              <div className="text-xs text-muted mt-1">
                {preview.adminCommission > 0
                  ? `${preview.adminName || T('أدمن', 'Admin')} · ${preview.adminSharePercent}%`
                  : T('لا نصيب أدمن', 'No admin share')}
              </div>
            </div>
            <div className="rounded-xl p-4" style={{ background: '#E8F5F1', borderRight: `4px solid ${COLORS.teacher}` }}>
              <div className="text-xs text-muted font-bold mb-1">{T('المدرس (الصافي)', 'Teacher (Net)')}</div>
              <div className="text-xl font-extrabold text-dark">{fmt(preview.teacherShare)}</div>
              <div className="text-xs text-muted mt-1">{T('صافي ما يُضاف لمحفظته', 'Net credited to wallet')}</div>
            </div>
          </div>

          {/* تحقّق المجموع */}
          <div className="bg-pri-50 rounded-xl p-3 text-xs text-pri-dark flex items-center justify-between">
            <span><i className="fas fa-info-circle mr-1" />{T('تحقّق: المجموع', 'Check: total')}</span>
            <span className="font-bold">
              {fmt(Number(preview.ownerShare) + Number(preview.adminCommission) + Number(preview.teacherShare))}
              {' / '}{fmt(preview.amount)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
