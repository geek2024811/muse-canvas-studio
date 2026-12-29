param(
    [switch]$Dev
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $Root 'backend'
$FrontendDir = Join-Path $Root 'frontend'
$VenvPython = Join-Path $BackendDir '.venv\Scripts\python.exe'

if (-not (Test-Path $VenvPython)) {
    Write-Host "[MuseCanvas] Creating backend Python venv..." -ForegroundColor Cyan
    Push-Location $BackendDir
    python -m venv .venv
    & $VenvPython -m pip install -r requirements.txt
    Pop-Location
}

if (-not (Test-Path (Join-Path $FrontendDir 'node_modules'))) {
    Write-Host "[MuseCanvas] Installing frontend dependencies..." -ForegroundColor Cyan
    Push-Location $FrontendDir
    npm install
    Pop-Location
}

if ($Dev) {
    Write-Host "[MuseCanvas] Starting Backend (18700) + Frontend Vite Dev (5173)..." -ForegroundColor Green
    Start-Process -FilePath $VenvPython -ArgumentList '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '18700', '--reload' -WorkingDirectory $BackendDir
    Start-Sleep -Seconds 2
    Start-Process 'http://127.0.0.1:5173'
    Push-Location $FrontendDir
    npm run dev
    Pop-Location
} else {
    $DistIndex = Join-Path $FrontendDir 'dist\index.html'
    if (-not (Test-Path $DistIndex)) {
        Write-Host "[MuseCanvas] Building frontend production bundle..." -ForegroundColor Cyan
        Push-Location $FrontendDir
        npm run build
        Pop-Location
    }
    Write-Host "[MuseCanvas] Starting MuseCanvas Studio on http://127.0.0.1:18700 ..." -ForegroundColor Green
    Start-Process 'http://127.0.0.1:18700'
    Push-Location $BackendDir
    & $VenvPython -m uvicorn app.main:app --host 127.0.0.1 --port 18700
    Pop-Location
}
