#!/usr/bin/env bash
# Vercel install step — تثبيت تبعيات الخادم والواجهة
# ----------------------------------------------------
# الخادم: npm ci كامل (يشمل prisma CLI اللازم في مرحلة البناء).
# الواجهة: npm ci (يشمل vite لإنتاج حزمة الإنتاج).
set -e

echo "▸ Installing server dependencies (platform/server)"
npm --prefix platform/server ci --no-audit --no-fund \
  || npm --prefix platform/server install --no-audit --no-fund

echo "▸ Installing client dependencies (platform/client)"
npm --prefix platform/client ci --no-audit --no-fund \
  || npm --prefix platform/client install --no-audit --no-fund
