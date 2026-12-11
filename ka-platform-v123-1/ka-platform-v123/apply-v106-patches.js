/**
 * apply-v106-patches.js — يطبّق تعديلات v106 الجراحية على نسخة v104 القائمة.
 * ============================================================
 * الاستخدام:
 *   node apply-v106-patches.js --src <v104-root> --out <output-server-dir>
 * مثال:
 *   node apply-v106-patches.js --src ./ka-v461-fixed-v104 --out ./patched
 *
 * ما يفعله:
 *   - يرقّع platform/server/src/routes/payments.js  (imports + commission + checkout snapshot + /success + Stripe webhook + completePaymentAndEnroll + guest-checkout)
 *   - يرقّع platform/server/src/middleware/auth.js  (مفاتيح الصلاحيات المالية + فرع teach_finance)
 *   - يرقّع platform/server/src/index.js            (تركيب مسارات finance + cron)
 *   - يرقّع vercel.json                             (إضافة crons)
 *   - يرقّع prisma/schema.prisma + schema.postgres.prisma (الجداول السبعة + التوسعات)
 * الملفات الجديدة (utils/commission.js, utils/ledger.js, utils/delivery.js, utils/paymobPayout.js,
 *   routes/activation.js, routes/finance.js) تُنسخ يدويًا إلى مخرجات الترقيع — لا يلمسها هذا السكربت.
 *
 * كل تعديل بمرساة نصية دقيقة؛ إن فُقدت مرساة يُخطئ السكربت صراحةً (لا ترقيع صامت).
 */
import fs from 'node:fs';
import path from 'node:path';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[++i];
}
const SRC = args.src || './ka-v461-fixed-v104';
const OUT = args.out || './patched';

function read(p) { return fs.readFileSync(p, 'utf8'); }
function write(p, content) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content); }

/** تطبيق استبدال نصي واحد؛ يُخطئ إن لم تُوجد المرساة (except all=true يطلب تطابق العدد). */
function patch(file, find, replace, { all = false, expect = 1 } = {}) {
  const content = read(file);
  const count = all ? content.split(find).length - 1 : (content.includes(find) ? 1 : 0);
  if (count < expect) {
    throw new Error(`PATCH FAILED: anchor not found in ${file} (found ${count}, expected ${expect}).\n  Anchor starts: ${find.slice(0, 80)}...`);
  }
  const next = all ? content.split(find).join(replace) : content.replace(find, replace);
  write(file, next);
  console.log(`  ✓ patched ${path.basename(file)} (${all ? count : 1} replacement${all && count !== 1 ? 's' : ''})`);
}

