@echo off
cd /d "%~dp0"
echo ============================================
echo   WenyanPan - Auto Align Edition
echo ============================================
echo.
echo   Keep this black window OPEN while using.
echo   Closing it will stop the program.
echo.
start "" http://127.0.0.1:5188
node server.js --port 5188
echo.
echo   Server stopped.
pause
