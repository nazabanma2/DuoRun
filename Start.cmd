@echo off
setlocal
chcp 65001 >nul
title DuoRun v1.2.0
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto :nonode
node -e "process.exit(Number(process.versions.node.split('.')[0])>=18?0:1)" 2>nul
if errorlevel 1 goto :nonode
node server.js
if errorlevel 1 pause
exit /b 0

:nonode
echo [DuoRun] Node.js 18+ is required.
echo Please install Windows LTS from https://nodejs.org/ and run Start.cmd again.
pause
exit /b 1
