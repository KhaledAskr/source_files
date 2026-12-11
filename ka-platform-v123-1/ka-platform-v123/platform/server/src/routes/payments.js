import { Router } from 'express';
import express from 'express';
import crypto from 'node:crypto'; // v104 — توثيق ويبهوك Paymob (HMAC-SHA512)
import prisma from '../utils/prisma.js';
import Stripe from 'stripe';
import {
  requireAuth,
  requireRole,
  requireOwner,
  requirePermission,
  gatewayScopeStrict,
  adminIdForCourse,
} from '../middleware/auth.js';
// v106 — المحرك المالي للمدرسين + تفعيل ما بعد الدفع
import { solveCommissionForCourse } from '../utils/commission.js';
// v122.7 — فحص الوصول الفعلي للسماح بدفع طالب مسجّل بلا وصول (شريط «أكمل التسجيل»)
import { paidAccessState } from '../utils/access.js';
import { postPaymentLedger, dispatchAccessCodeDelivery, provisionGuestStudent, getPayoutSettings, createPaymentCode } from './activation.js';
import { deliverAccessCode } from '../utils/delivery.js';
// v122.3 — رسالة تلقائية بتعليمات المحفظة لبريد الطالب عند بدء الدفع
import { sendMail, getPlatformName, buildWalletStartEmail } from '../utils/mailer.js';

const router = Router();

// Default gateway definitions (used to seed on first access per-admin or for owner)
// v113 — wallet: محفظة مباشرة لكل أدمن (دفع بدون منصة)، بياناتها في config JSON.
const DEFAULT_GATEWAYS = [
  { name: 'stripe', displayName: 'Stripe', isEnabled: false, isSandbox: true },
  { name: 'paymob', displayName: 'Paymob', isEnabled: false, isSandbox: true },
  { name: 'wallet', displayName: 'محفظة مباشرة', isEnabled: false, isSandbox: false },
];

/**
 * Ensure both gateway rows exist for a given adminId (or null for owner).
 * Idempotent — safe to call on every read.
 */
async function ensureGatewaysExist(adminId) {
  for (const gw of DEFAULT_GATEWAYS) {
    const existing = await prisma.paymentGateway.findUnique({
      where: { adminId_name: { adminId: adminId || null, name: gw.name } },
    }).catch(() => null);
    if (!existing) {
      // Use findFirst fallback because SQLite unique constraint on null is tricky
      const fallback = await prisma.paymentGateway.findFirst({
        where: { adminId: adminId || null, name: gw.name },
      });
      if (!fallback) {
        await prisma.paymentGateway.create({
          data: { ...gw, adminId: adminId || null },
        });
      }
    }
  }
}

/**
 * v122.3 — رسالة تلقائية لبريد الطالب عند بدء الدفع بالمحفظة المباشرة:
 * نفس إشعار رقم المحفظة (الرقم + المزود + المبلغ + كود الدفع إن وُجد) باسم
 * المنصة — بلا اسم صاحب المحفظة الشخصي إطلاقاً. fire-and-forget: إخفاقها
 * لا يعطّل بدء الدفع (نفس نمط dispatchAccessCodeDelivery).
 */
function dispatchWalletStartEmail({ student, course, amount, currency, payeeNumber, provider, paymentCode, adminId }) {
  if (!student?.email) return;
  getPlatformName(adminId)
    .then((platformName) => sendMail({
      to: student.email,
      ...buildWalletStartEmail({
        studentName: student.nameAr || student.nameEn || '',
        courseTitle: course?.titleAr || course?.titleEn || '',
        amount,
        currency,
        payeeNumber,
        provider,
        paymentCode,
        platformName,
      }),
    }, adminId))
    .then((r) => console.log(`[v122.3] wallet-start email (${r?.mode}) → ${student.email}`))
    .catch((e) => console.error('[v122.3] wallet-start email failed (non-fatal):', e?.message || e));
}

/**
 * v121.1 — مفتاح المالك (canManageGateways): هل وسائل الدفع الخاصة بهذا الأدمن مسموحة؟
 * المالك (adminId=null) دائماً مسموح؛ الأدمن فقط إن منحه المالك الإذن من شاشة
 * «مالية الأدمن». سحب الإذن يوقف وسائله (المحفظة المباشرة/Paymob/Stripe) عند
 * الطلاب كلياً — لكنه لا يوقف تأكيد الدفعات الجارية (استلام المال ليس إعداد بوّابات).
 */
async function adminGatewaysAllowed(adminId) {
  if (!adminId) return true;
  const a = await prisma.user.findUnique({
    where: { id: adminId },
    select: { canManageGateways: true },
  }).catch(() => null);
  return !!a?.canManageGateways;
}

// =====================================================================
// v122.10 — سلسلة أولويات وسائل الدفع (بالنمط نفسه لسلسلة العمولات v122.4):
//   إعداد الأدمن الخاص (إن وُجد ومفعّل ومسموح له) → وإلا إعدادات المالك الافتراضية.
// القاعدة من بلاغ المالك: «المالك له تحكم في كل شيء — إن لم يعدّ الأدمن وسائله
// أو عطّلها المالك، تُطبَّق وسيلة المالك الافتراضية على مقرراته».
// (تعليق المخطط الأصلي منذ البداية: adminId null = "used for owner's courses
// or as fallback" — النية كانت موجودة والتنفيذ يكتمل هنا.)
// =====================================================================

/** قراءة config JSON لصف وسيلة — محايدة عند الفساد */
function parseGatewayConfig(raw) {
  try { return raw ? JSON.parse(raw) : {}; } catch { return {}; }
}

/** صف وسيلة جاهز للاستخدام؟ مفعّل + (للمحفظة: له رقم محفوظ) */
function gatewayUsable(gw, name) {
  if (!gw || !gw.isEnabled) return false;
  if (name === 'wallet') {
    const cfg = parseGatewayConfig(gw.config);
    return !!(cfg.payeeNumber && String(cfg.payeeNumber).trim());
  }
  return true;
}

async function findGatewayRow(adminId, name) {
  return prisma.paymentGateway.findFirst({ where: { adminId: adminId || null, name } });
}

/**
 * v122.10 — حلّ وسيلة الدفع للمقرر وفق السلسلة: الأدمن → المالك.
 * يعيد { gw, source: 'admin' | 'owner' } أو null إن لم توجد وسيلة صالحة إطلاقاً.
 * adminSuspended (مفتاح v121.1): يُتخطى صف الأدمن كلياً وتُطبَّق وسيلة المالك مباشرة.
 * لمقررات المالك نفسها (adminId=null) تُعاد وسيلة المالك كما هي.
 */
async function resolveGatewayForCourse(adminId, name, { adminSuspended } = {}) {
  if (!adminSuspended && adminId) {
    const adminGw = await findGatewayRow(adminId, name);
    if (gatewayUsable(adminGw, name)) return { gw: adminGw, source: 'admin' };
  }
  const ownerGw = await findGatewayRow(null, name);
  if (gatewayUsable(ownerGw, name)) return { gw: ownerGw, source: 'owner' };
  return null;
}

/**
 * Get the commission settings singleton. Creates with defaults if missing.
 */
async function getCommissionSettings() {
  let cs = await prisma.commissionSettings.findUnique({ where: { id: 'singleton' } });
  if (!cs) {
    cs = await prisma.commissionSettings.create({
      data: { id: 'singleton', type: 'percentage', value: 0, minCommission: 0, maxCommission: 0 },
    });
  }
  return cs;
}

/**
 * Calculate the owner's share (commission) for a given payment amount.
 * Returns { ownerShare, adminShare, commissionType, commissionRate }.
 */
async function calculateCommission(amount, courseId = null, teacherId = null) {
  // v106 — قواعد العمولة التفصيلية (مقرر/مدرس) فوق الإعداد العام
  if (courseId) {
    const r = await solveCommissionForCourse(courseId, teacherId, amount);
    return {
      ownerShare: r.ownerShare,
      adminShare: r.adminShare,
      teacherShare: r.teacherShare,
      adminCommission: r.adminCommission,
      commissionType: r.commissionType,
      commissionRate: r.commissionRate,
    };
  }
  const cs = await getCommissionSettings();
  let ownerShare = 0;
  if (cs.type === 'percentage') {
    ownerShare = (amount * cs.value) / 100;
    if (cs.minCommission > 0 && ownerShare < cs.minCommission) ownerShare = cs.minCommission;
    if (cs.maxCommission > 0 && ownerShare > cs.maxCommission) ownerShare = cs.maxCommission;
  } else {
    // fixed amount
    ownerShare = cs.value;
    if (ownerShare > amount) ownerShare = amount; // never exceed payment
  }
  // Round to 2 decimals
  ownerShare = Math.round(ownerShare * 100) / 100;
  const adminShare = Math.round((amount - ownerShare) * 100) / 100;
  return {
    ownerShare,
    adminShare,
    adminCommission: 0,
    teacherShare: adminShare,
    commissionType: cs.type,
    commissionRate: cs.value,
  };
}

// =====================================================================
// ADMIN: own payment gateways CRUD
// Each admin manages their OWN gateways (Stripe / Paymob) with their keys.
// =====================================================================

/**
 * GET /api/admin/payment-gateways
 * - ADMIN: returns their own gateways (with secrets).
 * - OWNER: returns owner's gateways (adminId=null).
 */
router.get('/', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const adminId = req.user.role === 'OWNER' ? null : req.user.id;
    await ensureGatewaysExist(adminId);
    const gateways = await prisma.paymentGateway.findMany({
      where: { adminId },
      orderBy: { name: 'asc' },
    });
    return res.json({ gateways });
  } catch (err) {
    console.error('List gateways error:', err);
    return res.status(500).json({ error: 'Failed to fetch gateways' });
  }
});

/**
 * PATCH /api/admin/payment-gateways/:name
 * Update the current user's own gateway config.
 * Body: { isEnabled?, isSandbox?, apiKey?, secretKey?, webhookSecret?, config? }
 */
router.patch('/:name', requireAuth, requireRole('OWNER', 'ADMIN'), requirePermission('manage_payments/connect_gateways'), async (req, res) => { // v97 — بالفرعيات: ربط البوابات
  try {
    const { name } = req.params;
    if (!['stripe', 'paymob', 'wallet'].includes(name)) {
      return res.status(404).json({ error: 'Gateway not found' });
    }
    const adminId = req.user.role === 'OWNER' ? null : req.user.id;
    await ensureGatewaysExist(adminId);

    const allowed = ['isEnabled', 'isSandbox', 'apiKey', 'secretKey', 'webhookSecret', 'config'];
    const data = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) data[k] = req.body[k];
    }

    const existing = await prisma.paymentGateway.findFirst({
      where: { adminId, name },
    });
    if (!existing) {
      // Should have been created by ensureGatewaysExist; create now as fallback
      const created = await prisma.paymentGateway.create({
        data: {
          name,
          displayName: name.charAt(0).toUpperCase() + name.slice(1),
          adminId,
          ...data,
        },
      });
      return res.json({ gateway: created });
    }
    const updated = await prisma.paymentGateway.update({
      where: { id: existing.id },
      data,
    });
    return res.json({ gateway: updated });
  } catch (err) {
    console.error('Update gateway error:', err);
    return res.status(500).json({ error: 'Failed to update gateway' });
  }
});

/**
 * POST /api/admin/payment-gateways/stripe/connect-link
 * ADMIN only — generate a Stripe Connect onboarding link so the admin can
 * connect their own Stripe account. Returns { url, accountId }.
 *
 * Body: { returnUrl }
 * Requires the OWNER to have configured a Stripe platform secret key on their
 * own gateway (adminId=null). The platform account is used to onboard admins.
 */
