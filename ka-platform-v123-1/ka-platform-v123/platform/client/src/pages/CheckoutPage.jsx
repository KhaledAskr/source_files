import { useState, useEffect } from 'react';
import { useLang } from '../contexts/LangContext';
import { useToast } from '../contexts/ToastContext';
// v122.3 — اسم المنصة يظهر بدل اسم صاحب المحفظة على كل واجهات الطالب
import { useData } from '../contexts/DataContext';
// v120 — عبر financeApi: قائمة الوسائل مع courseId (مطابقة أدمن المقرر) + checkout بmethod/walletNumber
import { financeApi } from '../lib/financeApi';
// v120 — رسالة خطأ نصية دائماً (علاج Minified React error #31 — جسم منصة الاستضافة قد يعيد error ككائن)
import { apiErrorMessage } from '../lib/api';
// v61 — نافذة تفعيل كود الوصول الفردي
import AccessCodeModal from '../components/AccessCodeModal';

/**
 * CheckoutPage — v120 إعادة بناء كاملة لصفحة إتمام الدفع
 * =====================================================================
 * كانت النسخة القديمة (من زمن Stripe) تدعم فقط استجابة checkoutUrl —
 * فمع «المحفظة المباشرة» (v112) كانت تعرض «خطأ: no checkout URL» ولا
 * تُكمل العملية، ومع تعطّل بوابة لصالح أدمن المقرر كانت تخلط بوابات
 * المالك (القائمة تُطلب بلا courseId) مع تحقق الخادم من أدمن المقرر.
 *
 * v120 يدعم كل مسارات الخادم الفعلية:
 *   - المحفظة المباشرة (v112): تعليمات التحويل + كود الدفع + نسخ + انتظار تأكيد الإدارة.
 *   - كود الدفع (v111): شاشة الكود قبل التوجّه (Paymob/Stripe) أو بعدها.
 *   - Paymob متعدد الوسائل (v109): بطاقة iframe / محفظة إلكترونية / كشك bill_reference.
 *   - Stripe: تحويل checkoutUrl كما كان.
 *   - «لديك كود وصول؟» (v61) كما هي.
 * وكل رسائل الخطأ عبر apiErrorMessage — نص دائماً، بلا انهيار #31.
 */

// خيارات الوسائل: { gateway, method, direct?, gw? } — method فقط لبوابة Paymob
function buildOptions(gateways) {
  const options = [];
  (gateways || []).forEach((g) => {
    if (g.name === 'wallet') {
      options.push({ gateway: 'wallet', method: 'wallet', direct: true, gw: g });
    } else if (g.name === 'paymob') {
      const m = g.methods || {};
      if (m.card) options.push({ gateway: 'paymob', method: 'card', gw: g });
      if (m.wallet) options.push({ gateway: 'paymob', method: 'wallet', gw: g });
      if (m.kiosk) options.push({ gateway: 'paymob', method: 'kiosk', gw: g });
    } else if (g.name === 'stripe') {
      options.push({ gateway: 'stripe', method: 'card', gw: g });
    }
  });
  return options;
}

