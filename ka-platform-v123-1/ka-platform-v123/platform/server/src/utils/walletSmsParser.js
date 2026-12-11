/**
 * v122 — محلّل رسائل المحافظ المصرية (Wallet SMS Parser)
 * ============================================================
 * «التطبيق غبي والخادم ذكي»: التطبيق يرسل (المرسل + النص + الوقت) فقط،
 * وكل فهم الرسائل يتم هنا — تحسين الأنماط = تحديث خادم فوري بلا تحديث APK.
 *
 * مبادئ:
 *   1. الفلترة: لا تُقبل إلا رسائل مرسليها ضمن قائمة مشغلي المحافظ
 *      (تُقرأ من PayoutSettings.smsSenderFilter JSON، وإن خالية فالقائمة المدمجة).
 *   2. القبول حصراً لرسائل الإيداع الوارد (استلام مبلغ) — رسائل الإرسال/السحب
 *      والاستعلام ورصيد والفشل تُرفض برسالة سبب واضحة (نخشى الوهم: رسالة
 *      «أرسلت X» لا تعني وصول مال إلينا).
 *   3. الاستخراج: المبلغ + رقم العملية + رقم المرسل — بأنماط regex قابلة
 *      للمعايرة من لوحة المالك (كل محفظة نمطها في PayoutSettings.smsParsers
 *      JSON، وإن غاب فالأنماط المدمجة أدناه).
 *   4. لا قرار هنا: التحليل يُعيد بيانات فقط؛ المطابقة والتفعيل في smsBridge.js.
 *
 * الأنماط المدمجة مبنية على الصيغ المعروفة للرسائل الفعلية، والمعايرة
 * الحيّة (لصق رسالة حقيقية → اختبار → تعديل النمط) تصحّح أي اختلاف.
 */
import { getPayoutSettings } from '../routes/activation.js';

/** مرسلو مشغلي المحافظ المعروفون في مصر (رسائل الإيداع تصدر عنهم). */
export const DEFAULT_SENDER_FILTER = [
  'VodafoneCash', 'Vodafone Cash', 'VF Cash', 'VFCash',
  'EtisalatCash', 'Etisalat Cash', 'Etisalat_Cash',
  'OrangeCash', 'Orange Cash',
  'WE Pay', 'WEPay', 'WE Cash',
  'InstaPay', 'Insta Pay', 'InstaPay ',
  'BANK', 'CIB', 'NBE', 'BM Bank', 'AlexBank',
];

/**
 * الأنماط المدمجة لكل عنصر: قبول الرسالة (inbound) + استخراج الحقول.
 *   accept   — regex يطابق رسائل «استلام/إيداع مبلغ» حصراً (reject يستبقيها قبل)
 *   reject   — regex يستبقي رسائل الإرسال/السحب/الشراء/الفشل/الرصيد (تُخزَّن خام بلا تفعيل)
 *   amount   — مجموعة واحدة: رقم المبلغ (فواصل آلاف مقبولة)
 *   ref      — مجموعة واحدة: رقم العملية/المرجع
 *   sender   — (اختياري) رقم محفظة/هاتف المُرسل
 */
