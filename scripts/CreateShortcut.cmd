@echo off
setlocal DisableDelayedExpansion
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0CreateShortcut.ps1"
if errorlevel 1 (pause & exit /b 1)
echo DuoRun shortcut ready.
timeout /t 2 >nul