router.post('/stripe/connect-link', requireAuth, requireRole('ADMIN'), requirePermission('manage_payments/connect_gateways'), async (req, res) => { // v97 — بالفرعيات
  try {
    // Get the OWNER's Stripe platform key
    const ownerGateway = await prisma.paymentGateway.findFirst({
      where: { adminId: null, name: 'stripe' },
    });
    if (!ownerGateway || !ownerGateway.secretKey) {
      return res.status(500).json({
        error: 'Owner has not configured Stripe platform key yet. Contact platform owner.',
      });
    }
    const stripe = new Stripe(ownerGateway.secretKey);

    // Re-fetch admin's own gateway to read existing stripeAccountId
    const adminGateway = await prisma.paymentGateway.findFirst({
      where: { adminId: req.user.id, name: 'stripe' },
    });
    let adminConfig = {};
    try { adminConfig = adminGateway?.config ? JSON.parse(adminGateway.config) : {}; } catch {}

    let accountId = adminConfig.stripeAccountId;
    if (!accountId) {
      const account = await stripe.accounts.create({
        type: 'express',
        metadata: { adminId: req.user.id, adminEmail: req.user.email },
      });
      accountId = account.id;
      // Save the account id on the admin's gateway config
      const newConfig = JSON.stringify({ ...adminConfig, stripeAccountId: accountId });
      if (adminGateway) {
        await prisma.paymentGateway.update({
          where: { id: adminGateway.id },
          data: { config: newConfig },
        });
      } else {
        await prisma.paymentGateway.create({
          data: {
            name: 'stripe',
            displayName: 'Stripe',
            adminId: req.user.id,
            isEnabled: false,
            isSandbox: true,
            config: newConfig,
          },
        });
      }
    }

    const origin = req.headers.origin || 'http://localhost:5173';
    const returnUrl = req.body.returnUrl || `${origin}/admin/dashboard?tab=payments`;
    const accountLink = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: returnUrl,
      return_url: returnUrl,
      type: 'account_onboarding',
    });

    return res.json({ url: accountLink.url, accountId });
  } catch (err) {
    console.error('Stripe connect-link error:', err);
    return res.status(500).json({ error: err.message || 'Failed to create Stripe Connect link' });
  }
});

/**
 * GET /api/admin/payment-gateways/stripe/connect-status
 * ADMIN only — check if their Stripe Connect account is fully onboarded.
 * Returns { connected, detailsSubmitted, chargesEnabled, payoutsEnabled }
 */
