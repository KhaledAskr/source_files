@echo off
REM ============================================================
REM  Knowledge Academy Portal - Unified Launcher
REM  Starts: Research Tools (PHP) + Platform (Node.js) + Portal
REM  يعمل من أي مجلد - المسارات نسبية تلقائياً
REM ============================================================

cd /d "%~dp0"

echo ================================================================
echo   Knowledge Academy Portal - Starting All Services
echo ================================================================
echo.

REM ---- 1. Start Research Tools (PHP on port 8000) ----
echo [1/3] Starting Research Tools (PHP) on port 8000...
cd /d "%~dp0"
start "PHP-Server" /min cmd /c "php -S localhost:8000 -t . router.php"
echo   [OK] Homepage (Landing): http://localhost:8000
echo.

REM ---- 2. Start Backend (Node.js on port 4000) ----
echo [2/3] Starting Backend (Node.js) on port 4000...
cd /d "%~dp0platform\server"
if not exist "node_modules" (
    echo   [SETUP] First run: installing backend dependencies...
    call npm install --no-audit --no-fund
    call npx prisma generate
    call npx prisma db push --accept-data-loss
)
start "Backend" /min cmd /c "node src/index.js"
echo   [OK] Backend API: http://localhost:4000
echo.

REM ---- 3. Start Frontend (Vite on port 5173) ----
echo [3/3] Starting Frontend (Vite) on port 5173...
cd /d "%~dp0platform\client"
if not exist "node_modules" (
    echo   [SETUP] First run: installing frontend dependencies...
    call npm install --no-audit --no-fund
)
start "Frontend" /min cmd /c "npx vite --host"
echo   [OK] Educational Platform: http://localhost:5173
echo.

REM ---- Wait and open portal ----
echo Waiting for servers to start...
timeout /t 5 /nobreak >nul

echo ================================================================
echo   All Services Started!
echo ================================================================
echo.
echo   Homepage (Landing): http://localhost:8000
echo   Landing alt path:   http://localhost:8000/research-tools/landing.php
echo   Plagiarism Checker: http://localhost:8000/research-tools/dashboard.php
echo   Educational:        http://localhost:5173
echo   Backend API:        http://localhost:4000
echo.
echo   Opening Portal Home Page...
echo.

cd /d "%~dp0"
start "" "http://localhost:8000"

echo.
echo Portal is running. Close this window to stop.
echo.
pause
