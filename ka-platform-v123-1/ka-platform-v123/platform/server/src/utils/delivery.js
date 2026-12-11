/**
 * v106 — طبقة تسليم أكواد الوصول (قنوات متعددة، قابل للتوسعة)
 * ============================================================
 * طبقة مجردة واحدة deliverAccessCode() توجِّه إلى القنوات المتاحة:
 *   - EMAIL : عبر nodemailer + getSmtpConfig (الموجود في mailer.js منذ v70) — تعمل فورًا.
 *   - SMS   : عبر مزود مصري (كعب الآن) — نقطة تفعيل لاحقة دون مساس المنطق.
 *
 * فشل قناة لا يعطل التسجيل الفوري ولا قيد الدفتر: التسليم غير متسلسل مع المعاملة،
 * يُطلق بعد تثبيت completePaymentAndEnroll (fire-and-forget) ويُحدَّث deliveredAt
 * على كود الوصول عند النجاح. الإخفاق يُسجَّل فقط — ويبقى الكود صالحًا للاستبدال يدويًا.
 *
 * 🔓 نقطة التفعيل اللاحقة (SMS): اضبط متغيرات البيئة
 *      SMS_PROVIDER=unifonic|twilio|infobip
 *      SMS_API_KEY=...   SMS_SENDER=...
 * ثم نفّذ sendSms() للبروفايدر المختار — الباقي يعمل دون تغيير.
 */
import nodemailer from 'nodemailer';
import { getSmtpConfig } from './mailer.js';
import prisma from './prisma.js';

/** هل قناة البريد مُعدّة؟ (للعرض في الشاشات واتخاذ قرار القناة). */
export async function isEmailConfigured(adminId = null) {
  const cfg = await getSmtpConfig(adminId);
  if (cfg?.host) return true;
  return Boolean(process.env.SMTP_HOST);
}

/** هل مزود SMS مُعدّ؟ (false حتى يفعّله المالك). */
export function isSmsConfigured() {
  return Boolean(process.env.SMS_PROVIDER && process.env.SMS_API_KEY);
}

/** القنوات المتاحة الآن — يُستخدم لاختيار deliveryChannel عند توليد الكود. */
export async function availableChannels(adminId = null) {
  const ch = [];
  if (await isEmailConfigured(adminId)) ch.push('EMAIL');
  if (isSmsConfigured()) ch.push('SMS');
  return ch.length ? ch : ['EMAIL']; // افتراضي البريد حتى لو لم يُعدّ (يُخزَّن للإرسال المؤجل)
}

/**
 * إرسال رسالة SMS — كعب جاهز للتفعيل.
 * اليوم: لا مزود → يعيد { ok:false, reason:'SMS_NOT_CONFIGURED' } دون خطأ.
 * لاحقًا: ننفّذ البروفايدر حسب SMS_PROVIDER ويُعاد providerRef.
 */
async function sendSms(phone, message) {
  const provider = process.env.SMS_PROVIDER;
  if (!provider || !process.env.SMS_API_KEY) {
    return { ok: false, reason: 'SMS_NOT_CONFIGURED' };
  }
  // 🔓 تفعيل لاحق — مثال Unifonic (المزود المصري الأشهر):
  //   const r = await fetch('https://api.unifonic.com/rest/SMS/Messages', {...});
  //   return { ok: r.success, providerRef: r.data?.MessageID };
  console.warn('[delivery] SMS provider stub — implement for', provider);
  return { ok: false, reason: 'SMS_PROVIDER_NOT_IMPLEMENTED' };
}

/** بناء ناقل البريد من إعداد SMTP الفعّال (نمط mailer.js). */
async function buildTransport(adminId) {
  const cfg = await getSmtpConfig(adminId);
  const host = cfg?.host || process.env.SMTP_HOST;
  if (!host) return null;
  return {
    transport: nodemailer.createTransport({
      host,
      port: Number(cfg?.port || process.env.SMTP_PORT || 587),
      secure: String(cfg?.secure ?? process.env.SMTP_SECURE ?? 'false') === 'true',
      auth: cfg?.user ? { user: cfg.user, pass: cfg.pass } : undefined,
    }),
    from: cfg?.from || process.env.MAIL_FROM || `Knowledge Academy <no-reply@${host}>`,
  };
}

