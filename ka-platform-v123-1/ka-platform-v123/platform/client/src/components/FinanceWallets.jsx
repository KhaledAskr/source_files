/**
 * v106 — شاشة محافظ المدرسين (المالك)
 * تعرض قائمة المحافظ بأرصدتها، وعند الاختيار تعرض الكشف الأخير + إدخال تصحيح يدوي.
 * تركّب في منطقة الإدارة: <FinanceWallets />
 */
import { useState, useEffect, useCallback } from 'react';
import api, { apiErrorMessage } from '../lib/api';
import { financeApi, fmtMoney } from '../lib/financeApi';
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';

const S = {
  wrap: { padding: '16px', direction: 'rtl', fontFamily: 'Tajawal, Arial, sans-serif' },
  card: { background: '#fff', border: '1px solid #eee', borderRadius: 10, padding: 16, marginBottom: 12 },
  h2: { color: '#0F2027', margin: '0 0 12px', fontSize: 20 },
  row: { display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr 1fr', gap: 8, padding: '8px 4px', borderBottom: '1px solid #f0f0f0', cursor: 'pointer', alignItems: 'center' },
  rowActive: { background: '#F5F2E8' },
  th: { color: '#5B6B7D', fontSize: 12, fontWeight: 700 },
  bal: { fontWeight: 700, color: '#0F2027' },
  pend: { color: '#C9A84C' },
  badge: { display: 'inline-block', padding: '2px 8px', borderRadius: 12, fontSize: 11, background: '#EFEAE0', color: '#0F2027' },
  input: { padding: '8px 10px', border: '1px solid #ddd', borderRadius: 6, fontSize: 14 },
  btn: { padding: '8px 14px', borderRadius: 6, border: 'none', background: '#0F2027', color: '#fff', cursor: 'pointer', fontSize: 14 },
  entry: { display: 'grid', gridTemplateColumns: '160px 1fr 1fr 120px', gap: 8, padding: '6px 4px', borderBottom: '1px solid #f7f7f7', fontSize: 13 },
};

const TYPE_LABEL = { SALE_CREDIT: 'دخل دفعة', PAYOUT_DEBIT: 'تحويل صادر', PAYOUT_REVERSAL: 'إرجاع تحويل', ADJUSTMENT: 'تصحيح يدوي' };

export default function FinanceWallets() {
  const { t } = useLang();
  const toast = useToast();
  const [wallets, setWallets] = useState([]);
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [adj, setAdj] = useState({ amount: '', reason: '' });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { wallets } = await financeApi.listWallets();
      setWallets(wallets);
    } catch (e) { toast.show(apiErrorMessage(e, 'تعذّر تحميل المحافظ'), 'error'); }
    setLoading(false);
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  async function openWallet(tid) {
    setSelected(tid);
    try {
      const d = await financeApi.getWallet(tid);
      setDetail(d);
    } catch (e) { toast.show(apiErrorMessage(e, 'تعذّر تحميل المحفظة'), 'error'); }
  }

  async function submitAdjust() {
    const amt = Number(adj.amount);
    if (!Number.isFinite(amt) || amt === 0) return toast.show('أدخل مبلغًا غير صفري', 'error');
    try {
      await financeApi.adjust(selected, amt, adj.reason);
      toast.show('تم تسجيل التصحيح', 'success');
      setAdj({ amount: '', reason: '' });
      const d = await financeApi.getWallet(selected);
      setDetail(d);
      load();
    } catch (e) { toast.show(apiErrorMessage(e, 'فشل التصحيح'), 'error'); }
  }

  return (
    <div style={S.wrap}>
      <h2 style={S.h2}>محافظ المدرسين</h2>

      <div style={S.card}>
        <div style={{ ...S.row, cursor: 'default', background: '#0F2027', color: '#fff', borderRadius: 6 }}>
          <div style={S.th}>المدرس</div>
          <div style={S.th}>المتاح</div>
          <div style={S.th}>المعلّق</div>
          <div style={S.th}>إجمالي الدخل</div>
          <div style={S.th}>المدفوع</div>
        </div>
        {loading && <div style={{ padding: 12, color: '#5B6B7D' }}>جارٍ التحميل…</div>}
        {!loading && wallets.length === 0 && <div style={{ padding: 12, color: '#5B6B7D' }}>لا توجد محافظ بعد — تُنشأ تلقائيًا عند أول دفعة لمقرر مدرّسه.</div>}
        {wallets.map((w) => (
          <div key={w.teacherId} style={{ ...S.row, ...(selected === w.teacherId ? S.rowActive : {}) }} onClick={() => openWallet(w.teacherId)}>
            <div>{w.teacher?.nameAr || w.teacher?.username}</div>
            <div style={S.bal}>{fmtMoney(w.availableBalance)}</div>
            <div style={S.pend}>{fmtMoney(w.pendingBalance)}</div>
            <div>{fmtMoney(w.totalEarned)}</div>
            <div>{fmtMoney(w.totalPaidOut)}</div>
          </div>
        ))}
      </div>

      {detail && (
        <div style={S.card}>
          <h3 style={{ ...S.h2, fontSize: 16 }}>كشف حساب: {detail.wallet.teacher?.nameAr || detail.wallet.teacher?.username}</h3>
          <div style={{ display: 'flex', gap: 16, marginBottom: 12 }}>
            <span style={S.badge}>متاح: {fmtMoney(detail.wallet.availableBalance)}</span>
            <span style={S.badge}>معلّق: {fmtMoney(detail.wallet.pendingBalance)}</span>
            <span style={S.badge}>دخل إجمالي: {fmtMoney(detail.wallet.totalEarned)}</span>
          </div>

          <div style={{ ...S.entry, fontWeight: 700, color: '#5B6B7D' }}>
            <div>التاريخ</div><div>النوع</div><div>المبلغ</div><div>الرصيد بعد</div>
          </div>
          {detail.recent.map((e) => (
            <div key={e.id} style={S.entry}>
              <div>{new Date(e.createdAt).toLocaleString('ar-EG')}</div>
              <div>{TYPE_LABEL[e.type] || e.type}</div>
              <div style={{ color: e.amount < 0 ? '#c0392b' : '#1e8449', fontWeight: 700 }}>{e.amount < 0 ? '' : '+'}{fmtMoney(e.amount)}</div>
              <div>{fmtMoney(e.balanceAfter)}</div>
            </div>
          ))}

          <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px dashed #ddd' }}>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6, color: '#0F2027' }}>تصحيح يدوي (ADJUSTMENT)</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input style={S.input} type="number" placeholder="مبلغ (±)" value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} />
              <input style={{ ...S.input, flex: 1, minWidth: 200 }} placeholder="السبب" value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} />
              <button style={S.btn} onClick={submitAdjust}>تسجيل التصحيح</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
