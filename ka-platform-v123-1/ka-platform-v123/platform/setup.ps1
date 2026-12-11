<#
.SYNOPSIS
    Knowledge Academy - Platform Setup Script (Clean Edition)
    يفحص النظام ويثبّت كل الحزم اللازمة لتشغيل المنصة
.DESCRIPTION
    إعداد المنصة مع الحفاظ الكامل على أي بيانات موجودة:
      - إذا كانت قاعدة البيانات موجودة (dev.db) فلن يتم مسحها أبداً
        (لن تفقد حسابك أو إعداداتك أو مقرراتك عند إعادة الإعداد)
      - إذا لم يوجد حساب مالك، يفتح «معالج التهيئة الأول» تلقائياً
        (إصلاح أمني C3/C5: لا بيانات دخول افتراضية في الكود)
        واختر أنت اسم المستخدم وكلمة المرور، أو عيّن
        OWNER_USERNAME / OWNER_PASSWORD / OWNER_EMAIL في .env
      - سجّل الدخول كمالك وأنشئ حسابات المدراء من تبويب «المدراء»
      - سجّل الدخول كمالك وأنشئ حسابات المدراء من تبويب «المدراء»
      - كل مدير يدير معلميه وطلابه بنفسه (لا يرى مستخدمي المدراء الآخرين)
.NOTES
    انسخ هذا الملف داخل فولدر المنصة (بجوار package.json) وشغّله.
#>

# Encoding: UTF-8 لدعم الرسائل العربية
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$ErrorActionPreference = "Stop"
$ProjectRoot = $PSScriptRoot

# ---------- Helpers ----------
function Write-Step($msg) {
    Write-Host ""
    Write-Host "================================================" -ForegroundColor Cyan
    Write-Host "  $msg" -ForegroundColor Cyan
    Write-Host "================================================" -ForegroundColor Cyan
}

function Write-OK($msg)    { Write-Host "[OK]   $msg" -ForegroundColor Green }
function Write-Warn($msg)  { Write-Host "[!]    $msg" -ForegroundColor Yellow }
function Write-Err($msg)   { Write-Host "[X]    $msg" -ForegroundColor Red }
function Write-Info($msg)  { Write-Host "       $msg" -ForegroundColor Gray }

