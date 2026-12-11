/**
 * v108 — شاشة مالية الأدمن (نفسه)
 * ============================================================
 * يتحكّم الأدمن في نسبته من المدفوعات (مستقلة عن نسبة المنصة)، ويرى محفظته
 * (المتاح/المعلّق/الإجمالي/المدفوع) وكشف حسابه، ويطلب صرفًا من المستحق له.
 * تركّب في AdminDashboard للجميع: <FinanceAdmin /> (تبويب «ماليتي»).
 */
import { useState, useEffect, useCallback } from 'react';
import { apiErrorMessage } from '../lib/api';
import { financeApi, fmtMoney } from '../lib/financeApi';
import { useToast } from '../contexts/ToastContext';

const S = {
  wrap: { padding: '16px', direction: 'rtl', fontFamily: 'Tajawal, Arial, sans-serif' },
  card: { background: '#fff', border: '1px solid #eee', borderRadius: 10, padding: 16, marginBottom: 12 },
  h2: { color: '#0F2027', margin: '0 0 12px', fontSize: 20 },
  h3: { color: '#0F2027', margin: '0 0 10px', fontSize: 16 },
  badge: { display: 'inline-block', padding: '4px 10px', borderRadius: 12, fontSize: 13, background: '#EFEAE0', color: '#0F2027', marginInlineEnd: 8 },
  input: { padding: '8px 10px', border: '1px solid #ddd', borderRadius: 6, fontSize: 14 },
  btn: { padding: '8px 14px', borderRadius: 6, border: 'none', background: '#0F2027', color: '#fff', cursor: 'pointer', fontSize: 14 },
  btnGhost: { padding: '6px 12px', borderRadius: 6, border: '1px solid #ddd', background: '#fff', cursor: 'pointer', fontSize: 13 },
  entry: { display: 'grid', gridTemplateColumns: '160px 1fr 1fr 120px', gap: 8, padding: '6px 4px', borderBottom: '1px solid #f7f7f7', fontSize: 13 },
  th: { color: '#5B6B7D', fontSize: 12, fontWeight: 700 },
};

const TYPE_LABEL = { ADMIN_SALE_CREDIT: 'حصة من دفعة', PAYOUT_DEBIT: 'تحويل صادر', PAYOUT_REVERSAL: 'إرجاع تحويل', ADJUSTMENT: 'تصحيح يدوي' };
const STATUS_LABEL = { pending: 'معلّق', approved: 'معتمد', rejected: 'مرفوض', paid: 'مدفوع' };
const STATUS_COLOR = { pending: '#C9A84C', approved: '#1e8449', rejected: '#c0392b', paid: '#0F2027' };

