#!/bin/bash
# ============================================================
# ka-portal entrypoint — إقلاع الحاوية على Render
# 1) تهيئة مجلدات العمل (بيانات البوابة + الرفع)
# 2) اختيار مخطط قاعدة البيانات حسب DATABASE_URL:
#      postgres://…  → Neon (Postgres)   | libsql://… → Turso
#      file:/فارغ    → SQLite محلية (تطوير/تجربة فقط)
# 3) رفّة حالة البوابة: استعادة الملفات من القاعدة الخارجية
# 4) تشغيل Express داخلياً + Apache على $PORT في المقدمة
# ============================================================
set -e

PORT="${PORT:-10000}"
API_PORT="${API_PORT:-4000}"
DATA_ROOT="${DATA_ROOT:-/data}"

echo "── ka-portal boot ─────────────────────────────"
echo "   Public port : $PORT"
echo "   API port    : $API_PORT"
echo "   Data root   : $DATA_ROOT (مؤقت على الخطة المجانية — الديمومة من القاعدة الخارجية)"

mkdir -p "$DATA_ROOT/portal" "$DATA_ROOT/lms/uploads" "$DATA_ROOT/lms/data"

# ---- 1) بيانات بوابة الخدمات (users.json, settings, bridge-secret, mailbox…) ----
PORTAL_LIVE="/var/www/html/research-tools/data"
PORTAL_SEED="/opt/seed/portal-data"
if [ ! -L "$PORTAL_LIVE" ]; then
  # أول إقلاع على مجلد فارغ → انسخ حالة bootstrap (حساب غير مهيأ)
  if [ -z "$(ls -A "$DATA_ROOT/portal" 2>/dev/null)" ] && [ -d "$PORTAL_SEED" ]; then
    cp -a "$PORTAL_SEED/." "$DATA_ROOT/portal/"
    echo "   ✓ portal data seeded to $DATA_ROOT/portal"
  fi
  rm -rf "$PORTAL_LIVE"
  ln -s "$DATA_ROOT/portal" "$PORTAL_LIVE"
  echo "   ✓ portal data → $DATA_ROOT/portal"
fi

# ---- 2) بيانات المنصة التعليمية (resets, outbox, uploads) ----
LMS_SERVER="/opt/lms/server"
if [ ! -L "$LMS_SERVER/data" ]; then
  rm -rf "$LMS_SERVER/data"
fi
ln -sfn "$DATA_ROOT/lms/data" "$LMS_SERVER/data"
if [ ! -L "$LMS_SERVER/uploads" ]; then
  rm -rf "$LMS_SERVER/uploads"
fi
ln -sfn "$DATA_ROOT/lms/uploads" "$LMS_SERVER/uploads"
echo "   ✓ LMS runtime data + uploads → $DATA_ROOT"

# ---- 2-ب) ملفات رفع البوابة (تحليل المستندات والـ OCR — مؤقتة بطبيعتها) ----
PORTAL_UPLOADS="/var/www/html/research-tools/uploads"
if [ ! -L "$PORTAL_UPLOADS" ]; then
  rm -rf "$PORTAL_UPLOADS"
fi
ln -sfn "$DATA_ROOT/portal-uploads" "$PORTAL_UPLOADS"
mkdir -p "$DATA_ROOT/portal-uploads"
echo "   ✓ portal uploads → $DATA_ROOT/portal-uploads"

# ---- 3) قاعدة البيانات: اختيار المخطط حسب نوع الرابط ----
cd "$LMS_SERVER"
case "$DATABASE_URL" in
  postgres://*|postgresql://*)
    echo "   DATABASE_URL : PostgreSQL (Neon) ← المخطط الدائم"
    echo "   → prisma generate (postgres client)…"
    npx prisma generate --schema prisma/schema.postgres.prisma
    echo "   → prisma db push (schema, non-destructive)…"
    npx prisma db push --schema prisma/schema.postgres.prisma --skip-generate
    ;;
  libsql://*)
    echo "   DATABASE_URL : Turso (libSQL) ← المخطط الدائم"
    echo "   → prisma generate (sqlite client + driverAdapters)…"
    npx prisma generate
    echo "   → turso-init (تطبيق المخطط عبر libsql client)…"
    node scripts/turso-init.js
    ;;
  file:*|"")
    export DATABASE_URL="${DATABASE_URL:-file:$DATA_ROOT/lms/ka-lms.db}"
    echo "   DATABASE_URL : $DATABASE_URL"
    echo "   ⚠ تحذير: SQLite محلية بلا قاعدة خارجية — البيانات تُفقد عند كل"
    echo "     إعادة نشر على الخطة المجانية. اضبط DATABASE_URL برابط Neon/Turso."
    echo "   → prisma db push (schema, non-destructive)…"
    npx prisma db push --skip-generate
    ;;
  *)
    echo "   ✗ DATABASE_URL غير مفهوم: ${DATABASE_URL:0:24}… — يجب أن يبدأ بـ postgres:// أو libsql:// أو file:"
    exit 1
    ;;
esac

echo "   → seed (baseline rows; unified-owner mode skips default owner)…"
node prisma/seed.js

# ---- 3-ب) رفّة حالة البوابة: استعادة الملفات من القاعدة الخارجية ----
# يعيد users.json/settings.json/resets/سر الجسر التي حفظها الإشعار الداخلي
# من PHP بعد كل تغيير — فيعمل النظام على الخطة المجانية بلا فقدان بيانات.
echo "   → portal state raft (restore from external DB)…"
node src/scripts/raft-cli.js || echo "   ⚠ raft skipped (non-fatal)"

# ---- 4) Apache بالمنفذ الديناميكي + إقلاع الخدمتين ----
sed -i "s/__PORT__/$PORT/g; s/__API__/$API_PORT/g" /etc/apache2/sites-available/000-default.conf
if grep -q "^Listen " /etc/apache2/ports.conf; then
  sed -i "s/^Listen .*/Listen $PORT/" /etc/apache2/ports.conf
else
  echo "Listen $PORT" > /etc/apache2/ports.conf
fi
echo "   → starting Express (internal :$API_PORT) and Apache (public :$PORT)"

PORT="$API_PORT" node src/index.js &
API_PID=$!
# لو مات الـ API لأي سبب → أغلق الحاوية ليُعاد تشغيلها من Render
( while kill -0 "$API_PID" 2>/dev/null; do sleep 5; done; echo "✗ API process died — restarting container"; kill 1 ) &
WATCHDOG_PID=$!

cleanup() { kill "$API_PID" "$WATCHDOG_PID" 2>/dev/null || true; }
trap cleanup TERM INT

exec apache2-foreground
