/**
 * apply-v108-patches.js — نسبة/محفظة الأدمن (v108 فوق v107)
 * ============================================================
 * الاستخدام: node apply-v108-patches.js --root <v108-dir>
 * يرقّع في موضعه:
 *   - schema*.prisma: adminSharePercent على User + adminCommission/adminLedgerPostedAt على Payment
 *                    + علاقات الأدمن على User + إلحاق AdminWallet/AdminLedgerEntry/AdminPayoutRequest
 *   - commission.js:   حلّ الأدمن (teacher.createdByAdminId) + adminCommission + teacherShare ثلاثي
 *   - ledger.js:       postSaleCredit يخصم adminCommission من نصيب المدرس
 *   - activation.js:   postPaymentLedger يرحّل قيد حصة الأدمن
 *   - payments.js:     calculateCommission/Payment snapshot لـ adminCommission
 *   - finance.js:      استيراد runAdminDailySettlement + تشغيله بالكرون
 *   - index.js:        تركيب adminFinanceRoutes على /api/finance
 * الملفات الجديدة (مُضمَّنة في الحزمة): utils/adminLedger.js + routes/adminFinance.js
 */
import fs from 'node:fs';
import path from 'node:path';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[++i];
}
const ROOT = args.root || './ka-platform-v108';
const SRC = 'platform/server/src';

function read(p) { return fs.readFileSync(p, 'utf8'); }
function write(p, c) { fs.writeFileSync(p, c); }
function patch(file, find, replace) {
  const content = read(file);
  if (!content.includes(find)) {
    throw new Error(`PATCH FAILED: anchor not found in ${file}.\n  Anchor: ${JSON.stringify(find.slice(0, 100))}...`);
  }
  if (content.split(find).length - 1 > 1) {
    throw new Error(`PATCH FAILED: anchor not unique in ${file} (${content.split(find).length - 1} hits).\n  Anchor: ${JSON.stringify(find.slice(0, 100))}...`);
  }
  write(file, content.replace(find, replace));
  console.log(`  ✓ ${path.basename(file)}`);
}
function append(file, content) {
  fs.appendFileSync(file, content);
  console.log(`  ✓ ${path.basename(file)} (appended)`);
}

console.log(`\n▸ Applying v108 patches to ${ROOT}\n`);

// ── schemas ──
const NEW_MODELS = `
// v108 — محفظة الأدمن وقيوده وطلبات صرفه (نسبته من المدفوعات مستقلة عن نسبة المنصة)
model AdminWallet {
  id               String   @id @default(cuid())
  adminId          String   @unique
  admin            User     @relation("AdminWallet", fields: [adminId], references: [id], onDelete: Cascade)
  availableBalance Float    @default(0)
  pendingBalance   Float    @default(0)
  totalEarned      Float    @default(0)
  totalPaidOut     Float    @default(0)
  currency         String   @default("EGP")
  updatedAt        DateTime @updatedAt

  @@index([adminId])
}

model AdminLedgerEntry {
  id              String    @id @default(cuid())
  adminId         String
  admin           User      @relation("AdminLedger", fields: [adminId], references: [id], onDelete: Cascade)
  type            String    // ADMIN_SALE_CREDIT | PAYOUT_DEBIT | PAYOUT_REVERSAL | ADJUSTMENT
  amount          Float
  balanceAfter    Float     @default(0)
  paymentId       String?
  payoutRequestId String?
  availableAt     DateTime?
  createdById     String?
  reason          String?
  createdAt       DateTime  @default(now())

  @@index([adminId])
  @@index([type])
  @@index([paymentId])
}

model AdminPayoutRequest {
  id            String   @id @default(cuid())
  adminId       String
  admin         User     @relation("AdminPayoutRequests", fields: [adminId], references: [id], onDelete: Cascade)
  amount        Float
  status        String   @default("pending") // pending | approved | rejected | paid
  channel       String?
  accountRef    String?
  note          String?
  handledById   String?
  handledAt     DateTime?
  ledgerEntryId String?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@index([adminId])
  @@index([status])
}
`;

