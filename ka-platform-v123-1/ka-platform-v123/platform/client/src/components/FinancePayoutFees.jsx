/**
 * v115 — شاشة ضبط ومتابعة رسوم التحويل (الخيار ب):
 *  - ضبط: feeBearer (PLATFORM/TEACHER) + رسوم لكل قناة (ثابت/نسبة/بلا).
 *  - متابعة: دفعات الصرف مع تفصيل الرسوم والصافي لكل عنصر (تُحمّل عناصر الدفعة عند التوسيع).
 * تُركَّب في تبويب «رسوم التحويل» للمالك. الخصم الفعلي يحدث عند بناء الدفعة في الخلفي (computePayoutFee).
 */
import { useState, useEffect, useCallback, Fragment } from 'react';
import { apiErrorMessage } from '../lib/api';
import { financeApi } from '../lib/financeApi';
import { useToast } from '../contexts/ToastContext';

const CHANNELS = [
  { id: 'MOBILE_WALLET', ar: 'محفظة موبايل', en: 'Mobile Wallet' },
  { id: 'BANK_CARD', ar: 'بطاقة بنكية', en: 'Bank Card' },
  { id: 'INSTANT_BANK', ar: 'تحويل فوري', en: 'Instant Bank' },
  { id: 'EGYPT_POST', ar: 'البريد المصري', en: 'Egypt Post' },
];

const STATUS_LABEL = {
  DRAFT: { ar: 'مسودة', en: 'Draft' },
  APPROVED: { ar: 'معتمدة', en: 'Approved' },
  SUBMITTED: { ar: 'مُرسلة', en: 'Submitted' },
  COMPLETED: { ar: 'مكتملة', en: 'Completed' },
  PARTIALLY_FAILED: { ar: 'فشل جزئي', en: 'Partial' },
  CANCELLED: { ar: 'ملغاة', en: 'Cancelled' },
};

const channelAr = (id) => CHANNELS.find((c) => c.id === id)?.ar || id || '—';
const channelEn = (id) => CHANNELS.find((c) => c.id === id)?.en || id || '—';

