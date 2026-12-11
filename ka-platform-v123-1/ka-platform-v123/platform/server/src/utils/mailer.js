/**
 * Mailer — sends platform emails (password reset, …).
 *
 * v70 — مصدرا إعداد SMTP (يُقيَّم بهذا الترتيب):
 *
 * 1) قاعدة البيانات (PortalState.id = 'lms_smtp_json'):
 *    يضبطها المالك/الأدمن من لوحة الإدارة → إعدادات المنصة → «بريد المنصة»
 *    بلا إعادة نشر — وهي الأنسب لـ Vercel/Supabase. الأفضلية لها عند وجودها.
 *
 * 2) متغيرات البيئة (لم تبطل — من يضبطها على Vercel لا يحتاج اللوحة):
 *      SMTP_HOST=smtp.example.com
 *      SMTP_PORT=587            (usually 587 TLS or 465 SSL)
 *      SMTP_SECURE=false        (true for port 465)
 *      SMTP_USER=you@example.com
 *      SMTP_PASS=your-password
 *      MAIL_FROM="Knowledge Academy <no-reply@example.com>"
 *
 * 3) صندوق بريد محلي (تطوير فقط): بلا أي إعداد SMTP تُكتب كل رسالة ملفاً
 *    .html في server/data/outbox/ — وعلى استضافات بلا نظام ملفات قابل للكتابة
 *    (Vercel) يفشل الحفظ فيُعلَم الطالب بصدق أن خدمة البريد غير مفعّلة
 *    (انظر forgot-password في routes/auth.js — راية emailConfigured).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTBOX_DIR = path.resolve(__dirname, '../../data/outbox');

// v70 — مفتاح إعداد البريد في PortalState (نفس نمط متجر روابط الاسترجاع —
// صفر ترحيل: لا أعمدة جديدة ولا db push على تثبيتات قائمة).
export const SMTP_STATE_KEY = 'lms_smtp_json';

// v73 — «كل أدمن منصة مستقلة»: لكل أدمن مفتاح بريد خاص به
// (lms_smtp_json:u:<adminId>) — صفر ترحيل أيضاً (مفتاح جديد في المتجر نفسه).
// OWNER يبقى على المفتاح العام lms_smtp_json.
export function smtpStateKey(adminId) {
  return adminId ? `${SMTP_STATE_KEY}:u:${adminId}` : SMTP_STATE_KEY;
}

async function readSmtpKey(key, source) {
  try {
    const { default: prisma } = await import('./prisma.js');
    const row = await prisma.portalState.findUnique({ where: { id: key } });
    if (row?.value) {
      const cfg = JSON.parse(row.value);
      if (cfg && cfg.host) return { ...cfg, source };
    }
  } catch { /* قاعدة غير جاهزة بعد — ننظر إلى البيئة */ }
  return null;
}

/**
 * إعداد SMTP الفعّال لسياق مستأجر معين (v73):
 *   1) مفتاح الأدمن الخاص (إن مُرّر adminId وله إعداد) — منصته المستقلة أولاً
 *   2) المفتاح العام (لوحة المالك) — السقوط الطبيعي
 *   3) متغيرات البيئة
 * بتمرير adminId = null يعود السلوك القديم تماماً (عام ← بيئة) — v70 كما هي.
 * قراءة حية بلا كاش — تغيير اللوحة يسري فوراً على الرسالة التالية.
 */
export async function getSmtpConfig(adminId = null) {
  if (adminId) {
    const own = await readSmtpKey(smtpStateKey(adminId), 'db');
    if (own) return own;
  }

  const global = await readSmtpKey(SMTP_STATE_KEY, 'db');
  if (global) return global;

  if (process.env.SMTP_HOST) {
    return {
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
      user: process.env.SMTP_USER || '',
      pass: process.env.SMTP_PASS || '',
      from: process.env.MAIL_FROM || '',
      source: 'env',
    };
  }
  return null;
}

/**
 * v73 — إعداد الأدمن الخاص فقط (بلا سقوط للعام/البيئة) — تستخدمه لوحة الأدمن
 * لعرض حالته هو تحديداً، وتمييز «إعدادي» عن «سقوط على بريد المالك العام».
 */
export async function getOwnSmtpConfig(adminId) {
  if (!adminId) return null;
  return readSmtpKey(smtpStateKey(adminId), 'db');
}

