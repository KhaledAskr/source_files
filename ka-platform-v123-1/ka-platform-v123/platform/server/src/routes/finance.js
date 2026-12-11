/**
 * v106 — مسارات المحرك المالي للمدرسين (Owner + Teacher + Cron)
 * ============================================================
 * المالك (requirePermission('manage_payments/...')):
 *   GET    /api/finance/settings                       إعدادات المحرك
 *   PUT    /api/finance/settings                       تحديث الإعدادات
 *   GET    /api/finance/commission-rules               قواعد العمولة
 *   POST   /api/finance/commission-rules               إنشاء قاعدة
 *   PATCH  /api/finance/commission-rules/:id           تعديل
 *   DELETE /api/finance/commission-rules/:id           حذف
 *   GET    /api/finance/wallets                        محافظ كل المدرسين
 *   GET    /api/finance/wallets/:teacherId             محفظة + آخر قيود
 *   GET    /api/finance/wallets/:teacherId/statement   كشف الحساب (مقسّم صفحات)
 *   POST   /api/finance/wallets/:teacherId/adjustment  تصحيح يدوي (ADJUSTMENT)
 *   GET    /api/finance/payouts                        الدفعات
 *   GET    /api/finance/payouts/:id                    تفاصيل دفعة + عناصر
 *   POST   /api/finance/payouts/build                  بناء دفعة من المستحقين
 *   POST   /api/finance/payouts/:id/approve            اعتماد
 *   POST   /api/finance/payouts/:id/cancel             إلغاء
 *   POST   /api/finance/payouts/:id/execute            تنفيذ (يدوي = SUBMITTED)
 *   POST   /api/finance/payouts/:id/items/:itemId/result  تسجيل نتيجة عنصر
 *   GET    /api/finance/payouts/:id/export             تصدير CSV
 *
 * المدرس (requireTeacherPermission('teach_finance/...')):
 *   GET    /api/finance/me/wallet                      محفظتي
 *   GET    /api/finance/me/statement                   كشفي
 *   GET    /api/finance/me/accounts                    حسابات تحويلي
 *   POST   /api/finance/me/accounts                    إضافة حساب
 *   PATCH  /api/finance/me/accounts/:id               تعديل
 *   DELETE /api/finance/me/accounts/:id               حذف
 *
 * المجدول (CRON_SECRET):
 *   GET    /api/internal/cron/settlement               تقادم يومي + بناء أسبوعي
 */
import { Router } from 'express';
import crypto from 'node:crypto';
import prisma from '../utils/prisma.js';
import {
  requireAuth,
  requirePermission,
  requireTeacherPermission,
} from '../middleware/auth.js';
import { getPayoutSettings } from './activation.js';
import {
  computeBalances, reconcileWallet, postAdjustment,
  postPayoutDebit, postPayoutReversal, runDailySettlement,
} from '../utils/ledger.js';
import {
  runAdminDailySettlement,
} from '../utils/adminLedger.js'; // v108 — تقادم محفظة الأدمن
import {
  validateAccount, splitByChannelLimit, submitBatch,
} from '../utils/paymobPayout.js';
import { solveCommissionForCourse } from '../utils/commission.js';

const router = Router();

// ───────────────────────────── helpers ─────────────────────────────
async function serializeWallet(teacherId) {
  const w = await prisma.teacherWallet.findUnique({
    where: { teacherId },
    include: { teacher: { select: { id: true, username: true, nameAr: true, nameEn: true, email: true } } },
  });
  if (!w) return null;
  const bal = await computeBalances(teacherId); // الدفتر = المصدر الموثوق
  return {
    teacherId: w.teacherId,
    teacher: w.teacher,
    availableBalance: bal.available,
    pendingBalance: bal.pending,
    totalEarned: bal.totalEarned,
    totalPaidOut: bal.totalPaidOut,
    currency: w.currency,
  };
}

async function serializeBatch(batchId) {
  const b = await prisma.payoutBatch.findUnique({
    where: { id: batchId },
    include: {
      items: {
        orderBy: { createdAt: 'asc' },
        include: {
          teacher: { select: { id: true, username: true, nameAr: true, nameEn: true } },
        },
      },
    },
  });
  if (!b) return null;
  return {
    id: b.id,
    batchNumber: b.batchNumber,
    status: b.status,
    totalAmount: b.totalAmount,
    itemCount: b.itemCount,
    mode: b.mode,
    approvedById: b.approvedById,
    approvedAt: b.approvedAt,
    createdAt: b.createdAt,
    items: b.items.map((it) => ({
      id: it.id, teacherId: it.teacherId, teacher: it.teacher,
      amount: it.amount, fees: it.fees, feeBearer: it.feeBearer, channel: it.channel,
      netToTeacher: netToTeacher(it.amount, it.fees, it.feeBearer),
      status: it.status, providerRef: it.providerRef, failureReason: it.failureReason,
      createdAt: it.createdAt,
    })),
  };
}

