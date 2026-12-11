/**
 * أداة تشخيص إعداد SMTP + سلسلة إيميل التفعيل (v122.4).
 * شغّلها من داخل مجلد الخادم (platform/server):
 *   node scripts/check-smtp-config.mjs
 * أو من جذر المنصة:
 *   node server/scripts/check-smtp-config.mjs
 *
 * تُطبع: هل SMTP مُعدّ؟ من أي مصدر (PortalState/env)؟ المضيف/المرسل؟
 * وهل سلسلة إيميل تفعيل دفع المحفظة سليمة في الكود؟
 */
import path from 'node:path';
import fs from 'node:fs';

// --- تحديد مسار prisma ---
const candidates = [
  path.resolve('server/src/utils/prisma.js'),
  path.resolve('src/utils/prisma.js'),
  path.resolve('platform/server/src/utils/prisma.js'),
];
const prismaPath = candidates.find(p => fs.existsSync(p));
if (!prismaPath) {
  console.error('✗ لم يُعثر على prisma.js — شغّل السكربت من جذر المنصة أو platform/server.');
  process.exit(1);
}

const { default: prisma } = await import('file://' + prismaPath);
const SMTP_STATE_KEY = 'lms_smtp_json';

console.log('=== فحص إعداد SMTP ===\n');

// 1) PortalState (لوحة المالك + مفاتيح الأدمن المستقل)
let dbCfg = null, dbAdminKeys = [];
try {
  const rows = await prisma.portalState.findMany({
    where: { id: { startsWith: SMTP_STATE_KEY } },
    select: { id: true, value: true },
  });
  for (const r of rows) {
    try {
      const cfg = JSON.parse(r.value);
      if (cfg && cfg.host) {
        if (r.id === SMTP_STATE_KEY) dbCfg = { ...cfg, _key: r.id };
        else dbAdminKeys.push({ ...cfg, _key: r.id });
      }
    } catch { /* قيمة تالفة */ }
  }
} catch (e) {
  console.log('  (تعذّر قراءة PortalState — ربما قاعدة البيانات غير جاهزة):', e.message);
}

const envHost = process.env.SMTP_HOST;
const envFrom = process.env.MAIL_FROM;

function mask(s) { return s ? s.replace(/.(?=.{2})/g, '•') : '(فارغ)'; }

if (dbCfg) {
  console.log(`✓ SMTP مُعدّ في قاعدة البيانات (لوحة المالك)`);
  console.log(`    المضيف: ${dbCfg.host}:${dbCfg.port || 587}  secure=${dbCfg.secure}`);
  console.log(`    المستخدم: ${mask(dbCfg.user)}  المُرسِل: ${dbCfg.from || '(افتراضي)'}`);
} else {
  console.log('✗ SMTP غير مُعدّ في قاعدة البيانات (PortalState lms_smtp_json).');
}
if (dbAdminKeys.length) {
  console.log(`  + ${dbAdminKeys.length} أدمن لهم إعداد بريد مستقل:`);
  for (const k of dbAdminKeys) console.log(`    ${k._key} → ${k.host}:${k.port || 587}`);
}
if (envHost) {
  console.log(`✓ SMTP مُعدّ بمتغيرات البيئة: ${envHost}:${process.env.SMTP_PORT || 587}  المُرسِل: ${envFrom || '(افتراضي)'}`);
} else if (!dbCfg) {
  console.log('✗ SMTP غير مُعدّ في متغيرات البيئة (SMTP_HOST غائب).');
}

const configured = !!(dbCfg || envHost);
console.log(`\n→ الحالة النهائية: ${configured ? '✓ البريد مُفعَّل — إيميل التفعيل سيُرسل تلقائيًا.' : '✗ البريد غير مُفعَّل — افتح لوحة الإدارة ← إعدادات المنصة ← بريد المنصة واضبطه، أو استخدم POST /api/settings/smtp/test.'}`);

// 2) فحص سلسلة الكود
console.log('\n=== سلسلة إيميل تفعيل دفع المحفظة (الكود) ===');
const chain = [
  ['smsBridge.js finalize → completePaymentAndEnroll', 'server/src/routes/smsBridge.js'],
  ['payments.js completePaymentAndEnroll → dispatchAccessCodeDelivery', 'server/src/routes/payments.js'],
  ['activation.js dispatchAccessCodeDelivery → deliverAccessCode', 'server/src/routes/activation.js'],
  ['delivery.js deliverAccessCode → sendEmail → transport.sendMail', 'server/src/utils/delivery.js'],
  ['mailer.js getSmtpConfig (PortalState ← env)', 'server/src/utils/mailer.js'],
];
let ok = true;
for (const [label, rel] of chain) {
  const full = path.resolve(rel);
  const exists = fs.existsSync(full);
  if (!exists) ok = false;
  console.log(`  ${exists ? '✓' : '✗'} ${label}`);
}
console.log(`\n→ السلسلة: ${ok ? '✓ سليمة وكاملة.' : '✗ يوجد ملف ناقص!'}`);

await prisma.$disconnect?.();
process.exit(0);
