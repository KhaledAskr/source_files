-- v123 — حقول الاتصال والهوية للطالب + إبطال جلسات التجديد + إعدادات حقول التسجيل
-- ===================================================================================
-- هذا الملف بديل يدوي لـ: npx prisma db push  (الذي يطبّق المخطط آليًا في entrypoint.sh).
-- جميع الأعمدة اختيارية بقيم افتراضية → آمنة للإضافة على قاعدة بيانات قائمة بلا فقدان بيانات.
-- ملاحظة: إذا كانت بعض الأعمدة موجودة فعلًا (مثلاً phone في بعض النشرات)، تجاهل خطأ
-- "duplicate column" — أو استخدم db push الذي يتولاها تلقائيًا.

-- User: رقم هاتف الطالب (Nullable — صفوف الأدمن/المعلم السابقة تبقى NULL)
ALTER TABLE User ADD COLUMN phone TEXT;

-- User: الرقم القومي للطالب (14 رقمًا، Nullable، فريد حين يُملأ)
-- SQLite: فهرس فريد على عمود Nullable يسمح بتعدّد NULL (سلوك SQLite الافتراضي).
ALTER TABLE User ADD COLUMN nationalId TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "User_nationalId_key" ON "User"("nationalId");

-- User: إصدار رمز التجديد لإبطال الجلسات بعد استعادة/تغيير كلمة المرور (v123)
ALTER TABLE User ADD COLUMN refreshTokenVersion INTEGER NOT NULL DEFAULT 0;

-- Settings: حقول التسجيل الإجبارية/الاختيارية (JSON نصي: {phone:true, nationalId:true})
ALTER TABLE Settings ADD COLUMN registrationFields TEXT;
