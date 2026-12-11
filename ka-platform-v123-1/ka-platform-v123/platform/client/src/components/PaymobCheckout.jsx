/**
 * PaymobCheckout.jsx — v112 مرجع مكوّن دفع الطالب (متعدد الوسائل + محفظة مباشرة)
 * ====================================================================
 * مكوّن جاهز للدمج في عميل الطالب (v04). يعرض منتقي وسيلة الدفع:
 *   - محفظة مباشرة (v112) — دفع تحويل لمحفظة المالك/الأدمن بدون منصة دفع،
 *     ثم يُفعّل المقرر عند تأكيد الأدمن استلام التحويل. وسيلة مستقلة قابلة
 *     للتفعيل/التعطيل وحدها من شاشة إعدادات الدفع.
 *   - بطاقة (Paymob iframe أو Stripe)
 *   - محفظة Paymob (فودافون/اتصالات/أورانج/WE) — تمر عبر بوابة Paymob
 *   - كشك (أمان/مصاري) — يُرجع مرجع دفع يُدفع به عند أقرب كشك
 *
 * الاستخدام:
 *   <PaymobCheckout courseId={c.id} coursePrice={c.price} currency={c.currency}
 *                   onSuccess={() => navigate('/my-courses')} onClose={() => setShow(false)} />
 *
 * ملاحظة: البوابات والوسائل تأتي من GET /payments/public/gateways?courseId=
 * (يُرجع methods: {card, wallet, kiosk} لبوابة Paymob، ووسيلة wallet مباشرة مستقلة).
 */
import { useEffect, useState } from 'react';
import { financeApi } from '../lib/financeApi';
// v120 — رسالة خطأ نصية دائماً (بلا كائنات → بلا انهيار React #31)
import { apiErrorMessage } from '../lib/api';

const S = {
  wrap: { maxWidth: 480, margin: '0 auto', padding: 20, fontFamily: 'system-ui, sans-serif', direction: 'rtl' },
  card: { background: '#fff', border: '1px solid #e3e8ef', borderRadius: 12, padding: 20, boxShadow: '0 1px 3px rgba(0,0,0,0.06)' },
  h2: { margin: '0 0 4px', fontSize: 20, color: '#0F2027' },
  sub: { margin: '0 0 16px', fontSize: 13, color: '#5B6B7D' },
  opt: (active) => ({
    display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', borderRadius: 10,
    border: active ? '2px solid #1e8449' : '1px solid #d8dee8', cursor: 'pointer', marginBottom: 8,
    background: active ? '#eafaf1' : '#fff', transition: 'all .15s',
  }),
  optTitle: { fontWeight: 700, fontSize: 15, color: '#0F2027' },
  optDesc: { fontSize: 12, color: '#5B6B7D' },
  input: { width: '100%', padding: '10px 12px', border: '1px solid #d8dee8', borderRadius: 8, fontSize: 15, marginTop: 8, boxSizing: 'border-box' },
  btn: { width: '100%', padding: '12px', background: '#0F2027', color: '#fff', border: 'none', borderRadius: 10, fontSize: 16, fontWeight: 700, cursor: 'pointer', marginTop: 12 },
  ref: { background: '#fff8e1', border: '1px solid #ffe082', borderRadius: 10, padding: 16, marginTop: 12, textAlign: 'center' },
  refNum: { fontSize: 28, fontWeight: 800, color: '#b8860b', letterSpacing: 2, direction: 'ltr', marginTop: 6 },
  payee: { background: '#eef6ef', border: '1px solid #1e8449', borderRadius: 10, padding: 14, marginTop: 12 },
  err: { color: '#c0392b', fontSize: 13, marginTop: 8 },
};

const METHOD_LABEL = {
  card: { title: 'بطاقة بنكية', desc: 'Visa / Mastercard عبر صفحة Paymob الآمنة' },
  wallet: { title: 'محفظة إلكترونية', desc: 'فودافون كاش / اتصالات / أورانج / WE (عبر Paymob)' },
  kiosk: { title: 'كشك', desc: 'أمان / مصاري — ادفع نقدًا عند أقرب كشك' },
};

/** عنوان الوسيلة مع تمييز المحفظة المباشرة المستقلة عن محفظة Paymob. */
function optionLabel(o) {
  if (o.gateway === 'wallet') {
    return { title: 'محفظة (دفع مباشر بدون منصة)', desc: 'حوّل لمحفظة المالك/الأدمن — لا Paymob ولا Stripe — ثم يُفعّل المقرر عند تأكيد الاستلام' };
  }
  const lbl = METHOD_LABEL[o.method] || { title: o.gateway, desc: '' };
  if (o.gateway === 'stripe') return { ...lbl, title: `${lbl.title} (Stripe)` };
  return lbl;
}

