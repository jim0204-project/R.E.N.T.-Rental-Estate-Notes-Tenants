// 發布新版：全部測試都通過，才提高版本號、提交並推送到 GitHub。沒通過就什麼都不推。
//   npm run release -- "這版改了什麼" "第二項" --en "What changed" "Second item"
//   加 --minor 或 --major 提高較大的版本號；加 --dry 只檢查，不提交也不推送
// 說明文件、介紹圖、更新內容都要有中英文；每次發布都會重做介紹圖，一起上傳。
// 倉庫是公開的，所以推送前還會檢查每個檔案：不能有網址、Email、權杖、資料檔，也不能出現真實房客的資料。
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const buildId = require('./build-id');

const root = path.resolve(__dirname, '..');
const VERSION_FILE = path.join(root, 'public', 'version.json');
const KEEP_OLDER = 30;
const SUITES = [['i18n-test.js'], ['smoke-test.js'], ['feature-test.js'], ['smoke-test.js', '--cloud'], ['feature-test.js', '--cloud'], ['cloud-backup-test.js'], ['release-test.js']];

function bump(version, kind) {
  const [a, b, c] = version.split('.').map(Number);
  return kind === 'major' ? `${a + 1}.0.0` : kind === 'minor' ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
}
const nextRelease = (current, version, date, notes, notes_en = []) => ({ version, date, notes, notes_en, older: [{ version: current.version, date: current.date, notes: current.notes, notes_en: current.notes_en || [] }, ...(current.older || [])].slice(0, KEEP_OLDER) });

