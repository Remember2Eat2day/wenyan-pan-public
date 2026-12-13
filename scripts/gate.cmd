@echo off
rem One-command test gate for machines where node.exe is not on PATH.
rem Resolution order: PATH -> WY_NODE_DIR -> the portable node beside this repo.
rem Usage: scripts\gate.cmd [run-all.js flags]     e.g. scripts\gate.cmd --gate --strict
setlocal
set "ROOT=%~dp0.."
set "PORTABLE=D:\wenyan-pan\tools\node-v22.14.0-win-x64"
set "NODE="
where node.exe >nul 2>nul
if %errorlevel%==0 set "NODE=node.exe"
if not defined NODE if exist "%WY_NODE_DIR%\node.exe" set "NODE=%WY_NODE_DIR%\node.exe"
if not defined NODE if exist "%PORTABLE%\node.exe" set "NODE=%PORTABLE%\node.exe"
if defined NODE goto run
echo [gate] node.exe not found. Put node on PATH, or set WY_NODE_DIR to a directory containing node.exe.
exit /b 2
:run
"%NODE%" "%ROOT%\test\run-all.js" %*
set "RC=%errorlevel%"
echo.
if "%RC%"=="0" echo [gate] PASS
if not "%RC%"=="0" echo [gate] FAIL exit=%RC%
exit /b %RC%
