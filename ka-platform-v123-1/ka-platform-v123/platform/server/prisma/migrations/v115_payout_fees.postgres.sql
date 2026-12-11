-- v115 — رسوم التحويل الفعلية + قناة كل عنصر صرف (نسخة PostgreSQL)
-- بديل يدوي لـ: npx prisma db push.

-- PayoutItem: قناة التحويل لكل عنصر صرف
ALTER TABLE "PayoutItem" ADD COLUMN "channel" TEXT;

-- PayoutSettings: جدول رسوم التحويل لكل قناة (JSON نصي)
ALTER TABLE "PayoutSettings" ADD COLUMN "payoutFees" TEXT;