export default function PaymobCheckout({ courseId, coursePrice, currency = 'EGP', onSuccess, onClose }) {
  const [gateways, setGateways] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sel, setSel] = useState(null);     // { gateway, method, direct?, payee? }
  const [walletNumber, setWalletNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [kiosk, setKiosk] = useState(null); // { billReference }
  const [payCode, setPayCode] = useState(null); // v111 — { code, checkoutUrl, billReference }
  const [walletTransfer, setWalletTransfer] = useState(null); // v112 — دفع محفظة مباشر
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { gateways: gws } = await financeApi.listCheckoutGateways(courseId);
        if (!alive) return;
        setGateways(gws);
        // v112 — افتراضي: المحفظة المباشرة أولًا (إن وُجدت)، ثم Paymob بطاقة، ثم Stripe.
        const directWallet = gws.find((g) => g.name === 'wallet');
        const pm = gws.find((g) => g.name === 'paymob');
        if (directWallet) setSel({ gateway: 'wallet', method: 'wallet', direct: true, payee: directWallet });
        else if (pm?.methods?.card) setSel({ gateway: 'paymob', method: 'card' });
        else if (pm?.methods?.wallet) setSel({ gateway: 'paymob', method: 'wallet' });
        else if (gws.find((g) => g.name === 'stripe')) setSel({ gateway: 'stripe', method: 'card' });
      } catch (e) {
        if (alive) setError(apiErrorMessage(e, 'تعذّر تحميل وسائل الدفع'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [courseId]);

  // الوسائل المتاحة للعرض
  const options = [];
  gateways.forEach((g) => {
    if (g.name === 'wallet') {
      // v112 — المحفظة المباشرة (وسيلة مستقلة بدون منصة دفع)
      options.push({ gateway: 'wallet', method: 'wallet', direct: true, payee: g });
    } else if (g.name === 'paymob') {
      const m = g.methods || {};
      if (m.card) options.push({ gateway: 'paymob', method: 'card' });
      if (m.wallet) options.push({ gateway: 'paymob', method: 'wallet' });
      if (m.kiosk) options.push({ gateway: 'paymob', method: 'kiosk' });
    } else if (g.name === 'stripe') {
      options.push({ gateway: 'stripe', method: 'card' });
    }
  });

  async function pay() {
    setError('');
    if (!sel) { setError('اختر وسيلة الدفع أولًا'); return; }
    // رقم المحفظة إلزامي فقط لمحفظة Paymob (الوسيلة المباشرة لا تحتاجه).
    if (sel.gateway === 'paymob' && sel.method === 'wallet' && walletNumber.replace(/[^\d]/g, '').length < 10) {
      setError('أدخل رقم محفظة صحيح (10 أرقام على الأقل)'); return;
    }
    setBusy(true);
    try {
      const r = await financeApi.checkout(
        courseId, sel.gateway, sel.method,
        sel.gateway === 'paymob' && sel.method === 'wallet' ? walletNumber : undefined,
      );
      // v112 — دفع المحفظة المباشر: لا redirect — اعرض تعليمات التحويل.
      if (r.direct === true || r.gateway === 'wallet') {
        setWalletTransfer({
          paymentCode: r.paymentCode || null,
          payeeNumber: r.walletPayeeNumber || null,
          payeeName: r.walletPayeeName || null,
          provider: r.walletProvider || null,
          amount: r.amount ?? coursePrice,
          currency: r.currency || currency,
          paymentId: r.paymentId || null,
        });
        return;
      }
      // v111 — إن صدر كود دفع (Paymob/Stripe)، اعرضه أولًا ثم وجّه للدفع عند الضغط على «التالي».
      if (r.paymentCode) {
        setPayCode({ code: r.paymentCode, checkoutUrl: r.checkoutUrl || null, billReference: r.billReference || null });
        return;
      }
      if (sel.method === 'kiosk') {
        setKiosk({ billReference: r.billReference });
      } else if (r.checkoutUrl) {
        window.location.href = r.checkoutUrl;
      } else {
        setError('تعذّر بدء الدفع — حاول مرة أخرى');
      }
    } catch (e) {
      setError(apiErrorMessage(e, 'فشل بدء الدفع'));
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <div style={S.wrap}><div style={S.card}>جارٍ التحميل…</div></div>;

  if (kiosk) {
    return (
      <div style={S.wrap}>
        <div style={S.card}>
          <h2 style={S.h2}>مرجع دفع الكشك</h2>
          <p style={S.sub}>احتفظ بهذا المرجع وادفع به نقدًا عند أقرب كشك أمان أو مصاري خلال 24 ساعة. سيُفعّل اشتراكك تلقائيًا بعد الدفع.</p>
          <div style={S.ref}>
            <div style={{ fontSize: 13, color: '#5B6B7D' }}>رقم المرجع</div>
            <div style={S.refNum}>{kiosk.billReference}</div>
          </div>
          <button style={S.btn} onClick={onClose}>تم</button>
        </div>
      </div>
    );
  }

  if (walletTransfer) {
    return (
      <div style={S.wrap}>
        <div style={S.card}>
          <h2 style={S.h2}>حوّل إلى المحفظة ثم نُفعّل المقرر</h2>
          <p style={S.sub}>
            حوّل مبلغ <strong>{Number(walletTransfer.amount) || 0} {walletTransfer.currency}</strong> إلى المحفظة التالية،
            واكتب كود الدفع كمرجع للتحويل. سيُفعّل المقرر آليًا بمجرد أن يؤكّد المالك/الأدمن استلام التحويل.
          </p>
          <div style={S.payee}>
            {walletTransfer.provider && (
              <div style={{ fontSize: 14, color: '#5B6B7D', marginBottom: 4 }}>الموفِّد: {walletTransfer.provider}</div>
            )}
            <div style={{ fontSize: 13, color: '#5B6B7D' }}>رقم المحفظة</div>
            <div style={{ fontSize: 24, fontWeight: 800, color: '#1e8449', direction: 'ltr' }}>
              {walletTransfer.payeeNumber || '— لم يُضبط بعد، تواصل مع الإدارة —'}
            </div>
            {walletTransfer.payeeName && (
              <div style={{ fontSize: 13, color: '#5B6B7D', marginTop: 6 }}>الاسم: {walletTransfer.payeeName}</div>
            )}
          </div>
          {walletTransfer.paymentCode && (
            <div style={S.ref}>
              <div style={{ fontSize: 13, color: '#5B6B7D' }}>كود الدفع (اكتبه في مرجع التحويل)</div>
              <div style={S.refNum}>{walletTransfer.paymentCode}</div>
            </div>
          )}
          {onSuccess && (
            <button style={S.btn} onClick={onSuccess}>تابعتُ التحويل — ارجع لمقرراتي</button>
          )}
          {onClose && (
            <button style={{ ...S.btn, background: '#fff', color: '#0F2027', border: '1px solid #d8dee8', marginTop: 8 }} onClick={onClose}>إغلاق</button>
          )}
        </div>
      </div>
    );
  }

  if (payCode) {
    return (
      <div style={S.wrap}>
        <div style={S.card}>
          <h2 style={S.h2}>كود الدفع الخاص بك</h2>
          <p style={S.sub}>احتفظ بهذا الكود — سيُفعّل اشتراكك تلقائيًا بمجرد تأكيد الدفع بالمحفظة.</p>
          <div style={S.ref}>
            <div style={{ fontSize: 13, color: '#5B6B7D' }}>كود الدفع</div>
            <div style={S.refNum}>{payCode.code}</div>
          </div>
          {payCode.billReference && (
            <div style={{ ...S.ref, background: '#eef6ef', borderColor: '#1e8449', marginTop: 10 }}>
              <div style={{ fontSize: 13, color: '#5B6B7D' }}>مرجع الدفع</div>
              <div style={{ ...S.refNum, color: '#1e8449' }}>{payCode.billReference}</div>
            </div>
          )}
          {payCode.checkoutUrl && (
            <button style={S.btn} onClick={() => { window.location.href = payCode.checkoutUrl; }}>
              التالي: تأكيد الدفع بالمحفظة
            </button>
          )}
          {onClose && (
            <button style={{ ...S.btn, background: '#fff', color: '#0F2027', border: '1px solid #d8dee8', marginTop: 8 }} onClick={onClose}>إغلاق</button>
          )}
        </div>
      </div>
    );
  }

  if (options.length === 0) {
    return (
      <div style={S.wrap}>
        <div style={S.card}>
          <h2 style={S.h2}>لا توجد وسيلة دفع متاحة</h2>
          <p style={S.sub}>لم يُفعّل الأدمن أي وسيلة دفع لهذا المقرر بعد.</p>
          {onClose && <button style={S.btn} onClick={onClose}>إغلاق</button>}
        </div>
      </div>
    );
  }

  return (
    <div style={S.wrap}>
      <div style={S.card}>
        <h2 style={S.h2}>اختر وسيلة الدفع</h2>
        <p style={S.sub}>المبلغ: {Number(coursePrice) || 0} {currency}</p>

        {options.map((o) => {
          const active = sel && sel.gateway === o.gateway && sel.method === o.method;
          const lbl = optionLabel(o);
          return (
            <div key={`${o.gateway}-${o.method}`} style={S.opt(active)} onClick={() => setSel(o)}>
              <input type="radio" checked={!!active} readOnly style={{ accentColor: '#1e8449' }} />
              <div>
                <div style={S.optTitle}>{lbl.title}</div>
                <div style={S.optDesc}>{lbl.desc}</div>
              </div>
            </div>
          );
        })}

        {sel?.gateway === 'paymob' && sel?.method === 'wallet' && (
          <input style={S.input} placeholder="رقم المحفظة (مثل 01012345678)"
            value={walletNumber} onChange={(e) => setWalletNumber(e.target.value)}
            inputMode="numeric" dir="ltr" />
        )}

        {error && <div style={S.err}>{error}</div>}

        <button style={S.btn} onClick={pay} disabled={busy || !sel}>
          {busy ? 'جارٍ التحويل…' : sel?.gateway === 'wallet' ? 'احصل على تعليمات التحويل' : sel?.method === 'kiosk' ? 'الحصول على مرجع الكشك' : 'ادفع الآن'}
        </button>
      </div>
    </div>
  );
}