// ───────────────────────────── schema additions block ─────────────────────────────
const SCHEMA_MODELS = `
// ============================================================
// v106 — المحرك المالي للمدرسين + تفعيل ما بعد الدفع (إضافات المخطط)
// كلها جداول جديدة أو أعمدة اختيارية بقيم افتراضية — لا تتجمد prisma db push.
// ============================================================

model TeacherWallet {
  id               String   @id @default(cuid())
  teacherId        String   @unique
  teacher          User     @relation("TeacherWallet", fields: [teacherId], references: [id], onDelete: Cascade)
  availableBalance Float    @default(0)
  pendingBalance   Float    @default(0)
  totalEarned      Float    @default(0)
  totalPaidOut     Float    @default(0)
  currency         String   @default("EGP")
  updatedAt        DateTime @updatedAt

  @@index([teacherId])
}

model TeacherPayoutAccount {
  id            String   @id @default(cuid())
  teacherId     String
  teacher       User     @relation("TeacherPayoutAccounts", fields: [teacherId], references: [id], onDelete: Cascade)
  channel       String   // MOBILE_WALLET | BANK_CARD | INSTANT_BANK | EGYPT_POST
  provider      String?
  accountNumber String
  bankCode      String?
  holderName    String
  nationalId    String?
  isDefault     Boolean  @default(false)
  isVerified    Boolean  @default(false)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@index([teacherId])
  @@index([channel])
}

model TeacherLedgerEntry {
  id            String    @id @default(cuid())
  teacherId     String
  teacher       User      @relation("TeacherLedger", fields: [teacherId], references: [id], onDelete: Cascade)
  type          String    // SALE_CREDIT | REFUND_DEBIT | PAYOUT_DEBIT | PAYOUT_REVERSAL | ADJUSTMENT
  amount        Float
  balanceAfter  Float     @default(0)
  paymentId     String?
  payoutItemId  String?
  availableAt   DateTime?
  createdById   String?
  createdAt     DateTime  @default(now())

  @@index([teacherId])
  @@index([type])
  @@index([paymentId])
  @@index([availableAt])
}

model PayoutBatch {
  id            String   @id @default(cuid())
  batchNumber   String   @unique
  status        String   @default("DRAFT")
  totalAmount   Float    @default(0)
  itemCount     Int      @default(0)
  mode          String   @default("MANUAL")
  approvedById  String?
  approvedAt    DateTime?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  items         PayoutItem[]

  @@index([status])
  @@index([createdAt])
}

model PayoutItem {
  id            String      @id @default(cuid())
  batchId       String
  batch         PayoutBatch @relation(fields: [batchId], references: [id], onDelete: Cascade)
  teacherId     String
  accountId     String?
  amount        Float
  fees          Float       @default(0)
  feeBearer     String      @default("PLATFORM")
  status        String      @default("PENDING")
  providerRef   String?
  failureReason String?
  ledgerEntryId String?
  createdAt     DateTime    @default(now())
  updatedAt     DateTime    @updatedAt

  @@index([batchId])
  @@index([teacherId])
  @@index([status])
}

model CommissionRule {
  id            String   @id @default(cuid())
  scope         String   // COURSE | TEACHER
  courseId      String?
  teacherId     String?
  type          String   @default("percentage")
  value         Float    @default(0)
  minCommission Float    @default(0)
  maxCommission Float    @default(0)
  enabled       Boolean  @default(true)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@index([scope])
  @@index([courseId])
  @@index([teacherId])
}

model PayoutSettings {
  id                      String   @id @default("singleton")
  minPayoutAmount         Float    @default(500)
  clearanceDays           Int      @default(7)
  scheduleCron            String   @default("0 6 * * 1")
  autoMode                Boolean  @default(false)
  feeBearer               String   @default("PLATFORM")
  autoAccessCodeOnPayment Boolean  @default(true)
  accessCodeDurationDays  Int      @default(365)
  deliveryChannel         String   @default("EMAIL")
  updatedAt               DateTime @updatedAt
}
`;

// ───────────────────────────── apply ─────────────────────────────
console.log(`\n▸ Applying v106 patches\n  src: ${SRC}\n  out: ${OUT}`);

// 1) payments.js
const PAY = path.join(OUT, 'platform/server/src/routes/payments.js');
write(PAY, read(path.join(SRC, 'platform/server/src/routes/payments.js')));
patch(PAY,
  `} from '../middleware/auth.js';`,
  `} from '../middleware/auth.js';
// v106 — المحرك المالي للمدرسين + تفعيل ما بعد الدفع
import { solveCommissionForCourse } from '../utils/commission.js';
import { postPaymentLedger, dispatchAccessCodeDelivery, provisionGuestStudent } from './activation.js';`);

patch(PAY,
  `async function calculateCommission(amount) {
  const cs = await getCommissionSettings();`,
  `async function calculateCommission(amount, courseId = null, teacherId = null) {
  // v106 — قواعد العمولة التفصيلية (مقرر/مدرس) فوق الإعداد العام
  if (courseId) {
    const r = await solveCommissionForCourse(courseId, teacherId, amount);
    return {
      ownerShare: r.ownerShare,
      adminShare: r.adminShare,
      teacherShare: r.teacherShare,
      commissionType: r.commissionType,
      commissionRate: r.commissionRate,
    };
  }
  const cs = await getCommissionSettings();`);

