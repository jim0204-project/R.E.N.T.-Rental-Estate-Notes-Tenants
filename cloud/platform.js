// 雲端版的平台差異：時間固定用台北時區、沒有本機資料夾與區網位址。
// core/api.js 透過這個物件取得「現在時間」等資訊，不直接依賴 Node 或 Cloudflare。

function createPlatform(env) {
  // Cloudflare 的機器一律是 UTC，沒有「本機時區」；固定用台灣時間（全年 +8，沒有日光節約）。
  const offsetHours = Number.isFinite(Number(env.TZ_OFFSET_HOURS)) ? Number(env.TZ_OFFSET_HOURS) : 8;
  const now = () => new Date(Date.now() + offsetHours * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  const sign = offsetHours < 0 ? '-' : '+';

  return {
    kind: 'cloudflare',
    now,
    today: () => now().slice(0, 10),
    nowSql: `datetime('now','${sign}${Math.abs(offsetHours)} hours')`,
    health: () => ({ platform: 'cloudflare' }),
    sendPage: res => res.redirect('/'),
    // 只有匯入 XLSX 電費表時才需要；用到才載入，平常不佔啟動時間。
    xlsx: () => require('xlsx'),
    telegramApiBase: env.TELEGRAM_API_BASE || '',
    backups: {
      list: () => ({ cloud: true, dir: 'Cloudflare', custom_location_ok: false, files: [], auto_backup: true, keep: 30, last_error: '' }),
      run: () => ({ cloud: true, download: '/api/admin/export' }),
      locationProblem: () => '',
      beforeRestore: () => null,
    },
    networkInfo: req => {
      const origin = req.origin || '';
      return { cloud: true, publicUrl: origin, mobilePath: '/m', cloudMobileUrl: `${origin}/m`, localFrontendUrl: origin, apiBase: origin,
        lanMobileUrl: null, lanUrl: null, tailscaleMobileUrl: null, tailscaleFrontendUrl: null, tailscaleViaServe: false, detectedIps: { lan: [], tailscale: [] } };
    },
  };
}

module.exports = createPlatform;
