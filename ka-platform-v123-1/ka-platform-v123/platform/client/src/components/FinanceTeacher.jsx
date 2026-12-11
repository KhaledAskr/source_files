/**
 * v106 — شاشة المحفظة للمدرس (Teacher self-service)
 * محفظتي + كشف حسابي + حسابات التحويل (إضافة/تعديل/حذف).
 * تركّب في منطقة المدرس: <FinanceTeacher />
 */
import { useState, useEffect, useCallback } from 'react';
import { apiErrorMessage } from '../lib/api';
import { financeApi, fmtMoney, CHANNELS, MOBILE_PROVIDERS } from '../lib/financeApi';
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';

const S = {
  wrap: { padding: '16px', direction: 'rtl', fontFamily: 'Tajawal, Arial, sans-serif' },
  card: { background: '#fff', border: '1px solid #eee', borderRadius: 10, padding: 16, marginBottom: 12 },
  h2: { color: '#0F2027', margin: '0 0 12px', fontSize: 20 },
  balGrid: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 },
  balCard: { background: '#F5F2E8', borderRadius: 8, padding: 12, textAlign: 'center' },
  balNum: { fontSize: 20, fontWeight: 700, color: '#0F2027' },
  balLab: { fontSize: 11, color: '#5B6B7D', marginTop: 4 },
  field: { padding: '6px 8px', border: '1px solid #ddd', borderRadius: 6, fontSize: 13, width: '100%' },
  btn: { padding: '7px 12px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 13 },
  entry: { display: 'grid', gridTemplateColumns: '160px 1fr 1fr 120px', gap: 8, padding: '6px 4px', borderBottom: '1px solid #f7f7f7', fontSize: 13 },
  accRow: { display: 'grid', gridTemplateColumns: '1fr 1.4fr 0.8fr 0.7fr 0.8fr', gap: 8, padding: '8px 4px', borderBottom: '1px solid #f0f0f0', fontSize: 13, alignItems: 'center' },
};
const TYPE_LABEL = { SALE_CREDIT: 'دخل دفعة', PAYOUT_DEBIT: 'تحويل صادر', PAYOUT_REVERSAL: 'إرجاع تحويل', ADJUSTMENT: 'تصحيح يدوي' };

