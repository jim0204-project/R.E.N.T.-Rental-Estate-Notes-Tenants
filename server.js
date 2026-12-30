// R.E.N.T 電腦版伺服器（Node + Express + 本機 SQLite）。
// 商業邏輯與 API 都在 core/api.js，和雲端版（cloud/worker.js）共用；這裡只放「這台電腦」才有的部分：
// 靜態檔、手機導向、備份到資料夾、區網／Tailscale 網址、排程。
const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const db = require('./db');
const createApi = require('./core/api');
const { SCHEMA_VERSION } = require('./core/schema');
const { isBackupDue } = require('./core/backup-schedule');
const cloudBackup = require('./scripts/cloud-backup');

const app = express();
app.use(express.json({ limit: '50mb' }));

const PUBLIC_DIR = path.join(__dirname, 'public');
const MOBILE_UA = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i;
// 手機開首頁一律進手機介面（/m），不用選版本。
app.get('/', (req, res, next) => (MOBILE_UA.test(String(req.headers['user-agent'] || '')) ? res.redirect('/m') : next()));
app.get('/m', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'mobile.html'));
});
// 房東模式：只看出租狀況與收款進度的精簡畫面（電腦、手機共用一頁）。
app.get('/landlord', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'landlord.html'));
});
// 電費公告單：A4 一張，印出來貼公告欄。
app.get('/meter-notice', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'meter-notice.html'));
});
// 靜態檔一律重新驗證（ETag），更新程式後手機與電腦立刻拿到新版。
app.use(express.static(PUBLIC_DIR, { setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));

let configPort = null;
let configTailscaleUrl = '';
// config.json 的 tailscaleUrl：若這台電腦是用 `tailscale serve` 對外（HTTPS），設定頁就顯示這個網址。
try { const config = require('./config.json'); configPort = config.port; configTailscaleUrl = String(config.tailscaleUrl || '').replace(/\/+$/, ''); } catch (_) {}
const PORT = Number(process.env.PORT || configPort || 7878);

const pad = n => String(n).padStart(2, '0');
const localNow = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const localToday = () => localNow().slice(0, 10);

// --- 備份：把資料庫完整複製到備份資料夾（可設定成雲端硬碟的同步資料夾）---
const DEFAULT_BACKUP_DIR = path.join(__dirname, 'backups');
const AUTO_BACKUP_PATTERN = /^apartment_\d{4}-\d{2}-\d{2}\.db$/;
const validDir = dir => { try { return fs.statSync(dir).isDirectory(); } catch (_) { return false; } };
function backupDir(settings) {
  const custom = String(settings.backup_location || '').trim();
  return custom && validDir(custom) ? custom : DEFAULT_BACKUP_DIR;
}
let lastBackupError = '';
function listBackups(settings) {
  const dir = backupDir(settings);
  let files = [];
  try { files = fs.readdirSync(dir).filter(name => /^apartment_.*\.db$/.test(name)); } catch (_) {}
  return {
    dir, custom_location_ok: dir !== DEFAULT_BACKUP_DIR, location: String(settings.backup_location || ''), default_dir: DEFAULT_BACKUP_DIR,
    time: settings.backup_time || '03:00',
    files: files.map(name => { const stat = fs.statSync(path.join(dir, name)); return { name, size: stat.size, modified: new Date(stat.mtimeMs).toLocaleString('sv-SE'), auto: AUTO_BACKUP_PATTERN.test(name) }; }).sort((a, b) => b.modified.localeCompare(a.modified)),
    auto_backup: settings.auto_backup !== '0', keep: Number(settings.backup_keep) || 14, last_error: lastBackupError,
  };
}
async function runBackup(kind, settings) {
  const dir = backupDir(settings);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = kind === 'auto' ? localToday() : `${localToday()}_${localNow().slice(11).replace(/:/g, '')}`;
  const file = path.join(dir, `apartment_${stamp}.db`);
  // 先寫到暫存檔、完成後才改名：雲端硬碟不會同步到寫一半的檔案，失敗也不會弄壞原本那份。
  const partial = `${file}.partial`;
  try { await db.backup(partial); fs.renameSync(partial, file); } catch (error) { fs.rmSync(partial, { force: true }); throw error; }
  if (kind === 'auto') {
    const keep = Math.min(365, Math.max(1, Number(settings.backup_keep) || 14));
    const autos = fs.readdirSync(dir).filter(name => AUTO_BACKUP_PATTERN.test(name)).sort();
    for (const name of autos.slice(0, Math.max(0, autos.length - keep))) fs.rmSync(path.join(dir, name), { force: true });
  }
  return { file, name: path.basename(file), size: fs.statSync(file).size };
}

// --- 在網頁上選備份資料夾：只列出資料夾名稱，不列檔案 ---
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
function listFolders(target) {
  if (!target) {
    const home = os.homedir();
    const places = [['OneDrive', process.env.OneDrive], ['桌面', path.join(home, 'Desktop')], ['文件', path.join(home, 'Documents')]].filter(([, dir]) => dir && validDir(dir));
    const drives = process.platform === 'win32' ? [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => `${letter}:\\`).filter(validDir) : ['/'];
    return { path: '', parent: null, folders: [...places.map(([name, dir]) => ({ name, path: dir })), ...drives.map(dir => ({ name: dir, path: dir }))] };
  }
  const dir = path.resolve(String(target));
  if (!validDir(dir)) fail('找不到這個資料夾', 404);
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { fail('沒有權限開啟這個資料夾', 403); }
  const folders = entries.filter(entry => entry.isDirectory() && !/^[.$]|^System Volume Information$/i.test(entry.name))
    .map(entry => ({ name: entry.name, path: path.join(dir, entry.name) })).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant', { numeric: true }));
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? '' : parent, folders };
}
function createFolder(parent, name) {
  const clean = String(name || '').trim();
  if (!clean || /[\\/:*?"<>|]|^\.+$|\.$/.test(clean)) fail('資料夾名稱不能空白，也不能包含 \\ / : * ? " < > |');
  if (!parent || !validDir(parent)) fail('找不到上層資料夾', 404);
  const dir = path.join(path.resolve(String(parent)), clean);
  try { fs.mkdirSync(dir); } catch (error) { if (error.code !== 'EEXIST') fail('無法在這裡建立資料夾（沒有權限）', 403); }
  return { path: dir };
}
// 可以用來放備份就回傳空字串，否則回傳原因。
const locationProblem = cloudBackup.folderProblem;

function networkInfo() {
  const lan = [], tailscale = [];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) {
    if (i.family !== 'IPv4' || i.internal) continue;
    const ip = i.address;
    if (ip.startsWith('127.') || ip.startsWith('169.254.')) continue;
    const oct = ip.split('.').map(Number);
    if (oct[0] === 100 && oct[1] >= 64 && oct[1] <= 127) tailscale.push(ip); else lan.push(ip);
  }
  const rank = ip => ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : (/^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  lan.sort((a, b) => rank(a) - rank(b));
  return {
    localFrontendUrl: `http://localhost:${PORT}`, loopbackUrl: `http://127.0.0.1:${PORT}`, apiBase: `http://localhost:${PORT}`,
    mobilePath: '/m', lanMobileUrl: lan[0] ? `http://${lan[0]}:${PORT}/m` : null,
    tailscaleMobileUrl: configTailscaleUrl ? `${configTailscaleUrl}/m` : (tailscale[0] ? `http://${tailscale[0]}:${PORT}/m` : null),
    lanUrl: lan[0] ? `http://${lan[0]}:${PORT}` : null, tailscaleFrontendUrl: configTailscaleUrl || (tailscale[0] ? `http://${tailscale[0]}:${PORT}` : null),
    tailscaleViaServe: Boolean(configTailscaleUrl),
    tailscaleBackendApi: 'same-origin', port: PORT, detectedIps: { lan, tailscale },
  };
}

const platform = {
  kind: 'local',
  now: localNow,
  today: localToday,
  nowSql: "datetime('now','localtime')",
  health: () => ({ platform: 'local', port: PORT, pid: process.pid }),
  sendPage: (res, name) => res.sendFile(path.join(PUBLIC_DIR, name)),
  xlsx: () => require('xlsx'),
  telegramApiBase: process.env.TELEGRAM_API_BASE || '',
  backups: { list: listBackups, run: runBackup, locationProblem, folders: listFolders, createFolder, beforeRestore: settings => runBackup('manual', settings) },
  networkInfo,
};

// --- 把雲端版的資料備份到這台電腦（實際的每日執行由 Windows 排程負責，見 scripts/cloud-backup.js）---
const answer = action => (req, res, next) => Promise.resolve().then(() => action(req)).then(result => res.json(result)).catch(next);
app.get('/api/cloud-backup', answer(() => cloudBackup.publicState()));
app.put('/api/cloud-backup', answer(req => cloudBackup.save(req.body || {})));
app.post('/api/cloud-backup/run', answer(() => cloudBackup.runBackup('manual')));

// 本機版的更新：畫面會自己比對 GitHub 上的版本並通知，要不要更新由使用者決定（再點兩下安裝檔）。
app.get('/api/update', (req, res) => res.json({ how: 'installer', version: JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'version.json'), 'utf8')).version, wanted: null }));

