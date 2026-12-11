@echo off
echo Stopping all services...

for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":8000" ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>nul
for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":4000" ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>nul
for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":5173" ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>nul

taskkill /F /FI "WINDOWTITLE eq PHP-Server*" >nul 2>nul
taskkill /F /FI "WINDOWTITLE eq Backend*" >nul 2>nul
taskkill /F /FI "WINDOWTITLE eq Frontend*" >nul 2>nul

echo All services stopped.
pause
