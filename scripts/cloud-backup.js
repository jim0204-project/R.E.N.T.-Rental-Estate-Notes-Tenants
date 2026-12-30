// 把「雲端版」的資料下載到這台電腦。
//   排程執行：node scripts/cloud-backup.js      （Windows 排程「RENT cloud backup」每 15 分鐘在背景呼叫，不需要開著本機版）
//             到雲端版讀設定 → 時間到了或有人按「立即備份」才下載 → 把結果回報給雲端版顯示。
//             設定以雲端版網頁上的為準，cloud-backup.json 只是連不上時用的副本。
//   設定視窗：雲端備份設定.cmd → open-cloud-backup.ps1，用 state／save／run 指令呼叫這支程式，不需要開本機版。
//   網頁操作：server.js 載入這個模組，本機版的設定頁也可以改同一份設定。
// 密碼用 Windows 帳號加密（DPAPI）：只有這台電腦的這個使用者解得開，不會顯示、也不會上傳。
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const { isBackupDue } = require('../core/backup-schedule');
const { powershell, protect: encrypt, unprotect } = require('./dpapi');

const root = path.resolve(__dirname, '..');
const stateDir = process.env.RENT_CLOUD_BACKUP_DIR || root;
const configFile = path.join(stateDir, 'cloud-backup.json');
const statusFile = path.join(stateDir, process.env.RENT_CLOUD_BACKUP_DIR ? 'status.json' : 'runtime/cloud-backup-status.json');
const TASK = 'RENT cloud backup';
const AUTO_FILE = /^rent-cloud-\d{4}-\d{2}-\d{2}\.json$/;
const ANY_FILE = /^rent-cloud-\d{4}-\d{2}-\d{2}(_\d{6})?\.json$/;
const fail = (message, extra = {}) => { throw Object.assign(new Error(message), { status: 400, ...extra }); };
const stamp = (date = new Date()) => date.toLocaleString('sv-SE');
const settingsOf = ({ enabled, time, folder, keep }) => ({ enabled, time, folder, keep });

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return {}; } }
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}
function readConfig() {
  let url = '';
  if (!process.env.RENT_CLOUD_BACKUP_DIR) url = readJson(path.join(root, 'config.json')).cloudUrl || '';
  return { url, folder: '', time: '03:00', keep: 30, enabled: true, secret: '', ...readJson(configFile) };
}

function decrypt(secret) {
  try { return unprotect(secret); } catch (_) { return fail('讀不出儲存的密碼（換了電腦或 Windows 帳號？），請到「雲端備份設定」重新輸入', { permanent: true }); }
}

function cleanUrl(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch (_) { fail('雲端版網址不正確，例如 https://rent.你的帳號.workers.dev'); }
  // 密碼會送到這個網址，所以一定要加密連線（本機測試除外）。
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) fail('雲端版網址要以 https:// 開頭');
  return url.origin;
}
async function login(url, password) {
  let response;
  try {
    response = await fetch(`${url}/api/login`, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }), signal: AbortSignal.timeout(30000) });
  } catch (_) { return fail('連不上雲端版，請確認網路與網址'); }
  const cookie = String(response.headers.get('set-cookie') || '').split(';')[0];
  if (!response.ok || !cookie) {
    const body = await response.json().catch(() => ({}));
    fail(`雲端版登入失敗：${body.error || response.status}`, { permanent: response.status === 401 });
  }
  return cookie;
}

function listFiles(folder) {
  try {
    return fs.readdirSync(folder).filter(name => ANY_FILE.test(name)).map(name => { const stat = fs.statSync(path.join(folder, name)); return { name, size: stat.size, modified: stamp(new Date(stat.mtimeMs)), at: stat.mtimeMs }; }).sort((a, b) => b.at - a.at);
  } catch (_) { return []; }
}

// 跟雲端版交換設定與狀況。extra.save：把這台電腦的設定存到雲端；extra.handled：已處理的「立即備份」編號。
async function sync(config, cookie, extra = {}) {
  const status = readJson(statusFile), files = listFiles(config.folder);
  const report = { last_ok: status.last_ok, last_file: status.last_file, error: status.error, error_at: status.error_at, rooms: status.rooms, properties: status.properties, size: files[0]?.size, count: files.length };
  let response;
  try {
    response = await fetch(`${config.url}/api/pc-backup/agent`, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ computer: os.hostname(), settings: settingsOf(config), report, ...extra }), signal: AbortSignal.timeout(30000) });
  } catch (_) { return fail('連不上雲端版，請確認網路與網址'); }
  if (response.status === 404) return null;   // 雲端版還沒更新：先照這台電腦上的設定做
  const answer = await response.json().catch(() => ({}));
  if (!response.ok || !answer.settings) fail(answer.error || `雲端版回應錯誤：${response.status}`);
  return answer;
}
// 設定以雲端版為準：有改過就更新這台電腦上的副本。
function adopt(config, answer) {
  if (!answer) return config;
  const next = { ...config, ...settingsOf(answer.settings) };
  if (JSON.stringify(settingsOf(next)) !== JSON.stringify(settingsOf(config))) writeJson(configFile, next);
  return next;
}

