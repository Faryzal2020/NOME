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

# 2. Install dependencies
echo "📦 Step 1: Installing/Updating dependencies..."
npm install

# 3. Build the frontend
echo "🏗️  Step 2: Building the frontend (Vite)..."
npm run build

# 4. Start the server
echo "🌐 Step 3: Starting the Express server..."
echo "----------------------------------------------------------"
npm run server
