/**
 * v106 — عميل Paymob Payout (وضع التنفيذ اليدوي + جاهزية sandbox/live)
 * ============================================================
 * ثلاثة أوضاع يضبطها المالك عبر PAYMOB_PAYOUT_MODE:
 *   - 'manual' (الافتراضي) : المنصة تبني وتعتمد الدفعة، ويرصد العناصر SUBMITTED،
 *                            ثم ينفّذها المالك يدويًا في لوحة Paymob ويسجّل النتيجة.
 *                            وضع إنتاجي حقيقي يستعمل حتى توقيع اتفاقية Pout الحية.
 *   - 'sandbox' : نداء API Paymob Pout على بيئة الاختبار (جاهز، يُفعّل بمفتاح sandbox).
 *   - 'live'    : النداء الحي بعد توقيع اتفاقية Paymob Pout.
 *
 * 🔓 تفعيل لاحق: عند توقيع الاتفاقية، اضبط
 *      PAYMOB_PAYOUT_MODE=live
 *      PAYMOB_PAYOUT_API_KEY=...   PAYMOB_PAYOUT_HMAC_SECRET=...
 * ونفّذ فرع submitToPaymob() للبروفايدر — الباقي (القيود/الحالات/المطابقة) يعمل دون تغيير.
 *
 * حدود القنوات المصرية (تُحترم مسبقًا عند البناء لا عند الإرسال):
 *   MOBILE_WALLET / BANK_CARD : 60,000 ج.م للعملية واليوم، 200,000 ج.م شهريًا.
 *   INSTANT_BANK              : 60,000 ج.م للعملية.
 *   EGYPT_POST                : 50,000 ج.م للعملية.
 */
import crypto from 'node:crypto';

export const PAYOUT_MODE = () => (process.env.PAYMOB_PAYOUT_MODE || 'manual').toLowerCase();

export const CHANNEL_LIMITS = {
  MOBILE_WALLET: 60000,
  BANK_CARD: 60000,
  INSTANT_BANK: 60000,
  EGYPT_POST: 50000,
};

export const MOBILE_PROVIDERS = ['VODAFONE_CASH', 'ORANGE_CASH', 'ETISALAT_CASH', 'BANK_WALLET'];

/** التحقق من صحة بيانات حساب التحويل قبل البناء. */
export function validateAccount(acc) {
  const ch = acc?.channel;
  if (!ch || !CHANNEL_LIMITS[ch]) return { ok: false, error: 'invalid_channel' };
  if (!acc?.accountNumber || !acc?.holderName) return { ok: false, error: 'missing_fields' };
  if (ch === 'MOBILE_WALLET' && !MOBILE_PROVIDERS.includes(acc?.provider)) {
    return { ok: false, error: 'invalid_mobile_provider' };
  }
  if (ch === 'EGYPT_POST' && !acc?.nationalId) return { ok: false, error: 'national_id_required' };
  if ((ch === 'BANK_CARD' || ch === 'INSTANT_BANK') && !acc?.bankCode) {
    return { ok: false, error: 'bank_code_required' };
  }
  return { ok: true };
}

/**
 * قسم مبلغ المدرس على عناصر متتالية لا تتجاوز حد القناة —
 * دفعة تتجاوز الحد تُقسَّم آليًا دون تدخل يدوي.
 * @returns {array} [{ teacherId, accountId, amount, channel }] قائمة عناصر
 */
export function splitByChannelLimit(teacherId, acc, amount) {
  const limit = CHANNEL_LIMITS[acc.channel] || 60000;
  const amt = Math.round(Number(amount) * 100) / 100;
  const items = [];
  let remaining = amt;
  while (remaining > 0) {
    const chunk = Math.min(remaining, limit);
    items.push({ teacherId, accountId: acc.id, amount: Math.round(chunk * 100) / 100, channel: acc.channel });
    remaining = Math.round((remaining - chunk) * 100) / 100;
  }
  return items;
}

/**
 * تنفيذ دفعة وفق الوضع:
 *  - manual : يضع كل عنصر SUBMITTED ويعيد قائمة بانتظار نتيجة المالك.
 *  - sandbox/live : (كعب جاهز) نداء Paymob Pout API لكل عنصر وإرجاع providerRef.
 * @param {array} items  عناصر PayoutItem (status=PENDING) من الدفعة.
 * @param {object} ctx   { batchNumber }
 * @returns {object} { mode, submitted:[itemId,...], refs?:[{itemId,providerRef}], note }
 */
export async function submitBatch(items, ctx = {}) {
  const mode = PAYOUT_MODE();
  if (mode === 'manual') {
    // الوضع الوسيط: نُعلّم SUBMITTED وينتظر كل عنصر إدخال نتيجة يدوي
    return { mode: 'manual', submitted: items.map((i) => i.id), note: 'mark SUBMITTED — owner records result manually in Paymob dashboard' };
  }
  // sandbox / live — البنية جاهزة، النداء الفعلي يُفعّل عند توقيع الاتفاقية
  if (!process.env.PAYMOB_PAYOUT_API_KEY) {
    return { mode, submitted: items.map((i) => i.id), note: 'API key not set — falling back to manual result entry' };
  }
  // 🔓 تفعيل لاحق: نفّذ submitToPaymob(item) هنا لكل عنصر وأعد providerRef
  return { mode, submitted: items.map((i) => i.id), note: 'Paymob Payout API integration pending activation — manual result entry active' };
}

/**
 * توثيق ويبهوك نتائج التحويل (Paymob Disbursement callback) —
 * نفس نمط verifyPaymobHmac في payments.js (timingSafeEqual + 403 عند الفساد).
 * يُستخدم في مسار /api/payments/webhook/paymob-pout (يُضاف عند التفعيل).
 */
export const PAYOUT_HMAC_FIELDS = [
  'payout_id', 'beneficiary_name', 'amount', 'currency',
  'status', 'reference', 'error', 'created_at',
];

export function buildPayoutHmacString(obj, fields) {
  return fields.map((f) => {
    const v = obj?.[f];
    if (v == null) return '';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return String(v);
  }).join('');
}

export function verifyPayoutResultHmac(obj, received, secret) {
  const got = String(received || '').toLowerCase().trim();
  if (!got || !secret) return { ok: false };
  const expected = crypto.createHmac('sha512', String(secret))
    .update(buildPayoutHmacString(obj, PAYOUT_HMAC_FIELDS))
    .digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? { ok: true } : { ok: false };
}
