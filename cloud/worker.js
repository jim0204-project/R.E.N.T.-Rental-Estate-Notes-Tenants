// R.E.N.T 雲端版（Cloudflare Workers 免費方案）。
//
//   瀏覽器 ──► Worker（這個檔案的 default export）
//                 ├─ 網頁、圖示等靜態檔：由 Cloudflare 直接回應（public/ 資料夾）
//                 ├─ 登入驗證：密碼正確才發給登入憑證（cookie）
//                 └─ /api/*  ──► RentStore（Durable Object，內建 SQLite）
//                                   └─ core/api.js：和電腦版完全相同的商業邏輯
//
// 所有資料都存在 RentStore 這一個物件的 SQLite 裡；Cloudflare 會保留 30 天內任一時間點的還原能力。
import { DurableObject } from 'cloudflare:workers';
import createApi from '../core/api.js';
import createRouter from '../core/router.js';
import migrate from '../core/schema.js';
import createDb from './sqlite.js';
import createPlatform from './platform.js';
import createPcBackup from './pc-backup.js';
import createSite from './site.js';
import BUILD from './build.js';
import RELEASE from '../public/version.json';

const SCHEMA_VERSION = migrate.SCHEMA_VERSION;
const CLOUD_SCHEMA = `${SCHEMA_VERSION}:10`;
const SESSION_COOKIE = 'rent_session';
const SESSION_DAYS = 30;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_PER_IP = 5;
const LOGIN_MAX_TOTAL = 30;

// 這些清單畫面每次都要把所有房間算一遍，最花資料庫額度；資料沒被改動時直接回上一次的結果。
const CACHEABLE = /^\/api\/(notifications|overview|landlord-summary|rooms|rooms-management|room-options|properties|meter-entry|billing|tenants|leases)$/;
const CACHE_MAX_ENTRIES = 40;
const CACHE_MAX_BODY = 3 * 1024 * 1024;
const CACHE_MAX_CHARS = 10 * 1024 * 1024;

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

