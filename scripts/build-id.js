// 程式代碼：把會放上 Cloudflare 的檔案（cloud/、core/、public/、wrangler.jsonc）算成一個短代碼，寫進 cloud/build.js。
// 網站的 /api/health 會回報它，用來確認「某個網站跑的，是不是這個資料夾裡的這一版程式」（部署後核對用）。
// 改過這些檔案之後執行 node scripts/build-id.js（或 npm run stamp）；npm run lint 會檢查有沒有忘記。
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PARTS = ['cloud', 'core', 'public', 'wrangler.jsonc'];
const STAMP = 'cloud/build.js';

function listFiles(base) {
  const files = [];
  const walk = relative => {
    const stat = fs.statSync(path.join(base, relative));
    if (!stat.isDirectory()) { files.push(relative); return; }
    for (const name of fs.readdirSync(path.join(base, relative))) walk(`${relative}/${name}`);
  };
  for (const part of PARTS) walk(part);
  return files.sort();
}
// 代碼不包含 cloud/build.js 自己。
function fingerprint(base) {
  const hash = crypto.createHash('sha256');
  for (const file of listFiles(base)) {
    if (file === STAMP) continue;
    const data = fs.readFileSync(path.join(base, file));
    hash.update(`${file}\0${data.length}\0`);
    hash.update(data);
  }
  return hash.digest('hex').slice(0, 12);
}
function stamped(base) {
  try { return (/'([0-9a-f]{12})'/.exec(fs.readFileSync(path.join(base, STAMP), 'utf8')) || [])[1] || ''; } catch (_) { return ''; }
}
function stamp(base) {
  const id = fingerprint(base);
  if (stamped(base) !== id) fs.writeFileSync(path.join(base, STAMP), `// 這一版程式的代碼，由 node scripts/build-id.js 產生，請勿手動修改。\nmodule.exports = '${id}';\n`);
  return id;
}
// 把要部署的檔案複製一份到 target。
function copyTo(base, target) {
  for (const file of listFiles(base)) {
    fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    fs.copyFileSync(path.join(base, file), path.join(target, file));
  }
}

module.exports = { fingerprint, stamped, stamp, copyTo };
if (require.main === module) console.log(`build ${stamp(path.resolve(__dirname, '..'))}`);