/** حفظ إعداد من اللوحة (يستبدل أي إعداد سابق — المصدر يتفوق على البيئة).
 *  v73: adminId اختياري — الأدمن يحفظ في مفتاحه الخاص والمالك في العام. */
export async function saveSmtpConfig(cfg, adminId = null) {
  const { default: prisma } = await import('./prisma.js');
  const key = smtpStateKey(adminId);
  const value = JSON.stringify(cfg);
  await prisma.portalState.upsert({
    where: { id: key },
    update: { value },
    create: { id: key, value },
  });
}

/** مسح إعداد اللوحة (يعود الخادم للأدنى منه: العام ثم متغيرات البيئة). */
export async function clearSmtpConfig(adminId = null) {
  const { default: prisma } = await import('./prisma.js');
  try { await prisma.portalState.delete({ where: { id: smtpStateKey(adminId) } }); } catch { /* غير موجود */ }
}

/**
 * v71 — ترجمة أخطاء نقل SMTP إلى رسالة عربية واضحة تُرشد صاحب المنصة للعلاج
 * الفعلي، مع الإبقاء على السطر التقني الأصلي في النهاية للشفافية.
 * أشهر الحالات المبلغ عنها فعلاً: 535 Invalid login من Gmail (اسم مستخدم
 * مختصر أو كلمة مرور عادية بدل App Password).
 * @param {Error|any} err
 * @returns {string} رسالة جاهزة للعرض في اللوحة وصفحة «نسيت كلمة المرور»
 */
export function describeSmtpError(err) {
  const raw = String(err?.message || err || 'unknown transport error');
  const code = String(err?.code || '');
  const resp = String(err?.response || '');
  const status = String(err?.responseCode || '');
  const all = `${code} ${resp} ${raw} ${status}`;

  // 1) رفض بيانات الدخول — أشيع عائق على الإطلاق مع Gmail
  if (code === 'EAUTH' || /535|5\.7\.8|invalid login|username and password not accepted|badcredentials|authenticationfailed/i.test(all)) {
    return 'رُفضت بيانات الدخول من خادم البريد (535 Invalid login). '
      + 'لـ Gmail: (1) «اسم المستخدم» يجب أن يكون بريد Gmail كاملاً مثل name@gmail.com وليس اسماً مختصراً. '
      + '(2) «كلمة المرور» يجب أن تكون «كلمة مرور التطبيقات» App Password من 16 حرفاً تُنشأ من حساب Google بعد تفعيل التحقق بخطوتين على myaccount.google.com/apppasswords — فـ Google لا يقبل كلمة المرور العادية عبر SMTP منذ 2022. '
      + '(3) يُفضَّل أن يكون المرسل From هو بريد Gmail نفسه أو يُترك فارغاً. '
      + 'ولمزود آخر: انسخ اسم المستخدم وكلمة المرور/المفتاح من لوحته حرفياً. | ' + raw;
  }

  // 2) تعذر الوصول إلى الخادم (DNS/اتصال/مهلة)
  if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ECONNRESET'
      || /econnrefused|etimedout|enotfound|eai_again|connect |connection timeout|getaddrinfo/i.test(all)) {
    return 'تعذر الوصول إلى خادم البريد. تحقق من: عنوان الخادم بدقة (مثل smtp.gmail.com)، والمنفذ (587 بلا «اتصال مباشر» أو 465 مع تفعيل «اتصال SSL/TLS مباشر»)، وأن مزود الاستضافة لا يحجب المنفذ — وجرّب المنفذ الآخر إن استمرت المشكلة. | ' + raw;
  }

  // 3) فشل التأمين TLS/SSL (وضع secure غير مطابق للمنفذ)
  if (code === 'ESOCKET' || /self signed|wrong version number|ssl routines|tls|certificate/i.test(all)) {
    return 'فشل تأمين الاتصال (TLS/SSL) — غالباً «اتصال SSL/TLS مباشر» غير مطابق للمنفذ: المنفذ 465 يحتاج تفعيله، والمنفذ 587 يجب أن يبقى بلا تفعيل. | ' + raw;
  }

  // 4) رفض المستلم
  if (/recipient|user unknown|address rejected|no such user|mailbox unavailable|\b550\b|\b551\b|\b553\b/i.test(all)) {
    return 'خادم البريد رفض المستلم — تأكد من كتابة بريد المستلم صحيحاً وأنه موجود فعلاً. | ' + raw;
  }

  return raw;
}