/**
 * v115 — حساب رسوم التحويل لعنصر صرف وفق قناة وإعدادات PayoutSettings.payoutFees.
 * payoutFees نص JSON: { "MOBILE_WALLET": {"type":"fixed|percentage|none","value":5}, ... }
 * @returns {number} الرسوم بالجنيه (0 إن لم تُضبط قناة/قيمة)؛ تُقرّب لمنزلتين ولا تتجاوز المبلغ.
 */
function computePayoutFee(channel, amount, settings) {
  const raw = settings?.payoutFees;
  if (!raw || !channel) return 0;
  let fees = {};
  try { fees = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return 0; }
  const cfg = fees[channel];
  if (!cfg || !cfg.type || cfg.type === 'none') return 0;
  const v = Number(cfg.value) || 0;
  if (v <= 0) return 0;
  let fee = cfg.type === 'percentage' ? (amount * v) / 100 : v;
  if (fee > amount) fee = amount; // لا تتجاوز قيمة العنصر
  return Math.round(fee * 100) / 100;
}

/** v115 — صافي ما يستلمه المدرس بعد الرسوم وفق feeBearer (TEACHER يتحمّلها، PLATFORM تتحمّلها المنصة). */
function netToTeacher(amount, fees, feeBearer) {
  const f = Number(fees) || 0;
  const net = feeBearer === 'TEACHER' ? amount - f : amount;
  return Math.round(net * 100) / 100;
}

/**
 * بناء دفعة من المستحقين — منطق مشترك بين مسار البناء اليدوي والمجدول التلقائي.
 * يجمع المدرسين: رصيد متاح ≥ الحد الأدنى + حساب افتراضي موثَّق، ثم يقسّم حسب حد القناة.
 */