for (const name of ['schema.prisma', 'schema.postgres.prisma']) {
  const SC = path.join(ROOT, 'platform/server/prisma', name);
  patch(SC,
    `  studentCode  String?  @unique`,
    `  studentCode  String?  @unique
  // v108 — نسبة الأدمن من المدفوعات (يضبطها بنفسه، مستقلة عن نسبة المنصة)
  adminSharePercent Float? @default(0)`);
  patch(SC,
    `  accessCodes        AccessCode[]     @relation("StudentAccessCodes")`,
    `  accessCodes        AccessCode[]     @relation("StudentAccessCodes")
  // v108 — محفظة وقيود وطلبات صرف الأدمن
  adminWallet         AdminWallet?       @relation("AdminWallet")
  adminLedger         AdminLedgerEntry[] @relation("AdminLedger")
  adminPayoutRequests AdminPayoutRequest[] @relation("AdminPayoutRequests")`);
  patch(SC,
    `  teacherShare     Float    @default(0)
  ledgerPostedAt   DateTime?`,
    `  teacherShare     Float    @default(0)
  ledgerPostedAt   DateTime?
  // v108 — حصة الأدمن الحقيقية (snapshot) + حارس ترحيل قيد الأدمن
  adminCommission      Float    @default(0)
  adminLedgerPostedAt  DateTime?`);
  append(SC, NEW_MODELS);
}

// ── commission.js ──
const COM = path.join(ROOT, SRC, 'utils/commission.js');
patch(COM,
`export async function solveCommissionForCourse(courseId, teacherId, amount) {
  const amt = Number(amount) || 0;

  // 1) قاعدة المقرر
  if (courseId) {
    const rule = await prisma.commissionRule.findFirst({
      where: { scope: 'COURSE', courseId, enabled: true },
      orderBy: { updatedAt: 'desc' },
    }).catch(() => null);
    if (rule) {
      const { ownerShare, teacherShare } = computeFromRule(amt, rule);
      return {
        commissionType: rule.type, commissionRate: rule.value,
        ownerShare, teacherShare, adminShare: teacherShare,
        source: 'course_rule', minCommission: rule.minCommission, maxCommission: rule.maxCommission,
      };
    }
  }
  // 2) قاعدة المدرس
  if (teacherId) {
    const rule = await prisma.commissionRule.findFirst({
      where: { scope: 'TEACHER', teacherId, enabled: true },
      orderBy: { updatedAt: 'desc' },
    }).catch(() => null);
    if (rule) {
      const { ownerShare, teacherShare } = computeFromRule(amt, rule);
      return {
        commissionType: rule.type, commissionRate: rule.value,
        ownerShare, teacherShare, adminShare: teacherShare,
        source: 'teacher_rule', minCommission: rule.minCommission, maxCommission: rule.maxCommission,
      };
    }
  }
  // 3) الإعداد العام
  const cs = await getCommissionSettings();
  const { ownerShare, teacherShare } = computeFromRule(amt, cs);
  return {
    commissionType: cs.type, commissionRate: cs.value,
    ownerShare, teacherShare, adminShare: teacherShare,
    source: 'global', minCommission: cs.minCommission, maxCommission: cs.maxCommission,
  };
}`,
`export async function solveCommissionForCourse(courseId, teacherId, amount) {
  const amt = Number(amount) || 0;

  // v108 — حلّ الأدمن صاحب المدرس ونسبته (مرة واحدة): حصته تُخصم من نصيب المدرس
  let commissionAdminId = null;
  let adminSharePercent = 0;
  if (teacherId) {
    const teacher = await prisma.user.findUnique({
      where: { id: teacherId },
      select: { createdByAdminId: true },
    }).catch(() => null);
    const aid = teacher?.createdByAdminId || null;
    if (aid) {
      const admin = await prisma.user.findUnique({
        where: { id: aid },
        select: { role: true, adminSharePercent: true },
      }).catch(() => null);
      if (admin?.role === 'ADMIN') {
        commissionAdminId = aid;
        adminSharePercent = Math.max(0, Math.min(100, Number(admin.adminSharePercent) || 0));
      }
    }
  }

  // يُغلق الحسم: ownerShare (منصة) + adminCommission (أدمن) + teacherShare (مدرس = الباقي)
  function finalize(rule, ownerShare, source) {
    const owner = Math.round(ownerShare * 100) / 100;
    let adminCommission = Math.round((amt * adminSharePercent) / 100 * 100) / 100;
    if (owner + adminCommission > amt) adminCommission = Math.round((amt - owner) * 100) / 100; // نصيب المدرس ≥ 0
    if (adminCommission < 0) adminCommission = 0;
    const teacherShare = Math.round((amt - owner - adminCommission) * 100) / 100;
    const adminShare = Math.round((amt - owner) * 100) / 100; // إجمالي الأدمن v04 — لا يُكسر تقرير الإيراد
    return {
      commissionType: rule.type, commissionRate: rule.value,
      ownerShare: owner, adminShare, adminCommission, teacherShare,
      commissionAdminId, adminSharePercent,
      source, minCommission: rule.minCommission, maxCommission: rule.maxCommission,
    };
  }

  // 1) قاعدة المقرر
  if (courseId) {
    const rule = await prisma.commissionRule.findFirst({
      where: { scope: 'COURSE', courseId, enabled: true },
      orderBy: { updatedAt: 'desc' },
    }).catch(() => null);
    if (rule) {
      const { ownerShare } = computeFromRule(amt, rule);
      return finalize(rule, ownerShare, 'course_rule');
    }
  }
  // 2) قاعدة المدرس
  if (teacherId) {
    const rule = await prisma.commissionRule.findFirst({
      where: { scope: 'TEACHER', teacherId, enabled: true },
      orderBy: { updatedAt: 'desc' },
    }).catch(() => null);
    if (rule) {
      const { ownerShare } = computeFromRule(amt, rule);
      return finalize(rule, ownerShare, 'teacher_rule');
    }
  }
  // 3) الإعداد العام
  const cs = await getCommissionSettings();
  const { ownerShare } = computeFromRule(amt, cs);
  return finalize(cs, ownerShare, 'global');
}`);

