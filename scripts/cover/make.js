// 重做四張介紹圖：示範資料開系統 → 截手機畫面 → 套進 cover-zh／cover-en／poster-zh／poster-en.html → 存到專案最上層。
// 改文字就改那四個 html，再執行：node scripts/cover/make.js（需要 Windows 的 Edge）
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const { pathToFileURL } = require('url');
const root = path.join(__dirname, '..', '..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rent-cover-')), shots = path.join(dir, 'shots');
const PORTS = { zh: '7993', en: '7996' }, children = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(shots);

const demo = lang => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(__dirname, 'demo.js'), lang, PORTS[lang], dir], { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  child.stdout.on('data', text => { if (String(text).includes('ready')) resolve(); });
  child.on('exit', code => reject(new Error(`示範系統 ${lang} 沒開成（${code}）`)));
});

async function browser(port) {
  const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(dir, `edge-${port}`)}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  children.push(edge);
  let target;
  for (let i = 0; i < 60 && !target; i += 1) { await sleep(250); try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); } catch {} }
  if (!target) throw new Error('Edge 沒有啟動');
  const ws = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map();
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = event => { const message = JSON.parse(event.data), task = waiting.get(message.id); if (!task) return; waiting.delete(message.id); if (message.error) task.reject(new Error(message.error.message)); else task.resolve(message.result); };
  let id = 0;
  const send = (method, params = {}) => new Promise((resolve, reject) => { id += 1; waiting.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  const run = async code => { const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true }); if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text); return result.value; };
  const open = async (url, width, height, scale, mobile = false) => { await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile }); await send('Page.navigate', { url }); await sleep(2000); };
  const shoot = async clip => (await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: Boolean(clip), ...(clip && { clip: { ...clip, scale: 1 } }) })).data;
  // 無畫面模式偶爾會拍到拼貼錯亂的圖：連續兩張一樣才採用。
  const save = async (file, clip) => {
    let last = await shoot(clip);
    for (let i = 0; i < 6; i += 1) { await sleep(300); const next = await shoot(clip); if (next === last) return fs.writeFileSync(file, Buffer.from(next, 'base64')); last = next; }
    throw new Error(`畫面一直在變，沒辦法截圖：${path.basename(file)}`);
  };
  await send('Page.enable');
  return { send, run, open, save, close: () => { ws.close(); edge.kill(); } };
}

async function screens(lang, port) {
  const b = await browser(port), base = `http://127.0.0.1:${PORTS[lang]}`, phone = url => b.open(base + url, 390, 800, 3, true);
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: fs.readFileSync(path.join(__dirname, 'clock.js'), 'utf8') });
  await phone('/mobile.html');
  await b.run(`localStorage.setItem('rent_theme', 'light'); localStorage.setItem('rent_mode', 'manager'); localStorage.setItem('rent_lang', '${lang}');`);
  for (const tab of ['home', 'meter', 'billing']) { await phone(`/mobile.html?t=${tab}#${tab}`); await b.save(path.join(shots, `${tab}-${lang}.png`)); }
  await phone('/landlord');
  await b.save(path.join(shots, `landlord-${lang}.png`));
  // 公告單：直接拿「存成圖片」產生的那張圖。
  await b.open(`${base}/meter-notice?ym=2027-01&property_id=1`, 1100, 1400, 1);
  for (const look of ['classic', 'blue']) {
    const data = await b.run(`
      const done = new Promise(resolve => { const original = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) { HTMLCanvasElement.prototype.toBlob = original; resolve(this.toDataURL('image/png')); return original.call(this, callback, ...rest); }; });
      HTMLAnchorElement.prototype.click = function () {};
      document.querySelector('[data-look=${look}]').click();
      await new Promise(r => setTimeout(r, 300));
      document.querySelector('#n-image').click();
      return done;`);
    fs.writeFileSync(path.join(shots, `notice-${look}-${lang}.png`), Buffer.from(data.split(',')[1], 'base64'));
    await sleep(1200);
  }
  b.close();
}

async function picture(name, out, width, port) {
  const page = path.join(dir, `${name}.html`), b = await browser(port);
  fs.writeFileSync(page, fs.readFileSync(path.join(__dirname, `${name}.html`), 'utf8').replaceAll('../../public/', `${pathToFileURL(path.join(root, 'public'))}/`));
  await b.open(pathToFileURL(page).href, width, 640, 2);
  const broken = await b.run('return [...document.images].filter(image => !image.naturalWidth).map(image => image.src);');
  if (broken.length) throw new Error(`${name} 缺圖：${broken}`);
  const height = await b.run('return Math.floor(document.body.getBoundingClientRect().height);');
  await b.save(path.join(root, out), { x: 0, y: 0, width, height });
  b.close();
  console.log(`${out}（${width * 2}×${height * 2}）`);
}

(async () => {
  await Promise.all([demo('zh'), demo('en')]);
  await Promise.all([screens('zh', 9333), screens('en', 9334)]);
  await Promise.all([picture('cover-zh', 'R.E.N.T 封面圖.png', 1280, 9335), picture('cover-en', 'R.E.N.T 封面圖 English.png', 1280, 9336), picture('poster-zh', 'R.E.N.T 介紹圖.png', 1080, 9337), picture('poster-en', 'R.E.N.T 介紹圖 English.png', 1080, 9338)]);
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  for (const child of children) { child.removeAllListeners('exit'); child.kill(); }
  await sleep(1500);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch {}
  process.exit();
});
