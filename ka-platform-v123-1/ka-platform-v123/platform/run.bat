@echo off
REM ============================================================
REM  Knowledge Academy - Run and Open in Browser
REM  Starts the platform (client + server) and opens the
REM  browser automatically at http://localhost:5173
REM ============================================================

chcp 65001 >nul 2>&1
cd /d "%~dp0"
title Knowledge Academy - Platform Runner

echo.
echo  ============================================================
echo   Knowledge Academy - Starting platform and opening browser
echo  ============================================================
echo.

REM Check setup has been run
if not exist "node_modules" (
    echo  [INFO] First-time setup: installing root dependencies...
    call npm install
)
if not exist "client\node_modules" (
    echo  [INFO] client\node_modules not found. Installing...
    cd client
    call npm install
    cd ..
)
if not exist "server\node_modules" (
    echo  [INFO] server\node_modules not found. Installing...
    cd server
    call npm install
    cd ..
)

REM Ensure server\.env exists (Prisma needs DATABASE_URL to query the DB;
REM without it, every API call fails with "Environment variable not found"
REM and the server appears dead / Owner login "disappears").
if not exist "server\.env" (
    echo  [INFO] server\.env not found. Creating default .env...
    cd server
    if exist ".env.example" (
        copy /y ".env.example" ".env" >nul
    ) else (
        echo DATABASE_URL=file:./dev.db> .env
        echo PORT=4000>> .env
        echo NODE_ENV=development>> .env
        echo ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173>> .env
        echo JWT_ACCESS_SECRET=dev-access-secret-change-me>> .env
        echo JWT_REFRESH_SECRET=dev-refresh-secret-change-me>> .env
        echo UPLOAD_DIR=uploads>> .env
        echo MAX_UPLOAD_MB=10>> .env
    )
    cd ..
)

REM Ensure Prisma client is generated (or every DB query crashes at runtime)
echo  [INFO] Ensuring Prisma client is generated...
cd server
call npx prisma generate
cd ..

REM Check Prisma DB exists, if not create it (check both possible locations)
if not exist "server\dev.db" (
    if not exist "server\prisma\dev.db" (
        echo  [INFO] Database not found. Initializing Prisma...
        cd server
        call npx prisma db push
        call node prisma\seed.js
        cd ..
    )
)

echo  Starting client and server in a new window...
echo  Browser will open automatically in a few seconds.
echo.
echo  Client:  http://localhost:5173
echo  Server:  http://localhost:4000
echo.
echo  To stop the platform, close the new window that opens.
echo.

REM Start npm run dev in a NEW window so this batch can continue
start "Knowledge Academy - Dev Server" cmd /k "cd /d %~dp0 && npm run dev"

REM Wait for Vite to be ready (give it 7 seconds)
echo  Waiting for Vite to be ready...
timeout /t 7 /nobreak >nul

REM Open the default browser at the client URL
echo  Opening browser at http://localhost:5173 ...
start "" "http://localhost:5173"

echo.
echo  ============================================================
echo   Platform is running. Browser has been opened.
echo   To stop the platform, close the "Dev Server" window.
echo  ============================================================
echo.
echo  This window can be closed safely.
pause >nul
exit /b 0