patch(COM,
`export async function solveCommissionGlobal(amount) {
  const cs = await getCommissionSettings();
  const { ownerShare, teacherShare } = computeFromRule(Number(amount) || 0, cs);
  return { commissionType: cs.type, commissionRate: cs.value, ownerShare, teacherShare, adminShare: teacherShare, source: 'global' };
}`,
`export async function solveCommissionGlobal(amount) {
  const cs = await getCommissionSettings();
  const { ownerShare } = computeFromRule(Number(amount) || 0, cs);
  const amt = Number(amount) || 0;
  const adminShare = Math.round((amt - ownerShare) * 100) / 100;
  return {
    commissionType: cs.type, commissionRate: cs.value,
    ownerShare, adminShare, adminCommission: 0, teacherShare: adminShare,
    commissionAdminId: null, adminSharePercent: 0, source: 'global',
  };
}`);

// ── ledger.js ──
const LED = path.join(ROOT, SRC, 'utils/ledger.js');
patch(LED,
  `    select: { ledgerPostedAt: true, teacherShare: true, ownerShare: true, amount: true },`,
  `    select: { ledgerPostedAt: true, teacherShare: true, ownerShare: true, amount: true, adminCommission: true },`);
patch(LED,
`  const ownerShare = Number(payment.ownerShare ?? cur?.ownerShare) || 0;
  const teacherShare = Math.round((amount - ownerShare) * 100) / 100;`,
`  const ownerShare = Number(payment.ownerShare ?? cur?.ownerShare) || 0;
  const adminCommission = Number(payment.adminCommission ?? cur?.adminCommission) || 0;
  const teacherShare = Math.round((amount - ownerShare - adminCommission) * 100) / 100;`);

// ── activation.js ──
const ACT = path.join(ROOT, SRC, 'routes/activation.js');
patch(ACT,
  `import { assignStudentCode } from '../utils/studentCode.js'; // v107 — كود الطالب للضيف`,
  `import { assignStudentCode } from '../utils/studentCode.js'; // v107 — كود الطالب للضيف
import { postAdminSaleCredit } from '../utils/adminLedger.js'; // v108 — قيد حصة الأدمن`);
patch(ACT,
`  // 1) قيد SALE_CREDIT للمدرس إن وُجد مدرس للمقرر
  if (course?.teacherId) {
    await postSaleCredit(tx, payment, course.teacherId, settings.clearanceDays);
  }`,
`  // 1) قيد SALE_CREDIT للمدرس إن وُجد مدرس للمقرر
  if (course?.teacherId) {
    await postSaleCredit(tx, payment, course.teacherId, settings.clearanceDays);
    // v108 — قيد حصة الأدمن (المستحق = الأدمن صاحب المدرس)
    const teacher = await tx.user.findUnique({
      where: { id: course.teacherId },
      select: { createdByAdminId: true },
    }).catch(() => null);
    const adminId = teacher?.createdByAdminId || null;
    if (adminId) {
      await postAdminSaleCredit(tx, payment, adminId, settings.clearanceDays);
    }
  }`);

