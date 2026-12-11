-- ============================================================================
-- SQL-v92 — أكثر من بنك أسئلة لنفس المقرر + حذف بنك/أسئلة من شاشة بنك الأسئلة
-- منصة أكاديمية المعرفة (ka-features-v461)
-- ============================================================================
-- طلب المالك (v92):
--   1) إمكانية حذف البنك من المنصة.
--   2) إمكانية حذف الأسئلة من داخل المنصة (مع إمكانية الاستعادة) — الملف
--      الأصلي على Google Drive لا تلمسه المنصة إطلاقاً؛ الحذف «حجب» بالمعرّف
--      المستقر للسؤال فيختفي من شاشة البنك ومن سحب أي اختبار جديد فوراً.
--   3) رابط البنك ظاهر في «شاشة بنك الأسئلة» حسب المقرر — للطالب المسجل
--      والأدمن والمعلم والمالك.
--   4) إضافة أكثر من بنك أسئلة لنفس المقرر (قائمة بنوك بمفتاح لكل بنك).
--
-- تغييران على البنية:
--   (أ) جدول بنك المقرر CourseBankSource:
--       - عمودان جديدان: key (مفتاح البنك داخل المقرر — المهاجر من v91
--         يأخذ 'main') و name (اسم عرض اختياري يظهر في شاشة البنك).
--       - الفريدية تنتقل من courseId وحدها إلى (courseId, key) ليقبل المقرر
--         أكثر من بنك.
--   (ب) جدول جديد CourseBankQuestionFlag: سجل لكل سؤال محذوف من داخل المنصة
--       (courseId + key البنك + questionId المعرّف المستقر + من حذفه).
--
-- متى تحتاج هذا الملف؟ غالباً لا تحتاجه:
--   - النشر على Vercel: مزامنة البناء (vercel-build.sh → prisma db push)
--     تطبّق التغييرين تلقائياً، والعلاج الذاتي عند الإقلاع (bootstrap.js
--     Step 1.99) يضمنهما حتى لو فشل الدفع بصمت.
-- يبقى الملف لمن يريد التطبيق اليدوي المباشر على قاعدة Supabase
-- (SQL Editor) أو لأي بيئة تُدار يدوياً — تطبيقه آمن للتكرار.
-- ============================================================================

-- (أ-1) العمودان الجديدان على CourseBankSource (الصفوف القائمة تأخذ 'main')
ALTER TABLE "CourseBankSource" ADD COLUMN IF NOT EXISTS "key" TEXT NOT NULL DEFAULT 'main';
ALTER TABLE "CourseBankSource" ADD COLUMN IF NOT EXISTS "name" TEXT;

-- احتياط: أي صف قديم بلا مفتاح يُثبَّت على 'main'
UPDATE "CourseBankSource" SET "key" = 'main' WHERE "key" IS NULL;

-- (أ-2) تبديل الفريدية: إسقاط فريدية courseId وحدها (أي فهرس فريد عمود واحد
--       على courseId) ثم إنشاء الفريدية المركّبة (courseId, key)
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT indexname FROM pg_indexes
    WHERE tablename = 'CourseBankSource'
      AND indexdef LIKE 'CREATE UNIQUE INDEX%'
      AND indexdef LIKE '%("courseId")%'
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I', r.indexname);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "CourseBankSource_courseId_key_key"
  ON "CourseBankSource"("courseId", "key");

-- (ب) جدول حجب الأسئلة المحذوفة من داخل المنصة
CREATE TABLE IF NOT EXISTS "CourseBankQuestionFlag" (
  "id"          TEXT NOT NULL,
  "courseId"    TEXT NOT NULL,
  "key"         TEXT NOT NULL DEFAULT 'main',
  "questionId"  TEXT NOT NULL,
  "deletedById" TEXT,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CourseBankQuestionFlag_pkey" PRIMARY KEY ("id")
);

-- القيود (آمنة للتكرار — تُضاف فقط إن لم تكن موجودة)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CourseBankQuestionFlag_courseId_fkey') THEN
    ALTER TABLE "CourseBankQuestionFlag"
      ADD CONSTRAINT "CourseBankQuestionFlag_courseId_fkey"
      FOREIGN KEY ("courseId") REFERENCES "Course"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "CourseBankQuestionFlag_courseId_key_questionId_key"
  ON "CourseBankQuestionFlag"("courseId", "key", "questionId");
CREATE INDEX IF NOT EXISTS "CourseBankQuestionFlag_courseId_idx"
  ON "CourseBankQuestionFlag"("courseId");

-- ============================================================================
-- تحقق سريع (اختياري):
--   SELECT column_name FROM information_schema.columns
--    WHERE table_name = 'CourseBankSource' AND column_name IN ('key','name');
--   SELECT indexname FROM pg_indexes WHERE tablename = 'CourseBankSource';
--   SELECT to_regclass('"CourseBankQuestionFlag"');  -- يجب أن يرجع الجدول
-- ============================================================================

-- ملاحظات سلوكية (بعد الترقية):
--   - البنك الحالي لكل مقرر يصبح تلقائياً البنك الأول بمفتاح 'main' — لا
--     يتغير رابطه ولا أسئلته ولا أي شيء آخر.
--   - «حذف بنك» من الشاشة يفصل الربط عن المنصة فقط؛ ملف Drive الأصلي يبقى
--     كما هو ويمكن إعادة ربطه في أي وقت.
--   - «حذف سؤال» يحجب المعرّف المستقر للسؤال (x+hash من محتواه) فيختفي من
--     الشاشة ومن السحب التلقائي عند فتح الاختبار فوراً — والاستعادة تزيل
--     الحجب فيعود السؤال حتى لو أعيد جلب الملف من Drive.
