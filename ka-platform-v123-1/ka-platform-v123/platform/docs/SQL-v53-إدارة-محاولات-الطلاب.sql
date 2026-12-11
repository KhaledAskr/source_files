-- ============================================================================
-- v53 — إدارة محاولات الطلاب: جدول المنح الإضافية (زيادة المحاولات لطالب أو أكثر)
-- ----------------------------------------------------------------------------
-- ماذا يفعل هذا الملف: ينشئ جدول AttemptGrant في قاعدة Supabase (Postgres)
-- بنفس الشكل الحرفي الذي يولده `prisma db push` من schema.postgres.prisma.
--
-- من يشغّله: المالك — من لوحة Supabase ← SQL Editor ← New query ← لصق وتشغيل.
-- آمن لإعادة التشغيل: كل الأوامر شرطية (IF NOT EXISTS) فلا يكسر شيئاً لو
-- شُغّل مرتين، ولا يلمس أي جدول آخر إطلاقاً.
--
-- ملاحظة: بدائل مقبولة بنفس النتيجة —
--   أ) من جهاز فيه المستودع: cd platform/server && npx prisma db push
--      (بعد ضبط DATABASE_URL برابط Supabase) — ينشئ الجدول تلقائياً.
--   ب) على Vercel: سكربت النشر يرفع المخطط تلقائياً عند توفر DATABASE_URL.
-- لو شُغّل هذا الملف فلا حاجة لأي من البديلين.
-- ============================================================================

-- 1) الجدول
CREATE TABLE IF NOT EXISTS "AttemptGrant" (
    "id" TEXT NOT NULL,
    "testId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "extraAttempts" INTEGER NOT NULL DEFAULT 1,
    "reason" TEXT,
    "grantedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AttemptGrant_pkey" PRIMARY KEY ("id")
);

-- 2) الفهارس (بحث سريع بالاختبار وبالطالب)
CREATE INDEX IF NOT EXISTS "AttemptGrant_testId_idx" ON "AttemptGrant"("testId");
CREATE INDEX IF NOT EXISTS "AttemptGrant_studentId_idx" ON "AttemptGrant"("studentId");

-- 3) المفاتيح الأجنبية (حذف الاختبار أو الطالب يحذف منحه تلقائياً — Cascade)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'AttemptGrant_testId_fkey'
    ) THEN
        ALTER TABLE "AttemptGrant"
            ADD CONSTRAINT "AttemptGrant_testId_fkey"
            FOREIGN KEY ("testId") REFERENCES "Test"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'AttemptGrant_studentId_fkey'
    ) THEN
        ALTER TABLE "AttemptGrant"
            ADD CONSTRAINT "AttemptGrant_studentId_fkey"
            FOREIGN KEY ("studentId") REFERENCES "User"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- ============================================================================
-- كيف تعمل الميزة بعد التشغيل:
--   - سقف المحاولات الفعلي لكل طالب = إعداد «عدد المحاولات» في الاختبار
--     + مجموع المحاولات الإضافية الممنوحة له (من شاشة نتائج الطلاب).
--   - الإعداد 0 (غير محدود) يبقى غير محدود كما هو.
--   - المنح تُدار من: لوحة المعلم ← نتائج الاختبار ← قسم «المحاولات الإضافية»
--     (منح طالب محدد +N محاولة بسبب اختياري — وإلغاء أي منحة بنقرة).
-- ============================================================================