// 讓核心知道「有資料被改了」（決定提醒要不要整批重算）；要排在所有 API 路由之前。
let api = null;
app.use((req, res, next) => { if (api) api.noteRequest(req.method, req.path); next(); });
api = createApi({ app, db, platform });

// 每分鐘檢查一次是否到了設定的備份時間；失敗的話隔 10 分鐘再試。
const AUTO_BACKUP_ENABLED = !process.env.APARTMENT_DB_PATH || process.env.RENT_TEST_AUTO_BACKUP === '1';
let backupRunning = false, backupRetryAt = 0;
async function autoBackupTick() {
  if (!AUTO_BACKUP_ENABLED || backupRunning || Date.now() < backupRetryAt) return;
  backupRunning = true;
  try {
    const settings = api.getSettingsMap();
    if (settings.auto_backup === '0') { lastBackupError = ''; return; }
    const dir = backupDir(settings);
    let latest = 0;
    try { for (const name of fs.readdirSync(dir)) if (AUTO_BACKUP_PATTERN.test(name)) latest = Math.max(latest, fs.statSync(path.join(dir, name)).mtimeMs); } catch (_) {}
    if (!isBackupDue(new Date(), settings.backup_time || '03:00', latest)) return;
    await runBackup('auto', settings);
    lastBackupError = '';
  } catch (error) {
    lastBackupError = error.message; backupRetryAt = Date.now() + 10 * 60 * 1000;
    console.error('自動備份失敗：', error.message);
  } finally { backupRunning = false; }
}

app.listen(PORT, () => {
  console.log(`R.E.N.T 套房管理系統 http://localhost:${PORT}（資料庫結構 v${SCHEMA_VERSION}）`);
  const testing = process.env.RENT_TEST_AUTO_BACKUP === '1';
  setTimeout(autoBackupTick, testing ? 500 : 15000).unref();
  setInterval(autoBackupTick, testing ? 500 : 60 * 1000).unref();
  setTimeout(api.telegramTick, 30000).unref();
  setInterval(api.telegramTick, 5 * 60 * 1000).unref();
});

module.exports = app;