/** إرسال كود الوصول عبر البريد. */
async function sendEmail(transport, from, to, payload) {
  const { code, course, studentName, studentCode, durationDays } = payload;
  const subject = `كود تفعيل المقرر — ${course?.title || 'منصة أكاديمية المعرفة'}`;
  const html = `
    <div dir="rtl" style="font-family:Arial,sans-serif;max-width:560px;margin:auto;border:1px solid #eee;padding:24px">
      <h2 style="color:#0F2027">تفعيل اشتراكك في «${course?.title || 'المقرر'}»</h2>
      <p>مرحباً ${studentName || ''}،</p>
      ${studentCode ? `<p style="margin-top:8px">كودك الطالبي (معرّفك الدائم بالمنصة): <b style="font-size:22px;letter-spacing:2px;color:#0F2027">${studentCode}</b></p>` : ''}
      <p>تم تأكيد دفعتك بنجاح. فعّل دخولك إلى المقرر باستخدام كود التفعيل التالي (النموذج أ — لا يُفتح المقرر إلا بهذا الكود):</p>
      <p style="font-size:26px;font-weight:bold;letter-spacing:3px;background:#F5F2E8;padding:12px;text-align:center;border-radius:8px;color:#0F2027">${code}</p>
      <p style="color:#5B6B7D;font-size:13px">صلاحية الكود ${durationDays} يومًا من تاريخ الاستبدال. ادخل الكود في صفحة «تفعيل المقرر» لفتح الدخول.</p>
    </div>`;
  const info = await transport.sendMail({ from, to, subject, html });
  return { ok: true, providerRef: info.messageId };
}

/**
 * تسليم كود الوصول عبر القناة المحددة (أو القنوات المتاحة).
 * @param {object} p { codeRow, student, course, deliveryChannel, adminId }
 * @returns {object} { channel, ok, providerRef?, reason? }
 */
export async function deliverAccessCode({ codeRow, student, course, deliveryChannel, adminId = null }) {
  const payload = {
    code: codeRow.code,
    course: { title: course?.titleAr || course?.titleEn || course?.title },
    studentName: student?.nameAr || student?.nameEn,
    studentCode: student?.studentCode,
    durationDays: codeRow.durationDays,
  };
  const wanted = (deliveryChannel || (await availableChannels(adminId)).join('|')).toUpperCase();

  // محاولة البريد أولاً (متاح افتراضيًا)
  if (wanted.includes('EMAIL') && student?.email) {
    try {
      const t = await buildTransport(adminId);
      if (t) {
        const r = await sendEmail(t.transport, t.from, student.email, payload);
        await markDelivered(codeRow.id, 'EMAIL');
        return { channel: 'EMAIL', ...r };
      }
    } catch (e) {
      console.error('[delivery] email failed:', e?.message || e);
    }
  }
  // ثم الرسائل النصية (إن وُجد هاتف ومزود)
  if (wanted.includes('SMS') && student?.phone) {
    try {
      const msg = `${student?.studentCode ? `كودك الطالبي ${student.studentCode} — ` : ''}كود تفعيل ${payload.course.title}: ${codeRow.code} (صلاحية ${codeRow.durationDays} يوم)`;
      const r = await sendSms(student.phone, msg);
      if (r.ok) {
        await markDelivered(codeRow.id, 'SMS');
        return { channel: 'SMS', ...r };
      }
      return { channel: 'SMS', ...r };
    } catch (e) {
      return { channel: 'SMS', ok: false, reason: String(e?.message || e) };
    }
  }
  // لا قناة متاحة — الكود صالح للاستبدال اليدوي، يُسجَّل الإخفاق فقط
  return { channel: 'NONE', ok: false, reason: 'NO_DELIVERABLE_CHANNEL' };
}

/** ختم وقت التسليم على كود الوصول (يدل على نجاح القناة). */
async function markDelivered(codeId, channel) {
  try {
    await prisma.accessCode.update({
      where: { id: codeId },
      data: { deliveredAt: new Date(), deliveryChannel: channel },
    });
  } catch { /* غير حرج — الكود صالح بصرف النظر عن التسليم */ }
}