// ── payments.js ──
const PAY = path.join(ROOT, SRC, 'routes/payments.js');
patch(PAY,
`    const r = await solveCommissionForCourse(courseId, teacherId, amount);
    return {
      ownerShare: r.ownerShare,
      adminShare: r.adminShare,
      teacherShare: r.teacherShare,
      commissionType: r.commissionType,
      commissionRate: r.commissionRate,
    };`,
`    const r = await solveCommissionForCourse(courseId, teacherId, amount);
    return {
      ownerShare: r.ownerShare,
      adminShare: r.adminShare,
      teacherShare: r.teacherShare,
      adminCommission: r.adminCommission,
      commissionType: r.commissionType,
      commissionRate: r.commissionRate,
    };`);
patch(PAY,
`  ownerShare = Math.round(ownerShare * 100) / 100;
  const adminShare = Math.round((amount - ownerShare) * 100) / 100;
  return {
    ownerShare,
    adminShare,
    commissionType: cs.type,
    commissionRate: cs.value,
  };`,
`  ownerShare = Math.round(ownerShare * 100) / 100;
  const adminShare = Math.round((amount - ownerShare) * 100) / 100;
  return {
    ownerShare,
    adminShare,
    adminCommission: 0,
    teacherShare: adminShare,
    commissionType: cs.type,
    commissionRate: cs.value,
  };`);
patch(PAY,
`        ownerShare: split.ownerShare,
        adminShare: split.adminShare,
        teacherShare: split.teacherShare ?? split.adminShare, // v106 — صافي المدرس`,
`        ownerShare: split.ownerShare,
        adminShare: split.adminShare,
        teacherShare: split.teacherShare ?? split.adminShare, // v106 — صافي المدرس
        adminCommission: split.adminCommission ?? 0, // v108 — حصة الأدمن`);

// ── finance.js ──
const FIN = path.join(ROOT, SRC, 'routes/finance.js');
patch(FIN,
`import {
  computeBalances, reconcileWallet, postAdjustment,
  postPayoutDebit, postPayoutReversal, runDailySettlement,
} from '../utils/ledger.js';`,
`import {
  computeBalances, reconcileWallet, postAdjustment,
  postPayoutDebit, postPayoutReversal, runDailySettlement,
} from '../utils/ledger.js';
import {
  runAdminDailySettlement,
} from '../utils/adminLedger.js'; // v108 — تقادم محفظة الأدمن`);
patch(FIN,
`    // 1) التقادم اليومي: نقل القيود الناضجة من المعلق إلى المتاح
    const settlement = await runDailySettlement();`,
`    // 1) التقادم اليومي: نقل القيود الناضجة من المعلق إلى المتاح (مدرسين + أدمن)
    const settlement = await runDailySettlement();
    const adminSettlement = await runAdminDailySettlement();`);
patch(FIN,
  `    res.json({ ok: true, settlement, autoBuild });`,
  `    res.json({ ok: true, settlement, adminSettlement, autoBuild });`);

// ── index.js ──
const IDX = path.join(ROOT, SRC, 'index.js');
patch(IDX,
  `import financeRoutes, { cronRouter as financeCronRouter } from './routes/finance.js';`,
  `import financeRoutes, { cronRouter as financeCronRouter } from './routes/finance.js';
import adminFinanceRoutes from './routes/adminFinance.js'; // v108 — مسارات مالية الأدمن`);
patch(IDX,
  `app.use('/api/finance', financeRoutes);`,
  `app.use('/api/finance', financeRoutes);
app.use('/api/finance', adminFinanceRoutes); // v108 — نسبة/محفظة/صرف الأدمن`);

console.log('\n▸ v108 server patches applied.\n  New files: utils/adminLedger.js + routes/adminFinance.js (included in package).\n  Next: npx prisma generate && npx prisma db push.\n');
