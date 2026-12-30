# R.E.N.T 套房管理系統 - 背景啟動腳本（由 start.vbs 以隱藏視窗呼叫）
param(
    [switch]$NoBrowser,   # 不自動開啟網頁（重啟服務時使用）
    [switch]$NoTray       # 不啟動系統匣（tray 自己重啟 server 時使用）
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Port = 7878
$cfgFile = Join-Path $Root 'config.json'
if (Test-Path $cfgFile) { try { $Port = [int](Get-Content $cfgFile -Raw | ConvertFrom-Json).port } catch {} }
$LogsDir = Join-Path $Root 'logs'
$RuntimeDir = Join-Path $Root 'runtime'
$StartupLog = Join-Path $LogsDir 'startup.log'
$ServerPidFile = Join-Path $RuntimeDir 'server.pid'
$TrayPidFile = Join-Path $RuntimeDir 'tray.pid'

foreach ($d in @($LogsDir, $RuntimeDir)) {
    if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
}

function Log($msg) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    Add-Content -Path $StartupLog -Value $line -Encoding UTF8
}

function Test-Port($p) {
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $ar = $client.BeginConnect('127.0.0.1', $p, $null, $null)
        $ok = $ar.AsyncWaitHandle.WaitOne(800)
        if ($ok -and $client.Connected) { $client.Close(); return $true }
        $client.Close(); return $false
    } catch { return $false }
}

function Show-Error($msg) {
    Log "ERROR: $msg"
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.MessageBox]::Show($msg, 'R.E.N.T', 'OK', 'Error') | Out-Null
    } catch {}
}

function Start-TrayIfNeeded {
    if ($NoTray) { return }
    if (Test-Path $TrayPidFile) {
        $tpid = Get-Content $TrayPidFile -ErrorAction SilentlyContinue
        if ($tpid -and (Get-Process -Id $tpid -ErrorAction SilentlyContinue)) {
            Log "tray agent already running (pid=$tpid)"
            return
        }
        Remove-Item $TrayPidFile -Force -ErrorAction SilentlyContinue
    }
    $trayScript = Join-Path $PSScriptRoot 'tray-agent.ps1'
    Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-WindowStyle', 'Hidden', '-File', "`"$trayScript`""
    ) | Out-Null
    Log "tray agent launched"
}

Log "=== start requested (NoBrowser=$NoBrowser NoTray=$NoTray) ==="

# 1) port 已有回應 -> 用 health API 確認是不是本系統
if (Test-Port $Port) {
    $isOurs = $false
    try {
        $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3 -ErrorAction Stop
        if ($h.app -eq 'apartment-manager') { $isOurs = $true }
    } catch {}
    if ($isOurs) {
        Log "server already running on port $Port - skip start, open browser only"
        Start-TrayIfNeeded
        if (-not $NoBrowser) { Start-Process "http://localhost:$Port" }
        exit 0
    }
    Show-Error "Port $Port is occupied by another application. Please change 'port' in config.json and try again."
    exit 1
}

# 2) 清理殘留 PID（process 已不存在）
if (Test-Path $ServerPidFile) {
    $oldPid = Get-Content $ServerPidFile -ErrorAction SilentlyContinue
    if ($oldPid -and (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {
        # PID 活著但 port 沒回應：視為卡死，砍掉重啟
        Log "stale server process pid=$oldPid alive but port dead - killing"
        try { Stop-Process -Id $oldPid -Force -Confirm:$false -ErrorAction Stop } catch {}
    } else {
        Log "removing stale pid file (pid=$oldPid not running)"
    }
    Remove-Item $ServerPidFile -Force -ErrorAction SilentlyContinue
}

# 3) 檢查 node 是否存在
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Show-Error "Node.js not found. Please install Node.js first. (node.exe not in PATH)"
    exit 1
}
if (-not (Test-Path (Join-Path $Root 'node_modules'))) {
    Show-Error "Dependencies missing. Run 'npm install' in $Root first."
    exit 1
}

# 4) 啟動 server（隱藏視窗、輸出導向 log）
$env:PORT = "$Port"
try {
    $proc = Start-Process node -ArgumentList 'server.js' -WorkingDirectory $Root -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $LogsDir 'server.log') `
        -RedirectStandardError (Join-Path $LogsDir 'server.err.log')
} catch {
    Show-Error "Failed to start server: $($_.Exception.Message)"
    exit 1
}
Set-Content -Path $ServerPidFile -Value $proc.Id -Encoding ASCII
Log "server starting: cmd='node server.js' port=$Port pid=$($proc.Id)"

# 5) 等待 port 就緒（最多 20 秒）
$ready = $false
for ($i = 0; $i -lt 40; $i++) {
    if (Test-Port $Port) { $ready = $true; break }
    if ($proc.HasExited) { break }
    Start-Sleep -Milliseconds 500
}
if (-not $ready) {
    $err = ''
    try { $err = (Get-Content (Join-Path $LogsDir 'server.err.log') -Raw -ErrorAction SilentlyContinue) } catch {}
    Show-Error "Server failed to start on port $Port. See logs\server.err.log`n$err"
    exit 1
}
Log "server ready on port $Port (pid=$($proc.Id))"

# 6) 啟動系統匣 + 開網頁
Start-TrayIfNeeded
if (-not $NoBrowser) { Start-Process "http://localhost:$Port" }
Log "startup complete"
exit 0
