// 測試「雲端版自動備份到這台電腦」：對本機的假雲端網站，不碰正式設定、不建立 Windows 排程。
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rent-cloud-backup-test-'));
const folder = path.join(temp, '我的雲端硬碟');
fs.mkdirSync(folder);
Object.assign(process.env, { RENT_CLOUD_BACKUP_DIR: temp, RENT_NO_SCHEDULE: '1', RENT_NO_POPUP: '1' });
const backup = require('./cloud-backup');
const createPcBackup = require('../cloud/pc-backup');
// 假雲端網站的設定部分直接用雲端版真正的程式，只把資料庫換成一個變數。
let stored = null, agentMissing = false;
const cloud = createPcBackup({ exec: (query, key, value) => { if (query.startsWith('INSERT')) stored = value; return { toArray: () => (stored ? [{ value: stored }] : []) }; } }, () => '2026-01-01 00:00:00');
const ask = (method, route, body) => { const answer = cloud.handle(method, `/api/pc-backup${route}`, body); if (answer.status !== 200) throw new Error(answer.data.error); return answer.data; };
const AUTO = /^rent-cloud-\d{4}-\d\d-\d\d\.json$/;
let password = 'test-密碼-"\'$1';
const good = { app: 'R.E.N.T', format: 1, tables: { properties: [{ id: 1 }], rooms: [{ id: 1, name: '套房' }] } };
let reply = good, logins = 0, checks = 0;
const check = (ok, message) => { if (!ok) throw new Error(message); checks += 1; };
const refuse = async (action, words, message) => { try { await action(); } catch (error) { return check(error.message.includes(words), `${message}: ${error.message}`); } throw new Error(message); };
const site = http.createServer((req, res) => {
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/login') {
      logins += 1;
      if (JSON.parse(raw).password !== password) { res.statusCode = 401; return res.end('{"error":"密碼不正確"}'); }
      res.setHeader('Set-Cookie', 'rent_session=ok; Path=/'); return res.end('{"ok":true}');
    }
    if (req.headers.cookie !== 'rent_session=ok') { res.statusCode = 401; return res.end('{"error":"請先登入"}'); }
    if (req.url.startsWith('/api/pc-backup')) {
      const answer = agentMissing ? { status: 404, data: { error: '找不到' } } : cloud.handle(req.method, req.url, JSON.parse(raw));
      res.statusCode = answer.status; return res.end(JSON.stringify(answer.data));
    }
    res.end(JSON.stringify(reply));
  });
});
async function main() {
  await new Promise(resolve => site.listen(0, resolve));
  const url = `http://127.0.0.1:${site.address().port}`;
  const base = { url: `${url}/m`, folder, time: '03:00', keep: 2, enabled: true };
  await refuse(() => backup.save(base), '密碼', 'password is required the first time');
  await refuse(() => backup.save({ ...base, password: 'wrong' }), '密碼不正確', 'a wrong password must not be saved');
  check(!backup.publicState().password_set, 'nothing may be stored after a refused save');
  await refuse(() => backup.save({ ...base, password, url: 'http://example.test' }), 'https', 'plain http must be refused');
  await refuse(() => backup.save({ ...base, password, time: '3am' }), 'HH:MM', 'bad time must be refused');
  await refuse(() => backup.save({ ...base, password, folder: path.join(temp, '沒有這個') }), '不存在', 'a missing folder must be reported');
  await refuse(() => backup.save({ ...base, password, folder: path.join(__dirname, '..', 'public') }), '網頁資料夾', 'the web folder must be refused');
  const saved = await backup.save({ ...base, password });
  const onDisk = fs.readFileSync(path.join(temp, 'cloud-backup.json'), 'utf8');
  check(saved.password_set && saved.url === url && !JSON.stringify(saved).includes('secret') && !onDisk.includes('密碼'), 'password must be stored encrypted and never returned');
  check(ask('GET', '').settings.folder === folder && ask('GET', '').settings.keep === 2, 'saving on the computer should also save the settings in the cloud');

  const manual = await backup.runBackup('manual');
  check(manual.rooms === 1 && JSON.parse(fs.readFileSync(path.join(folder, manual.name), 'utf8')).tables.rooms[0].name === '套房', 'manual backup should contain the cloud data');
  for (const day of ['2020-01-01', '2020-01-02', '2020-01-03']) { fs.writeFileSync(path.join(folder, `rent-cloud-${day}.json`), '{}'); fs.utimesSync(path.join(folder, `rent-cloud-${day}.json`), new Date(day), new Date(day)); }
  fs.writeFileSync(path.join(folder, '我的檔案.json'), 'keep');
  const run = () => new Promise(resolve => { spawn(process.execPath, [path.join(__dirname, 'cloud-backup.js')], { env: process.env }).on('exit', resolve); });
  check(await run() === 0, 'the scheduled run should succeed');
  const names = fs.readdirSync(folder);
  check(names.filter(name => AUTO.test(name)).length === 2 && names.includes('rent-cloud-2020-01-03.json') && names.includes(manual.name) && names.includes('我的檔案.json'), `only old automatic backups may be deleted: ${names}`);

  // 同一天再跑：不重複下載；雲端看得到電腦回報的結果
  const newest = names.filter(name => AUTO.test(name)).sort().at(-1), written = fs.statSync(path.join(folder, newest)).mtimeMs;
  check(await run() === 0 && fs.statSync(path.join(folder, newest)).mtimeMs === written, 'only one automatic backup per day');
  let seen = ask('GET', '');
  check(seen.connected && seen.report.last_file === newest && seen.report.count === 3 && seen.report.rooms === 1 && seen.report.computer && !seen.report.error, 'the cloud should show what the computer reported');

  // 在雲端版網頁改設定、按「立即備份」：電腦下次來問時照做
  const folder2 = path.join(temp, '新的資料夾');
  ask('PUT', '', { enabled: true, time: '04:40', folder: folder2, keep: 5 });
  check(await run() === 0 && backup.publicState().time === '04:40' && backup.publicState().folder === folder2, 'the computer should follow the settings in the cloud');
  check(fs.readdirSync(folder2).filter(name => AUTO.test(name)).length === 1 && fs.existsSync(path.join(folder, newest)), 'a new folder is created and gets its first backup; the old files stay');
  check(ask('POST', '/run').run_pending, 'the request should wait for the computer');
  check(await run() === 0 && fs.readdirSync(folder2).length === 2 && !ask('GET', '').run_pending, 'the requested backup should run once');
  check(await run() === 0 && fs.readdirSync(folder2).length === 2, 'the same request must not run twice');
  for (const bad of ['\\\\server\\share', 'G:\\a\\..\\b', 'relative', '']) await refuse(async () => ask('PUT', '', { enabled: true, time: '04:40', folder: bad, keep: 5 }), '完整路徑', `folder must be refused: ${bad}`);
  // 關閉自動備份：不下載，但「立即備份」還能用
  ask('PUT', '', { enabled: false, time: '04:40', folder, keep: 2 });
  fs.rmSync(path.join(folder, newest));
  check(await run() === 0 && !fs.existsSync(path.join(folder, newest)), 'nothing is downloaded while switched off');
  ask('PUT', '', { enabled: true, time: '03:00', folder, keep: 2 });
  agentMissing = true;
  check(await run() === 0 && !fs.existsSync(path.join(folder, newest)), 'an older cloud version: keep using the settings on this computer');
  agentMissing = false;
  check(await run() === 0 && fs.existsSync(path.join(folder, newest)), 'switched on again, the missing backup is made');
  // 雲端改過密碼：只試一次就停下來，不會一直試到被鎖定
  const right = password; password = 'changed'; logins = 0;
  check(await run() === 1 && await run() === 0 && await run() === 0 && logins === 1, 'a refused password must not be tried again and again');
  password = right;
  await backup.save({ ...base, password });
  check(!backup.publicState().status.error, 'entering the password again should clear the problem');

  ask('POST', '/run');
  reply = { error: '壞掉了' };
  const today = newest, before = fs.readFileSync(path.join(folder, today), 'utf8');
  check(await run() === 1 && ask('GET', '').report.error.includes('不是備份資料') && fs.readFileSync(path.join(folder, today), 'utf8') === before, 'a bad answer must not replace a good backup');
  check(backup.publicState().status.error.includes('不是備份資料') && backup.publicState().status.last_ok, 'the failure should be shown, keeping the last success');
  check(!fs.readdirSync(folder).some(name => name.endsWith('.partial')), 'no half-written file may be left');
  reply = good;
  logins = 0;
  await refuse(() => backup.save({ ...base, url: url.replace('127.0.0.1', 'localhost') }), '密碼', 'a new address must ask for the password again');
  check(logins === 0, 'the stored password must not be sent to a new address');
  await backup.save({ ...base, time: '04:30', enabled: false });
  check(backup.publicState().time === '04:30' && backup.publicState().password_set, 'other settings can change without the password');
  await backup.runBackup('manual');
  check(!backup.publicState().status.error, 'a later success should clear the error');

  // 設定視窗用的指令
  const command = (name, input) => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, 'cloud-backup.js'), name], { env: process.env });
    let out = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', x => { out += x; });
    child.on('close', code => resolve({ code, ...JSON.parse(out) })); child.stdin.end(input ? JSON.stringify(input) : '');
  });
  const wrong = await command('save', { ...base, password: 'wrong' });
  check(wrong.code === 1 && wrong.error.includes('密碼不正確'), 'the window should be told why saving failed');
  const changed = await command('save', { ...base, time: '05:10', password });
  check(changed.code === 0 && changed.time === '05:10' && !('secret' in changed), 'the window can save the settings');
  const now = await command('state');
  check(now.time === '05:10' && now.folder === folder && now.password_set, 'the window can read the settings');
  const ran = await command('run');
  check(ran.code === 0 && fs.existsSync(path.join(folder, ran.name)), 'the window can back up at once');
  // 雲端設了備份密碼：收到的是加密檔，照樣存下來並回報房間數；內容不完整的不收。
  reply = { app: 'R.E.N.T', encrypted: 1, rooms: 7, properties: 2, data: 'c2VhbGVk' };
  const sealed = await backup.runBackup('manual');
  check(sealed.rooms === 7 && sealed.properties === 2 && JSON.parse(fs.readFileSync(path.join(folder, sealed.name), 'utf8')).data === 'c2VhbGVk', 'an encrypted backup is stored as it is');
  reply = { app: 'R.E.N.T', encrypted: 1, data: '' };
  await refuse(() => backup.runBackup('manual'), '不是備份資料', 'an empty encrypted backup must be refused');
  console.log(`cloud backup ok: ${checks} checks`);
}
main().catch(error => { console.error(`cloud backup failed: ${error.message}`); process.exitCode = 1; }).finally(() => { site.close(); fs.rmSync(temp, { recursive: true, force: true }); });
