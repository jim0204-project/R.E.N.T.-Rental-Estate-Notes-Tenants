// 用 Windows 帳號把密碼、權杖加密後再存檔（DPAPI）：只有這台電腦的這個使用者解得開。
// 內容從標準輸入傳給 PowerShell，不會出現在指令列，也不會顯示在畫面上。
const { spawnSync } = require('child_process');

function powershell(script, { input = '', env = {} } = {}) {
  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`], { input, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(String(result.stderr || result.error || 'PowerShell 執行失敗').trim().split('\n')[0]);
  return result.stdout.trim();
}
const protect = text => powershell("$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())); ConvertTo-SecureString $t -AsPlainText -Force | ConvertFrom-SecureString", { input: Buffer.from(text, 'utf8').toString('base64') });
// 解不開（換了電腦或 Windows 帳號）時會丟出錯誤。
const unprotect = secret => Buffer.from(powershell("$s=[Console]::In.ReadToEnd().Trim() | ConvertTo-SecureString; $t=(New-Object Management.Automation.PSCredential('x',$s)).GetNetworkCredential().Password; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t))", { input: secret }), 'base64').toString('utf8');

module.exports = { powershell, protect, unprotect };