async function download(config, kind, cookie) {
  // 手機上沒辦法在電腦建資料夾，所以上一層存在時就幫忙建立。
  if (!fs.existsSync(config.folder) && fs.existsSync(path.dirname(config.folder))) { try { fs.mkdirSync(config.folder); } catch (_) { /* 下面會回報 */ } }
  if (!fs.existsSync(config.folder)) fail(`找不到備份資料夾 ${config.folder}（Google 雲端硬碟沒開，或資料夾被移走？）`);
  const problem = folderProblem(config.folder);
  if (problem) fail(problem);
  let text, data;
  try {
    const response = await fetch(`${config.url}/api/admin/export`, { headers: { Cookie: cookie }, redirect: 'error', signal: AbortSignal.timeout(120000) });
    text = await response.text();
    data = JSON.parse(text);
  } catch (_) { return fail('下載中斷，請稍後再試'); }
  // 雲端版設了備份密碼時，收到的是加密過的檔案，照樣存；房間數寫在外層。
  const sealed = data.app === 'R.E.N.T' && data.encrypted === 1 && typeof data.data === 'string' && data.data.length > 0;
  if (!sealed && (data.app !== 'R.E.N.T' || !Array.isArray(data.tables?.rooms) || !Array.isArray(data.tables?.properties))) fail(`雲端版回傳的不是備份資料${data.error ? `：${data.error}` : ''}`);
  const [day, clock] = stamp().split(' ');
  const file = path.join(config.folder, `rent-cloud-${day}${kind === 'auto' ? '' : `_${clock.replace(/:/g, '')}`}.json`);
  // 寫完整之後才改名，雲端硬碟不會同步到寫一半的檔案。
  const partial = `${file}.partial`;
  try {
    fs.writeFileSync(partial, text);
    if (fs.statSync(partial).size !== Buffer.byteLength(text)) throw new Error('size');
    fs.renameSync(partial, file);
  } catch (_) { try { fs.rmSync(partial, { force: true }); } catch (e) { /* 資料夾可能已離線 */ } fail('寫入備份資料夾失敗，請確認空間與權限'); }
  if (kind === 'auto') {
    const old = fs.readdirSync(config.folder).filter(name => AUTO_FILE.test(name)).sort().slice(0, -config.keep);
    for (const name of old) fs.rmSync(path.join(config.folder, name), { force: true });
  }
  return { name: path.basename(file), size: Buffer.byteLength(text), rooms: sealed ? data.rooms : data.tables.rooms.length, properties: sealed ? data.properties : data.tables.properties.length };
}
const ready = config => Boolean(config.url && config.secret && config.folder);
function recordFailure(error) {
  const status = readJson(statusFile);
  writeJson(statusFile, { ...status, error: error.message, error_at: stamp(), fails: (status.fails || 0) + 1, blocked: Boolean(error.permanent) });
}
async function backupNow(config, kind, cookie, handled) {
  try {
    const result = await download(config, kind, cookie);
    writeJson(statusFile, { last_ok: stamp(), last_file: result.name, rooms: result.rooms, properties: result.properties, error: '', error_at: '' });
    return result;
  } catch (error) { recordFailure(error); throw error; } finally { await sync(config, cookie, { handled }).catch(() => {}); }
}
async function runBackup(kind = 'manual') {
  const config = readConfig();
  if (!ready(config)) fail('還沒設定完成：需要雲端版網址、密碼與備份資料夾');
  let cookie;
  try { cookie = await login(config.url, decrypt(config.secret)); } catch (error) { recordFailure(error); throw error; }
  return backupNow(config, kind, cookie);
}

// 排程每 15 分鐘做的事。回傳做了什麼；時間還沒到就什麼都不下載。
const lastAuto = folder => Math.max(0, ...listFiles(folder).filter(file => AUTO_FILE.test(file.name)).map(file => file.at));
const isDue = config => config.enabled && isBackupDue(new Date(), config.time, lastAuto(config.folder));
async function tick() {
  let config = readConfig();
  if (!ready(config)) return 'not set up';
  // 密碼不對時不再一直試（會被雲端版鎖定），等使用者重新輸入。
  if (readJson(statusFile).blocked) return 'waiting for a new password';
  let cookie, answer;
  try {
    cookie = await login(config.url, decrypt(config.secret));
    answer = await sync(config, cookie);
  } catch (error) {
    if (!error.permanent && !isDue(config)) return 'offline';   // 沒網路，但也還不到備份時間
    recordFailure(error); throw error;
  }
  config = adopt(config, answer);
  const due = isDue(config);
  if (!due && !answer?.run_pending) return 'nothing to do';
  const result = await backupNow(config, due ? 'auto' : 'manual', cookie, answer?.run_pending ? answer.run.id : undefined);
  return `ok ${result.name}`;
}