patch(PAY,
  `    const split = await calculateCommission(course.price);

    // Create pending payment record
    const payment = await prisma.payment.create({
      data: {
        userId: req.user.id,
        courseId,
        adminId,
        amount: course.price,
        currency: course.currency || 'EGP',
        gateway,
        status: 'pending',
        commissionType: split.commissionType,
        commissionRate: split.commissionRate,
        ownerShare: split.ownerShare,
        adminShare: split.adminShare,
        settlementStatus: gateway === 'stripe' ? 'settled' : 'pending',
        // Stripe auto-settles via application_fee; Paymob needs manual settlement
      },
    });`,
  `    // Calculate commission split (snapshot at time of payment) — v106: قواعد تفصيلية
    const split = await calculateCommission(course.price, course.id, course.teacherId);

    // Create pending payment record
    const payment = await prisma.payment.create({
      data: {
        userId: req.user.id,
        courseId,
        adminId,
        amount: course.price,
        currency: course.currency || 'EGP',
        gateway,
        status: 'pending',
        commissionType: split.commissionType,
        commissionRate: split.commissionRate,
        ownerShare: split.ownerShare,
        adminShare: split.adminShare,
        teacherShare: split.teacherShare ?? split.adminShare, // v106 — صافي المدرس
        settlementStatus: gateway === 'stripe' ? 'settled' : 'pending',
      },
    });`);

// /success — استبدال الكتلتين المتطابقتين بنداء المساعد الموحد
patch(PAY,
  `        await prisma.$transaction(async (tx) => {
          await tx.payment.update({
            where: { id: paymentId },
            data: { status: 'completed' },
          });
          await tx.enrollment.upsert({
            where: { studentId_courseId: { studentId: payment.userId, courseId: payment.courseId } },
            create: { studentId: payment.userId, courseId: payment.courseId },
            update: { removedAt: null }, // v87 — اكتمال الدفع يعيد تفعيل تسجيل مُزال إزالة ناعمة
          });
        });`,
  `        await completePaymentAndEnroll(payment);`,
  { all: true, expect: 2 });

// Stripe webhook — استبدال الكتلة (مختلفة: تضبط transactionId)
patch(PAY,
  `      if (paymentId) {
        await prisma.$transaction(async (tx) => {
          const payment = await tx.payment.update({
            where: { id: paymentId },
            data: { status: 'completed', transactionId: session.id },
          });
          await tx.enrollment.upsert({
            where: { studentId_courseId: { studentId: payment.userId, courseId: payment.courseId } },
            create: { studentId: payment.userId, courseId: payment.courseId },
            update: { removedAt: null }, // v87 — اكتمال الدفع يعيد تفعيل تسجيل مُزال إزالة ناعمة
          });
        });
      }`,
  `      if (paymentId) {
        const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
        if (payment && payment.status !== 'completed') {
          // v106 — إتمام موحد: transactionId يُضبط داخل completePaymentAndEnroll
          await completePaymentAndEnroll(payment, { transactionId: session.id });
        }
      }`);

// completePaymentAndEnroll — إعادة كتابة بإدخال onPaymentCompleted
patch(PAY,
  `async function completePaymentAndEnroll(payment) {
  await prisma.$transaction(async (tx) => {
    await tx.payment.update({
      where: { id: payment.id },
      data: { status: 'completed' },
    });
    await tx.enrollment.upsert({
      where: { studentId_courseId: { studentId: payment.userId, courseId: payment.courseId } },
      create: { studentId: payment.userId, courseId: payment.courseId },
      update: { removedAt: null }, // v87 — اكتمال الدفع يعيد تفعيل تسجيل مُزال إزالة ناعمة
    });
  });
}`,
  `async function completePaymentAndEnroll(payment, opts = {}) {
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
    await tx.enrollment.upsert({
      where: { studentId_courseId: { studentId: payment.userId, courseId: payment.courseId } },
      create: { studentId: payment.userId, courseId: payment.courseId },
      update: { removedAt: null }, // v87 — اكتمال الدفع يعيد تفعيل تسجيل مُزال إزالة ناعمة
    });
  });
  // التسليم بعد تثبيت المعاملة — fire-and-forget، لا يعطل التسجيل الفوري
  if (delivery?.codeRow) {
    dispatchAccessCodeDelivery(delivery).catch((e) => console.error('delivery dispatch failed (non-fatal):', e?.message || e));
  }
}`);

