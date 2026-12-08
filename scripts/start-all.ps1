# Start everything VidFusion needs, skipping whatever is already running:
# MongoDB -> Redis -> backend (:8000) -> merge worker -> frontend (:5173).
#
#   .\scripts\start-all.ps1             start what is missing
#   .\scripts\start-all.ps1 -Restart    also stop and restart the backend and worker
#                                       (this ends any summary that is running)
#
# Uses this project's own Redis on port 6381. It never touches port 3000 or
# port 6379, which belong to other apps. Everything binds to 127.0.0.1 only.
param([switch]$Restart)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$python = Join-Path $root '.venv\Scripts\python.exe'
$RedisPort = 6381
$BackendPort = 8000
$FrontendPort = 5173

function Step([string]$m) { Write-Host "`n== $m" -ForegroundColor Cyan }
function Ok([string]$m)   { Write-Host "   OK    $m" -ForegroundColor Green }
function Warn([string]$m) { Write-Host "   NOTE  $m" -ForegroundColor Yellow }
function Stop-Here([string]$m) { Write-Host "`nSTOP: $m" -ForegroundColor Red; exit 1 }
function Wait-For([scriptblock]$test, [int]$seconds) {
    $end = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $end) { if (& $test) { return $true }; Start-Sleep -Seconds 3 }
    return $false
}
function Port-Owner([int]$port) {
    $c = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $c) { return $null }
    Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue
}
function Http-Ok([string]$url) {
    try { (Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false }
}
function Repo-Processes([string]$pattern) {
    Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'python' -and $_.CommandLine -match $pattern }
}
function Open-Window([string]$command) {
    Start-Process powershell -WorkingDirectory $root -ArgumentList @('-NoExit', '-Command', $command)
}

# ------------------------------------------------------------------ checks
Step 'Checks'
if (-not (Test-Path $python)) { Stop-Here '.venv not found in the project folder.' }
if (-not (Test-Path (Join-Path $root 'node_modules'))) { Stop-Here 'node_modules not found. Run: npm install' }
$freeGB = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB
if ($freeGB -lt 5) {
    Warn ("only {0:N1} GB memory free. Backend and worker each load about 2 GB. Close other apps if you can." -f $freeGB)
} else {
    Ok ("{0:N1} GB memory free" -f $freeGB)
}

# ------------------------------------------------------------------ MongoDB
Step 'MongoDB (Windows service)'
$mongo = Get-Service MongoDB -ErrorAction SilentlyContinue
if (-not $mongo) { Stop-Here 'No Windows service named MongoDB was found.' }
if ($mongo.Status -eq 'Running') {
    Ok 'already running'
} else {
    Warn 'not running; starting it. Windows will ask for administrator permission.'
    try {
        Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', 'Start-Service MongoDB'
    } catch {
        Stop-Here 'Administrator permission was refused, so MongoDB could not be started.'
    }
    if (-not (Wait-For { (Get-Service MongoDB).Status -eq 'Running' } 30)) { Stop-Here 'MongoDB did not start.' }
    Ok 'started'
}

# ------------------------------------------------------------------ Redis
Step "Redis (this project's container, port $RedisPort)"
if (Get-NetTCPConnection -State Listen -LocalPort $RedisPort -ErrorAction SilentlyContinue) {
    Ok 'already running'
} else {
    cmd /c "docker info >nul 2>&1"
    if ($LASTEXITCODE -ne 0) {
        $desktop = 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
        if (-not (Test-Path $desktop)) { Stop-Here 'Docker is not running and Docker Desktop was not found.' }
        Warn 'Docker is not running; starting Docker Desktop (1-2 minutes) ...'
        Start-Process $desktop
        if (-not (Wait-For { cmd /c "docker info >nul 2>&1"; $LASTEXITCODE -eq 0 } 240)) {
            Stop-Here 'Docker did not become ready. Open Docker Desktop and check it.'
        }
    }
    $env:REDIS_HOST_PORT = "$RedisPort"
    # --no-deps: only Redis. The Mongo container is not used; the data is in the Windows service.
    cmd /c "docker compose up -d --no-deps redis 2>&1"
    if ($LASTEXITCODE -ne 0) { Stop-Here 'Docker could not start Redis (see the message above).' }
    if (-not (Wait-For { [bool](Get-NetTCPConnection -State Listen -LocalPort $RedisPort -ErrorAction SilentlyContinue) } 40)) {
        Stop-Here "Redis is not answering on port $RedisPort."
    }
    Ok 'started'
}

