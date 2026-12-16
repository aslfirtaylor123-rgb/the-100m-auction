@echo off
title Football Game Hub - Football Chain and The 100m Auction
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get the LTS version from https://nodejs.org then run this again.
  pause
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  echo Your Node.js is too old. Install the LTS version from https://nodejs.org then run this again.
  pause
  exit /b 1
)

if not exist node_modules (
  echo First run: installing, this takes a minute...
  call npm install --omit=dev
  if errorlevel 1 (
    echo Install failed. Check your internet connection and try again.
    pause
    exit /b 1
  )
)

if not exist "games\football-chain\server\data\generated\world.json.gz" (
  echo.
  echo NOTE: Football Chain is using its small built-in list of players.
  echo Copy world.json.gz from your old Football Chain folder into
  echo games\football-chain\server\data\generated
  echo.
)

start "" http://localhost:3000
node server.js
echo.
echo The server stopped.
pause