export default function FinancePayoutFees({ lang = 'ar' }) {
  const toast = useToast();
  const T = (ar, en) => (lang === 'ar' ? ar : en);
  const inputCls = 'w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:border-pri focus:outline-none';
  const fmt = (n) => `${(Number(n) || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${T('ج.م', 'EGP')}`;

  const [feeBearer, setFeeBearer] = useState('PLATFORM');
  const [fees, setFees] = useState({}); // { CHANNEL: { type, value } }
  const [batches, setBatches] = useState([]);
  const [expanded, setExpanded] = useState(null);
  const [items, setItems] = useState({}); // { batchId: [items] }
  const [saving, setSaving] = useState(false);

  const loadSettings = useCallback(async () => {
    try {
      const { settings: s } = await financeApi.getSettings();
      setFeeBearer(s.feeBearer || 'PLATFORM');
      let parsed = {};
      try { parsed = s.payoutFees ? JSON.parse(s.payoutFees) : {}; } catch { parsed = {}; }
      const init = {};
      for (const ch of CHANNELS) init[ch.id] = parsed[ch.id] || { type: 'none', value: 0 };
      setFees(init);
    } catch (e) { toast.show(apiErrorMessage(e, T('تعذّر تحميل الإعدادات', 'Failed to load settings')), 'error'); }
  }, [toast, lang]);

  const loadBatches = useCallback(async () => {
    try {
      const { batches } = await financeApi.listPayouts();
      setBatches(batches || []);
    } catch (e) { toast.show(apiErrorMessage(e, T('تعذّر تحميل الدفعات', 'Failed to load payouts')), 'error'); }
  }, [toast, lang]);

  useEffect(() => { loadSettings(); loadBatches(); }, [loadSettings, loadBatches]);

  async function expand(id) {
    if (expanded === id) { setExpanded(null); return; }
    setExpanded(id);
    if (!items[id]) {
      try {
        const { batch } = await financeApi.getPayout(id);
        setItems((p) => ({ ...p, [id]: batch?.items || [] }));
      } catch (e) { toast.show(apiErrorMessage(e), 'error'); }
    }
  }

  function setFeeType(ch, type) { setFees((p) => ({ ...p, [ch]: { ...p[ch], type } })); }
  function setFeeValue(ch, value) { setFees((p) => ({ ...p, [ch]: { ...p[ch], value: Number(value) || 0 } })); }

  async function save() {
    setSaving(true);
    try {
      const map = {};
      for (const ch of CHANNELS) {
        const cfg = fees[ch.id];
        if (cfg && cfg.type !== 'none' && cfg.value > 0) map[ch.id] = { type: cfg.type, value: Number(cfg.value) };
      }
      await financeApi.updateSettings({ feeBearer, payoutFees: JSON.stringify(map) });
      toast.show(T('حُفظت إعدادات الرسوم', 'Fee settings saved'), 'success');
      await loadSettings();
    } catch (e) { toast.show(apiErrorMessage(e, T('فشل الحفظ', 'Save failed')), 'error'); }
    finally { setSaving(false); }
  }

  const sumFees = (b) => (items[b.id] || []).reduce((s, it) => s + (Number(it.fees) || 0), 0);
  const sumNet = (b) => (items[b.id] || []).reduce((s, it) => s + (Number(it.netToTeacher) || 0), 0);

  return (
    <div className="anim-fade space-y-6">
      {/* ── ضبط ── */}
      <div className="card-flat p-8 max-w-4xl mx-auto">
        <h3 className="text-lg font-extrabold text-dark mb-2 flex items-center gap-3">
          <span className="w-10 h-10 rounded-xl bg-acc-50 text-acc-dark flex items-center justify-center">
            <i className="fas fa-sliders-h" />
          </span>
          {T('ضبط رسوم التحويل', 'Transfer Fee Settings')}
        </h3>
        <p className="text-sm text-muted mb-6">
          {T(
            'من يتحمّل رسوم التحويل عند الصرف؟ وكم رسوم كل قناة؟ تُحسب عند بناء الدفعة وتُخصم من نصيب المدرس إن اخترت «المدرس».',
            'Who bears transfer fees at payout, and how much per channel? Fees are computed at batch build and deducted from the teacher when you pick "Teacher".',
          )}
        </p>

        {/* feeBearer */}
        <div className="mb-6">
          <label className="block text-xs font-bold text-dark2 mb-2">{T('مَن يتحمّل الرسوم؟', 'Who bears the fee?')}</label>
          <div className="grid grid-cols-2 gap-3 max-w-md">
            <button onClick={() => setFeeBearer('PLATFORM')}
              className={`p-3 rounded-xl border-2 text-right transition ${feeBearer === 'PLATFORM' ? 'border-pri bg-pri-50' : 'border-gray-200'}`}>
              <i className="fas fa-building text-pri mb-1" />
              <p className="font-bold text-dark text-sm">{T('المنصة', 'Platform')}</p>
              <p className="text-xs text-muted">{T('تتحمّلها المنصة، المدرس يستلم كامل المبلغ', 'Platform bears it; teacher receives full amount')}</p>
            </button>
            <button onClick={() => setFeeBearer('TEACHER')}
              className={`p-3 rounded-xl border-2 text-right transition ${feeBearer === 'TEACHER' ? 'border-pri bg-pri-50' : 'border-gray-200'}`}>
              <i className="fas fa-user text-pri mb-1" />
              <p className="font-bold text-dark text-sm">{T('المدرس', 'Teacher')}</p>
              <p className="text-xs text-muted">{T('تُخصم من نصيبه، يستلم المبلغ − الرسوم', 'Deducted from share; receives amount − fee')}</p>
            </button>
          </div>
        </div>

        {/* رسوم كل قناة */}
        <div className="bg-gray-50 rounded-xl p-4 mb-4">
          <div className="text-xs font-bold text-dark2 mb-3">{T('رسوم كل قناة', 'Per-channel fees')}</div>
          <div className="space-y-2">
            {CHANNELS.map((ch) => (
              <div key={ch.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                <div className="sm:col-span-4 text-sm font-bold text-dark">{T(ch.ar, ch.en)}</div>
                <div className="sm:col-span-4">
                  <select className={inputCls} value={fees[ch.id]?.type || 'none'} onChange={(e) => setFeeType(ch.id, e.target.value)}>
                    <option value="none">{T('بلا رسوم', 'No fee')}</option>
                    <option value="fixed">{T('مبلغ ثابت (ج.م)', 'Fixed (EGP)')}</option>
                    <option value="percentage">{T('نسبة (%)', 'Percentage (%)')}</option>
                  </select>
                </div>
                <div className="sm:col-span-4">
                  <input className={inputCls} type="number" placeholder="0" disabled={fees[ch.id]?.type === 'none'}
                    value={fees[ch.id]?.value || ''} onChange={(e) => setFeeValue(ch.id, e.target.value)} />
                </div>
              </div>
            ))}
          </div>
        </div>

        <button onClick={save} disabled={saving} className="btn btn-pri">
          <i className={saving ? 'fas fa-spinner fa-spin' : 'fas fa-save'} /> {T('حفظ الإعدادات', 'Save settings')}
        </button>
      </div>

      {/* ── متابعة ── */}
      <div className="card-flat p-8 max-w-4xl mx-auto">
        <h3 className="text-lg font-extrabold text-dark mb-2 flex items-center gap-3">
          <span className="w-10 h-10 rounded-xl bg-acc-50 text-acc-dark flex items-center justify-center">
            <i className="fas fa-list-alt" />
          </span>
          {T('متابعة الدفعات والرسوم', 'Payouts & Fees Monitoring')}
        </h3>
        <p className="text-sm text-muted mb-6">
          {T(
            'دفعات الصرف مع تفصيل الرسوم والصافي لكل عنصر. انقر دفعة لعرض عناصرها.',
            'Payout batches with per-item fee and net breakdown. Click a batch to expand its items.',
          )}
        </p>

        {batches.length === 0 ? (
          <div className="text-center text-muted py-8">{T('لا دفعات بعد.', 'No payouts yet.')}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" style={{ minWidth: 560 }}>
              <thead>
                <tr className="text-xs text-muted border-b">
                  <th className="text-right py-2 px-2 font-bold">{T('الدفعة', 'Batch')}</th>
                  <th className="text-right py-2 px-2 font-bold">{T('التاريخ', 'Date')}</th>
                  <th className="text-right py-2 px-2 font-bold">{T('العناصر', 'Items')}</th>
                  <th className="text-right py-2 px-2 font-bold">{T('الإجمالي', 'Total')}</th>
                  <th className="text-right py-2 px-2 font-bold">{T('الرسوم', 'Fees')}</th>
                  <th className="text-right py-2 px-2 font-bold">{T('الصافي', 'Net')}</th>
                  <th className="text-right py-2 px-2 font-bold">{T('الحالة', 'Status')}</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <Fragment key={b.id}>
                    <tr className="border-b cursor-pointer hover:bg-gray-50" onClick={() => expand(b.id)}>
                      <td className="py-2 px-2 font-bold text-pri">
                        <i className={`fas fa-${expanded === b.id ? 'minus' : 'plus'}-square text-xs`} /> {b.batchNumber}
                      </td>
                      <td className="py-2 px-2 text-muted">{new Date(b.createdAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en')}</td>
                      <td className="py-2 px-2">{b.itemCount}</td>
                      <td className="py-2 px-2 font-bold">{fmt(b.totalAmount)}</td>
                      <td className="py-2 px-2 text-rose2 font-bold">{items[b.id] ? fmt(sumFees(b)) : '—'}</td>
                      <td className="py-2 px-2 font-bold">{items[b.id] ? fmt(sumNet(b)) : '—'}</td>
                      <td className="py-2 px-2">{T(STATUS_LABEL[b.status]?.ar || b.status, STATUS_LABEL[b.status]?.en || b.status)}</td>
                    </tr>
                    {expanded === b.id && items[b.id] && (
                      <tr>
                        <td colSpan={7} className="bg-gray-50 px-4 py-3">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="text-muted">
                                <th className="text-right py-1 px-2">{T('المدرس', 'Teacher')}</th>
                                <th className="text-right py-1 px-2">{T('القناة', 'Channel')}</th>
                                <th className="text-right py-1 px-2">{T('المبلغ', 'Amount')}</th>
                                <th className="text-right py-1 px-2">{T('الرسوم', 'Fee')}</th>
                                <th className="text-right py-1 px-2">{T('على عاتق', 'Bearer')}</th>
                                <th className="text-right py-1 px-2">{T('الصافي', 'Net')}</th>
                                <th className="text-right py-1 px-2">{T('الحالة', 'Status')}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {items[b.id].map((it) => (
                                <tr key={it.id} className="border-b">
                                  <td className="py-1 px-2">{it.teacher?.nameAr || it.teacher?.username || it.teacherId}</td>
                                  <td className="py-1 px-2">{T(channelAr(it.channel), channelEn(it.channel))}</td>
                                  <td className="py-1 px-2 font-bold">{fmt(it.amount)}</td>
                                  <td className="py-1 px-2 text-rose2">{fmt(it.fees)}</td>
                                  <td className="py-1 px-2">{it.feeBearer === 'TEACHER' ? T('المدرس', 'Teacher') : T('المنصة', 'Platform')}</td>
                                  <td className="py-1 px-2 font-bold">{fmt(it.netToTeacher)}</td>
                                  <td className="py-1 px-2">{T(STATUS_LABEL[it.status]?.ar || it.status, STATUS_LABEL[it.status]?.en || it.status)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