async function buildPayoutBatch(settings, teacherIds = null) {
  const candidates = await prisma.teacherWallet.findMany({
    where: {
      availableBalance: { gte: settings.minPayoutAmount },
      ...(teacherIds ? { teacherId: { in: teacherIds } } : {}),
    },
    select: { teacherId: true },
  });
  const items = [];
  for (const w of candidates) {
    const bal = await computeBalances(w.teacherId);
    if (bal.available < settings.minPayoutAmount) continue;
    const acc = await prisma.teacherPayoutAccount.findFirst({
      where: { teacherId: w.teacherId, isDefault: true, isVerified: true },
      orderBy: { createdAt: 'desc' },
    });
    if (!acc || !validateAccount(acc).ok) continue;
    const parts = splitByChannelLimit(w.teacherId, acc, bal.available);
    for (const p of parts) items.push({ ...p });
  }
  if (!items.length) return { batch: null, created: 0 };

  const batchNumber = `PAYOUT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
  const totalAmount = Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100;
  const batch = await prisma.$transaction(async (tx) => {
    const b = await tx.payoutBatch.create({
      data: {
        batchNumber, status: 'DRAFT', totalAmount,
        itemCount: items.length, mode: settings.autoMode ? 'AUTO' : 'MANUAL',
      },
    });
    for (const it of items) {
      const fee = computePayoutFee(it.channel, it.amount, settings); // v115 — رسوم التحويل الفعلية
      await tx.payoutItem.create({
        data: {
          batchId: b.id, teacherId: it.teacherId, accountId: it.accountId,
          amount: it.amount, fees: fee, feeBearer: settings.feeBearer || 'PLATFORM',
          channel: it.channel,
          status: 'PENDING',
        },
      });
    }
    return b;
  });
  return { batch: await serializeBatch(batch.id), created: items.length };
}

// ───────────────────────────── Owner: Settings ─────────────────────────────
router.get('/settings', requireAuth, requirePermission('manage_payments/payout_settings'), async (req, res) => {
  try {
    res.json({ settings: await getPayoutSettings() });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.put('/settings', requireAuth, requirePermission('manage_payments/payout_settings'), async (req, res) => {
  try {
    const b = req.body || {};
    const allowed = ['minPayoutAmount', 'clearanceDays', 'scheduleCron', 'autoMode', 'feeBearer', 'autoAccessCodeOnPayment', 'accessCodeDurationDays', 'deliveryChannel', 'walletEnabled', 'walletPayeeNumber', 'walletPayeeName', 'walletProvider', 'walletOnly', 'paymentCodeEnabled', 'paymentCodeAutoActivate'];
    const data = {};
    for (const k of allowed) if (k in b) data[k] = b[k];
    // v115 — رسوم التحويل لكل قناة (JSON): { "CHANNEL": {"type":"fixed|percentage|none","value":N} }
    if ('payoutFees' in b) {
      if (b.payoutFees === null || b.payoutFees === '') {
        data.payoutFees = null;
      } else {
        let obj = b.payoutFees;
        if (typeof obj === 'string') { try { obj = JSON.parse(obj); } catch { return res.status(400).json({ error: 'payoutFees must be valid JSON' }); } }
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          return res.status(400).json({ error: 'payoutFees must be an object { channel: {type,value} }' });
        }
        for (const [ch, cfg] of Object.entries(obj)) {
          if (!['fixed', 'percentage', 'none'].includes(cfg?.type)) {
            return res.status(400).json({ error: `payoutFees[${ch}].type must be fixed|percentage|none` });
          }
          if (typeof cfg.value !== 'number' || cfg.value < 0) {
            return res.status(400).json({ error: `payoutFees[${ch}].value must be a non-negative number` });
          }
        }
        data.payoutFees = JSON.stringify(obj);
      }
    }
    if ('feeBearer' in data && !['PLATFORM', 'TEACHER'].includes(data.feeBearer)) {
      return res.status(400).json({ error: 'feeBearer must be PLATFORM or TEACHER' });
    }
    const updated = await prisma.payoutSettings.upsert({
      where: { id: 'singleton' },
      update: data,
      create: { id: 'singleton', ...data },
    });
    res.json({ settings: updated });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

// ───────────────────────────── Owner: Commission Rules ─────────────────────────────
router.get('/commission-rules', requireAuth, requirePermission('manage_payments/commission_rules'), async (req, res) => {
  try {
    const rules = await prisma.commissionRule.findMany({
      orderBy: [{ scope: 'asc' }, { updatedAt: 'desc' }],
      include: {
        course: { select: { id: true, titleAr: true } },
        teacher: { select: { id: true, nameAr: true, username: true } },
      },
    });
    res.json({ rules });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.post('/commission-rules', requireAuth, requirePermission('manage_payments/commission_rules'), async (req, res) => {
  try {
    const { scope, courseId, teacherId, type, value, minCommission, maxCommission, enabled } = req.body || {};
    // v122.4 — أُضيف النطاق ALL: قاعدة عامة واحدة تُطبّق على كل المقررات بلا قاعدة خاصة
    if (!['COURSE', 'TEACHER', 'ALL'].includes(scope)) return res.status(400).json({ error: 'scope must be COURSE, TEACHER or ALL' });
    if (scope === 'COURSE' && !courseId) return res.status(400).json({ error: 'courseId required for COURSE scope' });
    if (scope === 'TEACHER' && !teacherId) return res.status(400).json({ error: 'teacherId required for TEACHER scope' });
    if (!['percentage', 'fixed'].includes(type)) return res.status(400).json({ error: 'type must be percentage or fixed' });
    // v122.4 — قاعدة عامة واحدة مفعّلة فقط: تُمنع الثنائية لتفادي الغموض (الأحدث تفوز صامتًا)
    if (scope === 'ALL' && enabled !== false) {
      const existing = await prisma.commissionRule.findFirst({ where: { scope: 'ALL', enabled: true } });
      if (existing) return res.status(409).json({ error: 'توجد بالفعل قاعدة عامة مفعّلة لكل المقررات — أوقفها أو احذفها أولًا' });
    }
    const rule = await prisma.commissionRule.create({
      data: {
        scope, courseId: scope === 'COURSE' ? courseId : null,
        teacherId: scope === 'TEACHER' ? teacherId : null,
        type, value: Number(value) || 0,
        minCommission: Number(minCommission) || 0, maxCommission: Number(maxCommission) || 0,
        enabled: enabled !== false,
      },
    });
    res.status(201).json({ rule });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.patch('/commission-rules/:id', requireAuth, requirePermission('manage_payments/commission_rules'), async (req, res) => {
  try {
    const allowed = ['type', 'value', 'minCommission', 'maxCommission', 'enabled'];
    const data = {};
    for (const k of allowed) if (k in (req.body || {})) data[k] = req.body[k];
    // v122.4 — عند تفعيل قاعدة عامة (ALL) تأكد ألا توجد أخرى مفعّلة (عدا نفسها)
    if (data.enabled === true) {
      const cur = await prisma.commissionRule.findUnique({ where: { id: req.params.id }, select: { scope: true } });
      if (cur?.scope === 'ALL') {
        const other = await prisma.commissionRule.findFirst({
          where: { scope: 'ALL', enabled: true, id: { not: req.params.id } },
        });
        if (other) return res.status(409).json({ error: 'توجد بالفعل قاعدة عامة مفعّلة لكل المقررات — أوقفها أولًا' });
      }
    }
    const rule = await prisma.commissionRule.update({ where: { id: req.params.id }, data });
    res.json({ rule });
  } catch (e) {
    if (e?.code === 'P2025') return res.status(404).json({ error: 'rule not found' });
    res.status(500).json({ error: String(e?.message || e) });
  }
});

router.delete('/commission-rules/:id', requireAuth, requirePermission('manage_payments/commission_rules'), async (req, res) => {
  try {
    await prisma.commissionRule.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  } catch (e) {
    if (e?.code === 'P2025') return res.status(404).json({ error: 'rule not found' });
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// ───────────────────────────── Owner: Commission Preview (calculator) ─────────────────────────────
// v115 — معاينة حسابية لتقسيم مبلغ دفعة وفق الإعداد العام + القواعد التفصيلية.
// تستدعي solveCommissionForCourse نفسها المستخدمة عند الدفع الحقيقي → تطابق تام مع الواقع.
// v121.2 — barameg adminId: المالك يختار أدمن بعينه فتُحسب حصته بنسبته التي
// ضبطها بنفسه في شاشة «ماليتي» (adminSharePercent) حتى بلا اختيار مقرر —
// طلب المالك: «صفحة تقسيم الأموال لا يتم حساب حصة الأدمن والمفروض تُحسب
// بضبط النسبة من شاشة الأدمن». الأدمن الصريح يتقدّم على المستنتاج التلقائي.
// Body: { amount: number, courseId?: string, teacherId?: string, adminId?: string }
router.post('/commission-preview', requireAuth, requirePermission('manage_payments/commission_rules'), async (req, res) => {
  try {
    const { amount, courseId, teacherId, adminId } = req.body || {};
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt < 0) {
      return res.status(400).json({ error: 'amount must be a non-negative number' });
    }

    // 1) مدرّس المقرر (لاستنتاج نصيب الأدمن تلقائيًا: مُنشئ المدرس) إن لم يُمرّر teacherId
    let tid = teacherId || null;
    if (!tid && courseId) {
      const c = await prisma.course.findUnique({ where: { id: courseId }, select: { teacherId: true } }).catch(() => null);
      tid = c?.teacherId || null;
    }
    const r = await solveCommissionForCourse(courseId || null, tid, amt);

    // 2) الأدمن: اختيار صريح يتقدّم على الاستنتاج التلقائي — تُعاد حصته
    //    بنسبته وصافي المدرس = المبلغ − المنصة − الأدمن (نفس معادلة الدفع الحقيقي)
    let commissionAdminId = r.commissionAdminId;
    let adminSharePercent = r.adminSharePercent;
    let adminCommission = Number(r.adminCommission) || 0;
    let teacherShare = Number(r.teacherShare) || 0;
    let adminName = null;

    if (adminId) {
      const a = await prisma.user.findUnique({
        where: { id: adminId },
        select: { id: true, role: true, adminSharePercent: true, nameAr: true, nameEn: true, username: true },
      }).catch(() => null);
      if (a && a.role === 'ADMIN') {
        commissionAdminId = a.id;
        adminSharePercent = Math.max(0, Math.min(100, Number(a.adminSharePercent) || 0));
        adminCommission = Math.round((amt * adminSharePercent) / 100 * 100) / 100;
        const owner = Math.round(Number(r.ownerShare) * 100) / 100;
        if (owner + adminCommission > amt) adminCommission = Math.round((amt - owner) * 100) / 100; // نصيب المدرس ≥ 0
        if (adminCommission < 0) adminCommission = 0;
        teacherShare = Math.round((amt - owner - adminCommission) * 100) / 100;
        adminName = a.nameAr || a.nameEn || a.username || null;
      }
    }
    if (!adminName && commissionAdminId) {
      const a = await prisma.user.findUnique({
        where: { id: commissionAdminId },
        select: { nameAr: true, nameEn: true, username: true },
      }).catch(() => null);
      adminName = a?.nameAr || a?.nameEn || a?.username || null;
    }

    return res.json({
      preview: {
        amount: amt,
        ownerShare: r.ownerShare,         // عمولة المنصة
        adminCommission,                   // نصيب الأدمن (الصريح أو المُستنتج)
        teacherShare,                      // صافي المدرس
        adminShare: Math.round((amt - Number(r.ownerShare)) * 100) / 100, // إجمالي الأدمن (توافق التقارير)
        commissionType: r.commissionType,
        commissionRate: r.commissionRate,
        source: r.source,                  // course_rule | teacher_rule | all_rule (v122.4) | global
        commissionAdminId,
        adminSharePercent,
        adminName,
        teacherId: tid,
        minCommission: r.minCommission,
        maxCommission: r.maxCommission,
      },
    });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

// ───────────────────────────── Owner: Wallets & Statements ─────────────────────────────
router.get('/wallets', requireAuth, requirePermission('manage_payments/teacher_wallets'), async (req, res) => {
  try {
    const wallets = await prisma.teacherWallet.findMany({
      include: { teacher: { select: { id: true, username: true, nameAr: true, nameEn: true } } },
      orderBy: { updatedAt: 'desc' },
    });
    const out = [];
    for (const w of wallets) {
      const bal = await computeBalances(w.teacherId);
      out.push({
        teacherId: w.teacherId, teacher: w.teacher,
        availableBalance: bal.available, pendingBalance: bal.pending,
        totalEarned: bal.totalEarned, totalPaidOut: bal.totalPaidOut, currency: w.currency,
      });
    }
    res.json({ wallets: out });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.get('/wallets/:teacherId', requireAuth, requirePermission('manage_payments/teacher_wallets'), async (req, res) => {
  try {
    const wallet = await serializeWallet(req.params.teacherId);
    if (!wallet) return res.status(404).json({ error: 'wallet not found' });
    const recent = await prisma.teacherLedgerEntry.findMany({
      where: { teacherId: req.params.teacherId },
      orderBy: { createdAt: 'desc' }, take: 20,
    });
    res.json({ wallet, recent });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.get('/wallets/:teacherId/statement', requireAuth, requirePermission('manage_payments/teacher_wallets'), async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, parseInt(req.query.limit, 10) || 50);
    const [entries, total] = await Promise.all([
      prisma.teacherLedgerEntry.findMany({
        where: { teacherId: req.params.teacherId },
        orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit,
      }),
      prisma.teacherLedgerEntry.count({ where: { teacherId: req.params.teacherId } }),
    ]);
    res.json({ entries, total, page, limit });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.post('/wallets/:teacherId/adjustment', requireAuth, requirePermission('manage_payments/teacher_wallets'), async (req, res) => {
  try {
    const { amount, reason } = req.body || {};
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt === 0) return res.status(400).json({ error: 'amount must be a non-zero number' });
    const result = await prisma.$transaction(async (tx) => {
      return postAdjustment(tx, req.params.teacherId, amt, req.user.id, String(reason || '').slice(0, 200));
    });
    res.json({ result, wallet: await serializeWallet(req.params.teacherId) });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

// ───────────────────────────── Owner: Payouts ─────────────────────────────
router.get('/payouts', requireAuth, requirePermission('manage_payments/payout_batches'), async (req, res) => {
  try {
    const where = {};
    if (req.query.status) where.status = String(req.query.status);
    const batches = await prisma.payoutBatch.findMany({
      where, orderBy: { createdAt: 'desc' }, take: 100,
    });
    res.json({ batches });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.get('/payouts/:id', requireAuth, requirePermission('manage_payments/payout_batches'), async (req, res) => {
  try {
    const batch = await serializeBatch(req.params.id);
    if (!batch) return res.status(404).json({ error: 'batch not found' });
    res.json({ batch });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.post('/payouts/build', requireAuth, requirePermission('manage_payments/payout_batches'), async (req, res) => {
  try {
    const settings = await getPayoutSettings();
    const teacherIds = Array.isArray(req.body?.teacherIds) ? req.body.teacherIds : null;
    const result = await buildPayoutBatch(settings, teacherIds);
    res.status(result.batch ? 201 : 200).json(result);
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.post('/payouts/:id/approve', requireAuth, requirePermission('manage_payments/payout_batches'), async (req, res) => {
  try {
    const batch = await prisma.payoutBatch.findUnique({ where: { id: req.params.id } });
    if (!batch) return res.status(404).json({ error: 'batch not found' });
    if (!['DRAFT', 'PENDING_APPROVAL'].includes(batch.status)) {
      return res.status(400).json({ error: `cannot approve from ${batch.status}` });
    }
    await prisma.payoutBatch.update({
      where: { id: batch.id },
      data: { status: 'APPROVED', approvedById: req.user.id, approvedAt: new Date() },
    });
    res.json({ batch: await serializeBatch(batch.id) });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.post('/payouts/:id/cancel', requireAuth, requirePermission('manage_payments/payout_batches'), async (req, res) => {
  try {
    const batch = await prisma.payoutBatch.findUnique({ where: { id: req.params.id } });
    if (!batch) return res.status(404).json({ error: 'batch not found' });
    if (['COMPLETED', 'SUBMITTED'].includes(batch.status)) {
      return res.status(400).json({ error: `cannot cancel a ${batch.status} batch — reverse items instead` });
    }
    await prisma.payoutBatch.update({ where: { id: batch.id }, data: { status: 'CANCELLED' } });
    res.json({ batch: await serializeBatch(batch.id) });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.post('/payouts/:id/execute', requireAuth, requirePermission('manage_payments/payout_batches'), async (req, res) => {
  try {
    const batch = await prisma.payoutBatch.findUnique({
      where: { id: req.params.id }, include: { items: true },
    });
    if (!batch) return res.status(404).json({ error: 'batch not found' });
    if (batch.status !== 'APPROVED') return res.status(400).json({ error: 'batch must be APPROVED before execute' });

    // 1) داخل المعاملة: خصم المتاح + قيد PAYOUT_DEBIT + تعليم SUBMITTED لكل عنصر
    const pendingItems = batch.items.filter((i) => i.status === 'PENDING');
    await prisma.$transaction(async (tx) => {
      for (const it of pendingItems) {
        await postPayoutDebit(tx, it.teacherId, it.amount, it.id);
        await tx.payoutItem.update({ where: { id: it.id }, data: { status: 'SUBMITTED' } });
      }
      await tx.payoutBatch.update({ where: { id: batch.id }, data: { status: 'SUBMITTED' } });
    });

    // 2) استدعاء البوابة — يدوي = تعليم فقط (المالك ينفّذ في Paymob ويسجل النتيجة)
    const submission = await submitBatch(pendingItems, { batchNumber: batch.batchNumber });
    res.json({ batch: await serializeBatch(batch.id), submission });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.post('/payouts/:id/items/:itemId/result', requireAuth, requirePermission('manage_payments/payout_batches'), async (req, res) => {
  try {
    const { status, providerRef, failureReason } = req.body || {};
    if (!['SUCCEEDED', 'FAILED'].includes(status)) {
      return res.status(400).json({ error: 'status must be SUCCEEDED or FAILED' });
    }
    const item = await prisma.payoutItem.findUnique({ where: { id: req.params.itemId } });
    if (!item || item.batchId !== req.params.id) return res.status(404).json({ error: 'item not found' });
    if (item.status !== 'SUBMITTED') return res.status(400).json({ error: 'item must be SUBMITTED' });

    await prisma.$transaction(async (tx) => {
      if (status === 'SUCCEEDED') {
        await tx.payoutItem.update({
          where: { id: item.id },
          data: { status: 'SUCCEEDED', providerRef: providerRef || null },
        });
      } else {
        // فشل → إرجاع المبلغ للمتاح بقيد PAYOUT_REVERSAL
        await postPayoutReversal(tx, item.teacherId, item.amount, item.id);
        await tx.payoutItem.update({
          where: { id: item.id },
          data: { status: 'FAILED', failureReason: (failureReason || '').slice(0, 300) || null },
        });
      }
      // تحديث حالة الدفعة: COMPLETED / PARTIALLY_FAILED / SUBMITTED
      const all = await tx.payoutItem.findMany({ where: { batchId: item.batchId }, select: { status: true } });
      const open = all.filter((s) => s.status === 'PENDING' || s.status === 'SUBMITTED').length;
      const failed = all.filter((s) => s.status === 'FAILED').length;
      const next = open === 0 ? (failed > 0 ? 'PARTIALLY_FAILED' : 'COMPLETED') : 'SUBMITTED';
      await tx.payoutBatch.update({ where: { id: item.batchId }, data: { status: next } });
    });
    res.json({ batch: await serializeBatch(item.batchId) });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.get('/payouts/:id/export', requireAuth, requirePermission('manage_payments/payout_batches'), async (req, res) => {
  try {
    const batch = await serializeBatch(req.params.id);
    if (!batch) return res.status(404).json({ error: 'batch not found' });
    const rows = [
      ['batchNumber', 'teacherId', 'teacherName', 'amount', 'fees', 'feeBearer', 'channel', 'netToTeacher', 'status', 'providerRef', 'failureReason'],
      ...batch.items.map((it) => [
        batch.batchNumber, it.teacherId, it.teacher?.nameAr || it.teacher?.username || '',
        it.amount, it.fees, it.feeBearer || '', it.channel || '', it.netToTeacher ?? it.amount,
        it.status, it.providerRef || '', it.failureReason || '',
      ]),
    ];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${batch.batchNumber}.csv"`);
    res.send(csv);
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

