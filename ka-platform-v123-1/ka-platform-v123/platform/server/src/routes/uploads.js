import { Router } from 'express';
import { v2 as cloudinary } from 'cloudinary';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { materialMaxMb } from '../middleware/upload.js';
import { isCourseStaff, loadCourse } from '../utils/courseAccess.js';
import { configureCloudinary, signedCloudinaryUrl, classifyCloudDenial } from '../utils/cloudDelivery.js';

const router = Router({ mergeParams: true });

/**
 * b12 — GET /api/uploads/delivery-check
 * فحص تشخيصي مباشر لسياسة تسليم حساب Cloudinary (للطاقم فقط).
 *
 * لماذا؟ Cloudinary تمنع افتراضياً تسليم ملفات PDF وZIP على الحسابات
 * الجديدة غير الموثقة (سياسة Untrusted File Access) — الرفع ينجح والتسليم
 * يفشل بـ 401 حتى بالروابط الموقّعة، وهذا سبب «الصفحة البيضاء / HTTP 401»
 * في المعاينة والتحميل رغم صحة كل شيء آخر.
 *
 * الطريقة: رفع PDF صغير (600 بايت) في مجلد _diag ثم محاولة جلبه مباشرة
 * وموقّعاً، ثم حذفه. النتيجة تخبرك فوراً هل الحساب مقيّد وما الإجراء.
 * ملاحظة: بعد رفع القيد من لوحة Cloudinary لا حاجة لإعادة رفع أي ملف —
 * كل المواد القائمة ستعمل فوراً.
 */
router.get('/delivery-check', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), async (req, res) => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || null;
  try {
    const canSign = configureCloudinary(cloudinary);
    if (!canSign) {
      return res.json({
        ok: false,
        configured: false,
        note: 'CLOUDINARY_* env vars are not set — uploads go through the server/local storage.',
      });
    }

    // 1) رفع PDF صغير (التوقيع خادمي — الأسرار لا تُكشف)
    const tinyPdf = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'
    );
    const publicId = `knowledge-academy/_diag/delivery-check-${Date.now()}`;
    const up = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { resource_type: 'image', public_id: publicId, tags: ['ka-diag'] },
        (err, result) => (err ? reject(err) : resolve(result))
      );
      stream.end(tinyPdf);
    });
    const url = up?.secure_url;
    if (!url) return res.status(500).json({ ok: false, configured: true, error: 'upload returned no URL' });

    // 2) محاولة جلبه مباشرة (كما يفعل المتصفح) وتوقيعاً (كما تفعل المنصة)
    const plain = await fetch(url, { headers: { Range: 'bytes=0-1' }, redirect: 'manual' }).catch((e) => ({ status: 0, headers: new Map(), error: e }));
    const plainStatus = plain.status;
    const xCldError = (plain.headers?.get?.('x-cld-error') || '') + '';
    const signed = signedCloudinaryUrl(cloudinary, url, {}) || url;
    const sProbe = await fetch(signed, { headers: { Range: 'bytes=0-1' }, redirect: 'manual' }).catch(() => ({ status: 0, headers: new Map() }));
    const signedStatus = sProbe.status;
    const restricted = classifyCloudDenial(plainStatus, xCldError) === 'restricted-media' || plainStatus === 401 || sProbe.status === 401;

    // 3) تنظيف المورد التجريبي (best-effort)
    try { await cloudinary.uploader.destroy(publicId, { resource_type: 'image' }); } catch { /* غير حرج */ }

    return res.json({
      ok: true,
      configured: true,
      cloudName,
      restricted,
      plainStatus,
      signedStatus,
      xCldError: xCldError || null,
      recommendation: restricted
        ? 'الحساب مقيّد: فعّل تسليم PDF وZIP من console.cloudinary.com → Settings → Security (قد يتطلب توثيق الحساب). بعد التفعيل أعد الفحص — لا حاجة لإعادة رفع الملفات.'
        : 'التسليم يعمل — إن استمرت مشكلة مع ملف بعينه فجرّب إعادة رفعه.',
    });
  } catch (err) {
    console.error('Delivery check error:', err);
    return res.status(500).json({ ok: false, configured: !!cloudName, error: (err?.message || 'delivery check failed').slice(0, 200) });
  }
});

/**
 * v4.5 — توقيع الرفع المباشر إلى Cloudinary (Direct Upload)
 *
 * لماذا هذا الراوتر؟
 *   على Vercel يمر كل الطلب عبر Lambda بحد صارم لحجم الجسم (~4.5MB)،
 *   والقرص مؤقت. الرفع المباشر يتجاوز الاثنين: المتصفح يرفع الملف
 *   إلى Cloudinary مباشرة بتوقيع صادر من هنا، ثم يسجّل المادة عبر
 *   POST /api/courses/:id/materials بصيغة JSON. لا تُكشف مفاتيح
 *   API_SECRET إطلاقاً — التوقيع يُحسب في الخادم.
 *
 * GET /api/uploads/signature?courseId=...&fileName=...
 *   → الطاقم فقط (معلم أساسي/مشارك، أدمن بنطاقه، مالك).
 *   → بدون CLOUDINARY_* يعيد { enabled:false } فتعود الواجهة للرفع
 *     العادي عبر الخادم.
 */

router.get('/signature', requireAuth, requireRole('ADMIN', 'TEACHER', 'OWNER'), async (req, res) => {
  try {
    const enabled = !!(
      process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
    );

    if (!enabled) {
      return res.json({ enabled: false, maxMb: materialMaxMb });
    }

    // التحقق أن مَن طلب التوقيع يملك إدارة هذا المقرر فعلاً
    const { courseId } = req.query;
    if (!courseId) return res.status(400).json({ error: 'courseId is required' });
    const course = await loadCourse(String(courseId));
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (!(await isCourseStaff(req.user, course))) {
      return res.status(403).json({ error: 'You cannot manage this course content' });
    }

    const folder = 'knowledge-academy/materials';
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = cloudinary.utils.api_sign_request(
      { timestamp, folder },
      process.env.CLOUDINARY_API_SECRET
    );

    return res.json({
      enabled: true,
      cloudName: process.env.CLOUDINARY_CLOUD_NAME,
      apiKey: process.env.CLOUDINARY_API_KEY,
      timestamp,
      signature,
      folder,
      maxMb: materialMaxMb,
    });
  } catch (err) {
    console.error('Upload signature error:', err);
    return res.status(500).json({ error: 'Failed to prepare the upload' });
  }
});

export default router;
