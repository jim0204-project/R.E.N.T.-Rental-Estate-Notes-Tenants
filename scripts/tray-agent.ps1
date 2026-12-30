# R.E.N.T 套房管理系統 - 系統匣常駐程式（WinForms NotifyIcon）
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
$Port = 7878
$cfgFile = Join-Path $Root 'config.json'
if (Test-Path $cfgFile) { try { $Port = [int](Get-Content $cfgFile -Raw | ConvertFrom-Json).port } catch {} }
$LogsDir = Join-Path $Root 'logs'
$RuntimeDir = Join-Path $Root 'runtime'
$TrayLog = Join-Path $LogsDir 'tray.log'
$TrayPidFile = Join-Path $RuntimeDir 'tray.pid'
$IconFile = Join-Path $Root 'public\rent.ico'

foreach ($d in @($LogsDir, $RuntimeDir)) {
    if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
}
function Log($msg) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    Add-Content -Path $TrayLog -Value $line -Encoding UTF8
}

# --- 防重複啟動（named mutex）---
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Global\ApartmentManagerTrayAgent', [ref]$created)
if (-not $created) {
    Log "another tray agent is already running - exit"
    exit 0
}
Set-Content -Path $TrayPidFile -Value $PID -Encoding ASCII
Log "tray agent started (pid=$PID)"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# --- 圖示：優先用 rent.ico（專案 logo），沒有就用程式畫一個簡單房子 ---
$icon = $null
if (Test-Path $IconFile) {
    try { $icon = New-Object System.Drawing.Icon($IconFile) } catch { Log "load icon failed: $($_.Exception.Message)" }
}
if (-not $icon) {
    $bmp = New-Object System.Drawing.Bitmap(32, 32)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $roof = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(220, 68, 5))
    $wall = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(37, 99, 235))
    $g.FillPolygon($roof, @(
        (New-Object System.Drawing.Point(16, 3)),
        (New-Object System.Drawing.Point(2, 15)),
        (New-Object System.Drawing.Point(30, 15))))
    $g.FillRectangle($wall, 6, 15, 20, 14)
    $g.FillRectangle([System.Drawing.Brushes]::White, 13, 20, 6, 9)
    $g.Dispose()
    $icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
    Log "using generated fallback icon"
}

$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = $icon
$notify.Text = 'R.E.N.T 套房管理'
$notify.Visible = $true

function Run-Hidden($script, $extraArgs) {
    Start-Process powershell.exe -WindowStyle Hidden -ArgumentList (
        @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script`"") + $extraArgs
    ) -Wait
}

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$miOpen = $menu.Items.Add('開啟 R.E.N.T')
$miOpen.add_Click({
    Log "menu: open web"
    Start-Process "http://localhost:$Port"
})

$miSettings = $menu.Items.Add('開啟設定頁')
$miSettings.add_Click({
    Log "menu: open settings"
    Start-Process "http://localhost:$Port/settings"
})

$menu.Items.Add('-') | Out-Null

$miRestart = $menu.Items.Add('重新啟動服務')
$miRestart.add_Click({
    Log "menu: restart service"
    $notify.ShowBalloonTip(2000, 'R.E.N.T', '正在重新啟動服務…', [System.Windows.Forms.ToolTipIcon]::Info)
    Run-Hidden (Join-Path $PSScriptRoot 'restart-server.ps1') @()
    Log "restart finished"
    $notify.ShowBalloonTip(2000, 'R.E.N.T', '服務已重新啟動', [System.Windows.Forms.ToolTipIcon]::Info)
})

$miExit = $menu.Items.Add('關閉 R.E.N.T')
$miExit.add_Click({
    Log "menu: shutdown"
    Run-Hidden (Join-Path $PSScriptRoot 'stop-server.ps1') @('-KeepTray')
    Remove-Item $TrayPidFile -Force -ErrorAction SilentlyContinue
    $notify.Visible = $false
    $notify.Dispose()
    Log "tray agent exiting"
    [System.Windows.Forms.Application]::Exit()
})

$notify.ContextMenuStrip = $menu
$notify.add_DoubleClick({ Start-Process "http://localhost:$Port" })

# --- 待辦提醒：欠租兩個月／該抄表／逾期未繳（每天第一次偵測到、或內容有變時跳一次氣球通知）---
$NotifyStateFile = Join-Path $RuntimeDir 'tray-notify.txt'
function Check-Reminders {
    try {
        $data = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/notifications" -TimeoutSec 8
        $parts = @()
        if ($data.counts.arrears -gt 0) { $parts += "累積欠租兩個月 $($data.counts.arrears) 間" }
        if ($data.counts.lease_expiring -gt 0) { $parts += "租約即將到期 $($data.counts.lease_expiring) 件" }
        if ($data.meter.missing -gt 0) { $parts += "待抄電表 $($data.meter.missing) 間" }
        if ($data.counts.unpaid -gt 0) { $parts += "逾期未繳 $($data.counts.unpaid) 間" }
        if ($parts.Count -eq 0) { return }
        $text = $parts -join '、'
        $signature = "$($data.today)|$text"
        $last = ''
        if (Test-Path $NotifyStateFile) { $last = [string](Get-Content $NotifyStateFile -Raw -Encoding UTF8) }
        if ($last.Trim() -eq $signature) { return }
        Set-Content -Path $NotifyStateFile -Value $signature -Encoding UTF8
        $notify.ShowBalloonTip(10000, 'R.E.N.T 提醒', $text, [System.Windows.Forms.ToolTipIcon]::Warning)
        Log "reminder balloon: $text"
    } catch { Log "reminder check failed: $($_.Exception.Message)" }
}
$notify.add_BalloonTipClicked({ Start-Process "http://localhost:$Port" })
$reminderTimer = New-Object System.Windows.Forms.Timer
$reminderTimer.Interval = 30000
$reminderTimer.add_Tick({
    $reminderTimer.Interval = 3600000
    Check-Reminders
})
$reminderTimer.Start()

[System.Windows.Forms.Application]::Run()
$mutex.ReleaseMutex()