const DATA_FILE = /\.(db|sqlite3?|xlsx?|csv|zip|bak|pem|key)$|(^|\/)(config\.json|cloud-backup\.json|\.dev\.vars|\.env|rent-(cloud|backup)-[^/]*\.json|RENT-備份-[^/]*\.json)$|^(backups|landlords|logs|runtime)\//i;
const SECRETS = [
  [/https?:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i, '雲端網址'], [/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net/i, 'Tailscale 網址'],
  [/[\w.+-]+@(gmail|yahoo|hotmail|outlook|icloud)\.[a-z.]+/i, 'Email'], [/[A-Z]:[\\/]+Users[\\/]+[^\\/\s%$"']+/i, '電腦使用者路徑'],
  [/gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|BEGIN [A-Z ]*PRIVATE KEY|\b\d{8,10}:[A-Za-z0-9_-]{35}\b/, '權杖或私鑰'],
];
// files：[{ name, text }]；real：真實資料裡的字串。回傳問題清單，不會印出真實資料的內容。
function problems(files, real = new Set()) {
  const found = [];
  for (const { name, text } of files) {
    if (DATA_FILE.test(name)) found.push(`${name}：資料或設定檔`);
    for (const [pattern, label] of SECRETS) if (pattern.test(text)) found.push(`${name}：${label}`);
    for (const value of real) if (text.includes(value)) { found.push(`${name}：含有真實房客或房源的資料`); break; }
  }
  return found;
}
// 從這台電腦的資料庫與最新一份雲端備份，收集不能外流的內容。
const PRIVATE_COLUMN = /name|phone|national_id|id_number|social|address|token|chat_id/i;
function collect(tables, into) {
  for (const [table, rows] of Object.entries(tables)) {
    if (!/tenant|lease|propert|setting|guarantor|contact/i.test(table)) continue;
    const settings = /settings$/.test(table);
    for (const row of rows) for (const [column, value] of Object.entries(row)) {
      if (settings && column !== 'value') continue;
      const text = String(value ?? '').trim(), label = settings ? String(row.key || '') : column;
      const long = /^[\x20-\x7e]*$/.test(text) ? 7 : 3;   // 英數字要夠長才算，避免把房號、數字當成個資
      if (PRIVATE_COLUMN.test(label) && text.length >= long) into.add(text);
    }
  }
}
function realData() {
  const values = new Set(), sources = [];
  const local = path.join(root, 'apartment.db');
  if (fs.existsSync(local)) {
    const db = require('better-sqlite3')(local, { readonly: true });
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(x => x.name);
    collect(Object.fromEntries(names.map(name => [name, db.prepare(`SELECT * FROM "${name}"`).all()])), values);
    db.close(); sources.push('本機資料庫');
  }
  try {
    const { folder } = JSON.parse(fs.readFileSync(path.join(root, 'cloud-backup.json'), 'utf8'));
    const latest = fs.readdirSync(folder).filter(name => /^rent-cloud-.*\.json$/.test(name)).sort().pop();
    const backup = JSON.parse(fs.readFileSync(path.join(folder, latest), 'utf8'));
    if (backup.tables) { collect(backup.tables, values); sources.push('最新的雲端備份'); }
  } catch (_) { /* 沒有設定雲端備份，或備份有加密 */ }
  return { values, sources };
}

// 中英文要成對：每份說明、每張圖都有兩種語言，章節數一樣，圖也都有放進對應的 README。回傳缺少的項目。
function languageGaps(files) {
  const text = new Map(files.map(file => [file.name, file.text])), gaps = [];
  const sections = name => (text.get(name).match(/^## /gm) || []).length;
  const pair = (zh, en) => {
    if (!text.has(zh) || !text.has(en)) gaps.push(`${text.has(zh) ? en : zh}：沒有這個檔案`);
    else if (zh.endsWith('.md') && sections(zh) !== sections(en)) gaps.push(`${zh} 和 ${en}：章節數不一樣`);
  };
  pair('README.md', 'README.en.md');
  for (const base of new Set([...text.keys()].filter(name => /^docs\/.*\.md$/.test(name)).map(name => name.replace(/(\.zh-TW)?\.md$/, '')))) pair(`${base}.zh-TW.md`, `${base}.md`);
  for (const base of new Set([...text.keys()].filter(name => /^[^/]+\.png$/.test(name)).map(name => name.replace(/( English)?\.png$/, '')))) {
    pair(`${base}.png`, `${base} English.png`);
    for (const [readme, image] of [['README.md', `${base}.png`], ['README.en.md', `${base} English.png`]]) if (!(text.get(readme) || '').includes(`src="${encodeURIComponent(image)}"`)) gaps.push(`${readme}：沒有放 ${image}`);
  }
  return gaps;
}

function git(...args) {
  const result = spawnSync('git', ['-C', root, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', maxBuffer: 1e8, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
  if (result.status !== 0) throw new Error(`git ${args[0]} 失敗：${result.stderr.trim()}`);
  return result.stdout.trim();
}
const runSuite = args => new Promise(resolve => {
  const child = spawn(process.execPath, [path.join(__dirname, args[0]), ...args.slice(1)], { cwd: root });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  child.on('exit', code => { console.log(`${code === 0 ? '✓' : '✗'} ${args.join(' ')}`); resolve({ ok: code === 0, name: args.join(' '), output }); });
});

async function main() {
  const args = process.argv.slice(2), dry = args.includes('--dry'), split = args.includes('--en') ? args.indexOf('--en') : args.length;
  const notes = args.slice(0, split).filter(a => !a.startsWith('--')), english = args.slice(split).filter(a => !a.startsWith('--'));
  const before = fs.readFileSync(VERSION_FILE, 'utf8');
  let committed = false;
  try {
    if (!notes.length && !dry) throw new Error('請寫這版改了什麼，例如：npm run release -- "修正電費計算"');
    if (notes.length !== english.length) throw new Error('更新內容要有中英文，項數一樣，例如：npm run release -- "修正電費計算" --en "Fixed the electricity charge"');
    if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') throw new Error('只能從 main 發布');
    if (!/@users\.noreply\.github\.com$/.test(git('config', 'user.email'))) throw new Error('提交者的信箱會公開。請先設成 GitHub 的 noreply 信箱：git config user.email');
    git('fetch', '-q', 'origin');
    if (git('branch', '-r', '--list', 'origin/main') && git('rev-list', '--count', 'HEAD..origin/main') !== '0') throw new Error('GitHub 上有這裡沒有的修改，請先 git pull');

    const current = JSON.parse(before);
    const version = bump(current.version, args.includes('--major') ? 'major' : args.includes('--minor') ? 'minor' : '');
    if (!dry) fs.writeFileSync(VERSION_FILE, `${JSON.stringify(nextRelease(current, version, new Date().toLocaleDateString('sv-SE'), notes, english), null, 2)}\n`);
    buildId.stamp(root);

    const lint = spawnSync(process.execPath, [path.join(__dirname, 'check-syntax.js')], { cwd: root, stdio: 'inherit' });
    if (lint.status !== 0) throw new Error('語法檢查沒有通過');
    // 介紹圖用這一版的畫面重做；畫面沒變，圖就完全一樣，不會多出修改。
    const failed = (await Promise.all([...SUITES, ...(dry ? [] : [['cover/make.js']])].map(runSuite))).filter(r => !r.ok);
    if (failed.length) { for (const f of failed) console.error(`\n--- ${f.name}\n${f.output.slice(-1500)}`); throw new Error('測試沒有通過'); }

    git('add', '-A');
    const files = git('ls-files').split('\n').map(name => ({ name, text: /^public\/vendor\/|\.(png|ico|gz)$|^package-lock\.json$/.test(name) ? '' : fs.readFileSync(path.join(root, name), 'utf8') }));
    const gaps = languageGaps(files);
    if (gaps.length) { git('reset', '-q'); throw new Error(`中英文沒有成對：\n  ${gaps.join('\n  ')}`); }
    console.log('✓ 說明與介紹圖中英文都有');
    const real = realData();
    const bad = problems(files, real.values);
    if (bad.length) { git('reset', '-q'); throw new Error(`這些內容不能放上公開倉庫：\n  ${bad.join('\n  ')}`); }
    console.log(`✓ 個資檢查：${files.length} 個檔案（比對了${real.sources.join('、') || '一般規則'}）`);

    if (dry) { git('reset', '-q'); console.log('檢查全部通過，沒有提交也沒有推送。'); return; }
    git('commit', '-q', '-m', `${version}：${notes.join('；')}${process.env.RELEASE_TRAILER ? `\n\n${process.env.RELEASE_TRAILER}` : ''}`);
    committed = true;
    git('push', '-q', 'origin', 'main');
    console.log(`已推送 ${version} 版。`);
  } catch (error) {
    if (!committed) { fs.writeFileSync(VERSION_FILE, before); buildId.stamp(root); }
    console.error(committed ? `已提交但沒有推送：${error.message}` : `沒有發布：${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { bump, nextRelease, problems, collect, languageGaps };
if (require.main === module) main();