router.get('/stripe/connect-status', requireAuth, requireRole('ADMIN'), async (req, res) => {
  try {
    const adminGateway = await prisma.paymentGateway.findFirst({
      where: { adminId: req.user.id, name: 'stripe' },
    });
    if (!adminGateway) {
      return res.json({ connected: false });
    }
    let config = {};
    try { config = adminGateway.config ? JSON.parse(adminGateway.config) : {}; } catch {}
    if (!config.stripeAccountId) {
      return res.json({ connected: false });
    }

    const ownerGateway = await prisma.paymentGateway.findFirst({
      where: { adminId: null, name: 'stripe' },
    });
    if (!ownerGateway || !ownerGateway.secretKey) {
      return res.json({ connected: false, error: 'Owner Stripe not configured' });
    }
    const stripe = new Stripe(ownerGateway.secretKey);
    const account = await stripe.accounts.retrieve(config.stripeAccountId);

    return res.json({
      connected: account.details_submitted && account.charges_enabled,
      detailsSubmitted: account.details_submitted,
      chargesEnabled: account.charges_enabled,
      payoutsEnabled: account.payouts_enabled,
      accountId: config.stripeAccountId,
    });
  } catch (err) {
    console.error('Stripe connect-status error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// OWNER: commission settings, settlements, revenue reports
// =====================================================================

/**
 * GET /api/payments/owner/commission
 * OWNER only — get current commission settings.
 */
router.get('/owner/commission', requireAuth, requireOwner, async (_req, res) => {
  try {
    const cs = await getCommissionSettings();
    return res.json({ commission: cs });
  } catch (err) {
    console.error('Get commission error:', err);
    return res.status(500).json({ error: 'Failed to fetch commission settings' });
  }
});

/**
 * PATCH /api/payments/owner/commission
 * OWNER only — update commission settings.
 * Body: { type?: 'percentage'|'fixed', value?: number, minCommission?: number, maxCommission?: number }
 */
router.patch('/owner/commission', requireAuth, requireOwner, async (req, res) => {
  try {
    const allowed = ['type', 'value', 'minCommission', 'maxCommission'];
    const data = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) {
        if (k === 'type' && !['percentage', 'fixed'].includes(req.body[k])) {
          return res.status(400).json({ error: 'type must be percentage or fixed' });
        }
        if (k !== 'type' && typeof req.body[k] !== 'number') {
          return res.status(400).json({ error: `${k} must be a number` });
        }
        data[k] = req.body[k];
      }
    }
    if (data.value !== undefined && data.value < 0) {
      return res.status(400).json({ error: 'value cannot be negative' });
    }
    if (data.type === 'percentage' && data.value !== undefined && data.value > 100) {
      return res.status(400).json({ error: 'percentage value cannot exceed 100' });
    }

    const cs = await getCommissionSettings();
    const updated = await prisma.commissionSettings.update({
      where: { id: 'singleton' },
      data,
    });
    return res.json({ commission: updated });
  } catch (err) {
    console.error('Update commission error:', err);
    return res.status(500).json({ error: 'Failed to update commission settings' });
  }
});

/**
 * GET /api/payments/owner/settlements
 * OWNER only — view pending settlements grouped by admin.
 * Returns [{ adminId, adminName, adminEmail, pendingCount, pendingAmount,
 *            settledCount, settledAmount, totalCount, totalAmount }]
 */
router.get('/owner/settlements', requireAuth, requireOwner, async (_req, res) => {
  try {
    // Get all completed payments with adminId set
    const payments = await prisma.payment.findMany({
      where: { status: 'completed', adminId: { not: null } },
      select: {
        adminId: true,
        ownerShare: true,
        settlementStatus: true,
      },
    });

    // Group by adminId
    const map = new Map();
    for (const p of payments) {
      if (!p.adminId) continue;
      if (!map.has(p.adminId)) {
        map.set(p.adminId, {
          adminId: p.adminId,
          pendingCount: 0, pendingAmount: 0,
          settledCount: 0, settledAmount: 0,
          totalCount: 0, totalAmount: 0,
        });
      }
      const entry = map.get(p.adminId);
      entry.totalCount += 1;
      entry.totalAmount += p.ownerShare;
      if (p.settlementStatus === 'settled') {
        entry.settledCount += 1;
        entry.settledAmount += p.ownerShare;
      } else {
        entry.pendingCount += 1;
        entry.pendingAmount += p.ownerShare;
      }
    }

    // Attach admin info
    const adminIds = [...map.keys()];
    const admins = await prisma.user.findMany({
      where: { id: { in: adminIds } },
      select: { id: true, nameAr: true, nameEn: true, email: true, username: true },
    });
    const adminMap = new Map(admins.map((a) => [a.id, a]));

    const result = [...map.values()].map((e) => ({
      ...e,
      admin: adminMap.get(e.adminId) || null,
    }));

    // Round amounts
    result.forEach((e) => {
      e.pendingAmount = Math.round(e.pendingAmount * 100) / 100;
      e.settledAmount = Math.round(e.settledAmount * 100) / 100;
      e.totalAmount = Math.round(e.totalAmount * 100) / 100;
    });

    return res.json({ settlements: result });
  } catch (err) {
    console.error('List settlements error:', err);
    return res.status(500).json({ error: 'Failed to fetch settlements' });
  }
});

/**
 * POST /api/payments/owner/settlements/:adminId/mark-settled
 * OWNER only — mark all pending payments for an admin as settled.
 * Body: { paymentIds?: string[] } — if provided, only those payments; otherwise all pending for that admin.
 */
router.post('/owner/settlements/:adminId/mark-settled', requireAuth, requireOwner, async (req, res) => {
  try {
    const { adminId } = req.params;
    const { paymentIds } = req.body;

    const where = { adminId, status: 'completed', settlementStatus: 'pending' };
    if (Array.isArray(paymentIds) && paymentIds.length > 0) {
      where.id = { in: paymentIds };
    }

    const result = await prisma.payment.updateMany({
      where,
      data: { settlementStatus: 'settled', settledAt: new Date() },
    });

    return res.json({ ok: true, updated: result.count });
  } catch (err) {
    console.error('Mark settled error:', err);
    return res.status(500).json({ error: 'Failed to mark settlements' });
  }
});

/**
 * GET /api/payments/owner/revenue
 * OWNER only — revenue summary (total owner share, by gateway, by admin, monthly).
 */
router.get('/owner/revenue', requireAuth, requireOwner, async (_req, res) => {
  try {
    const completed = await prisma.payment.findMany({
      where: { status: 'completed' },
      select: {
        amount: true, ownerShare: true, adminShare: true,
        gateway: true, adminId: true, createdAt: true, currency: true,
      },
    });

    const summary = {
      totalPayments: completed.length,
      totalAmount: 0,
      totalOwnerShare: 0,
      totalAdminShare: 0,
      byGateway: { stripe: { count: 0, amount: 0, owner: 0 }, paymob: { count: 0, amount: 0, owner: 0 } },
      byMonth: {}, // 'YYYY-MM' -> { count, amount, owner }
    };

    for (const p of completed) {
      summary.totalAmount += p.amount;
      summary.totalOwnerShare += p.ownerShare;
      summary.totalAdminShare += p.adminShare;

      if (summary.byGateway[p.gateway]) {
        summary.byGateway[p.gateway].count += 1;
        summary.byGateway[p.gateway].amount += p.amount;
        summary.byGateway[p.gateway].owner += p.ownerShare;
      }

      const month = p.createdAt.toISOString().slice(0, 7);
      if (!summary.byMonth[month]) {
        summary.byMonth[month] = { count: 0, amount: 0, owner: 0 };
      }
      summary.byMonth[month].count += 1;
      summary.byMonth[month].amount += p.amount;
      summary.byMonth[month].owner += p.ownerShare;
    }

    // Round
    summary.totalAmount = Math.round(summary.totalAmount * 100) / 100;
    summary.totalOwnerShare = Math.round(summary.totalOwnerShare * 100) / 100;
    summary.totalAdminShare = Math.round(summary.totalAdminShare * 100) / 100;
    for (const gw of Object.keys(summary.byGateway)) {
      summary.byGateway[gw].amount = Math.round(summary.byGateway[gw].amount * 100) / 100;
      summary.byGateway[gw].owner = Math.round(summary.byGateway[gw].owner * 100) / 100;
    }
    for (const m of Object.keys(summary.byMonth)) {
      summary.byMonth[m].amount = Math.round(summary.byMonth[m].amount * 100) / 100;
      summary.byMonth[m].owner = Math.round(summary.byMonth[m].owner * 100) / 100;
    }

    return res.json({ revenue: summary });
  } catch (err) {
    console.error('Owner revenue error:', err);
    return res.status(500).json({ error: 'Failed to fetch revenue' });
  }
});

// =====================================================================
// PUBLIC (authenticated): list enabled gateways for checkout
// =====================================================================

/**
 * GET /api/payments/gateways?courseId=...
 * Student — list ENABLED gateways for the course, resolved through the
 * v122.10 chain: the course admin's own gateway → else the owner's default.
 * No secrets returned. If no courseId given, returns owner's gateways (legacy).
 */
router.get('/public/gateways', requireAuth, async (req, res) => {
  try {
    const { courseId } = req.query;
    let adminId = null;
    if (courseId) {
      adminId = await adminIdForCourse(prisma, courseId);
    }
    await ensureGatewaysExist(adminId);
    // v122.10 — صفوف المالك الافتراضية (adminId=null) تُضمن الوجود للسقوط الآمن
    await ensureGatewaysExist(null);

    // v121.1 — مفتاح المالك: وسائل الأدمن الموقوف إذنه لا تُعرض للطلاب أصلاً
    // v122.10 — الإيقاف لم يعد يفرّغ القائمة: يُتخطى صف الأدمن وتُطبَّق وسيلة المالك
    const adminSuspended = !(await adminGatewaysAllowed(adminId));

    // v112 — إعدادات الدفع: المحفظة المباشرة (مستقلة) + سياسة المحفظة فقط + كود الدفع
    const settings = await getPayoutSettings();

    const gateways = [];

    // v113/v122.10 — المحفظة المباشرة وفق سلسلة الأولويات: صف الأدمن (إن كان
    // مفعّلاً وله رقم ومسموحاً له) → وإلا صف المالك الافتراضي (adminId=null).
    // master شامل: settings.walletEnabled !== false.
    const walletRes = settings.walletEnabled !== false
      ? await resolveGatewayForCourse(adminId, 'wallet', { adminSuspended })
      : null;
    if (walletRes) {
      const wcfg = parseGatewayConfig(walletRes.gw.config);
      // v122.3 — الخصوصية: لا يُعاد اسم صاحب المحفظة للطالب أبداً — اسم المنصة
      // (من /api/settings) هو المُستلِم المُعلن على كل الواجهات.
      gateways.push({
        name: 'wallet',
        displayName: wcfg.provider ? `محفظة ${wcfg.provider}` : (walletRes.gw.displayName || 'محفظة مباشرة'),
        isDirect: true,
        payeeNumber: wcfg.payeeNumber || null,
        provider: wcfg.provider || null,
        source: walletRes.source, // v122.10 — 'admin' (إعداد خاص) أو 'owner' (افتراضي المالك)
      });
    }

    // وسائل البوابات (Paymob/Stripe) — تُخفى كاملةً في وضع «المحفظة فقط»
    // v122.10 — نفس السلسلة: صف الأدمن المفعّل → وإلا صف المالك المفعّل
    if (!settings.walletOnly) {
      for (const gwName of ['paymob', 'stripe']) {
        const r = await resolveGatewayForCourse(adminId, gwName, { adminSuspended });
        if (!r) continue;
        const cfg = parseGatewayConfig(r.gw.config);
        if (gwName !== 'paymob') {
          gateways.push({ name: gwName, displayName: r.gw.displayName, isSandbox: r.gw.isSandbox, source: r.source });
          continue;
        }
        gateways.push({
          name: gwName, displayName: r.gw.displayName, isSandbox: r.gw.isSandbox,
          // v109 — لبوابة Paymob نُظهر للطالب الوسائل المُعدّة فقط (بطاقة/محفظة/كشك) دون أسرار.
          // (محفظة Paymob هنا وسيلة بوابة تختلف عن المحفظة المباشرة المستقلة أعلاه.)
          methods: {
            card: !!(cfg.cardIntegrationId || cfg.integrationId),
            wallet: !!cfg.walletIntegrationId,
            kiosk: !!cfg.kioskIntegrationId,
          },
          source: r.source,
        });
      }
    }

    // v122.6/v122.10 — سبب القائمة الفارغة (تشخيصي) محسوباً بعد السلسلة الكاملة:
    // الفراغ الآن يعني فقط أن neither الأدمن nor المالك لديه وسيلة صالحة.
    // رسائل آمنة: لا تكشف أي تفاصيل إدارية حساسة — فقط حالة الوسائل.
    let emptyReason = null;
    if (gateways.length === 0) {
      if (settings.walletEnabled === false) emptyReason = 'walletMasterOff';
      else if (adminSuspended) emptyReason = 'gatewayPermission';
      else emptyReason = 'walletDisabled';
    }

    return res.json({
      gateways,
      emptyReason,
      walletEnabled: settings.walletEnabled,
      walletOnly: settings.walletOnly,
      paymentCodeEnabled: settings.paymentCodeEnabled,
    });
  } catch (err) {
    console.error('List public gateways error:', err);
    return res.status(500).json({ error: 'Failed to fetch gateways' });
  }
});

// =====================================================================
// v122.3 — PUBLIC (no auth): ملخص أرقام المحفظة لكروت المقررات في صفحة التصفح
// =====================================================================

/**
 * GET /api/payments/public/wallet-brief
 * عام بلا توثيق (الضيف يتصفح أيضاً): لكل مقرر مدفوع منشور، رقم محفظة أدمن
 * المقرر + المزود — وكان يُقتصر على الوسيلة المفعّلة فقط.
 * v122.7 — تشمل الآن الوسيلة **المعطّلة** التي لديها رقم محفوظ (active:false):
 * بلاغ المالك «ضبط المحفظة والطالب يرى لا توجد وسيلة دفع» سببه صف برقم صحيح
 * ومفتاح «مُفعّلة» مطفأ؛ إخفاء الرقم كلياً كان يجعل شاشة الدفع عمياء — الآن
 * يُعرض الرقم مع تنبيه الحاجة للتفعيل بدلاً من لا شيء. (الاسم الشخصي لا يُعاد
 * أبداً — الخصوصية كما هي؛ وإخفاء الرقم نهائيًا = مسحه من حقل الرقم.)
 * التعطل محايد: أي خطأ يعيد قائمة فارغة — الكروت تبقى بلا إشعار لا بلا صفحة.
 */
router.get('/public/wallet-brief', async (_req, res) => {
  try {
    const settings = await getPayoutSettings();
    if (settings.walletEnabled === false) return res.json({ wallets: {} });

    // محافظ كل الأدمن + المالك في استعلام واحد: adminId (أو '__owner__' للمالك) ← {number, provider, active}
    // v122.7 — بلا فلتر isEnabled: المعطّلة تعود بعلامة active:false بدل الإخفاء
    const walletRows = await prisma.paymentGateway.findMany({
      where: { name: 'wallet' },
      select: { adminId: true, isEnabled: true, config: true },
    });
    const walletByAdmin = new Map();
    for (const w of walletRows) {
      const cfg = parseGatewayConfig(w.config);
      const num = String(cfg.payeeNumber || '').trim();
      if (num) walletByAdmin.set(w.adminId || '__owner__', {
        number: num,
        provider: cfg.provider || null,
        active: w.isEnabled !== false,
      });
    }
    if (walletByAdmin.size === 0) return res.json({ wallets: {} });

    // v121.1 — محافظ الأدمن الموقوف إذنهم لا تُعلن للطلاب
    const suspended = new Set(
      (await prisma.user.findMany({
        where: { role: 'ADMIN', canManageGateways: false },
        select: { id: true },
      })).map((a) => a.id),
    );

    // المقررات المدفوعة المنشورة (غير المؤرشفة) → أدمن كل مقرر عبر معلمه
    const courses = await prisma.course.findMany({
      where: { isFree: false, isPublished: true, deletedAt: null },
      select: { id: true, teacher: { select: { createdByAdminId: true } } },
    });
    const wallets = {};
    for (const c of courses) {
      const adminId = c.teacher?.createdByAdminId || null;
      // v122.10 — السلسلة نفسها لمسار القائمة: إعداد الأدمن الخاص المفعّل →
      // وإلا محفظة المالك الافتراضية. محفظة أدمن موقوف الإذن تُتخطى دائماً.
      // أما محفظة الأدمن المعطّلة التي لها رقم (بلا بديل من المالك) فتبقى
      // معروضة بعلامة active:false (سلوك v122.7 — بطاقة الرقم مع التنبيه).
      let w = null;
      if (adminId && !suspended.has(adminId)) {
        const aw = walletByAdmin.get(adminId) || null;
        if (aw && aw.active) w = aw;
      }
      if (!w) {
        const ow = walletByAdmin.get('__owner__') || null;
        if (ow && ow.active) w = ow;
      }
      if (!w && adminId && !suspended.has(adminId)) {
        w = walletByAdmin.get(adminId) || null; // معطّلة بلا بديل — تُعرض بتنبيه
      }
      if (w) wallets[c.id] = w;
    }
    return res.json({ wallets });
  } catch (err) {
    console.error('Wallet brief error:', err);
    return res.json({ wallets: {} }); // محايد — بلا 500 لصفحة تصفح عامة
  }
});

// =====================================================================
// v110 — تفعيل المقرر بكود OTP (النموذج أ: الدفع ← OTP ← تفعيل الدخول)
// =====================================================================

/**
 * POST /api/payments/redeem-access-code
 * الطالب — يستبدل كود الـOTP المُسلَّم إليه بعد الدفع لتفعيل دخول المقرر.
 * Body: { code }
 */
router.post('/redeem-access-code', requireAuth, requireRole('STUDENT', 'TEACHER'), async (req, res) => {
  try {
    const code = String(req.body?.code || '').trim();
    if (!/^\d{4,8}$/.test(code)) {
      return res.status(400).json({ error: 'أدخل كود تفعيل صحيح' });
    }
    const result = await prisma.$transaction(async (tx) => {
      const acc = await tx.accessCode.findUnique({
        where: { code },
        include: { course: { select: { id: true, titleAr: true, titleEn: true } } },
      });
      if (!acc) throw { status: 404, error: 'كود التفعيل غير صحيح' };
      if (acc.studentId !== req.user.id) throw { status: 403, error: 'هذا الكود ليس مُسجَّلًا لحسابك' };
      if (acc.revokedAt) throw { status: 400, error: 'هذا الكود مُلغى' };
      if (!acc.courseId) throw { status: 400, error: 'هذا الكود لا يُفعّل مقررًا محددًا' };

      // كود تلقائي بعد دفع → تأكّد اكتمال الدفعة
      if (acc.sourcePaymentId) {
        const pay = await tx.payment.findUnique({
          where: { id: acc.sourcePaymentId }, select: { status: true },
        });
        if (pay?.status !== 'completed') throw { status: 400, error: 'لم يكتمل الدفع بعد لهذا الكود' };
      }

      const now = new Date();
      // مُفعّل سابقًا وضمن الصلاحية → نجاح مؤتمر (idempotent)
      if (acc.activatedAt && acc.expiresAt && acc.expiresAt > now) {
        return { courseId: acc.courseId, courseTitle: acc.course?.titleAr || acc.course?.titleEn, expiresAt: acc.expiresAt, already: true };
      }
      if (acc.activatedAt && acc.expiresAt && acc.expiresAt <= now) {
        throw { status: 400, error: 'انتهت صلاحية هذا الكود' };
      }

      const expiresAt = new Date(now.getTime() + (Number(acc.durationDays) || 365) * 86400000);
      await tx.accessCode.update({ where: { id: acc.id }, data: { activatedAt: now, expiresAt } });

      // تفعيل التسجيل — كان مؤجَّلًا بعد الدفع (النموذج أ)
      await tx.enrollment.upsert({
        where: { studentId_courseId: { studentId: req.user.id, courseId: acc.courseId } },
        create: { studentId: req.user.id, courseId: acc.courseId },
        update: { removedAt: null },
      });
      return { courseId: acc.courseId, courseTitle: acc.course?.titleAr || acc.course?.titleEn, expiresAt, already: false };
    });
    return res.json({ ok: true, ...result });
  } catch (e) {
    if (e?.status) return res.status(e.status).json({ error: e.error });
    console.error('Redeem access code error:', e);
    return res.status(500).json({ error: 'تعذّر تفعيل الكود' });
  }
});

/**
 * POST /api/payments/resend-access-code
 * الطالب — إعادة إرسال كود OTP الخاص بمقرر دفعه ولم يصله.
 * Body: { courseId }
 */
router.post('/resend-access-code', requireAuth, requireRole('STUDENT', 'TEACHER'), async (req, res) => {
  try {
    const { courseId } = req.body;
    if (!courseId) return res.status(400).json({ error: 'courseId مطلوب' });
    const acc = await prisma.accessCode.findFirst({
      where: { studentId: req.user.id, courseId, sourcePaymentId: { not: null }, revokedAt: null, activatedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!acc) return res.status(404).json({ error: 'لا يوجد كود تفعيل معلّق لهذا المقرر' });
    const pay = await prisma.payment.findUnique({ where: { id: acc.sourcePaymentId }, select: { status: true, metadata: true } });
    if (pay?.status !== 'completed') return res.status(400).json({ error: 'لم يكتمل الدفع بعد' });

    const studentRow = await prisma.user.findUnique({
      where: { id: req.user.id }, select: { id: true, email: true, nameAr: true, nameEn: true, studentCode: true },
    });
    let guestPhone = undefined;
    try { const m = pay?.metadata ? JSON.parse(pay.metadata) : {}; if (m.guestPhone) guestPhone = String(m.guestPhone); } catch {}
    const course = await prisma.course.findUnique({ where: { id: courseId }, select: { titleAr: true, titleEn: true } });
    const settings = await getPayoutSettings();
    const r = await deliverAccessCode({
      codeRow: acc,
      student: studentRow ? { ...studentRow, phone: guestPhone } : null,
      course: { title: course?.titleAr || course?.titleEn },
      deliveryChannel: settings.deliveryChannel || 'EMAIL',
    });
    return res.json({ ok: !!r?.ok, channel: r?.channel, reason: r?.reason || undefined });
  } catch (err) {
    console.error('Resend access code error:', err);
    return res.status(500).json({ error: 'تعذّر إعادة إرسال الكود' });
  }
});

// =====================================================================
// CHECKOUT
// =====================================================================

/**
 * POST /api/payments/checkout
 * Student/Teacher — initiate a payment for a paid course.
 *
 * The gateway used is the one configured by the ADMIN who owns the course's teacher.
 * If the teacher has no admin (created by owner directly), the OWNER's gateway is used.
 *
 * Body: { courseId, gateway, method?, walletNumber? }
 *   — gateway: 'wallet' (محفظة مباشرة، v112) | 'paymob' | 'stripe'
 *   — method:  'card' | 'wallet' | 'kiosk' (Paymob فقط، افتراضي 'card')
 *   — walletNumber: إلزامي فقط لمحفظة Paymob (method='wallet').
 * Returns:
 *   - gateway='wallet' → { direct:true, paymentId, paymentCode?, walletPayeeNumber?, … } (لا redirect)
 *   - otherwise        → { checkoutUrl, paymentId, paymentCode? }
 */
router.post('/checkout', requireAuth, requireRole('STUDENT', 'TEACHER'), async (req, res) => {
  try {
    const { courseId, gateway, method, walletNumber } = req.body;
    if (!courseId || !gateway) {
      return res.status(400).json({ error: 'courseId and gateway are required' });
    }

    // Validate course
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    // v122.4 — إعادة منطق v121-2: course.isFree مصدر الحقيقة للبوابة (لا price<=0).
    if (course.isFree) return res.status(400).json({ error: 'This course is free — no payment needed' });

    // Already enrolled?
    // v122.7 — التسجيل القائم **بلا وصول** لم يعد يمنع الدفع: الطالب المسجّل إدارياً
    // (الشريط الأحمر «أكمل التسجيل» يظهر له أصلاً لأن hasAccess=false) كان يصطدم
    // بـ400 «مسجّل بالفعل» فيموت مسار الدفع كلياً بعد كل الإصلاحات السابقة.
    // إتمام الدفع نفسه آمن على الصف القائم: upsert مع update removedAt:null (v87).
    // الرفض الآن فقط إن كان للطالب وصول فعلي: دفع مكتمل (فوق) أو كود سارٍ/كود الجميع.
    const existingEnrollment = await prisma.enrollment.findUnique({
      where: { studentId_courseId: { studentId: req.user.id, courseId } },
    });
    if (existingEnrollment && !existingEnrollment.removedAt) {
      const st = await paidAccessState(prisma, req.user.id, courseId);
      if (st.hasPayment || st.activeCode || st.allCoursesCode) {
        return res.status(400).json({ error: 'You are already enrolled in this course' });
      }
    }

    // Already paid?
    const existingPayment = await prisma.payment.findFirst({
      where: { userId: req.user.id, courseId, status: 'completed' },
    });
    if (existingPayment) {
      return res.status(400).json({ error: 'You have already paid for this course' });
    }

    // Find which admin owns this course (via teacher.createdByAdminId)
    const adminId = await adminIdForCourse(prisma, courseId);

    // v111/v112 — إعدادات الدفع العامة (المحفظة المباشرة + كود الدفع + سياسة المحفظة فقط)
    const settings = await getPayoutSettings();

    // v122.10 — سلسلة أولويات وسائل الدفع: إعداد الأدمن الخاص → وإلا وسيلة المالك.
    // مفتاح v121.1 (إيقاف إذن الأدمن) لم يعد يرفض الدفع كلياً — يُتخطى صف الأدمن
    // وتُطبَّق وسيلة المالك الافتراضية، فلا يصبح أي مقرر بلا وسيلة دفع ما دام
    // للمالك وسيلة صالحة. (كان هنا 403 صامت يخنق مقررات الأدمن بالكامل.)
    const adminSuspended = !(await adminGatewaysAllowed(adminId));
    await ensureGatewaysExist(adminId);
    await ensureGatewaysExist(null); // صفوف الملك الافتراضية للسقوط الآمن

    const isDirectWallet = gateway === 'wallet';
    let gw = null;
    let gwSource = null; // 'admin' | 'owner'
    if (isDirectWallet) {
      if (settings.walletEnabled === false) {
        return res.status(400).json({ error: 'استقبال مدفوعات المحفظة موقوف مؤقتاً من إعدادات الدفع العامة' });
      }
      const r = await resolveGatewayForCourse(adminId, 'wallet', { adminSuspended });
      if (!r) {
        return res.status(400).json({ error: 'الدفع بالمحفظة المباشرة غير مفعّل لهذا المقرر حالياً — لا توجد وسيلة محفظة مفعّلة للأدمن ولا للمالك' });
      }
      gw = r.gw;
      gwSource = r.source;
    } else {
      // وسائل البوابات (Paymob/Stripe): تُحجب كاملةً في وضع «المحفظة فقط»
      if (settings.walletOnly) {
        return res.status(400).json({ error: 'الدفع بالمحفظة المباشرة فقط متاح حاليًا' });
      }
      const r = await resolveGatewayForCourse(adminId, gateway, { adminSuspended });
      if (!r) {
        return res.status(400).json({
          error: adminId
            ? 'وسيلة الدفع هذه غير مفعّلة لأدمن المقرر ولا للمالك (الافتراضية)'
            : 'This payment gateway is not enabled',
        });
      }
      gw = r.gw;
      gwSource = r.source;
    }

    // v122.10 — المستلم الفعلي للمال يحدد صف الدفعة الإداري:
    // دفعت للوسيلة الخاصة بالأدمن → adminId=الأدمن (هو من يؤكد الاستلام).
    // سقطت لوسيلة المالك الافتراضية → adminId=null (تظهر في قائمة المالك
    // wallet-pending ويؤكدها المالك — الأدمن لا يؤكد مالاً لم يستلمه).
    const paymentAdminId = gwSource === 'owner' ? null : adminId;
    const courseAdminId = adminId; // للتوثيق داخل metadata بلا فقدان صاحب المقرر

    // v120 — إعادة استخدام محاولة المحفظة المباشرة الجارية (نفس الطالب + نفس المقرر):
    // الطالب الذي فتح تعليمات التحويل ثم عاد وضغط «أكمل التسجيل» مرة أخرى يحصل
    // على نفس الدفعة ونفس كود الدفع بدل توليد دفعة/كود جديد في كل مرة — فلا
    // تتعدد الأكواد ولا يتحول الانتظار إلى «فشل» في سجل المدفوعات.
    if (isDirectWallet) {
      const liveWallet = await prisma.payment.findFirst({
        where: { userId: req.user.id, courseId, status: 'pending', gateway: 'wallet' },
        orderBy: { createdAt: 'desc' },
      });
      if (liveWallet) {
        let meta = {};
        try { meta = liveWallet.metadata ? JSON.parse(liveWallet.metadata) : {}; } catch {}
        let wcfg = {};
        try { wcfg = gw.config ? JSON.parse(gw.config) : {}; } catch {}
        return res.json({
          gateway: 'wallet',
          direct: true,
          reused: true,
          paymentId: liveWallet.id,
          paymentCode: meta.paymentCode || undefined,
          walletPayeeNumber: wcfg.payeeNumber || meta.payeeNumber || undefined,
          walletProvider: wcfg.provider || meta.provider || undefined,
          amount: liveWallet.amount,
          currency: liveWallet.currency,
        });
      }
    }

    // v104 — محاولات الدفع المعلّقة القديمة (نفس الطالب + نفس المقرر) تُعتبر ميتة
    // عند بدء محاولة جديدة — فلا تتراكم «قيد الانتظار» في سجل المدفوعات وتشوش
    // تقارير الإيرادات. وإن وصل ويبهوك عتيق لاحقاً لدفعٌ حقيقي فسيكتمل الدفع
    // بمعزل عن هذا الحسم (الاكتمال لا يشترط الوضع السابق).
    await prisma.payment.updateMany({
      where: { userId: req.user.id, courseId, status: 'pending' },
      data: { status: 'failed', metadata: JSON.stringify({ superseded: true }) },
    });

    // Calculate commission split (snapshot at time of payment)
    // Calculate commission split (snapshot at time of payment) — v106: قواعد تفصيلية
    const split = await calculateCommission(course.price, course.id, course.teacherId);

    // Create pending payment record
    // v122.10 — adminId على الدفعة = المستلم الفعلي للمال (الأدمن أو المالك
    // في السقوط الافتراضي)، وcourseAdminId في metadata يحفظ صاحب المقرر أصلاً.
    const payment = await prisma.payment.create({
      data: {
        userId: req.user.id,
        courseId,
        adminId: paymentAdminId,
        amount: course.price,
        currency: course.currency || 'EGP',
        gateway,
        status: 'pending',
        commissionType: split.commissionType,
        commissionRate: split.commissionRate,
        ownerShare: split.ownerShare,
        adminShare: split.adminShare,
        teacherShare: split.teacherShare ?? split.adminShare, // v106 — صافي المدرس
        adminCommission: split.adminCommission ?? 0, // v108 — حصة الأدمن
        settlementStatus: gateway === 'stripe' ? 'settled' : 'pending',
        metadata: JSON.stringify({
          courseAdminId: courseAdminId || null,
          walletSource: gwSource || null, // 'admin' | 'owner' — من مستلم المال
        }),
      },
    });

    // v111 — كود الدفع: توليد + تسليم عند بدء الدفع (قبل تنفيذ البوابة)
    let paymentCode = null;
    if (settings.paymentCodeEnabled) {
      paymentCode = await createPaymentCode(prisma, payment, settings);
      // تسليم كود الدفع fire-and-forget (بريد/SMS) — لا يعطّل بدء الدفع
      dispatchAccessCodeDelivery({
        codeRow: paymentCode,
        student: { id: req.user.id, email: req.user.email, nameAr: req.user.nameAr, nameEn: req.user.nameEn, studentCode: req.user.studentCode },
        course: { title: course.titleAr || course.titleEn },
        deliveryChannel: settings.deliveryChannel,
      }).catch((e) => console.error('[v111] payment code delivery failed (non-fatal):', e?.message || e));
    }

    // v112 — المحفظة المباشرة: لا نداء لبوابة ولا redirect. يُحمِّل العميل تعليمات
    // التحويل (وجهة المحفظة + كود الدفع) ويُؤكَّد الدفع يدويًا من المالك/الأدمن
    // عبر POST /api/payments/:id/confirm-wallet → completePaymentAndEnroll.
    if (isDirectWallet) {
      const wcfg = parseGatewayConfig(gw.config);
      let priorMeta = {};
      try { priorMeta = payment.metadata ? JSON.parse(payment.metadata) : {}; } catch {}
      await prisma.payment.update({
        where: { id: payment.id },
        data: {
          metadata: JSON.stringify({
            ...priorMeta,
            kind: 'direct_wallet',
            paymentCode: paymentCode?.code || null,
            payeeNumber: wcfg.payeeNumber || null,
            payeeName: wcfg.payeeName || null,
            provider: wcfg.provider || null,
            walletSource: gwSource, // v122.10 — 'admin' (وسيلة الأدمن) أو 'owner' (افتراضي المالك)
            pendingSince: new Date().toISOString(),
          }),
        },
      });
      // v122 — المطابقة الرجعية: ربما وصلت رسالة الإيداع قبل أن يضغط الطالب «ادفع».
      // نلتمس إيداعاً غير مطابق (خلال 48 ساعة) يحمل كود الدفع في نصه أو يطابق
      // (المبلغ + رقم مرسل = هاتف الطالب) ونفعّله فوراً — فلا تضيع عملية بسبب الترتيب.
      try {
        const { retroMatchForNewPayment } = await import('./smsBridge.js');
        const retro = await retroMatchForNewPayment({ ...payment, metadata: JSON.stringify({ ...priorMeta, paymentCode: paymentCode?.code || null }) });
        if (retro?.matched) {
          return res.json({
            gateway: 'wallet',
            direct: true,
            paymentId: payment.id,
            paymentCode: paymentCode?.code || undefined,
            walletPayeeNumber: wcfg.payeeNumber || undefined,
            walletProvider: wcfg.provider || undefined,
            amount: payment.amount,
            currency: payment.currency,
            autoActivated: true,
          });
        }
      } catch (e) {
        console.error('[v122] retro match failed (non-fatal):', e?.message || e);
      }
      // v122.3 — رسالة تلقائية لبريد الطالب فور بدء الدفع بالمحفظة (فقط للدفع
      // الجديد غير المفعّل رجعياً — المطابق رجعياً مكمل وسيصله كود التفعيل):
      // الرقم + المزود + المبلغ + كود الدفع، باسم المنصة بلا اسم صاحب المحفظة.
      if (wcfg.payeeNumber) {
        dispatchWalletStartEmail({
          student: { id: req.user.id, email: req.user.email, nameAr: req.user.nameAr, nameEn: req.user.nameEn },
          course,
          amount: payment.amount,
          currency: payment.currency,
          payeeNumber: wcfg.payeeNumber,
          provider: wcfg.provider || null,
          paymentCode: paymentCode?.code || null,
          // v122.10 — سياق البريد (SMTP/اسم المنصة) يتبع مستلم المال:
          // وسيلة المالك الافتراضية → سياق المالك (null)؛ وسيلة الأدمن → سياقه.
          adminId: paymentAdminId,
        });
      }
      return res.json({
        gateway: 'wallet',
        direct: true,
        paymentId: payment.id,
        paymentCode: paymentCode?.code || undefined,
        walletPayeeNumber: wcfg.payeeNumber || undefined,
        walletProvider: wcfg.provider || undefined,
        amount: payment.amount,
        currency: payment.currency,
      });
    }

    const effMethod = method || 'card';
    // v122.10 — عند السقوط لوسيلة المالك: لا Stripe Connect لحساب الأدمن —
    // الشحنة كاملة على بوابة المالك (adminId=null يلغي مسار Connect).
    const gatewayAdminId = gwSource === 'owner' ? null : adminId;
    if (gateway === 'stripe') {
      return await initiateStripeCheckout(req, res, payment, course, gw, gatewayAdminId, paymentCode);
    } else if (gateway === 'paymob') {
      return await initiatePaymobCheckout(req, res, payment, course, gw, effMethod, walletNumber, paymentCode);
    }
    return res.status(400).json({ error: 'Unsupported gateway' });
  } catch (err) {
    console.error('Checkout error:', err);
    return res.status(500).json({ error: err.message || 'Checkout failed' });
  }
});

/**
 * Stripe checkout with Connect application fee.
 * - If adminId is set AND admin's gateway has a stripeAccountId in config,
 *   use Stripe Connect to split: owner gets application_fee_amount, admin gets the rest.
 * - If no admin (owner's own course) or no Connect account yet, charge normally
 *   to the owner's gateway (full amount to owner).
 */
async function initiateStripeCheckout(req, res, payment, course, gw, adminId, paymentCode = null) {
  if (!gw.secretKey) {
    return res.status(500).json({ error: 'Stripe secret key not configured' });
  }

  // Determine if we should use Stripe Connect (admin's connected account)
  let stripeAccountId = null;
  if (adminId) {
    let config = {};
    try { config = gw.config ? JSON.parse(gw.config) : {}; } catch {}
    stripeAccountId = config.stripeAccountId || null;
  }

  // The Stripe SDK instance: use the OWNER's platform key for Connect, otherwise the gateway's own key.
  let stripe;
  let ownerGateway = null;
  if (stripeAccountId) {
    // Need owner's platform key to make a Connect charge
    ownerGateway = await prisma.paymentGateway.findFirst({
      where: { adminId: null, name: 'stripe' },
    });
    if (!ownerGateway || !ownerGateway.secretKey) {
      return res.status(500).json({
        error: 'Stripe Connect requires the platform owner to configure their Stripe key',
      });
    }
    stripe = new Stripe(ownerGateway.secretKey);
  } else {
    // Direct charge on the gateway's own key (owner's own course OR admin without Connect yet)
    stripe = new Stripe(gw.secretKey);
  }

  const origin = req.headers.origin || 'http://localhost:5173';
  // 🔐 C1: أضفنا {CHECKOUT_SESSION_ID} حتى يتحقق /payments/success من الجلسة
  // لدى Stripe بدل الثقة العمياء بالتحويل.
  const successUrl = `${origin}/payment/success?paymentId=${payment.id}&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${origin}/payment/cancel?paymentId=${payment.id}`;

  const sessionParams = {
    mode: 'payment',
    payment_method_types: ['card'],
    line_items: [
      {
        price_data: {
          currency: (course.currency || 'EGP').toLowerCase(),
          product_data: {
            name: course.titleEn || course.titleAr,
            description: course.descEn || course.descAr || undefined,
          },
          unit_amount: Math.round(course.price * 100), // Stripe uses cents
        },
        quantity: 1,
      },
    ],
    success_url: successUrl,
    cancel_url: cancelUrl,
    client_reference_id: payment.id,
    metadata: {
      paymentId: payment.id,
      courseId: course.id,
      userId: req.user.id,
      adminId: adminId || '',
    },
  };

  // If we have a Connect account, split the payment:
  // - transfer_data.destination = admin's connected account (admin gets adminShare)
  // - application_fee_amount = ownerShare (owner gets this)
  if (stripeAccountId) {
    sessionParams.payment_intent_data = {
      application_fee_amount: Math.round(payment.ownerShare * 100),
      transfer_data: {
        destination: stripeAccountId,
      },
    };
  }

  const session = await stripe.checkout.sessions.create(sessionParams);

  await prisma.payment.update({
    where: { id: payment.id },
    data: { transactionId: session.id, metadata: JSON.stringify({ sessionId: session.id, stripeAccountId }) },
  });

  return res.json({
    checkoutUrl: session.url,
    paymentId: payment.id,
    paymentCode: paymentCode?.code || undefined,
  });
}

/**
 * Paymob checkout. Full amount goes to the admin's Paymob account.
 * Owner's share is recorded on the Payment row as a pending settlement
 * (to be settled manually later — Paymob has no native split).
 *
 * v104:
 *  - التحقق من Integration ID قبل أي نداء — لا أمر دفع يتيمة عند نصف ضبط.
 *  - العملة ISO بالحروف الكبيرة (EGP) كما تشترط وثائق Paymob.
 *  - عنوان إقليمي قابل للضبط (config.baseUrl) — مصر الافتراضية.
 *  - بيانات المُفوتر الحقيقية (الاسم/البريد) مع افتراضات آمنة.
 */
async function initiatePaymobCheckout(req, res, payment, course, gw, method = 'card', walletNumber = null, paymentCode = null) {
  if (!gw.apiKey) {
    return res.status(500).json({ error: 'Paymob API key not configured' });
  }

  let config = {};
  try { config = gw.config ? JSON.parse(gw.config) : {}; } catch {}

  // v109 — كل وسيلة Paymob لها integration_id مستقل (payment_key مرتبط بوسيلة واحدة):
  //   card   → بطاقة (iframe)
  //   wallet → محفظة إلكترونية (فودافون/اتصالات/أورانج/WE) — POST /acceptance/payments
  //   kiosk  → كشك (أمان/مصاري) — POST /acceptance/payments يُرجع مرجع دفع
  // مع backward-compat: إن وُجد المفتاح القديم integrationId يُعامل كـ card.
  const METHODS = {
    card: { id: config.cardIntegrationId || config.integrationId, label: 'بطاقة' },
    wallet: { id: config.walletIntegrationId, label: 'محفظة إلكترونية' },
    kiosk: { id: config.kioskIntegrationId, label: 'كشك' },
  };
  const m = METHODS[method] || METHODS.card;
  const integrationId = m.id;
  if (!integrationId) {
    return res.status(500).json({
      error: `Paymob ${m.label} integration ID not configured (method=${method || 'card'})`,
    });
  }

  // للمحفظة: رقم المحفظة إلزامي ويُستخدم في billing_data.phone_number ومصدر الدفع
  if (method === 'wallet') {
    const phone = String(walletNumber || '').replace(/[^\d]/g, '');
    if (!phone || phone.length < 10) {
      return res.status(400).json({ error: 'رقم المحفظة الإلكترونية مطلوب (10 أرقام على الأقل)' });
    }
    walletNumber = phone;
  }

  // v104 — العناوين الإقليمية (accept.paymob.com لمصر) قابلة للضبط من الإعداد المتقدم
  const baseUrl = String(config.baseUrl || 'https://accept.paymob.com/api').replace(/\/+$/, '');
  const currency = String(course.currency || 'EGP').toUpperCase(); // v104 — ISO بالحروف الكبيرة

  // Step 1: Auth
  const authResp = await fetch(`${baseUrl}/auth/tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: gw.apiKey }),
  });
  if (!authResp.ok) {
    const errText = await authResp.text();
    console.error('Paymob auth failed:', errText);
    return res.status(500).json({ error: 'Paymob authentication failed' });
  }
  const authData = await authResp.json();
  const authToken = authData.token;

  // Step 2: Order registration
  const orderResp = await fetch(`${baseUrl}/ecommerce/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      auth_token: authToken,
      delivery_needed: 'false',
      amount_cents: Math.round(course.price * 100),
      currency,
      merchant_order_id: payment.id,
      items: [],
    }),
  });
  if (!orderResp.ok) {
    const errText = await orderResp.text();
    console.error('Paymob order creation failed:', errText);
    return res.status(500).json({ error: 'Paymob order creation failed' });
  }
  const orderData = await orderResp.json();
  const paymobOrderId = orderData.id;

  // Step 3: Payment key
  const fullName = String(req.user.nameEn || req.user.nameAr || 'Student').trim();
  const nameParts = fullName.split(/\s+/);
  const billingData = {
    apartment: 'NA', building: 'NA', city: 'Cairo', country: 'EG',
    email: req.user.email || 'student@ka-platform.local',
    first_name: nameParts[0] || 'Student',
    floor: 'NA',
    last_name: nameParts.slice(1).join(' ') || 'NA',
    phone_number: method === 'wallet'
      ? walletNumber
      : String(req.user.phone || '01000000000').replace(/[^\d+]/g, '') || '01000000000',
    postal_code: 'NA', state: 'Cairo', street: 'NA',
  };

  const payKeyResp = await fetch(`${baseUrl}/acceptance/payment_keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      auth_token: authToken,
      amount_cents: Math.round(course.price * 100),
      expiration: 3600,
      order_id: paymobOrderId,
      billing_data: billingData,
      currency,
      integration_id: integrationId,
      lock_order_when_paid: 'false',
    }),
  });
  if (!payKeyResp.ok) {
    const errText = await payKeyResp.text();
    console.error('Paymob payment key failed:', errText);
    return res.status(500).json({ error: 'Paymob payment key generation failed' });
  }
  const payKeyData = await payKeyResp.json();
  const paymentKey = payKeyData.token;

  // Step 4: توجيه حسب الوسيلة
  //   card  → iframe URL (كما في v104)
  //   wallet→ POST /acceptance/payments بمصدر WALLET + رقم المحفظة → redirect_url
  //   kiosk → POST /acceptance/payments بمصدر KIOSK → bill_reference
  let checkoutUrl = null;
  let billReference = null;

  if (method === 'card') {
    const iframeId = config.iframeId || '000';
    checkoutUrl = `${baseUrl}/acceptance/iframes/${iframeId}?payment_token=${paymentKey}`;
  } else {
    const source = method === 'wallet'
      ? { subtype: 'WALLET', identifier: walletNumber }
      : { subtype: 'KIOSK' };
    const payResp = await fetch(`${baseUrl}/acceptance/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, payment_token: paymentKey }),
    });
    if (!payResp.ok) {
      const errText = await payResp.text();
      console.error(`Paymob ${method} payment failed:`, errText);
      return res.status(500).json({ error: `Paymob ${method} payment failed` });
    }
    const payData = await payResp.json();
    if (method === 'wallet') {
      checkoutUrl = payData.redirect_url || null;
      if (!checkoutUrl) {
        return res.status(500).json({ error: 'Paymob لم يُرجع رابط تأكيد المحفظة' });
      }
    } else {
      billReference = payData.bill_reference || String(payData.id || '');
      if (!billReference) {
        return res.status(500).json({ error: 'Paymob لم يُرجع مرجع دفع الكشك' });
      }
    }
  }

  // v111 — ندمج metadata الحالي (قد يحوي guest/paymentCode) بدل الكتابة فوقه
  let priorMeta = {};
  try { priorMeta = payment.metadata ? JSON.parse(payment.metadata) : {}; } catch {}
  await prisma.payment.update({
    where: { id: payment.id },
    data: {
      transactionId: String(paymobOrderId),
      metadata: JSON.stringify({
        ...priorMeta,
        paymobOrderId, method, billReference, pendingSince: new Date().toISOString(),
      }),
    },
  });

  // الكشك: لا redirect — الطالب يحصل على مرجع يدفع به عند أقرب كشك أمان/مصاري
  return res.json({
    method,
    checkoutUrl,
    billReference: billReference || undefined,
    paymentId: payment.id,
    paymentCode: paymentCode?.code || undefined,
  });
}