export default function FinanceAdmin() {
  const toast = useToast();
  const [me, setMe] = useState(null);
  const [share, setShare] = useState('');
  const [stmt, setStmt] = useState({ rows: [], total: 0, page: 1 });
  const [reqs, setReqs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [payout, setPayout] = useState({ amount: '', channel: 'bank', note: '' });
  const [reqBusy, setReqBusy] = useState(false);
  // v108.2 — بوّابات الدفع (تظهر فقط إن سمح المالك: me.canManageGateways)
  const [gateways, setGateways] = useState([]);
  const [gwForms, setGwForms] = useState({});
  const [gwBusy, setGwBusy] = useState({});
  // v111/v112 — إعدادات الدفع العامة (محفظة مباشرة + كود الدفع + سياسة المحفظة فقط) — للمالك/الأدمن
  const [paySettings, setPaySettings] = useState(null);
  const [psBusy, setPsBusy] = useState(false);
  // v112 — دفعات المحفظة المباشرة المعلّقة (تأكيد يدوي من المالك/الأدمن)
  const [walletPending, setWalletPending] = useState([]);
  const [wpBusy, setWpBusy] = useState({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // v108.1 — استدعاء واحد بدل ثلاثة متوازية: يحمي تجمّع اتصالات قاعدة البيانات.
      const m = await financeApi.adminMe();
      setMe(m);
      setShare(String(m.adminSharePercent ?? 0));
      setStmt({
        rows: Array.isArray(m.statement?.rows) ? m.statement.rows : [],
        total: Number(m.statement?.total) || 0,
        page: 1,
      });
      setReqs(Array.isArray(m.payoutRequests) ? m.payoutRequests : []);
    } catch (e) { toast.show(apiErrorMessage(e, 'تعذّر تحميل بياناتك المالية'), 'error'); }
    setLoading(false);
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  async function saveShare() {
    const pct = Number(share);
    if (Number.isNaN(pct) || pct < 0 || pct > 100) {
      return toast.show('النسبة يجب أن تكون بين 0 و100', 'error');
    }
    setSaving(true);
    try {
      const r = await financeApi.adminSetShare(pct);
      setMe({ ...me, adminSharePercent: r.adminSharePercent });
      toast.show(`تم ضبط نسبتك على ${r.adminSharePercent}%`, 'success');
    } catch (e) { toast.show(apiErrorMessage(e, 'فشل حفظ النسبة'), 'error'); }
    setSaving(false);
  }

  async function submitPayout() {
    const amount = Number(payout.amount);
    if (!amount || amount <= 0) return toast.show('أدخل مبلغًا صحيحًا', 'error');
    setReqBusy(true);
    try {
      await financeApi.adminRequestPayout({
        amount,
        channel: payout.channel,
        note: payout.note,
      });
      toast.show('تم إنشاء طلب الصرف', 'success');
      setPayout({ amount: '', channel: 'bank', note: '' });
      const r = await financeApi.adminPayoutRequests();
      setReqs(Array.isArray(r?.rows) ? r.rows : []);
      const m = await financeApi.adminMe();
      setMe(m);
    } catch (e) { toast.show(apiErrorMessage(e, 'فشل إنشاء طلب الصرف'), 'error'); }
    setReqBusy(false);
  }

  // v108.2 — تحميل بوّابات الأدمن (فقط إن سمح المالك)
  const loadGateways = useCallback(async () => {
    try {
      // v121.1 — إصلاح «f.map is not a function»: نقطة /admin/payment-gateways
      // تعيد { gateways: [...] } (كائن) بينما الكود كان يحفظها كما هي ثم يستدعي
      // gws.forEach (يرمي داخل الالتقاط) فيبقى الكائن في الحالة وينهار الرسم
      // عند gateways.map. نُطبّع الرد إلى مصفوفة دائماً ونقبل الشكلين احتياطاً.
      const r = await financeApi.getGateways();
      const gws = Array.isArray(r) ? r : (Array.isArray(r?.gateways) ? r.gateways : []);
      setGateways(gws);
      const forms = {};
      gws.forEach((gw) => {
        let config = {};
        try { config = gw.config ? JSON.parse(gw.config) : {}; } catch {}
        forms[gw.name] = {
          isEnabled: gw.isEnabled,
          isSandbox: gw.isSandbox,
          apiKey: gw.apiKey || '',
          secretKey: '',
          webhookSecret: '',
          // v109 — Paymob: integration_id لكل وسيلة (بطاقة/محفظة/كشك) + iframe
          cardIntegrationId: config.cardIntegrationId || config.integrationId || '',
          walletIntegrationId: config.walletIntegrationId || '',
          kioskIntegrationId: config.kioskIntegrationId || '',
          iframeId: config.iframeId || '',
          // v113 — المحفظة المباشرة لكل أدمن: رقم/اسم/موفّد محفظة الاستقبال (في config)
          payeeNumber: config.payeeNumber || '',
          payeeName: config.payeeName || '',
          walletProvider: config.provider || '',
        };
      });
      setGwForms(forms);
    } catch (e) { toast.show(apiErrorMessage(e, 'تعذّر تحميل البوّابات'), 'error'); }
  }, [toast]);

  useEffect(() => { if (me?.canManageGateways) loadGateways(); }, [me?.canManageGateways, loadGateways]);

  // v122.6 — saveGateway يقبل تجاوزات فورية (لزر «تفعيل الآن وحفظ» — لا ينتظر إعادة رسم الحالة)
  async function saveGateway(name, overrides = {}) {
    const form = { ...(gwForms[name] || {}), ...overrides };
    if (!gwForms[name]) return;
    setGwBusy((b) => ({ ...b, [name]: true }));
    try {
      const data = { isEnabled: form.isEnabled, isSandbox: form.isSandbox, apiKey: form.apiKey };
      if (form.secretKey) data.secretKey = form.secretKey;
      if (form.webhookSecret) data.webhookSecret = form.webhookSecret;
      if (name === 'paymob') {
        data.config = JSON.stringify({
          cardIntegrationId: form.cardIntegrationId,
          walletIntegrationId: form.walletIntegrationId,
          kioskIntegrationId: form.kioskIntegrationId,
          iframeId: form.iframeId,
        });
      }
      // v113 — محفظة الأدمن المباشرة: بيانات الاستقبال في config (لا مفاتيح API)
      if (name === 'wallet') {
        data.config = JSON.stringify({
          payeeNumber: form.payeeNumber,
          payeeName: form.payeeName,
          provider: form.walletProvider,
        });
      }
      await financeApi.updateGateway(name, data);
      const lbl = name === 'stripe' ? 'Stripe' : name === 'wallet' ? 'المحفظة المباشرة' : 'Paymob';
      toast.show(`تم حفظ إعدادات ${lbl}${data.isEnabled ? ' — مفعّلة وظاهرة للطلاب' : ''}`, 'success');
      setGwForms((p) => ({ ...p, [name]: { ...p[name], secretKey: '', webhookSecret: '' } }));
    } catch (e) { toast.show(apiErrorMessage(e, 'فشل حفظ البوّابة'), 'error'); }
    setGwBusy((b) => ({ ...b, [name]: false }));
  }

  // v111 — تحميل إعدادات الدفع العامة (walletOnly / paymentCodeEnabled)
  const loadPaySettings = useCallback(async () => {
    try {
      const r = await financeApi.getSettings();
      setPaySettings(r.settings || null);
    } catch (e) { /* لا صلاحية → يُخفى القسم تلقائيًا */ }
  }, []);

  useEffect(() => { if (me?.canManageGateways) loadPaySettings(); }, [me?.canManageGateways, loadPaySettings]);

  async function savePaySettings() {
    if (!paySettings) return;
    setPsBusy(true);
    try {
      const r = await financeApi.updateSettings({
        walletOnly: !!paySettings.walletOnly,
        paymentCodeEnabled: !!paySettings.paymentCodeEnabled,
        paymentCodeAutoActivate: !!paySettings.paymentCodeAutoActivate,
      });
      setPaySettings(r.settings || paySettings);
      toast.show('تم حفظ إعدادات الدفع', 'success');
    } catch (e) { toast.show(apiErrorMessage(e, 'فشل حفظ إعدادات الدفع'), 'error'); }
    setPsBusy(false);
  }

  // v112 — تحميل دفعات المحفظة المباشرة المعلّقة (للتأكيد اليدوي)
  const loadWalletPending = useCallback(async () => {
    try {
      const r = await financeApi.listWalletPending();
      setWalletPending(Array.isArray(r?.payments) ? r.payments : []);
    } catch (e) { /* صلاحية أو لا توجد دفعات → قائمة فارغة */ }
  }, []);

  // v121.1 — تأكيد دفعات المحفظة الجارية حق أساسي للأدمن (المال وصل محفظته)،
  // لا يرتبط بإذن إعداد البوابات — وإلا تعطّلت دفعات معلقة بعد سحب الإذن.
  useEffect(() => { if (me) loadWalletPending(); }, [me, loadWalletPending]);

  async function confirmWalletPayment(id) {
    setWpBusy((b) => ({ ...b, [id]: true }));
    try {
      await financeApi.confirmWalletPayment(id);
      toast.show('تم تأكيد الدفع وتفعيل المقرر', 'success');
      setWalletPending((rows) => rows.filter((r) => r.id !== id));
    } catch (e) { toast.show(apiErrorMessage(e, 'فشل تأكيد الدفع'), 'error'); }
    setWpBusy((b) => ({ ...b, [id]: false }));
  }

  const w = me?.wallet || { available: 0, pending: 0, totalEarned: 0, totalPaidOut: 0, currency: 'EGP' };
  const minPayout = me?.minPayoutAmount ?? 0;
  const clearance = me?.clearanceDays ?? 0;

  return (
    <div style={S.wrap}>
      <h2 style={S.h2}>ماليتي — نسبتي من المدفوعات</h2>

      {loading && <div style={{ padding: 12, color: '#5B6B7D' }}>جارٍ التحميل…</div>}

      {!loading && me && (
        <>
          {/* النسبة */}
          <div style={S.card}>
            <h3 style={S.h3}>نسبتي من كل دفعة (مستقلة عن نسبة المنصة)</h3>
            <p style={{ color: '#5B6B7D', fontSize: 13, margin: '0 0 10px' }}>
              تُخصم هذه النسبة من كل دفعة تتم لمقررات مدرّسيك، وتُضاف لمحفظتك. نصيب المدرس = قيمة الدفعة − نسبة المنصة − نسبتك.
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                style={{ ...S.input, width: 120, fontSize: 18, fontWeight: 700, textAlign: 'center' }}
                type="number" min="0" max="100" step="0.1"
                value={share} onChange={(e) => setShare(e.target.value)}
              />
              <span style={{ fontSize: 18, fontWeight: 700, color: '#0F2027' }}>%</span>
              <button style={S.btn} onClick={saveShare} disabled={saving}>
                {saving ? 'جارٍ الحفظ…' : 'حفظ النسبة'}
              </button>
              <span style={S.badge}>النسبة الحالية: {Number(me.adminSharePercent) || 0}%</span>
            </div>
          </div>

          {/* المحفظة */}
          <div style={S.card}>
            <h3 style={S.h3}>محفظتي</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
              <span style={S.badge}>المتاح للصرف: {fmtMoney(w.available)}</span>
              <span style={S.badge}>معلّق (خلال {clearance} يوم): {fmtMoney(w.pending)}</span>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <span style={S.badge}>إجمالي الدخل: {fmtMoney(w.totalEarned)}</span>
              <span style={S.badge}>إجمالي المصروف: {fmtMoney(w.totalPaidOut)}</span>
            </div>
          </div>

          {/* طلب صرف */}
          <div style={S.card}>
            <h3 style={S.h3}>طلب صرف من المستحق</h3>
            <p style={{ color: '#5B6B7D', fontSize: 13, margin: '0 0 10px' }}>
              الحد الأدنى للصرف: {fmtMoney(minPayout)}. يُعتمد الطلب من المالك ثم يُسجَّل الدفع.
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input style={{ ...S.input, width: 140 }} type="number" placeholder="المبلغ"
                value={payout.amount} onChange={(e) => setPayout({ ...payout, amount: e.target.value })} />
              <select style={S.input} value={payout.channel} onChange={(e) => setPayout({ ...payout, channel: e.target.value })}>
                <option value="bank">تحويل بنكي</option>
                <option value="wallet">محفظة إلكترونية</option>
                <option value="cash">نقدي</option>
              </select>
              <input style={{ ...S.input, flex: 1, minWidth: 180 }} placeholder="ملاحظة (حساب التحويل…)"
                value={payout.note} onChange={(e) => setPayout({ ...payout, note: e.target.value })} />
              <button style={S.btn} onClick={submitPayout} disabled={reqBusy}>
                {reqBusy ? 'جارٍ الإرسال…' : 'طلب صرف'}
              </button>
            </div>

            {reqs.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <div style={{ ...S.entry, fontWeight: 700, color: '#5B6B7D' }}>
                  <div>التاريخ</div><div>المبلغ</div><div>القناة</div><div>الحالة</div>
                </div>
                {reqs.map((r) => (
                  <div key={r.id} style={S.entry}>
                    <div>{new Date(r.createdAt).toLocaleDateString('ar-EG')}</div>
                    <div style={{ fontWeight: 700 }}>{fmtMoney(r.amount)}</div>
                    <div>{r.channel || '—'}</div>
                    <div style={{ color: STATUS_COLOR[r.status] || '#5B6B7D', fontWeight: 700 }}>
                      {STATUS_LABEL[r.status] || r.status}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* كشف الحساب */}
          <div style={S.card}>
            <h3 style={S.h3}>كشف حسابي ({stmt.total} قيد)</h3>
            <div style={{ ...S.entry, fontWeight: 700, color: '#5B6B7D' }}>
              <div>التاريخ</div><div>النوع</div><div>المبلغ</div><div>الرصيد بعد</div>
            </div>
            {stmt.rows.length === 0 && <div style={{ padding: 10, color: '#5B6B7D' }}>لا توجد قيود بعد.</div>}
            {stmt.rows.map((e) => (
              <div key={e.id} style={S.entry}>
                <div>{new Date(e.createdAt).toLocaleString('ar-EG')}</div>
                <div>{TYPE_LABEL[e.type] || e.type}</div>
                <div style={{ color: e.amount < 0 ? '#c0392b' : '#1e8449', fontWeight: 700 }}>
                  {e.amount < 0 ? '' : '+'}{fmtMoney(e.amount)}
                </div>
                <div>{fmtMoney(e.balanceAfter)}</div>
              </div>
            ))}
          </div>

          {/* v113 — إعدادات الدفع: سياسة المحفظة فقط + كود الدفع.
              وسيلة «المحفظة المباشرة» أصبحت لكل أدمن في بطاقة «بوّابات الدفع الخاصة بي». */}
          {paySettings && (
            <div style={S.card}>
              <h3 style={S.h3}>إعدادات الدفع</h3>
              <p style={{ color: '#5B6B7D', fontSize: 13, margin: '0 0 12px' }}>
                تحكّم في السياسة العامة للدفع. وسيلة «المحفظة المباشرة» تُضبط لكل أدمن على حدة في بطاقة
                «بوّابات الدفع الخاصة بي» (رقم المحفظة + الموفِّد + تفعيل). هنا تضبط «المحفظة فقط» وكود الدفع.
              </p>

              {/* سياسة المحفظة فقط */}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, cursor: 'pointer', fontSize: 14 }}>
                <input type="checkbox" checked={!!paySettings.walletOnly}
                  onChange={(e) => setPaySettings({ ...paySettings, walletOnly: e.target.checked })} />
                المحفظة هي الوسيلة الوحيدة (إخفاء البطاقة/Paymob/Stripe لكل الأدمن)
              </label>

              {/* كود الدفع */}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, cursor: 'pointer', fontSize: 14 }}>
                <input type="checkbox" checked={!!paySettings.paymentCodeEnabled}
                  onChange={(e) => setPaySettings({ ...paySettings, paymentCodeEnabled: e.target.checked })} />
                إصدار كود دفع عند بدء الدفع وإرساله للطالب
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, cursor: 'pointer', fontSize: 14 }}>
                <input type="checkbox" checked={!!paySettings.paymentCodeAutoActivate}
                  onChange={(e) => setPaySettings({ ...paySettings, paymentCodeAutoActivate: e.target.checked })} />
                تفعيل تلقائي للمقرر عند تأكيد الدفع (بدل الاستبدال اليدوي للكود)
              </label>
              <button style={S.btn} onClick={savePaySettings} disabled={psBusy}>
                {psBusy ? 'جارٍ الحفظ…' : 'حفظ إعدادات الدفع'}
              </button>
            </div>
          )}

          {/* v112 — دفعات المحفظة المباشرة المعلّقة (تأكيد يدوي) — v121.1: لكل أدمن دائماً */}
          {walletPending.length > 0 && (
            <div style={S.card}>
              <h3 style={S.h3}>دفعات محفظة معلّقة بانتظار تأكيدك ({walletPending.length})</h3>
              <p style={{ color: '#5B6B7D', fontSize: 13, margin: '0 0 10px' }}>
                طلاب اختاروا المحفظة المباشرة وحوّلوا — اضبط طلب الصرف لديهم ثم اضغط «تأكيد» ليُكمَّل الدفع ويُفعّل المقرر آليًا.
              </p>
              <div style={{ ...S.entry, fontWeight: 700, color: '#5B6B7D' }}>
                <div>الطالب</div><div>المقرر</div><div>المبلغ / كود الدفع</div><div></div>
              </div>
              {walletPending.map((r) => (
                <div key={r.id} style={S.entry}>
                  <div>{r.student?.nameAr || r.student?.username || '—'}<br /><span style={{ color: '#5B6B7D', fontSize: 11 }}>{r.student?.studentCode || ''}</span></div>
                  <div>{r.course?.titleAr || r.course?.titleEn || '—'}</div>
                  <div>
                    <div style={{ fontWeight: 700 }}>{fmtMoney(r.amount)}</div>
                    {r.paymentCode && <div style={{ color: '#b8860b', fontSize: 12, direction: 'ltr' }}>{r.paymentCode}</div>}
                  </div>
                  <div>
                    <button style={S.btn} onClick={() => confirmWalletPayment(r.id)} disabled={wpBusy[r.id]}>
                      {wpBusy[r.id] ? '…' : 'تأكيد'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* بوّابات الدفع — فقط إن سمح المالك (v108.2) */}
          {me.canManageGateways && (
            <div style={S.card}>
              <h3 style={S.h3}>بوّابات الدفع الخاصة بي</h3>
              <p style={{ color: '#5B6B7D', fontSize: 13, margin: '0 0 10px' }}>
                أدر بوّابات استقبال المدفوعات لمقرراتك. المالك يتحكّم في إظهار هذا القسم.
              </p>
              {gateways.map((gw) => {
                const form = gwForms[gw.name] || {};
                const setForm = (k, v) => setGwForms((p) => ({ ...p, [gw.name]: { ...p[gw.name], [k]: v } }));
                return (
                  <div key={gw.name} style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: 12, marginBottom: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <strong style={{ fontSize: 15 }}>
                        <i className={gw.name === 'stripe' ? 'fab fa-stripe' : 'fas fa-wallet'} style={{ marginInlineEnd: 6 }} />
                        {gw.displayName || (gw.name === 'stripe' ? 'Stripe' : gw.name === 'wallet' ? 'محفظة مباشرة (دفع بدون منصة)' : 'Paymob')}
                      </strong>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
                        <input type="checkbox" checked={!!form.isEnabled} onChange={(e) => setForm('isEnabled', e.target.checked)} />
                        مُفعّلة
                      </label>
                    </div>
                    {gw.name !== 'wallet' && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <input style={S.input} placeholder={gw.name === 'stripe' ? 'Publishable key' : 'API key'}
                          value={form.apiKey || ''} onChange={(e) => setForm('apiKey', e.target.value)} />
                        <input style={S.input} type="password" placeholder="Secret key (اتركه فارغًا إن لم تُغيّره)"
                          value={form.secretKey || ''} onChange={(e) => setForm('secretKey', e.target.value)} />
                        <input style={S.input} placeholder="Webhook secret"
                          value={form.webhookSecret || ''} onChange={(e) => setForm('webhookSecret', e.target.value)} />
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                          <input type="checkbox" checked={!!form.isSandbox} onChange={(e) => setForm('isSandbox', e.target.checked)} />
                          وضع التجربة (sandbox)
                        </label>
                        {gw.name === 'paymob' && (
                          <>
                            <input style={S.input} placeholder="Card Integration ID"
                              value={form.cardIntegrationId || ''} onChange={(e) => setForm('cardIntegrationId', e.target.value)} />
                            <input style={S.input} placeholder="Iframe ID"
                              value={form.iframeId || ''} onChange={(e) => setForm('iframeId', e.target.value)} />
                            <input style={S.input} placeholder="Wallet Integration ID"
                              value={form.walletIntegrationId || ''} onChange={(e) => setForm('walletIntegrationId', e.target.value)} />
                            <input style={S.input} placeholder="Kiosk Integration ID"
                              value={form.kioskIntegrationId || ''} onChange={(e) => setForm('kioskIntegrationId', e.target.value)} />
                          </>
                        )}
                      </div>
                    )}
                    {gw.name === 'wallet' && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <input style={S.input} placeholder="رقم المحفظة (مثل 01012345678)"
                          value={form.payeeNumber || ''} onChange={(e) => setForm('payeeNumber', e.target.value)}
                          inputMode="numeric" dir="ltr" />
                        <input style={S.input} placeholder="الاسم المسجَّل على المحفظة"
                          value={form.payeeName || ''} onChange={(e) => setForm('payeeName', e.target.value)} />
                        <select style={S.input} value={form.walletProvider || ''} onChange={(e) => setForm('walletProvider', e.target.value)}>
                          <option value="">— الموفِّد —</option>
                          <option value="فودافون كاش">فودافون كاش</option>
                          <option value="اتصالات كاش">اتصالات كاش</option>
                          <option value="أورانج كاش">أورانج كاش</option>
                          <option value="WE كاش">WE كاش</option>
                          <option value="أخرى">أخرى</option>
                        </select>
                        <div style={{ fontSize: 12, color: '#5B6B7D', alignSelf: 'center' }}>
                          وسيلة دفع مستقلة لكل أدمن — الطالب يحوّل لهذه المحفظة مباشرةً (لا Paymob/Stripe) ثم تُؤكِّد الدفعة يدويًا. (v122.10: إن لم تكن وسيلتك مفعّلة برقم صحيح، تُطبَّق على مقرراتك محفظة المالك الافتراضية تلقائيًا.)
                        </div>
                      </div>
                    )}
                    {/* v122.6 — مؤشر حالة المحفظة: يمنع الفخ الأشهر (رقم محفوظ + وسيلة غير مفعّلة
                        → يراها الطالب «لا توجد وسيلة دفع متاحة») — الحالة ظاهرة دائمًا هنا */}
                    {gw.name === 'wallet' && (() => {
                      const num = String(form.payeeNumber || '').trim();
                      if (!form.isEnabled && num) {
                        return (
                          <div style={{ marginTop: 8, background: '#FDECEA', border: '1px solid #E5B4B0', borderRadius: 8, padding: '10px 12px', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                            <div style={{ color: '#C0392B', fontSize: 13, fontWeight: 700, flex: 1, minWidth: 220 }}>
                              تنبيه: الرقم محفوظ لكن الوسيلة غير مفعّلة — لن يراها الطلاب إطلاقًا (صفحة الدفع ستظهر لهم «لا توجد وسيلة دفع متاحة»).
                            </div>
                            <button style={S.btn} onClick={() => saveGateway(gw.name, { isEnabled: true })} disabled={gwBusy[gw.name]}>
                              {gwBusy[gw.name] ? 'جارٍ الحفظ…' : 'تفعيل الآن وحفظ'}
                            </button>
                          </div>
                        );
                      }
                      if (form.isEnabled && !num) {
                        return (
                          <div style={{ marginTop: 8, background: '#FFF7E0', border: '1px solid #E8D48B', borderRadius: 8, padding: '10px 12px', color: '#8A6D1A', fontSize: 13, fontWeight: 700 }}>
                            تنبيه: الوسيلة مفعّلة لكن رقم المحفظة فاضي — أدخل الرقم واضغط «حفظ البوّابة» وإلا لن يجد الطالب رقمًا يحوّل عليه.
                          </div>
                        );
                      }
                      if (form.isEnabled && num) {
                        return (
                          <div style={{ marginTop: 8, background: '#EAF7EF', border: '1px solid #B7DFC5', borderRadius: 8, padding: '10px 12px', color: '#1E8449', fontSize: 13, fontWeight: 700 }}>
                            مفعّلة وظاهرة للطلاب — سيحوّل الطالب على {num} ثم تؤكّد الدفعة من «دفعات محفظة معلّقة».
                          </div>
                        );
                      }
                      return null;
                    })()}
                    <div style={{ marginTop: 8 }}>
                      <button style={S.btn} onClick={() => saveGateway(gw.name)} disabled={gwBusy[gw.name]}>
                        {gwBusy[gw.name] ? 'جارٍ الحفظ…' : 'حفظ البوّابة'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
