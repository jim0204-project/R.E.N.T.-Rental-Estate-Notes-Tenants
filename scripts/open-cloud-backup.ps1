# R.E.N.T - 「雲端備份設定」小視窗：不需要開本機版。實際工作都由 cloud-backup.js 做。
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Name Dpi -Namespace Rent -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[Rent.Dpi]::SetProcessDPIAware() | Out-Null
[System.Windows.Forms.Application]::EnableVisualStyles()
$Title = 'R.E.N.T 雲端備份設定'
$Script = Join-Path $PSScriptRoot 'cloud-backup.js'
$Utf8 = New-Object System.Text.UTF8Encoding($false)

function Show-Message($text, $icon = 'Information') { [System.Windows.Forms.MessageBox]::Show($form, $text, $Title, 'OK', $icon) | Out-Null }

# 執行 cloud-backup.js 的指令，等待時視窗不會卡住。密碼走標準輸入，不會出現在指令列。
function Invoke-Backup($command, $data) {
    $info = New-Object System.Diagnostics.ProcessStartInfo 'node', ('"{0}" {1}' -f $Script, $command)
    $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true; $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $Utf8; $info.StandardErrorEncoding = $Utf8
    try { $p = [System.Diagnostics.Process]::Start($info) } catch { throw '找不到 Node.js，請先安裝（install-rent.cmd 會幫你裝）。' }
    if ($data) { $bytes = $Utf8.GetBytes((ConvertTo-Json $data -Compress)); $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length) }
    $p.StandardInput.Close()
    $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
    while (-not ($p.HasExited -and $out.IsCompleted -and $err.IsCompleted)) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 30 }
    $answer = $null
    try { $answer = $out.Result | ConvertFrom-Json } catch {}
    if (-not $answer) { throw "備份程式沒有正常回應。`n$($err.Result)" }
    if ($p.ExitCode -ne 0) { throw [string]$answer.error }
    $answer
}

$form = New-Object System.Windows.Forms.Form
$form.SuspendLayout()
$form.Text = $Title
$form.Font = New-Object System.Drawing.Font('Microsoft JhengHei UI', 10)
$form.AutoScaleDimensions = New-Object System.Drawing.SizeF(96, 96)
$form.AutoScaleMode = 'Dpi'
$form.ClientSize = New-Object System.Drawing.Size(560, 414)
$form.FormBorderStyle = 'FixedDialog'; $form.MaximizeBox = $false; $form.StartPosition = 'CenterScreen'
try { $form.Icon = New-Object System.Drawing.Icon((Join-Path $PSScriptRoot '..\public\rent.ico')) } catch {}

function Add-Control($type, $x, $y, $w, $h, $text = '') {
    $c = New-Object "System.Windows.Forms.$type"
    $c.SetBounds($x, $y, $w, $h); if ($text) { $c.Text = $text }
    $form.Controls.Add($c); $c
}
function Add-Label($y, $text) { $l = Add-Control Label 20 $y 130 26 $text; $l.TextAlign = 'MiddleLeft' }

Add-Label 20 '每天自動備份'
$cbEnabled = Add-Control CheckBox 155 20 120 26 '開啟'
Add-Label 60 '備份時間'
$dtTime = Add-Control DateTimePicker 155 60 100 26
$dtTime.Format = 'Custom'; $dtTime.CustomFormat = 'HH:mm'; $dtTime.ShowUpDown = $true
Add-Label 100 '備份資料夾'
$tbFolder = Add-Control TextBox 155 100 285 26
$btPick = Add-Control Button 448 99 92 29 '選擇…'
Add-Label 140 '保留幾份'
$nuKeep = Add-Control NumericUpDown 155 140 100 26
$nuKeep.Minimum = 1; $nuKeep.Maximum = 365
Add-Label 180 '雲端版網址'
$tbUrl = Add-Control TextBox 155 180 385 26
Add-Label 220 '雲端版登入密碼'
$tbPassword = Add-Control TextBox 155 220 385 26
$tbPassword.UseSystemPasswordChar = $true
$lbPassword = Add-Control Label 155 249 385 22
$lbPassword.ForeColor = [System.Drawing.Color]::DimGray
$lbStatus = Add-Control Label 20 284 520 66
$btSave = Add-Control Button 20 362 130 36 '儲存設定'
$btRun = Add-Control Button 160 362 130 36 '馬上備份'
$btOpen = Add-Control Button 410 362 130 36 '打開資料夾'
$form.AcceptButton = $btSave
$form.ResumeLayout($true)

