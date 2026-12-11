/**
 * ActivateCourse.jsx — v110 مرجع مكوّن تفعيل المقرر بكود OTP (النموذج أ)
 * ====================================================================
 * بعد إتمام الدفع يُسلَّم للطالب كود OTP (6 خانات) عبر البريد/الـSMS. لا يُفتح
 * المقرر إلا بإدخال هذا الكود هنا. مكوّن جاهز للدمج في عميل الطالب v04.
 *
 * الاستخدام:
 *   <ActivateCourse courseId={c.id} courseTitle={c.titleAr}
 *                   onActivated={() => navigate('/courses/' + c.id)} />
 *
 * الخصائص:
 *   - courseId     (اختياري): إن مُرّر يُفعّل زر «إعادة إرسال الكود» لهذا المقرر.
 *   - courseTitle  (اختياري): عنوان المقرر للعرض.
 *   - onActivated  : استدعاء عند نجاح التفعيل (يُمرّر { courseId, courseTitle, expiresAt }).
 */
import { useState } from 'react';
import { financeApi } from '../lib/financeApi';
// v120 — رسالة خطأ نصية دائماً (بلا كائنات → بلا انهيار React #31)
import { apiErrorMessage } from '../lib/api';

const S = {
  wrap: { maxWidth: 460, margin: '0 auto', padding: 20, fontFamily: 'system-ui, sans-serif', direction: 'rtl' },
  card: { background: '#fff', border: '1px solid #e3e8ef', borderRadius: 12, padding: 24, boxShadow: '0 1px 3px rgba(0,0,0,0.06)' },
  h2: { margin: '0 0 6px', fontSize: 20, color: '#0F2027' },
  sub: { margin: '0 0 18px', fontSize: 13, color: '#5B6B7D', lineHeight: 1.6 },
  otpRow: { display: 'flex', gap: 8, justifyContent: 'center', direction: 'ltr' },
  otpInput: (filled) => ({
    width: 48, height: 56, textAlign: 'center', fontSize: 24, fontWeight: 700,
    border: filled ? '2px solid #1e8449' : '1px solid #d8dee8', borderRadius: 10,
    outline: 'none', color: '#0F2027',
  }),
  btn: { width: '100%', padding: 12, background: '#0F2027', color: '#fff', border: 'none', borderRadius: 10, fontSize: 16, fontWeight: 700, cursor: 'pointer', marginTop: 16 },
  linkBtn: { background: 'none', border: 'none', color: '#1e8449', cursor: 'pointer', fontSize: 13, padding: 0, marginTop: 10, textDecoration: 'underline' },
  err: { color: '#c0392b', fontSize: 13, marginTop: 10, textAlign: 'center' },
  ok: { background: '#eafaf1', border: '1px solid #abebc6', borderRadius: 10, padding: 16, textAlign: 'center' },
  okTitle: { fontWeight: 800, color: '#1e8449', fontSize: 17 },
  okSub: { fontSize: 13, color: '#5B6B7D', marginTop: 6 },
};

export default function ActivateCourse({ courseId, courseTitle, onActivated }) {
  const [digits, setDigits] = useState(['', '', '', '', '', '']);
  const [busy, setBusy] = useState(false);
  const [resendBusy, setResendBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null); // { courseTitle, expiresAt }
  const [resendMsg, setResendMsg] = useState('');

  function setDigit(i, v) {
    const ch = String(v).replace(/\D/g, '').slice(-1);
    const next = [...digits];
    next[i] = ch;
    setDigits(next);
    if (ch && i < 5) {
      const el = document.getElementById(`otp-${i + 1}`);
      if (el) el.focus();
    }
    setError('');
  }

  function handleKey(i, e) {
    if (e.key === 'Backspace' && !digits[i] && i > 0) {
      const el = document.getElementById(`otp-${i - 1}`);
      if (el) el.focus();
    }
  }

  async function redeem() {
    const code = digits.join('');
    if (code.length !== 6) { setError('أدخل الكود كاملًا (6 خانات)'); return; }
    setBusy(true); setError(''); setResendMsg('');
    try {
      const r = await financeApi.redeemAccessCode(code);
      setDone({ courseTitle: r.courseTitle || courseTitle || 'المقرر', expiresAt: r.expiresAt, already: r.already });
      if (onActivated) onActivated(r);
    } catch (e) {
      setError(apiErrorMessage(e, 'تعذّر تفعيل الكود'));
    } finally { setBusy(false); }
  }

  async function resend() {
    if (!courseId) { setError('حدّد المقرر أولًا لإعادة إرسال الكود'); return; }
    setResendBusy(true); setError(''); setResendMsg('');
    try {
      const r = await financeApi.resendAccessCode(courseId);
      setResendMsg(r.ok ? `تمت إعادة الإرسال عبر ${r.channel || 'البريد'}` : `تعذّر الإرسال (${r.reason || 'حاول لاحقًا'})`);
    } catch (e) {
      setResendMsg(apiErrorMessage(e, 'تعذّر إعادة الإرسال'));
    } finally { setResendBusy(false); }
  }

  if (done) {
    const exp = done.expiresAt ? new Date(done.expiresAt).toLocaleDateString('ar-EG') : '';
    return (
      <div style={S.wrap}>
        <div style={S.card}>
          <div style={S.ok}>
            <div style={S.okTitle}>✓ تم تفعيل «{done.courseTitle}»</div>
            <div style={S.okSub}>{done.already ? 'كان مُفعّلًا مسبقًا.' : 'تم تفعيل دخولك بنجاح.'}{exp ? ` — صلاحية حتى ${exp}.` : ''}</div>
          </div>
          <button style={S.btn} onClick={() => onActivated?.(done)}>ابدأ المقرر</button>
        </div>
      </div>
    );
  }

  return (
    <div style={S.wrap}>
      <div style={S.card}>
        <h2 style={S.h2}>تفعيل المقرر</h2>
        <p style={S.sub}>
          {courseTitle ? `«${courseTitle}» — ` : ''}أدخل كود التفعيل المكوّن من 6 خانات المُرسل إلى بريدك/هاتفك بعد إتمام الدفع لفتح الدخول إلى المقرر.
        </p>
        <div style={S.otpRow}>
          {digits.map((d, i) => (
            <input key={i} id={`otp-${i}`} style={S.otpInput(!!d)} maxLength={1} inputMode="numeric"
              value={d} onChange={(e) => setDigit(i, e.target.value)} onKeyDown={(e) => handleKey(i, e)} />
          ))}
        </div>
        {error && <div style={S.err}>{error}</div>}
        <button style={S.btn} onClick={redeem} disabled={busy}>
          {busy ? 'جارٍ التفعيل…' : 'تفعيل المقرر'}
        </button>
        {courseId && (
          <div style={{ textAlign: 'center' }}>
            <button style={S.linkBtn} onClick={resend} disabled={resendBusy}>
              {resendBusy ? 'جارٍ الإرسال…' : 'لم يصلك الكود؟ إعادة الإرسال'}
            </button>
            {resendMsg && <div style={{ fontSize: 12, color: '#5B6B7D', marginTop: 6 }}>{resendMsg}</div>}
          </div>
        )}
      </div>
    </div>
  );
}
