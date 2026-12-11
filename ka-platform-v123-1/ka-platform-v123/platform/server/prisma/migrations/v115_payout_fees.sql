-- v115 — رسوم التحويل الفعلية + قناة كل عنصر صرف
-- جميع الأعمدة اختيارية بقيم افتراضية → آمنة للإضافة على قاعدة بيانات قائمة.
-- يُفضّل استخدام: npx prisma db push  (يطبّق المخطط آليًا). هذا الملف بديل يدوي.

-- PayoutItem: قناة التحويل (MOBILE_WALLET / BANK_CARD / INSTANT_BANK / EGYPT_POST) لكل عنصر
ALTER TABLE PayoutItem ADD COLUMN channel TEXT;

-- PayoutSettings: جدول رسوم التحويل لكل قناة (JSON نصي توافقًا مع sqlite):
--   { "MOBILE_WALLET": {"type":"fixed|percentage","value":5}, "BANK_CARD": {...}, ... }
-- تُحسب عند بناء الدفعة وتُخصم من نصيب المدرس إن كان feeBearer=TEACHER.
ALTER TABLE PayoutSettings ADD COLUMN payoutFees TEXT;
