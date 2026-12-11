/**
 * v108 — شاشة إدارة مالية الأدمن (المالك)
 * ============================================================
 * يرى المالك قائمة الأدمن بنسبهم ومحافظهم، ويعتمد/يرفض/يسجّل دفع طلبات صرفهم.
 * تركّب في AdminDashboard للمالك: <FinanceAdmins /> (تبويب «مالية الأدمن»).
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
  row: { display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr 1fr', gap: 8, padding: '8px 4px', borderBottom: '1px solid #f0f0f0', alignItems: 'center' },
  th: { color: '#5B6B7D', fontSize: 12, fontWeight: 700 },
  bal: { fontWeight: 700, color: '#0F2027' },
  pend: { color: '#C9A84C' },
  badge: { display: 'inline-block', padding: '2px 8px', borderRadius: 12, fontSize: 11, background: '#EFEAE0', color: '#0F2027' },
  btn: { padding: '6px 10px', borderRadius: 6, border: 'none', background: '#0F2027', color: '#fff', cursor: 'pointer', fontSize: 12, marginInlineEnd: 4 },
  btnGreen: { padding: '6px 10px', borderRadius: 6, border: 'none', background: '#1e8449', color: '#fff', cursor: 'pointer', fontSize: 12, marginInlineEnd: 4 },
  btnRed: { padding: '6px 10px', borderRadius: 6, border: 'none', background: '#c0392b', color: '#fff', cursor: 'pointer', fontSize: 12 },
  filterRow: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' },
  input: { padding: '6px 10px', border: '1px solid #ddd', borderRadius: 6, fontSize: 13 },
};

const STATUS_LABEL = { pending: 'معلّق', approved: 'معتمد', rejected: 'مرفوض', paid: 'مدفوع' };
const STATUS_COLOR = { pending: '#C9A84C', approved: '#1e8449', rejected: '#c0392b', paid: '#0F2027' };

export default function FinanceAdmins() {
  const toast = useToast();
  const [admins, setAdmins] = useState([]);
  const [payouts, setPayouts] = useState([]);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState({});
  // v108.3 — قيد التحميل لتشكبوكس بوّابات كل أدمن (لكل أدمن على حدة)
  const [gwBusy, setGwBusy] = useState({});
  // v121.2 — قيد التحميل لتشكبوكس «مالياتي» لكل أدمن
  const [finBusy, setFinBusy] = useState({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [a, p] = await Promise.all([
        financeApi.listAdmins(),
        financeApi.listAdminPayouts(filter || undefined),
      ]);
      setAdmins(a.rows || []);
      setPayouts(p.rows || []);
    } catch (e) { toast.show(apiErrorMessage(e, 'تعذّر تحميل بيانات الأدمن'), 'error'); }
    setLoading(false);
  }, [toast, filter]);

  useEffect(() => { load(); }, [load]);

  async function act(id, kind) {
    setBusy({ ...busy, [id]: true });
    try {
      if (kind === 'approve') await financeApi.approveAdminPayout(id);
      if (kind === 'reject') await financeApi.rejectAdminPayout(id, 'مرفوض من المالك');
      if (kind === 'pay') await financeApi.payAdminPayout(id);
      toast.show('تم التنفيذ', 'success');
      const p = await financeApi.listAdminPayouts(filter || undefined);
      setPayouts(p.rows || []);
      const a = await financeApi.listAdmins();
      setAdmins(a.rows || []);
    } catch (e) { toast.show(apiErrorMessage(e, 'فشل التنفيذ'), 'error'); }
    setBusy({ ...busy, [id]: false });
  }

  // v108.3 — المالك يُفعّل/يُعطّل صلاحية إعداد البوّابات لأدمن محدّد (تشكبوكس لكل أدمن)
  // v121.1 — صارت مفتاح إيقاف كاملاً: التعطيل يوقف وسائل الدفع الخاصة بالأدمن
  // عند الطلاب أيضاً (المحفظة المباشرة/Paymob/Stripe) لا إخفاء إعداداتها فقط.
  async function toggleGw(admin) {
    const next = !admin.canManageGateways;
    setGwBusy((b) => ({ ...b, [admin.id]: true }));
    try {
      const r = await financeApi.adminSetGatewayEditing(admin.id, next);
      setAdmins((rows) => rows.map((x) => (x.id === r.id ? { ...x, canManageGateways: r.canManageGateways } : x)));
      toast.show(
        next
          ? `فُعّلت وسائل الدفع الخاصة بـ${admin.nameAr || admin.username} — يستطيع إعدادها وشحنها للطلاب`
          : `أُوقفت وسائل الدفع الخاصة بـ${admin.nameAr || admin.username} — لن تظهر لطلابه حتى تعيد التفعيل`,
        'success',
      );
    } catch (e) { toast.show(apiErrorMessage(e, 'فشل تحديث الصلاحية'), 'error'); }
    setGwBusy((b) => ({ ...b, [admin.id]: false }));
  }

  // v121.2 — المالك يُظهر/يُخفي شاشة «مالياتي» لأدمن محدّد (تشكبوكس لكل أدمن).
  // عند الإخفاء يختفي تبويب «ماليتي» من قائمة الأدمن تماماً وتُمنع نقاطه على
  // السيرفر (403) — بينما تبقى شاشة «الإيرادات» الشهرية مستقلة عن هذا المفتاح.
  async function toggleFin(admin) {
    const next = admin.canViewFinance !== false; // الافتراضي ظاهرة → الضغطة الأولى تُخفي
    const to = !next;
    setFinBusy((b) => ({ ...b, [admin.id]: true }));
    try {
      const r = await financeApi.adminSetFinanceVisibility(admin.id, to);
      setAdmins((rows) => rows.map((x) => (x.id === r.id ? { ...x, canViewFinance: r.canViewFinance } : x)));
      toast.show(
        to
          ? `ظَهر تبويب «ماليتي» لـ${admin.nameAr || admin.username}`
          : `أُخفي تبويب «ماليتي» عن ${admin.nameAr || admin.username} — لن يراها بعد تحديث الصفحة`,
        'success',
      );
    } catch (e) { toast.show(apiErrorMessage(e, 'فشل تحديث الإعداد'), 'error'); }
    setFinBusy((b) => ({ ...b, [admin.id]: false }));
  }

  return (
    <div style={S.wrap}>
      <h2 style={S.h2}>مالية الأدمن — نسبهم ومحافظهم وطلبات الصرف</h2>

      <p style={{ color: '#5B6B7D', fontSize: 13, margin: '0 0 12px' }}>
        مفتاحا المالك لكل أدمن: «وسائل الدفع» يتحكّم في ميزة الدفع كاملة (بوّاباته الخاصة لطلابه)؛
        و«مالياتي» يُظهر/يُخفي شاشة ماليته (نسبته ومحفظته وطلبات صرفه) — عند الإخفاء يختفي
        التبويب من قائمة الأدمن نهائياً ولا تُفتح صفحته، مع بقاء شاشة «الإيرادات» الشهرية.
      </p>

      {/* قائمة الأدمن */}
      <div style={S.card}>
        <h3 style={S.h3}>الأدمن ونسبهم من المدفوعات</h3>
        <div style={{ ...S.row, gridTemplateColumns: '2fr 0.8fr 1fr 1fr 1fr 1.1fr 1.1fr', background: '#0F2027', color: '#fff', borderRadius: 6 }}>
          <div style={S.th}>الأدمن</div>
          <div style={S.th}>نسبته %</div>
          <div style={S.th}>المتاح</div>
          <div style={S.th}>المعلّق</div>
          <div style={S.th}>إجمالي الدخل</div>
          <div style={S.th}>وسائل الدفع</div>
          <div style={S.th}>مالياتي</div>
        </div>
        {loading && <div style={{ padding: 12, color: '#5B6B7D' }}>جارٍ التحميل…</div>}
        {!loading && admins.length === 0 && <div style={{ padding: 12, color: '#5B6B7D' }}>لا يوجد أدمن بعد.</div>}
        {admins.map((a) => (
          <div key={a.id} style={{ ...S.row, gridTemplateColumns: '2fr 0.8fr 1fr 1fr 1fr 1.1fr 1.1fr' }}>
            <div>{a.nameAr || a.username} <span style={{ color: '#9aa7b3', fontSize: 12 }}>({a.email})</span></div>
            <div style={S.bal}>{Number(a.adminSharePercent) || 0}%</div>
            <div style={S.bal}>{fmtMoney(a.wallet.available)}</div>
            <div style={S.pend}>{fmtMoney(a.wallet.pending)}</div>
            <div>{fmtMoney(a.wallet.totalEarned)}</div>
            <div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
                <input type="checkbox" checked={!!a.canManageGateways} disabled={!!gwBusy[a.id]} onChange={() => toggleGw(a)} />
                {a.canManageGateways ? 'مفعّلة' : 'موقوفة'}
              </label>
            </div>
            {/* v121.2 — مالك: إظهار/إخفاء شاشة «مالياتي» لهذا الأدمن */}
            <div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
                <input type="checkbox" checked={a.canViewFinance !== false} disabled={!!finBusy[a.id]} onChange={() => toggleFin(a)} />
                {a.canViewFinance !== false ? 'ظاهرة' : 'مخفية'}
              </label>
            </div>
          </div>
        ))}
      </div>

      {/* طلبات الصرف */}
      <div style={S.card}>
        <h3 style={S.h3}>طلبات صرف الأدمن</h3>
        <div style={S.filterRow}>
          <span style={{ fontSize: 13, color: '#5B6B7D' }}>تصفية:</span>
          {['', 'pending', 'approved', 'paid', 'rejected'].map((f) => (
            <button key={f || 'all'}
              style={{ ...S.input, cursor: 'pointer', background: filter === f ? '#0F2027' : '#fff', color: filter === f ? '#fff' : '#0F2027', border: '1px solid #ddd' }}
              onClick={() => setFilter(f)}>
              {f === '' ? 'الكل' : STATUS_LABEL[f]}
            </button>
          ))}
        </div>

        {payouts.length === 0 && <div style={{ padding: 12, color: '#5B6B7D' }}>لا توجد طلبات بهذه الحالة.</div>}
        {payouts.map((r) => (
          <div key={r.id} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 2fr', gap: 8, padding: '8px 4px', borderBottom: '1px solid #f0f0f0', alignItems: 'center', fontSize: 13 }}>
            <div>
              <div style={{ fontWeight: 700 }}>{r.admin?.nameAr || r.admin?.username}</div>
              <div style={{ color: '#9aa7b3', fontSize: 12 }}>{new Date(r.createdAt).toLocaleString('ar-EG')}</div>
              {r.note && <div style={{ color: '#5B6B7D', fontSize: 12 }}>ملاحظة: {r.note}</div>}
            </div>
            <div style={{ fontWeight: 700, color: '#0F2027' }}>{fmtMoney(r.amount)}</div>
            <div style={{ color: STATUS_COLOR[r.status] || '#5B6B7D', fontWeight: 700 }}>
              {STATUS_LABEL[r.status] || r.status}
            </div>
            <div style={{ textAlign: 'start' }}>
              {r.status === 'pending' && (
                <>
                  <button style={S.btnGreen} onClick={() => act(r.id, 'approve')} disabled={busy[r.id]}>اعتماد</button>
                  <button style={S.btnRed} onClick={() => act(r.id, 'reject')} disabled={busy[r.id]}>رفض</button>
                </>
              )}
              {r.status === 'approved' && (
                <button style={S.btn} onClick={() => act(r.id, 'pay')} disabled={busy[r.id]}>تسجيل الدفع</button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
