@echo off
setlocal

:: Nuclear Option Mission Editor - Server Startup Script (Windows .bat version)
:: This script automates the installation of dependencies, building the frontend, and starting the server.

echo ==========================================================
echo 🚀 Nuclear Option Mission Editor - Startup Workflow
echo ==========================================================

:: 1. Check if Node.js is installed
where node >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo ❌ Error: Node.js is not installed. Please install it to continue.
    pause
    exit /b 1
)

:: 2. Force pull latest code from Git
echo 🔄 Step 1: Pulling latest code from Git...
call git fetch origin
for /f "delims=" %%i in ('git rev-parse --abbrev-ref HEAD') do set CURRENT_BRANCH=%%i
if "%CURRENT_BRANCH%"=="" set CURRENT_BRANCH=main
call git reset --hard origin/%CURRENT_BRANCH%

:: 3. Install dependencies
echo 📦 Step 2: Installing/Updating dependencies...
call npm install

:: 4. Build the frontend
echo 🏗️  Step 3: Building the frontend (Vite)...
call npm run build

:: 5. Start the server
echo 🌐 Step 4: Starting the Express server...
echo ----------------------------------------------------------
call npm run server

endlocal
