@echo off
REM ============================================================
REM  Knowledge Academy - Setup Launcher
REM  This batch file is ENGLISH-ONLY to avoid encoding issues.
REM  Arabic instructions are shown by the PowerShell script.
REM ============================================================

REM Switch to UTF-8 code page (best effort)
chcp 65001 >nul 2>&1

REM Go to script folder
cd /d "%~dp0"

echo.
echo  ============================================================
echo   Knowledge Academy - Setup Launcher
echo  ============================================================
echo.
echo  Starting setup. Please wait...
echo  (Arabic instructions will appear in the PowerShell window)
echo.

REM Run PowerShell script with execution policy bypass
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1"

REM If PowerShell failed to start, show a helpful message
if %ERRORLEVEL% neq 0 (
    echo.
    echo  [ERROR] Setup failed with exit code %ERRORLEVEL%
    echo.
    echo  Common causes:
    echo    1. PowerShell is not installed or not in PATH
    echo    2. setup.ps1 file is missing or corrupted
    echo    3. Antivirus blocked the script
    echo.
    echo  Try running this in PowerShell manually:
    echo    powershell -ExecutionPolicy Bypass -File setup.ps1
    echo.
)

echo.
echo  ============================================================
echo   Setup finished. Press any key to close this window.
echo  ============================================================
pause >nul