# Backend and worker inherit these, so both use this project's Redis.
$env:REDIS_HOST = '127.0.0.1'
$env:REDIS_PORT = "$RedisPort"
$env:REDIS_URL  = "redis://127.0.0.1:$RedisPort/0"
$env:PYTHONIOENCODING = 'utf-8'

# ------------------------------------------------------------------ optional restart
if ($Restart) {
    Step 'Restart requested: stopping this project''s backend and worker'
    $old = @(Repo-Processes 'backend\.main:app') + @(Repo-Processes 'merge_worker')
    if ($old) { $old | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Seconds 3 }
    Ok ("stopped {0} process(es)" -f @($old).Count)
}

# ------------------------------------------------------------------ backend
Step "Backend (port $BackendPort)"
$backendWasRunning = $false
$owner = Port-Owner $BackendPort
if ($owner -and $owner.CommandLine -match 'backend\.main:app') {
    $backendWasRunning = $true
    Ok 'already running (left as it is)'
} elseif ($owner) {
    Stop-Here "Port $BackendPort is used by another program ($($owner.Name)). Close it first."
} else {
    Open-Window "& '$python' -m uvicorn backend.main:app --host 127.0.0.1 --port $BackendPort"
    Write-Host '   loading models in its own window; this can take up to 4 minutes ...'
    if (-not (Wait-For { Http-Ok "http://127.0.0.1:$BackendPort/health" } 300)) {
        Stop-Here 'Backend did not answer in 5 minutes. Read its window for the error.'
    }
    Ok 'started'
}

# ------------------------------------------------------------------ worker
Step 'Merge worker'
if (Repo-Processes 'merge_worker') {
    Ok 'already running'
} else {
    Open-Window "& '$python' -m arq backend.workers.merge_worker.WorkerSettings"
    Start-Sleep -Seconds 8
    if (Repo-Processes 'merge_worker') { Ok "started (ready when its window says 'ready and listening')" }
    else { Stop-Here 'The worker did not stay running. Read its window for the error.' }
    if ($backendWasRunning) {
        Warn 'the backend was already running. If it was not started by this script it may not be'
        Warn 'connected to this Redis, and summaries would run without the worker.'
        Warn 'To be sure, run:  .\scripts\start-all.ps1 -Restart'
    }
}

# ------------------------------------------------------------------ frontend
Step "Frontend (port $FrontendPort)"
if (Get-NetTCPConnection -State Listen -LocalPort $FrontendPort -ErrorAction SilentlyContinue) {
    Ok 'already running'
} else {
    $env:HOST = '127.0.0.1'
    $env:PORT = "$FrontendPort"
    $env:BROWSER = 'none'
    $env:REACT_APP_API_URL = "http://127.0.0.1:$BackendPort"
    Open-Window 'npm start'
    if (-not (Wait-For { Http-Ok "http://127.0.0.1:$FrontendPort" } 240)) {
        Stop-Here 'Frontend did not answer in 4 minutes. Read its window for the error.'
    }
    Ok 'started'
}

Write-Host "`nAll running." -ForegroundColor Green
Write-Host "  App:   http://localhost:$FrontendPort"
Write-Host '  Test the worker (about a minute after its window says ready):'
Write-Host '     $env:VF_LOGIN="..."; $env:VF_PASSWORD="..."'
Write-Host '     .venv\Scripts\python.exe scripts\worker_test.py'
Write-Host '  To stop: close the backend, worker and frontend windows, then:  docker compose stop redis'
