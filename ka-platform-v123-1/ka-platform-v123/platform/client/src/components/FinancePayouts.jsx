/**
 * v106 — شاشة دفعات التحويل (المالك)
 * بناء دفعة من المستحقين → اعتماد → تنفيذ (يدوي = SUBMITTED) → تسجيل نتيجة كل عنصر.
 * الوضع الوسيط: بعد «تنفيذ» ينفّذ المالك التحويل في لوحة Paymob ويسجل النتيجة (نجاح/فشل).
 * تركّب في منطقة الإدارة: <FinancePayouts />
 */
import { useState, useEffect, useCallback } from 'react';
import { apiErrorMessage } from '../lib/api';
import { financeApi, fmtMoney } from '../lib/financeApi';
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';

const S = {
  wrap: { padding: '16px', direction: 'rtl', fontFamily: 'Tajawal, Arial, sans-serif' },
  card: { background: '#fff', border: '1px solid #eee', borderRadius: 10, padding: 16, marginBottom: 12 },
  h2: { color: '#0F2027', margin: '0 0 12px', fontSize: 20 },
  row: { display: 'grid', gridTemplateColumns: '1.5fr 1fr 1fr 1fr 1.4fr', gap: 8, padding: '8px 4px', borderBottom: '1px solid #f0f0f0', alignItems: 'center', cursor: 'pointer' },
  th: { color: '#5B6B7D', fontSize: 12, fontWeight: 700 },
  btn: { padding: '7px 12px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 13, marginRight: 6 },
  status: (st) => ({ padding: '2px 8px', borderRadius: 12, fontSize: 11, display: 'inline-block', background: { DRAFT: '#EFEAE0', APPROVED: '#d4edda', SUBMITTED: '#fff3cd', COMPLETED: '#d1e7dd', PARTIALLY_FAILED: '#f8d7da', FAILED: '#f8d7da', CANCELLED: '#e2e3e5' }[st] || '#eee', color: '#0F2027' }),
};

const ST_LABEL = { DRAFT: 'مسودة', PENDING_APPROVAL: 'بانتظار الاعتماد', APPROVED: 'معتمد', SUBMITTED: 'مرسَل', COMPLETED: 'مكتمل', PARTIALLY_FAILED: 'نجاح جزئي', FAILED: 'فاشل', CANCELLED: 'ملغى', PENDING: 'بانتظار', SUCCEEDED: 'ناجح' };

export default function FinancePayouts() {
  const toast = useToast();
  const [batches, setBatches] = useState([]);
  const [open, setOpen] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { const { batches } = await financeApi.listPayouts(); setBatches(batches); } catch (e) { toast.show(apiErrorMessage(e, 'تعذّر تحميل الدفعات'), 'error'); }
    setLoading(false);
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  async function build() {
    try {
      const r = await financeApi.buildPayout(null);
      if (r.batch) { toast.show(`أُنشئت دفعة بـ ${r.created} عنصرًا`, 'success'); load(); setOpen(r.batch.id); }
      else toast.show('لا مستحقين حاليًا (يحتاج كل مدرس حسابًا افتراضيًا موثَّقًا ورصيدًا متاحًا ≥ الحد الأدنى)', 'info');
    } catch (e) { toast.show(apiErrorMessage(e, 'فشل البناء'), 'error'); }
  }
  async function act(id, fn, label) {
    try { await fn(id); toast.show(label, 'success'); load(); if (open) refreshOpen(); } catch (e) { toast.show(apiErrorMessage(e, label + ' فشل'), 'error'); }
  }
  async function refreshOpen() { if (open) { const d = await financeApi.getPayout(open); setOpen(d.batch.id); setBatch(d.batch); } }

  const [batch, setBatch] = useState(null);
  async function openBatch(id) { setOpen(id); try { const d = await financeApi.getPayout(id); setBatch(d.batch); } catch (e) { toast.show(apiErrorMessage(e), 'error'); } }

  async function recordItem(itemId, status) {
    const providerRef = status === 'SUCCEEDED' ? prompt('مرجع Paymob (providerRef):', '') : '';
    const failureReason = status === 'FAILED' ? prompt('سبب الفشل:', '') : '';
    try { await financeApi.recordResult(open, itemId, { status, providerRef, failureReason }); toast.show('سُجّلت النتيجة', 'success'); refreshOpen(); load(); } catch (e) { toast.show(apiErrorMessage(e), 'error'); }
  }

  async function exportCsv(id) {
    try { const blob = await financeApi.exportPayoutDownload(id); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `payout-${id}.csv`; a.click(); URL.revokeObjectURL(url); } catch (e) { toast.show(apiErrorMessage(e, 'فشل التصدير'), 'error'); }
  }

  return (
    <div style={S.wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <h2 style={S.h2}>دفعات التحويل</h2>
        <button style={{ ...S.btn, background: '#0F2027', color: '#fff' }} onClick={build}>+ بناء دفعة من المستحقين</button>
      </div>

      <div style={S.card}>
        <div style={{ ...S.row, cursor: 'default', background: '#0F2027', color: '#fff', borderRadius: 6 }}>
          <div style={S.th}>رقم الدفعة</div><div style={S.th}>الحالة</div><div style={S.th}>العناصر</div><div style={S.th}>الإجمالي</div><div style={S.th}>التاريخ</div>
        </div>
        {loading && <div style={{ padding: 12, color: '#5B6B7D' }}>جارٍ التحميل…</div>}
        {!loading && batches.length === 0 && <div style={{ padding: 12, color: '#5B6B7D' }}>لا دفعات بعد — ابدأ ببناء دفعة من المستحقين.</div>}
        {batches.map((b) => (
          <div key={b.id} style={{ ...S.row, ...(open === b.id ? { background: '#F5F2E8' } : {}) }} onClick={() => openBatch(b.id)}>
            <div style={{ fontFamily: 'monospace' }}>{b.batchNumber}</div>
            <div>{S.status(b.status) && <span style={S.status(b.status)}>{ST_LABEL[b.status] || b.status}</span>}</div>
            <div>{b.itemCount}</div>
            <div style={{ fontWeight: 700 }}>{fmtMoney(b.totalAmount)}</div>
            <div style={{ fontSize: 12, color: '#5B6B7D' }}>{new Date(b.createdAt).toLocaleString('ar-EG')}</div>
          </div>
        ))}
      </div>

      {batch && (
        <div style={S.card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <h3 style={{ ...S.h2, fontSize: 16, margin: 0 }}>{batch.batchNumber}</h3>
            <div>
              {batch.status === 'DRAFT' && <button style={{ ...S.btn, background: '#C9A84C', color: '#0F2027' }} onClick={() => act(batch.id, financeApi.approvePayout, 'اعتمدت الدفعة')}>اعتماد</button>}
              {['DRAFT', 'PENDING_APPROVAL'].includes(batch.status) && <button style={{ ...S.btn, background: '#e2e3e5' }} onClick={() => act(batch.id, financeApi.cancelPayout, 'أُلغيت الدفعة')}>إلغاء</button>}
              {batch.status === 'APPROVED' && <button style={{ ...S.btn, background: '#1e8449', color: '#fff' }} onClick={() => act(batch.id, financeApi.executePayout, 'نُفّذت الدفعة (يدوي)')}>تنفيذ</button>}
              <button style={{ ...S.btn, background: '#fff', border: '1px solid #ddd' }} onClick={() => exportCsv(batch.id)}>تصدير CSV</button>
            </div>
          </div>
          <div style={{ marginBottom: 8 }}>
            <span style={S.status(batch.status)}>{ST_LABEL[batch.status] || batch.status}</span>
            <span style={{ marginRight: 10, color: '#5B6B7D', fontSize: 13 }}>الإجمالي: {fmtMoney(batch.totalAmount)} — {batch.itemCount} عنصر</span>
            {batch.status === 'SUBMITTED' && <span style={{ marginRight: 10, fontSize: 12, color: '#C9A84C' }}>⚠ وضع يدوي: نفّذ التحويل في لوحة Paymob ثم سجّل نتيجة كل عنصر.</span>}
          </div>

          {batch.items.map((it) => (
            <div key={it.id} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1.6fr', gap: 8, padding: '8px 4px', borderBottom: '1px solid #f7f7f7', fontSize: 13, alignItems: 'center' }}>
              <div>{it.teacher?.nameAr || it.teacher?.username}</div>
              <div style={{ fontWeight: 700 }}>{fmtMoney(it.amount)}</div>
              <div><span style={S.status(it.status)}>{ST_LABEL[it.status] || it.status}</span></div>
              <div>
                {it.providerRef && <span style={{ fontSize: 11, color: '#5B6B7D' }}>مرجع: {it.providerRef} </span>}
                {it.failureReason && <span style={{ fontSize: 11, color: '#c0392b' }}>{it.failureReason}</span>}
                {it.status === 'SUBMITTED' && (
                  <span>
                    <button style={{ ...S.btn, background: '#1e8449', color: '#fff' }} onClick={() => recordItem(it.id, 'SUCCEEDED')}>ناجح</button>
                    <button style={{ ...S.btn, background: '#c0392b', color: '#fff' }} onClick={() => recordItem(it.id, 'FAILED')}>فاشل</button>
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
