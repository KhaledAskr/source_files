/**
 * v106 — محرك القيود المحاسبي الإلحاقي + محافظ المدرسين
 * ============================================================
 * القاعدة الذهبية: الدفتر (TeacherLedgerEntry) هو مصدر الحقيقة الوحيد،
 * وهو إلحاقي صرف — لا تُعدَّل قيد ولا يُحذف، والتصحيح بقيد ADJUSTMENT موثَّق.
 * أعمدة المحفظة (availableBalance/pendingBalance/...) كاش مخفَّف للقراءة السريعة،
 * وتُعاد مطابقته من الدفتر في كل مهمة تقادم أو بناء دفعة.
 *
 * أنواع القيود:
 *   SALE_CREDIT(+)   — رصيد دخل من دفعة طالب (يُضاف للمعلق حتى تنقضي نافذة الحماية).
 *   PAYOUT_DEBIT(-)  — خصم تحويل صادر (يُخصم من المتاح فورًا عند الإرسال).
 *   PAYOUT_REVERSAL(+)— إرجاع مبلغ تحويل فاشل (يعود للمتاح).
 *   ADJUSTMENT(±)    — تصحيح يدوي موثَّق بالمنفذ والسبب.
 *
 * التوازن الموثوق (يُعاد حسابه من الدفتر):
 *   pending   = Σ SALE_CREDIT حيث (availableAt فارغ أو > الآن)
 *   available = Σ SALE_CREDIT(availableAt ≤ الآن) + Σ PAYOUT_REVERSAL + Σ ADJUSTMENT − Σ PAYOUT_DEBIT
 */
import prisma from './prisma.js';

const EGP = 'EGP';

/** إيجاد/إنشاء محفظة المدرس (داخل معاملة اختيارية). */
export async function getOrCreateWallet(teacherId, tx = prisma) {
  let w = await tx.teacherWallet.findUnique({ where: { teacherId } });
  if (!w) {
    w = await tx.teacherWallet.create({ data: { teacherId, currency: EGP } });
  }
  return w;
}

