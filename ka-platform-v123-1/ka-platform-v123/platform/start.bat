@echo off
REM ============================================================
REM  Knowledge Academy - Quick Start Launcher
REM  Starts the platform (client + server) in development mode.
REM  This batch file is ENGLISH-ONLY to avoid encoding issues.
REM ============================================================

REM Switch to UTF-8 code page (best effort)
chcp 65001 >nul 2>&1

REM Go to script folder
cd /d "%~dp0"

echo.
echo  ============================================================
echo   Knowledge Academy - Starting development servers
echo  ============================================================
echo.

REM Check that setup has been run (node_modules must exist)
if not exist "node_modules" (
    echo  [ERROR] node_modules not found in project root.
    echo.
    echo  Setup has not been run yet. Please run setup.bat first.
    echo.
    pause
    exit /b 1
)

REM Verify client and server have node_modules too
if not exist "client\node_modules" (
    echo  [ERROR] client\node_modules not found.
    echo  Run setup.bat first to install all dependencies.
    pause
    exit /b 1
)
if not exist "server\node_modules" (
    echo  [ERROR] server\node_modules not found.
    echo  Run setup.bat first to install all dependencies.
    pause
    exit /b 1
)

echo  Starting client (Vite) and server (Express) concurrently...
echo.
echo  Client will be available at:  http://localhost:5173
echo  Server API is at:             http://localhost:4000
echo.
echo  Press Ctrl+C in this window to stop both servers.
echo.

REM Run npm run dev (which uses concurrently to start client + server)
call npm run dev

REM If dev server exited, keep window open so user can read errors
echo.
echo  ============================================================
echo   Dev server stopped. Press any key to close this window.
echo  ============================================================
pause >nul
