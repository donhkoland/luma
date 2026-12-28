@echo off
rem Opens LUMA. You can drop a folder of photographs on this file.
setlocal
set "LUMA_ROOT=%~dp0."
if exist "%~dp0release\win-unpacked\LUMA.exe" (
  start "" "%~dp0release\win-unpacked\LUMA.exe" %*
  exit /b 0
)
if exist "%LOCALAPPDATA%\Programs\LUMA\LUMA.exe" (
  start "" "%LOCALAPPDATA%\Programs\LUMA\LUMA.exe" %*
  exit /b 0
)
cd /d "%~dp0"
where node >nul 2>nul || (echo LUMA needs its application folder ^(release\win-unpacked^) or Node.js 24. & pause & exit /b 1)
if not exist node_modules call npm ci || (pause & exit /b 1)
if not exist node_modules\electron\dist\electron.exe call node node_modules\electron\install.js || (pause & exit /b 1)
call node scripts\build.mjs || (pause & exit /b 1)
start "" "node_modules\electron\dist\electron.exe" . %*
