@echo off
chcp 65001 >nul
title إصلاح مشكلة lightningcss - منصة KA2026
color 0A

echo ====================================================================
echo   إصلاح مشكلة المكتبات الثنائية (lightningcss) على Windows
echo   منصة أكاديمية المعرفة - KA2026
echo ====================================================================
echo.

cd /d "%~dp0"

echo [1/4] تنظيف مجلد client/node_modules ...
if exist "client\node_modules" (
    rmdir /s /q "client\node_modules"
    echo       تم الحذف بنجاح.
) else (
    echo       المجلد غير موجود، تخطي.
)
echo.

echo [2/4] تنظيف مجلد server/node_modules ...
if exist "server\node_modules" (
    rmdir /s /q "server\node_modules"
    echo       تم الحذف بنجاح.
) else (
    echo       المجلد غير موجود، تخطي.
)
echo.

echo [3/4] إعادة تثبيت حزم client (قد يستغرق 1-3 دقائق) ...
cd client
call npm install
if errorlevel 1 (
    echo.
    color 0C
    echo [خطأ] فشل تثبيت حزم client
    pause
    exit /b 1
)
cd ..
echo.

echo [4/4] إعادة تثبيت حزم server (قد يستغرق 1-3 دقائق) ...
cd server
call npm install
if errorlevel 1 (
    echo.
    color 0C
    echo [خطأ] فشل تثبيت حزم server
    pause
    exit /b 1
)
cd ..
echo.

echo ====================================================================
echo   تم الإصلاح بنجاح!
echo ====================================================================
echo.
echo   الآن يمكنك تشغيل المنصة عبر:  run.bat
echo.
pause
