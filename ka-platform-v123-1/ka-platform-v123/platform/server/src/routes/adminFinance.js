/**
 * v108 — مسارات الأدمن المالية (Admin Finance Routes)
 * ============================================================
 * راوتر مستقل يُركَّب على /api/finance (بجانب financeRoutes) في index.js.
 *
 * الأدمن (requireRole('ADMIN')):
 *   GET    /api/finance/admin/me                       نسبتي + محفظتي + الإعدادات
 *   PATCH  /api/finance/admin/me/share                 أضبط نسبتي من المدفوعات (0-100)
 *   GET    /api/finance/admin/me/statement             كشف حسابي (مقسّم صفحات)
 *   GET    /api/finance/admin/me/payout-requests       طلبات صرفي
 *   POST   /api/finance/admin/me/payout-requests       إنشاء طلب صرف
 *
 * المالك (requireRole('OWNER')):
 *   GET    /api/finance/admins                         قائمة الأدمن بنسبهم ومحافظهم
 *   GET    /api/finance/admins/:id/statement           كشف أدمن (مقسّم صفحات)
 *   POST   /api/finance/admins/:id/adjustment          تصحيح يدوي لمحفظة أدمن
 *   GET    /api/finance/admin-payouts                  كل طلبات صرف الأدمن
 *   POST   /api/finance/admin-payouts/:id/approve      اعتماد طلب صرف
 *   POST   /api/finance/admin-payouts/:id/reject       رفض طلب صرف
 *   POST   /api/finance/admin-payouts/:id/pay          تسجيل دفع (خصم من محفظة الأدمن)
 *
 * النموذج المحاسبي:
 *   النسبة التي يضبطها الأدمن (adminSharePercent) تُخصم من كل دفعة كـ adminCommission،
 *   مستقلة عن نسبة المنصة (ownerShare) التي يحددها المالك. نصيب المدرس = amount − ownerShare − adminCommission.
 *   adminShare (حقل v04) يبقى = amount − ownerShare (إجمالي الأدمن) فلا ينكسر تقرير الإيراد.
 */
import { Router } from 'express';
import prisma from '../utils/prisma.js';
import { requireAuth, requireRole, invalidateUserCache } from '../middleware/auth.js';
import { getPayoutSettings } from './activation.js';
import {
  getOrCreateAdminWallet,
  computeAdminBalances,
  postAdminPayoutDebit,
  postAdminAdjustment,
} from '../utils/adminLedger.js';

const router = Router();

const round2 = (v) => Math.round(Number(v) * 100) / 100;

/**
 * v121.2 — حرس إظهار «مالياتي»: المالك يتحكم في ظهور الشاشة لكل أدمن على حدة
 * (canViewFinance على المستخدم). عند الإخفاء تُمنع كل نقاط «مالياتي» الذاتية
 * (المحفظة/النسبة/الكشف/طلبات الصرف) — 403 برسالة واضحة. شاشة «الإيرادات»
 * الجديدة (/me/revenues في finance.js) مستقلة عن هذا الحرس عمداً.
 */
async function requireFinanceVisible(req, res, next) {
  if (req.user?.role === 'OWNER') return next();
  try {
    const u = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { canViewFinance: true },
    });
    if (u && u.canViewFinance === false) {
      return res.status(403).json({ error: 'أوقف المالك ظهور شاشة «مالياتي» لهذا الحساب' });
    }
  } catch { /* عطل قراءة → لا نحجب المستحق عن الأدمن بسبب خطأ عابر */ }
  next();
}

function walletView(w) {
  return w
    ? {
        available: w.availableBalance,
        pending: w.pendingBalance,
        totalEarned: w.totalEarned,
        totalPaidOut: w.totalPaidOut,
        currency: w.currency,
      }
    : { available: 0, pending: 0, totalEarned: 0, totalPaidOut: 0, currency: 'EGP' };
}

