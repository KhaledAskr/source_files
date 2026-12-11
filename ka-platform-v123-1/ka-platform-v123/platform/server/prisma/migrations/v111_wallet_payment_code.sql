-- v111 — الميزتان: (1) الدفع بالمحفظة فقط + تفعيل الوسيلة بيد المالك/الأدمن
--                (2) كود دفع عبر المنصة + تفعيل تلقائي عند تأكيد الدفع
-- جميع الأعمدة اختيارية بقيم افتراضية → آمنة للإضافة على قاعدة بيانات قائمة.
-- يُفضّل استخدام: npx prisma db push  (يطبّق المخطط آليًا). هذا الملف بديل يدوي.

-- PayoutSettings: مفاتيح السياسة العامة (يتحكم بها المالك/الأدمن عبر PUT /api/finance/settings)
ALTER TABLE PayoutSettings ADD COLUMN walletOnly INTEGER NOT NULL DEFAULT 1;              -- الدفع بالمحفظة فقط
ALTER TABLE PayoutSettings ADD COLUMN paymentCodeEnabled INTEGER NOT NULL DEFAULT 1;      -- إصدار كود دفع عند بدء الدفع
ALTER TABLE PayoutSettings ADD COLUMN paymentCodeAutoActivate INTEGER NOT NULL DEFAULT 1; -- تفعيل تلقائي عند تأكيد الدفع

-- AccessCode: تمييز كود الدفع (payment) عن كود OTP اليدوي (access)
ALTER TABLE AccessCode ADD COLUMN kind TEXT DEFAULT 'access';
