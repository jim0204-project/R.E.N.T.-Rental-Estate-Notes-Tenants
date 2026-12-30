# R.E.N.T 套房管理系統 - 停止 server
param([switch]$KeepTray)  # 只停 server、保留 tray（重啟時使用）
$Root = Split-Path -Parent $PSScriptRoot
$Port = 7878
$cfgFile = Join-Path $Root 'config.json'
if (Test-Path $cfgFile) { try { $Port = [int](Get-Content $cfgFile -Raw | ConvertFrom-Json).port } catch {} }
$LogsDir = Join-Path $Root 'logs'
$RuntimeDir = Join-Path $Root 'runtime'
$StartupLog = Join-Path $LogsDir 'startup.log'
$ServerPidFile = Join-Path $RuntimeDir 'server.pid'
$TrayPidFile = Join-Path $RuntimeDir 'tray.pid'

if (-not (Test-Path $LogsDir)) { New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null }
function Log($msg) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    Add-Content -Path $StartupLog -Value $line -Encoding UTF8
}

Log "=== stop requested (KeepTray=$KeepTray) ==="
$stopped = $false

# 1) 依 PID file 停止
if (Test-Path $ServerPidFile) {
    $srvPid = Get-Content $ServerPidFile -ErrorAction SilentlyContinue
    if ($srvPid -and (Get-Process -Id $srvPid -ErrorAction SilentlyContinue)) {
        try {
            Stop-Process -Id $srvPid -Force -Confirm:$false -ErrorAction Stop
            Log "server stopped by pid file (pid=$srvPid)"
            $stopped = $true
        } catch { Log "ERROR stopping pid ${srvPid}: $($_.Exception.Message)" }
    } else {
        Log "pid file exists but process $srvPid not found"
    }
    Remove-Item $ServerPidFile -Force -ErrorAction SilentlyContinue
} else {
    Log "no server pid file"
}

# 2) 保險：找還佔著 port 的 node process（只殺 node，避免誤殺其他程式）
try {
    $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop
    foreach ($c in $conns) {
        $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
        if ($p -and $p.ProcessName -eq 'node') {
            try {
                Stop-Process -Id $p.Id -Force -Confirm:$false -ErrorAction Stop
                Log "killed node still listening on ${Port}: pid=$($p.Id)"
                $stopped = $true
            } catch { Log "ERROR killing pid $($p.Id): $($_.Exception.Message)" }
        } elseif ($p) {
            Log "port $Port held by non-node process $($p.ProcessName) pid=$($p.Id) - not killing"
        }
    }
} catch { }

if (-not $stopped) { Log "nothing was running on port $Port" }

# 3) 停 tray（除非 KeepTray）
if (-not $KeepTray) {
    if (Test-Path $TrayPidFile) {
        $tpid = Get-Content $TrayPidFile -ErrorAction SilentlyContinue
        if ($tpid -and (Get-Process -Id $tpid -ErrorAction SilentlyContinue)) {
            try { Stop-Process -Id $tpid -Force -Confirm:$false -ErrorAction Stop; Log "tray agent stopped (pid=$tpid)" } catch {}
        }
        Remove-Item $TrayPidFile -Force -ErrorAction SilentlyContinue
    }
}
Log "stop complete"
exit 0
