@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install Node.js 20+ from https://nodejs.org/ and run this file again.
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo Installing dependencies. This can take a few minutes...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo Failed to install dependencies.
    pause
    exit /b 1
  )
)
echo Starting MOSCOW 3D... The browser will open shortly at http://127.0.0.1:5173
start "" /b cmd /c "timeout /t 6 >nul & start "" http://127.0.0.1:5173"
call npm run dev
pause
