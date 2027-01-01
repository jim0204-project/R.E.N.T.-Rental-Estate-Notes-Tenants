// 更新通知，以及「這台裝置」的自動備份（電腦版、手機版共用）。
//   更新：比對 GitHub 上公開的版本檔，有新版就跳通知；要不要更新由使用者決定。
//   備份：Chrome／Edge 可以指定資料夾，開著時每天存一份；iPhone 改用內建的「捷徑」定時抓備份檔。
//   備份密碼：在瀏覽器裡算成金鑰，密碼本身不會送出去。
'use strict';
window.SiteTools = (() => {
  const RELEASE_URL = 'https://raw.githubusercontent.com/jim0204-project/R.E.N.T.-Rental-Estate-Notes-Tenants/main/public/version.json';
  const DAY = 86400000, KEEP_FILES = 30, ITERATIONS = 600000, MIN_PASSWORD = 8;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const localDay = () => new Date().toLocaleDateString('sv-SE');
  const memory = { get: () => { try { return JSON.parse(localStorage.getItem('rent_site') || '{}'); } catch { return {}; } }, set: change => { try { localStorage.setItem('rent_site', JSON.stringify({ ...memory.get(), ...change })); } catch { /* 無痕模式不能存 */ } } };
  // 背景檢查用：失敗（沒網路、還沒登入）就安靜跳過，不打擾畫面。
  const quiet = async (url, options) => { try { const r = await fetch(url, options); return r.ok ? await r.json() : null; } catch { return null; } };

  // ---------- 畫面下方的通知條 ----------
  const bars = {};
  function bar(name, html, actions = {}) {
    bars[name]?.remove();
    delete bars[name];
    if (!html) return;
    let stack = document.querySelector('.site-bars');
    if (!stack) { stack = document.createElement('div'); stack.className = 'site-bars'; document.body.append(stack); }
    const el = bars[name] = document.createElement('section');
    el.className = 'pc site-bar'; el.setAttribute('role', 'status'); el.innerHTML = html;
    el.addEventListener('click', event => { const button = event.target.closest('[data-site]'); if (button) actions[button.dataset.site]?.(button); });
    stack.append(el);
  }

  // ---------- 更新 ----------
  const parts = v => String(v).split('.').map(Number);
  const newer = (a, b) => { const x = parts(a), y = parts(b); for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  async function release() {
    const latest = await quiet(RELEASE_URL, { cache: 'no-cache', credentials: 'omit', referrerPolicy: 'no-referrer' });
    return latest && /^\d+\.\d+\.\d+$/.test(latest.version) ? latest : null;
  }
  const notesSince = (latest, version) => [latest, ...(latest.older || [])].filter(r => newer(r.version, version)).flatMap(r => (T.lang === 'en' && r.notes_en) || r.notes || []);
  const notesHtml = notes => `<ul>${notes.slice(0, 12).map(n => `<li>${esc(n)}</li>`).join('')}</ul>${notes.length > 12 ? T`<p>還有 ${notes.length - 12} 項</p>` : ''}`;
  const requestUpdate = version => fetch('/api/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version }) }).then(async r => { const data = await r.json().catch(() => ({})); if (!r.ok) throw new Error(T.server(data.error) || T('沒有送出，請再試一次')); return data; });
  const waitingHtml = state => T`已排入更新，通常 15 分鐘到 1 小時內裝好，期間照常使用。想馬上更新，可以到<a href="${esc(state.page)}" target="_blank" rel="noopener">你的 GitHub Actions</a> 按 Run workflow。`;

  function showUpdate(state, latest) {
    const close = T('<button type="button" class="btn" data-site="close">知道了</button>');
    const later = () => { memory.set({ later: Date.now() + DAY }); bar('update'); };
    const head = T`<strong>有新版本 ${esc(latest.version)}</strong><small>目前是 ${esc(state.version)}</small>${notesHtml(notesSince(latest, state.version))}`;
    if (state.how === 'installer') return bar('update', T`${head}<p>要更新時，在安裝 R.E.N.T 的電腦上，到程式資料夾點兩下 install-rent.cmd。</p><div class="site-actions"><button type="button" class="btn" data-site="skip">略過這版</button><button type="button" class="btn primary" data-site="later">知道了</button></div>`, { later, skip });
    function skip() { memory.set({ skip: latest.version }); bar('update'); }
    return bar('update', T`${head}<div class="site-actions"><button type="button" class="btn" data-site="skip">略過這版</button><button type="button" class="btn" data-site="later">稍後</button><button type="button" class="btn primary" data-site="go">更新</button></div>`, {
      later, skip,
      go: async button => {
        button.disabled = true;
        try { const next = await requestUpdate(latest.version); bar('update', `<p>${waitingHtml(next)}</p><div class="site-actions">${close}</div>`, { close: () => bar('update') }); }
        catch (error) { button.disabled = false; button.textContent = T('再試一次'); button.title = error.message; }
      },
    });
  }
  async function checkUpdate() {
    const state = await quiet('/api/update');
    if (!state) return;
    const before = memory.get().version;
    if (before !== state.version) memory.set({ version: state.version });
    if (before && newer(state.version, before)) bar('update', T`<p>已更新到 ${esc(state.version)} 版。</p><div class="site-actions"><button type="button" class="btn" data-site="close">知道了</button></div>`, { close: () => bar('update') });
    if (state.how === 'none' || state.wanted) return;
    const latest = await release(), saved = memory.get();
    if (!latest || !newer(latest.version, state.version) || saved.skip === latest.version || Date.now() < (saved.later || 0)) return;
    showUpdate(state, latest);
  }
  // 設定頁的「程式版本」。
  async function mountVersion(box) {
    const state = await quiet('/api/update');
    if (!state) { box.innerHTML = T('<p class="pc-note">讀不到版本。</p>'); return; }
    box.innerHTML = T`<div class="pc"><b>目前版本 ${esc(state.version)}</b><p class="pc-note" data-version>${state.wanted ? waitingHtml(state) : state.how === 'none' ? '' : T('有新版時會自動通知，要不要更新由你決定。')}</p>${state.how === 'none' ? '' : T`<div class="pc-actions"><button type="button" class="btn" data-check>檢查更新</button>${state.wanted ? T('<button type="button" class="btn" data-cancel>取消更新</button>') : ''}</div>`}</div>`;
    const note = box.querySelector('[data-version]');
    box.querySelector('[data-check]')?.addEventListener('click', async () => {
      note.textContent = T('檢查中…');
      const latest = await release();
      if (!latest) note.textContent = T('連不上 GitHub，請稍後再試。');
      else if (!newer(latest.version, state.version)) note.textContent = T('已經是最新版。');
      else { note.textContent = T`有新版本 ${latest.version}。`; showUpdate(state, latest); }
    });
    box.querySelector('[data-cancel]')?.addEventListener('click', async () => {
      const r = await fetch('/api/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"cancel":true}' }).catch(() => null);
      if (r?.ok) mountVersion(box); else note.textContent = T('沒有取消，請再試一次。');
    });
  }

  // ---------- 備份密碼 ----------
  const bytesOf = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const base64 = bytes => btoa(String.fromCharCode(...bytes));
  function needCrypto() { if (!window.crypto?.subtle) throw new Error(T('這個網址不是加密連線，不能處理有密碼的備份檔。請改用 https 網址，或在電腦上用 localhost 開啟')); }
  async function deriveKey(password, salt, iterations) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256));
  }
  async function setPassword(api, password) {
    needCrypto();
    if (password.length < MIN_PASSWORD) throw new Error(T`備份密碼至少 ${MIN_PASSWORD} 個字`);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return api('/api/backup-password', { method: 'PUT', body: { key: base64(await deriveKey(password, salt, ITERATIONS)), salt: base64(salt), iterations: ITERATIONS } });
  }
  // 讀備份檔：有密碼的先問密碼再解開。使用者按取消回傳 null。
  async function readBackup(file) {
    let backup;
    try { backup = JSON.parse(await file.text()); } catch { throw new Error(T('這個檔案不是有效的備份檔（JSON）')); }
    if (backup?.app === 'R.E.N.T' && backup.encrypted === 1) {
      needCrypto();
      const password = prompt(T('這份備份有設密碼，請輸入備份當時的密碼：'));
      if (password === null) return null;
      try {
        const key = await crypto.subtle.importKey('raw', await deriveKey(password, bytesOf(backup.salt), backup.iterations), 'AES-GCM', false, ['decrypt']);
        backup = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytesOf(backup.iv) }, key, bytesOf(backup.data))));
      } catch { throw new Error(T('備份密碼不正確，或檔案已損壞')); }
    }
    if (!backup || backup.app !== 'R.E.N.T' || !backup.tables) throw new Error(T('這不是 R.E.N.T 的備份檔'));
    return backup;
  }

  // ---------- 自動備份到指定資料夾（Chrome、Edge）----------
  const canPick = () => 'showDirectoryPicker' in window;
  const MODE = { mode: 'readwrite' };
  function store(mode, action) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('rent-backup', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('kv', mode), request = action(tx.objectStore('kv'));
        tx.oncomplete = () => { open.result.close(); resolve(request.result); };
        tx.onerror = () => { open.result.close(); reject(tx.error); };
      };
    });
  }
  const loadFolder = () => store('readonly', s => s.get('folder')).catch(() => null);
  const saveFolder = value => store('readwrite', s => (value ? s.put(value, 'folder') : s.delete('folder')));
  const allowed = async folder => (await folder.handle.queryPermission(MODE)) === 'granted';
  const FILE = /^RENT-備份-\d{4}-\d{2}-\d{2}\.json$/;
  let writing = false;
  async function writeBackup(folder) {
    if (writing) throw new Error(T('正在備份，請稍候'));
    writing = true;
    try {
      const response = await fetch('/api/admin/export', { cache: 'no-store' });
      const text = await response.text();
      let data = null;
      try { data = JSON.parse(text); } catch { /* 下面一起擋 */ }
      if (!response.ok || data?.app !== 'R.E.N.T' || !(data.tables || data.encrypted)) throw new Error(T('下載備份資料失敗，請稍後再試'));
      const name = `RENT-備份-${localDay()}.json`;
      const target = await (await folder.handle.getFileHandle(name, { create: true })).createWritable();
      try { await target.write(text); await target.close(); } catch (error) { await target.abort().catch(() => {}); throw error; }
      const next = { ...folder, day: localDay(), at: new Date().toLocaleString('sv-SE').slice(0, 16), error: '' };
      await saveFolder(next);
      // 只清這個功能自己產生的舊檔。
      const names = [];
      for await (const item of folder.handle.keys()) if (FILE.test(item)) names.push(item);
      for (const old of names.sort().slice(0, -KEEP_FILES)) await folder.handle.removeEntry(old).catch(() => {});
      return next;
    } catch (error) {
      const message = ['NotFoundError', 'NotAllowedError', 'NoModificationAllowedError', 'QuotaExceededError'].includes(error.name) ? T('這個資料夾寫不進去，請確認還在、空間足夠，或換一個') : error.message;
      await saveFolder({ ...folder, error: message }).catch(() => {});
      throw new Error(message);
    } finally { writing = false; }
  }
  let askedToday = false;
  async function autoBackup() {
    if (!canPick() || writing) return;
    const folder = await loadFolder();
    if (!folder || folder.day === localDay()) { bar('backup'); return; }
    if (!(await quiet('/api/backup-options'))) return;   // 還沒登入，或不是雲端版
    if (await allowed(folder).catch(() => false)) { await writeBackup(folder).then(() => bar('backup'), error => bar('backup', T`<p>自動備份失敗：${esc(error.message)}</p><div class="site-actions"><button type="button" class="btn" data-site="close">知道了</button></div>`, { close: () => bar('backup') })); return; }
    if (askedToday) return;
    askedToday = true;
    bar('backup', T`<p>今天還沒備份到「${esc(folder.handle.name)}」，瀏覽器要你再同意一次。</p><div class="site-actions"><button type="button" class="btn" data-site="close">稍後</button><button type="button" class="btn primary" data-site="go">備份</button></div>`, {
      close: () => bar('backup'),
      go: async () => { if ((await folder.handle.requestPermission(MODE)) === 'granted') await autoBackup(); },
    });
  }

  const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const copyRow = (label, value) => `<span class="site-copy"><button type="button" class="btn sm small" data-copy-text="${esc(value)}">${esc(label)}</button></span>`;
  const shortcutHtml = key => T`<ol class="site-steps">
      <li>打開「捷徑」App →「自動化」→ 新增，選「特定時間」。時間選平常會用手機的時候，選「每天」和「立即執行」。</li>
      <li>選「新增空白自動化」，加入動作「取得 URL 內容」，貼上網址。${copyRow(T('複製網址'), `${location.origin}/api/backup-file/RENT-backup.json`)}</li>
      <li>展開這個動作，方法維持 GET，在「標頭」新增一項：鍵填 <b>Authorization</b>，值貼上這個。${copyRow(T('複製值'), `Bearer ${key}`)}</li>
      <li>再加入動作「儲存檔案」，關掉「詢問儲存位置」，選要放的資料夾，打開「如果檔案存在則覆寫」。</li>
      <li>按執行試一次，資料夾裡出現 RENT-backup.json 就完成了。</li></ol>
    <p class="pc-note">複製的值可以下載你的備份檔，只貼在自己的捷徑裡。離開這一頁就不會再顯示，忘了就重新產生。</p>`;

  // 備份頁：這台裝置的自動備份＋備份密碼。只有雲端版會用到。
  async function mountBackup(box, { api, toast }) {
    let options = await api('/api/backup-options'), newKey = '';
    const draw = async () => {
      const folder = canPick() ? await loadFolder() : null;
      const granted = folder ? await allowed(folder).catch(() => false) : false;
      const folderPart = canPick() ? `<p class="pc-note" role="status"${folder?.error ? ' style="color:var(--pc-red)"' : ''}>${!folder ? T('選一個資料夾，之後開著 R.E.N.T 時每天自動存一份，保留最近 30 份。電腦可以選 iCloud 雲碟、Google 雲端硬碟或本機的資料夾；Android 手機可以選手機裡的資料夾。')
          : folder.error ? T`備份到「${esc(folder.handle.name)}」失敗：${esc(folder.error)}`
            : T`每天存到「${esc(folder.handle.name)}」。${folder.at ? T`上次備份：${esc(folder.at)}` : ''}${granted ? '' : T('<br>瀏覽器要你再同意一次，請按「馬上備份」。')}`}</p>
          <div class="pc-actions">${folder ? T('<button type="button" class="btn primary" data-tool="now">馬上備份</button>') : ''}<button type="button" class="btn${folder ? '' : ' primary'}" data-tool="pick">${folder ? T('換資料夾') : T('選擇資料夾')}</button>${folder ? T('<button type="button" class="btn" data-tool="stop">停止</button>') : ''}</div>`
        : isApple() ? T`<p class="pc-note">iPhone 不讓網頁自己存檔，要用內建的「捷徑」App。設定一次，之後每天自動存到你選的資料夾，例如 iCloud 雲碟或「我的 iPhone」。</p>
          ${options.link ? `<p class="pc-note">${options.link.last_at ? T`上次備份：${esc(options.link.last_at.slice(0, 16))}` : T('已產生鑰匙，捷徑還沒抓過備份。')}</p>` : ''}
          ${newKey ? shortcutHtml(newKey) : ''}
          <div class="pc-actions"><button type="button" class="btn${options.link ? '' : ' primary'}" data-tool="link">${options.link ? T('重新設定') : T('開始設定')}</button>${options.link ? T('<button type="button" class="btn" data-tool="unlink">停用</button>') : ''}</div>`
          : T('<p class="pc-note">這個瀏覽器不能自動存到資料夾。請改用 Chrome 或 Edge，或按下面的「下載完整備份檔」。</p>');
      box.innerHTML = T`<div class="pc">${folderPart}<hr class="site-line">
        <b>備份密碼：${options.encrypted ? T('已設定') : T('沒有設定')}</b>
        <p class="pc-note">${options.encrypted ? T('新的備份檔都會加密，還原時要輸入密碼。以前的備份檔仍用當時的密碼，或沒有密碼。') : T('不設也可以備份。備份檔裡有房客的姓名、電話和身分證字號，設了密碼，別人拿到檔案也打不開。')}</p>
        <form class="site-password" data-tool-form autocomplete="off"><input class="pc-input" type="password" name="one" minlength="${MIN_PASSWORD}" placeholder="${options.encrypted ? T('新密碼') : T('密碼')}（至少 ${MIN_PASSWORD} 個字）" autocomplete="new-password" aria-label="備份密碼"><input class="pc-input" type="password" name="two" placeholder="再輸入一次" autocomplete="new-password" aria-label="再輸入一次備份密碼">
        <div class="pc-actions"><button class="btn">${options.encrypted ? T('更換密碼') : T('設定密碼')}</button>${options.encrypted ? T('<button type="button" class="btn" data-tool="plain">取消密碼</button>') : ''}</div></form>
        <p class="pc-note">忘記密碼，那些備份檔就打不開了，沒有人能救回來。</p></div>`;
    };
    const tools = {
      pick: async () => {
        let handle;
        try { handle = await window.showDirectoryPicker({ id: 'rent', ...MODE }); } catch (error) { if (error.name === 'AbortError') return; throw error; }
        const folder = { handle, day: '', at: '', error: '' };
        await saveFolder(folder);
        await writeBackup(folder); toast(T`已備份到「${handle.name}」`);
      },
      now: async () => {
        const folder = await loadFolder();
        if ((await folder.handle.requestPermission(MODE)) !== 'granted') throw new Error(T('沒有得到同意，沒有備份'));
        await writeBackup(folder); bar('backup'); toast(T('備份完成'));
      },
      stop: async () => { await saveFolder(null); bar('backup'); toast(T('已停止，資料夾裡的備份檔不會刪除')); },
      link: async () => { if (options.link && !confirm(T('重新設定會產生新的鑰匙，原本的捷徑就不能再備份，要用新的值取代。要繼續嗎？'))) return; options = await api('/api/backup-link', { method: 'POST', body: {} }); newKey = options.key; },
      unlink: async () => { if (!confirm(T('停用後，捷徑就抓不到備份檔。要停用嗎？'))) return; options = await api('/api/backup-link', { method: 'DELETE' }); newKey = ''; },
      plain: async () => { if (!confirm(T('取消後，新的備份檔不會加密。要取消嗎？'))) return; options = await api('/api/backup-password', { method: 'DELETE' }); toast(T('已取消備份密碼')); },
    };
    const run = async (button, action) => { if (button) button.disabled = true; try { await action(); } catch (error) { toast(error.message, true); } await draw(); };
    box.onclick = async event => {
      const copy = event.target.closest('[data-copy-text]'), button = event.target.closest('[data-tool]');
      if (copy) { try { await navigator.clipboard.writeText(copy.dataset.copyText); copy.textContent = T('已複製'); } catch { toast(T('複製失敗，請再試一次'), true); } }
      if (button) await run(button, tools[button.dataset.tool]);
    };
    box.onsubmit = async event => {
      event.preventDefault();
      const form = event.target, one = form.one.value, two = form.two.value;
      if (one !== two) { toast(T('兩次輸入的密碼不一樣'), true); return; }
      await run(form.querySelector('button'), async () => { options = await setPassword(api, one); toast(T('備份密碼已設定')); });
    };
    await draw();
  }

  const tick = () => { if (!document.hidden) { autoBackup(); } };
  setTimeout(() => { checkUpdate(); tick(); }, 3000);
  setInterval(tick, 30 * 60000);
  setInterval(checkUpdate, 6 * 3600000);
  document.addEventListener('visibilitychange', tick);
  return { mountVersion, mountBackup, readBackup, checkUpdate, showUpdate };
})();
