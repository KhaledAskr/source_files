-- v123 — حقول الاتصال والهوية للطالب + إبطال جلسات التجديد + إعدادات حقول التسجيل (PostgreSQL)
-- ===================================================================================
-- هذا الملف بديل يدوي لـ: npx prisma db push  (الذي يطبّق المخطط آليًا في entrypoint.sh).
-- جميع الأعمدة اختيارية بقيم افتراضية → آمنة للإضافة على قاعدة بيانات قائمة بلا فقدان بيانات.
-- عبارات ADD COLUMN IF NOT EXISTS تجعلها آمنة للتشغيل المتكرر (idempotent).

-- User: رقم هاتف الطالب (Nullable — صفوف الأدمن/المعلم السابقة تبقى NULL)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "phone" TEXT;

-- User: الرقم القومي للطالب (14 رقمًا، Nullable، فريد حين يُملأ)
-- PostgreSQL: فهرس فريد جزئي يسمح بتعدّد NULL على عمود Nullable.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "nationalId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "User_nationalId_key" ON "User"("nationalId") WHERE "nationalId" IS NOT NULL;

-- User: إصدار رمز التجديد لإبطال الجلسات بعد استعادة/تغيير كلمة المرور (v123)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "refreshTokenVersion" INTEGER NOT NULL DEFAULT 0;

-- Settings: حقول التسجيل الإجبارية/الاختيارية (JSON نصي: {phone:true, nationalId:true})
ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "registrationFields" TEXT;
