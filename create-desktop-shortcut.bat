@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\create-desktop-shortcut.ps1"
echo.
echo Desktop shortcut created! Press any key to close...
pause >nul