// =====================================================================
// الأدمن — نفسه
// =====================================================================

// GET /api/finance/admin/me
router.get('/admin/me', requireAuth, requireRole('ADMIN'), requireFinanceVisible, async (req, res) => {
  try {
    const u = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { adminSharePercent: true, canManageGateways: true, canViewFinance: true },
    });
    const wallet = await getOrCreateAdminWallet(req.user.id);
    const settings = await getPayoutSettings();
    // v108.1 — دمج الكشف وطلبات الصرف في الرد نفسه (استدعاء HTTP واحد بدل 3)،
    //         باستعلامات متتابعة (لا Promise.all) لاستهلاك اتصال واحد في كل لحظة
    //         وتفادي استنزاف تجمّع اتصالات Postgres.
    const rows = await prisma.adminLedgerEntry.findMany({
      where: { adminId: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    const total = await prisma.adminLedgerEntry.count({ where: { adminId: req.user.id } });
    const payoutRequests = await prisma.adminPayoutRequest.findMany({
      where: { adminId: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({
      adminSharePercent: Number(u?.adminSharePercent) || 0,
      wallet: walletView(wallet),
      clearanceDays: settings.clearanceDays,
      minPayoutAmount: settings.minPayoutAmount,
      // v108.3 — هل سمح المالك لهذا الأدمن بإعداد بوّابته (حقل per-admin على المستخدم)
      canManageGateways: !!u?.canManageGateways,
      // v121.2 — هل يرى شاشة «مالياتي»؟ (القيمة هنا موّردة فقط؛ الحجب يتم أعلى)
      canViewFinance: u?.canViewFinance !== false,
      statement: { rows, total, page: 1, limit: 20 },
      payoutRequests,
    });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// PATCH /api/finance/admin/me/share — الأدمن يضبط نسبته من المدفوعات (0-100)
router.patch('/admin/me/share', requireAuth, requireRole('ADMIN'), requireFinanceVisible, async (req, res) => {
  try {
    let pct = Number(req.body.adminSharePercent);
    if (Number.isNaN(pct)) {
      return res.status(400).json({ error: 'adminSharePercent must be a number (0-100)' });
    }
    pct = Math.max(0, Math.min(100, pct));
    const updated = await prisma.user.update({
      where: { id: req.user.id },
      data: { adminSharePercent: pct },
      select: { adminSharePercent: true },
    });
    res.json({ adminSharePercent: Number(updated.adminSharePercent) || 0 });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// GET /api/finance/admin/me/statement — كشف حساب الأدمن (مقسّم صفحات)
router.get('/admin/me/statement', requireAuth, requireRole('ADMIN'), requireFinanceVisible, async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const [rows, total] = await Promise.all([
      prisma.adminLedgerEntry.findMany({
        where: { adminId: req.user.id },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.adminLedgerEntry.count({ where: { adminId: req.user.id } }),
    ]);
    res.json({ rows, total, page, limit });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// GET /api/finance/admin/me/payout-requests
router.get('/admin/me/payout-requests', requireAuth, requireRole('ADMIN'), requireFinanceVisible, async (req, res) => {
  try {
    const rows = await prisma.adminPayoutRequest.findMany({
      where: { adminId: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json({ rows });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// POST /api/finance/admin/me/payout-requests — إنشاء طلب صرف
router.post('/admin/me/payout-requests', requireAuth, requireRole('ADMIN'), requireFinanceVisible, async (req, res) => {
  try {
    const amount = Number(req.body.amount);
    if (!amount || amount <= 0) {
      return res.status(400).json({ error: 'amount is required and must be positive' });
    }
    const settings = await getPayoutSettings();
    if (amount < settings.minPayoutAmount) {
      return res.status(400).json({ error: `الحد الأدنى للصرف هو ${settings.minPayoutAmount} ج.م` });
    }
    const bal = await computeAdminBalances(req.user.id);
    if (amount > bal.available) {
      return res.status(400).json({ error: 'الرصيد المتاح غير كافٍ لطلب الصرف' });
    }
    const created = await prisma.adminPayoutRequest.create({
      data: {
        adminId: req.user.id,
        amount: round2(amount),
        status: 'pending',
        channel: req.body.channel || null,
        accountRef: req.body.accountRef || null,
        note: req.body.note || null,
      },
    });
    res.status(201).json(created);
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// =====================================================================
// المالك — إدارة مالية الأدمن
// =====================================================================

// GET /api/finance/admins — قائمة الأدمن بنسبهم ومحافظهم
router.get('/admins', requireAuth, requireRole('OWNER'), async (_req, res) => {
  try {
    const admins = await prisma.user.findMany({
      where: { role: 'ADMIN', deletedAt: null },
      select: {
        id: true, username: true, nameAr: true, nameEn: true, email: true,
        adminSharePercent: true, canManageGateways: true, canViewFinance: true, createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });
    const wallets = await prisma.adminWallet.findMany({
      where: { adminId: { in: admins.map((a) => a.id) } },
    });
    const wmap = new Map(wallets.map((w) => [w.adminId, w]));
    const rows = admins.map((a) => ({
      id: a.id,
      username: a.username,
      nameAr: a.nameAr,
      nameEn: a.nameEn,
      email: a.email,
      createdAt: a.createdAt,
      adminSharePercent: Number(a.adminSharePercent) || 0,
      canManageGateways: !!a.canManageGateways,
      canViewFinance: a.canViewFinance !== false, // v121.2 — ظهور «مالياتي» (الافتراضي: ظاهرة)
      wallet: walletView(wmap.get(a.id)),
    }));
    res.json({ rows });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// GET /api/finance/admins/:id/statement — كشف أدمن (للمالك)
router.get('/admins/:id/statement', requireAuth, requireRole('OWNER'), async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const [rows, total] = await Promise.all([
      prisma.adminLedgerEntry.findMany({
        where: { adminId: req.params.id },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.adminLedgerEntry.count({ where: { adminId: req.params.id } }),
    ]);
    res.json({ rows, total, page, limit });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// POST /api/finance/admins/:id/adjustment — تصحيح يدوي لمحفظة أدمن
router.post('/admins/:id/adjustment', requireAuth, requireRole('OWNER'), async (req, res) => {
  try {
    const amount = Number(req.body.amount);
    if (Number.isNaN(amount)) {
      return res.status(400).json({ error: 'amount is required (±number)' });
    }
    const target = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { role: true },
    });
    if (!target || target.role !== 'ADMIN') {
      return res.status(404).json({ error: 'Admin not found' });
    }
    const r = await postAdminAdjustment(
      prisma,
      req.params.id,
      amount,
      req.user.id,
      req.body.reason || 'تصحيح يدوي من المالك',
    );
    res.json(r);
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// GET /api/finance/admin-payouts — كل طلبات صرف الأدمن
router.get('/admin-payouts', requireAuth, requireRole('OWNER'), async (req, res) => {
  try {
    const where = {};
    if (req.query.status) where.status = String(req.query.status);
    const rows = await prisma.adminPayoutRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        admin: { select: { username: true, nameAr: true, nameEn: true, email: true } },
      },
    });
    res.json({ rows });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// POST /api/finance/admin-payouts/:id/approve — اعتماد طلب صرف
router.post('/admin-payouts/:id/approve', requireAuth, requireRole('OWNER'), async (req, res) => {
  try {
    const cur = await prisma.adminPayoutRequest.findUnique({ where: { id: req.params.id } });
    if (!cur || cur.status !== 'pending') {
      return res.status(400).json({ error: 'الطلب غير معلّق (لا يمكن اعتماده)' });
    }
    const updated = await prisma.adminPayoutRequest.update({
      where: { id: cur.id },
      data: { status: 'approved', handledById: req.user.id, handledAt: new Date() },
    });
    res.json(updated);
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// POST /api/finance/admin-payouts/:id/reject — رفض طلب صرف
router.post('/admin-payouts/:id/reject', requireAuth, requireRole('OWNER'), async (req, res) => {
  try {
    const cur = await prisma.adminPayoutRequest.findUnique({ where: { id: req.params.id } });
    if (!cur || !['pending', 'approved'].includes(cur.status)) {
      return res.status(400).json({ error: 'الطلب غير قابل للرفض' });
    }
    const updated = await prisma.adminPayoutRequest.update({
      where: { id: cur.id },
      data: {
        status: 'rejected',
        handledById: req.user.id,
        handledAt: new Date(),
        note: req.body.note || cur.note,
      },
    });
    res.json(updated);
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// POST /api/finance/admin-payouts/:id/pay — تسجيل دفع (خصم من محفظة الأدمن)
router.post('/admin-payouts/:id/pay', requireAuth, requireRole('OWNER'), async (req, res) => {
  try {
    const cur = await prisma.adminPayoutRequest.findUnique({ where: { id: req.params.id } });
    if (!cur || cur.status !== 'approved') {
      return res.status(400).json({ error: 'يجب اعتماد الطلب أولًا قبل تسجيل الدفع' });
    }
    const result = await prisma.$transaction(async (tx) => {
      const { ledgerEntryId } = await postAdminPayoutDebit(tx, cur.adminId, cur.amount, cur.id);
      return tx.adminPayoutRequest.update({
        where: { id: cur.id },
        data: {
          status: 'paid',
          handledById: req.user.id,
          handledAt: new Date(),
          ledgerEntryId,
        },
      });
    });
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// ── v108.3: المالك يتحكّم في إظهار/إخفاء بوّابات الدفع لكل أدمن على حدة ────
// PATCH /api/finance/admins/:id/gateway-editing — تفعيل/تعطيل صلاحية إعداد البوّابات لأدمن محدّد
router.patch('/admins/:id/gateway-editing', requireAuth, requireRole('OWNER'), async (req, res) => {
  try {
    const enabled = req.body?.canManageGateways === true;
    const target = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { role: true },
    });
    if (!target || target.role !== 'ADMIN') {
      return res.status(404).json({ error: 'Admin not found' });
    }
    const updated = await prisma.user.update({
      where: { id: req.params.id },
      data: { canManageGateways: enabled },
      select: { id: true, canManageGateways: true },
    });
    res.json({ id: updated.id, canManageGateways: !!updated.canManageGateways });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// ── v121.2: المالك يتحكّم في ظهور شاشة «مالياتي» لكل أدمن على حدة ────
// PATCH /api/finance/admins/:id/finance-visibility — إظهار/إخفاء تبويب «ماليتي» عند الأدمن.
// عند الإخفاء: يختفي التبويب من قائمته وتُمنع نقاط «مالياتي» الذاتية على السيرفر
// (403). شاشة «الإيرادات» تبقى — إيراداته شهرياً حق مستقل طلبه المالك.
router.patch('/admins/:id/finance-visibility', requireAuth, requireRole('OWNER'), async (req, res) => {
  try {
    const visible = req.body?.canViewFinance !== false; // الافتراضي عند الحذف: ظاهرة
    const target = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { role: true },
    });
    if (!target || target.role !== 'ADMIN') {
      return res.status(404).json({ error: 'Admin not found' });
    }
    const updated = await prisma.user.update({
      where: { id: req.params.id },
      data: { canViewFinance: visible },
      select: { id: true, canViewFinance: true },
    });
    invalidateUserCache(req.params.id); // v121.2 — تحديث فوري لجلسة الأدمن (بلا انتظار TTL 45ث)
    res.json({ id: updated.id, canViewFinance: updated.canViewFinance !== false });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

export default router;
