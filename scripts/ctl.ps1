param(
    [ValidateSet('start', 'stop', 'restart', 'status')]
    [string]$Action = 'start',
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$CanvasRoot = Split-Path -Parent $PSScriptRoot
$CanvasBackend = Join-Path $CanvasRoot 'backend'
$CanvasFrontend = Join-Path $CanvasRoot 'frontend'
$Muse2ApiRoot = Join-Path (Split-Path -Parent $CanvasRoot) 'muse2api'
$DataDir = Join-Path $CanvasRoot 'data'
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

$CanvasPort = 18700
$MusePort = 18610
$MuseCdpPort = 19210

function Test-PortOpen([int]$Port, [int]$TimeoutMs = 120) {
    $client = $null
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            $client.EndConnect($iar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        if ($client) { $client.Dispose() }
    }
}

function Get-ListeningPid([int]$Port) {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) { return [int]$conn.OwningProcess }
    return $null
}

function Stop-ProcessTree([int]$ProcessId) {
    if (-not $ProcessId) { return }
    try {
        # Kill children first, then parent
        $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$ProcessId" -ErrorAction SilentlyContinue
        foreach ($c in $children) {
            Stop-ProcessTree -ProcessId ([int]$c.ProcessId)
        }
        Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
    } catch {}
}

function Stop-MuseHeadlessChromium {
    try {
        $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            $_.CommandLine -and ($_.CommandLine -match "--remote-debugging-port=$MuseCdpPort")
        }
        foreach ($p in $procs) {
            Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue
        }
    } catch {}
}

function Show-Status {
    $pMuse = Get-ListeningPid $MusePort
    $pCanvas = Get-ListeningPid $CanvasPort
    Write-Host "================ MuseCanvas Studio Status ================" -ForegroundColor Cyan
    if ($pMuse) {
        Write-Host "  [RUNNING] muse2api        : http://127.0.0.1:$MusePort (PID $pMuse)" -ForegroundColor Green
    } else {
        Write-Host "  [STOPPED] muse2api        : port $MusePort" -ForegroundColor Yellow
    }
    if ($pCanvas) {
        Write-Host "  [RUNNING] MuseCanvas Web  : http://127.0.0.1:$CanvasPort (PID $pCanvas)" -ForegroundColor Green
    } else {
        Write-Host "  [STOPPED] MuseCanvas Web  : port $CanvasPort" -ForegroundColor Yellow
    }
    Write-Host "==========================================================" -ForegroundColor Cyan
}

