#!/bin/bash
# =====================================================================
# Knowledge Academy — Linux/Ubuntu Setup Script
# Usage:  bash setup.sh   (or:  chmod +x setup.sh && ./setup.sh)
# Tested on: Ubuntu 22.04 / 24.04
# =====================================================================
set -e

cd "$(dirname "$0")"

# Colors
GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo ""
echo "===================================================="
echo "  Knowledge Academy — Ubuntu Setup"
echo "===================================================="
echo ""

# ---------- 1. Check Node.js ----------
echo -e "${CYAN}▶ [1/6] Checking Node.js...${NC}"
if ! command -v node &> /dev/null; then
    echo -e "${YELLOW}  Node.js not found. Installing Node.js 20.x...${NC}"
    if ! command -v curl &> /dev/null; then
        sudo apt update -y && sudo apt install -y curl
    fi
    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
    sudo apt install -y nodejs
fi

NODE_VERSION=$(node --version)
NPM_VERSION=$(npm --version)
echo -e "${GREEN}  ✓ Node.js: $NODE_VERSION${NC}"
echo -e "${GREEN}  ✓ npm:     $NPM_VERSION${NC}"

# Check Node version >= 18
NODE_MAJOR=$(echo $NODE_VERSION | sed 's/v//' | cut -d. -f1)
if [ "$NODE_MAJOR" -lt 18 ]; then
    echo -e "${RED}  ✗ Node.js 18+ required. You have $NODE_VERSION${NC}"
    echo -e "  Please upgrade: https://nodejs.org/"
    exit 1
fi

# ---------- 2. Install system build tools ----------
echo ""
echo -e "${CYAN}▶ [2/6] Checking build tools...${NC}"
if ! dpkg -l | grep -q "build-essential"; then
    echo -e "${YELLOW}  Installing build-essential...${NC}"
    sudo apt update -y
    sudo apt install -y build-essential python3
else
    echo -e "${GREEN}  ✓ build-essential already installed${NC}"
fi

# ---------- 3. Install root dependencies ----------
echo ""
echo -e "${CYAN}▶ [3/6] Installing root dependencies...${NC}"
npm install
echo -e "${GREEN}  ✓ Root dependencies installed${NC}"

# ---------- 4. Install client dependencies ----------
echo ""
echo -e "${CYAN}▶ [4/6] Installing client dependencies...${NC}"
cd client
npm install
cd ..
echo -e "${GREEN}  ✓ Client dependencies installed${NC}"

# ---------- 5. Install server dependencies + Prisma ----------
echo ""
echo -e "${CYAN}▶ [5/6] Installing server dependencies + Prisma...${NC}"
cd server
npm install
npx prisma generate
cd ..
echo -e "${GREEN}  ✓ Server dependencies installed${NC}"

# ---------- 6. Create .env files + database ----------
echo ""
echo -e "${CYAN}▶ [6/6] Setting up environment and database...${NC}"

# Server .env (only if missing)
if [ ! -f server/.env ]; then
    JWT_ACCESS_SECRET=$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | xxd -p)
    JWT_REFRESH_SECRET=$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | xxd -p)

    cat > server/.env <<EOF
# Server environment (development)
DATABASE_URL="file:./dev.db"
JWT_ACCESS_SECRET="$JWT_ACCESS_SECRET"
JWT_REFRESH_SECRET="$JWT_REFRESH_SECRET"
JWT_ACCESS_EXPIRES="15m"
JWT_REFRESH_EXPIRES="7d"
PORT=4000
NODE_ENV="development"
ALLOWED_ORIGINS="http://localhost:5173,http://127.0.0.1:5173"
UPLOAD_DIR="uploads"
MAX_UPLOAD_MB=10
EOF
    echo -e "${GREEN}  ✓ Created server/.env${NC}"
else
    echo -e "${YELLOW}  ℹ server/.env already exists (kept as-is)${NC}"
fi

# Client .env (only if missing)
if [ ! -f client/.env ]; then
    cat > client/.env <<EOF
# Client environment (development)
VITE_API_URL=http://localhost:4000/api
EOF
    echo -e "${GREEN}  ✓ Created client/.env${NC}"
else
    echo -e "${YELLOW}  ℹ client/.env already exists (kept as-is)${NC}"
fi

# Create database
cd server
npx prisma db push
cd ..
echo -e "${GREEN}  ✓ SQLite database created (server/prisma/dev.db)${NC}"

# ---------- Done ----------
echo ""
echo "===================================================="
echo -e "${GREEN}  ✅ SETUP COMPLETE!${NC}"
echo "===================================================="
echo ""
echo "  To start the platform:"
echo -e "    ${CYAN}./run.sh${NC}        (or: bash run.sh)"
echo ""
echo "  To stop the platform:"
echo -e "    ${CYAN}./stop.sh${NC}       (or: bash stop.sh)"
echo ""
echo "  URLs:"
echo "    Client:  http://localhost:5173"
echo "    Server:  http://localhost:4000"
echo ""