export default function FinanceTeacher() {
  const toast = useToast();
  const [wallet, setWallet] = useState(null);
  const [entries, setEntries] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [accounts, setAccounts] = useState([]);
  const [form, setForm] = useState({ channel: 'MOBILE_WALLET', provider: 'VODAFONE_CASH', accountNumber: '', bankCode: '', holderName: '', nationalId: '', isDefault: true });

  const loadWallet = useCallback(async () => {
    try { const { wallet } = await financeApi.myWallet(); setWallet(wallet); } catch (e) { toast.show(apiErrorMessage(e, 'تعذّر تحميل المحفظة'), 'error'); }
  }, [toast]);
  const loadStmt = useCallback(async () => {
    try { const d = await financeApi.myStatement(page); setEntries(d.entries); setTotal(d.total); } catch (e) { toast.show(apiErrorMessage(e), 'error'); }
  }, [page, toast]);
  const loadAcc = useCallback(async () => {
    try { const { accounts } = await financeApi.myAccounts(); setAccounts(accounts); } catch (e) { toast.show(apiErrorMessage(e), 'error'); }
  }, [toast]);

  useEffect(() => { loadWallet(); loadAcc(); }, [loadWallet, loadAcc]);
  useEffect(() => { loadStmt(); }, [loadStmt]);

  async function addAccount() {
    const data = { ...form, isDefault: form.isDefault };
    try { await financeApi.addAccount(data); toast.show('أُضيف الحساب (بانتظار توثيق المالك)', 'success'); setForm({ ...form, accountNumber: '', bankCode: '', holderName: '', nationalId: '' }); loadAcc(); } catch (e) { toast.show(apiErrorMessage(e, 'فشل الإضافة'), 'error'); }
  }
  async function delAccount(id) { if (!confirm('حذف الحساب؟')) return; try { await financeApi.deleteAccount(id); loadAcc(); } catch (e) { toast.show(apiErrorMessage(e), 'error'); } }

  const needNatId = form.channel === 'EGYPT_POST';
  const needBank = form.channel === 'BANK_CARD' || form.channel === 'INSTANT_BANK';
  const needProvider = form.channel === 'MOBILE_WALLET';

  return (
    <div style={S.wrap}>
      <h2 style={S.h2}>محفظتي</h2>
      {wallet && (
        <div style={S.card}>
          <div style={S.balGrid}>
            <div style={S.balCard}><div style={S.balNum}>{fmtMoney(wallet.availableBalance)}</div><div style={S.balLab}>المتاح للتحويل</div></div>
            <div style={S.balCard}><div style={S.balNum}>{fmtMoney(wallet.pendingBalance)}</div><div style={S.balLab}>المعلّق (نافذة الحماية)</div></div>
            <div style={S.balCard}><div style={S.balNum}>{fmtMoney(wallet.totalEarned)}</div><div style={S.balLab}>إجمالي الدخل</div></div>
            <div style={S.balCard}><div style={S.balNum}>{fmtMoney(wallet.totalPaidOut)}</div><div style={S.balLab}>إجمالي المدفوع</div></div>
          </div>
        </div>
      )}

      <div style={S.card}>
        <h3 style={{ ...S.h2, fontSize: 16 }}>كشف الحساب</h3>
        <div style={{ ...S.entry, fontWeight: 700, color: '#5B6B7D' }}><div>التاريخ</div><div>النوع</div><div>المبلغ</div><div>الرصيد بعد</div></div>
        {entries.map((e) => (
          <div key={e.id} style={S.entry}>
            <div>{new Date(e.createdAt).toLocaleString('ar-EG')}</div>
            <div>{TYPE_LABEL[e.type] || e.type}</div>
            <div style={{ color: e.amount < 0 ? '#c0392b' : '#1e8449', fontWeight: 700 }}>{e.amount < 0 ? '' : '+'}{fmtMoney(e.amount)}</div>
            <div>{fmtMoney(e.balanceAfter)}</div>
          </div>
        ))}
        <div style={{ marginTop: 8, display: 'flex', gap: 8, fontSize: 13 }}>
          <button style={{ ...S.btn, background: '#eee' }} disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</button>
          <span style={{ alignSelf: 'center', color: '#5B6B7D' }}>صفحة {page} — {total} قيد</span>
          <button style={{ ...S.btn, background: '#eee' }} disabled={page * 50 >= total} onClick={() => setPage(page + 1)}>التالي</button>
        </div>
      </div>

      <div style={S.card}>
        <h3 style={{ ...S.h2, fontSize: 16 }}>حسابات التحويل</h3>
        <div style={{ ...S.accRow, background: '#0F2027', color: '#fff', borderRadius: 6, fontWeight: 700, fontSize: 12 }}>
          <div>القناة</div><div>رقم الحساب</div><div>افتراضي</div><div>موثَّق</div><div></div>
        </div>
        {accounts.length === 0 && <div style={{ padding: 12, color: '#5B6B7D' }}>لا حسابات بعد — أضف حسابًا ليُبنى عليه أول دفعة (يتطلب توثيق المالك).</div>}
        {accounts.map((a) => (
          <div key={a.id} style={S.accRow}>
            <div>{a.channel}{needProvider && a.provider ? ` (${a.provider})` : ''}</div>
            <div style={{ fontFamily: 'monospace' }}>{a.accountNumber}</div>
            <div>{a.isDefault ? '✓' : ''}</div>
            <div>{a.isVerified ? <span style={{ color: '#1e8449' }}>موثَّق</span> : <span style={{ color: '#C9A84C' }}>بانتظار</span>}</div>
            <div><button style={{ ...S.btn, background: '#f8d7da', color: '#c0392b' }} onClick={() => delAccount(a.id)}>حذف</button></div>
          </div>
        ))}

        <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px dashed #ddd', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          <select style={S.field} value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}>
            {CHANNELS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          {needProvider && <select style={S.field} value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })}>{MOBILE_PROVIDERS.map((p) => <option key={p} value={p}>{p}</option>)}</select>}
          <input style={S.field} placeholder="رقم الحساب / المحفظة" value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} />
          {needBank && <input style={S.field} placeholder="كود البنك" value={form.bankCode} onChange={(e) => setForm({ ...form, bankCode: e.target.value })} />}
          <input style={S.field} placeholder="اسم المستفيد (كالهوية)" value={form.holderName} onChange={(e) => setForm({ ...form, holderName: e.target.value })} />
          {needNatId && <input style={S.field} placeholder="الرقم القومي (للبريد)" value={form.nationalId} onChange={(e) => setForm({ ...form, nationalId: e.target.value })} />}
          <label style={{ alignSelf: 'center', fontSize: 13 }}><input type="checkbox" checked={form.isDefault} onChange={(e) => setForm({ ...form, isDefault: e.target.checked })} /> حساب افتراضي</label>
          <button style={{ ...S.btn, background: '#0F2027', color: '#fff' }} onClick={addAccount}>+ إضافة حساب</button>
        </div>
      </div>
    </div>
  );
}
