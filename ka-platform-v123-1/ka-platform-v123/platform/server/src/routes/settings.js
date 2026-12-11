import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole, requireOwner, requirePermission, tenantAdminIdForUser } from '../middleware/auth.js';
import { getSmtpConfig, getOwnSmtpConfig, saveSmtpConfig, clearSmtpConfig, sendMail, describeSmtpError } from '../utils/mailer.js'; // v70+v71+v73

const router = Router();

// ---------------------------------------------------------------------
// v73 — «كل أدمن منصة مستقلة»
// صف الإعدادات يُشتق من هوية المتصل حصراً (لا من جسم الطلب أبداً):
//   OWNER → الصف العام 'singleton' (المنصة الرئيسية)
//   ADMIN → صف منصته المستقلة 'admin:<userId>' (نفس النموذج — صفر ترحيل)
// طالما لم يخصص الأدمن شيئاً يبدأ صفّه بالقيم الافتراضية (استقلال حقيقي
// بلا خلط تلقائي مع قيم المالك)، والقراءة العامة للطلاب/المعلمين تقرأ
// صف أدمنهم إن وُجد وإلا الصف العام.
// ---------------------------------------------------------------------

/** هوية صف الإعدادات للمتصل — مشتقة من التوكن فقط (أمان النطاقات). */
function settingsIdFor(user) {
  return user?.role === 'OWNER' ? 'singleton' : `admin:${user.id}`;
}

/** نطاق المتصل للعرض: 'global' للمالك و'own' للأدمن. */
function scopeOf(user) {
  return user?.role === 'OWNER' ? 'global' : 'own';
}

// ---------------------------------------------------------------------
// v122.5 — الحقول الإجبارية/الاختيارية عند التسجيل (يضبطها المالك/الأدمن)
// تُخزَّن JSON في Settings.registrationFields؛ التسجيل (خادم + واجهة) يستشيرها.
// المفاتيح المدعومة: phone, nationalId (والافتراضي: كلاهما إجباري للطلاب).
// ---------------------------------------------------------------------
const DEFAULT_REG_FIELDS = { phone: true, nationalId: true };
function parseRegistrationFields(raw) {
  if (!raw) return { ...DEFAULT_REG_FIELDS };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_REG_FIELDS };
    const out = { ...DEFAULT_REG_FIELDS };
    for (const k of Object.keys(DEFAULT_REG_FIELDS)) {
      if (typeof parsed[k] === 'boolean') out[k] = parsed[k];
    }
    return out;
  } catch {
    return { ...DEFAULT_REG_FIELDS };
  }
}

/**
 * GET /api/settings
 * Public (وحسب المستأجر للتيقن): يعيد اسم المنصة وحالة البث والعملة ورابط
 * الخدمات. v73: للطالب/المعلم/الأدمن الذي يدفع توكنه تُقرأ قيم صف أدمنه
 * (منصته المستقلة) إن وُجد — وإلا الصف العام. الزائر المجهول يرى العام
 * (صفحة الدخول المشتركة).
 */
