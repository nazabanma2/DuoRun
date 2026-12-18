@echo off
setlocal DisableDelayedExpansion
title DuoRun v1.5.14
pushd "%~dp0" || exit /b 1
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File ".\scripts\launch.ps1"
set "rc=%errorlevel%"
popd
if not "%rc%"=="0" if not defined DUORUN_NO_OPEN pause
exit /b %rc%
