import { masterOwner } from '../src/utils/ownerBridge.js';
// عميل Prisma المشترك — يدعم SQLite/Postgres/Turso حسب DATABASE_URL
import prisma from '../src/utils/prisma.js';

/**
 * Seed — prepares the platform's baseline data and guarantees an OWNER exists:
 *   - Settings singleton (platform names, currency)
 *   - Default payment gateway rows (disabled)
 *   - OWNER account (created ONLY if no OWNER exists — never overwrites)
 *
 * OWNER credentials: لا توجد بيانات دخول افتراضية مكتوبة في الكود
 * (🔐 SECURITY FIX C3/C5). يختار المالك بياناته من «معالج التهيئة الأول»
 * أو من متغيرات البيئة OWNER_USERNAME/OWNER_PASSWORD/OWNER_EMAIL.
 *
 * The owner can (and should) change his password after first login from
 * the dashboard. If an OWNER already exists this seed NEVER touches it —
 * so re-running setup or seed is always safe for existing data.
 *
 * ⚠️  NOTE: `prisma db push` may ask to reset the DB when the schema changes
 * drastically. setup.ps1 runs push WITHOUT --accept-data-loss, so an existing
 * database with data is preserved (destructive changes are refused, not applied).
 */
async function main() {
  console.log('🌱 Running seed (baseline data + owner bootstrap)...');

  // Ensure Settings singleton exists with default platform name
  await prisma.settings.upsert({
    where: { id: 'singleton' },
    update: {},
    create: {
      id: 'singleton',
      platformNameAr: 'منصة أكاديمية المعرفة التعليمية',
      platformNameEn: 'Knowledge Academy EduPlatform',
      defaultCurrency: 'EGP',
    },
  });
  console.log('  ✓ Settings singleton ensured');

  // Ensure default payment gateway rows exist (disabled by default).
  // Note: PaymentGateway uses @@unique([adminId, name]) — name alone is NOT
  // unique (multiple admins can each have their own stripe/paymob config).
  // For the seed we want the OWNER's default rows (adminId = null).
  const gateways = [
    { name: 'stripe', displayName: 'Stripe' },
    { name: 'paymob', displayName: 'Paymob' },
  ];
  for (const gw of gateways) {
    const existing = await prisma.paymentGateway.findFirst({
      where: { name: gw.name, adminId: null },
    });
    if (!existing) {
      await prisma.paymentGateway.create({
        data: { ...gw, isEnabled: false, isSandbox: true, adminId: null },
      });
      console.log(`  ✓ Payment gateway row: ${gw.name} (disabled)`);
    }
  }

  // Ensure an OWNER account exists (first-run bootstrap).
  // NEVER overwrites an existing OWNER — password changes by the owner are safe.
  //
  // ⚠️ SECURITY (unified-owner deployments): when the services portal bridge
  // exists (research-tools/data/users.json), the master owner lives there and
  // is created by the first-run initialization wizard (init.php) — with
  // credentials chosen by the owner. Creating a default account with known
  // credentials here would expose it on the public internet before the owner
  // initializes the system. So: in unified mode we NEVER create a default
  // owner; the wizard + owner-sync flow provisions it. The default below only
  // applies to a standalone LMS (no portal bridge files at all).
  const ownerCount = await prisma.user.count({ where: { role: 'OWNER' } });
  if (ownerCount === 0) {
    const portalOwner = masterOwner();
    if (portalOwner) {
      console.log('  ⏭ Unified-owner mode: services portal bridge detected');
      console.log('    → no default owner created; the first-run wizard (init.php)');
      console.log('      / owner-sync flow will provision the OWNER account.');
    } else {
      // 🔐 SECURITY FIX (C3/C5): was: create owner/`Ka@Owner2026` — a known
      // credential baked into the repo. Never create an owner with a known
      // password. The first-run Setup Wizard (POST /api/setup) or the
      // OWNER_USERNAME/OWNER_PASSWORD environment variables provision the
      // owner with credentials chosen by the actual owner.
      console.log('  ⓘ No OWNER account yet — nothing created with a known password.');
      console.log('    → افتح واجهة المنصة وسيظهر «معالج التهيئة الأول» لاختيار');
      console.log('      اسم المستخدم وكلمة المرور الخاصة بالمالك بأمان.');
      console.log('    → أو عيّن OWNER_USERNAME/OWNER_PASSWORD/OWNER_EMAIL في البيئة.');
    }
  } else {
    console.log('  ✓ OWNER already exists — left untouched (data preserved)');
  }

  console.log('\n✅ Seed completed.');
  // ⚠ لا تطبع أي بيانات دخول في اللوق — في النشر الموحد لا يوجد حساب
  //   افتراضي، والمالك يختار بياناته بنفسه من معالج/صفحة التهيئة.
  if (process.env.OWNER_USERNAME && process.env.NODE_ENV !== 'production') {
    console.log(`   Pre-provisioned owner from .env: ${process.env.OWNER_USERNAME}`);
  }
  console.log('   كل الإعدادات من لوحة المالك ← تبويب «إعدادات المنصة»');
}

main()
  .catch((e) => {
    console.error('Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
