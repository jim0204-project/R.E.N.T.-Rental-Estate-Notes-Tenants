// 雲端版用量檢查：在 Cloudflare 本機模擬器上建立 N 間房的假資料，量出每個常用畫面要花多少資料庫額度。
// Cloudflare 免費方案每天可讀 500 萬列、寫 10 萬列；這支工具用來確認房間數變多之後還在額度內。
//   node scripts/cloud-usage-check.js 500
// 只用暫存資料，不會碰到正式資料，也不需要 Cloudflare 帳號。
process.env.RENT_TEST_TARGET = 'cloud';
const { startTarget, authHeaders, stopTarget, healthAttempts } = require('./test-target');

const roomTarget = Math.max(10, Number(process.argv[2]) || 60);
const port = 21999 + (process.pid % 500);
const base = `http://127.0.0.1:${port}`;
let child;
let auth = {};
const pad = n => String(n).padStart(2, '0');
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; })();
const shiftYm = (ym, delta) => { const [y, m] = ym.split('-').map(Number); const i = y * 12 + m - 1 + delta; return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`; };
const thisYm = today.slice(0, 7);
const billYm = Number(thisYm.slice(5)) % 2 === 1 ? thisYm : shiftYm(thisYm, 1);

async function call(url, options = {}) {
  const response = await fetch(base + url, { ...options, headers: { 'Content-Type': 'application/json', ...auth, ...(options.fresh ? { 'Cache-Control': 'no-cache' } : {}) }, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${options.method || 'GET'} ${url} [${response.status}] ${text.slice(0, 200)}`);
  const usage = Object.fromEntries(String(response.headers.get('x-rent-db') || '').split(';').filter(Boolean).map(part => part.split('=')).map(([key, value]) => [key, Number(value)]));
  return { data: text ? JSON.parse(text) : null, usage, bytes: text.length };
}