// =====================================================================
// PAYMENT SUCCESS / WEBHOOK
// =====================================================================

/**
 * 🔐 SECURITY FIX (C1): كانت هذه النقطة تُكمل الدفع وتُسجّل الطالب بمجرد
 * طلب من المتصفح — أي أن معرفة paymentId كانت كافية للحصول على أي مقرر
 * مدفوع مجاناً. الآن لا يكتمل الدفع إلا بعد التحقق من البوابة الفعلية:
 *
 *   - Stripe : retrieve لجلسة Checkout من metadata.sessionId — يجب أن تكون
 *              payment_status = 'paid'.
 *   - Paymob : استعلام أمر الدفع من Acceptance API — يجب أن يكون success=true.
 *
 * في حال تعذر التحقق (بدون مفاتيح/انقطاع شبكة) يبقى الدفع «قيد الانتظار»
 * ويُعاد للعميل retry=true بدل الاكتمال غير الموثق. المفتاح الخام
 * PAYMENT_TRUST_REDIRECT=true يُلغي هذا التحقق (للتجارب المحلية فقط —
 * لا تستخدمه في الإنتاج).
 */
router.get('/success', requireAuth, async (req, res) => {
  try {
    const { paymentId, session_id } = req.query;
    if (!paymentId) return res.status(400).json({ error: 'paymentId is required' });

    const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) return res.status(404).json({ error: 'Payment not found' });
    if (payment.userId !== req.user.id && req.user.role !== 'ADMIN' && req.user.role !== 'OWNER') {
      return res.status(403).json({ error: 'Not authorized' });
    }

    if (payment.status !== 'completed') {
      const verified = await verifyGatewayPayment(payment, session_id);
      if (verified === true) {
        await completePaymentAndEnroll(payment);
      } else {
        const trustRedirect = process.env.PAYMENT_TRUST_REDIRECT === 'true';
        // v123 — رفض الثقة العمياء في الإنتاج: لا تُتمّم مدفوعات بلا تحقق بوّابة خارج التطوير
        if (process.env.NODE_ENV === 'production' && trustRedirect) {
          const updated = await prisma.payment.findUnique({ where: { id: paymentId } });
          return res.json({ payment: updated, ok: false, verified: false, retry: true, message: 'Payment not verified yet — we will complete it automatically once the gateway confirms it.' });
        }
        if (!trustRedirect) {
          const updated = await prisma.payment.findUnique({ where: { id: paymentId } });
          return res.json({
            payment: updated,
            ok: false,
            verified: false,
            retry: true,
            message: 'Payment not verified yet — we will complete it automatically once the gateway confirms it.',
          });
        }
        // وضع الثقة العمياء (تطوير محلي فقط) — السلوك القديم
        await completePaymentAndEnroll(payment);
      }
    }

    const updated = await prisma.payment.findUnique({ where: { id: paymentId } });
    return res.json({ payment: updated, ok: true, verified: true });
  } catch (err) {
    console.error('Payment success error:', err);
    return res.status(500).json({ error: 'Failed to confirm payment' });
  }
});

