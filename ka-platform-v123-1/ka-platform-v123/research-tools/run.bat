@echo off
title Scientific Plagiarism Checker - Local Server
color 0A

REM ============================================================
REM  Scientific Plagiarism Checker - Quick Launcher
REM  Double-click to run. Opens browser automatically.
REM ============================================================

cd /d "%~dp0"

echo.
echo  ============================================================
echo   Scientific Plagiarism Checker - Local Server
echo  ============================================================
echo.
echo  Server URL : http://localhost:8000/
echo  Folder     : %~dp0
echo  Login      : owner (see includes/config.php 'bootstrap_owner' for the initial password)
echo.
echo  Press Ctrl+C to stop the server.
echo  Closing this window will stop the server.
echo.
echo  ============================================================
echo.

REM Check if PHP is in PATH
where php >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo.
    echo  [ERROR] PHP not found in PATH!
    echo.
    echo  Please install PHP 8.1+ from https://windows.php.net/download/
    echo  Or use XAMPP from https://www.apachefriends.org/
    echo.
    echo  After installing PHP, run this file again.
    echo.
    pause
    exit /b 1
)

REM Check if port 8000 is already in use
netstat -aon | findstr ":8000" | findstr "LISTENING" >nul 2>nul
if %ERRORLEVEL% equ 0 (
    echo.
    echo  [WARNING] Port 8000 is already in use.
    echo  Stopping existing server...
    for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":8000" ^| findstr "LISTENING"') do (
        taskkill /F /PID %%a >nul 2>nul
    )
    timeout /t 1 /nobreak >nul
    echo  [Done] Existing server stopped.
    echo.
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
echo  [Server] PHP Development Server is starting...
echo  [Server] Listening on http://localhost:8000/
echo.
echo  ============================================================
echo  DO NOT CLOSE THIS WINDOW!
echo  Keep this window open while using the website.
echo  ============================================================
echo.

php -d max_execution_time=0 -d memory_limit=256M -d upload_max_filesize=25M -d post_max_size=25M -d max_input_time=-1 -S localhost:8000 -t .

REM If server stopped
echo.
echo  [Server] Stopped.
echo.
pause
