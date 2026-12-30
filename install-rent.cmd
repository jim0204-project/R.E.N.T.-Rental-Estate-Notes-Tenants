<# : batch portion
@echo off
setlocal
rem R.E.N.T installer. Double-click to run. The lines below this header are PowerShell.
set "RENT_INSTALLER=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-Expression ([IO.File]::ReadAllText($env:RENT_INSTALLER, [Text.Encoding]::UTF8))"
set "RENT_EXIT=%ERRORLEVEL%"
if not defined RENT_UNATTENDED pause
exit /b %RENT_EXIT%
: end batch / begin powershell #>

# ============================================================================
# R.E.N.T 安裝檔（單一檔案）
#   把這個檔案複製到任何一台 Windows 電腦，點兩下執行：
#   1. 檢查 Node.js（從 GitHub 複製程式時還需要 Git；沒有的話可自動安裝）
#   2. 取得程式碼；已經安裝過就檢查 GitHub 有沒有新版，由你決定要不要更新
#   3. 安裝相依套件
#   4. 設定雲端版（Cloudflare）網址 —— 可以先跳過，之後再執行一次補上
#   5. 建立桌面捷徑
#   6. 啟動
#   重複執行是安全的：已經裝好的部分會略過，不會動到資料庫。
# ============================================================================
$ErrorActionPreference = 'Stop'
$RepoName = 'jim0204-project/R.E.N.T.-Rental-Estate-Notes-Tenants'
$DefaultRepo = "https://github.com/$RepoName.git"
$Unattended = [bool]$env:RENT_UNATTENDED     # 自動測試用：不問問題，答案從環境變數來
$Here = Split-Path -Parent $env:RENT_INSTALLER

function Say($text, $color) { if ($color) { Write-Host $text -ForegroundColor $color } else { Write-Host $text } }
function Step($n, $title) { Write-Host ''; Write-Host ("[{0}/6] {1}" -f $n, $title) -ForegroundColor Cyan }
function Fail($text) { Write-Host ''; Write-Host ("安裝中止：{0}" -f $text) -ForegroundColor Red; exit 1 }
function Has($name) { return [bool](Get-Command $name -ErrorAction SilentlyContinue) }
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') }

# 問一個可以留空的問題。留空 = 用預設值；沒有預設值 = 之後再輸入。
function Ask($prompt, $default, $envName) {
    $preset = [Environment]::GetEnvironmentVariable($envName)
    if ($null -ne $preset) { return $preset.Trim() }
    if ($Unattended) { return $default }
    $hint = '直接按 Enter = 之後再輸入'
    if ($default) { $hint = "直接按 Enter = $default" }
    $answer = Read-Host ("{0}`n  （{1}）" -f $prompt, $hint)
    if ([string]::IsNullOrWhiteSpace($answer)) { return $default }
    return $answer.Trim()
}
function AskYesNo($prompt, $defaultYes, $envName) {
    $preset = [Environment]::GetEnvironmentVariable($envName)
    if ($null -ne $preset) { return ($preset -eq '1') }
    if ($Unattended) { return $false }
    $choices = '[y/N]'
    if ($defaultYes) { $choices = '[Y/n]' }
    $answer = Read-Host ("{0} {1}" -f $prompt, $choices)
    if ([string]::IsNullOrWhiteSpace($answer)) { return [bool]$defaultYes }
    return ($answer.Trim() -match '^[yY]')
}
# 執行外部程式並丟掉它的錯誤訊息（PowerShell 5.1 直接寫 2>$null 會被當成錯誤而中斷）。
function Quiet-Native([scriptblock]$block) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'SilentlyContinue'
    try { return (& $block 2>$null) } finally { $ErrorActionPreference = $old }
}
function Install-Tool($label, $wingetId, $command, $manualUrl) {
    if (Has $command) { return }
    Say ("找不到 {0}。" -f $label) Yellow
    if ($Unattended) { Fail ("{0} 尚未安裝：{1}" -f $label, $manualUrl) }
    if (-not (Has 'winget')) { Fail ("請先到 {1} 下載安裝 {0}，裝好後再執行一次這個安裝檔。" -f $label, $manualUrl) }
    if (-not (AskYesNo ("要現在自動安裝 {0} 嗎？（Windows 會跳出確認視窗）" -f $label) $true 'RENT_INSTALL_TOOLS')) {
        Fail ("需要 {0} 才能繼續。可以自己到 {1} 下載安裝，再執行一次這個安裝檔。" -f $label, $manualUrl)
    }
    & winget install --id $wingetId -e --source winget --accept-package-agreements --accept-source-agreements
    Refresh-Path
    if (-not (Has $command)) { Fail ("{0} 裝好了但這個視窗還讀不到。請關掉視窗，再執行一次這個安裝檔。" -f $label) }
}
function Is-ProjectDir($dir) {
    return (Test-Path (Join-Path $dir 'package.json')) -and (Test-Path (Join-Path $dir 'core\api.js')) -and (Test-Path (Join-Path $dir 'start.vbs'))
}
function Test-Dependencies($dir) {
    if (-not (Test-Path (Join-Path $dir 'node_modules\better-sqlite3'))) { return $false }
    if (-not (Test-Path (Join-Path $dir 'node_modules\wrangler'))) { return $false }
    Push-Location $dir
    try { Quiet-Native { node -e "require('better-sqlite3')(':memory:').close()" } | Out-Null; return ($LASTEXITCODE -eq 0) } finally { Pop-Location }
}

