@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\ctl.ps1" -Action status
echo.
pause