function Start-All {
    # 0. Auto-provision dependencies on first run (for sharing via GitHub)
    $CanvasVenvPy = Join-Path $CanvasBackend '.venv\Scripts\python.exe'
    if (-not (Test-Path $CanvasVenvPy)) {
        Write-Host "[MuseCanvas] First launch detected: creating Python venv & installing backend packages..." -ForegroundColor Cyan
        Push-Location $CanvasBackend
        python -m venv .venv
        & $CanvasVenvPy -m pip install -r requirements.txt
        Pop-Location
    }

    if (-not (Test-Path (Join-Path $CanvasFrontend 'dist\index.html'))) {
        Push-Location $CanvasFrontend
        if (-not (Test-Path 'node_modules')) {
            Write-Host "[MuseCanvas] First launch detected: installing frontend dependencies..." -ForegroundColor Cyan
            npm install
        }
        Write-Host "[MuseCanvas] Building frontend production bundle..." -ForegroundColor Cyan
        npm run build
        Pop-Location
    }

    # 1. Start muse2api if installed beside muse-canvas (or auto-clone on first run if git exists)
    if (-not (Test-Path (Join-Path $Muse2ApiRoot 'app.py'))) {
        $gitCmd = Get-Command git -ErrorAction SilentlyContinue
        if ($gitCmd) {
            Write-Host "[muse2api] Not found beside muse-canvas; cloning czg86389-hub/muse2api automatically..." -ForegroundColor Cyan
            try {
                git clone --depth 1 https://github.com/czg86389-hub/muse2api.git $Muse2ApiRoot
                Push-Location $Muse2ApiRoot
                python -m venv .venv
                & '.\.venv\Scripts\python.exe' -m pip install -r requirements.txt
                & '.\.venv\Scripts\python.exe' (Join-Path $CanvasRoot 'muse2api_patch\apply_canvas_enhancements.py') $Muse2ApiRoot
                $randHex = -join ((1..16) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
                $envText = "MUSE2API_KEY=m2a_$randHex`nMUSE2API_HOST=127.0.0.1`nMUSE2API_PORT=$MusePort`nMUSE2API_CDP_PORT=$MuseCdpPort`nMUSE2API_CONCURRENCY=3`n"
                [System.IO.File]::WriteAllText((Join-Path $Muse2ApiRoot '.env'), $envText, (New-Object System.Text.UTF8Encoding($false)))
                Write-Host "[muse2api] Provisioned! Generated MUSE2API_KEY=m2a_$randHex (saved in muse2api\.env)" -ForegroundColor Green
                Pop-Location
            } catch {
                Write-Host "[muse2api] Auto-clone skipped (network unavailable or manual setup preferred)." -ForegroundColor Yellow
            }
        }
    }

    # Fast path: if both services are already running, open the browser immediately (<100ms)
    $canvasUp = Test-PortOpen $CanvasPort
    $museUp = Test-PortOpen $MusePort

    # 1. Start MuseCanvas Studio FIRST so the UI server boots immediately
    if ($canvasUp) {
        Write-Host "[MuseCanvas] Already running on port $CanvasPort." -ForegroundColor Green
    } else {
        $cPy = Join-Path $CanvasBackend '.venv\Scripts\python.exe'
        $cOut = Join-Path $DataDir 'canvas-server.log'
        $cErr = Join-Path $DataDir 'canvas-server.err.log'
        Write-Host "[MuseCanvas] Starting web studio on port $CanvasPort..." -ForegroundColor Cyan
        Start-Process -FilePath $cPy -ArgumentList '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', "$CanvasPort" -WorkingDirectory $CanvasBackend -WindowStyle Hidden -RedirectStandardOutput $cOut -RedirectStandardError $cErr
    }

    # 2. Start muse2api in parallel right after
    if (Test-Path (Join-Path $Muse2ApiRoot 'app.py')) {
        if ($museUp) {
            Write-Host "[muse2api] Already running on port $MusePort." -ForegroundColor Green
        } else {
            $mPy = Join-Path $Muse2ApiRoot '.venv\Scripts\python.exe'
            $mOut = Join-Path $Muse2ApiRoot 'server.log'
            $mErr = Join-Path $Muse2ApiRoot 'server.err.log'
            Write-Host "[muse2api] Starting background service on port $MusePort..." -ForegroundColor Cyan
            Start-Process -FilePath $mPy -ArgumentList '-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', "$MusePort" -WorkingDirectory $Muse2ApiRoot -WindowStyle Hidden -RedirectStandardOutput $mOut -RedirectStandardError $mErr
        }
    } else {
        Write-Host "[muse2api] Local folder not found at $Muse2ApiRoot (skipping; connect remote in Pool page)." -ForegroundColor Yellow
    }

    # 3. Wait for MuseCanvas TCP listener (fast 150ms socket check — no CIM/HTTP overhead) and open browser IMMEDIATELY
    $ready = $canvasUp
    if (-not $ready) {
        for ($i = 0; $i -lt 50; $i++) {
            if (Test-PortOpen $CanvasPort 100) {
                $ready = $true
                break
            }
            Start-Sleep -Milliseconds 150
        }
    }

    if ($ready -and (-not $NoBrowser)) {
        Start-Process "http://127.0.0.1:$CanvasPort"
    }

    # 4. Non-blocking post-launch first-run auto-link (runs AFTER browser already opened)
    $museEnv = Join-Path $Muse2ApiRoot '.env'
    $linkedFlag = Join-Path $DataDir '.muse_key_linked'
    if ($ready -and (Test-Path $museEnv) -and (-not (Test-Path $linkedFlag))) {
        try {
            $pool = Invoke-RestMethod -Uri "http://127.0.0.1:$CanvasPort/api/pool/config" -TimeoutSec 3
            if ($pool.muse2api_api_key_set) {
                Set-Content -Path $linkedFlag -Value '1' -NoNewline
            } else {
                $kLine = Get-Content $museEnv | Where-Object { $_ -match '^MUSE2API_KEY=' } | Select-Object -First 1
                if ($kLine) {
                    $kVal = ($kLine -replace '^MUSE2API_KEY=', '').Trim()
                    if ($kVal) {
                        $syncBody = @{
                            muse2api_base_url = "http://127.0.0.1:$MusePort"
                            muse2api_api_key = $kVal
                        } | ConvertTo-Json
                        Invoke-RestMethod -Method Put -Uri "http://127.0.0.1:$CanvasPort/api/pool/config" -ContentType 'application/json' -Body $syncBody -TimeoutSec 5 | Out-Null
                        Set-Content -Path $linkedFlag -Value '1' -NoNewline
                        Write-Host "[MuseCanvas] Auto-linked local muse2api API key." -ForegroundColor Green
                    }
                }
            }
        } catch {}
    }
}

function Stop-All {
    $pCanvas = Get-ListeningPid $CanvasPort
    if ($pCanvas) {
        Write-Host "[MuseCanvas] Stopping PID $pCanvas (port $CanvasPort)..." -ForegroundColor Yellow
        Stop-ProcessTree $pCanvas
    } else {
        Write-Host "[MuseCanvas] Not running." -ForegroundColor DarkGray
    }

    $pMuse = Get-ListeningPid $MusePort
    if ($pMuse) {
        Write-Host "[muse2api] Stopping PID $pMuse (port $MusePort)..." -ForegroundColor Yellow
        Stop-ProcessTree $pMuse
    } else {
        Write-Host "[muse2api] Not running." -ForegroundColor DarkGray
    }

    Write-Host "[muse2api] Cleaning up isolated headless Chromium (CDP port $MuseCdpPort only)..." -ForegroundColor Yellow
    Stop-MuseHeadlessChromium
    Start-Sleep -Milliseconds 500
    Show-Status
}

switch ($Action) {
    'start'   { Start-All }
    'stop'    { Stop-All }
    'restart' { Stop-All; Start-Sleep -Seconds 1; Start-All }
    'status'  { Show-Status }
}
