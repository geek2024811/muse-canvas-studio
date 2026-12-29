@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\ctl.ps1" -Action stop
echo.
echo All services stopped cleanly. Press any key to close...
pause >nul
