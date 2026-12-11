-- ============================================================================
-- v56 — أعمدة اختبارات الدروس في كشف الدرجات + checkbox «يُحتسب في المجموع»
-- ----------------------------------------------------------------------------
-- ماذا يفعل هذا الملف: يضيف 3 أعمدة جديدة إلى جدول GradeColumn في قاعدة
-- Supabase (Postgres) بنفس الشكل الحرفي الذي يولده `prisma db push`
-- من schema.postgres.prisma:
--   testId          → ربط العمود باختبار درس (عمود تلقائي يُملأ من أفضل محاولة)
--   auto            → true = عمود اختبار درس (خلاياه للقراءة فقط)
--   includeInTotal  → checkbox «يُحتسب في المجموع النهائي» لكل عمود
--
-- من يشغّله: المالك — من لوحة Supabase ← SQL Editor ← New query ← لصق وتشغيل.
-- آمن لإعادة التشغيل: كل الأوامر شرطية (IF NOT EXISTS) فلا يكسر شيئاً لو
-- شُغّل مرتين، ولا يلمس أي جدول آخر إطلاقاً، ولا يحذف أو يغير أي بيانات.
--
-- ملاحظة: النشر على Vercel يزامن المخطط تلقائياً في خطوة البناء
-- (vercel-build.sh → prisma db push) — لو نجح النشر فلا حاجة لتشغيل هذا
-- الملف إطلاقاً. هذا الملف هو البديل اليدوي فقط لو فشلت مزامنة البناء
-- (ابحث في سجل البناء عن SCHEMA_SYNC_FAILED).
-- ============================================================================

-- 1) الأعمدة الجديدة على جدول أعمدة كشف الدرجات القائم
ALTER TABLE "GradeColumn" ADD COLUMN IF NOT EXISTS "testId" TEXT;
ALTER TABLE "GradeColumn" ADD COLUMN IF NOT EXISTS "auto" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "GradeColumn" ADD COLUMN IF NOT EXISTS "includeInTotal" BOOLEAN NOT NULL DEFAULT true;

-- 2) فهرس الربط بالاختبار (بحث سريع عن عمود اختبار معين)
CREATE INDEX IF NOT EXISTS "GradeColumn_testId_idx" ON "GradeColumn"("testId");

-- 3) المفتاح الأجنبي: حذف الاختبار يحذف عموده التلقائي معاً (Cascade)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'GradeColumn_testId_fkey'
    ) THEN
        ALTER TABLE "GradeColumn"
            ADD CONSTRAINT "GradeColumn_testId_fkey"
            FOREIGN KEY ("testId") REFERENCES "Test"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- ============================================================================
-- كيف تعمل الميزة بعد التشغيل (مع النسخة v56 من الكود):
--   - عند أول فتح لكل كشف درجات، يأخذ كل اختبار درس منشور عموداً تلقائياً
--     بعنوان الاختبار (maxScore افتراضي 10) — خلاياه تُملأ تلقائياً من أفضل
--     محاولة لكل طالب: النسبة × الدرجة النهائية للعمود ÷ 100.
--   - كل أعمدة اختبارات الدروس التلقائية تبدأ بـ includeInTotal = false
--     (خارج المجموع) — المعلم يفعّلها من checkbox رأس العمود أو مودال التعديل،
--     فلا تتغير مجموعات الكشوفات القائمة فجأة بعد الترقية.
--   - الأعمدة اليدوية القائمة كلها includeInTotal = true كما كانت تماماً.
--   - حذف اختبار الدرس يحذف عموده التلقائي تلقائياً (مع بقاء أعمدة الأنشطة
--     اليدوية كما هي دون أي تأثير).
-- ============================================================================
