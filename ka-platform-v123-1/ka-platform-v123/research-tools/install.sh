#!/bin/bash
# Quick install script - installs PHP and Composer dependencies
# Compatible with Ubuntu/Debian

set -e

echo "=== Scientific Plagiarism Checker - Quick Install ==="

# Check if running on Debian/Ubuntu
if ! command -v apt-get &> /dev/null; then
    echo "This script supports Debian/Ubuntu only. For other systems:"
    echo "  - Install PHP 8.1+ with extensions: curl, json, mbstring, zip, xml"
    echo "  - Install poppler-utils (for pdftotext)"
    echo "  - Run: composer install && php setup.php"
    exit 1
fi

# Check for sudo
SUDO=""
if [ "$EUID" -ne 0 ]; then
    SUDO="sudo"
fi

echo "1. Installing PHP and extensions..."
$SUDO apt-get update -qq
$SUDO apt-get install -y -qq \
    php8.2-cli php8.2-curl php8.2-mbstring php8.2-zip php8.2-xml \
    php8.2-fpm \
    poppler-utils \
    unzip

echo "2. Installing Composer dependencies (optional, for better PDF/Word parsing)..."
if ! command -v composer &> /dev/null; then
    echo "   Composer not found. Installing locally..."
    EXPECTED_SIG="$(php -r 'copy("https://composer.github.io/installer.sig", "php://stdout");')"
    php -r "copy('https://getcomposer.org/installer', 'composer-setup.php');"
    ACTUAL_SIG="$(php -r "echo hash_file('sha384', 'composer-setup.php');")"
    if [ "$EXPECTED_SIG" != "$ACTUAL_SIG" ]; then
        echo "   ERROR: Composer installer signature mismatch"
        rm composer-setup.php
        exit 1
    fi
    php composer-setup.php --install-dir=/usr/local/bin --filename=composer
    rm composer-setup.php
fi

composer install --no-dev --optimize-autoloader 2>/dev/null || {
    echo "   Composer install failed. You can still use the system without it (with reduced PDF/Word parsing)."
}

echo "3. Running setup..."
php setup.php

echo ""
echo "=== Installation complete! ==="
echo ""
echo "To start the development server:"
echo "  php -S localhost:8000 -t ."
echo ""
echo "Then open: http://localhost:8000/"
echo ""
echo "Default credentials:"
echo "  admin / admin123"
echo "  reviewer / reviewer123"