/** إعادة حساب الأرصدة من الدفتر (المصدر الموثوق) — تستخدمها القراءات الدقيقة والمهمة المجدولة. */
export async function computeBalances(teacherId, tx = prisma) {
  const rows = await tx.teacherLedgerEntry.findMany({
    where: { teacherId },
    select: { type: true, amount: true, availableAt: true },
  });
  const now = Date.now();
  let pending = 0, available = 0, totalEarned = 0, totalPaidOut = 0;
  for (const r of rows) {
    const amt = Number(r.amount) || 0;
    if (r.type === 'SALE_CREDIT') {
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

/** مطابقة الكاش على المحفظة من الدفتر (تستخدمها المهمة المجدولة وبعد كل قيد حرج). */
export async function reconcileWallet(teacherId, tx = prisma) {
  const bal = await computeBalances(teacherId, tx);
  await tx.teacherWallet.update({
    where: { teacherId },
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
 * قيد دخل من دفعة طالب (SALE_CREDIT) — idempotent عبر payment.ledgerPostedAt.
 * يجب أن تُستدعى داخل معاملة completePaymentAndEnroll الذرية.
 * @param {object} tx    عميل المعاملة (prisma.$transaction client).
 * @param {object} payment  صف Payment المكتمل (له ownerShare/courseId).
 * @param {string} teacherId  المدرس المستحق (course.teacherId).
 * @param {number} clearanceDays  نافذة الحماية قبل انتقال المعلق إلى المتاح.
 * @returns {object} { teacherShare, ledgerEntryId, posted } — posted=false إن سبق الترحيل.
 */
export async function postSaleCredit(tx, payment, teacherId, clearanceDays) {
  // حارس التكرار: لا قيد ثانٍ لنفس الدفعة مهما أعاد الويبهوك الإرسال.
  const cur = await tx.payment.findUnique({
    where: { id: payment.id },
    select: { ledgerPostedAt: true, teacherShare: true, ownerShare: true, amount: true, adminCommission: true },
  });
  if (cur?.ledgerPostedAt) {
    return { teacherShare: Number(cur.teacherShare) || 0, ledgerEntryId: null, posted: false };
  }

  const amount = Number(payment.amount ?? cur?.amount) || 0;
  const ownerShare = Number(payment.ownerShare ?? cur?.ownerShare) || 0;
  const adminCommission = Number(payment.adminCommission ?? cur?.adminCommission) || 0;
  const teacherShare = Math.round((amount - ownerShare - adminCommission) * 100) / 100;

  const wallet = await getOrCreateWallet(teacherId, tx);
  const availableAt = new Date(Date.now() + (Number(clearanceDays) || 0) * 86400000);

  // قيد إلحاقي + balanceAfter = المعلق بعد القيد (للتدقيق الذاتي)
  const pendingAfter = Math.round((Number(wallet.pendingBalance) + teacherShare) * 100) / 100;
  const entry = await tx.teacherLedgerEntry.create({
    data: {
      teacherId,
      type: 'SALE_CREDIT',
      amount: teacherShare,
      balanceAfter: pendingAfter,
      paymentId: payment.id,
      availableAt,
    },
  });

  // تحديث الكاش + ختم الترحيل على الدفعة (حارس التكرار)
  await tx.teacherWallet.update({
    where: { teacherId },
    data: {
      pendingBalance: pendingAfter,
      totalEarned: Math.round((Number(wallet.totalEarned) + teacherShare) * 100) / 100,
    },
  });
  await tx.payment.update({
    where: { id: payment.id },
    data: { teacherShare, ledgerPostedAt: new Date() },
  });

  return { teacherShare, ledgerEntryId: entry.id, posted: true };
}

/** قيد خصم تحويل صادر (PAYOUT_DEBIT) — يُخصم من المتاح فور الإرسال. */
export async function postPayoutDebit(tx, teacherId, amount, payoutItemId) {
  const wallet = await getOrCreateWallet(teacherId, tx);
  const amt = Math.round(Number(amount) * 100) / 100;
  const availableAfter = Math.round((Number(wallet.availableBalance) - amt) * 100) / 100;
  const entry = await tx.teacherLedgerEntry.create({
    data: {
      teacherId, type: 'PAYOUT_DEBIT', amount: -Math.abs(amt),
      balanceAfter: availableAfter, payoutItemId,
    },
  });
  await tx.teacherWallet.update({
    where: { teacherId },
    data: {
      availableBalance: availableAfter,
      totalPaidOut: Math.round((Number(wallet.totalPaidOut) + amt) * 100) / 100,
    },
  });
  return { ledgerEntryId: entry.id, availableAfter };
}

/** قيد إرجاع تحويل فاشل (PAYOUT_REVERSAL) — يعود المبلغ للمتاح. */
export async function postPayoutReversal(tx, teacherId, amount, payoutItemId) {
  const wallet = await getOrCreateWallet(teacherId, tx);
  const amt = Math.round(Number(amount) * 100) / 100;
  const availableAfter = Math.round((Number(wallet.availableBalance) + amt) * 100) / 100;
  const entry = await tx.teacherLedgerEntry.create({
    data: {
      teacherId, type: 'PAYOUT_REVERSAL', amount: Math.abs(amt),
      balanceAfter: availableAfter, payoutItemId,
    },
  });
  await tx.teacherWallet.update({
    where: { teacherId },
    data: {
      availableBalance: availableAfter,
      totalPaidOut: Math.max(0, Math.round((Number(wallet.totalPaidOut) - amt) * 100) / 100),
    },
  });
  return { ledgerEntryId: entry.id, availableAfter };
}

/** قيد تصحيح يدوي (ADJUSTMENT) — ± موثَّق بالمنفذ والسبب. */
export async function postAdjustment(tx, teacherId, amount, createdById, reason) {
  const wallet = await getOrCreateWallet(teacherId, tx);
  const amt = Math.round(Number(amount) * 100) / 100;
  const availableAfter = Math.round((Number(wallet.availableBalance) + amt) * 100) / 100;
  const entry = await tx.teacherLedgerEntry.create({
    data: {
      teacherId, type: 'ADJUSTMENT', amount: amt,
      balanceAfter: availableAfter, createdById,
    },
  });
  await reconcileWallet(teacherId, tx);
  return { ledgerEntryId: entry.id, availableAfter };
}

/** المهمة المجدولة اليومية: نقل القيود الناضجة من المعلق إلى المتاح + مطابقة كل المحافظ. */
export async function runDailySettlement() {
  const now = new Date();
  // كل المدرسين ذوي قيود SALE_CREDIT ناضجة (availableAt ≤ الآن) ولم تُحسب بعد في المتاح:
  // نعتمد على إعادة الحساب من الدفتر (idempotent) لكل محفظة بها معلّق.
  const wallets = await prisma.teacherWallet.findMany({
    where: { pendingBalance: { gt: 0 } },
    select: { teacherId: true },
  });
  let reconciled = 0;
  for (const w of wallets) {
    // تحقق إن كان ثمة قيود ناضجة فعلًا قبل إعادة الحساب (تحسين)
    const mature = await prisma.teacherLedgerEntry.findFirst({
      where: { teacherId: w.teacherId, type: 'SALE_CREDIT', availableAt: { lte: now } },
      select: { id: true },
    });
    if (mature) {
      await reconcileWallet(w.teacherId);
      reconciled++;
    }
  }
  return { runAt: now.toISOString(), reconciledWallets: reconciled };
}