router.get('/', async (req, res) => {
  try {
    const g = await prisma.settings.upsert({
      where: { id: 'singleton' },
      update: {},
      create: { id: 'singleton' },
    });

    // v73 — حل المستأجر من التوكن (attachUser عالمي — مجهول يعني عام)
    let s = g;
    const tenantAdminId = req.user ? tenantAdminIdForUser(req.user) : null;
    if (tenantAdminId) {
      const t = await prisma.settings.findUnique({ where: { id: `admin:${tenantAdminId}` } });
      if (t) s = t; // صف منصة الأدمن موجود → قيمه هي المنصة التي يراها طلابها
    }

    // Public response: just platform name + whether live streaming is configured
    return res.json({
      settings: {
        platformName: { ar: s.platformNameAr, en: s.platformNameEn },
        // Don't expose App ID/Cert to public, just whether Agora is configured
        liveStreamingEnabled: Boolean(s.agoraAppId && s.agoraAppCert),
        defaultCurrency: s.defaultCurrency || 'EGP',
        // v27 — رابط بوابة الخدمات البحثية (رابط عام بطبيعته — تحتاجه صفحة هبوط الخدمات)
        servicesUrl: s.servicesUrl || '',
        // v122.5 — الحقول الإجبارية عند التسجيل (عام — تحتاجه صفحة التسجيل بلا توكن)
        registrationFields: parseRegistrationFields(s.registrationFields),
      },
    });
  } catch (err) {
    console.error('Get settings error:', err);
    return res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

/**
 * GET /api/settings/admin
 * ADMIN or OWNER — returns full settings including Agora config.
 * ADMIN must have manage_settings permission.
 * v73: OWNER يقرأ الصف العام، والأدمن يقرأ صف منصته المستقلة فقط —
 * لا يمكن لأدمن رؤية أو تعديل صف مالك أو أدمن آخر (الهوية من التوكن).
 */
router.get('/admin', requireAuth, requirePermission('manage_settings'), async (req, res) => {
  try {
    const s = await prisma.settings.upsert({
      where: { id: settingsIdFor(req.user) },
      update: {},
      create: { id: settingsIdFor(req.user) },
    });
    return res.json({
      settings: {
        platformNameAr: s.platformNameAr,
        platformNameEn: s.platformNameEn,
        agoraAppId: s.agoraAppId || '',
        agoraAppCert: s.agoraAppCert ? '••••••••' : '', // mask in response
        hasAgoraCert: Boolean(s.agoraAppCert),
        defaultCurrency: s.defaultCurrency || 'EGP',
        servicesUrl: s.servicesUrl || '',
        // v122.5 — الحقول الإجبارية عند التسجيل (يحرّرها المالك من شاشة الإعدادات)
        registrationFields: parseRegistrationFields(s.registrationFields),
        scope: scopeOf(req.user), // v73
      },
    });
  } catch (err) {
    console.error('Get admin settings error:', err);
    return res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

/**
 * PATCH /api/settings
 * ADMIN (with manage_settings) or OWNER.
 * Platform name + Agora config can be changed.
 * Body: { platformNameAr?, platformNameEn?, agoraAppId?, agoraAppCert?, defaultCurrency?, servicesUrl? }
 * v73: كلٌّ يكتب صفّه فقط — المالك العام والأدمن صف منصته المستقلة.
 */
router.patch('/', requireAuth, requirePermission('manage_settings'), async (req, res) => {
  try {
    const data = {};
    if (req.body.platformNameAr !== undefined) data.platformNameAr = req.body.platformNameAr;
    if (req.body.platformNameEn !== undefined) data.platformNameEn = req.body.platformNameEn;
    if (req.body.agoraAppId !== undefined) data.agoraAppId = req.body.agoraAppId || null;
    if (req.body.defaultCurrency !== undefined) data.defaultCurrency = req.body.defaultCurrency;
    // v27 — رابط بوابة الخدمات ('' أو null = مسح)
    if (req.body.servicesUrl !== undefined) {
      const url = String(req.body.servicesUrl || '').trim();
      if (url && !/^https?:\/\//i.test(url)) {
        return res.status(400).json({ error: 'servicesUrl must start with http:// or https://' });
      }
      data.servicesUrl = url || null;
    }

    // v122.5 — الحقول الإجبارية عند التسجيل (كائن boolean → JSON نصي في القاعدة)
    if (req.body.registrationFields !== undefined) {
      const rf = req.body.registrationFields;
      if (rf === null || rf === '') {
        data.registrationFields = null; // إعادة للقيم الافتراضية
      } else if (rf && typeof rf === 'object' && !Array.isArray(rf)) {
        const clean = {};
        for (const k of Object.keys(DEFAULT_REG_FIELDS)) {
          if (typeof rf[k] === 'boolean') clean[k] = rf[k];
        }
        data.registrationFields = JSON.stringify(clean);
      } else {
        return res.status(400).json({ error: 'registrationFields must be an object of boolean flags' });
      }
    }

    // Special handling for agoraAppCert: only update if not the masked placeholder
    if (req.body.agoraAppCert !== undefined) {
      if (req.body.agoraAppCert && !req.body.agoraAppCert.startsWith('••')) {
        data.agoraAppCert = req.body.agoraAppCert;
      } else if (req.body.agoraAppCert === '') {
        data.agoraAppCert = null;
      }
      // If it's the masked placeholder (••••••••), keep existing value
    }

    const s = await prisma.settings.upsert({
      where: { id: settingsIdFor(req.user) },
      update: data,
      create: { id: settingsIdFor(req.user), ...data },
    });
    return res.json({
      settings: {
        platformNameAr: s.platformNameAr,
        platformNameEn: s.platformNameEn,
        agoraAppId: s.agoraAppId || '',
        agoraAppCert: s.agoraAppCert ? '••••••••' : '',
        hasAgoraCert: Boolean(s.agoraAppCert),
        defaultCurrency: s.defaultCurrency || 'EGP',
        servicesUrl: s.servicesUrl || '',
        // v122.5 — الحقول الإجبارية عند التسجيل (يحرّرها المالك من شاشة الإعدادات)
        registrationFields: parseRegistrationFields(s.registrationFields),
        scope: scopeOf(req.user), // v73
      },
    });
  } catch (err) {
    console.error('Update settings error:', err);
    return res.status(500).json({ error: 'Failed to update settings' });
  }
});

// ---------------------------------------------------------------------
// v70 — بريد المنصة (SMTP) — يخدم «نسيت كلمة المرور» وأي بريد قادم.
// من يضبط الإعدادات هنا (قاعدة البيانات) لا يحتاج متغيرات بيئة ولا إعادة
// نشر، ويستطيع التحقق بزر «رسالة اختبارية» بدل اكتشاف فشل الاسترجاع لاحقاً.
// كلمة المرور لا تُعاد أبداً في أي استجابة (فقط hasPassword).
// v73 — لكل أدمن إعداد بريد خاص بمنصته: طلابُه ومعلمُه يُرسل لهم عبره،
// ومع عدم ضبطه يسقط تلقائياً على بريد المالك العام ثم متغيرات البيئة.
// ---------------------------------------------------------------------

function smtpPublicView(cfg, extra = {}) {
  return {
    configured: Boolean(cfg),
    source: cfg?.source || null,
    host: cfg?.host || '',
    port: cfg?.port || 587,
    secure: Boolean(cfg?.secure),
    user: cfg?.user || '',
    from: cfg?.from || '',
    hasPassword: Boolean(cfg?.pass),
    // حتى يعرف اللوحة أن متغيرات البيئة مضبوطة أيضاً (تظهر ملاحظة إن حاذر)
    envConfigured: Boolean(process.env.SMTP_HOST),
    ...extra,
  };
}

/** معرف الأدمن للمتصل في مفاتيح البريد: OWNER = العام (null)، ADMIN = مفتاحه. */
function callerAdminIdFor(req) {
  return req.user.role === 'ADMIN' ? req.user.id : null;
}

/** GET /api/settings/smtp — ADMIN (manage_settings) أو OWNER. */
router.get('/smtp', requireAuth, requirePermission('manage_settings'), async (req, res) => {
  try {
    const callerAdminId = callerAdminIdFor(req);
    if (!callerAdminId) {
      // المالك — سلوك v70 حرفياً (عام ← بيئة)
      return res.json({ smtp: smtpPublicView(await getSmtpConfig(null)) });
    }
    // الأدمن — حالته هو تحديداً + هل يسقط حالياً على بريد المالك العام؟
    const own = await getOwnSmtpConfig(callerAdminId);
    if (own) return res.json({ smtp: smtpPublicView(own, { scope: 'own' }) });
    const inherited = Boolean(await getSmtpConfig(null));
    return res.json({ smtp: smtpPublicView(null, { scope: 'own', inheritedFromGlobal: inherited }) });
  } catch (err) {
    console.error('Get SMTP settings error:', err);
    return res.status(500).json({ error: 'Failed to fetch SMTP settings' });
  }
});

/**
 * PUT /api/settings/smtp
 * Body: { host, port?, secure?, user?, pass?, from? } — host فارغ = مسح الإعداد.
 * pass المُقنَّع (يبدأ بـ ••) = إبقاء كلمة المرور المحفوظة كما هي.
 * v73: الأدمن يحفظ في مفتاحه الخاص والمالك في المفتاح العام.
 */
router.put('/smtp', requireAuth, requirePermission('manage_settings/smtp_email'), async (req, res) => { // v97 — بالفرعيات
  try {
    const callerAdminId = callerAdminIdFor(req);
    const { host, port, secure, user, pass, from } = req.body || {};

    if (host === '' || host === null || host === undefined) {
      await clearSmtpConfig(callerAdminId);
      const view = callerAdminId
        ? smtpPublicView(await getOwnSmtpConfig(callerAdminId), { scope: 'own', inheritedFromGlobal: Boolean(await getSmtpConfig(null)) })
        : smtpPublicView(await getSmtpConfig(null));
      return res.json({ ok: true, smtp: view });
    }

    const h = String(host).trim();
    if (!h) return res.status(400).json({ error: 'SMTP host is required' });
    const p = parseInt(port || '587', 10);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      return res.status(400).json({ error: 'SMTP port must be 1-65535' });
    }

    // الإبقاء على المرور المخفي يقارن بإعداد المتصل هو (عزل تام — لا نسخ مرور المالك)
    const existing = callerAdminId ? await getOwnSmtpConfig(callerAdminId) : await getSmtpConfig(null);
    let safePass = String(pass ?? '').trim();
    if (!safePass || safePass.startsWith('••')) safePass = existing?.pass || ''; // مُقنَّع أو فارغ = إبقاء القديم

    const cfg = {
      host: h,
      port: p,
      secure: Boolean(secure) || p === 465,
      user: String(user ?? '').trim(),
      pass: safePass,
      from: String(from ?? '').trim(),
    };
    await saveSmtpConfig(cfg, callerAdminId);
    console.log(`📧 SMTP config saved from admin panel → ${cfg.host}:${cfg.port} (secure=${cfg.secure}, scope=${callerAdminId ? 'own' : 'global'})`);
    const view = callerAdminId
      ? smtpPublicView(await getOwnSmtpConfig(callerAdminId), { scope: 'own' })
      : smtpPublicView(await getSmtpConfig(null));
    return res.json({ ok: true, smtp: view });
  } catch (err) {
    console.error('Save SMTP settings error:', err);
    return res.status(500).json({ error: 'Failed to save SMTP settings' });
  }
});

/** DELETE /api/settings/smtp — مسح إعداد المتصل (يعود للأدنى منه: العام ثم البيئة). */
router.delete('/smtp', requireAuth, requirePermission('manage_settings/smtp_email'), async (req, res) => { // v97 — بالفرعيات
  try {
    const callerAdminId = callerAdminIdFor(req);
    await clearSmtpConfig(callerAdminId);
    const view = callerAdminId
      ? smtpPublicView(null, { scope: 'own', inheritedFromGlobal: Boolean(await getSmtpConfig(null)) })
      : smtpPublicView(await getSmtpConfig(null));
    return res.json({ ok: true, smtp: view });
  } catch (err) {
    console.error('Clear SMTP settings error:', err);
    return res.status(500).json({ error: 'Failed to clear SMTP settings' });
  }
});

/**
 * POST /api/settings/smtp/test — رسالة اختبارية حقيقية للتحقق فوراً.
 * Body: { to } — بريد المستلم. يعيد ok+mode أو خطأ النقل النصي (502)
 * حتى يعرف صاحب المنصة المشكلة الحقيقية (بيانات دخول خاطئة، منفذ محجوب…).
 * v73: تختبر الإعداد الفعّال لمنصة المتصل (خاصه ← العام ← البيئة) — أي ما
 * سيتلقاه طلابه فعلاً، مع scope يوضح مصدر الإعداد المستخدم.
 */
router.post('/smtp/test', requireAuth, requirePermission('manage_settings/smtp_email'), async (req, res) => { // v97 — بالفرعيات
  try {
    const callerAdminId = callerAdminIdFor(req);
    const to = String(req.body?.to || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return res.status(400).json({ error: 'A valid recipient email is required' });
    }
    const cfg = await getSmtpConfig(callerAdminId);
    if (!cfg) return res.status(400).json({ error: 'SMTP is not configured yet' });

    // v73 — الشفافية: هل الرسالة ستخرج من إعداد الأدمن نفسه أم سقوط على العام؟
    let scope = 'global';
    if (callerAdminId) {
      const own = await getOwnSmtpConfig(callerAdminId);
      scope = own ? 'own' : 'global-fallback';
    }

    const stamp = new Date().toLocaleString('ar-EG');
    const result = await sendMail({
      to,
      subject: '✅ رسالة اختبارية من منصتك | Test email',
      html: `<div style="direction:rtl;text-align:right;font-family:Tahoma,Arial,sans-serif;">
<p style="font-size:16px;">هذه رسالة اختبارية أرسلها مالك/أدمن المنصة من لوحة الإعدادات.</p>
<p style="font-size:14px;color:#334155;">إذا وصلتك هذه الرسالة فهذا يعني أن خدمة البريد تعمل، وأن زر «نسيت كلمة المرور» سيصل برسائل حقيقية.</p>
<p style="font-size:12px;color:#64748b;">الخادم: ${cfg.host}:${cfg.port} (secure=${cfg.secure}) · ${stamp}</p>
</div>`,
      text: `رسالة اختبارية — خدمة البريد تعمل (${cfg.host}:${cfg.port})`,
    }, callerAdminId);
    console.log(`📧 SMTP test email via ${result.mode} (scope=${scope}) → ${to}`);
    return res.json({ ok: true, mode: result.mode, scope });
  } catch (err) {
    // خطأ نقل SMTP الحقيقي نصه مفيد لصاحب المنصة — v71: تُرجَم الأخطاء الشائعة (535
    // Gmail ← اسم مستخدم كامل + App Password…) مع الإبقاء على السطر التقني الأصلي
    console.error('SMTP test email failed:', err?.message || err);
    return res.status(502).json({ error: `SMTP delivery failed: ${describeSmtpError(err)}` });
  }
});

export default router;
