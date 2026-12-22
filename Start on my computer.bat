@echo off
rem Runs the app on this computer, for collecting from KPPP where the site opens. Data stays in web-app\data.
title Tender award leads
cd /d "%~dp0web-app"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is missing. Its download page opens now.
  echo Install version 24 or later, then double-click this file again.
  start "" https://nodejs.org/en/download
  pause
  exit /b 1
)
node -e "process.exit(parseInt(process.versions.node) < 24 ? 1 : 0)"
if errorlevel 1 (
  echo Node.js is too old. Install version 24 or later from https://nodejs.org, then try again.
  pause
  exit /b 1
)
echo Checking whether KPPP opens from this computer...
curl -s -o nul -m 20 https://kppp.karnataka.gov.in/
if errorlevel 1 (echo WARNING: KPPP does not open from this computer.) else (echo KPPP opens from this computer.)
if not exist node_modules (
  echo Preparing the app, about a minute the first time...
  call npm install --no-fund --no-audit
  if errorlevel 1 (
    echo The app could not be prepared. Send a picture of this window.
    pause
    exit /b 1
  )
)
echo.
echo The app opens at http://localhost:3000 - keep this window open while you use it.
start "" cmd /c "timeout /t 4 >nul & start http://localhost:3000"
node server.js
pause