# GitHub 上有沒有比 $dir 更新的版本；沒有或連不上就回傳 $null。
function Get-NewVersion($dir) {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        $file = Join-Path $dir 'public\version.json'
        $mine = [version]'0.0.0'
        if (Test-Path $file) { $mine = [version]((Get-Content $file -Raw -Encoding UTF8 | ConvertFrom-Json).version) }
        $client = New-Object Net.WebClient
        $client.Encoding = [Text.Encoding]::UTF8
        $latest = $client.DownloadString("https://raw.githubusercontent.com/$RepoName/main/public/version.json") | ConvertFrom-Json
        if ([version]$latest.version -gt $mine) { return $latest }
    } catch { Say '連不上 GitHub，這次不檢查新版。' Yellow }
    return $null
}
function Stop-Local($dir) {
    if (Test-Path (Join-Path $dir 'runtime\server.pid')) { & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dir 'scripts\stop-server.ps1') | Out-Null }
}
# 有新版就列出更新內容並詢問；只換程式檔，資料庫、備份與設定不會動。回傳相依套件有沒有變。
function Update-Program($dir) {
    $latest = Get-NewVersion $dir
    if (-not $latest) { return $false }
    Say ("有新版本 {0}：" -f $latest.version) Green
    foreach ($note in $latest.notes) { Say ("  - {0}" -f $note) }
    if (-not (AskYesNo '要更新嗎' $true 'RENT_UPDATE')) { Say '這次不更新，沿用目前的版本。'; return $false }
    $lock = Join-Path $dir 'package-lock.json'
    $old = ''
    if (Test-Path $lock) { $old = (Get-FileHash $lock).Hash }
    Stop-Local $dir
    if (Test-Path (Join-Path $dir '.git')) {
        & git -C $dir pull --ff-only | Out-Host
        if ($LASTEXITCODE -ne 0) { Say '更新沒有成功（程式檔被改過？），沿用目前的版本。' Yellow; return $false }
    } else {
        $work = Join-Path $env:TEMP ('rent-update-' + [guid]::NewGuid().ToString('N'))
        try {
            New-Item -ItemType Directory -Path $work | Out-Null
            (New-Object Net.WebClient).DownloadFile("https://codeload.github.com/$RepoName/zip/refs/heads/main", (Join-Path $work 'rent.zip'))
            Expand-Archive -Path (Join-Path $work 'rent.zip') -DestinationPath (Join-Path $work 'files')
            $source = (Get-ChildItem (Join-Path $work 'files') -Directory | Select-Object -First 1).FullName
            if (-not (Is-ProjectDir $source)) { throw '下載的內容不完整' }
            Copy-Item -Path (Join-Path $source '*') -Destination $dir -Recurse -Force
        } catch {
            Say ("更新沒有成功：{0}。請稍後再執行一次。" -f $_.Exception.Message) Yellow
            return $false
        } finally { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
    }
    Say ("已更新到 {0}（資料不變）。" -f $latest.version) Green
    return ((Get-FileHash $lock).Hash -ne $old)
}

Write-Host ''
Write-Host '  R.E.N.T 套房管理系統 安裝程式' -ForegroundColor Green
Write-Host '  Rental Estate, Notes & Tenants'
Write-Host '  每個問題都可以直接按 Enter 用預設值或先跳過；之後再執行一次這個檔案就能補上。'

# ---------------------------------------------------------------- 1. 必要工具
# 從 GitHub「Download ZIP」下載的：程式碼已經在裡面，不需要 Git。
$IsPackage = (Is-ProjectDir $Here) -and -not (Test-Path (Join-Path $Here '.git'))
if ($IsPackage) {
    Step 1 '檢查必要工具（Node.js）'
} else {
    Step 1 '檢查必要工具（Git、Node.js）'
    Install-Tool 'Git' 'Git.Git' 'git' 'https://git-scm.com/download/win'
}
Install-Tool 'Node.js 22' 'OpenJS.NodeJS.22' 'node' 'https://nodejs.org/'
$nodeVersion = (& node -p "process.versions.node")
$nodeParts = $nodeVersion.Split('.')
$nodeMajor = [int]$nodeParts[0]
$nodeMinor = [int]$nodeParts[1]
if ($nodeMajor -lt 22 -or ($nodeMajor -eq 22 -and $nodeMinor -lt 12)) { Fail ("這台電腦的 Node.js 是 {0}，太舊了，需要 22.12 以上。請到 https://nodejs.org/ 安裝 22 版後再執行一次。" -f $nodeVersion) }
if ($nodeMajor -gt 24) { Say ("注意：Node.js {0} 比測試過的版本（22）新；如果第 3 步失敗，請改裝 Node.js 22。" -f $nodeVersion) Yellow }
Say ("需要的工具都有了（Node.js {0}）。" -f $nodeVersion)

# ---------------------------------------------------------------- 2. 程式碼
Step 2 '取得程式碼'
$Root = $null
$DepsChanged = $false
if ($IsPackage -and -not (Test-Path (Join-Path $Here 'config.json'))) {
    # 從解壓縮的 ZIP 執行：複製到固定的安裝資料夾。已經安裝過就是更新，只覆蓋程式檔；
    # ZIP 裡沒有資料庫、備份與 config.json，所以不會動到原本的資料。
    $Root = Ask '要安裝到哪個資料夾' (Join-Path $env:USERPROFILE 'RENT') 'RENT_INSTALL_DIR'
    $updating = Is-ProjectDir $Root
    if (-not $updating -and (Test-Path $Root) -and (Get-ChildItem -Force $Root | Select-Object -First 1)) { Fail ("資料夾 {0} 裡已經有別的檔案，請換一個空的資料夾。" -f $Root) }
    if (Test-Path (Join-Path $Root '.git')) { Fail ("{0} 是用 Git 安裝的，請到那個資料夾點兩下 install-rent.cmd 更新，或換一個資料夾。" -f $Root) }
    $newLock = Join-Path $Here 'package-lock.json'
    $oldLock = Join-Path $Root 'package-lock.json'
    if ($updating -and (Test-Path $oldLock)) { $DepsChanged = (Get-FileHash $newLock).Hash -ne (Get-FileHash $oldLock).Hash }
    if ($updating -and (Test-Path (Join-Path $Root 'runtime\server.pid'))) {
        Say '這個資料夾已經安裝過，改為更新。先停止執行中的本機版。'
        Stop-Local $Root
    }
    New-Item -ItemType Directory -Path $Root -Force | Out-Null
    Copy-Item -Path (Join-Path $Here '*') -Destination $Root -Recurse -Force
    if (-not (Is-ProjectDir $Root)) { Fail '程式複製失敗，請確認磁碟空間與資料夾權限後再執行一次。' }
    if ($updating) { Say ("程式已更新：{0}（原本的資料不變）" -f $Root) } else { Say ("程式已複製到：{0}" -f $Root) }
} elseif (Is-ProjectDir $Here) {
    $Root = $Here
    Say ("這個資料夾已經有程式碼，直接使用：{0}" -f $Root)
    $DepsChanged = Update-Program $Root
} else {
    $repo = Ask 'GitHub 倉庫網址（程式碼從這裡下載）' $DefaultRepo 'RENT_REPO_URL'
    if (-not $repo) { Fail '沒有程式碼來源。請輸入 GitHub 倉庫網址，或把這個安裝檔放進整個專案資料夾裡再執行。' }
    $Root = Ask '要安裝到哪個資料夾' (Join-Path $env:USERPROFILE 'RENT') 'RENT_INSTALL_DIR'
    if (Is-ProjectDir $Root) {
        Say '這個資料夾已經安裝過，檢查有沒有新版。'
        $DepsChanged = Update-Program $Root
    } else {
        if ((Test-Path $Root) -and (Get-ChildItem -Force $Root | Select-Object -First 1)) { Fail ("資料夾 {0} 裡已經有別的檔案，請換一個空的資料夾。" -f $Root) }
        Say '下載程式碼中。'
        & git clone $repo $Root
        if ($LASTEXITCODE -ne 0 -or -not (Is-ProjectDir $Root)) { Fail '程式碼下載失敗。請確認網路與網址，然後再執行一次。' }
    }
}

# ---------------------------------------------------------------- 3. 相依套件
Step 3 '安裝相依套件（第一次約 1～3 分鐘）'
if (-not $DepsChanged -and (Test-Dependencies $Root)) {
    Say '相依套件已經裝好，略過。'
} else {
    Push-Location $Root
    try {
        # 全新資料夾用 npm ci（照 package-lock.json 原樣安裝）；已經有 node_modules 就只補缺的，不會刪掉正在使用的檔案。
        if ((Test-Path 'package-lock.json') -and -not (Test-Path 'node_modules')) { & npm.cmd ci --no-audit --no-fund } else { & npm.cmd install --no-audit --no-fund }
        if ($LASTEXITCODE -ne 0) { Fail '相依套件安裝失敗。請確認網路正常後再執行一次；如果持續失敗，請改裝 Node.js 22。' }
    } finally { Pop-Location }
    if (-not (Test-Dependencies $Root)) {
        Push-Location $Root
        try { & npm.cmd rebuild better-sqlite3 } finally { Pop-Location }
        if (-not (Test-Dependencies $Root)) { Fail '資料庫元件（better-sqlite3）無法載入。請改裝 Node.js 22 後再執行一次。' }
    }
    Say '相依套件安裝完成。'
}

# ---------------------------------------------------------------- 4. 設定
Step 4 '設定（都可以先跳過）'
$configFile = Join-Path $Root 'config.json'
$config = [ordered]@{}
if (Test-Path $configFile) {
    try {
        $existing = Get-Content $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($property in $existing.PSObject.Properties) { $config[$property.Name] = $property.Value }
    } catch { Say 'config.json 讀不出來，會重新建立。' Yellow }
}
if (-not $config.Contains('port')) { $config['port'] = 7878 }
if ($env:RENT_PORT) { $config['port'] = [int]$env:RENT_PORT }

# Cloudflare：雲端版網址
$cloud = Ask '雲端版網址（Cloudflare，例如 https://rent.你的帳號.workers.dev）' ([string]$config['cloudUrl']) 'RENT_CLOUD_URL'
if ($cloud -and $cloud -notmatch '^https://') { Say '網址要以 https:// 開頭，這次先不儲存。' Yellow; $cloud = [string]$config['cloudUrl'] }
if ($cloud) { $cloud = $cloud.TrimEnd('/'); $config['cloudUrl'] = $cloud; Say ("雲端版：{0}" -f $cloud) } else { Say "還沒有雲端版：照這份說明架設到你自己的帳號，之後再執行一次這個安裝檔填網址。`n  https://github.com/$RepoName/blob/main/docs/self-hosting.zh-TW.md" }
[IO.File]::WriteAllText($configFile, ($config | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))

# ---------------------------------------------------------------- 5. 捷徑
Step 5 '建立桌面捷徑'
if ($env:RENT_NO_SHORTCUT) {
    Say '略過。'
} else {
    $desktop = $env:RENT_SHORTCUT_DIR
    if (-not $desktop) { $desktop = [Environment]::GetFolderPath('Desktop') }
    try {
        $shell = New-Object -ComObject WScript.Shell
        # 用雲端版的就不放本機版捷徑，避免點進空的本機版，把資料輸入到另一份。
        if (-not $cloud -or (Test-Path (Join-Path $Root 'apartment.db'))) {
            $shortcut = $shell.CreateShortcut((Join-Path $desktop 'R.E.N.T.lnk'))
            $shortcut.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
            $shortcut.Arguments = '"{0}"' -f (Join-Path $Root 'start.vbs')
            $shortcut.WorkingDirectory = $Root
            $shortcut.IconLocation = Join-Path $Root 'public\rent.ico'
            $shortcut.Save()
            Say '桌面捷徑「R.E.N.T」：啟動這台電腦上的本機版。'
        }
        if ($cloud) {
            $link = $shell.CreateShortcut((Join-Path $desktop 'R.E.N.T Cloud.url'))
            $link.TargetPath = $cloud
            $link.Save()
            Say '桌面捷徑「R.E.N.T Cloud」：開啟雲端版。'
        }
    } catch { Say ("捷徑建立失敗（不影響使用）：{0}" -f $_.Exception.Message) Yellow }
}

# ---------------------------------------------------------------- 6. 啟動
Step 6 '啟動'
$startNow = AskYesNo '要現在啟動這台電腦上的本機版嗎' (-not $cloud) 'RENT_START'
if ($startNow) { Start-Process wscript.exe -ArgumentList ('"{0}"' -f (Join-Path $Root 'start.vbs')) }

Write-Host ''
Write-Host '  安裝完成' -ForegroundColor Green
Say ("  安裝位置：{0}" -f $Root)
if (-not $cloud -or (Test-Path (Join-Path $Root 'apartment.db'))) { Say ("  本機版：桌面的「R.E.N.T」捷徑，或開 http://localhost:{0}" -f $config['port']) }
if ($cloud) { Say ("  雲端版：{0}" -f $cloud) } else { Say '  雲端版：還沒設定' }
Say '  之後要更新、補輸入或修改設定：再執行一次這個安裝檔。'
if (-not $cloud -or (Test-Path (Join-Path $Root 'apartment.db'))) {
    Say '  資料提醒：本機版的資料存在這台電腦，雲端版的資料存在 Cloudflare，兩邊不會自動同步。'
    Say '  要搬資料：在來源那一邊「設定 → 下載完整備份檔」，到另一邊「設定 → 從備份檔還原」。'
}
exit 0