function sanitizeFileStem(s) {
  return String(s).replace(/[^a-zA-Z0-9._@-]+/g, '_').slice(0, 80) || 'mail';
}

/**
 * Send an email.
 * v73 — adminId اختياري: بريد المستأجر (منصة الأدمن) أولاً ثم العام ثم البيئة.
 * @param {{ to: string, subject: string, html: string, text?: string }} mail
 * @param {string|null} [adminId=null]
 * @returns {Promise<{ mode: 'smtp'|'outbox', path?: string, messageId?: string }>}
 */
export async function sendMail({ to, subject, html, text }, adminId = null) {
  // v70+v73 — الإعداد الفعّال: مفتاح المستأجر ← العام ← متغيرات البيئة
  const smtp = await getSmtpConfig(adminId);
  if (smtp) {
    // ---- Mode 1: real SMTP via nodemailer ----
    const nodemailer = await import('nodemailer');
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port || 587,
      secure: Boolean(smtp.secure),
      auth: smtp.user
        ? { user: smtp.user, pass: smtp.pass }
        : undefined,
    });

    const info = await transport.sendMail({
      from: smtp.from || smtp.user || 'no-reply@localhost',
      to,
      subject,
      html,
      text: text || html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    });

    console.log(`📧 Mail sent via SMTP (${smtp.source}) → ${to} (messageId=${info.messageId})`);
    return { mode: 'smtp', messageId: info.messageId };
  }

  // ---- Mode 2: local outbox (no SMTP configured) ----
  if (!fs.existsSync(OUTBOX_DIR)) {
    fs.mkdirSync(OUTBOX_DIR, { recursive: true });
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const rnd = Math.random().toString(36).slice(2, 8); // unique suffix — two mails within the same second must not collide
  const file = path.join(OUTBOX_DIR, `${stamp}-${rnd}-${sanitizeFileStem(to)}.html`);
  const wrapped = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="UTF-8"><title>${subject}</title></head>
<body style="margin:0;padding:24px;background:#f1f5f9;font-family:Tahoma,Arial,sans-serif;">
<div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:12px;padding:16px;box-shadow:0 2px 8px rgba(0,0,0,.08);">
<div style="font-size:12px;color:#64748b;border-bottom:1px solid #e2e8f0;padding-bottom:8px;margin-bottom:16px;">
📄 رسالة محفوظة في صندوق البريد المحلي — لم يتم ضبط SMTP على هذا السيرفر<br>
To: ${to} &nbsp;·&nbsp; Subject: ${subject} &nbsp;·&nbsp; ${new Date().toLocaleString('ar-EG')}
</div>
${html}
</div>
</body>
</html>`;
  fs.writeFileSync(file, wrapped, 'utf8');
  console.log(`📧 SMTP not configured — reset email saved to local outbox: ${file}`);
  return { mode: 'outbox', path: file };
}

/**
 * v122.3 — اسم المنصة كما يراه الطلاب (لإشعارات الدفع والبطاقات).
 * نفس منطق auth.js: صف إعدادات المستأجر (admin:<id>) إن وُجد وإلا الصف العام،
 * وإلا الافتراضي. لا يرمي أبداً — الافتراضي عند أي فشل.
 * @returns {Promise<{ ar: string, en: string }>}
 */
export async function getPlatformName(adminId = null) {
  try {
    const { default: prisma } = await import('./prisma.js');
    if (adminId) {
      const t = await prisma.settings.findUnique({ where: { id: `admin:${adminId}` } });
      if (t && (t.platformNameAr || t.platformNameEn)) {
        return { ar: t.platformNameAr || t.platformNameEn, en: t.platformNameEn || t.platformNameAr };
      }
    }
    const g = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    if (g && (g.platformNameAr || g.platformNameEn)) {
      return { ar: g.platformNameAr || g.platformNameEn, en: g.platformNameEn || g.platformNameAr };
    }
  } catch { /* قاعدة غير جاهزة بعد — الافتراضي */ }
  return { ar: 'منصة أكاديمية المعرفة', en: 'Knowledge Academy' };
}

/**
 * v122.3 — رسالة «بدء الدفع بالمحفظة» التلقائية لبريد الطالب:
 * نفس إشعار رقم المحفظة الظاهر بصفحة المقرر، بلا اسم صاحب المحفظة إطلاقاً —
 * المنصة هي المُستلِم المُعلن (اسم المنصة بدل الاسم الشخصي).
 * @param {{ studentName?: string, courseTitle?: string, amount?: number|string,
 *           currency?: string, payeeNumber?: string, provider?: string|null,
 *           paymentCode?: string|null, platformName?: {ar:string,en:string}|string }} p
 * @returns {{ subject: string, html: string, text: string }}
 */
export function buildWalletStartEmail({
  studentName, courseTitle, amount, currency = 'EGP',
  payeeNumber, provider = null, paymentCode = null, platformName,
}) {
  const safe = (s) => String(s ?? '').replace(/[<>&]/g, '');
  const pName = safe(
    (typeof platformName === 'object' ? platformName?.ar : platformName)
    || 'منصة أكاديمية المعرفة',
  );
  const num = safe(payeeNumber);
  const subject = `تعليمات دفع المقرر بالمحفظة — ${safe(courseTitle || 'المقرر')}`;

  const html = `<div style="direction:rtl;text-align:right;background:linear-gradient(135deg,#0C4A6E,#0891B2);border-radius:12px 12px 0 0;padding:28px 24px;text-align:center;">
<h1 style="color:#ffffff;font-size:20px;margin:0;">🎓 ${pName}</h1>
<p style="color:#e2f5fb;font-size:13px;margin:6px 0 0;">تعليمات إتمام الدفع بالمحفظة الإلكترونية</p>
</div>
<div style="direction:rtl;text-align:right;padding:24px;border:1px solid #e2e8f0;border-top:0;">
<p style="font-size:15px;color:#0f172a;">مرحباً <b>${safe(studentName)}</b>،</p>
<p style="font-size:14px;color:#334155;line-height:1.8;">
لقد بدأت عملية الاشتراك في مقرر <b>«${safe(courseTitle)}»</b>.<br>
حوّل قيمة المقرر على رقم المحفظة الرسمي للمنصة أدناه لإتمام الدفع:
</p>
<div style="border:2px solid #bde3d1;background:#f0fbf4;border-radius:12px;padding:18px;text-align:center;margin:18px 0;">
<p style="font-size:13px;color:#0f172a;margin:0 0 6px;font-weight:bold;">💳 رقم المحفظة — ${pName}</p>
<p style="direction:ltr;unicode-bidi:embed;font-size:30px;font-weight:900;letter-spacing:3px;color:#0C4A6E;margin:0;">${num}</p>
${provider ? `<p style="font-size:13px;color:#475569;margin:8px 0 0;">المحفظة: <b>${safe(provider)}</b></p>` : ''}
</div>
<p style="text-align:center;font-size:20px;color:#0f172a;margin:14px 0;">
المبلغ المطلوب: <b style="color:#0891B2;font-size:24px;">${safe(amount)} ${safe(currency)}</b>
</p>
${paymentCode ? `
<div style="border:2px solid #fde68a;background:#fffbeb;border-radius:12px;padding:14px;text-align:center;margin:14px 0;">
<p style="font-size:13px;color:#92400e;margin:0 0 4px;font-weight:bold;">🔑 كود الدفع المرجعي (اكتبه في خانة الرسالة/المرجع عند التحويل إن أمكن)</p>
<p style="direction:ltr;unicode-bidi:embed;font-size:26px;font-weight:900;letter-spacing:4px;color:#b45309;margin:0;">${safe(paymentCode)}</p>
</div>` : ''}
<p style="font-size:13px;color:#475569;line-height:1.9;">
<b>خطوات إتمام الدفع:</b><br>
١) حوّل المبلغ الموضح أعلاه بالضبط من أي محفظة إلكترونية أو فروع المحفظة على الرقم الظاهر.<br>
٢) احتفظ برسالة التحويل (SMS) أو إيصال الدفع حتى تفعيل الاشتراك.<br>
٣) فور تأكيد وصول الإيداع سيُفعَّل اشتراكك في المقرر وسيصلك كود التفعيل على بريدك الإلكتروني.
</p>
<hr style="border:0;border-top:1px solid #e2e8f0;margin:20px 0;">
<p style="font-size:12px;color:#94a3b8;line-height:1.8;">
هذه الرسالة تلقائية لأنك بدأت عملية دفع على ${pName}. إن لم تبدأ العملية يمكنك تجاهلها بأمان.<br>
رقم المحفظة أعلاه هو القناة الرسمية الوحيدة لتحصيل قيمة المقررات عبر ${pName}.
</p>
</div>`;

  const text = `تعليمات دفع المقرر بالمحفظة — ${safe(courseTitle)}
