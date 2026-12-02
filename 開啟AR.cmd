@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "NODE=%LOCALAPPDATA%\nodejs\node.exe"
if not exist "%NODE%" set "NODE=node"
start "" http://localhost:5173/ar.html
"%NODE%" serve.mjs
pause