function Show-State($s) {
    $cbEnabled.Checked = [bool]$s.enabled
    $dtTime.Value = [datetime]::Today.Add([timespan]::Parse($s.time))
    $tbFolder.Text = $s.folder; $nuKeep.Value = [int]$s.keep; $tbUrl.Text = $s.url; $tbPassword.Text = ''
    $lbPassword.Text = if ($s.password_set) { '已儲存。雲端改過密碼才需要重新輸入。' } else { '還沒設定，請輸入一次。' }
    $last = if ($s.status.last_ok) { "上次成功：$($s.status.last_ok)（$($s.status.properties) 間房子、$($s.status.rooms) 個房間）" } else { '還沒有備份過。' }
    if ($s.status.error) { $lbStatus.ForeColor = [System.Drawing.Color]::Firebrick; $lbStatus.Text = "$($s.status.error_at) 備份失敗：$($s.status.error)`n$last" }
    else { $lbStatus.ForeColor = [System.Drawing.Color]::Black; $lbStatus.Text = "$last`n電腦關機時錯過的備份，下次開機登入後會自動補做。" }
}
function Save-Settings {
    Show-State (Invoke-Backup 'save' @{ enabled = $cbEnabled.Checked; time = $dtTime.Value.ToString('HH:mm', [cultureinfo]::InvariantCulture); folder = $tbFolder.Text.Trim(); keep = [int]$nuKeep.Value; url = $tbUrl.Text.Trim(); password = $tbPassword.Text })
}
# 工作進行中鎖住視窗內容，避免重複按。
$script:busy = $false
function Start-Work($text, [scriptblock]$work) {
    $script:busy = $true
    foreach ($c in $form.Controls) { if ($c -isnot [System.Windows.Forms.Label]) { $c.Enabled = $false } }
    $lbStatus.ForeColor = [System.Drawing.Color]::Black; $lbStatus.Text = $text
    $done = ''; $problem = ''
    try { $done = & $work } catch { $problem = $_.Exception.Message }
    foreach ($c in $form.Controls) { $c.Enabled = $true }
    $script:busy = $false
    if ($problem) { $lbStatus.ForeColor = [System.Drawing.Color]::Firebrick; $lbStatus.Text = $problem; Show-Message $problem 'Warning' } else { Show-Message $done }
}

$btPick.Add_Click({
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = '選擇備份資料夾'; $dialog.SelectedPath = $tbFolder.Text
    if ($dialog.ShowDialog($form) -eq 'OK') { $tbFolder.Text = $dialog.SelectedPath }
})
$btSave.Add_Click({ Start-Work '儲存中…' { Save-Settings; '設定已儲存。' } })
$btRun.Add_Click({ Start-Work '正在從雲端下載…' { Save-Settings; $r = Invoke-Backup 'run'; Show-State (Invoke-Backup 'state'); "已備份：$($r.name)" } })
$btOpen.Add_Click({
    if ($tbFolder.Text -and (Test-Path -LiteralPath $tbFolder.Text -PathType Container)) { Start-Process explorer.exe ('"{0}"' -f $tbFolder.Text) } else { Show-Message '找不到這個資料夾。' 'Warning' }
})
$form.Add_FormClosing({ if ($script:busy) { $_.Cancel = $true } })
$form.Add_Shown({ $form.Activate() })

try { Show-State (Invoke-Backup 'state') } catch { Show-Message $_.Exception.Message 'Error'; exit 1 }
[System.Windows.Forms.Application]::Run($form)
