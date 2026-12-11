@echo off
REM ============================================================
REM  Fallback setup: pure CMD (no PowerShell required)
REM  Use this ONLY if setup.bat fails because PowerShell is blocked.
REM  All output is in English. See README_AR.txt for Arabic guide.
REM ============================================================

cd /d "%~dp0"
chcp 65001 >nul 2>&1

echo.
echo  ============================================================
echo   Knowledge Academy - Setup (CMD fallback, no PowerShell)
echo  ============================================================
echo.

REM ---- Step 1: Check Node.js ----
echo  [1/7] Checking Node.js...
where node >nul 2>&1
if errorlevel 1 (
    echo.
    echo  [ERROR] Node.js is not installed.
    echo  Download from: https://nodejs.org/  ^(LTS version 18 or newer^)
    echo.
    pause
    exit /b 1
)
for /f "tokens=*" %%v in ('node --version') do set NODE_VER=%%v
echo  OK: Node.js %NODE_VER% detected

REM ---- Step 2: Check npm ----
echo  [2/7] Checking npm...
where npm >nul 2>&1
if errorlevel 1 (
    echo  [ERROR] npm not found. Reinstall Node.js.
    pause
    exit /b 1
)
for /f "tokens=*" %%v in ('npm --version') do set NPM_VER=%%v
echo  OK: npm %NPM_VER% detected

REM ---- Step 3: Check project structure ----
echo  [3/7] Verifying project structure...
if not exist "package.json" (
    echo  [ERROR] package.json not found in current folder.
    echo  Make sure this .bat file is inside the project root.
    pause
    exit /b 1
)
echo  OK: package.json found

if exist "client\package.json" (echo  OK: client/ found) else (echo  [!] client/ NOT found)
if exist "server\package.json" (echo  OK: server/ found) else (echo  [!] server/ NOT found)

REM ---- Step 4: Install root deps ----
echo  [4/7] Installing root dependencies ^(this may take a few minutes^)...
call npm install --no-fund --no-audit
if errorlevel 1 (
    echo  [ERROR] npm install failed at root.
    pause
    exit /b 1
)
echo  OK: root dependencies installed

REM ---- Step 5: Install client deps ----
if exist "client\package.json" (
    echo  [5/7] Installing client dependencies...
    pushd client
    call npm install --no-fund --no-audit
    if errorlevel 1 (
        echo  [ERROR] npm install failed in client/
        popd
        pause
        exit /b 1
    )
    popd
    echo  OK: client dependencies installed
) else (
    echo  [5/7] Skipping client ^(folder not found^)
)

REM ---- Step 6: Install server deps ----
if exist "server\package.json" (
    echo  [6/7] Installing server dependencies...
    pushd server
    call npm install --no-fund --no-audit
    if errorlevel 1 (
        echo  [ERROR] npm install failed in server/
        popd
        pause
        exit /b 1
    )
    popd
    echo  OK: server dependencies installed
) else (
    echo  [6/7] Skipping server ^(folder not found^)
)

REM ---- Step 7: Database setup ----
if exist "server\package.json" (
    echo  [7/7] Setting up database...
    pushd server

    if not exist ".env" (
        if exist ".env.example" (
            copy ".env.example" ".env" >nul
            echo  OK: created server/.env from .env.example
            echo  [!] Edit server/.env to add Agora/Stripe/Paymob keys before going live
        ) else (
            echo  [!] No .env.example found. Create server/.env manually.
        )
    ) else (
        echo  OK: server/.env already exists
    )

    echo  Running: npx prisma generate
    call npx prisma generate
    if errorlevel 1 (
        echo  [ERROR] prisma generate failed.
        popd
        pause
        exit /b 1
    )

    echo  Running: npx prisma db push
    call npx prisma db push --accept-data-loss
    if errorlevel 1 (
        echo  [ERROR] prisma db push failed.
        popd
        pause
        exit /b 1
    )
    echo  OK: database schema applied

    popd
)

echo.
echo  ============================================================
echo   Setup complete!
echo  ============================================================
echo.
echo  NO default users were created.
echo.
echo  Next steps:
echo    1. Double-click  start.bat  to launch the platform
echo    2. Open  http://localhost:5173  in your browser
echo    3. The first visit will show the Owner Setup Wizard
echo    4. Create the OWNER account ^(controls everything^)
echo    5. Login as Owner, go to 'Admins' tab, create admin accounts
echo.
echo  See README_AR.txt for full Arabic instructions.
echo.
pause
