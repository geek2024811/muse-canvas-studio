@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\ctl.ps1" -Action start
echo.
echo Press any key to close this window (services keep running in background)...
pause >nul