export const DEFAULT_PARSERS = {
  vodafone: {
    label: 'فودافون كاش',
    accept: /(?:استلمت|تم استلام|حصلت على|received)[^]{0,60}?(?:EGP|ج\.م|جنيه)/i,
    reject: /(?:أرسلت|تم إرسال|sent|سحبت|بدلت|اشتريت|failed|فشل|رصيدك|balance)/i,
    // المبلغ قبل العملة أو بعدها — رسائل فودافون الفعلية تضع "500.00 EGP" (الرقم أولاً)
    amount: /([\d,]+(?:\.\d{1,2})?)\s*(?:EGP|ج\.م|جنيه)|(?:EGP|ج\.م|جنيه)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ref: /(?:رقم العملية|عملية رقم|ref(?:erence)?(?:\s*no\.?)?|id)\s*[:#]?\s*([A-Z0-9]{4,20})/i,
    sender: /(?:من|from)\s*(?:ال)?(?:رقم\s*)?([01]\d{10})/,
  },
  etisalat: {
    label: 'اتصالات كاش',
    accept: /(?:استلمت|تم استلام|received)[^]{0,60}?(?:EGP|ج\.م|جنيه)/i,
    reject: /(?:أرسلت|تم إرسال|sent|سحبت|فشل|failed|رصيدك|balance)/i,
    amount: /([\d,]+(?:\.\d{1,2})?)\s*(?:EGP|ج\.م|جنيه)|(?:EGP|ج\.م|جنيه)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ref: /(?:رقم العملية|عملية رقم|ref(?:erence)?(?:\s*no\.?)?|id)\s*[:#]?\s*([A-Z0-9]{4,20})/i,
    sender: /(?:من|from)\s*(?:ال)?(?:رقم\s*)?([01]\d{10})/,
  },
  orange: {
    label: 'أورنج كاش',
    accept: /(?:استلمت|تم استلام|received)[^]{0,60}?(?:EGP|ج\.م|جنيه)/i,
    reject: /(?:أرسلت|تم إرسال|sent|سحبت|فشل|failed|رصيدك|balance)/i,
    amount: /([\d,]+(?:\.\d{1,2})?)\s*(?:EGP|ج\.م|جنيه)|(?:EGP|ج\.م|جنيه)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ref: /(?:رقم العملية|عملية رقم|ref(?:erence)?(?:\s*no\.?)?|id)\s*[:#]?\s*([A-Z0-9]{4,20})/i,
    sender: /(?:من|from)\s*(?:ال)?(?:رقم\s*)?([01]\d{10})/,
  },
  we: {
    label: 'WE Pay',
    accept: /(?:استلمت|تم استلام|received)[^]{0,60}?(?:EGP|ج\.م|جنيه)/i,
    reject: /(?:أرسلت|تم إرسال|sent|سحبت|فشل|failed|رصيدك|balance)/i,
    amount: /([\d,]+(?:\.\d{1,2})?)\s*(?:EGP|ج\.م|جنيه)|(?:EGP|ج\.م|جنيه)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ref: /(?:رقم العملية|عملية رقم|ref(?:erence)?(?:\s*no\.?)?|id)\s*[:#]?\s*([A-Z0-9]{4,20})/i,
    sender: /(?:من|from)\s*(?:ال)?(?:رقم\s*)?([01]\d{10})/,
  },
  instapay: {
    label: 'InstaPay',
    accept: /(?:استلمت|تم استلام|received)[^]{0,80}?(?:EGP|ج\.م|جنيه)/i,
    reject: /(?:أرسلت|تم إرسال|sent|سحبت|فشل|failed)/i,
    amount: /([\d,]+(?:\.\d{1,2})?)\s*(?:EGP|ج\.م|جنيه)|(?:EGP|ج\.م|جنيه)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ref: /(?:رقم العملية|IPN|ref(?:erence)?(?:\s*no\.?)?|id)\s*[:#]?\s*([A-Z0-9]{4,24})/i,
    sender: /(?:من|from)\s*(?:ال)?(?:رقم\s*)?([01]\d{10})/,
  },
  generic: {
    label: 'نمط عام (أي مرسل بقائمة الفلترة)',
    accept: /(?:استلمت|تم استلام|received)[^]{0,80}?(?:EGP|ج\.م|جنيه)/i,
    reject: /(?:أرسلت|تم إرسال|sent|سحبت|فشل|failed|رصيدك|balance)/i,
    amount: /(?:EGP|ج\.م|جنيه)\s*([\d,]+(?:\.\d{1,2})?)|([\d,]+(?:\.\d{1,2})?)\s*(?:EGP|ج\.م|جنيه)/i,
    ref: /(?:رقم العملية|عملية رقم|ref(?:erence)?(?:\s*no\.?)?|id)\s*[:#]?\s*([A-Z0-9]{4,24})/i,
    sender: /(?:من|from)\s*(?:ال)?(?:رقم\s*)?([01]\d{9})/,
  },
};

/** تحويل نص النمط (من الإعدادات/المعايرة) إلى RegExp آمن — فشل التحويل = تجاهل النمط. */
function compilePattern(src) {
  if (!src || typeof src !== 'string') return null;
  try {
    const m = src.match(/^\/(.*)\/([imsu]*)$/s);
    if (m) return new RegExp(m[1], m[2] || 'i');
    return new RegExp(src, 'i');
  } catch {
    return null;
  }
}

/** تحميل محلّلات فعّالة: المدمجة + ما دقّقه المالك (smsParsers JSON) فوقها. */
export async function loadEffectiveParsers(tx = null) {
  let custom = {};
  try {
    const s = await getPayoutSettings(tx || undefined);
    if (s?.smsParsers) custom = JSON.parse(s.smsParsers) || {};
  } catch { /* إعدادات غائبة → المدمجة فقط */ }
  const effective = {};
  for (const [key, base] of Object.entries(DEFAULT_PARSERS)) {
    const ov = custom[key] || {};
    effective[key] = {
      label: ov.label || base.label,
      accept: compilePattern(ov.accept) || base.accept,
      reject: compilePattern(ov.reject) || base.reject,
      amount: compilePattern(ov.amount) || base.amount,
      ref: compilePattern(ov.ref) || base.ref,
      sender: compilePattern(ov.sender) || base.sender,
    };
  }
  return effective;
}

/** قائمة الفلترة الفعّالة للمرسلين (المُعرَّفة من المالك تُضاف للمدمجة). */
export async function loadSenderFilter(tx = null) {
  let extra = [];
  try {
    const s = await getPayoutSettings(tx || undefined);
    if (s?.smsSenderFilter) extra = JSON.parse(s.smsSenderFilter) || [];
  } catch { /* لا شيء إضافي */ }
  const all = [...DEFAULT_SENDER_FILTER.map((x) => String(x).toLowerCase())];
  for (const x of extra) {
    const v = String(x || '').trim().toLowerCase();
    if (v && !all.includes(v)) all.push(v);
  }
  return all;
}

function senderAllowed(sender, filter) {
  if (!sender) return false;
  const s = String(sender).trim().toLowerCase();
  return filter.some((f) => s === f || s.includes(f) || f.includes(s));
}

/**
 * تحليل رسالة واحدة.
 * @param {{ sender: string, body: string, receivedAt?: Date|string }} msg
 * @param {object} parsers  ناتج loadEffectiveParsers
 * @param {string[]} filter ناتج loadSenderFilter
 * @returns {{
 *   ok: boolean,
 *   reason?: 'sender_not_allowed'|'not_inbound'|'rejected_pattern'|'no_amount'|'no_ref',
 *   wallet?: string, walletLabel?: string,
 *   amount?: number, ref?: string, senderNumber?: string
 * }}
 */
export function parseWalletSms(msg, parsers, filter) {
  const sender = String(msg?.sender || '').trim();
  const body = String(msg?.body || '').trim();
  if (!sender || !body) return { ok: false, reason: 'empty' };
  if (!senderAllowed(sender, filter)) return { ok: false, reason: 'sender_not_allowed' };

  // جرّب كل المحلّلات؛ أول قبول كامل يفوز (رسالة فودافون قد تحمل ترويسة بنكية).
  let lastPartial = null;
  for (const [key, p] of Object.entries(parsers)) {
    if (p.reject && p.reject.test(body)) continue;   // إرسال/سحب/فشل → ليس إيداعاً
    if (!p.accept || !p.accept.test(body)) continue; // ليست صيغة استلام

    const amountMatch = body.match(p.amount);
    const rawAmount = amountMatch ? (amountMatch[1] || amountMatch[2] || '') : '';
    const amount = parseFloat(String(rawAmount).replace(/,/g, ''));
    // حقل ناقص → نجرّب المحلّل التالي (رسالة InstaPay قد يفهمها نمط فودافون جزئياً
    // لكن IPN: لا يعرفه ref فودافون) — نحفظ أفضل محاولة للسبب إن فشل الجميع.
    if (!amount || !(amount > 0)) { lastPartial = { ok: false, reason: 'no_amount', wallet: key }; continue; }

    const refMatch = body.match(p.ref);
    const ref = refMatch ? (refMatch[1] || '').trim() : '';
    if (!ref) { lastPartial = { ok: false, reason: 'no_ref', wallet: key, amount }; continue; }

    const senderMatch = body.match(p.sender || /$^/);
    return {
      ok: true,
      wallet: key,
      walletLabel: p.label,
      amount,
      ref,
      senderNumber: senderMatch ? (senderMatch[1] || '').trim() : null,
    };
  }
  return lastPartial || { ok: false, reason: 'not_inbound' };
}

/** اختبار نمط على نص (أداة المعايرة) — بلا حفظ، لمعاينة النتيجة قبل التثبيت. */
export function testParser(patterns, body) {
  const compiled = {
    accept: compilePattern(patterns.accept) || DEFAULT_PARSERS[patterns.key]?.accept,
    reject: compilePattern(patterns.reject) || DEFAULT_PARSERS[patterns.key]?.reject,
    amount: compilePattern(patterns.amount) || DEFAULT_PARSERS[patterns.key]?.amount,
    ref: compilePattern(patterns.ref) || DEFAULT_PARSERS[patterns.key]?.ref,
    sender: compilePattern(patterns.sender) || DEFAULT_PARSERS[patterns.key]?.sender,
  };
  return parseWalletSms({ sender: patterns.testSender || 'VodafoneCash', body }, { [patterns.key || 'generic']: compiled }, DEFAULT_SENDER_FILTER.map((x) => x.toLowerCase()));
}