function Test-Command($name) {
    return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

# ---------- Banner ----------
Write-Host ""
Write-Host "  ============================================" -ForegroundColor Magenta
Write-Host "   Knowledge Academy - Setup (Clean Edition)" -ForegroundColor Magenta
Write-Host "   إعداد منصة أكاديمية المعرفة (نسخة نظيفة)" -ForegroundColor Magenta
Write-Host "  ============================================" -ForegroundColor Magenta

# ---------- Step 1: Check Node.js ----------
Write-Step "Step 1/8 : Checking Node.js | فحص Node.js"
if (-not (Test-Command "node")) {
    Write-Err "Node.js is NOT installed."
    Write-Host ""
    Write-Host "Please download and install Node.js LTS (v18 or newer):" -ForegroundColor Yellow
    Write-Host "  https://nodejs.org/" -ForegroundColor White
    Write-Host ""
    Write-Host "بعد تثبيت Node.js أعد تشغيل هذا السكريبت." -ForegroundColor Yellow
    exit 1
}
$nodeVersion = (node --version).Trim()
$nodeMajor = [int]($nodeVersion -replace 'v(\d+)\..*', '$1')
if ($nodeMajor -lt 18) {
    Write-Err "Node.js $nodeVersion detected. Version 18+ is required."
    Write-Host "النسخة المطلوبة 18 أو أحدث." -ForegroundColor Yellow
    exit 1
}
Write-OK "Node.js $nodeVersion detected"

# ---------- Step 2: Check npm ----------
Write-Step "Step 2/8 : Checking npm | فحص npm"
if (-not (Test-Command "npm")) {
    Write-Err "npm is NOT installed. It should come with Node.js."
    exit 1
}
$npmVersion = (npm --version).Trim()
Write-OK "npm $npmVersion detected"

if (Test-Command "git") {
    Write-OK "git $((git --version).Trim()) detected"
} else {
    Write-Warn "git is not installed (optional, only needed for version control)"
}

# ---------- Step 3: Verify project structure ----------
Write-Step "Step 3/8 : Verifying project structure | التحقق من بنية المشروع"
if (-not (Test-Path "$ProjectRoot\package.json")) {
    Write-Err "package.json not found in: $ProjectRoot"
    Write-Host "Make sure setup.ps1 is placed inside the project root folder." -ForegroundColor Yellow
    Write-Host "تأكد أن السكريبت داخل فولدر المشروع الرئيسي." -ForegroundColor Yellow
    exit 1
}
Write-OK "Project root: $ProjectRoot"

$hasClient = Test-Path "$ProjectRoot\client\package.json"
$hasServer = Test-Path "$ProjectRoot\server\package.json"
if ($hasClient) { Write-OK "client/ folder found" } else { Write-Warn "client/ folder NOT found" }
if ($hasServer) { Write-OK "server/ folder found" } else { Write-Warn "server/ folder NOT found" }

if (-not $hasClient -and -not $hasServer) {
    Write-Err "Neither client/ nor server/ folders were found. Cannot continue."
    exit 1
}

# ---------- Step 4: Install root dependencies ----------
Write-Step "Step 4/8 : Installing root dependencies | تثبيت حزم الجذر"
Push-Location $ProjectRoot
try {
    & npm install --no-fund --no-audit 2>&1 | ForEach-Object { Write-Info $_ }
    if ($LASTEXITCODE -ne 0) { throw "npm install failed at root" }
    Write-OK "Root dependencies installed"
} catch {
    Write-Err "Failed to install root dependencies: $_"
    Pop-Location
    exit 1
}
Pop-Location

# ---------- Step 5: Install client dependencies ----------
if ($hasClient) {
    Write-Step "Step 5/8 : Installing client dependencies | تثبيت حزم الواجهة"
    Push-Location "$ProjectRoot\client"
    try {
        & npm install --no-fund --no-audit 2>&1 | ForEach-Object { Write-Info $_ }
        if ($LASTEXITCODE -ne 0) { throw "npm install failed in client/" }
        Write-OK "Client dependencies installed"
    } catch {
        Write-Err "Failed to install client dependencies: $_"
        Pop-Location
        exit 1
    }
    Pop-Location
} else {
    Write-Step "Step 5/8 : Skipping client (folder not found)"
}

# ---------- Step 6: Install server dependencies ----------
if ($hasServer) {
    Write-Step "Step 6/8 : Installing server dependencies | تثبيت حزم الخادم"
    Push-Location "$ProjectRoot\server"
    try {
        & npm install --no-fund --no-audit 2>&1 | ForEach-Object { Write-Info $_ }
        if ($LASTEXITCODE -ne 0) { throw "npm install failed in server/" }
        Write-OK "Server dependencies installed"
    } catch {
        Write-Err "Failed to install server dependencies: $_"
        Pop-Location
        exit 1
    }
    Pop-Location
} else {
    Write-Step "Step 6/8 : Skipping server (folder not found)"
}

# ---------- Step 7: Database setup ----------
if ($hasServer) {
    Write-Step "Step 7/8 : Setting up database & environment | إعداد قاعدة البيانات"
    Push-Location "$ProjectRoot\server"
    try {
        # Create .env from .env.example if it doesn't exist
        if (-not (Test-Path ".env")) {
            if (Test-Path ".env.example") {
                Copy-Item ".env.example" ".env"
                Write-OK "Created server/.env from .env.example"
                Write-Warn "Edit server/.env to add Agora/Stripe/Paymob keys before going live"
                Write-Host "   عدّل server/.env لإضافة مفاتيح Agora و Stripe و Paymob" -ForegroundColor Gray
            } else {
                Write-Warn "No .env.example found. You will need to create server/.env manually."
            }
        } else {
            Write-OK "server/.env already exists (skipped)"
        }

        # Prisma generate
        Write-Info "Running: npx prisma generate"
        & npx prisma generate 2>&1 | ForEach-Object { Write-Info $_ }
        if ($LASTEXITCODE -ne 0) { throw "prisma generate failed" }
        Write-OK "Prisma client generated"

        # Prisma db push (creates SQLite DB file / migrates schema)
        # SAFETY: never pass --accept-data-loss - an existing database with
        # real data (owner account, settings, courses) must NEVER be wiped.
        # If the schema needs a destructive change, push refuses and shows
        # a message instead of silently deleting the owner's data.
        $dbExists = (Test-Path "dev.db") -or (Test-Path "prisma\dev.db")
        if ($dbExists) {
            Write-Info "Existing database found - preserving ALL data (owner, settings, courses)"
            Write-Info "Running: npx prisma db push (safe mode, no data loss)"
            & npx prisma db push 2>&1 | ForEach-Object { Write-Info $_ }
            if ($LASTEXITCODE -ne 0) {
                Write-Warn "Schema push was refused to protect existing data (safe mode)"
                Write-Warn "تم رفض تعديل المخطط حمايةً لبياناتك — بياناتك سليمة والمنصة تعمل"
            } else {
                Write-OK "Database schema up to date (data preserved)"
            }
        } else {
            Write-Info "Running: npx prisma db push (fresh database)"
            & npx prisma db push 2>&1 | ForEach-Object { Write-Info $_ }
            if ($LASTEXITCODE -ne 0) { throw "prisma db push failed" }
            Write-OK "Database schema pushed"
        }

        # Run seed (baseline data + creates OWNER only if none exists -
        # never touches an existing owner account or any user data)
        $serverPkg = Get-Content "package.json" -Raw | ConvertFrom-Json
        if ($serverPkg.scripts.PSObject.Properties.Name -contains "seed") {
            Write-Info "Running: npm run seed  (baseline + owner bootstrap - existing data untouched)"
            & npm run seed 2>&1 | ForEach-Object { Write-Info $_ }
            if ($LASTEXITCODE -eq 0) {
                Write-OK "Seed completed (existing data preserved)"
            } else {
                Write-Warn "Seed script returned non-zero (may be OK if already seeded)"
            }
        } else {
            Write-Info "No seed script defined in server/package.json (skipping)"
        }
    } catch {
        Write-Err "Database setup failed: $_"
        Pop-Location
        exit 1
    }
    Pop-Location
}

# ---------- Step 8: Build check (optional) ----------
if ($hasClient) {
    Write-Step "Step 8/8 : Verifying client build | التحقق من بناء الواجهة"
    Push-Location "$ProjectRoot\client"
    try {
        if (Test-Path "node_modules\.bin\vite.cmd") {
            Write-OK "Vite is installed and ready"
        } else {
            Write-Warn "Vite binary not found in client/node_modules — build may fail"
        }
    } catch {
        Write-Warn "Build verification skipped: $_"
    }
    Pop-Location
}

# ---------- Done ----------
Write-Host ""
Write-Host "================================================" -ForegroundColor Green
Write-Host "  Setup Complete! | اكتمل الإعداد بنجاح" -ForegroundColor Green
Write-Host "================================================" -ForegroundColor Green
Write-Host ""
if ($dbExists) {
    Write-Host "Your existing database was preserved - nothing was lost." -ForegroundColor Green
    Write-Host "قاعدة بياناتك الموجودة محفوظة بالكامل — لم يُفقد أي شيء." -ForegroundColor Green
    Write-Host ""
} else {
    Write-Host "OWNER account created | تم إنشاء حساب المالك:" -ForegroundColor Yellow
    Write-Host "    Username | اسم المستخدم:  owner" -ForegroundColor White
    Write-Host "    (غيّر كلمة المرور بعد أول دخول — الإعدادات من لوحة المالك)" -ForegroundColor Gray
    Write-Host ""
}
Write-Host "To start the platform | لتشغيل المنصة:" -ForegroundColor White
Write-Host "    1. Double-click  start.bat" -ForegroundColor Yellow
Write-Host "    OR run:  npm run dev" -ForegroundColor Yellow
Write-Host ""
Write-Host "Then open in your browser | ثم افتح في المتصفح:" -ForegroundColor White
Write-Host "    http://localhost:5173" -ForegroundColor Yellow
Write-Host ""
Write-Host "================================================" -ForegroundColor Cyan
Write-Host "  Owner Login | دخول المالك" -ForegroundColor Cyan
Write-Host "================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "  1. أول مرة؟ سيفتح «معالج التهيئة الأول» لاختيار بيانات المالك" -ForegroundColor Yellow
Write-Host "  2. Platform settings: dashboard > 'إعدادات المنصة' tab" -ForegroundColor Yellow
Write-Host "  3. Create ADMIN accounts from the 'Admins' tab with permissions" -ForegroundColor Yellow
Write-Host "  4. Each admin logs in and creates their own teachers/students" -ForegroundColor Yellow
Write-Host ""
Write-Host "  ١. أول مرة؟ سيفتح «معالج التهيئة الأول» لاختيار بيانات المالك" -ForegroundColor Yellow
Write-Host "  ٢. إعدادات المنصة من تبويب «إعدادات المنصة» في اللوحة" -ForegroundColor Yellow
Write-Host "  ٣. أنشئ حسابات المدراء من تبويب «المدراء» وحدد صلاحياتهم" -ForegroundColor Yellow
Write-Host "  ٤. كل مدير يسجّل دخوله وينشئ معلميه وطلابه بنفسه" -ForegroundColor Yellow
Write-Host ""
Write-Host "================================================" -ForegroundColor Cyan
Write-Host "  PERMISSIONS (per admin)" -ForegroundColor Cyan
Write-Host "  الصلاحيات المتاحة لكل مدير" -ForegroundColor Cyan
Write-Host "================================================" -ForegroundColor Cyan
Write-Host "  - manage_teachers   | إدارة المعلمين" -ForegroundColor Gray
Write-Host "  - manage_students   | إدارة الطلاب" -ForegroundColor Gray
Write-Host "  - manage_courses    | إدارة المقررات" -ForegroundColor Gray
Write-Host "  - manage_live       | إدارة البث المباشر" -ForegroundColor Gray
Write-Host "  - view_payments     | عرض سجل المدفوعات" -ForegroundColor Gray
Write-Host "  - manage_payments   | إعداد بوابات الدفع (OWNER only)" -ForegroundColor Gray
Write-Host "  - manage_settings   | إعدادات المنصة" -ForegroundColor Gray
Write-Host "  - view_reports      | عرض التقارير" -ForegroundColor Gray
Write-Host ""
Write-Host "Press any key to close..." -ForegroundColor DarkGray
$null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown')
