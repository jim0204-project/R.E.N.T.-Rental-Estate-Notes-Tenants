# R.E.N.T 套房管理系統 - 重新啟動 server（保留 tray）
$StartupLog = Join-Path (Split-Path -Parent $PSScriptRoot) 'logs\startup.log'
Add-Content -Path $StartupLog -Value ("[{0}] === restart requested ===" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) -Encoding UTF8 -ErrorAction SilentlyContinue

& (Join-Path $PSScriptRoot 'stop-server.ps1') -KeepTray
Start-Sleep -Milliseconds 500
& (Join-Path $PSScriptRoot 'start-background.ps1') -NoBrowser -NoTray
exit $LASTEXITCODE