/**
 * التحقق من حالة الدفع لدى البوابة (دون تعديل أي صفوف هنا).
 * يعيد true فقط إذا أكدت البوابة الدفع فعلياً.
 */
async function verifyGatewayPayment(payment, stripeSessionId) {
  try {
    if (payment.gateway === 'stripe') {
      // مفتاح Stripe: بوابة المالك (adminId=null) أو بوابة أدمن الدفع
      let gw = null;
      if (payment.adminId) {
        gw = await prisma.paymentGateway.findFirst({ where: { adminId: payment.adminId, name: 'stripe' } });
      }
      if (!gw || !gw.secretKey) {
        gw = await prisma.paymentGateway.findFirst({ where: { adminId: null, name: 'stripe' } });
      }
      if (!gw || !gw.secretKey) return false;

      let sessionId = stripeSessionId || null;
      if (!sessionId) {
        try {
          const meta = payment.metadata ? JSON.parse(payment.metadata) : {};
          sessionId = meta.sessionId || null;
        } catch { sessionId = null; }
      }
      if (!sessionId) return false;

      const stripe = new Stripe(gw.secretKey);
      const session = await stripe.checkout.sessions.retrieve(String(sessionId));
      if (!session) return false;
      // 🔐 v104 — اربط الجلسة بهذا الدفع تحديداً: session_id الوارد من الرابط
      // يجب أن يشير لجلسة صُنعت لنفس الدفعة وإلا رُفض — إغلاق ثغرة إكمال دفعة
      // بجلسة مدفوعة غريبة (تُعثر على الجلسة بمفاتيحنا فنمنع أي تطابق زيفي).
      if (session.client_reference_id && String(session.client_reference_id) !== String(payment.id)) return false;
      if (session.metadata?.paymentId && String(session.metadata.paymentId) !== String(payment.id)) return false;
      return session.payment_status === 'paid' || session.status === 'complete';
    }

    if (payment.gateway === 'paymob') {
      let gw = null;
      if (payment.adminId) {
        gw = await prisma.paymentGateway.findFirst({ where: { adminId: payment.adminId, name: 'paymob' } });
      }
      if (!gw || !gw.apiKey) {
        gw = await prisma.paymentGateway.findFirst({ where: { adminId: null, name: 'paymob' } });
      }
      if (!gw || !gw.apiKey) return false;

      // v104 — عنوان إقليمي قابل للضبط (مصر الافتراضية)
      let config = {};
      try { config = gw.config ? JSON.parse(gw.config) : {}; } catch { config = {}; }
      const baseUrl = String(config.baseUrl || 'https://accept.paymob.com/api').replace(/\/+$/, '');

      // استعلام أمر الدفع عبر Acceptance API
      // 🔐 v104 — إصلاح جوهري: توثيق الاستعلام يكون ببارامتر token في الرابط
      // (وثائق Paymob الرسمية) — ترويسة Bearer كانت تُرفض فلا يكتمل الدفع
      // أبداً من صفحة العودة، ويلزم الويبهوك وحده.
      const authResp = await fetch(`${baseUrl}/auth/tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: gw.apiKey }),
      });
      if (!authResp.ok) return false;
      const { token } = await authResp.json();
      const orderId = payment.transactionId; // رقم أمر الدفع لدى Paymob
      if (!orderId) return false;
      const orderResp = await fetch(`${baseUrl}/ecommerce/orders/${orderId}?token=${encodeURIComponent(token)}`);
      if (!orderResp.ok) return false;
      const order = await orderResp.json();
      if (!order) return false;
      // 🔐 v104 — اربط الأمر بهذا الدفع تحديداً (منع إكمال دفعة بأمر غريب)
      if (order.id != null && String(order.id) !== String(orderId)) return false;
      return !!(order.success === true || String(order.state || '').toUpperCase() === 'SUCCESS');
    }

    return false;
  } catch (e) {
    console.error('verifyGatewayPayment failed (non-fatal):', e?.message || e);
    return false;
  }
}

/**
 * POST /api/payments/webhook/stripe
 * Stripe webhook (raw body). Verify signature, mark payment completed, enroll.
 */
router.post('/webhook/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    // The webhook secret can be on owner's gateway or any admin's. Try owner first, then scan all.
    const ownerGw = await prisma.paymentGateway.findFirst({
      where: { adminId: null, name: 'stripe' },
    });
    if (!ownerGw || !ownerGw.isEnabled || !ownerGw.secretKey) {
      return res.status(400).json({ error: 'Stripe not configured' });
    }

    const stripe = new Stripe(ownerGw.secretKey);
    const sig = req.headers['stripe-signature'];
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, sig, ownerGw.webhookSecret || '');
    } catch (err) {
      console.error('Stripe webhook signature failed:', err.message);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const paymentId = session.client_reference_id;
      if (paymentId) {
        const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
        if (payment && payment.status !== 'completed') {
          // v106 — إتمام موحد: transactionId يُضبط داخل completePaymentAndEnroll
          await completePaymentAndEnroll(payment, { transactionId: session.id });
        }
      }
    }

    return res.json({ received: true });
  } catch (err) {
    console.error('Stripe webhook error:', err);
    return res.status(500).json({ error: 'Webhook failed' });
  }
});

// =====================================================================
// v104 — PAYMOB WEBHOOK (HMAC-SHA512) + PUBLIC RETURN ENDPOINT
// =====================================================================

/**
 * سلسلة التوثيق القياسية لويبهوك Paymob — وثائق Paymob الرسمية وإضافة
 * WooCommerce الرسمية (helpers/admin-helper.php::hash):
 * القيم فقط بهذا الترتيب تماماً ودون أي فواصل، والمنطقيات كنص 'true'/'false'.
 * ثم HMAC-SHA512 بسر HMAC الخاص بالتاجر وتُرسل Paymob النتيجة في بارامتر ?hmac=.
 */
const PAYMOB_HMAC_FIELDS_CURRENT = [
  'amount_cents', 'created_at', 'currency', 'error_occured',
  'has_parent_transaction', 'id', 'integration_id',
  'is_3d_secure', 'is_auth', 'is_capture', 'is_refunded',
  'is_standalone_payment', 'is_voided',
  'order.id', 'owner', 'pending',
  'source_data.pan', 'source_data.sub_type', 'source_data.type', 'success',
];

// الحسابات العتيقة كانت ترسل error_occurences بدل error_occured وتضمّن
// order.merchant_order_id/order.paid_amount/order.notification_method بدل
// has_parent_transaction/id/integration_id/owner — نقبل الصيغتين.
const PAYMOB_HMAC_FIELDS_LEGACY = [
  'amount_cents', 'created_at', 'currency', 'error_occurences',
  'is_3d_secure', 'is_auth', 'is_capture', 'is_refunded',
  'is_standalone_payment', 'is_voided',
  'order.id', 'order.merchant_order_id', 'order.paid_amount', 'order.notification_method',
  'pending',
  'source_data.pan', 'source_data.sub_type', 'source_data.type', 'success',
];

/** بناء سلسلة التوثيق من جسم الويبهوك: القيم فقط بالترتيب المعلن */
function buildPaymobHmacString(obj, fields) {
  let out = '';
  for (const path of fields) {
    let v = obj;
    for (const part of path.split('.')) v = v == null ? undefined : v[part];
    if (v === undefined || v === null || v === '') { out += ''; continue; }
    if (typeof v === 'boolean') out += v ? 'true' : 'false';
    else out += String(v);
  }
  return out;
}

/**
 * مقارنة توقيع الويبهوك مع الأسرار المعروفة (صيغتا الحسابات الحالية والعتيقة).
 * timingSafeEqual لمنع قياس زمن المقارنة. يعيد { ok, variant } أو { ok: false }.
 */
function verifyPaymobHmac(obj, received, secrets) {
  const got = String(received || '').toLowerCase().trim();
  if (!got) return { ok: false };
  for (const secret of secrets) {
    for (const [variant, fields] of [
      ['current', PAYMOB_HMAC_FIELDS_CURRENT],
      ['legacy', PAYMOB_HMAC_FIELDS_LEGACY],
    ]) {
      const expected = crypto
        .createHmac('sha512', String(secret))
        .update(buildPaymobHmacString(obj, fields))
        .digest('hex');
      const a = Buffer.from(expected);
      const b = Buffer.from(got);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return { ok: true, variant };
    }
  }
  return { ok: false };
}

/** دمج بيانات المعاملة القادمة من Paymob في metadata الدفعة (JSON نصي) */
function mergePaymobMetadata(existing, obj) {
  let meta = {};
  try { meta = existing ? JSON.parse(existing) : {}; } catch { meta = {}; }
  return JSON.stringify({
    ...meta,
    paymobTransactionId: obj?.id != null ? String(obj.id) : meta.paymobTransactionId,
    paymobSuccess: obj?.success === true,
    paymobPending: obj?.pending === true,
    paymobSource: obj?.source_data?.type || undefined,
    paymobReceiptUrl: obj?.data?.receipt_url || undefined,
    lastWebhookAt: new Date().toISOString(),
  });
}

/**
 * إتمام الدفع + تسجيل الطالب في المقرر — المعاملة الذرية نفسها في كل المسارات
 * (/success و /return والويبهوكين). آمن للاستدعاء المتكرر (idempotent بالفحص
 * أعلاه: لا نلمس دفعة مكتملة).
 */
async function completePaymentAndEnroll(payment, opts = {}) {
  let delivery = null;
  await prisma.$transaction(async (tx) => {
    // idempotent: لا نعيد المعالجة لدفعة مكتملة (ويبهوكات Paymob المكررة آمنة)
    const cur = await tx.payment.findUnique({ where: { id: payment.id }, select: { status: true } });
    if (cur?.status === 'completed') return;
    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: { status: 'completed', ...(opts.transactionId ? { transactionId: opts.transactionId } : {}) },
    });
    // v106 — المحرك المالي: قيد SALE_CREDIT + توليد كود الوصول (داخل المعاملة)
    delivery = await postPaymentLedger(tx, updated);
    // v111 — النموذج (كود الدفع): إن وُجد كود دفع (kind='payment') للدفعة يُفعّل المقرر
    //   تلقائيًا عند تأكيد الدفع (paymentCodeAutoActivate=true) دون استبدال يدوي للكود.
    if (delivery?.paymentCodeRow && delivery.paymentCodeAutoActivate) {
      await tx.enrollment.upsert({
        where: { studentId_courseId: { studentId: payment.userId, courseId: payment.courseId } },
        create: { studentId: payment.userId, courseId: payment.courseId },
        update: { removedAt: null }, // v87 — اكتمال الدفع يعيد تفعيل تسجيل مُزال إزالة ناعمة
      });
      const now = new Date();
      const durMs = (Number(delivery.paymentCodeRow.durationDays) || 365) * 86400000;
      await tx.accessCode.update({
        where: { id: delivery.paymentCodeRow.id },
        data: { activatedAt: now, expiresAt: new Date(now.getTime() + durMs) },
      });
    } else if (!delivery?.codeRow) {
      // v110 — النموذج (أ): إن وُلِّد كود OTP (autoAccessCodeOnPayment=true) يُؤجَّل التسجيل
      //   حتى يستبدل الطالب الكود، فيكون الـOTP هو بوابة تفعيل الدخول. وإلا (إعداد قديم
      //   أو كود يدوي بلا OTP) يُسجَّل تلقائيًا كما كان.
      await tx.enrollment.upsert({
        where: { studentId_courseId: { studentId: payment.userId, courseId: payment.courseId } },
        create: { studentId: payment.userId, courseId: payment.courseId },
        update: { removedAt: null }, // v87 — اكتمال الدفع يعيد تفعيل تسجيل مُزال إزالة ناعمة
      });
    }
  });
  // التسليم بعد تثبيت المعاملة — fire-and-forget، لا يعطل التسجيل الفوري
  if (delivery?.codeRow) {
    dispatchAccessCodeDelivery(delivery).catch((e) => console.error('delivery dispatch failed (non-fatal):', e?.message || e));
  }
}

/**
 * v104 — POST /api/payments/webhook/paymob
 * نداء Paymob الخادمي (Transaction processed callback) — الضمان الرسمي
 * لاكتمال الدفع حتى لو أغلق الطالب المتصفح أو انقطعت النت عند العودة.
 *
 *  - الجسم JSON: { type: 'TRANSACTION', obj: { ... معاملة البوابة ... } }
 *  - التوقيع في بارامتر ?hmac= (حتى مع POST) — HAMC-SHA512 بسر HMAC.
 *  - merchant_order_id هو payment.id (كتبناه عند إنشاء أمر الدفع).
 *  - مكتمل؟ لا شيء — idempotent.
 *  - success=true وغير مُلغى/مُسترد/معلّق → إتمام + تسجيل الطالب تلقائياً.
 *  - success=false صريح → تحويل الدفعة المعلقة إلى «فاشل» لسجل نظيف.
 *  - توقيع فاسد → 403 (وPaymob يعيد الإرسال لاحقاً — والفتح الخبيث مرفوض).
 */
router.post('/webhook/paymob', async (req, res) => {
  try {
    const body = req.body || {};
    const obj = body.obj;
    if (!obj || typeof obj !== 'object') {
      return res.status(400).json({ error: 'Missing obj payload' });
    }
    // أنواع النداءات الأخرى (DELIVERY_STATUS …) لا تعلمنا شيئاً عن الدفع
    if (body.type && body.type !== 'TRANSACTION') {
      return res.json({ received: true, ignored: body.type });
    }

    const hmacReceived = String(req.query.hmac || req.headers['hmac'] || body.hmac || '');
    if (!hmacReceived) {
      return res.status(400).json({ error: 'Missing hmac signature' });
    }

    // 1) إيجاد الدفعة — merchant_order_id هو payment.id، والاحتياط برقم أمر Paymob
    const merchantOrderId = obj?.order?.merchant_order_id != null ? String(obj.order.merchant_order_id) : '';
    const paymobOrderId = obj?.order?.id != null ? String(obj.order.id) : '';
    let payment = null;
    if (merchantOrderId) {
      payment = await prisma.payment.findUnique({ where: { id: merchantOrderId } }).catch(() => null);
    }
    if (!payment && paymobOrderId) {
      payment = await prisma.payment.findFirst({
        where: { transactionId: paymobOrderId, gateway: 'paymob' },
      });
    }

    // 2) مرشّح أسرار HMAC: بوابة صاحب الدفعة + بوابة المالك (السرّ واحد
    //    في حساب Paymob لدى المالك/الأدمن — نقبل أي منهما)
    const gwWhere = { name: 'paymob', webhookSecret: { not: null } };
    if (payment) gwWhere.OR = [{ adminId: payment.adminId }, { adminId: null }];
    const gateways = await prisma.paymentGateway.findMany({ where: gwWhere });
    const secrets = [...new Set(gateways.map((g) => g.webhookSecret).filter(Boolean))];
    if (secrets.length === 0) {
      console.error('Paymob webhook: no HMAC secret configured (paymob gateway disabled or secret missing)');
      return res.status(400).json({ error: 'HMAC secret not configured' });
    }

    // 3) توثيق التوقيع — الرفض الصريح لأي تلاعب
    const verdict = verifyPaymobHmac(obj, hmacReceived, secrets);
    if (!verdict.ok) {
      console.error('Paymob webhook HMAC FAILED', { merchantOrderId, paymobOrderId });
      return res.status(403).json({ error: 'Invalid HMAC signature' });
    }

    // 4) دفعة مجهولة بتوقيع سليم — نستقبل دون فعل (قد تسبق مزامنة قاعدة أخرى)
    if (!payment) {
      return res.json({ received: true, matched: true, note: 'payment not found' });
    }

    const paid = obj.success === true
      && obj.pending !== true
      && obj.is_voided !== true
      && obj.is_refunded !== true
      && obj.is_void !== true
      && obj.is_refund !== true
      && obj.error_occured !== true
      && obj.error_occurences !== true;

    if (payment.status !== 'completed') {
      if (paid) {
        await prisma.payment.update({
          where: { id: payment.id },
          data: { metadata: mergePaymobMetadata(payment.metadata, obj) },
        });
        await completePaymentAndEnroll(payment);
        console.log('Paymob webhook: payment completed + enrolled', payment.id);
        return res.json({ received: true, matched: true, completed: true });
      }
      if (obj.success === false && payment.status === 'pending') {
        // فشل صريح من البوابة — نعلّمه ليظهر في سجل المدفوعات بوضوح
        await prisma.payment.update({
          where: { id: payment.id },
          data: { status: 'failed', metadata: mergePaymobMetadata(payment.metadata, obj) },
        });
        return res.json({ received: true, matched: true, failed: true });
      }
    }
    return res.json({ received: true, matched: true, completed: payment.status === 'completed' });
  } catch (err) {
    console.error('Paymob webhook error:', err);
    // 500 يجعل Paymob يعيد الإرسال — والـ idempotency أعلاه يجعل التكرار آمناً
    return res.status(500).json({ error: 'Webhook failed' });
  }
});

/**
 * v104 — GET /api/payments/return
 * صفحة نتيجة الدفع (عودة الطالب من iframe البوابة) تستدعيها للتحقق وإتمام
 * الدفع. عامة بلا جلسة — والاستجابة حقولاً دنيا فقط (لا مبالغ ولا بيانات شخصية).
 *
 * بارامترات مقبولة (أي واحد يكفي):
 *  - paymentId         (= payment.id — مسار Stripe)
 *  - merchant_order_id (= payment.id — تمرره Paymob في الرابط أحياناً)
 *  - order             (= رقم أمر الدفع لدى Paymob = transactionId المخزّن)
 *  - session_id        (اختياري — جلسة Stripe من الرابط لتسريع التحقق)
 *
 * الإتمام يجري فقط بعد التحقق من البوابة نفسها (verifyGatewayPayment) —
 * نفس شرط أمان /success تماماً، لذا لا بأس من كونها عامة.
 * يفيد أيضاً حين يتأخر الويبهوك لحظة عودة الطالب: تعيد pending + retry
 * فتحوّل العميل للانتظار/الاستقصاء بدل رسالة فشل خادعة.
 */
router.get('/return', async (req, res) => {
  try {
    const { paymentId, merchant_order_id: merchantOrderId, order, session_id: sessionId } = req.query;

    // إيجاد الدفعة بأي مرجع ورد من البوابة/الرابط
    let payment = null;
    const byId = paymentId || merchantOrderId;
    if (byId) {
      payment = await prisma.payment.findUnique({ where: { id: String(byId) } }).catch(() => null);
    }
    if (!payment && order) {
      payment = await prisma.payment.findFirst({ where: { transactionId: String(order) } });
    }
    if (!payment) return res.json({ found: false, completed: false });

    if (payment.status === 'completed') {
      return res.json({ found: true, completed: true, pending: false });
    }

    // حيّز التحقق لدى البوابة — ينجح إن سبق الويبهوكُ العودةَ أو للدفع الفوري
    const verified = await verifyGatewayPayment(payment, sessionId || null);
    if (verified === true) {
      await completePaymentAndEnroll(payment);
      return res.json({ found: true, completed: true, pending: false });
    }
    if (payment.status === 'failed') {
      return res.json({ found: true, completed: false, failed: true });
    }
    return res.json({ found: true, completed: false, pending: true, retry: true });
  } catch (err) {
    console.error('Payment return check error:', err);
    return res.status(500).json({ error: 'Failed to check payment' });
  }
});

// =====================================================================
// v112 — المحفظة المباشرة: قائمة المدفوعات المعلّقة + تأكيد يدوي
// لا ويبهوك لهذه الوسيلة (دفع مباشر خارج المنصة)، فيؤكّد المالك/الأدمن
// استلام التحويل فيُكمَّل الدفع ويُفعّل المقرر آليًا (completePaymentAndEnroll).
// =====================================================================

/**
 * GET /api/payments/wallet-pending
 * OWNER — كل دفعات المحفظة المباشرة المعلّقة.
 * ADMIN  — فقط دفعات مقرراته (payment.adminId = المستخدم).
 */
router.get('/wallet-pending', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const where = { gateway: 'wallet', status: 'pending' };
    if (req.user.role === 'ADMIN') where.adminId = req.user.id;
    const payments = await prisma.payment.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        user: { select: { id: true, nameAr: true, nameEn: true, username: true, email: true, studentCode: true } },
        course: { select: { id: true, titleAr: true, titleEn: true } },
      },
    });
    // نُلحق كود الدفع والوجهة من metadata لعرضها بجانب كل صف
    const rows = payments.map((p) => {
      let meta = {};
      try { meta = p.metadata ? JSON.parse(p.metadata) : {}; } catch {}
      return {
        id: p.id, amount: p.amount, currency: p.currency,
        createdAt: p.createdAt, adminId: p.adminId,
        student: p.user, course: p.course,
        paymentCode: meta.paymentCode || null,
        payeeNumber: meta.payeeNumber || null,
        payeeName: meta.payeeName || null,
        provider: meta.provider || null,
      };
    });
    return res.json({ payments: rows });
  } catch (err) {
    console.error('Wallet pending list error:', err);
    return res.status(500).json({ error: 'Failed to fetch pending wallet payments' });
  }
});

/**
 * POST /api/payments/:id/confirm-wallet
 * OWNER أو الأدمن صاحب المقرر — تأكيد استلام تحويل المحفظة المباشرة.
 * يُكمَّل الدفع ويُفعّل المقرر (وكود الدفع إن وُجد) عبر completePaymentAndEnroll.
 */
router.post('/:id/confirm-wallet', requireAuth, requireRole('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const payment = await prisma.payment.findUnique({ where: { id: req.params.id } });
    if (!payment) return res.status(404).json({ error: 'Payment not found' });
    if (payment.gateway !== 'wallet') {
      return res.status(400).json({ error: 'هذا الدفع ليس وسيلة المحفظة المباشرة' });
    }
    // صلاحية: الأدمن يؤكّد فقط دفعات مقرراته؛ المالك يؤكّد الكل
    if (req.user.role === 'ADMIN' && payment.adminId !== req.user.id) {
      return res.status(403).json({ error: 'ليس لديك صلاحية تأكيد هذا الدفع' });
    }
    if (payment.status === 'completed') {
      return res.json({ ok: true, already: true, payment });
    }
    if (payment.status === 'failed') {
      return res.status(400).json({ error: 'هذا الدفع فشل ولا يمكن تأكيده' });
    }
    await completePaymentAndEnroll(payment, { transactionId: `WALLET-MANUAL-${payment.id}` });
    const updated = await prisma.payment.findUnique({ where: { id: payment.id } });
    return res.json({ ok: true, payment: updated });
  } catch (err) {
    console.error('Confirm wallet payment error:', err);
    return res.status(500).json({ error: err?.message || 'Failed to confirm wallet payment' });
  }
});

// =====================================================================
// USER & ADMIN PAYMENT HISTORY
// =====================================================================

/**
 * GET /api/payments/me
 * Current user's payment history.
 */
router.get('/me', requireAuth, async (req, res) => {
  try {
    const payments = await prisma.payment.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: 'desc' },
      include: {
        course: { select: { id: true, titleAr: true, titleEn: true, image: true } },
      },
    });
    return res.json({ payments });
  } catch (err) {
    console.error('List user payments error:', err);
    return res.status(500).json({ error: 'Failed to fetch payments' });
  }
});

/**
 * GET /api/payments/admin/all
 * Admin — list payments for courses they own (via their teachers).
 * Owner — list ALL payments.
 */
router.get('/admin/all', requireAuth, requirePermission('view_payments'), async (req, res) => {
  try {
    let where = {};
    if (req.user.role === 'ADMIN') {
      // Payments for courses whose teacher was created by this admin
      where = { course: { teacher: { createdByAdminId: req.user.id } } };
    }
    const payments = await prisma.payment.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { id: true, nameAr: true, nameEn: true, username: true, email: true } },
        course: { select: { id: true, titleAr: true, titleEn: true } },
      },
    });
    return res.json({ payments });
  } catch (err) {
    console.error('List all payments error:', err);
    return res.status(500).json({ error: 'Failed to fetch payments' });
  }
});

/**
 * GET /api/payments/admin/revenue
 * Admin — revenue summary for the current admin (their net share + commission paid to owner).
 * Owner — see /owner/revenue instead.
 */
router.get('/admin/revenue', requireAuth, requireRole('ADMIN'), requirePermission('view_payments'), async (req, res) => { // v95 — عرض المدفوعات
  try {
    const payments = await prisma.payment.findMany({
      where: {
        status: 'completed',
        adminId: req.user.id,
      },
      select: {
        amount: true, ownerShare: true, adminShare: true,
        gateway: true, createdAt: true, currency: true, settlementStatus: true,
      },
    });

    const summary = {
      totalPayments: payments.length,
      totalAmount: 0,
      totalOwnerShare: 0,  // commission paid to owner
      totalAdminShare: 0,  // admin's net revenue
      pendingSettlement: 0, // pending commission to be settled to owner (Paymob only)
      byGateway: { stripe: { count: 0, amount: 0, net: 0 }, paymob: { count: 0, amount: 0, net: 0 } },
      byMonth: {},
    };

    for (const p of payments) {
      summary.totalAmount += p.amount;
      summary.totalOwnerShare += p.ownerShare;
      summary.totalAdminShare += p.adminShare;
      if (p.settlementStatus === 'pending') {
        summary.pendingSettlement += p.ownerShare;
      }
      if (summary.byGateway[p.gateway]) {
        summary.byGateway[p.gateway].count += 1;
        summary.byGateway[p.gateway].amount += p.amount;
        summary.byGateway[p.gateway].net += p.adminShare;
      }
      const month = p.createdAt.toISOString().slice(0, 7);
      if (!summary.byMonth[month]) {
        summary.byMonth[month] = { count: 0, amount: 0, net: 0 };
      }
      summary.byMonth[month].count += 1;
      summary.byMonth[month].amount += p.amount;
      summary.byMonth[month].net += p.adminShare;
    }

    // Round
    summary.totalAmount = Math.round(summary.totalAmount * 100) / 100;
    summary.totalOwnerShare = Math.round(summary.totalOwnerShare * 100) / 100;
    summary.totalAdminShare = Math.round(summary.totalAdminShare * 100) / 100;
    summary.pendingSettlement = Math.round(summary.pendingSettlement * 100) / 100;
    for (const gw of Object.keys(summary.byGateway)) {
      summary.byGateway[gw].amount = Math.round(summary.byGateway[gw].amount * 100) / 100;
      summary.byGateway[gw].net = Math.round(summary.byGateway[gw].net * 100) / 100;
    }
    for (const m of Object.keys(summary.byMonth)) {
      summary.byMonth[m].amount = Math.round(summary.byMonth[m].amount * 100) / 100;
      summary.byMonth[m].net = Math.round(summary.byMonth[m].net * 100) / 100;
    }

    return res.json({ revenue: summary });
  } catch (err) {
    console.error('Admin revenue error:', err);
    return res.status(500).json({ error: 'Failed to fetch admin revenue' });
  }
});

/**
 * v106 — المسار ج: صفحة دفع عامة للضيف بلا حساب مسبق.
 * POST /api/payments/guest-checkout  { courseId, email, name?, phone?, gateway? }
 * ينشئ حساب طالب آليًا (mustChangePassword=true) ثم يبدأ الدفع كالمعتاد عبر
 * initiatePaymobCheckout/initiateStripeCheckout. بيانات الاعتماد المؤقتة تُدمج
 * في استجابة البوابة (مرة واحدة للضيف) وتُسلَّم لاحقًا مع كود التفعيل بالبريد.
 */
router.post('/guest-checkout', async (req, res) => {
  try {
    const { courseId, email, name, phone, gateway } = req.body || {};
    if (!courseId || !email) return res.status(400).json({ error: 'courseId and email are required' });
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    // v122.4 — إعادة منطق v121-2: course.isFree مصدر الحقيقة (لا price<=0).
    if (!course || course.isFree) return res.status(400).json({ error: 'Course not found or free — no checkout needed' });

    // إنشاء حساب طالب آلي للضيف (mustChangePassword=true — حقل v80 القائم)
    const { user, tempPassword, reused } = await provisionGuestStudent({ email, name });

    const adminId = await adminIdForCourse(prisma, courseId);

    // v122.10 — سلسلة الأولويات نفسها لمسار الضيف: الإيقاف (v121.1) لم يعد
    // يرفض الدفع كلياً — يُتخطى صف الأدمن وتُطبَّق وسيلة المالك الافتراضية.
    const adminSuspended = !(await adminGatewaysAllowed(adminId));

    // v112 — إعدادات الدفع: حدّد الوسيلة. في وضع «المحفظة فقط» نُوجّه الضيف للمحفظة المباشرة.
    const gSettings = await getPayoutSettings();
    let gwName = (gateway || '').toLowerCase();
    if (gSettings.walletOnly) gwName = 'wallet';
    if (!gwName) gwName = 'paymob';

    const isGuestDirectWallet = gwName === 'wallet';
    await ensureGatewaysExist(adminId);
    await ensureGatewaysExist(null); // v122.10 — صفوف المالك الافتراضية للسقوط
    let gw = null;
    let gwSource = null;
    if (isGuestDirectWallet) {
      if (gSettings.walletEnabled === false) {
        return res.status(400).json({ error: 'استقبال مدفوعات المحفظة موقوف مؤقتاً من إعدادات الدفع العامة' });
      }
      const r = await resolveGatewayForCourse(adminId, 'wallet', { adminSuspended });
      if (!r) {
        return res.status(400).json({ error: 'الدفع بالمحفظة المباشرة غير مفعّل لهذا المقرر حالياً — لا توجد وسيلة محفظة مفعّلة للأدمن ولا للمالك' });
      }
      gw = r.gw;
      gwSource = r.source;
    } else {
      const r = await resolveGatewayForCourse(adminId, gwName, { adminSuspended });
      if (!r) return res.status(400).json({ error: gwName + ' gateway not enabled for this course' });
      gw = r.gw;
      gwSource = r.source;
    }

    // v122.10 — المستلم الفعلي للمال يحدد صف الدفعة الإداري (كالمسار العادي)
    const paymentAdminId = gwSource === 'owner' ? null : adminId;
    const courseAdminId = adminId;

    const split = await calculateCommission(course.price, course.id, course.teacherId);
    const payment = await prisma.payment.create({
      data: {
        userId: user.id,
        courseId,
        adminId: paymentAdminId,
        amount: course.price,
        currency: course.currency || 'EGP',
        gateway: gwName,
        status: 'pending',
        commissionType: split.commissionType,
        commissionRate: split.commissionRate,
        ownerShare: split.ownerShare,
        adminShare: split.adminShare,
        teacherShare: split.teacherShare ?? split.adminShare,
        settlementStatus: gwName === 'stripe' ? 'settled' : 'pending',
        // v122.10 — نفس توثيق مستلم المال كما في المسار العادي
        metadata: JSON.stringify({
          guestPhone: phone || null, guestName: name || null, guestCheckout: true,
          courseAdminId: courseAdminId || null,
          walletSource: gwSource || null,
        }),
      },
    });

    // v111 — كود الدفع للضيف (توليد + تسليم قبل تنفيذ البوابة)
    let gPaymentCode = null;
    if (gSettings.paymentCodeEnabled) {
      gPaymentCode = await createPaymentCode(prisma, payment, gSettings);
      dispatchAccessCodeDelivery({
        codeRow: gPaymentCode,
        student: { id: user.id, email: user.email, nameAr: user.nameAr, nameEn: user.nameEn, studentCode: user.studentCode, phone: phone || undefined },
        course: { title: course.titleAr || course.titleEn },
        deliveryChannel: gSettings.deliveryChannel,
      }).catch((e) => console.error('[v111] guest payment code delivery failed (non-fatal):', e?.message || e));
    }

    // دمج بيانات الاعتماد المؤقتة في استجابة البوابة (مرة واحدة للضيف)
    const extra = { username: user.username, mustChangePassword: !reused };
    if (!reused) extra.tempPassword = tempPassword;
    const origJson = res.json.bind(res);
    let merged = false;
    res.json = (body) => { if (!merged) { merged = true; return origJson({ ...body, ...extra }); } return res; };

    // v113 — المحفظة المباشرة للضيف: لا نداء لبوابة — تعليمات تحويل + كود دفع،
    // ويُؤكَّد الدفع يدويًا من المالك/الأدمن كما في المسار العادي.
    // v122.10 — الوجهة وفق السلسلة: صف الأدمن أو صف المالك الافتراضي، وبيان
    // المستلم في metadata (walletSource) ليتأكد المستلم الصحيح هو من يؤكد.
    if (isGuestDirectWallet) {
      const wcfg = parseGatewayConfig(gw.config);
      let priorMeta = {};
      try { priorMeta = payment.metadata ? JSON.parse(payment.metadata) : {}; } catch {}
      await prisma.payment.update({
        where: { id: payment.id },
        data: {
          metadata: JSON.stringify({
            ...priorMeta,
            kind: 'direct_wallet',
            paymentCode: gPaymentCode?.code || null,
            payeeNumber: wcfg.payeeNumber || null,
            payeeName: wcfg.payeeName || null,
            provider: wcfg.provider || null,
            walletSource: gwSource,
            pendingSince: new Date().toISOString(),
          }),
        },
      });
      // v122.3 — نفس الرسالة التلقائية لضيف الدفع (بريده إلزامي في الطلب)
      if (wcfg.payeeNumber) {
        dispatchWalletStartEmail({
          student: { id: user.id, email: user.email, nameAr: name || user.nameAr, nameEn: user.nameEn },
          course,
          amount: payment.amount,
          currency: payment.currency,
          payeeNumber: wcfg.payeeNumber,
          provider: wcfg.provider || null,
          paymentCode: gPaymentCode?.code || null,
          adminId: paymentAdminId,
        });
      }
      return res.json({
        gateway: 'wallet',
        direct: true,
        paymentId: payment.id,
        paymentCode: gPaymentCode?.code || undefined,
        walletPayeeNumber: wcfg.payeeNumber || undefined,
        walletProvider: wcfg.provider || undefined,
        amount: payment.amount,
        currency: payment.currency,
      });
    }

    if (gwName === 'stripe') {
      await initiateStripeCheckout(req, res, payment, course, gw, gwSource === 'owner' ? null : adminId, gPaymentCode);
    } else {
      await initiatePaymobCheckout(req, res, payment, course, gw, 'card', null, gPaymentCode);
    }
    // initiateXxx تستدعي res.json بالفعل (مدمجةً بالاعتماد أعلاه) — لا نُعيد الإرسال
  } catch (err) {
    console.error('Guest checkout error:', err);
    return res.status(500).json({ error: err.message || 'Guest checkout failed' });
  }
});

export default router;
