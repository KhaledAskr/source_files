-- ============================================================================
-- v61 — جدول أكواد الوصول الفردية للمقررات المدفوعة (AccessCode)
-- ----------------------------------------------------------------------------
-- ماذا يفعل هذا الملف: ينشئ جدول AccessCode في قاعدة Supabase (Postgres)
-- بنفس الشكل الحرفي الذي يولده `prisma db push` من schema.postgres.prisma:
--   كود فردي KA-XXXX-XXXX-XXXX لكل طالب في مقرر مدفوع، تولّده الإدارة
--   (الأدمن/المالك) بمدة صلاحية بالأيام يضبطها الأدمن (1..3650).
--   الطالب يستبدل الكود مرة واحدة فيُفعَّل (activatedAt) وتُحسب نهاية
--   الصلاحية (expiresAt = لحظة التنشيط + durationDays). بعد الانتهاء يُقفل
--   محتوى المقرر حتى يفعّل كوداً جديداً (تمديد). الإيقاف اليدوي (revokedAt)
--   يقطع الوصول فوراً حتى لو كان الكود سارياً.
--
-- من يشغّله: المالك — من لوحة Supabase ← SQL Editor ← New query ← لصق وتشغيل.
-- آمن لإعادة التشغيل: كل الأوامر شرطية (IF NOT EXISTS / فحص قبل التنفيذ) فلا
-- يكسر شيئاً لو شُغّل مرتين، ولا يلمس أي جدول آخر إطلاقاً، ولا يحذف أو
-- يغير أي بيانات.
--
-- ملاحظة: النشر على Vercel ينشئ الجدول تلقائياً بإحدى طريقتين:
--   1) مزامنة البناء (vercel-build.sh → prisma db push) — لو نجحت فلا حاجة لهذا الملف.
--   2) العلاج الذاتي عند الإقلاع البارد (bootstrap.js — «v61 heal») — يشيّد
--      الجدول ذاتياً لو لم يوجد.
-- هذا الملف هو البديل اليدوي الثالث فقط (لو أردت إنشاءه بيدك من اللوحة).
-- ============================================================================

-- 1) الجدول (بلا قيود أولاً — تُضاف بعدها بأمان عند إعادة التشغيل)
CREATE TABLE IF NOT EXISTS "AccessCode" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "durationDays" INTEGER NOT NULL DEFAULT 30,
    "note" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "activatedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "AccessCode_pkey" PRIMARY KEY ("id")
);

-- 2) المفتاح الفريد للكود نفسه (لا يتكرر في القاعدة مهما كان العدد)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AccessCode_code_key') THEN
    ALTER TABLE "AccessCode" ADD CONSTRAINT "AccessCode_code_key" UNIQUE ("code");
  END IF;
END $$;

-- 3) المفاتيح الأجنبية: حذف الطالب أو المقرر يحذف أكواده معاً (Cascade)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AccessCode_studentId_fkey') THEN
    ALTER TABLE "AccessCode"
      ADD CONSTRAINT "AccessCode_studentId_fkey"
      FOREIGN KEY ("studentId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AccessCode_courseId_fkey') THEN
    ALTER TABLE "AccessCode"
      ADD CONSTRAINT "AccessCode_courseId_fkey"
      FOREIGN KEY ("courseId") REFERENCES "Course"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 4) الفهارس: بحث سريع عن أكواد طالب / مقرر
CREATE INDEX IF NOT EXISTS "AccessCode_studentId_idx" ON "AccessCode"("studentId");
CREATE INDEX IF NOT EXISTS "AccessCode_courseId_idx" ON "AccessCode"("courseId");
