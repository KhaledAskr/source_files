/**
 * v108 — محرك محفظة/قيود الأدمن (Admin Wallet & Ledger)
 * ============================================================
 * مرآة لـ ledger.js ولكن للأدمن: يتابع حصة الأدمن (adminCommission) من كل دفعة،
 * مع نافذة حماية (clearanceDays) قبل انتقال المعلق إلى المتاح — تمامًا كالمدرس.
 *
 * القاعدة الذهبية نفسها: الدفتر (AdminLedgerEntry) مصدر الحقيقة الوحيد، إلحاقي صرف.
 * أعمدة المحفظة كاش مخفَّف يُعاد مطابقته من الدفتر.
 *
 * أنواع القيود:
 *   ADMIN_SALE_CREDIT(+) — حصة الأدمن من دفعة طالب (معلّقة حتى تنقضي نافذة الحماية).
 *   PAYOUT_DEBIT(-)      — خصم صرف صادر للأدمن (عند تسديد المالك لطلب صرف).
 *   PAYOUT_REVERSAL(+)   — إرجاع صرف فاشل.
 *   ADJUSTMENT(±)        — تصحيح يدوي موثَّق.
 *
 * الأدمن المستحق = الأدمن صاحب المدرس (teacher.createdByAdminId) — يُمرَّر من postPaymentLedger.
 */
import prisma from './prisma.js';

const EGP = 'EGP';

/** إيجاد/إنشاء محفظة الأدمن (داخل معاملة اختيارية). */
export async function getOrCreateAdminWallet(adminId, tx = prisma) {
  let w = await tx.adminWallet.findUnique({ where: { adminId } });
  if (!w) {
    w = await tx.adminWallet.create({ data: { adminId, currency: EGP } });
  }
  return w;
}

/** إعادة حساب الأرصدة من الدفتر (المصدر الموثوق). */
export async function computeAdminBalances(adminId, tx = prisma) {
  const rows = await tx.adminLedgerEntry.findMany({
    where: { adminId },
    select: { type: true, amount: true, availableAt: true },
  });
  const now = Date.now();
  let pending = 0, available = 0, totalEarned = 0, totalPaidOut = 0;
  for (const r of rows) {
    const amt = Number(r.amount) || 0;
    if (r.type === 'ADMIN_SALE_CREDIT') {
      totalEarned += amt;
      const avail = r.availableAt ? new Date(r.availableAt).getTime() <= now : true;
      if (avail) available += amt; else pending += amt;
    } else if (r.type === 'PAYOUT_DEBIT') {
      totalPaidOut += Math.abs(amt);
      available += amt; // سالب
    } else if (r.type === 'PAYOUT_REVERSAL') {
      available += amt; // موجب
      totalPaidOut -= Math.abs(amt);
    } else if (r.type === 'ADJUSTMENT') {
      available += amt; // ±
    }
  }
  return {
    available: Math.round(available * 100) / 100,
    pending: Math.round(pending * 100) / 100,
    totalEarned: Math.round(totalEarned * 100) / 100,
    totalPaidOut: Math.round(Math.max(totalPaidOut, 0) * 100) / 100,
  };
}

/** مطابقة الكاش على محفظة الأدمن من الدفتر. */
export async function reconcileAdminWallet(adminId, tx = prisma) {
  const bal = await computeAdminBalances(adminId, tx);
  await tx.adminWallet.update({
    where: { adminId },
    data: {
      availableBalance: bal.available,
      pendingBalance: bal.pending,
      totalEarned: bal.totalEarned,
      totalPaidOut: bal.totalPaidOut,
    },
  });
  return bal;
}

/**
 * قيد حصة الأدمن من دفعة طالب (ADMIN_SALE_CREDIT) — idempotent عبر payment.adminLedgerPostedAt.
 * يُستدعى داخل معاملة completePaymentAndEnroll، بعد قيد المدرس.
 * @param {object} tx        عميل المعاملة
 * @param {object} payment   صف Payment المكتمل (له adminCommission)
 * @param {string} adminId   الأدمن المستحق (teacher.createdByAdminId)
 * @param {number} clearanceDays  نافذة الحماية قبل انتقال المعلق إلى المتاح
 * @returns {object} { adminCommission, ledgerEntryId, posted }
 */