// ───────────────────────────── Teacher: self ─────────────────────────────
router.get('/me/wallet', requireAuth, requireTeacherPermission('teach_finance/wallet_view'), async (req, res) => {
  try {
    const wallet = await serializeWallet(req.user.id);
    if (!wallet) {
      // إنشاء محفظة فارغة للمدرس عند أول زيارة
      await prisma.teacherWallet.create({ data: { teacherId: req.user.id } });
      return res.json({ wallet: await serializeWallet(req.user.id) });
    }
    res.json({ wallet });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.get('/me/statement', requireAuth, requireTeacherPermission('teach_finance/wallet_view'), async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, parseInt(req.query.limit, 10) || 50);
    const [entries, total] = await Promise.all([
      prisma.teacherLedgerEntry.findMany({
        where: { teacherId: req.user.id },
        orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit,
      }),
      prisma.teacherLedgerEntry.count({ where: { teacherId: req.user.id } }),
    ]);
    res.json({ entries, total, page, limit });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

// ───────────────────────────── v121.2: شاشة «الإيرادات» — المدرس والأدمن ─────────────────────────────
// GET /api/finance/me/revenues            → إيرادات آخر 12 شهراً (إجمالي + عدد عمليات لكل شهر)
// GET /api/finance/me/revenues?month=YYYY-MM → الشهور + تفاصيل ذلك الشهر (كل عملية: التاريخ/المقرر/الطالب/قيمة الدفعة/حصتي)
//
// المصدر: الدفتر (TeacherLedgerEntry.SALE_CREDIT للأدمن AdminLedgerEntry.ADMIN_SALE_CREDIT)
// = نفس مصدر محفظة كل طرف (الحقيقة الوحيدة) — حصص مقفلة لحظة الدفع (snapshot)،
// مُرحَّلة مرة واحدة لكل دفعة (idempotent). لا تشمل الصرف/التصحيحات — هذه شاشة إيراد لا صافي محفظة.
// ملاحظة صلاحيات: عمداً بلا teach_finance — إيرادات المستخدم الذاتية حق يراها كل مدرس/أدمن
// (طلب المالك: شاشة إضافية للمدرس والأدمن باسم الإيرادات)، ومستقلة عن حرس إخفاء «مالياتي».
router.get('/me/revenues', requireAuth, async (req, res) => {
  try {
    const role = req.user?.role;
    if (role !== 'TEACHER' && role !== 'ADMIN') {
      return res.status(403).json({ error: 'Revenues screen is available for teachers and admins only' });
    }
    const round2 = (v) => Math.round(Number(v) * 100) / 100;
    const monthKeyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

    // نافذة آخر 12 شهراً (بما فيها الشهر الحالي) — تُردّ كلها حتى الفارغة للرسم
    const now = new Date();
    const monthStarts = [];
    for (let i = 11; i >= 0; i--) monthStarts.push(new Date(now.getFullYear(), now.getMonth() - i, 1));
    const windowStart = monthStarts[0];

    // تفاصيل شهر مطلوب؟
    const monthParam = String(req.query.month || '').trim();
    let monthKey = null, detailStart = null, detailEnd = null;
    if (monthParam) {
      const m = /^(\d{4})-(\d{2})$/.exec(monthParam);
      if (!m) return res.status(400).json({ error: 'month must be in YYYY-MM format' });
      monthKey = monthParam;
      detailStart = new Date(Number(m[1]), Number(m[2]) - 1, 1);
      detailEnd = new Date(Number(m[1]), Number(m[2]), 1);
    }

    const isTeacher = role === 'TEACHER';
    const ledgerWhere = isTeacher
      ? { teacherId: req.user.id, type: 'SALE_CREDIT' }
      : { adminId: req.user.id, type: 'ADMIN_SALE_CREDIT' };

    // 1) تجميع شهري داخل النافذة (بلا groupBy خام — توافق SQLite + Postgres)
    const entries = await prisma[isTeacher ? 'teacherLedgerEntry' : 'adminLedgerEntry'].findMany({
      where: { ...ledgerWhere, createdAt: { gte: windowStart } },
      select: { amount: true, createdAt: true },
    });
    const totals = new Map();
    for (const e of entries) {
      const key = monthKeyOf(new Date(e.createdAt));
      const cur = totals.get(key) || { total: 0, count: 0 };
      cur.total += Number(e.amount) || 0;
      cur.count += 1;
      totals.set(key, cur);
    }
    const months = monthStarts.map((d) => {
      const key = monthKeyOf(d);
      const v = totals.get(key) || { total: 0, count: 0 };
      return { month: key, total: round2(v.total), count: v.count };
    });

    // 2) تفاصيل الشهر المطلوب: قيود الشهر + جلب الدفعات المرتبطة (المقرر/الطالب/قيمة الدفعة)
    let details = null;
    if (monthKey) {
      const detEntries = await prisma[isTeacher ? 'teacherLedgerEntry' : 'adminLedgerEntry'].findMany({
        where: { ...ledgerWhere, createdAt: { gte: detailStart, lt: detailEnd } },
        orderBy: { createdAt: 'desc' },
        take: 300,
        select: { id: true, amount: true, createdAt: true, paymentId: true },
      });
      const payIds = detEntries.map((e) => e.paymentId).filter(Boolean);
      const payments = payIds.length
        ? await prisma.payment.findMany({
            where: { id: { in: payIds } },
            select: {
              id: true, amount: true,
              course: { select: { titleAr: true, titleEn: true } },
              user: { select: { nameAr: true, nameEn: true, username: true, studentCode: true } },
            },
          })
        : [];
      const payMap = new Map(payments.map((p) => [p.id, p]));
      details = detEntries.map((e) => {
        const p = payMap.get(e.paymentId);
        return {
          id: e.id,
          date: e.createdAt,
          course: p?.course?.titleAr || p?.course?.titleEn || '—',
          student: p?.user?.nameAr || p?.user?.nameEn || p?.user?.username || '—',
          studentCode: p?.user?.studentCode || null,
          paymentAmount: round2(p?.amount),
          myShare: round2(e.amount),
        };
      });
    }

    res.json({
      role,
      shareLabel: isTeacher ? 'صافي حصتك (المدرس)' : 'حصتك (الأدمن)',
      months,
      details,
    });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.get('/me/accounts', requireAuth, requireTeacherPermission('teach_finance/payout_accounts'), async (req, res) => {
  try {
    const accounts = await prisma.teacherPayoutAccount.findMany({
      where: { teacherId: req.user.id },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    res.json({ accounts });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.post('/me/accounts', requireAuth, requireTeacherPermission('teach_finance/payout_accounts'), async (req, res) => {
  try {
    const b = req.body || {};
    const acc = { channel: b.channel, provider: b.provider, accountNumber: b.accountNumber, bankCode: b.bankCode, holderName: b.holderName, nationalId: b.nationalId };
    const v = validateAccount(acc);
    if (!v.ok) return res.status(400).json({ error: v.error });
    // حساب افتراضي واحد فقط: إن كان isDefault، نُلغي افتراضية البقية
    const isDefault = b.isDefault === true;
    if (isDefault) {
      await prisma.teacherPayoutAccount.updateMany({
        where: { teacherId: req.user.id, isDefault: true },
        data: { isDefault: false },
      });
    }
    const created = await prisma.teacherPayoutAccount.create({
      data: {
        teacherId: req.user.id, channel: acc.channel, provider: acc.provider || null,
        accountNumber: acc.accountNumber, bankCode: acc.bankCode || null,
        holderName: acc.holderName, nationalId: acc.nationalId || null,
        isDefault, isVerified: false, // يوثّقه المالك قبل أول دفعة
      },
    });
    res.status(201).json({ account: created });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.patch('/me/accounts/:id', requireAuth, requireTeacherPermission('teach_finance/payout_accounts'), async (req, res) => {
  try {
    const existing = await prisma.teacherPayoutAccount.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.teacherId !== req.user.id) return res.status(404).json({ error: 'account not found' });
    const b = req.body || {};
    const allowed = ['channel', 'provider', 'accountNumber', 'bankCode', 'holderName', 'nationalId'];
    const data = {};
    for (const k of allowed) if (k in b) data[k] = b[k];
    // تعديل بيانات الحساب يلغي توثيقه (يعود للموافقة)
    if (Object.keys(data).length) data.isVerified = false;
    if (b.isDefault === true) {
      await prisma.teacherPayoutAccount.updateMany({
        where: { teacherId: req.user.id, isDefault: true, id: { not: existing.id } },
        data: { isDefault: false },
      });
      data.isDefault = true;
    } else if (b.isDefault === false) {
      data.isDefault = false;
    }
    const updated = await prisma.teacherPayoutAccount.update({ where: { id: existing.id }, data });
    res.json({ account: updated });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

router.delete('/me/accounts/:id', requireAuth, requireTeacherPermission('teach_finance/payout_accounts'), async (req, res) => {
  try {
    const existing = await prisma.teacherPayoutAccount.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.teacherId !== req.user.id) return res.status(404).json({ error: 'account not found' });
    await prisma.teacherPayoutAccount.delete({ where: { id: existing.id } });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

// ───────────────────────────── Owner: verify payout account ─────────────────────────────
router.patch('/accounts/:id/verify', requireAuth, requirePermission('manage_payments/payout_details'), async (req, res) => {
  try {
    const isVerified = req.body?.isVerified !== false;
    const updated = await prisma.teacherPayoutAccount.update({
      where: { id: req.params.id }, data: { isVerified },
    });
    res.json({ account: updated });
  } catch (e) {
    if (e?.code === 'P2025') return res.status(404).json({ error: 'account not found' });
    res.status(500).json({ error: String(e?.message || e) });
  }
});

export default router;

// ───────────────────────────── Cron: settlement ─────────────────────────────
export const cronRouter = Router();

cronRouter.get('/settlement', async (req, res) => {
  try {
    const secret = process.env.CRON_SECRET;
    const got = req.headers['x-cron-secret'] || req.query.secret;
    // قبولان: (أ) ترويسة Vercel Cron التلقائية عند النشر على Vercel،
    // (ب) سر CRON_SECRET للنداء اليدوي/خارج Vercel (أكثر أمانًا — يُفضَّل).
    const isVercelCron = process.env.VERCEL === '1' && req.headers['x-vercel-cron'] === '1';
    const secretOk = (() => {
      if (!secret || !got) return false;
      const a = Buffer.from(String(secret));
      const b = Buffer.from(String(got));
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    })();
    if (!isVercelCron && !secretOk) {
      return res.status(403).json({ error: 'forbidden — provide CRON_SECRET or run via Vercel cron' });
    }

    // 1) التقادم اليومي: نقل القيود الناضجة من المعلق إلى المتاح (مدرسين + أدمن)
    const settlement = await runDailySettlement();
    const adminSettlement = await runAdminDailySettlement();

    // 2) البناء التلقائي إن كان autoMode مفعّلًا (المجدول الأسبوعي يحدده scheduleCron)
    let autoBuild = null;
    const settings = await getPayoutSettings();
    if (settings.autoMode) {
      autoBuild = await buildPayoutBatch(settings, null);
    }

    res.json({ ok: true, settlement, adminSettlement, autoBuild });
  } catch (e) {
    console.error('finance cron error:', e);
    res.status(500).json({ error: String(e?.message || e) });
  }
});