// ---------------------------------------------------------------------------
// Durable Object：資料庫 + API
// ---------------------------------------------------------------------------
export class RentStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.platform = createPlatform(env);
    this.db = createDb(ctx, { profile: env.SQL_PROFILE === '1', memo: env.SQL_MEMO !== '0' });
    const sql = ctx.storage.sql;
    // 資料表結構只在版本變動時才檢查一次，平常喚醒不重跑升級程序（省讀寫額度）。
    sql.exec('CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const current = sql.exec("SELECT value FROM _meta WHERE key='schema'").toArray()[0]?.value;
    if (current !== CLOUD_SCHEMA) {
      ctx.storage.transactionSync(() => {
        migrate(this.db, { nowSql: this.platform.nowSql });
        sql.exec('CREATE TABLE IF NOT EXISTS _auth_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, ip TEXT NOT NULL, at INTEGER NOT NULL)');
        sql.exec("INSERT INTO _meta (key,value) VALUES ('schema', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", CLOUD_SCHEMA);
      });
    }
    this.cache = new Map();
    this.cacheChars = 0;
    this.cacheStamp = '';
    this.app = createRouter();
    this.api = createApi({ app: this.app, db: this.db, platform: this.platform });
    this.pcBackup = createPcBackup(sql, this.platform.now);
    this.site = createSite(sql, { now: this.platform.now, version: RELEASE.version, repo: env.SITE_REPO || '' });
  }

  // 登入嘗試紀錄：同一來源 15 分鐘內錯 5 次就暫時鎖定；全部來源合計錯 30 次也鎖定，擋掉暴力猜密碼。
  recordLogin(ip, ok) {
    const sql = this.ctx.storage.sql;
    const nowMs = Date.now();
    const since = nowMs - LOGIN_WINDOW_MS;
    const count = (where, ...args) => sql.exec(`SELECT COUNT(*) AS n, MIN(at) AS first FROM _auth_attempts WHERE at>=? ${where}`, since, ...args).one();
    const mine = count('AND ip=?', ip);
    const total = count('');
    if (mine.n >= LOGIN_MAX_PER_IP || total.n >= LOGIN_MAX_TOTAL) {
      const first = mine.n >= LOGIN_MAX_PER_IP ? mine.first : total.first;
      return { locked: true, retry_after: Math.max(60, Math.ceil((first + LOGIN_WINDOW_MS - nowMs) / 1000)) };
    }
    if (ok) { sql.exec('DELETE FROM _auth_attempts WHERE ip=? OR at<?', ip, nowMs - 86400000); return { locked: false }; }
    sql.exec('INSERT INTO _auth_attempts (ip, at) VALUES (?, ?)', ip, nowMs);
    return { locked: false, remaining: LOGIN_MAX_PER_IP - mine.n - 1 };
  }

  // 完整備份檔；有設備份密碼就加密。
  async exportFile() {
    const result = await this.app.handle({ method: 'GET', url: '/api/admin/export', headers: {} });
    if (result.status !== 200) return new Response(result.body, { status: result.status, headers: result.headers });
    return new Response(await this.site.seal(result.body), { headers: { ...result.headers, 'cache-control': 'no-store' } });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/__auth/record') {
      const body = await request.json();
      return json(this.recordLogin(String(body.ip || 'unknown'), Boolean(body.ok)));
    }
    if (url.pathname === '/__update-wanted') return json({ version: RELEASE.version, wanted: this.site.wanted() });
    if (url.pathname === '/__backup-file') {
      if (!await this.site.linkAllowed(request.headers.get('x-backup-key'))) return json({ error: '備份網址的鑰匙不正確，請到 R.E.N.T 的備份頁重新產生' }, 401);
      return this.exportFile();
    }
    if (url.pathname === '/__cron') {
      this.db.resetStats();
      await this.api.telegramTick();
      return json({ ok: true });
    }

    let body;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const raw = await request.text();
      if (raw) { try { body = JSON.parse(raw); } catch (_) { return json({ error: '資料格式錯誤（需為 JSON）' }, 400); } }
    }
    // 自動備份到電腦的設定與回報：和出租資料無關，不經過資料庫重算與快取。
    const pcBackup = this.pcBackup.handle(request.method, url.pathname, body);
    if (pcBackup) return json(pcBackup.data, pcBackup.status);
    const site = await this.site.handle(request.method, url.pathname, body);
    if (site) return json(site.data, site.status);
    if (request.method === 'GET' && url.pathname === '/api/admin/export') return this.exportFile();
    // 快取只在「資料版本沒變、而且還在同一個小時（到期天數等會跟著日期變）」時有效；一變就整個清掉。
    const cacheKey = request.method === 'GET' && CACHEABLE.test(url.pathname) && this.env.RESPONSE_CACHE !== '0' ? url.pathname + url.search : null;
    const stampNow = () => `${this.db.stats.version}|${this.api.dataEpoch()}|${this.platform.now().slice(0, 13)}`;
    this.api.noteRequest(request.method, url.pathname);
    const stamp = stampNow();
    if (this.cacheStamp !== stamp) { this.cache.clear(); this.cacheChars = 0; this.cacheStamp = stamp; }
    if (cacheKey && !/no-cache/i.test(request.headers.get('cache-control') || '')) {
      const hit = this.cache.get(cacheKey);
      if (hit) {
        this.cache.delete(cacheKey); this.cache.set(cacheKey, hit);   // 最近用過的排到最後，滿了先丟最久沒用的
        return new Response(hit.body, { status: 200, headers: { ...hit.headers, 'cache-control': 'no-store', 'x-rent-db': 'q=0;r=0;w=0;ms=0;cache=1' } });
      }
    }
    this.db.resetStats();
    const started = Date.now();
    const result = await this.app.handle({
      method: request.method, url: url.pathname + url.search, headers: Object.fromEntries(request.headers), body,
      extra: { origin: request.headers.get('x-rent-origin') || url.origin },
    });
    const { queries, rowsRead, rowsWritten } = this.db.stats;
    // 只有「這次請求完全沒改到資料」的成功結果才留著重用。
    if (cacheKey && result.status === 200 && typeof result.body === 'string' && result.body.length <= CACHE_MAX_BODY && stampNow() === stamp) {
      const old = this.cache.get(cacheKey);
      if (old) { this.cacheChars -= old.body.length; this.cache.delete(cacheKey); }
      this.cache.set(cacheKey, { body: result.body, headers: result.headers });
      this.cacheChars += result.body.length;
      for (const [key, entry] of this.cache) {
        if (this.cache.size <= CACHE_MAX_ENTRIES && this.cacheChars <= CACHE_MAX_CHARS) break;
        this.cache.delete(key); this.cacheChars -= entry.body.length;
      }
    }
    if (this.env.SQL_PROFILE === '1' && url.searchParams.has('__profile')) return json([...this.db.stats.top].sort((a, b) => b[1][0] - a[1][0]).slice(0, 25).map(([query, [count, rows]]) => ({ count, rows, query })));
    return new Response(result.body, { status: result.status, headers: {
      ...result.headers, 'cache-control': 'no-store',
      // 這次請求用了多少資料庫額度（查詢數／讀取列數／寫入列數／毫秒），方便確認有沒有超出免費方案。
      'x-rent-db': `q=${queries};r=${rowsRead};w=${rowsWritten};ms=${Date.now() - started}`,
    } });
  }
}