export async function postAdminSaleCredit(tx, payment, adminId, clearanceDays) {
  const cur = await tx.payment.findUnique({
    where: { id: payment.id },
    select: { adminLedgerPostedAt: true, adminCommission: true },
  });
  if (cur?.adminLedgerPostedAt) {
    return { adminCommission: Number(cur.adminCommission) || 0, ledgerEntryId: null, posted: false };
  }
  const adminCommission = Math.round((Number(payment.adminCommission ?? cur?.adminCommission) || 0) * 100) / 100;
  if (adminCommission <= 0) {
    return { adminCommission: 0, ledgerEntryId: null, posted: false };
  }

  const wallet = await getOrCreateAdminWallet(adminId, tx);
  const availableAt = new Date(Date.now() + (Number(clearanceDays) || 0) * 86400000);

  const pendingAfter = Math.round((Number(wallet.pendingBalance) + adminCommission) * 100) / 100;
  const entry = await tx.adminLedgerEntry.create({
    data: {
      adminId,
      type: 'ADMIN_SALE_CREDIT',
      amount: adminCommission,
      balanceAfter: pendingAfter,
      paymentId: payment.id,
      availableAt,
    },
  });

  await tx.adminWallet.update({
    where: { adminId },
    data: {
      pendingBalance: pendingAfter,
      totalEarned: Math.round((Number(wallet.totalEarned) + adminCommission) * 100) / 100,
    },
  });
  await tx.payment.update({
    where: { id: payment.id },
    data: { adminLedgerPostedAt: new Date() },
  });

  return { adminCommission, ledgerEntryId: entry.id, posted: true };
}

/** قيد خصم صرف صادر للأدمن (PAYOUT_DEBIT) — عند تسديد المالك لطلب صرف معتمد. */
export async function postAdminPayoutDebit(tx, adminId, amount, payoutRequestId) {
  const wallet = await getOrCreateAdminWallet(adminId, tx);
  const amt = Math.round(Number(amount) * 100) / 100;
  const availableAfter = Math.round((Number(wallet.availableBalance) - amt) * 100) / 100;
  const entry = await tx.adminLedgerEntry.create({
    data: {
      adminId, type: 'PAYOUT_DEBIT', amount: -Math.abs(amt),
      balanceAfter: availableAfter, payoutRequestId,
    },
  });
  await tx.adminWallet.update({
    where: { adminId },
    data: {
      availableBalance: availableAfter,
      totalPaidOut: Math.round((Number(wallet.totalPaidOut) + amt) * 100) / 100,
    },
  });
  return { ledgerEntryId: entry.id, availableAfter };
}

/** قيد إرجاع صرف فاشل (PAYOUT_REVERSAL). */
export async function postAdminPayoutReversal(tx, adminId, amount, payoutRequestId) {
  const wallet = await getOrCreateAdminWallet(adminId, tx);
  const amt = Math.round(Number(amount) * 100) / 100;
  const availableAfter = Math.round((Number(wallet.availableBalance) + amt) * 100) / 100;
  const entry = await tx.adminLedgerEntry.create({
    data: {
      adminId, type: 'PAYOUT_REVERSAL', amount: Math.abs(amt),
      balanceAfter: availableAfter, payoutRequestId,
    },
  });
  await tx.adminWallet.update({
    where: { adminId },
    data: {
      availableBalance: availableAfter,
      totalPaidOut: Math.max(0, Math.round((Number(wallet.totalPaidOut) - amt) * 100) / 100),
    },
  });
  return { ledgerEntryId: entry.id, availableAfter };
}

/** قيد تصحيح يدوي لمحفظة الأدمن (ADJUSTMENT) — ± موثَّق بالمنفذ والسبب. */
export async function postAdminAdjustment(tx, adminId, amount, createdById, reason) {
  const wallet = await getOrCreateAdminWallet(adminId, tx);
  const amt = Math.round(Number(amount) * 100) / 100;
  const availableAfter = Math.round((Number(wallet.availableBalance) + amt) * 100) / 100;
  const entry = await tx.adminLedgerEntry.create({
    data: {
      adminId, type: 'ADJUSTMENT', amount: amt,
      balanceAfter: availableAfter, createdById, reason,
    },
  });
  await reconcileAdminWallet(adminId, tx);
  return { ledgerEntryId: entry.id, availableAfter };
}

/** المهمة المجدولة اليومية: نقل قيود الأدمن الناضجة من المعلق إلى المتاح + مطابقة المحافظ. */
export async function runAdminDailySettlement() {
  const now = new Date();
  const wallets = await prisma.adminWallet.findMany({
    where: { pendingBalance: { gt: 0 } },
    select: { adminId: true },
  });
  let reconciled = 0;
  for (const w of wallets) {
    const mature = await prisma.adminLedgerEntry.findFirst({
      where: { adminId: w.adminId, type: 'ADMIN_SALE_CREDIT', availableAt: { lte: now } },
      select: { id: true },
    });
    if (mature) {
      await reconcileAdminWallet(w.adminId);
      reconciled += 1;
    }
  }
  return { runAt: now.toISOString(), reconciledAdminWallets: reconciled };
}
