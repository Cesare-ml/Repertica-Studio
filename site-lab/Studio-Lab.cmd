@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0.." || exit /b 1
title Repertica Studio Lab
echo Repertica Studio Lab - solo opere di prova / sample works only
where npm.cmd >nul 2>nul || goto needtools
where cargo.exe >nul 2>nul || goto needtools
if not exist "src-tauri\tauri.site-lab.conf.json" goto failed
if not exist "site-lab\ui\index.html" goto failed
if not exist "node_modules\.bin\tauri.cmd" (
  call npm.cmd ci --no-audit --no-fund
  if errorlevel 1 goto failed
)
set "CARGO_TARGET_DIR=%CD%\src-tauri\target\website-lab"
set "CARGO_PROFILE_DEV_DEBUG=0"
set "TAURI_CONFIG="
call npm.cmd run site:lab
if errorlevel 1 goto failed
if not exist "%CARGO_TARGET_DIR%\debug\repertica-studio.exe" goto failed
start "" "%CARGO_TARGET_DIR%\debug\repertica-studio.exe"
exit /b 0
:needtools
echo Servono Node.js, Rust e gli strumenti Windows per Tauri. Vedi site-lab\README.md.
echo Install the Windows Tauri prerequisites listed in site-lab\README.md.
pause
exit /b 1
:failed
echo Avvio interrotto. Nessun passaggio alla versione ordinaria.
echo Build failed. The regular version will not be started.
pause
exit /b 1
