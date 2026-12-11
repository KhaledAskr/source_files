-- v112 — المحفظة كوسيلة دفع مستقلة (دفع مباشر بدون منصة دفع: لا Paymob ولا Stripe)
-- تفعّل/تعطّل وحدها كأي بوابة. الطالب يحوّل لمحفظة المالك/الأدمن ثم يُؤكَّد الدفع يدويًا.
-- جميع الأعمدة اختيارية بقيم افتراضية → آمنة للإضافة على قاعدة بيانات قائمة.
-- يُفضّل استخدام: npx prisma db push  (يطبّق المخطط آليًا). هذا الملف بديل يدوي.

-- PayoutSettings: وسيلة المحفظة المباشرة + بيانات محفظة الاستقبال (يتحكم بها المالك/الأدمن)
ALTER TABLE PayoutSettings ADD COLUMN walletEnabled INTEGER NOT NULL DEFAULT 1;   -- المحفظة المباشرة مفعّلة
ALTER TABLE PayoutSettings ADD COLUMN walletPayeeNumber TEXT;                       -- رقم محفظة الاستقبال
ALTER TABLE PayoutSettings ADD COLUMN walletPayeeName TEXT;                         -- الاسم المسجَّل على المحفظة
ALTER TABLE PayoutSettings ADD COLUMN walletProvider TEXT;                          -- الموفِّد (فودافون كاش ...)
