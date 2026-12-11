-- v111 — الميزتان: (1) الدفع بالمحفظة فقط + تفعيل الوسيلة بيد المالك/الأدمن
--                (2) كود دفع عبر المنصة + تفعيل تلقائي عند تأكيد الدفع
-- بديل يدوي لـ: npx prisma db push (نسخة PostgreSQL).

ALTER TABLE "PayoutSettings" ADD COLUMN "walletOnly" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PayoutSettings" ADD COLUMN "paymentCodeEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PayoutSettings" ADD COLUMN "paymentCodeAutoActivate" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "AccessCode" ADD COLUMN "kind" TEXT DEFAULT 'access';
