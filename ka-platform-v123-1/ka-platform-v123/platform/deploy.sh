#!/bin/bash
# =====================================================================
# Knowledge Academy — Production Deployment Script for VPS Ubuntu 22.04
# Usage:  sudo bash deploy.sh
# Assumes: fresh Ubuntu 22.04 VPS, root access, domain pointed to server
# =====================================================================
set -e

# ---------- Config (EDIT THESE) ----------
DOMAIN="knowledge-academy.example.com"     # ← change to your domain
SERVER_DIR="/var/www/knowledge-academy"
DB_NAME="knowledge_academy"
DB_USER="ka_user"
DB_PASS="CHANGE_ME_STRONG_PASSWORD"        # ← change!
NODE_VERSION=20
# ----------------------------------------

echo "===================================================="
echo "  Knowledge Academy — Production Deployment"
echo "  Domain: $DOMAIN"
echo "  Server dir: $SERVER_DIR"
echo "===================================================="
echo ""

# Check root
if [ "$EUID" -ne 0 ]; then
  echo "✗ Please run as root: sudo bash deploy.sh"
  exit 1
fi

# ---------- 1. Install system packages ----------
echo "▶ [1/8] Installing system packages..."
apt update -y
apt install -y curl git build-essential nginx mysql-server ufw fail2ban certbot python3-certbot-nginx

# ---------- 2. Install Node.js via NodeSource ----------
echo "▶ [2/8] Installing Node.js $NODE_VERSION..."
if ! command -v node &> /dev/null; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_VERSION}.x" | bash -
  apt install -y nodejs
fi
node --version
npm --version

# ---------- 3. Install PM2 ----------
echo "▶ [3/8] Installing PM2..."
if ! command -v pm2 &> /dev/null; then
  npm install -g pm2
fi

# ---------- 4. Configure MySQL ----------
echo "▶ [4/8] Configuring MySQL..."
mysql -e "CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
mysql -e "CREATE USER IF NOT EXISTS '$DB_USER'@'localhost' IDENTIFIED BY '$DB_PASS';"
mysql -e "GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'localhost';"
mysql -e "FLUSH PRIVILEGES;"
echo "✓ MySQL database '$DB_NAME' + user '$DB_USER' created"

# ---------- 5. Deploy project files ----------
echo "▶ [5/8] Deploying project files..."
mkdir -p "$SERVER_DIR"
# This script assumes you have already uploaded the project (e.g. via scp/rsync)
# into $SERVER_DIR. If not, do it now before running this script.

if [ ! -d "$SERVER_DIR/server" ] || [ ! -d "$SERVER_DIR/client" ]; then
  echo "✗ Project files not found in $SERVER_DIR"
  echo "  Please upload the project first:"
  echo "    scp -r ./knowledge-academy root@SERVER_IP:$SERVER_DIR"
  exit 1
fi

cd "$SERVER_DIR"

# Install deps
echo "  Installing backend dependencies..."
cd "$SERVER_DIR/server"
npm install --omit=dev
npx prisma generate

cd "$SERVER_DIR/client"
echo "  Installing frontend dependencies..."
npm install --omit=dev

# ---------- 6. Configure .env for production ----------
echo "▶ [6/8] Configuring production .env..."

# Generate random JWT secrets
JWT_ACCESS_SECRET=$(openssl rand -hex 32)
JWT_REFRESH_SECRET=$(openssl rand -hex 32)

cat > "$SERVER_DIR/server/.env" <<EOF
DATABASE_URL="mysql://$DB_USER:$DB_PASS@localhost:3306/$DB_NAME"
JWT_ACCESS_SECRET="$JWT_ACCESS_SECRET"
JWT_REFRESH_SECRET="$JWT_REFRESH_SECRET"
JWT_ACCESS_EXPIRES="15m"
JWT_REFRESH_EXPIRES="7d"
PORT=4000
NODE_ENV="production"
ALLOWED_ORIGINS="https://$DOMAIN,http://$DOMAIN"
UPLOAD_DIR="uploads"
MAX_UPLOAD_MB=10
EOF

cat > "$SERVER_DIR/client/.env" <<EOF
VITE_API_URL="/api"
EOF

# ---------- 7. Build frontend + run migrations ----------
echo "▶ [7/8] Building frontend + running database migrations..."

cd "$SERVER_DIR/client"
npm run build

cd "$SERVER_DIR/server"
# Change Prisma datasource to MySQL for production
# (already done via DATABASE_URL in .env)
npx prisma db push --accept-data-loss
npm run seed
echo "✓ Database migrated + seeded"

# ---------- 8. PM2 + Nginx + SSL ----------
echo "▶ [8/8] Starting PM2 + configuring Nginx + SSL..."

cd "$SERVER_DIR"
pm2 delete knowledge-academy-api 2>/dev/null || true
pm2 start "node src/index.js" --name knowledge-academy-api --cwd "$SERVER_DIR/server"
pm2 save
pm2 startup systemd -u root --hp /root

# Nginx config
cat > /etc/nginx/sites-available/$DOMAIN <<EOF
server {
    listen 80;
    server_name $DOMAIN;

    # Frontend (React build)
    root $SERVER_DIR/client/dist;
    index index.html;

    # Upload static files
    location /uploads/ {
        alias $SERVER_DIR/server/uploads/;
        expires 30d;
        add_header Cache-Control "public, immutable";
    }

    # API proxy to backend
    location /api/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 30s;
        proxy_send_timeout 30s;
    }

    # SPA fallback (must be last)
    location / {
        try_files \$uri \$uri/ /index.html;
    }

    # Gzip
    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;
    gzip_min_length 1000;

    # Security headers
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    client_max_body_size 20M;
}

EOF

ln -sf /etc/nginx/sites-available/$DOMAIN /etc/nginx/sites-enabled/
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx
systemctl enable nginx

# Firewall
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable

# SSL via Let's Encrypt
echo ""
echo "Attempting SSL certificate via Let's Encrypt..."
certbot --nginx -d $DOMAIN --non-interactive --agree-tos --register-unsafely-without-email --redirect || \
  echo "⚠ SSL setup failed. Run manually: certbot --nginx -d $DOMAIN"

echo ""
echo "===================================================="
echo "  ✅ DEPLOYMENT COMPLETE!"
echo "===================================================="
echo ""
echo "  Frontend:  https://$DOMAIN"
echo "  API:       https://$DOMAIN/api"
echo "  Health:    https://$DOMAIN/api/health"
echo ""
echo "  Demo accounts (password):"
echo "    Admin:    admin / admin123"
echo "    Teacher:  teacher1 / pass1"
echo "    Student:  student1 / student1"
echo ""
echo "  Management:"
echo "    PM2 logs:        pm2 logs knowledge-academy-api"
echo "    PM2 restart:     pm2 restart knowledge-academy-api"
echo "    PM2 status:      pm2 status"
echo "    Nginx logs:      tail -f /var/log/nginx/access.log"
echo "    DB backup:       mysqldump -u $DB_USER -p $DB_NAME > backup.sql"
echo ""
echo "  ⚠ IMPORTANT: Change admin password after first login!"
echo ""
