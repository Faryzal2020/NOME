#!/bin/bash

# Nuclear Option Mission Editor - Server Startup Script
# This script automates the installation of dependencies, building the frontend, and starting the server.

# Exit on error
set -e

echo "=========================================================="
echo "🚀 Nuclear Option Mission Editor - Startup Workflow"
echo "=========================================================="

# 1. Check if Node.js is installed
if ! command -v node &> /dev/null; then
    echo "❌ Error: Node.js is not installed. Please install it to continue."
    exit 1
fi

# 2. Force pull latest code from Git
echo "🔄 Step 1: Pulling latest code from Git..."
CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "main")
git fetch origin
git reset --hard origin/"$CURRENT_BRANCH"

# 3. Install dependencies
echo "📦 Step 2: Installing/Updating dependencies..."
npm install

# 4. Build the frontend
echo "🏗️  Step 3: Building the frontend (Vite)..."
npm run build

# 5. Start the server
echo "🌐 Step 4: Starting the Express server..."
echo "----------------------------------------------------------"
npm run server
