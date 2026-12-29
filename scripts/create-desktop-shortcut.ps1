$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$CtlScript = Join-Path $Root 'scripts\ctl.ps1'
$IconPath = Join-Path $Root 'assets\muse-canvas.ico'

if (-not (Test-Path $IconPath)) {
    $py = Join-Path $Root 'backend\.venv\Scripts\python.exe'
    if (-not (Test-Path $py)) { $py = 'python' }
    & $py (Join-Path $Root 'scripts\build-icon.py')
}

$Desktop = [Environment]::GetFolderPath('Desktop')
$ShortcutPath = Join-Path $Desktop 'MuseCanvas Studio.lnk'

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$Shortcut.Arguments = "-WindowStyle Hidden -NoProfile -ExecutionPolicy Bypass -File `"$CtlScript`" -Action start"
$Shortcut.WorkingDirectory = $Root
$Shortcut.Description = 'MuseCanvas Studio (Multi-Account Muse AI Creative Canvas)'
if (Test-Path $IconPath) {
    $Shortcut.IconLocation = "$IconPath,0"
}
# WindowStyle 7 = Minimized so no black console flashes
$Shortcut.WindowStyle = 7
$Shortcut.Save()

Write-Host "Created desktop shortcut: $ShortcutPath" -ForegroundColor Green
