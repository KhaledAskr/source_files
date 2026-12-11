@echo off
title Scientific Plagiarism Checker - Local Server
color 0A

REM ============================================================
REM  Scientific Plagiarism Checker - Simple Launcher
REM  Double-click to run. Opens browser automatically.
REM ============================================================

cd /d "%~dp0"

echo.
echo  ============================================================
echo   Scientific Plagiarism Checker
echo  ============================================================
echo.
echo  Server URL : http://localhost:8000/
echo  Login      : owner (see includes/config.php 'bootstrap_owner' for the initial password)
echo.
echo  Press Ctrl+C to stop the server.
echo  ============================================================
echo.

REM Check if PHP is in PATH
where php >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo.
    echo  [ERROR] PHP not found in PATH!
    echo  Install PHP 8.1+ from https://windows.php.net/download/
    echo.
    pause
    exit /b 1
)

REM Run setup on first launch
if not exist "data\users.json" (
    echo  [Setup] First run - creating users.json...
    php setup.php
    echo.
)

REM Open browser after 2 seconds (in background)
start "" cmd /c "timeout /t 2 /nobreak >nul && start "" http://localhost:8000/"

REM Start PHP server with extended timeout
php -d max_execution_time=0 -d memory_limit=256M -d upload_max_filesize=25M -d post_max_size=25M -d max_input_time=-1 -S localhost:8000 -t .

echo.
echo  [Server] Stopped.
pause
