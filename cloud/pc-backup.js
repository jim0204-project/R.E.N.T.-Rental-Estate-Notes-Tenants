// 「每天自動備份到電腦」的雲端這一半：保存設定、記下「立即備份」的要求、記下電腦回報的結果。
// 雲端不能主動連進家裡的電腦，所以由電腦每 15 分鐘來問一次（scripts/cloud-backup.js），真正的下載與寫檔都在電腦上做。
// 存在 _meta（平台內部資料表）：不會被「從備份檔還原」蓋掉，寫入時也不會讓畫面快取失效。
const KEY = 'pc_backup';
const DEFAULTS = { enabled: true, time: '03:00', folder: '', keep: 30 };
const REPORT_TEXT = ['last_ok', 'last_file', 'error', 'error_at'];
const REPORT_NUMBER = ['size', 'rooms', 'properties', 'count'];

class InputError extends Error {}
function cleanSettings(input) {
  const settings = { enabled: input.enabled !== false, time: String(input.time || ''), folder: String(input.folder || '').trim(), keep: Number(input.keep) };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(settings.time)) throw new InputError('備份時間格式應為 HH:MM');
  if (!Number.isInteger(settings.keep) || settings.keep < 1 || settings.keep > 365) throw new InputError('保留份數應為 1～365');
  // 只收電腦上的磁碟路徑；不收 \\主機\資料夾，避免備份被寫到別台機器。
  const folder = settings.folder;
  if (!/^[A-Za-z]:[\\/][^<>:"|?*\r\n]*$/.test(folder) || folder.length > 240 || folder.split(/[\\/]/).includes('..')) throw new InputError('備份資料夾請填電腦上的完整路徑，例如 G:\\我的雲端硬碟\\RENT');
  return settings;
}

module.exports = function createPcBackup(sql, now) {
  const read = () => { try { return JSON.parse(sql.exec('SELECT value FROM _meta WHERE key=?', KEY).toArray()[0].value); } catch (_) { return {}; } };
  const write = data => sql.exec('INSERT INTO _meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', KEY, JSON.stringify(data));
  const view = data => {
    const { seen_ms: seen = 0, ...report } = data.report || {};
    return {
      settings: data.settings || DEFAULTS, connected: Boolean(seen), report,
      minutes_since_seen: seen ? Math.floor((Date.now() - seen) / 60000) : null,
      run: data.run || null, run_pending: Boolean(data.run && data.run.id !== data.handled),
    };
  };
  const routes = {
    'GET /api/pc-backup': () => view(read()),
    'PUT /api/pc-backup': body => { const data = { ...read(), settings: cleanSettings(body) }; write(data); return view(data); },
    'POST /api/pc-backup/run': () => {
      const data = read();
      if (!data.report) throw new InputError('還沒有電腦連上，請先在電腦上點兩下「雲端備份設定」');
      data.run = { id: crypto.randomUUID(), at: now() };
      write(data);
      return view(data);
    },
    // 電腦來問「設定有沒有改、要不要馬上備份」，順便回報狀況。雲端還沒有設定時，沿用電腦原本的設定。
    'POST /api/pc-backup/agent': body => {
      const data = read();
      if (body.save || !data.settings) data.settings = cleanSettings(body.settings || {});
      const given = body.report || {};
      const report = { computer: String(body.computer || '').slice(0, 60), seen_at: now(), seen_ms: Date.now() };
      for (const key of REPORT_TEXT) report[key] = String(given[key] || '').slice(0, 300);
      for (const key of REPORT_NUMBER) report[key] = Number(given[key]) || 0;
      data.report = report;
      if (body.handled) data.handled = String(body.handled).slice(0, 60);
      write(data);
      return view(data);
    },
  };
  return {
    // 回傳 null 代表不是這裡的網址。
    handle(method, path, body) {
      const route = routes[`${method} ${path}`];
      if (!route) return null;
      try { return { status: 200, data: route(body || {}) }; } catch (error) {
        if (error instanceof InputError) return { status: 400, data: { error: error.message } };
        throw error;
      }
    },
  };
};
