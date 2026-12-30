// 語法檢查：把專案裡所有自己寫的 JS 檔過一遍（不執行程式）。npm run lint / npm run build 會用到。
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const files = ['server.js', 'db.js'];
for (const dir of ['core', 'cloud', 'scripts']) for (const name of fs.readdirSync(path.join(root, dir))) if (name.endsWith('.js')) files.push(`${dir}/${name}`);
for (const name of fs.readdirSync(path.join(root, 'public'))) if (name.endsWith('.js')) files.push(`public/${name}`);

let failed = 0;
for (const file of files) {
  // cloud/worker.js 是 ES module（Cloudflare 的格式），其餘是一般的 Node 模組。
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const isModule = /^\s*(import|export)\s/m.test(source);
  const result = isModule
    ? spawnSync(process.execPath, ['--check', '--input-type=module'], { input: source, encoding: 'utf8' })
    : spawnSync(process.execPath, ['--check', path.join(root, file)], { encoding: 'utf8' });
  if (result.status !== 0) { failed += 1; console.error(`✗ ${file}\n${result.stderr}`); }
}
// PowerShell 腳本與安裝檔（install-rent.cmd 的批次檔開頭在 PowerShell 眼中是一段註解）：用 Windows 內建的 PowerShell 解析一遍。
const psFiles = ['install-rent.cmd'];
for (const name of fs.readdirSync(path.join(root, 'scripts'))) if (name.endsWith('.ps1')) psFiles.push(`scripts/${name}`);
if (process.platform === 'win32') {
  const script = `$bad = 0
foreach ($file in ($env:RENT_PS_FILES -split '\\|')) {
  $tokens = $null; $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseInput([IO.File]::ReadAllText($file, [Text.Encoding]::UTF8), [ref]$tokens, [ref]$errors)
  foreach ($e in $errors) { $bad += 1; [Console]::Error.WriteLine(('{0}:{1} {2}' -f $file, $e.Extent.StartLineNumber, $e.Message)) }
}
exit $bad`;
  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', env: { ...process.env, RENT_PS_FILES: psFiles.map(file => path.join(root, file)).join('|') },
  });
  if (result.status !== 0) { failed += 1; console.error(`✗ PowerShell\n${result.stderr || result.stdout || result.error}`); }
  else files.push(...psFiles);
}
// cloud/build.js 要和現在的程式一致，否則認不出網站上跑的是哪一版。
const buildId = require('./build-id');
if (buildId.stamped(root) !== buildId.fingerprint(root)) { failed += 1; console.error('✗ cloud/build.js 不是最新的：請執行 node scripts/build-id.js'); }
if (failed) { console.error(`語法檢查失敗：${failed} 個檔案`); process.exit(1); }
console.log(`syntax ok: ${files.length} files`);
