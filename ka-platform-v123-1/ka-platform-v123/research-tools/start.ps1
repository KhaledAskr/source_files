# ============================================================
#  Scientific Plagiarism Checker - PowerShell Launcher
#  - يفتح خادم PHP تلقائياً
#  - يفتح المتصفح على http://localhost:8000
# ============================================================

$ErrorActionPreference = "Continue"
Set-Location -Path $PSScriptRoot

Clear-Host
Write-Host ""
Write-Host "  ============================================================" -ForegroundColor Green
Write-Host "   Scientific Plagiarism Checker - Local Server" -ForegroundColor Green
Write-Host "  ============================================================" -ForegroundColor Green
Write-Host ""
Write-Host "  Server URL: http://localhost:8000/" -ForegroundColor Cyan
Write-Host "  Folder:     $PSScriptRoot" -ForegroundColor Gray
Write-Host "  Login:      owner (initial password in includes/config.php bootstrap_owner)" -ForegroundColor Yellow
Write-Host ""
Write-Host "  اضغط Ctrl+C لإيقاف الخادم" -ForegroundColor Yellow
Write-Host "  Press Ctrl+C to stop the server" -ForegroundColor Yellow
Write-Host ""
Write-Host "  ============================================================" -ForegroundColor Green
Write-Host ""

# التحقق من وجود PHP
$phpCmd = Get-Command php -ErrorAction SilentlyContinue
if (-not $phpCmd) {
    Write-Host "  [ERROR] PHP not found in PATH!" -ForegroundColor Red
    Write-Host ""
    Write-Host "  Please install PHP 8.1+ from https://windows.php.net/download/" -ForegroundColor Yellow
    Write-Host "  Or use XAMPP from https://www.apachefriends.org/" -ForegroundColor Yellow
    Write-Host ""
    Read-Host "  Press Enter to exit"
    exit 1
}

# تشغيل الإعداد في أول مرة
if (-not (Test-Path "data\users.json")) {
    Write-Host "  [Setup] First run - creating users.json..." -ForegroundColor Yellow
    php setup.php
    Write-Host ""
}

# فتح المتصفح بعد 2 ثانية
Start-Job -ScriptBlock {
    Start-Sleep -Seconds 2
    Start-Process "http://localhost:8000/"
} | Out-Null

# تشغيل خادم PHP
Write-Host "  [Server] Starting..." -ForegroundColor Cyan
Write-Host ""
php -d max_execution_time=300 -d memory_limit=256M -S localhost:8000 -t .

Write-Host ""
Write-Host "  [Server] Stopped." -ForegroundColor Red
Read-Host "  Press Enter to exit"
