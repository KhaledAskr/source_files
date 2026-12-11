/**
 * v121.2 — شاشة «الإيرادات» (المدرس والأدمن)
 * ============================================================
 * تُركَّب في TeacherDashboard وAdminDashboard (للأدمن غير المالك).
 * تعرض إيرادات المستخدم شهرياً (آخر 12 شهراً): إجمالي كل شهر وعدد عملياته،
 * وعند اختيار شهر تظهر تفاصيله: كل عملية (التاريخ/المقرر/الطالب/قيمة الدفعة/حصتي).
 *
 * المصدر: GET /api/finance/me/revenues — الدفتر (نفس مصدر المحفظة):
 *   - المدرس: قيود SALE_CREDIT (صافي حصته من كل دفعة).
 *   - الأدمن: قيود ADMIN_SALE_CREDIT (حصته من كل دفعة على مدرّسيه).
 * مستقلة عن مفتاح المالك لإظهار/إخفاء «مالياتي» — إيرادات المستخدم حق مستقل.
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
  muted: { color: '#5B6B7D', fontSize: 13 },
  statGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 4 },
  stat: { background: '#F7F9FB', border: '1px solid #EDF1F5', borderRadius: 10, padding: '12px 14px' },
  statLabel: { color: '#5B6B7D', fontSize: 12, fontWeight: 700, marginBottom: 4 },
  statValue: { color: '#0F2027', fontSize: 18, fontWeight: 800 },
  monthRow: {
    display: 'grid', gridTemplateColumns: '120px 1fr 130px 70px', gap: 10, alignItems: 'center',
    padding: '10px 8px', borderBottom: '1px solid #f2f2f2', cursor: 'pointer', borderRadius: 8,
  },
  barOuter: { background: '#EFF3F6', borderRadius: 8, height: 14, overflow: 'hidden' },
  th: { color: '#5B6B7D', fontSize: 12, fontWeight: 700 },
  entry: {
    display: 'grid', gridTemplateColumns: '150px 1.4fr 1.4fr 110px 120px', gap: 8,
    padding: '8px 4px', borderBottom: '1px solid #f7f7f7', fontSize: 13, alignItems: 'center',
  },
  badge: { display: 'inline-block', padding: '2px 8px', borderRadius: 12, fontSize: 11, background: '#EFEAE0', color: '#0F2027' },
};

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

function monthLabel(key) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(key || ''));
  if (!m) return String(key || '—');
  return `${AR_MONTHS[Number(m[2]) - 1] || m[2]} ${m[1]}`;
}

function currentMonthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export default function RevenuesScreen() {
  const toast = useToast();
  const [data, setData] = useState(null);      // { role, shareLabel, months: [...] }
  const [selected, setSelected] = useState(''); // YYYY-MM
  const [details, setDetails] = useState(null); // مصفوفة عمليات الشهر المحدد
  const [loading, setLoading] = useState(false);
  const [detLoading, setDetLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await financeApi.myRevenues();
      const months = Array.isArray(r?.months) ? r.months : [];
      setData({ role: r?.role, shareLabel: r?.shareLabel, months });
      const cur = currentMonthKey();
      setSelected(months.some((m) => m.month === cur) ? cur : (months[months.length - 1]?.month || ''));
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر تحميل الإيرادات'), 'error');
    }
    setLoading(false);
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  // تفاصيل الشهر المحدد (تُعاد جلباً عند كل تغيير اختيار)
  const loadDetails = useCallback(async (month) => {
    if (!month) { setDetails(null); return; }
    setDetLoading(true);
    try {
      const r = await financeApi.myRevenues(month);
      setDetails(Array.isArray(r?.details) ? r.details : []);
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر تحميل تفاصيل الشهر'), 'error');
      setDetails([]);
    }
    setDetLoading(false);
  }, [toast]);

  useEffect(() => { if (selected) loadDetails(selected); }, [selected, loadDetails]);

  const months = data?.months || [];
  const maxTotal = Math.max(0, ...months.map((m) => Number(m.total) || 0));
  const thisMonth = months.find((m) => m.month === currentMonthKey());
  const prevKey = (() => {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  })();
  const prevMonth = months.find((m) => m.month === prevKey);
  const total12 = Math.round(months.reduce((s, m) => s + (Number(m.total) || 0), 0) * 100) / 100;
  const best = months.reduce((b, m) => ((Number(m.total) || 0) > (Number(b?.total) || 0) ? m : b), null);
  const selectedInfo = months.find((m) => m.month === selected);
  const detailsTotal = Array.isArray(details)
    ? Math.round(details.reduce((s, d) => s + (Number(d.myShare) || 0), 0) * 100) / 100
    : 0;

  const isTeacher = data?.role === 'TEACHER';

  return (
    <div style={S.wrap}>
      <h2 style={S.h2}>
        الإيرادات — {isTeacher ? 'صافي مستحقاتك من كل دفعة' : 'حصتك من كل دفعة على مدرّسيك'} شهرياً
      </h2>
      <p style={{ ...S.muted, margin: '0 0 14px' }}>
        {isTeacher
          ? 'إجمالي ما أُضيف لمحفظتك من دفعات الطلاب على مقرراتك، مجمَّعاً شهرياً لآخر 12 شهراً. اضغط أي شهر لرؤية تفاصيل عملياته.'
          : 'إجمالي حصتك (نسبتك التي ضبطتها) من كل دفعة على مقررات مدرّسيك، مجمَّعاً شهرياً لآخر 12 شهراً. اضغط أي شهر لرؤية تفاصيل عملياته.'}
      </p>

      {loading && <div style={{ padding: 12, color: '#5B6B7D' }}>جارٍ التحميل…</div>}

      {!loading && (
        <>
          {/* بطاقات الملخص */}
          <div style={S.statGrid}>
            <div style={S.stat}>
              <div style={S.statLabel}>هذا الشهر ({monthLabel(currentMonthKey())})</div>
              <div style={S.statValue}>{fmtMoney(thisMonth?.total)}</div>
              <div style={S.muted}>{thisMonth?.count || 0} عملية</div>
            </div>
            <div style={S.stat}>
              <div style={S.statLabel}>الشهر الماضي ({monthLabel(prevKey)})</div>
              <div style={S.statValue}>{fmtMoney(prevMonth?.total)}</div>
              <div style={S.muted}>{prevMonth?.count || 0} عملية</div>
            </div>
            <div style={S.stat}>
              <div style={S.statLabel}>إجمالي آخر 12 شهراً</div>
              <div style={S.statValue}>{fmtMoney(total12)}</div>
              <div style={S.muted}>{months.reduce((s, m) => s + (Number(m.count) || 0), 0)} عملية</div>
            </div>
            <div style={S.stat}>
              <div style={S.statLabel}>أفضل شهر</div>
              <div style={S.statValue}>{best && Number(best.total) > 0 ? monthLabel(best.month) : '—'}</div>
              <div style={S.muted}>{best && Number(best.total) > 0 ? fmtMoney(best.total) : 'لا إيرادات بعد'}</div>
            </div>
          </div>

          {/* الأشهر */}
          <div style={S.card}>
            <h3 style={S.h3}>الإيرادات الشهرية (آخر 12 شهراً)</h3>
            <div style={{ ...S.monthRow, fontWeight: 700, color: '#5B6B7D', cursor: 'default' }}>
              <div style={S.th}>الشهر</div>
              <div style={S.th}>الإجمالي</div>
              <div style={S.th}>{data?.shareLabel || 'حصتك'}</div>
              <div style={S.th}>العمليات</div>
            </div>
            {months.length === 0 && <div style={{ padding: 12, color: '#5B6B7D' }}>لا توجد بيانات بعد.</div>}
            {months.map((m) => {
              const isSel = m.month === selected;
              const w = maxTotal > 0 ? Math.max(2, Math.round((Number(m.total) / maxTotal) * 100)) : 0;
              return (
                <div
                  key={m.month}
                  style={{ ...S.monthRow, background: isSel ? '#F0F6FF' : 'transparent' }}
                  onClick={() => setSelected(m.month)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setSelected(m.month); }}
                >
                  <div style={{ fontWeight: 700, color: '#0F2027' }}>{monthLabel(m.month)}</div>
                  <div style={S.barOuter} title={fmtMoney(m.total)}>
                    <div style={{
                      width: `${w}%`, height: '100%',
                      background: isSel ? '#1B39C9' : '#7C93C9',
                      borderRadius: 8,
                      transition: 'width .3s',
                    }} />
                  </div>
                  <div style={{ fontWeight: 800, color: '#0F2027' }}>{fmtMoney(m.total)}</div>
                  <div><span style={S.badge}>{Number(m.count) || 0}</span></div>
                </div>
              );
            })}
          </div>

          {/* تفاصيل الشهر المحدد */}
          <div style={S.card}>
            <h3 style={S.h3}>
              تفاصيل شهر {monthLabel(selected)}
              {selectedInfo && (
                <span style={{ ...S.muted, fontWeight: 700, marginInlineStart: 8 }}>
                  — {fmtMoney(selectedInfo.total)} عبر {selectedInfo.count} عملية
                </span>
              )}
            </h3>

            {detLoading && <div style={{ padding: 10, color: '#5B6B7D' }}>جارٍ التحميل…</div>}

            {!detLoading && details && details.length === 0 && (
              <div style={{ padding: 10, color: '#5B6B7D' }}>لا توجد عمليات في هذا الشهر.</div>
            )}

            {!detLoading && details && details.length > 0 && (
              <>
                <div style={{ ...S.entry, fontWeight: 700, color: '#5B6B7D' }}>
                  <div>التاريخ</div>
                  <div>المقرر</div>
                  <div>الطالب</div>
                  <div>قيمة الدفعة</div>
                  <div>{data?.shareLabel || 'حصتك'}</div>
                </div>
                {details.map((d) => (
                  <div key={d.id} style={S.entry}>
                    <div>{new Date(d.date).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' })}</div>
                    <div style={{ fontWeight: 700, color: '#0F2027' }}>{d.course}</div>
                    <div>
                      {d.student}
                      {d.studentCode && <span style={{ color: '#9aa7b3', fontSize: 11, marginInlineStart: 6 }}>({d.studentCode})</span>}
                    </div>
                    <div>{fmtMoney(d.paymentAmount)}</div>
                    <div style={{ color: '#1e8449', fontWeight: 800 }}>{fmtMoney(d.myShare)}</div>
                  </div>
                ))}
                <div style={{ ...S.entry, fontWeight: 800, background: '#F7F9FB', borderRadius: 8, marginTop: 6, borderBottom: 'none' }}>
                  <div>الإجمالي</div>
                  <div></div>
                  <div></div>
                  <div></div>
                  <div style={{ color: '#1e8449' }}>{fmtMoney(detailsTotal)}</div>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
