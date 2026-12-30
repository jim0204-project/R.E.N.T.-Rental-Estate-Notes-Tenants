// 發布檢查的測試：版本號、更新內容的累積、公開前的個資檢查。
const { bump, nextRelease, problems, collect } = require('./release');
let checks = 0;
const check = (ok, message) => { checks += 1; if (!ok) throw new Error(message); };

check(bump('1.2.9') === '1.2.10' && bump('1.2.9', 'minor') === '1.3.0' && bump('1.2.9', 'major') === '2.0.0', 'version bump');
let release = { version: '1.0.0', date: '2026-01-01', notes: ['a'] };
for (let i = 1; i <= 40; i += 1) release = nextRelease(release, `1.0.${i}`, '2026-01-02', [`n${i}`]);
check(release.version === '1.0.40' && release.older.length === 30 && release.older[0].version === '1.0.39' && !release.older[0].older, 'older notes are kept, newest first, up to 30');

const file = (name, text = '') => problems([{ name, text }]).length;
for (const name of ['apartment.db', 'config.json', 'backups/a.json', 'rent-cloud-2026-01-01.json', 'x/表.xlsx', '.dev.vars', 'RENT-備份-2026-01-01.json']) check(file(name) === 1, `data file must be blocked: ${name}`);
for (const name of ['README.md', 'public/version.json', 'core/api.js', 'package.json']) check(file(name) === 0, `normal file must pass: ${name}`);
// 測試字串拆開寫，這個檔案自己才不會被擋下。
for (const text of [`https://rent.someone${'.workers'}.dev`, `me${'@'}gmail.com`, `C:${'\\'}Users${'\\'}Someone${'\\'}x`, `ghp${'_'}${'a'.repeat(36)}`, `123456789${':'}${'A'.repeat(35)}`]) check(file('a.md', text) === 1, 'private text must be blocked');
for (const text of ['https://rent.你的帳號.workers.dev', 'https://<your-address>.workers.dev', '%USERPROFILE%']) check(file('a.md', text) === 0, `placeholder must pass: ${text}`);

const real = new Set();
collect({ tenants: [{ id: 1, name: '測試甲', phone: '0900123456', note: '一般備註' }], rooms: [{ name: '不該收集' }], properties: [{ name: 'A1' }], app_settings: [{ key: 'telegram_bot_token', value: 'secret-token-value' }, { key: 'backup_time', value: 'not-private-1' }] }, real);
check(real.has('測試甲') && real.has('0900123456') && real.has('secret-token-value') && real.size === 3, `only private columns are collected: ${real.size}`);
const hit = problems([{ name: 'a.js', text: 'x 測試甲 y' }], real);
check(hit.length === 1 && !hit[0].includes('測試甲'), 'real data is reported without printing it');
console.log(`release ok: ${checks} checks`);