المقرر: ${safe(courseTitle)}
المبلغ: ${safe(amount)} ${safe(currency)}
رقم المحفظة (${pName}): ${num}${provider ? `\nالمحفظة: ${safe(provider)}` : ''}${paymentCode ? `\nكود الدفع المرجعي: ${safe(paymentCode)}` : ''}
حوّل المبلغ على الرقم أعلاه ثم احتفظ برسالة التحويل — سيُفعَّل اشتراكك فور تأكيد الإيداع ويصلك كود التفعيل بالبريد.`;

  return { subject, html, text };
}

/**
 * Build the bilingual (AR + EN) password-reset email body.
 * @param {{ name: string, resetUrl: string, minutes: number, platformName?: string }} p
 */
export function buildPasswordResetEmail({ name, resetUrl, minutes, platformName }) {
  const safeName = String(name).replace(/[<>&]/g, '');
  const safeUrl = String(resetUrl).replace(/"/g, '&quot;');
  const subject = 'استعادة كلمة المرور | Password Reset';
  const html = `<div style="direction:rtl;text-align:right;background:linear-gradient(135deg,#0C4A6E,#0891B2);border-radius:12px 12px 0 0;padding:28px 24px;text-align:center;">
<h1 style="color:#ffffff;font-size:22px;margin:0;">🎓 ${platformName || 'منصة أكاديمية المعرفة'}</h1>
</div>
<div style="direction:rtl;text-align:right;padding:24px;border:1px solid #e2e8f0;border-top:0;">
<p style="font-size:15px;color:#0f172a;">مرحباً <b>${safeName}</b>،</p>
<p style="font-size:14px;color:#334155;line-height:1.8;">
تلقينا طلباً لإعادة تعيين كلمة المرور الخاصة بحسابك.<br>
اضغط على الزر التالي لاختيار كلمة مرور جديدة (الرابط صالح لمدة <b>${minutes} دقيقة</b>):
</p>
<p style="text-align:center;margin:28px 0;">
<a href="${safeUrl}" style="background:linear-gradient(135deg,#0891B2,#0C4A6E);color:#ffffff;text-decoration:none;padding:14px 32px;border-radius:10px;font-weight:bold;font-size:15px;display:inline-block;">إعادة تعيين كلمة المرور</a>
</p>
<p style="font-size:12px;color:#64748b;line-height:1.8;">لو لم يعمل الزر، انسخ الرابط التالي والصقه في المتصفح:<br>
<span style="direction:ltr;unicode-bidi:embed;word-break:break-all;color:#0891B2;">${safeUrl}</span></p>
<hr style="border:0;border-top:1px solid #e2e8f0;margin:20px 0;">
<p style="font-size:12px;color:#94a3b8;">لم تطلب هذا؟ يمكنك تجاهل الرسالة بأمان — كلمة مرورك لن تتغير إلا عبر الرابط أعلاه.</p>
</div>
<div style="direction:ltr;text-align:left;padding:20px 24px;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 12px 12px;background:#f8fafc;">
<p style="font-size:13px;color:#334155;">Hi <b>${safeName}</b>,</p>
<p style="font-size:13px;color:#475569;line-height:1.7;">We received a request to reset your account password. Click the button below to choose a new one (valid for <b>${minutes} minutes</b>):</p>
<p style="text-align:center;margin:20px 0;">
<a href="${safeUrl}" style="background:#0891B2;color:#fff;text-decoration:none;padding:12px 28px;border-radius:10px;font-weight:bold;display:inline-block;">Reset Password</a>
</p>
<p style="font-size:11px;color:#94a3b8;">Didn't request this? You can safely ignore this email.</p>
</div>`;
  const text = `استعادة كلمة المرور / Password Reset\n\n${resetUrl}\n\nالرابط صالح لمدة ${minutes} دقيقة / Link valid for ${minutes} minutes`;
  return { subject, html, text };
}