// guest-checkout — إلحاق قبل export default router
patch(PAY,
  `export default router;`,
  `/**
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
    if (!course || course.isFree) return res.status(400).json({ error: 'Course not found or free — no checkout needed' });

    // إنشاء حساب طالب آلي للضيف (mustChangePassword=true — حقل v80 القائم)
    const { user, tempPassword, reused } = await provisionGuestStudent({ email, name });

    const adminId = await adminIdForCourse(course, req);
    await ensureGatewaysExist(adminId);
    const gwName = (gateway || 'paymob').toLowerCase();
    const gw = await prisma.paymentGateway.findFirst({ where: { adminId: adminId || null, name: gwName } });
    if (!gw) return res.status(400).json({ error: gwName + ' gateway not configured' });

    const split = await calculateCommission(course.price, course.id, course.teacherId);
    const payment = await prisma.payment.create({
      data: {
        userId: user.id,
        courseId,
        adminId,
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
        metadata: JSON.stringify({ guestPhone: phone || null, guestName: name || null, guestCheckout: true }),
      },
    });

    // دمج بيانات الاعتماد المؤقتة في استجابة البوابة (مرة واحدة للضيف)
    const extra = { username: user.username, mustChangePassword: !reused };
    if (!reused) extra.tempPassword = tempPassword;
    const origJson = res.json.bind(res);
    let merged = false;
    res.json = (body) => { if (!merged) { merged = true; return origJson({ ...body, ...extra }); } return res; };

    if (gwName === 'stripe') {
      await initiateStripeCheckout(req, res, payment, course, gw, adminId);
    } else {
      await initiatePaymobCheckout(req, res, payment, course, gw);
    }
    // initiateXxx تستدعي res.json بالفعل (مدمجةً بالاعتماد أعلاه) — لا نُعيد الإرسال
  } catch (err) {
    console.error('Guest checkout error:', err);
    return res.status(500).json({ error: err.message || 'Guest checkout failed' });
  }
});

export default router;`);

// 2) auth.js
const AUTH = path.join(OUT, 'platform/server/src/middleware/auth.js');
write(AUTH, read(path.join(SRC, 'platform/server/src/middleware/auth.js')));
patch(AUTH,
  `  { key: 'manage_payments', subs: ['connect_gateways', 'payout_details'] },`,
  `  { key: 'manage_payments', subs: ['connect_gateways', 'payout_details', 'commission_rules', 'teacher_wallets', 'payout_batches', 'payout_settings'] },`);
patch(AUTH,
  `  { key: 'teach_live', subs: ['create', 'manage'] },
];`,
  `  { key: 'teach_live', subs: ['create', 'manage'] },
  { key: 'teach_finance', subs: ['wallet_view', 'payout_accounts'] },
];`);
patch(AUTH,
  `  'teach_live',         // البث المباشر
];`,
  `  'teach_live',         // البث المباشر
  'teach_finance',      // المحفظة وكشف الحساب وحسابات التحويل (v106)
];`);
patch(AUTH,
  `  teach_live: 'manage_live',
};`,
  `  teach_live: 'manage_live',
  teach_finance: 'manage_payments', // v106 — منح المدرس رؤية محفظته يتطلب manage_payments لدى الأدمن
};`);
patch(AUTH,
  `  'teach_live/create': 'manage_live/create_live',
  'teach_live/manage': 'manage_live/manage_live_sessions',
};`,
  `  'teach_live/create': 'manage_live/create_live',
  'teach_live/manage': 'manage_live/manage_live_sessions',
  'teach_finance/wallet_view': 'manage_payments/teacher_wallets',     // v106
  'teach_finance/payout_accounts': 'manage_payments/payout_details',  // v106
};`);