// Windows 排程：每 15 分鐘一次，電腦開著並登入時才會執行。
function schedule() {
  if (process.env.RENT_NO_SCHEDULE) return;
  powershell(`$a=New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"' + $env:RENT_VBS + '"'); $t=New-ScheduledTaskTrigger -Once -At ([datetime]::Today) -RepetitionInterval (New-TimeSpan -Minutes 15); $s=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10); Register-ScheduledTask -TaskName '${TASK}' -Action $a -Trigger $t -Settings $s -Description 'R.E.N.T: download the cloud data to this computer' -Force | Out-Null`,
    { env: { RENT_VBS: path.join(__dirname, 'cloud-backup.vbs') } });
}

function publicState() {
  const { secret, ...config } = readConfig();
  return { ...config, password_set: Boolean(secret), status: readJson(statusFile), files: listFiles(config.folder).slice(0, 20).map(({ at, ...file }) => file) };
}
// 備份資料夾要存在、可寫入、不在網頁資料夾裡；回傳問題說明或空字串。
function folderProblem(location) {
  const dir = path.resolve(location);
  if (!path.isAbsolute(location)) return '備份資料夾請填完整路徑，例如 D:\\備份';
  let exists = false;
  try { exists = fs.statSync(dir).isDirectory(); } catch (_) { /* 不存在，或磁碟離線 */ }
  if (!exists) return '備份資料夾不存在，請先建立該資料夾';
  const inside = path.relative(path.join(root, 'public'), dir);
  if (!inside || (!inside.startsWith('..') && !path.isAbsolute(inside))) return '不能放在網頁資料夾裡，否則別人可以從網址下載備份';
  const probe = path.join(dir, `.rent-write-test-${process.pid}`);
  try { fs.writeFileSync(probe, ''); fs.rmSync(probe, { force: true }); } catch (_) { return '這個資料夾不能寫入，請換一個'; }
  return '';
}
async function save(input) {
  const old = readConfig();
  const config = { ...old, url: cleanUrl(input.url), folder: String(input.folder || '').trim(), time: String(input.time || ''), keep: Number(input.keep), enabled: input.enabled !== false };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.time)) fail('備份時間格式應為 HH:MM');
  if (!Number.isInteger(config.keep) || config.keep < 1 || config.keep > 365) fail('保留份數應為 1～365');
  if (!config.folder) fail('請選擇備份資料夾');
  const problem = folderProblem(config.folder);
  if (problem) fail(problem);
  // 換了網址就一定要重新輸入密碼：避免把已儲存的密碼送到別的網站。
  if (config.url !== old.url) config.secret = '';
  const password = String(input.password || '');
  if (!password && !config.secret) fail('請輸入雲端版的登入密碼');
  const cookie = await login(config.url, password || decrypt(config.secret));
  if (password) config.secret = encrypt(password);
  await sync(config, cookie, { save: true });
  schedule();
  writeJson(configFile, config);
  if (readJson(statusFile).blocked) writeJson(statusFile, { ...readJson(statusFile), error: '', error_at: '', fails: 0, blocked: false });
  return publicState();
}
// 設定視窗打開時，先拿雲端版上最新的設定；連不上就顯示這台電腦上的副本。
async function freshState() {
  const config = readConfig();
  if (ready(config) && !readJson(statusFile).blocked) { try { adopt(config, await sync(config, await login(config.url, decrypt(config.secret)))); } catch (_) { /* 用副本 */ } }
  return publicState();
}

module.exports = { publicState, save, runBackup, tick, folderProblem };

// 設定視窗用的指令：輸入與輸出都是 JSON；密碼只從標準輸入進來，不會出現在指令列。
const COMMANDS = { state: freshState, save: () => save(JSON.parse(fs.readFileSync(0, 'utf8'))), run: () => runBackup('manual') };
async function runCommand(name) {
  let answer;
  try { answer = await COMMANDS[name](); } catch (error) { answer = { error: error.message }; process.exitCode = 1; }
  process.stdout.write(JSON.stringify(answer));
}

// 排程執行。失敗時 15 分鐘後會自動再試；連續失敗約一小時、或密碼不對時，跳出一次提醒（一天最多一次）。
function alertOnce() {
  const status = readJson(statusFile), today = stamp().slice(0, 10);
  if (process.env.RENT_NO_POPUP || status.alerted === today || !(status.blocked || status.fails >= 4)) return;
  writeJson(statusFile, { ...status, alerted: today });
  const script = `Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.MessageBox]::Show($env:RENT_MESSAGE,'R.E.N.T 雲端備份','OK','Warning')`;
  spawn('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, RENT_MESSAGE: `雲端版資料沒有備份成功。\n\n${status.error}\n\n請點兩下「雲端備份設定」檢查。` } }).unref();
}
if (require.main === module) (async () => {
  if (Object.hasOwn(COMMANDS, process.argv[2] || '')) return runCommand(process.argv[2]);
  try { console.log(await tick()); } catch (error) { console.error(error.message); process.exitCode = 1; alertOnce(); }
})();
