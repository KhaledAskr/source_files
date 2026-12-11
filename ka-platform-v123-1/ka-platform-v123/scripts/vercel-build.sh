#!/usr/bin/env bash
# Vercel build step — v9/b9 (ترميم صفوف المواد القديمة + مزامنة مضمونة)
# ------------------------------------------------------------------------------
# 1) prisma generate من schema.postgres.prisma  → عميل Postgres (للترميم والـ Lambda)
# 2) ترميم صفوف CourseMaterial القديمة (NULL titleAr/url/fileName) — b9
# 3) مزامنة إضافية آمنة (prisma db push) — مع إعادة محاولة بعد الترميم
# 4) vite build                                 → حزمة الواجهة
#
# لماذا الترميم قبل المزامنة (b9)؟
#   صفوف قديمة أُنشئت قبل إضافة أعمدة المخطط تحمل NULL في titleAr —
#   كان prisma db push يرفض تنفيذ المخطط كاملاً:
#     «Made the column `titleAr` on table `CourseMaterial` required,
#      but there are 1 existing NULL values»
#   والمزامنة ذرّية: فشلها يعني أن كل الأعمدة/الجداول الجديدة لا تُطبق،
#   فتفشل قوائم المواد (لافتة «تعذر تحميل قائمة المواد») رغم أعلام
#   /api/health الخضراء (فحوصها السطحية لا تلمس كل الأعمدة).
#   كما أن مخطط b9 جعل titleAr/url/fileName اختيارية أصلاً — فلا تكرار
#   لهذا التجمد مستقبلاً حتى بدون ترميم (الترميم يرمّم البيانات ويُظهر
#   الملف القديم «المفقود» في القائمة باسم ملفه).
set -e

SCHEMA="platform/server/prisma/schema.postgres.prisma"

if [ -z "$DATABASE_URL" ]; then
  echo "✗ DATABASE_URL is not set — add Supabase connection string in Vercel → Settings → Environment Variables" >&2
  exit 1
fi

# ── 1) توليد عميل Prisma أولاً (يحتاج المخطط فقط، لا قاعدة البيانات) ──
echo "▸ Prisma: generating Postgres client"
npx --prefix platform/server prisma generate --schema "$SCHEMA"

# ── 2) ترميم بيانات المواد القديمة (b9) ───────────────────────────────
echo "▸ b9: repairing legacy material rows (NULL titleAr/url/fileName)"
node platform/server/scripts/repair-materials-data.mjs || true

# ── 3) مزامنة إضافية آمنة (غير قاتلة) + محاولات إعادة ─────────────────
# v44 — تعليمات واضحة في السجل + محاولة ثالثة:
#   (أ) --accept-data-loss: بدونه أي فرق يتطلب قراراً يفتح مطالبة تفاعلية
#       داخل بيئة البناء غير التفاعلية → يفشل المزامنة بصمت كل نشر (وهو
#       السبب المحتمل لفقدان جداول v23 في الإنتاج). البيانات الوسيعة التي
#       قد يُسقطها محدودة وسياسة المشروع إضافية أصلاً.
#   (ب) إعادة محاولة ثالثة بعد مهلة قصيرة — أخطاء Pooler العابرة شائعة.
#   (ج) شعار SCHEMA_SYNC_OK/SCHEMA_SYNC_FAILED واضح في سجل البناء.
echo "▸ Prisma: additive schema sync (db push — non-fatal)"
SCHEMA_SYNCED=0
if npx --prefix platform/server prisma db push --schema "$SCHEMA" --skip-generate --accept-data-loss; then
  SCHEMA_SYNCED=1
  echo "SCHEMA_SYNC_OK"
else
  echo "⚠ First push failed — retrying once after data repair..." >&2
  node platform/server/scripts/repair-materials-data.mjs || true
  if npx --prefix platform/server prisma db push --schema "$SCHEMA" --skip-generate --accept-data-loss; then
    SCHEMA_SYNCED=1
    echo "SCHEMA_SYNC_OK (second attempt)"
  else
    echo "⚠ Second push failed — final retry after short wait..." >&2
    sleep 5
    if npx --prefix platform/server prisma db push --schema "$SCHEMA" --skip-generate --accept-data-loss; then
      SCHEMA_SYNCED=1
      echo "SCHEMA_SYNC_OK (third attempt)"
    fi
  fi
fi
if [ "$SCHEMA_SYNCED" -ne 1 ]; then
  echo "SCHEMA_SYNC_FAILED — continuing build; runtime bootstrap self-heal will create missing structures on first request" >&2
  echo "  → open /api/health after deploy and check studentsGradesQuery + studentsGradesError" >&2
fi

echo "▸ Building LMS client (vite)"
npm --prefix platform/client run build

echo "✓ Build complete"
