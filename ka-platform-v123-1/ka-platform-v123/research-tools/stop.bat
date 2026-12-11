@echo off
title Stop Plagiarism Checker Server
color 0C

REM ============================================================
REM  Stop the PHP server running on port 8000
REM ============================================================

echo.
echo  ============================================================
echo   Stopping Plagiarism Checker Server
echo  ============================================================
echo.

REM Find and kill PHP process listening on port 8000
for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":8000" ^| findstr "LISTENING"') do (
    echo  Killing PHP process PID: %%a
    taskkill /F /PID %%a >nul 2>nul
)

echo.
echo  [Done] Server stopped.
echo.
pause