async function main() {
  child = startTarget({ port });
  for (let i = 0; i < healthAttempts; i += 1) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch (_) {} await new Promise(resolve => setTimeout(resolve, 150)); }
  auth = await authHeaders(base);

  // --- 建立假資料：每棟 50 間，九成出租，已抄過上一期與這一期的電表
  const seed = { q: 0, r: 0, w: 0 };
  const track = result => { seed.q += result.usage.q || 0; seed.r += result.usage.r || 0; seed.w += result.usage.w || 0; return result.data; };
  const rooms = [];
  for (let p = 0; rooms.length < roomTarget; p += 1) {
    const property = track(await call('/api/properties', { method: 'POST', body: { name: `測試屋${p + 1}`, electricity_rate: 5 } }));
    const count = Math.min(50, roomTarget - rooms.length);
    const names = Array.from({ length: count }, (_, i) => `${Math.floor(i / 10) + 1}${pad(i % 10 + 1)}`);
    track(await call(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names } }));
    const list = track(await call(`/api/rooms?property_id=${property.id}`));
    for (const room of list) rooms.push({ id: room.id, property_id: property.id });
  }
  const rented = rooms.filter((_, i) => i % 10 !== 9);
  const start = `${shiftYm(thisYm, -5)}-01`;
  const end = `${shiftYm(thisYm, 7)}-${pad(new Date(Number(shiftYm(thisYm, 8).slice(0, 4)), Number(shiftYm(thisYm, 8).slice(5)) - 1, 0).getDate())}`;
  let contractWrites = 0;
  for (const [i, room] of rented.entries()) {
    const result = await call(`/api/rooms/${room.id}/contract`, { method: 'PUT', body: { tenant_name: `房客${i + 1}`, phone: `09${String(10000000 + i)}`, start_date: start, end_date: end, rent: 6000 + (i % 5) * 500, deposit: 12000, initial_meter_reading: 100, water_mode: i % 4 === 0 ? 'fixed' : 'none', water_fee: 200 } });
    contractWrites += result.usage.w || 0; track(result);
  }
  let meterWrites = 0;
  for (const ym of [shiftYm(billYm, -2), billYm]) for (const room of rented) {
    const result = await call('/api/meter-entry', { method: 'POST', body: { ym, entries: [{ room_id: room.id, curr_reading: ym === billYm ? 420 : 260 }] } });
    meterWrites += result.usage.w || 0; track(result);
  }
  const firstBilling = track(await call(`/api/billing?ym=${thisYm}`));   // 第一次開當月報帳：會開出所有房間的帳
  let payWrites = 0;
  for (const row of firstBilling.rows.filter(row => row.occupied).slice(0, Math.ceil(rented.length / 2))) {
    const result = await call(`/api/billing/${row.id}/payments`, { method: 'POST', body: { amount: row.due_amount, method: 'cash', paid_date: today } });
    payWrites += result.usage.w || 0; track(result);
  }

  // --- 量測：每個畫面開一次要讀幾列
  const pages = [
    ['電腦版首頁', '/api/overview'],
    ['提醒（首頁、鈴鐺、手機首頁都會叫）', '/api/notifications'],
    ['房東模式（出租與收款摘要）', '/api/landlord-summary'],
    ['對帳：本月全部房間', `/api/billing?ym=${thisYm}`],
    ['對帳：本月單一棟', `/api/billing?ym=${thisYm}&property_id=${rooms[0].property_id}`],
    ['對帳：電費月全部房間', `/api/billing?ym=${billYm}`],
    ['抄表清單：全部', `/api/meter-entry?ym=${billYm}`],
    ['抄表清單：單一棟', `/api/meter-entry?ym=${billYm}&property_id=${rooms[0].property_id}`],
    ['房間清單（手機「房間」）', '/api/rooms'],
    ['房間（電腦版）', '/api/rooms-management'],
    ['房源清單', '/api/properties'],
    ['房客清單', '/api/tenants'],
    ['租約清單', '/api/leases'],
    ['設定', '/api/settings'],
    ['完整備份下載', '/api/admin/export'],
  ];
  console.log(`\n房間數 ${rooms.length}（出租 ${rented.length}）｜本月 ${thisYm}｜電費期 ${billYm}`);
  console.log('畫面'.padEnd(34) + '查詢數'.padStart(8) + '讀取列'.padStart(10) + '寫入列'.padStart(8) + '毫秒'.padStart(7) + '回應KB'.padStart(9) + '再開一次'.padStart(10));
  const measured = {};
  for (const [label, url] of pages) {
    await call(url);                       // 第一次可能順便補開帳，量第二次才是平常的成本
    const { usage, bytes } = await call(url, { fresh: true });   // 資料剛變動後第一次開（不走快取）
    const again = (await call(url)).usage;                       // 資料沒變時再開一次（走快取）
    measured[label] = usage;
    console.log(label.padEnd(34 - (label.replace(/[\x00-\xff]/g, '').length)) + String(usage.q).padStart(8) + String(usage.r).padStart(10) + String(usage.w).padStart(8) + String(usage.ms).padStart(7) + (bytes / 1024).toFixed(0).padStart(9) + String(again.r).padStart(10));
  }
  const one = async (label, promise) => { const { usage } = await promise; console.log(label.padEnd(34 - (label.replace(/[\x00-\xff]/g, '').length)) + String(usage.q).padStart(8) + String(usage.r).padStart(10) + String(usage.w).padStart(8) + String(usage.ms).padStart(7)); return usage; };
  console.log('--- 單筆操作 ---');
  await one('抄一間電表', call('/api/meter-entry', { method: 'POST', body: { ym: billYm, entries: [{ room_id: rented[0].id, curr_reading: 430 }] } }));
  const unpaid = (await call(`/api/billing?ym=${thisYm}`)).data.rows.find(row => row.occupied && row.payment_status === '未繳');
  if (unpaid) await one('收一筆款', call(`/api/billing/${unpaid.id}/payments`, { method: 'POST', body: { amount: unpaid.due_amount, method: 'cash', paid_date: today } }));
  await one('開一個房間的合約表單', call(`/api/rooms/${rented[1].id}`));
  // --- 重算的平衡：比較「全部重算」與「只重算有變動的那一間」
  const heavy = [['首頁', '/api/overview'], ['提醒', '/api/notifications'], ['房間清單', '/api/rooms'], ['房間（電腦版）', '/api/rooms-management'], ['房源清單', '/api/properties']];
  const measureAll = async () => { const out = {}; for (const [label, url] of heavy) out[label] = (await call(url, { fresh: true })).usage; return out; };
  await call(`/api/rooms/${rented[3].id}/contract`, { method: 'PUT', body: { tenant_name: '房客改名', lease_note: '用量測試' } });
  const full = await measureAll();          // 改合約之後：全部重算
  await call('/api/meter-entry', { method: 'POST', body: { ym: billYm, entries: [{ room_id: rented[2].id, curr_reading: 431 }] } });
  const partial = await measureAll();       // 抄表／收款之後：只重算那一間
  console.log('--- 重算的平衡（讀取列／毫秒）---');
  console.log('畫面'.padEnd(12) + '改合約等之後（全部重算）'.padStart(20) + '收款或抄表之後（只算有變的）'.padStart(22));
  for (const [label] of heavy) console.log(label.padEnd(12 - label.length) + `${full[label].r} 列 / ${full[label].ms} ms`.padStart(26) + `${partial[label].r} 列 / ${partial[label].ms} ms`.padStart(30));
  const sum = set => heavy.reduce((total, [label]) => total + set[label].r, 0);
  console.log(`每間房平均：全部重算 ${(sum(full) / rooms.length).toFixed(1)} 列｜只算有變的 ${(sum(partial) / rooms.length).toFixed(1)} 列（五個畫面合計）`);
  // 房東模式的摘要：單獨開（沒有先開過管理者首頁）時，全部重算與只算有變的各要讀幾列
  await call(`/api/rooms/${rented[4].id}/contract`, { method: 'PUT', body: { tenant_name: '房客改名二', lease_note: '用量測試' } });
  const landlordFull = (await call('/api/landlord-summary', { fresh: true })).usage;
  await call('/api/meter-entry', { method: 'POST', body: { ym: billYm, entries: [{ room_id: rented[5].id, curr_reading: 432 }] } });
  const landlordPartial = (await call('/api/landlord-summary', { fresh: true })).usage;
  console.log(`房東模式（單獨開）：全部重算 ${landlordFull.r} 列 / ${landlordFull.ms} ms｜只算有變的 ${landlordPartial.r} 列 / ${landlordPartial.ms} ms｜每間房 ${(landlordFull.r / rooms.length).toFixed(1)} / ${(landlordPartial.r / rooms.length).toFixed(1)} 列`);
  await one('繳費核對（選一間房算一次）', call(`/api/payment-check?room_id=${rented[7].id}&ym=${thisYm}&amount=6000`));
  await one('選房號下拉清單', call('/api/room-options', { fresh: true }));
  console.log(`--- 建立資料時的寫入量（平均每筆）---\n建立合約 ${(contractWrites / rented.length).toFixed(1)} 列｜抄表 ${(meterWrites / (rented.length * 2)).toFixed(1)} 列｜收款 ${(payWrites / Math.max(1, Math.ceil(rented.length / 2))).toFixed(1)} 列`);
}
main().catch(error => { console.error(`usage check failed: ${error.message}`); process.exitCode = 1; }).finally(() => stopTarget(child));
