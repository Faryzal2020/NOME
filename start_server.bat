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

:: 2. Install dependencies
echo 📦 Step 1: Installing/Updating dependencies...
call npm install

:: 3. Build the frontend
echo 🏗️  Step 2: Building the frontend (Vite)...
call npm run build

:: 4. Start the server
echo 🌐 Step 3: Starting the Express server...
echo ----------------------------------------------------------
call npm run server

endlocal
