// 雲端版網站自己的事，和出租資料無關：
//   1. 更新：有新版時由使用者決定要不要更新。這裡只留下「要更新」的記號，真正的部署由他自己的 GitHub Actions 執行。
//   2. 備份網址：iPhone 的「捷徑」用一組專用鑰匙定時抓備份檔。鑰匙只能下載備份，不能登入，也只存雜湊值。
//   3. 備份密碼：設定後，所有下載出去的備份檔都會加密。瀏覽器先把密碼算成金鑰才送來，這裡看不到密碼。
// 存在 _meta（平台內部資料表）：不會出現在備份檔裡，也不會被「從備份檔還原」蓋掉。
const WANTED_HOURS = 24;   // 按下更新後一天內有效，避免部署一直失敗時不停重試

class InputError extends Error {}
const toBase64 = bytes => { let text = ''; for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(text); };
const fromBase64 = text => { try { return Uint8Array.from(atob(String(text || '')), c => c.charCodeAt(0)); } catch (_) { return new Uint8Array(); } };
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));

module.exports = function createSite(sql, { now, version, repo }) {
  const read = key => { try { return JSON.parse(sql.exec('SELECT value FROM _meta WHERE key=?', key).toArray()[0].value); } catch (_) { return null; } };
  const write = (key, value) => (value === null ? sql.exec('DELETE FROM _meta WHERE key=?', key)
    : sql.exec('INSERT INTO _meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value)));

  // 裝好的版本和要求時不同，就代表已經更新過了。
  const wanted = () => { const w = read('update_wanted'); return w && w.from === version && Date.now() - w.at < WANTED_HOURS * 3600000 ? w : null; };
  const updateState = () => ({ how: repo ? 'actions' : 'none', version, wanted: wanted(), ...(repo && { page: `https://github.com/${repo}/actions/workflows/deploy.yml` }) });
  const backupState = () => { const link = read('backup_link'); return { link: link ? { made_at: link.made_at, last_at: link.last_at || '' } : null, encrypted: Boolean(read('backup_key')) }; };

  const routes = {
    'GET /api/update': updateState,
    'POST /api/update': body => {
      if (!repo) throw new InputError('這個網站不是由 GitHub Actions 部署的，不能從這裡更新');
      if (body.cancel) { write('update_wanted', null); return updateState(); }
      if (!/^\d+\.\d+\.\d+$/.test(String(body.version || ''))) throw new InputError('版本號不正確');
      write('update_wanted', { version: body.version, from: version, at: Date.now() });
      return updateState();
    },
    'GET /api/backup-options': backupState,
    // 鑰匙只在產生的這一次顯示；忘了就重新產生，舊的立刻失效。
    'POST /api/backup-link': async () => {
      const key = hex(crypto.getRandomValues(new Uint8Array(24)));
      write('backup_link', { hash: await sha256(key), made_at: now() });
      return { ...backupState(), key };
    },
    'DELETE /api/backup-link': () => { write('backup_link', null); return backupState(); },
    'PUT /api/backup-password': body => {
      const iterations = Number(body.iterations);
      if (fromBase64(body.key).length !== 32 || fromBase64(body.salt).length < 16 || !Number.isInteger(iterations) || iterations < 100000 || iterations > 5000000) throw new InputError('備份密碼設定不正確');
      write('backup_key', { key: body.key, salt: body.salt, iterations });
      return backupState();
    },
    'DELETE /api/backup-password': () => { write('backup_key', null); return backupState(); },
  };

  return {
    wanted: () => Boolean(wanted()),
    // 回傳 null 代表不是這裡的網址。
    async handle(method, path, body) {
      const route = routes[`${method} ${path}`];
      if (!route) return null;
      try { return { status: 200, data: await route(body || {}) }; } catch (error) {
        if (error instanceof InputError) return { status: 400, data: { error: error.message } };
        throw error;
      }
    },
    async linkAllowed(key) {
      const link = read('backup_link');
      if (!link || !key || await sha256(key) !== link.hash) return false;
      write('backup_link', { ...link, last_at: now() });
      return true;
    },
    // text：完整備份檔的內容。沒設密碼就原樣回傳。
    async seal(text) {
      const saved = read('backup_key');
      if (!saved) return text;
      const data = JSON.parse(text), iv = crypto.getRandomValues(new Uint8Array(12));
      const key = await crypto.subtle.importKey('raw', fromBase64(saved.key), 'AES-GCM', false, ['encrypt']);
      const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
      return JSON.stringify({
        app: data.app, encrypted: 1, exported_at: data.exported_at, rooms: data.tables.rooms.length, properties: data.tables.properties.length,
        kdf: 'PBKDF2-SHA256', iterations: saved.iterations, salt: saved.salt, cipher: 'AES-256-GCM', iv: toBase64(iv), data: toBase64(sealed),
      });
    },
  };
};
