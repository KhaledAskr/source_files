/**
 * v121.3 — شاشة «جسر الرسائل» (المالك فقط)
 * ============================================================
 * مركز التحكم بمطابقة دفعات المحفظة المباشرة آلياً:
 *   1) حالة أجهزة الجسر (أندرويد للمالك): آخر رؤية/بطارية/إصدار + تحذير انقطاع.
 *   2) اقتران جهاز جديد: كود 6 خانات صالح 15 دقيقة يُدخل في تطبيق الجسر.
 *   3) لصق رسالة إيداع يدوياً — البديل الدائم الذي لا يختفي أبداً.
 *   4) سجل الإيداعات (مطابقة/غير مطابقة/خطأ) + الربط اليدوي بدفعة معلقة.
 *   5) معايرة قائمة مرسلي المشغلين المسموح لهم (تصله لأجهزة الجسر).
 *   6) تنبيه البريد: كود التفعيل لا يصل الطلاب إلا إذا كان SMTP مضبوطاً.
 *
 * المصدر: GET/POST /api/payments/sms-bridge/* — جسر رسائل المحفظة.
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
  warn: { background: '#FFF7E6', border: '1px solid #F5C26B', borderRadius: 10, padding: '10px 14px', color: '#7A5B14', fontSize: 13, marginBottom: 12 },
  danger: { background: '#FDECEC', border: '1px solid #E8A5A5', borderRadius: 10, padding: '10px 14px', color: '#8C2B2B', fontSize: 13, marginBottom: 12 },
  ok: { background: '#E9F9F1', border: '1px solid #9ADBB8', borderRadius: 10, padding: '10px 14px', color: '#0E6E4B', fontSize: 13 },
  statGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, marginBottom: 4 },
  stat: { background: '#F7F9FB', border: '1px solid #EDF1F5', borderRadius: 10, padding: '12px 14px' },
  statLabel: { color: '#5B6B7D', fontSize: 12, fontWeight: 700, marginBottom: 4 },
  statValue: { color: '#0F2027', fontSize: 18, fontWeight: 800 },
  btn: { border: 'none', borderRadius: 8, padding: '8px 14px', fontWeight: 700, cursor: 'pointer', fontSize: 13 },
  btnPri: { background: '#0891B2', color: '#fff' },
  btnGhost: { background: '#F1F5F9', color: '#0F2027' },
  btnDanger: { background: '#FDECEC', color: '#8C2B2B' },
  input: { width: '100%', border: '1px solid #D7DEE5', borderRadius: 8, padding: '10px 12px', fontSize: 14, boxSizing: 'border-box' },
  row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
  th: { color: '#5B6B7D', fontSize: 12, fontWeight: 700, textAlign: 'right', padding: '8px 6px', borderBottom: '2px solid #EDF1F5' },
  td: { padding: '8px 6px', borderBottom: '1px solid #f4f6f8', fontSize: 13, verticalAlign: 'top' },
  badge: { display: 'inline-block', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700 },
  badgeMatched: { background: '#E9F9F1', color: '#0E6E4B' },
  badgeUnmatched: { background: '#FFF7E6', color: '#7A5B14' },
  badgeError: { background: '#FDECEC', color: '#8C2B2B' },
  badgeDuplicate: { background: '#EEF2F6', color: '#5B6B7D' },
  codeBig: { fontSize: 34, fontWeight: 900, letterSpacing: 8, color: '#0F2027', textAlign: 'center', background: '#F7F9FB', borderRadius: 10, padding: '14px', margin: '10px 0' },
  mono: { fontFamily: 'monospace', direction: 'ltr', display: 'inline-block' },
};

const STATUS_LABELS = {
  matched: 'مطابَق ✓',
  unmatched: 'غير مطابق',
  error: 'خطأ تحليل',
  discarded: 'مهمَل',
};

function timeAgo(iso) {
  if (!iso) return 'لم يرِ قط';
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'الآن';
  if (min < 60) return `قبل ${min} دقيقة`;
  const h = Math.floor(min / 60);
  if (h < 24) return `قبل ${h} ساعة`;
  return `قبل ${Math.floor(h / 24)} يوم`;
}

export default function SmsBridgeScreen() {
  const toast = useToast();
  const [status, setStatus] = useState(null);       // { devices, unmatchedCount, errorCount, smtpReady }
  const [deposits, setDeposits] = useState(null);   // { deposits, total }
  const [filter, setFilter] = useState('unmatched');
  const [pasteText, setPasteText] = useState('');
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pairing, setPairing] = useState(null);      // { pairingCode, deviceId, expiresInMinutes }
  const [matchFor, setMatchFor] = useState(null);    // الإيداع الجاري ربطه يدوياً
  const [pendingPayments, setPendingPayments] = useState([]);
  const [allowlistFor, setAllowlistFor] = useState(null);
  const [allowlistText, setAllowlistText] = useState('');
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const r = await financeApi.smsBridgeStatus();
      setStatus(r);
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر تحميل حالة الجسر'), 'error');
    }
  }, [toast]);

  const loadDeposits = useCallback(async (f) => {
    try {
      const r = await financeApi.smsBridgeDeposits(f);
      setDeposits(r);
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر تحميل سجل الإيداعات'), 'error');
    }
  }, [toast]);

  useEffect(() => { loadStatus(); }, [loadStatus]);
  useEffect(() => { loadDeposits(filter); }, [loadDeposits, filter]);

  // ── اقتران جهاز جديد ──
  async function startPairing() {
    setBusy(true);
    try {
      const r = await financeApi.smsBridgePair();
      setPairing(r);
      loadStatus();
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر بدء الاقتران'), 'error');
    } finally {
      setBusy(false);
    }
  }

  // ── لصق إيداع يدوي ──
  async function submitPaste() {
    if (!pasteText.trim()) return;
    setPasteBusy(true);
    try {
      const r = await financeApi.smsBridgeManualDeposit(pasteText.trim());
      if (r?.status === 'matched') {
        toast.show(`تمت المطابقة وتفعيل المقرر لـ ${r.match?.studentName || 'الطالب'} — الكود ${r.match?.accessCode || '(أُرسل بالبريد)'}`, 'success');
      } else if (r?.status === 'unmatched') {
        toast.show('حُفظ الإيداع كغير مطابق — اربطه يدوياً من القائمة', 'info');
      } else if (r?.status === 'duplicate') {
        toast.show('رقم العملية مستخدم من قبل — مرفوض', 'error');
      } else if (r?.status === 'error') {
        toast.show('تعذّر استخراج رقم العملية من النص — احفظه كدليل وراجعه', 'error');
      }
      setPasteText('');
      loadDeposits(filter);
      loadStatus();
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر معالجة الرسالة'), 'error');
    } finally {
      setPasteBusy(false);
    }
  }

  // ── معاينة استخراج (بلا حفظ) ──
  async function previewParse() {
    if (!pasteText.trim()) return;
    setPasteBusy(true);
    try {
      const r = await financeApi.smsBridgePreviewDeposit(pasteText.trim());
      const p = r?.preview || {};
      toast.show(
        `المشغل: ${p.provider || '؟'} | المبلغ: ${p.amount ?? '؟'} | رقم العملية: ${p.reference || 'لم يُستخرج'} | المرسل: ${p.senderWallet || '—'}`,
        p.reference ? 'success' : 'error',
      );
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر التحليل'), 'error');
    } finally {
      setPasteBusy(false);
    }
  }

  // ── الربط اليدوي ──
  async function openManualMatch(deposit) {
    setMatchFor(deposit);
    try {
      const r = await financeApi.smsBridgePendingPayments();
      setPendingPayments(Array.isArray(r?.payments) ? r.payments : []);
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر جلب الدفعات المعلقة'), 'error');
    }
  }

  async function doManualMatch(paymentId) {
    if (!matchFor || !paymentId) return;
    setBusy(true);
    try {
      const r = await financeApi.smsBridgeMatchDeposit(matchFor.id, paymentId);
      toast.show(`تم الربط والتفعيل — الكود ${r?.match?.accessCode || '(أُرسل بالبريد)'}`, 'success');
      setMatchFor(null);
      loadDeposits(filter);
      loadStatus();
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر الربط'), 'error');
    } finally {
      setBusy(false);
    }
  }

  // ── إبطال جهاز ──
  async function revokeDevice(id) {
    if (!window.confirm('إبطال هذا الجهاز؟ سيتوقف عن إرسال الرسائل فوراً (مثال: ضاع الهاتف).')) return;
    setBusy(true);
    try {
      await financeApi.smsBridgeRevokeDevice(id);
      toast.show('أُبطل الجهاز', 'success');
      loadStatus();
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر إبطال الجهاز'), 'error');
    } finally {
      setBusy(false);
    }
  }

  // ── معايرة قائمة المرسلين ──
  function openAllowlist(device) {
    setAllowlistFor(device);
    setAllowlistText((device.senderAllowlist || []).join('\n'));
  }

  async function saveAllowlist() {
    if (!allowlistFor) return;
    const senders = allowlistText.split('\n').map((s) => s.trim()).filter(Boolean);
    setBusy(true);
    try {
      await financeApi.smsBridgeSetAllowlist(allowlistFor.id, senders);
      toast.show('حُفظت قائمة المرسلين — ستصل للجهاز مع النبضة القادمة', 'success');
      setAllowlistFor(null);
      loadStatus();
    } catch (e) {
      toast.show(apiErrorMessage(e, 'تعذّر حفظ القائمة'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const devices = Array.isArray(status?.devices) ? status.devices : [];
  const activeDevices = devices.filter((d) => d.isActive);

  return (
    <div style={S.wrap}>
      <h2 style={S.h2}>جسر رسائل المحفظة — مطابقة الدفع آلياً</h2>

      {/* تنبيه البريد */}
      {status && !status.smtpReady && (
        <div style={S.warn}>
          <b>البريد الإلكتروني غير مضبوط:</b> كود التفعيل لا يصل الطلاب آلياً بعد تأكيد الدفع.
          اضبط SMTP من «الإعدادات ← بريد المنصة» ليصل الكود بالبريد تلقائياً — أو أرسله يدوياً من بطاقة الدفعة بعد التأكيد.
        </div>
      )}

      {/* حالة عامة */}
      <div style={S.statGrid}>
        <div style={S.stat}>
          <div style={S.statLabel}>أجهزة نشطة</div>
          <div style={S.statValue}>{activeDevices.length}</div>
        </div>
        <div style={S.stat}>
          <div style={S.statLabel}>إيداعات غير مطابقة</div>
          <div style={S.statValue}>{status?.unmatchedCount ?? '—'}</div>
        </div>
        <div style={S.stat}>
          <div style={S.statLabel}>رسائل بلا رقم عملية</div>
          <div style={S.statValue}>{status?.errorCount ?? '—'}</div>
        </div>
        <div style={S.stat}>
          <div style={S.statLabel}>البريد</div>
          <div style={{ ...S.statValue, color: status?.smtpReady ? '#0E6E4B' : '#B45309' }}>
            {status == null ? '—' : (status.smtpReady ? 'جاهز ✓' : 'غير مضبوط')}
          </div>
        </div>
      </div>

      {/* الأجهزة */}
      <div style={S.card}>
        <div style={S.row} className="justify-between">
          <h3 style={S.h3}>أجهزة الجسر (أندرويد المالك)</h3>
          <button style={{ ...S.btn, ...S.btnPri }} onClick={startPairing} disabled={busy}>
            <i className="fas fa-link me-1" /> اقتران جهاز جديد
          </button>
        </div>

        {pairing && (
          <div style={{ ...S.card, background: '#F7F9FB', marginTop: 8 }}>
            <p style={{ ...S.muted, margin: '0 0 6px' }}>
              افتح تطبيق «جسر الرسائل» على الهاتف واختر «اقتران» ثم أدخل هذا الكود (صالح {pairing.expiresInMinutes} دقيقة):
            </p>
            <div style={S.codeBig} dir="ltr">{pairing.pairingCode}</div>
            <p style={{ ...S.muted, margin: 0 }}>وعنوان الخادم: <span style={S.mono}>{typeof window !== 'undefined' ? window.location.origin : ''}</span></p>
          </div>
        )}

        {devices.length === 0 && (
          <p style={S.muted}>لا أجهزة بعد — يمكنك لصق الإيداعات يدوياً بالأسفل دون أي جهاز، أو اقرن هاتف المالك للأتمتة الكاملة.</p>
        )}

        {devices.map((d) => (
          <div key={d.id} style={{ border: '1px solid #EDF1F5', borderRadius: 10, padding: 12, marginTop: 8 }}>
            <div style={S.row} className="justify-between">
              <div>
                <b style={{ color: '#0F2027' }}>{d.name === '__pending__' ? 'بانتظار الاقتران…' : d.name}</b>
                {d.isPaired && d.isActive && (
                  <span style={{ ...S.badge, ...S.badgeMatched, marginInlineStart: 6 }}>
                    {d.stale ? 'غير متصل' : 'متصل'}
                  </span>
                )}
                {d.revokedAt && <span style={{ ...S.badge, ...S.badgeDuplicate, marginInlineStart: 6 }}>مُبطل</span>}
              </div>
              <div style={S.row}>
                <button style={{ ...S.btn, ...S.btnGhost }} onClick={() => openAllowlist(d)}>المرسلون</button>
                {d.isActive && !d.revokedAt && (
                  <button style={{ ...S.btn, ...S.btnDanger }} onClick={() => revokeDevice(d.id)}>إبطال</button>
                )}
              </div>
            </div>
            <p style={{ ...S.muted, marginTop: 6, marginBottom: 0 }}>
              آخر رؤية: {timeAgo(d.lastSeenAt)}
              {d.lastBattery != null && ` | البطارية ${d.lastBattery}%`}
              {d.appVersion && ` | الإصدار ${d.appVersion}`}
              {` | ${d.depositsCount || 0} رسالة`}
            </p>
            {d.stale && d.isActive && (
              <div style={{ ...S.danger, marginTop: 8, marginBottom: 0 }}>
                الجهاز لم يبلّغ منذ أكثر من 6 ساعات — تأكد من تشغيله والاتصال بالإنترنت وإعفائه من «تحسين البطارية».
              </div>
            )}
          </div>
        ))}
      </div>

      {/* اللصق اليدوي */}
      <div style={S.card}>
        <h3 style={S.h3}>لصق رسالة إيداع (يدوي — يعمل دائماً)</h3>
        <p style={S.muted}>انسخ نص رسالة المحفظة من هاتفك كما هي والصقها هنا — يستخرج النظام المبلغ ورقم العملية ويطابقهما تلقائياً.</p>
        <textarea
          style={{ ...S.input, minHeight: 90, marginBottom: 8 }}
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder="مثال: استلمت 500.00 جنيه من 01012345678. رقم العملية 783920135 ..."
        />
        <div style={S.row}>
          <button style={{ ...S.btn, ...S.btnPri }} onClick={submitPaste} disabled={pasteBusy || !pasteText.trim()}>
            {pasteBusy ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-bolt me-1" />معالجة ومطابقة</>}
          </button>
          <button style={{ ...S.btn, ...S.btnGhost }} onClick={previewParse} disabled={pasteBusy || !pasteText.trim()}>
            <i className="fas fa-vial me-1" />اختبار الاستخراج (بلا حفظ)
          </button>
        </div>
      </div>

      {/* الربط اليدوي */}
      {matchFor && (
        <div style={S.card}>
          <h3 style={S.h3}>ربط الإيداع يدوياً</h3>
          <p style={S.muted}>
            الإيداع: <span style={S.mono}>{matchFor.reference || '(بلا رقم)'}</span>
            {matchFor.amount != null && ` — ${fmtMoney(matchFor.amount)}`}
          </p>
          {pendingPayments.length === 0 && <p style={S.muted}>لا دفعات محفظة معلقة حالياً.</p>}
          {pendingPayments.map((p) => (
            <div key={p.id} style={{ ...S.row, justifyContent: 'space-between', borderBottom: '1px solid #f4f6f8', padding: '8px 0' }}>
              <span style={{ fontSize: 13 }}>
                <b>{p.user?.nameAr || p.user?.nameEn || p.user?.username}</b> — {p.course?.titleAr || p.course?.titleEn}
                {` — ${fmtMoney(p.amount)}`}
                {p.walletReference && <span style={S.muted}> (رقم الطالب: <span style={S.mono}>{p.walletReference}</span>)</span>}
              </span>
              <button style={{ ...S.btn, ...S.btnPri }} onClick={() => doManualMatch(p.id)} disabled={busy}>ربط وتفعيل</button>
            </div>
          ))}
          <button style={{ ...S.btn, ...S.btnGhost, marginTop: 8 }} onClick={() => setMatchFor(null)}>إلغاء</button>
        </div>
      )}

      {/* معايرة المرسلين */}
      {allowlistFor && (
        <div style={S.card}>
          <h3 style={S.h3}>قائمة مرسلي المشغلين — {allowlistFor.name}</h3>
          <p style={S.muted}>اسم/رقم المرسل كما يظهر في الرسائل — سطر لكل مرسل. الرسائل من أي مرسل آخر لا تُرسل للخادم إطلاقاً.</p>
          <textarea
            style={{ ...S.input, minHeight: 110, marginBottom: 8 }}
            value={allowlistText}
            onChange={(e) => setAllowlistText(e.target.value)}
            placeholder={'Vodafone\nEtisalat\nOrange\nWE\nInstaPay'}
          />
          <div style={S.row}>
            <button style={{ ...S.btn, ...S.btnPri }} onClick={saveAllowlist} disabled={busy}>حفظ</button>
            <button style={{ ...S.btn, ...S.btnGhost }} onClick={() => setAllowlistFor(null)}>إلغاء</button>
          </div>
        </div>
      )}

      {/* سجل الإيداعات */}
      <div style={S.card}>
        <div style={S.row} className="justify-between">
          <h3 style={S.h3}>سجل الإيداعات</h3>
          <div style={S.row}>
            {['unmatched', 'matched', 'error', ''].map((f) => (
              <button
                key={f || 'all'}
                style={{ ...S.btn, ...(filter === f ? S.btnPri : S.btnGhost) }}
                onClick={() => setFilter(f)}
              >
                {f === '' ? 'الكل' : STATUS_LABELS[f]}
              </button>
            ))}
          </div>
        </div>

        {!deposits && <p style={S.muted}>جارٍ التحميل…</p>}
        {deposits && deposits.deposits.length === 0 && <p style={S.muted}>لا إيداعات بهذه الحالة.</p>}

        {deposits && deposits.deposits.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={S.th}>التاريخ</th>
                  <th style={S.th}>المشغل</th>
                  <th style={S.th}>المبلغ</th>
                  <th style={S.th}>رقم العملية</th>
                  <th style={S.th}>الحالة</th>
                  <th style={S.th}>الدفعة المرتبطة</th>
                  <th style={S.th}></th>
                </tr>
              </thead>
              <tbody>
                {deposits.deposits.map((d) => (
                  <tr key={d.id}>
                    <td style={S.td}>{new Date(d.receivedAt).toLocaleString('ar-EG')}</td>
                    <td style={S.td}>{d.provider || '—'}</td>
                    <td style={S.td}>{d.amount != null ? fmtMoney(d.amount) : '—'}</td>
                    <td style={S.td}><span style={S.mono}>{d.reference || '—'}</span></td>
                    <td style={S.td}>
                      <span style={{ ...S.badge, ...(d.status === 'matched' ? S.badgeMatched : d.status === 'unmatched' ? S.badgeUnmatched : d.status === 'error' ? S.badgeError : S.badgeDuplicate) }}>
                        {STATUS_LABELS[d.status] || d.status}
                      </span>
                    </td>
                    <td style={S.td}>
                      {d.matchedPayment ? (
                        <span>
                          {d.matchedPayment.user?.nameAr || d.matchedPayment.user?.username}
                          {' — '}
                          {d.matchedPayment.course?.titleAr || d.matchedPayment.course?.titleEn}
                        </span>
                      ) : '—'}
                    </td>
                    <td style={S.td}>
                      {d.status !== 'matched' && d.reference && (
                        <button style={{ ...S.btn, ...S.btnGhost }} onClick={() => openManualMatch(d)}>ربط يدوي</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* شرح التدفق */}
      <div style={S.card}>
        <h3 style={S.h3}>كيف تعمل الأتمتة؟</h3>
        <p style={{ ...S.muted, lineHeight: 1.9 }}>
          الطالب يدفع لمحفظة الأدمن ويدخل «رقم العملية» في شاشة الدفع ← رسالة الإيداع تصل للخادم (من جهاز الجسر أو باللصق هنا)
          ← تطابق رقم العملية + المبلغ ← تفعيل فوري للمقرر + كود تفعيل بالبريد للطالب.
          إن سبقت الرسالة إدخال الطالب تتم المطابقة لحظة إدخاله الرقم. رقم العملية يُقبل مرة واحدة فقط، وكل رسالة خام محفوظة كدليل.
        </p>
      </div>
    </div>
  );
}
