#!/usr/bin/env bash
# ============================================================================
# تطبيق تحديث قاعدة البيانات — حزمة المحتوى v4.5/v4.6
# ============================================================================
# ماذا يفعل؟
#   v4.5: يُنشئ جدولين جديدين في قاعدة Supabase:
#     - CourseTeacher   (تدريس تعاوني: معلمون مشاركون للمقرر)
#     - CourseMaterial  (مواد المقرر: PDF/صور/عروض/فيديو + صلاحية التحميل)
#   v4.6 يضيف فوق ذلك (إضافي بحت):
#     - عمود lessonIds على CourseMaterial (ربط المادة بعدة دروس)
#     - جدول CourseMaterialBlob (رفع مضمّن للملفات الصغيرة بلا Cloudinary)
#   **إضافي بالكامل — لا يحذف ولا يعدّل أي بيانات أو جداول قائمة.**
#
# ملاحظة: لو سبق أن شُغّل db push ضد Supabase فبعضها موجود أصلاً —
#   السكربت سيقول "Database is already in sync" وينتهي بأمان.
#   من v4.6 أصبحت المزامنة تعمل تلقائياً أثناء بناء Vercel أيضاً —
#   هذا السكربت للتنفيذ اليدوي أو للتأكد قبل النشر.
#
# التشغيل (من جذر الحزمة):
#   bash scripts/apply-db-update.sh
# يتطلب: DATABASE_URL=رابط Supabase في البيئة أو في platform/server/.env
# ============================================================================
set -e

echo "▸ فحص DATABASE_URL..."
SCHEMA="platform/server/prisma/schema.postgres.prisma"

# اسمح بقراءة الرابط من platform/server/.env إن لم يكن في البيئة
if [ -z "$DATABASE_URL" ] && [ -f platform/server/.env ]; then
  export $(grep -E '^DATABASE_URL=' platform/server/.env | head -1)
fi

if [ -z "$DATABASE_URL" ]; then
  echo "✗ DATABASE_URL غير مضبوط — ضع رابط Supabase في متغيرات البيئة ثم أعد المحاولة" >&2
  exit 1
fi
case "$DATABASE_URL" in
  postgres://*|postgresql://*) : ;;
  *) echo "✗ الرابط ليس PostgreSQL — هذا السكربت لقاعدة Supabase/Neon. للتشغيل المحلي: npx prisma db push --schema platform/server/prisma/schema.prisma" >&2; exit 1 ;;
esac

echo "▸ مزامنة المخطط مع Supabase (إضافي آمن — بلا حذف)..."
# prisma db push للتغييرات الإضافية فقط لا يطلب أي تأكيد؛
# إن طُلب حذف (لا يجب أن يحدث مع هذه الحزمة) نرفض صراحةً بالخيار --accept-data-loss غير موجود هنا.
cd platform/server
npx prisma db push --schema prisma/schema.postgres.prisma --skip-generate
cd ../..

echo ""
echo "✓ تمت المزامنة — جدولا CourseTeacher وCourseMaterial جاهزان"
echo "  يمكنك الآن رفع بقية ملفات الحزمة إلى GitHub ← Vercel سينشر تلقائياً"