// 3) index.js
const IDX = path.join(OUT, 'platform/server/src/index.js');
write(IDX, read(path.join(SRC, 'platform/server/src/index.js')));
patch(IDX,
  `import accessCodeRoutes from './routes/accessCodes.js';`,
  `import accessCodeRoutes from './routes/accessCodes.js';
// v106 — المحرك المالي للمدرسين + تفعيل ما بعد الدفع
import financeRoutes, { cronRouter as financeCronRouter } from './routes/finance.js';`);
patch(IDX,
  `app.use('/api/access-codes', accessCodeRoutes);`,
  `app.use('/api/access-codes', accessCodeRoutes);
// v106 — المحرك المالي: مسارات المالك/المدرس + المجدول المحمي بـ CRON_SECRET
app.use('/api/finance', financeRoutes);
app.use('/api/internal/cron', financeCronRouter);`);

// 4) vercel.json
const VERCEL = path.join(OUT, 'vercel.json');
write(VERCEL, read(path.join(SRC, 'vercel.json')));
patch(VERCEL,
  `  "functions": {
    "api/index.js": {
      "maxDuration": 60
    }
  },`,
  `  "functions": {
    "api/index.js": {
      "maxDuration": 60
    }
  },
  "crons": [
    {
      "path": "/api/internal/cron/settlement",
      "schedule": "0 6 * * *"
    }
  ],`);

// 5) schemas — كلاهما بنفس المراسي
for (const name of ['schema.prisma', 'schema.postgres.prisma']) {
  const SC = path.join(OUT, 'platform/server/prisma', name);
  write(SC, read(path.join(SRC, 'platform/server/prisma', name)));
  // User: إضافة علاقات المحفظة بعد accessCodes
  patch(SC,
    `  accessCodes        AccessCode[]     @relation("StudentAccessCodes")`,
    `  accessCodes        AccessCode[]     @relation("StudentAccessCodes")
  // v106 — علاقات المحرك المالي للمدرس
  wallet            TeacherWallet?            @relation("TeacherWallet")
  payoutAccounts    TeacherPayoutAccount[]    @relation("TeacherPayoutAccounts")
  ledgerEntries     TeacherLedgerEntry[]      @relation("TeacherLedger")`);
  // Payment: إضافة teacherShare + ledgerPostedAt بعد settledAt
  patch(SC,
    `  settlementStatus String @default("pending")
  settledAt     DateTime?`,
  `  settlementStatus String @default("pending")
  settledAt     DateTime?
  // v106 — صافي المدرس المقفل عند اكتمال الدفع + حارس التكرار لترحيل القيد
  teacherShare     Float    @default(0)
  ledgerPostedAt   DateTime?`);
  // AccessCode: إضافة أعمدة التسليم بعد revokedAt
  patch(SC,
    `  // إيقاف يدوي من الأدمن — يوقف الكود الساري فوراً
  revokedAt    DateTime?`,
  `  // إيقاف يدوي من الأدمن — يوقف الكود الساري فوراً
  revokedAt    DateTime?
  // v106 — توليد آلي بعد الدفع + طبقة التسليم
  autoGenerated    Boolean   @default(false)
  sourcePaymentId  String?
  deliveryChannel  String?
  deliveredAt      DateTime?`);
  // إلحاق الجداول السبعة في نهاية الملف
  const cur = read(SC);
  write(SC, cur.replace(/\s+$/, '') + '\n' + SCHEMA_MODELS);
  console.log(`  ✓ appended 7 models to ${name}`);
}

console.log('\n▸ v106 patches applied successfully.\n  Next: copy the new modules (utils/* and routes/activation.js, routes/finance.js) into the output tree, then run:');
console.log('    npx prisma generate && npx prisma db push\n');
