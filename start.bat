@echo off
title TurnAlert
cd /d "%~dp0"
if not exist node_modules (echo Installing, please wait... & call npm install)
echo.
echo  Starting TurnAlert. Keep this window open.
echo.
npm run demo
pause