// ---------------------------------------------------------------------------
// 登入：密碼存在 Cloudflare 的加密設定（APP_PASSWORD），不在程式碼與資料庫裡。
// 登入憑證是簽章過的 cookie；改密碼後舊憑證全部失效。
// ---------------------------------------------------------------------------
const encoder = new TextEncoder();
const sha256 = async text => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const timingSafeEqual = (a, b) => { if (a.length !== b.length) return false; let diff = 0; for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i]; return diff === 0; };

let cachedKey = null;
async function signingKey(env) {
  if (!cachedKey || cachedKey.password !== env.APP_PASSWORD) {
    const key = await crypto.subtle.importKey('raw', await sha256(`rent-session-key|${env.APP_PASSWORD}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    cachedKey = { password: env.APP_PASSWORD, key };
  }
  return cachedKey.key;
}
const sign = async (env, payload) => base64url(new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(env), encoder.encode(payload))));

async function createSession(env) {
  const expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const payload = `v1.${expires}.${base64url(crypto.getRandomValues(new Uint8Array(12)))}`;
  return `${payload}.${await sign(env, payload)}`;
}
async function readSession(request, env) {
  if (!env.APP_PASSWORD) return null;
  const cookie = String(request.headers.get('cookie') || '').split(';').map(part => part.trim()).find(part => part.startsWith(`${SESSION_COOKIE}=`));
  if (!cookie) return null;
  const token = cookie.slice(SESSION_COOKIE.length + 1);
  const cut = token.lastIndexOf('.');
  if (cut < 0) return null;
  const payload = token.slice(0, cut);
  const [version, expires] = payload.split('.');
  if (version !== 'v1' || !(Number(expires) > Date.now() / 1000)) return null;
  const expected = encoder.encode(await sign(env, payload));
  return timingSafeEqual(expected, encoder.encode(token.slice(cut + 1))) ? { expires: Number(expires) } : null;
}
const sessionCookie = (request, value, maxAge) => `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`;

const store = env => env.STORE.get(env.STORE.idFromName('main'), { locationHint: 'apac' });

async function login(request, env) {
  if (!env.APP_PASSWORD) return json({ error: '雲端版尚未設定登入密碼，請先依 README 的步驟設定 APP_PASSWORD' }, 503);
  if (env.APP_PASSWORD.length < 8) return json({ error: '登入密碼太短（至少 8 個字），請重新設定 APP_PASSWORD' }, 503);
  let body = {};
  try { body = await request.json(); } catch (_) {}
  const ok = timingSafeEqual(await sha256(String(body.password || '')), await sha256(env.APP_PASSWORD));
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const verdict = await (await store(env).fetch('https://rent.internal/__auth/record', { method: 'POST', body: JSON.stringify({ ip, ok }) })).json();
  if (verdict.locked) return json({ error: `嘗試次數過多，請 ${Math.ceil(verdict.retry_after / 60)} 分鐘後再試` }, 429, { 'retry-after': String(verdict.retry_after) });
  if (!ok) return json({ error: verdict.remaining > 0 ? `密碼不正確（還可以再試 ${verdict.remaining} 次）` : '密碼不正確' }, 401);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(request, await createSession(env), SESSION_DAYS * 86400) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    // 網頁本身（HTML、JS、圖示）不含資料，由 Cloudflare 直接回應；走到這裡的只剩 API 與幾個別名網址。
    if (!path.startsWith('/api/')) {
      if (path === '/m') return env.ASSETS.fetch(new Request(new URL('/mobile', url), request));
      if (path === '/settings' || path === '/rooms') return env.ASSETS.fetch(new Request(new URL('/', url), request));
      if (['/map', '/rooms-map', '/room-map', '/reservations'].includes(path)) return new Response(null, { status: 302, headers: { location: '/rooms' } });
      return env.ASSETS.fetch(request);
    }

    if (path === '/api/health') return json({ app: 'apartment-manager', ok: true, platform: 'cloudflare', schema_version: SCHEMA_VERSION, version: RELEASE.version, build: BUILD, password_set: Boolean(env.APP_PASSWORD) });
    if (path === '/api/login' && request.method === 'POST') return login(request, env);
    if (path === '/api/logout' && request.method === 'POST') return json({ ok: true }, 200, { 'set-cookie': sessionCookie(request, '', 0) });

    // 使用者自己的 GitHub Actions 來問「有沒有按更新」；只回答有或沒有。
    if (path === '/api/update-wanted') return store(env).fetch('https://rent.internal/__update-wanted');
    // iPhone「捷徑」定時抓備份檔：用專用鑰匙，不用登入。
    if (path === '/api/backup-file/RENT-backup.json' && request.method === 'GET') {
      const key = /^Bearer ([0-9a-f]{48})$/.exec(request.headers.get('authorization') || '')?.[1];
      if (!key) return json({ error: '缺少備份鑰匙' }, 401);
      return store(env).fetch('https://rent.internal/__backup-file', { headers: { 'x-backup-key': key } });
    }

    const session = await readSession(request, env);
    if (path === '/api/session') return json({ authenticated: Boolean(session), platform: 'cloudflare' });
    if (!session) return json({ error: '請先登入', login_required: true }, 401);

    // 會修改資料的請求必須來自本站頁面（擋掉別的網站偷偷送出的請求）。
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return json({ error: '來源不正確' }, 403);
    }

    const forwarded = new Request(request);
    forwarded.headers.set('x-rent-origin', url.origin);
    const response = await store(env).fetch(forwarded);
    // 憑證剩不到一半效期時自動展延，常用的裝置不必每個月重新登入。
    if (session.expires - Date.now() / 1000 < (SESSION_DAYS * 86400) / 2) {
      const renewed = new Response(response.body, response);
      renewed.headers.append('set-cookie', sessionCookie(request, await createSession(env), SESSION_DAYS * 86400));
      return renewed;
    }
    return response;
  },

  // 每 15 分鐘喚醒一次：到了設定的通知時間就推播當天的 Telegram 提醒（每天只推一次）。
  async scheduled(event, env, ctx) {
    ctx.waitUntil(store(env).fetch('https://rent.internal/__cron', { method: 'POST' }));
  },
};