export default function CheckoutPage({ course, onSuccess, onCancel }) {
  const { lang, t } = useLang();
  const { show } = useToast();
  // v122.3 — اسم المنصة يظهر بدل اسم صاحب المحفظة على كل واجهات الطالب
  // v122.7 — getAllCourses لتصحيح السعر حين يصل كائن المقرر بلا priceNumeric
  const { settings, getAllCourses } = useData();
  // v122.3 — المُستلِم المُعلن هو المنصة (لا يصل اسم صاحب المحفظة من الخادم أصلاً)
  const platformLabel = settings?.platformName?.[lang] || (lang === 'ar' ? 'المنصة' : 'the platform');

  const [gateways, setGateways] = useState([]);
  // v122.6 — سبب القائمة الفارغة من الخادم (walletDisabled / walletMasterOff / gatewayPermission / none)
  const [emptyReason, setEmptyReason] = useState(null);
  // v122.7 — خريطة أرقام المحفظة العامة (wallet-brief) كبديل حين تعود القائمة فارغة:
  // الرقم يظهر للطالب رغم تعطيل الوسيلة (مع تنبيه) بدل شاشة عمياء بلا أي رقم.
  const [brief, setBrief] = useState(null);
  // v122.7 — تصحيح السعر: كائن المقرر من «مقرراتي» (enrollments) يصل بلا priceNumeric
  // فكانت الشاشة تعرض 0 EGP رغم سعر المقرر الصحيح في قاعدة البيانات.
  const [priceOverride, setPriceOverride] = useState(null);
  const [flags, setFlags] = useState({ walletOnly: false, walletEnabled: true, paymentCodeEnabled: false });
  const [sel, setSel] = useState(null); // { gateway, method, direct, gw }
  const [loading, setLoading] = useState(true);

  // مراحل ما بعد بدء الدفع
  const [stage, setStage] = useState('select'); // select | wallet | code | kiosk
  const [walletInfo, setWalletInfo] = useState(null); // { payeeNumber, platformName, provider, paymentCode, amount, currency, paymentId }
  const [codeInfo, setCodeInfo] = useState(null); // { code, checkoutUrl, billReference }
  const [kioskRef, setKioskRef] = useState(null); // { billReference }

  const [walletNumber, setWalletNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [inlineErr, setInlineErr] = useState('');
  const [copied, setCopied] = useState('');
  const [showCodeModal, setShowCodeModal] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    financeApi.listCheckoutGateways(course?.id)
      .then((data) => {
        if (!alive) return;
        const gws = data?.gateways || [];
        setGateways(gws);
        setEmptyReason(gws.length === 0 ? (data?.emptyReason || null) : null); // v122.6
        setFlags({
          walletOnly: !!data?.walletOnly,
          walletEnabled: data?.walletEnabled !== false,
          paymentCodeEnabled: !!data?.paymentCodeEnabled,
        });
        // الافتراضي: المحفظة المباشرة أولًا ثم Paymob بطاقة ثم محفظة Paymob ثم كشك ثم Stripe
        const opts = buildOptions(gws);
        setSel(opts.find((o) => o.gateway === 'wallet')
          || opts.find((o) => o.gateway === 'paymob' && o.method === 'card')
          || opts.find((o) => o.gateway === 'paymob' && o.method === 'wallet')
          || opts.find((o) => o.gateway === 'paymob' && o.method === 'kiosk')
          || opts[0] || null);
      })
      .catch((err) => {
        if (!alive) return;
        if (err?.response?.status !== 401) show(apiErrorMessage(err, t('loadGatewaysFailed')), 'error');
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // show & t مستبعدتان عمداً لكسر حلقة إعادة التحميل اللانهائية
  }, [course?.id]);

  // v122.7 — خريطة أرقام المحفظة (عام — بلا اسم صاحب المحفظة)؛ الفشل محايد
  useEffect(() => {
    let alive = true;
    financeApi.getWalletBrief()
      .then((d) => { if (alive && d && typeof d.wallets === 'object') setBrief(d.wallets || {}); })
      .catch(() => { if (alive) setBrief({}); });
    return () => { alive = false; };
  }, [course?.id]);

  // v122.7 — السعر الموثوق: إن وصل كائن المقرر بلا سعر رقمي تُجلب قائمة المقررات
  // العامة (نقطة واحدة كما في التصفح) ويُعتمد سعرها — فيختفي «0 EGP» الزائف.
  useEffect(() => {
    setPriceOverride(null);
    const base = Number(course?.priceNumeric ?? course?.price ?? 0) || 0;
    if (base > 0 || !course?.id || typeof getAllCourses !== 'function') return;
    let alive = true;
    getAllCourses()
      .then((cs) => {
        if (!alive) return;
        const c = (Array.isArray(cs) ? cs : []).find((x) => x?.id === course.id);
        const p = Number(c?.priceNumeric ?? c?.price ?? 0) || 0;
        if (p > 0) setPriceOverride(p);
      })
      .catch(() => { /* محايد — يبقى السعر الظاهر كما وصل */ });
    return () => { alive = false; };
    // getAllCourses مستبعدة عمداً (هوية مستقرة، وإلا حلقة لا نهائية)
  }, [course?.id]);

  const amount = priceOverride ?? ((Number(course?.priceNumeric ?? course?.price ?? 0) || 0));
  const currency = course?.currency || 'EGP';
  const options = buildOptions(gateways);
  // v122.2 — إشعار رقم المحفظة: بيانات المحفظة المباشرة (رقم/اسم/موفّد) من قائمة الوسائل —
  // تُعرض للطالب فور فتح صفحة المقرر، قبل بدء الدفع، ليعرف الرقم الذي سيحوّل عليه.
  const walletGw = (gateways || []).find((g) => g?.name === 'wallet') || null;
  // v122.7 — حين تكون قائمة الوسائل فارغة كلياً: بطاقة رقم المحفظة من wallet-brief
  // (الخادم v122.7 يتضمّن الوسائل المعطّلة بعلامة active:false — الرقم يظهر مع تنبيه)
  const briefWallet = !walletGw && brief && course?.id ? (brief[course.id] || null) : null;

  async function copyText(v, tag) {
    try {
      await navigator.clipboard.writeText(String(v || ''));
      setCopied(tag);
      show(t('copied'), 'success');
      setTimeout(() => setCopied(''), 1800);
    } catch { /* المتصفح يمنع الحافظة — يبقى النص ظاهراً للنسخ اليدوي */ }
  }

  async function handlePay() {
    setInlineErr('');
    // v122.9 — الزر لا يُعمى أبداً: بلاغ المالك «عند الضغط على ادفع الآن لا يحدث
    // أي استجابة ولا يظهر رقم المحفظة» سببه تعطيل الزر كلياً حين القائمة فارغة.
    // الآن بلا وسائل مفعّلة يتحول الضغط إلى «تحويل يدوي» على رقم محفظة المنصة
    // (من wallet-brief أو صف وسيلة معطّلة) — شاشة تعرض الرقم والمبلغ بلا تسجيل
    // دفع فعلي (بلا زر «تم التحويل» بلا وهم نجاح)؛ وإن لم يوجد رقم يظهر خطأ واضح.
    if (!sel) {
      const manualNumber = briefWallet?.number || walletGw?.payeeNumber || null;
      if (manualNumber) {
        setWalletInfo({
          payeeNumber: manualNumber,
          platformName: platformLabel,
          provider: briefWallet?.provider || walletGw?.provider || null,
          paymentCode: null,
          amount,
          currency,
          paymentId: null,
          manual: true, // بلا سجل دفع فعلي — لا زر «تم التحويل»
        });
        setStage('wallet');
        return;
      }
      setInlineErr(t('noGatewaysContactAdmin'));
      show(t('noGatewaysContactAdmin'), 'error');
      return;
    }
    // رقم المحفظة إلزامي فقط لمحفظة Paymob (الوسيلة المباشرة لا تحتاجه)
    if (sel.gateway === 'paymob' && sel.method === 'wallet'
        && String(walletNumber).replace(/\D/g, '').length < 10) {
      setInlineErr(t('invalidWalletNumber'));
      return;
    }
    setBusy(true);
    try {
      const r = await financeApi.checkout(
        course.id,
        sel.gateway,
        sel.method,
        (sel.gateway === 'paymob' && sel.method === 'wallet') ? walletNumber : undefined,
      );
      // v112 — المحفظة المباشرة: بلا redirect — اعرض تعليمات التحويل وكود الدفع
      if (r?.direct === true || r?.gateway === 'wallet') {
        setWalletInfo({
          payeeNumber: r.walletPayeeNumber || sel.gw?.payeeNumber || null,
          platformName: platformLabel,
          provider: r.walletProvider || sel.gw?.provider || null,
          paymentCode: r.paymentCode || null,
          amount: Number(r.amount ?? amount) || 0,
          currency: r.currency || currency,
          paymentId: r.paymentId || null,
        });
        setStage('wallet');
        return;
      }
      // v111 — كود الدفع يُعرض أولاً (يُسلَّم أيضاً بالبريد) ثم التوجّه عند الضغط
      if (r?.paymentCode) {
        setCodeInfo({ code: r.paymentCode, checkoutUrl: r.checkoutUrl || null, billReference: r.billReference || null });
        setStage('code');
        return;
      }
      // v109 — الكشك: مرجع دفع يُدفع به نقداً
      if (sel.method === 'kiosk' && r?.billReference) {
        setKioskRef({ billReference: r.billReference });
        setStage('kiosk');
        return;
      }
      // البوابات ذات الرابط (بطاقة Paymob iframe / Stripe Checkout)
      if (r?.checkoutUrl) {
        show(t('redirectToPayment'), 'success');
        window.location.href = r.checkoutUrl;
        return;
      }
      setInlineErr(t('checkoutStartFailed'));
    } catch (err) {
      // v120 — نص دائماً عبر apiErrorMessage (بلا كائنات → بلا انهيار React #31)
      const msg = apiErrorMessage(err, t('checkoutStartFailed'));
      setInlineErr(msg);
      show(msg, 'error');
    } finally {
      setBusy(false);
    }
  }

  // ---------- المراحل النهائية بعد بدء الدفع ----------

  if (stage === 'wallet' && walletInfo) {
    return (
      <div className="min-h-screen bg-surface py-10 px-6">
        <div className="max-w-2xl mx-auto">
          <div className="card-flat overflow-hidden">
            <div className="bg-gradient-to-br from-pri to-acc p-8 text-white">
              <h1 className="text-2xl font-black mb-2">
                <i className="fas fa-mobile-screen-button me-2" />{t(walletInfo.manual ? 'walletManualTitle' : 'walletDoneTitle')}
              </h1>
              {/* v122.9 — الوضع اليدوي: شرح أسباب عدم التفعيل بدل وعد التسجيل الآلي */}
              <p className="text-white/70 text-sm">{t(walletInfo.manual ? 'walletInactiveNote' : 'walletDoneHint')}</p>
            </div>
            <div className="p-6 space-y-4">
              <div className="flex items-center justify-between bg-pri-50 rounded-2xl px-5 py-4">
                <span className="font-bold text-dark">{t('amountLabel')}</span>
                <span className="text-2xl font-black text-pri">{walletInfo.amount} {walletInfo.currency}</span>
              </div>

              {walletInfo.provider && (
                <p className="text-sm text-muted"><i className="fas fa-building-columns me-2" />{t('walletProvider')}: {walletInfo.provider}</p>
              )}

              <div className="border-2 border-em2/40 bg-em2-50 rounded-2xl p-5 text-center">
                <p className="text-sm font-bold text-dark mb-1">{t('walletPayeeNumber')}</p>
                {walletInfo.payeeNumber ? (
                  <>
                    <p className="text-3xl font-black text-em2 tracking-wider" dir="ltr">{walletInfo.payeeNumber}</p>
                    <button onClick={() => copyText(walletInfo.payeeNumber, 'payee')} className="btn btn-ghost btn-sm mt-2">
                      <i className={`fas ${copied === 'payee' ? 'fa-check' : 'fa-copy'} me-1`} />
                      {copied === 'payee' ? t('copied') : t('copy')}
                    </button>
                  </>
                ) : (
                  <p className="text-rose2 font-bold">{t('walletNotConfigured')}</p>
                )}
                {walletInfo.platformName && (
                  <p className="text-sm text-muted mt-2"><i className="fas fa-graduation-cap me-1" />{t('walletPlatformLabel')}: {walletInfo.platformName}</p>
                )}
              </div>

              {walletInfo.paymentCode && (
                <div className="border-2 border-amber-300 bg-amber-50 rounded-2xl p-5 text-center">
                  <p className="text-sm font-bold text-dark mb-1">{t('paymentCodeLabel')}</p>
                  <p className="text-3xl font-black text-amber-600 tracking-widest" dir="ltr">{walletInfo.paymentCode}</p>
                  <button onClick={() => copyText(walletInfo.paymentCode, 'code')} className="btn btn-ghost btn-sm mt-2">
                    <i className={`fas ${copied === 'code' ? 'fa-check' : 'fa-copy'} me-1`} />
                    {copied === 'code' ? t('copied') : t('copy')}
                  </button>
                  <p className="text-xs text-muted mt-2">{t('paymentCodeRefHint')}</p>
                </div>
              )}

              {walletInfo.manual ? (
                <div className="border border-amber-300 bg-amber-50 rounded-2xl px-5 py-3">
                  <p className="text-xs font-bold text-amber-800 leading-relaxed text-center">
                    <i className="fas fa-circle-info me-1" />{t('walletManualNote')}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-muted text-center">
                  <i className="fas fa-clock me-1" />{t('waitingConfirmNote')}
                </p>
              )}
            </div>
            <div className="p-6 border-t border-gray-100 flex gap-3">
              {walletInfo.manual ? (
                <button onClick={onCancel} className="btn btn-pri flex-1">{t('cancel')}</button>
              ) : (
                <>
                  <button onClick={onSuccess} className="btn btn-pri flex-1">
                    <i className="fas fa-check me-2" />{t('transferredBtn')}
                  </button>
                  <button onClick={onCancel} className="btn btn-ghost flex-1">{t('cancel')}</button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (stage === 'code' && codeInfo) {
    return (
      <div className="min-h-screen bg-surface py-10 px-6">
        <div className="max-w-2xl mx-auto">
          <div className="card-flat overflow-hidden">
            <div className="bg-gradient-to-br from-pri to-acc p-8 text-white">
              <h1 className="text-2xl font-black mb-2"><i className="fas fa-key me-2" />{t('paymentCodeLabel')}</h1>
              <p className="text-white/70 text-sm">{t('paymentCodeRefHint')}</p>
            </div>
            <div className="p-6 space-y-4">
              <div className="border-2 border-amber-300 bg-amber-50 rounded-2xl p-5 text-center">
                <p className="text-4xl font-black text-amber-600 tracking-widest" dir="ltr">{codeInfo.code}</p>
                <button onClick={() => copyText(codeInfo.code, 'code')} className="btn btn-ghost btn-sm mt-2">
                  <i className={`fas ${copied === 'code' ? 'fa-check' : 'fa-copy'} me-1`} />
                  {copied === 'code' ? t('copied') : t('copy')}
                </button>
              </div>
              {codeInfo.billReference && (
                <div className="border-2 border-em2/40 bg-em2-50 rounded-2xl p-5 text-center">
                  <p className="text-sm font-bold text-dark mb-1">{t('billReferenceLabel')}</p>
                  <p className="text-2xl font-black text-em2 tracking-wider" dir="ltr">{codeInfo.billReference}</p>
                </div>
              )}
            </div>
            <div className="p-6 border-t border-gray-100 flex gap-3">
              {codeInfo.checkoutUrl && (
                <button onClick={() => { window.location.href = codeInfo.checkoutUrl; }} className="btn btn-pri flex-1">
                  <i className="fas fa-arrow-right me-2" />{t('nextPayBtn')}
                </button>
              )}
              <button onClick={onCancel} className="btn btn-ghost flex-1">{t('cancel')}</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (stage === 'kiosk' && kioskRef) {
    return (
      <div className="min-h-screen bg-surface py-10 px-6">
        <div className="max-w-2xl mx-auto">
          <div className="card-flat overflow-hidden">
            <div className="bg-gradient-to-br from-pri to-acc p-8 text-white">
              <h1 className="text-2xl font-black mb-2"><i className="fas fa-shop me-2" />{t('kioskRefTitle')}</h1>
              <p className="text-white/70 text-sm">{t('kioskRefHint')}</p>
            </div>
            <div className="p-6">
              <div className="border-2 border-em2/40 bg-em2-50 rounded-2xl p-6 text-center">
                <p className="text-sm font-bold text-dark mb-1">{t('billReferenceLabel')}</p>
                <p className="text-4xl font-black text-em2 tracking-widest" dir="ltr">{kioskRef.billReference}</p>
              </div>
            </div>
            <div className="p-6 border-t border-gray-100">
              <button onClick={onCancel} className="btn btn-pri w-full">{t('cancel')}</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface">
        <div className="text-center">
          <i className="fas fa-spinner fa-spin text-pri text-4xl mb-3" />
          <p className="text-muted">{t('checkout')}...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-surface py-10 px-6">
      <div className="max-w-2xl mx-auto">
        <div className="card-flat overflow-hidden">
          {/* Header */}
          <div className="bg-gradient-to-br from-pri to-acc p-8 text-white">
            <h1 className="text-2xl font-black mb-2">
              <i className="fas fa-credit-card me-2" />{t('checkout')}
            </h1>
            <p className="text-white/70 text-sm">{t('enrollAfterPayment')}</p>
          </div>

          {/* Course summary */}
          <div className="p-6 border-b border-gray-100">
            <div className="flex items-start gap-4">
              {course?.image && (
                <img src={course.image} alt="" className="w-24 h-24 rounded-xl object-cover" />
              )}
              <div className="flex-1">
                <h3 className="font-extrabold text-dark text-lg mb-1">{course?.title?.[lang] || course?.titleAr || ''}</h3>
                <p className="text-muted text-sm">{course?.teacherName?.[lang] || ''}</p>
              </div>
              <div className="text-end">
                <p className="text-2xl font-black text-pri">
                  {amount} <span className="text-sm">{currency}</span>
                </p>
              </div>
            </div>
          </div>

          {/* v122.2 — إشعار برقم تليفون المحفظة التي سيتم الدفع عليها (يظهر فوراً قبل اختيار وسيلة الدفع) */}
          {walletGw && (
            <div className="p-6 border-b border-gray-100">
              <div className="border-2 border-em2/40 bg-em2-50 rounded-2xl p-5 text-center">
                <p className="text-sm font-extrabold text-dark mb-2">
                  <i className="fas fa-mobile-screen-button me-2 text-em2" />{t('walletNoticeTitle')}
                </p>
                {walletGw.payeeNumber ? (
                  <>
                    <p className="text-3xl font-black text-em2 tracking-wider select-all" dir="ltr">{walletGw.payeeNumber}</p>
                    <button onClick={() => copyText(walletGw.payeeNumber, 'notice')} className="btn btn-ghost btn-sm mt-2">
                      <i className={`fas ${copied === 'notice' ? 'fa-check' : 'fa-copy'} me-1`} />
                      {copied === 'notice' ? t('copied') : t('copy')}
                    </button>
                  </>
                ) : (
                  <p className="text-rose2 font-bold">{t('walletNotConfigured')}</p>
                )}
                {(walletGw.provider || platformLabel) && (
                  <div className="text-sm text-muted mt-3 space-y-1">
                    {walletGw.provider && (
                      <p><i className="fas fa-building-columns me-1" />{t('walletProvider')}: <span className="font-bold text-dark">{walletGw.provider}</span></p>
                    )}
                    <p><i className="fas fa-graduation-cap me-1" />{t('walletPlatformLabel')}: <span className="font-bold text-dark">{platformLabel}</span></p>
                  </div>
                )}
                <p className="text-xs text-muted mt-3 leading-relaxed">{t('walletNoticeHint')}</p>
              </div>
            </div>
          )}

          {/* Payment method selection */}
          <div className="p-6">
            <h3 className="font-extrabold text-dark mb-4">{t('choosePayment')}</h3>
            {flags.walletOnly && options.some((o) => o.gateway === 'wallet') && (
              <p className="text-xs text-muted mb-3"><i className="fas fa-circle-info me-1" />{t('walletOnlyNote')}</p>
            )}

            {options.length === 0 ? (
              <div className="text-center py-8">
                {/* v122.7 — رغم فراغ القائمة يظهر رقم محفظة المنصة (إن وُجد) بدل شاشة عمياء */}
                {briefWallet?.number && (
                  <div className="border-2 border-em2/40 bg-em2-50 rounded-2xl p-5 text-center mb-5">
                    <p className="text-sm font-extrabold text-dark mb-2">
                      <i className="fas fa-mobile-screen-button me-2 text-em2" />{t('walletNoticeTitle')}
                    </p>
                    <p className="text-3xl font-black text-em2 tracking-wider select-all" dir="ltr">{briefWallet.number}</p>
                    <button onClick={() => copyText(briefWallet.number, 'brief')} className="btn btn-ghost btn-sm mt-2">
                      <i className={`fas ${copied === 'brief' ? 'fa-check' : 'fa-copy'} me-1`} />
                      {copied === 'brief' ? t('copied') : t('copy')}
                    </button>
                    {(briefWallet.provider || platformLabel) && (
                      <div className="text-sm text-muted mt-3 space-y-1">
                        {briefWallet.provider && (
                          <p><i className="fas fa-building-columns me-1" />{t('walletProvider')}: <span className="font-bold text-dark">{briefWallet.provider}</span></p>
                        )}
                        <p><i className="fas fa-graduation-cap me-1" />{t('walletPlatformLabel')}: <span className="font-bold text-dark">{platformLabel}</span></p>
                      </div>
                    )}
                    {briefWallet.active === false && (
                      <p className="text-xs font-bold text-amber-700 bg-amber-50 border border-amber-300 rounded-xl px-3 py-2 mt-3 leading-relaxed">
                        <i className="fas fa-triangle-exclamation me-1" />{t('walletInactiveNote')}
                      </p>
                    )}
                  </div>
                )}
                <i className="fas fa-wallet text-rose2 text-3xl mb-3" />
                <p className="text-dark font-bold mb-1">{t('noGatewaysTitle')}</p>
                {/* v122.6 — رسالة أدق بحسب السبب الفعلي من الخادم (بدل الرسالة العامة) */}
                <p className="text-muted text-sm">
                  {emptyReason === 'walletDisabled' ? t('noGatewaysWalletDisabled')
                    : emptyReason === 'walletMasterOff' ? t('noGatewaysWalletMasterOff')
                    : t('noGatewaysHint')}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {options.map((o) => {
                  const active = sel && sel.gateway === o.gateway && sel.method === o.method;
                  const label = o.gateway === 'wallet' ? t('payMethodWallet')
                    : (o.gateway === 'paymob' && o.method === 'card') ? t('payMethodCard')
                    : (o.gateway === 'paymob' && o.method === 'wallet') ? t('payMethodWalletGw')
                    : (o.gateway === 'paymob' && o.method === 'kiosk') ? t('payMethodKiosk')
                    : t('payMethodStripe');
                  const desc = o.gateway === 'wallet' ? t('payMethodWalletDesc')
                    : (o.gateway === 'paymob' && o.method === 'card') ? t('payMethodCardDesc')
                    : (o.gateway === 'paymob' && o.method === 'wallet') ? t('payMethodWalletGwDesc')
                    : (o.gateway === 'paymob' && o.method === 'kiosk') ? t('payMethodKioskDesc')
                    : '';
                  const gwName = o.gw?.displayName || '';
                  return (
                    <label
                      key={`${o.gateway}-${o.method}`}
                      className={`flex items-center gap-4 p-4 rounded-2xl border-2 cursor-pointer transition-all ${active ? 'border-pri bg-pri-50' : 'border-gray-200 hover:border-gray-300'}`}
                    >
                      <input
                        type="radio"
                        name="gateway"
                        checked={!!active}
                        onChange={() => { setSel(o); setInlineErr(''); }}
                        className="w-5 h-5"
                      />
                      <div className="w-12 h-12 rounded-xl bg-white border border-gray-200 flex items-center justify-center text-xl shrink-0">
                        {o.gateway === 'wallet' ? (
                          <i className="fas fa-mobile-screen text-em2" />
                        ) : o.gateway === 'paymob' ? (
                          <i className={`fas ${o.method === 'kiosk' ? 'fa-shop' : o.method === 'wallet' ? 'fa-mobile-screen' : 'fa-credit-card'} text-em2`} />
                        ) : (
                          <i className="fab fa-stripe text-pri-light" />
                        )}
                      </div>
                      <div className="flex-1">
                        <p className="font-bold text-dark">{label}{gwName && o.gateway === 'wallet' ? ` — ${gwName}` : ''}</p>
                        <p className="text-xs text-muted">{desc}</p>
                      </div>
                    </label>
                  );
                })}

                {/* رقم محفظة Paymob الإلكترونية — إلزامي لوسيلة محفظة Paymob فقط */}
                {sel?.gateway === 'paymob' && sel?.method === 'wallet' && (
                  <input
                    type="tel"
                    inputMode="numeric"
                    dir="ltr"
                    value={walletNumber}
                    onChange={(e) => setWalletNumber(e.target.value)}
                    placeholder={t('walletNumberPh')}
                    className="w-full py-4 px-5 rounded-2xl bg-white border-2 border-gray-200 text-dark font-bold focus:border-pri transition-all"
                  />
                )}
              </div>
            )}

            {inlineErr && (
              <div className="mt-4 bg-rose2-50 border border-rose2/20 rounded-2xl px-5 py-3">
                <p className="text-rose2-dark text-sm font-bold text-center">
                  <i className="fas fa-exclamation-triangle me-2" />{inlineErr}
                </p>
              </div>
            )}
          </div>

          {/* Footer actions */}
          <div className="p-6 border-t border-gray-100 flex gap-3">
            <button
              onClick={handlePay}
              // v122.9 — الزر لا يُعطَّل بعد الآن حين القائمة فارغة أو بلا اختيار:
              // الضغط يعرض رقم المحفظة اليدوي أو رسالة خطأ واضحة — لا زر ميت.
              disabled={busy}
              className="btn btn-pri flex-1"
            >
              {busy ? (
                <>
                  <i className="fas fa-spinner fa-spin" />{t('redirectToPayment')}
                </>
              ) : (
                <>
                  <i className="fas fa-lock" />{sel?.gateway === 'wallet' ? t('payMethodWallet') : t('payNow')} - {amount} {currency}
                </>
              )}
            </button>
            <button onClick={onCancel} className="btn btn-ghost flex-1">
              {t('cancel')}
            </button>
          </div>

          {/* v61 — التفعيل بكود الوصول الفردي (مسار بديل للدفع) */}
          <div className="p-6 border-t border-gray-100 text-center">
            <button
              onClick={() => setShowCodeModal(true)}
              className="text-pri font-extrabold text-sm hover:underline"
            >
              <i className="fas fa-key me-2" />{t('accessCodeHaveOne')}
            </button>
          </div>
        </div>
      </div>

      {/* v61 — نافذة إدخال الكود الفردي */}
      {showCodeModal && (
        <AccessCodeModal
          course={course}
          onSuccess={() => {
            setShowCodeModal(false);
            onSuccess?.();
          }}
          onCancel={() => setShowCodeModal(false)}
        />
      )}
    </div>
  );
}
