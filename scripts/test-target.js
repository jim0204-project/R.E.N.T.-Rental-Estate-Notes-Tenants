// 測試要打的對象：預設是電腦版（node server.js）；
// 設定環境變數 RENT_TEST_TARGET=cloud 時，改成啟動 Cloudflare 的本機模擬器跑雲端版（cloud/worker.js）。
// 兩邊跑的是同一套測試，用來確認雲端版和電腦版行為一致。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const cloud = (process.env.RENT_TEST_TARGET === 'cloud' || process.argv.includes('--cloud'));
const root = path.resolve(__dirname, '..');
let stateDir = '';

function startTarget({ port, tempDb, env = {} }) {
  let child;
  if (cloud) {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rent-cloud-test-'));
    const args = [path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', stateDir, '--show-interactive-dev-session=false'];
    for (const [key, value] of Object.entries(env)) args.push('--var', `${key}:${value}`);
    // 正式環境的 Cloudflare 機器是 UTC；測試時也用 UTC，才抓得到時區相關的錯誤。
    child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, TZ: 'UTC', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
  } else {
    child = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, APARTMENT_DB_PATH: tempDb, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; if (!cloud) process.stderr.write(chunk); });
  child.on('exit', code => { if (code && cloud) process.stderr.write(stderr.slice(-2000)); });
  return child;
}

// 雲端版要先登入；測試密碼是 .dev.vars 裡隨機產生的本機專用值。
async function authHeaders(base) {
  if (!cloud) return {};
  const password = /^APP_PASSWORD=(.*)$/m.exec(fs.readFileSync(path.join(root, '.dev.vars'), 'utf8'))[1].trim();
  const response = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  if (!response.ok) throw new Error(`cloud login failed [${response.status}]`);
  return { Cookie: String(response.headers.get('set-cookie')).split(';')[0] };
}

function stopTarget(child) {
  if (!child) return;
  // wrangler 會再開子行程（workerd）；Windows 上要連同子行程一起結束。
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill();
  if (stateDir) setTimeout(() => { try { fs.rmSync(stateDir, { recursive: true, force: true }); } catch (_) {} }, 1500);
}

module.exports = { cloud, startTarget, authHeaders, stopTarget, healthAttempts: cloud ? 600 : 40 };
