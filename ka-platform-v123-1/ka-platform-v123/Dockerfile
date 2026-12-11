# ============================================================
# ka-portal — حاوية واحدة للنظام كله (بوابة الخدمات + المنصة التعليمية)
# ============================================================
# Apache (PHP 8.3) يقدّم بوابة الخدمات على $PORT ويعمل كبروكسي عكسي:
#   /            → بوابة الخدمات (PHP: صفحة الهبوط + الأدوات + لوحات المالك)
#   /api, /uploads, /app → Express (منصة أكاديمية المعرفة: API + واجهة مبنية)
# Node 20 يشغّل الـ API على منفذ داخلي 4000.
# الملفات الدائمة (قاعدة البيانات، حساب المالك الموحد، الرفع) على قرص /data.
# ============================================================

# ---------- المرحلة 1: بناء واجهة المنصة التعليمية ----------
FROM node:20-bookworm-slim AS client-build
WORKDIR /build
COPY platform/client/package.json platform/client/package-lock.json ./
RUN npm ci
COPY platform/client/ ./
# قاعدة المسار: الواجهة تُقدَّم تحت /app خلف Apache في الإنتاج
ENV LMS_BASE_PATH=/app
RUN npm run build

# ---------- المرحلة 2: حاوية التشغيل ----------
FROM php:8.3-apache

# Node 20 + أدوات النظام (poppler لاستخراج نصوص PDF في فحص الاستلال)
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg libonig-dev poppler-utils \
 && curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
 && apt-get install -y --no-install-recommends nodejs \
 && docker-php-ext-install mbstring opcache \
 && a2enmod proxy proxy_http headers rewrite \
 && rm -rf /var/lib/apt/lists/*

# ---- خادم المنصة التعليمية (Express + Prisma) ----
WORKDIR /opt/lms/server
COPY platform/server/package.json platform/server/package-lock.json ./
# --include=dev: نحتاج prisma CLI لأمر db push عند الإقلاع
RUN npm ci --include=dev && npx prisma generate
COPY platform/server/ ./

# ---- واجهة المنصة المبنية ----
COPY --from=client-build /build/dist /opt/lms/client/dist

# ---- موقع بوابة الخدمات (DocumentRoot) ----
COPY *.php *.html router.php /var/www/html/
COPY research-tools/ /var/www/html/research-tools/

# نسخة أولية من بيانات البوابة (حساب bootstrap قبل التهيئة) تُنسَب للقرص عند أول إقلاع
RUN mkdir -p /opt/seed \
 && cp -a /var/www/html/research-tools/data /opt/seed/portal-data

# ---- إعدادات Apache وبيئة التشغيل ----
COPY deploy/ka-site.conf /etc/apache2/sites-available/000-default.conf
COPY deploy/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh \
 && echo 'ServerName localhost' > /etc/apache2/conf-available/servername.conf \
 && a2enconf servername

# مجلد بيانات البوابة كما يراه خادم Node (جسر المالك الموحد)
ENV PORTAL_DATA_DIR=/var/www/html/research-tools/data \
    CLIENT_DIST=/opt/lms/client/dist \
    LMS_BASE_PATH=/app \
    LMS_PUBLIC_URL=/app \
    API_PORT=4000

EXPOSE 10000
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
