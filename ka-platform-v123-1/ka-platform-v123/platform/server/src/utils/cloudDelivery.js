// ---------------------------------------------------------------------------
// cloudDelivery.js — b12: أدوات تسليم Cloudinary المشتركة بين المسارات
//
// الجذر النهائي لكل أعطال «المعاينة/التحميل» منذ v8 حتى v11:
//   حساب Cloudinary الجديد (rza90tjq) خاضع لسياسة «Untrusted File Access /
//   Restricted media types» — Cloudinary تمنع افتراضياً تسليم ملفات PDF وZIP
//   على الحسابات الجديدة غير الموثقة. القياس الحي (b12):
//     PNG  → 200     DOCX(raw) → 206
//     PDF  → 401 x-cld-error: "deny or ACL failure"   (موقّعاً وغير موقّع!)
//     ZIP  → 401 x-cld-error: "Untrusted File Access"
//   أي أن التوقيع الصحيح (b10/b11) لا يتجاوز القيد — الرفض من الـ CDN نفسه.
//
// لذلك b12 يجعل الفشل **مفهوماً وقابلاً للإصلاح** بدل الصفحة البيضاء/401:
//   - classifyCloudDenial: يتعرف على بصمة القيد من x-cld-error
//   - probeCloudDelivery: فحص رخيص (Range: bytes=0-1) قبل تسليم الرابط
//   - رسائل عربية/إنجليزية واضحة مع خطوات رفع القيد من لوحة Cloudinary
// ---------------------------------------------------------------------------

/** بصمة قيد الأنواع المقيّدة (PDF/ZIP) في x-cld-error */
export function classifyCloudDenial(status, xCldError) {
  const e = String(xCldError || '');
  if (!e) return null;
  if (/untrusted file access|restricted|deny or acl|acl failure|access control/i.test(e)) {
    return 'restricted-media';
  }
  return null;
}

/**
 * فحص رخيص لتسليم رابط سحابي: يطلب أول بايتين فقط.
 * يعيد { ok, status, restricted, xCldError } — ok=true عند 200/206.
 * أي فشل شبكي يعيد { ok:false, status:0, restricted:false, error }
 */
export async function probeCloudDelivery(url) {
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-1' }, redirect: 'manual' });
    const xCldError = r.headers.get('x-cld-error') || '';
    return {
      ok: r.status === 200 || r.status === 206,
      status: r.status,
      restricted: classifyCloudDenial(r.status, xCldError) === 'restricted-media',
      xCldError,
    };
  } catch (e) {
    return { ok: false, status: 0, restricted: false, error: e?.message || 'network error' };
  }
}

/** ضبط SDK من متغيرات البيئة — true عند توفر الأسرار الثلاثة */
export function configureCloudinary(sdk) {
  if (
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET
  ) {
    sdk.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
    return true;
  }
  return false;
}

/** بناء رابط تسليم موقّع من رابط Cloudinary المخزن (image/video/raw) */
export function signedCloudinaryUrl(sdk, storedUrl, { forDownload = false } = {}) {
  // https://res.cloudinary.com/<cloud>/<rtype>/upload/[v<ver>/]<public_id>[.<ext>]
  const m = String(storedUrl).match(
    /^https:\/\/res\.cloudinary\.com\/[^/]+\/(image|video|raw)\/upload\/(v(\d+)\/)?(.+?)(?:\.([a-zA-Z0-9]+))?$/
  );
  if (!m) return null;
  const rtype = m[1]; // image | video | raw
  const version = m[3] || null;
  let publicId = m[4];
  const ext = m[5] || null;
  // في raw يكون الامتداد جزءاً من public_id نفسه — لا نفصل عنه ولا نضيف format
  if (rtype === 'raw') publicId = ext ? `${publicId}.${ext}` : publicId;
  const opts = {
    secure: true,
    sign_url: true,
    type: 'upload',
    resource_type: rtype,
    ...(forDownload ? { flags: 'attachment' } : {}),
  };
  if (version) opts.version = version;
  if (rtype !== 'raw' && ext) opts.format = ext;
  try {
    return sdk.utils.url(publicId, opts) || null;
  } catch {
    return null;
  }
}

/** رسالة القيد — عربية (افتراضية) وإنجليزية، مع خطوات الإصلاح */
export const RESTRICTED_MEDIA_MSG_AR =
  'Cloudinary يمنع تسليم ملفات PDF وZIP على الحسابات الجديدة غير الموثقة (سياسة Untrusted File Access). ' +
  'الحل: افتح console.cloudinary.com ثم Settings ← Security وفعّل تسليم PDF وZIP (قد يتطلب توثيق الحساب بإضافة بطاقة دفع أو مراسلة دعم Cloudinary). ' +
  'بعد التفعيل ستعمل المعاينة والتحميل فوراً — لا حاجة لإعادة رفع الملفات. الصور وملفات DOCX تعمل طبيعياً دون هذا القيد.';
export const RESTRICTED_MEDIA_MSG_EN =
  'Cloudinary blocks PDF and ZIP delivery for new unverified accounts (Untrusted File Access policy). ' +
  'Fix: open console.cloudinary.com → Settings → Security and enable PDF/ZIP delivery (may require verifying the account with a payment card or contacting Cloudinary support). ' +
  'Once enabled, preview and download work immediately — no re-upload needed. Images and DOCX files work without this restriction.';
export const DELIVERY_ERROR_MSG_AR =
  'تعذر التحقق من تسليم الملف من التخزين السحابي. حاول مجدداً، وإن استمر فافحص حالة حساب Cloudinary أو أعد رفع الملف.';
export const DELIVERY_ERROR_MSG_EN =
  'Could not verify delivery of this file from cloud storage. Try again; if it persists, check the Cloudinary account status or re-upload the file.';

/** كتلة JSON موحدة لحالة «محجوب» يعيدها /file-url ويتفهمها العميل.
 *  تتضمن url الرابط المجرَّب — يشخص شكل التوقيع من نفس الرد ويستخدمه
 *  الاختبار للتحقق من s--/fl_attachment حتى في حالة الحجب */
export function blockedPayload(reason, { status, xCldError, url } = {}) {
  const restricted = reason === 'restricted-media';
  return {
    mode: 'blocked',
    reason,
    errorCode: restricted ? 'CLOUDINARY_RESTRICTED_MEDIA' : 'CLOUD_DELIVERY_ERROR',
    message: restricted ? RESTRICTED_MEDIA_MSG_AR : DELIVERY_ERROR_MSG_AR,
    messageEn: restricted ? RESTRICTED_MEDIA_MSG_EN : DELIVERY_ERROR_MSG_EN,
    ...(status ? { upstreamStatus: status } : {}),
    ...(xCldError ? { xCldError: String(xCldError).slice(0, 160) } : {}),
    ...(url ? { url: String(url).slice(0, 600) } : {}),
  };
}
