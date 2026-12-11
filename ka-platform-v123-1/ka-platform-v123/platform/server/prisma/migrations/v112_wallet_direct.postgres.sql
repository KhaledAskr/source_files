-- v112 — المحفظة كوسيلة دفع مستقلة (دفع مباشر بدون منصة دفع: لا Paymob ولا Stripe)
-- بديل يدوي لـ: npx prisma db push (نسخة PostgreSQL).

ALTER TABLE "PayoutSettings" ADD COLUMN "walletEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PayoutSettings" ADD COLUMN "walletPayeeNumber" TEXT;
ALTER TABLE "PayoutSettings" ADD COLUMN "walletPayeeName" TEXT;
ALTER TABLE "PayoutSettings" ADD COLUMN "walletProvider" TEXT;
