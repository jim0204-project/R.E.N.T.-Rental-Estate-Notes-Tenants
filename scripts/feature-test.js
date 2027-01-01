// 2026-12 升級功能測試：合約欄位、批次房號、抄表自動計算、水費、到期通知、備份、手機版路由。
// 使用獨立的暫存資料庫，不會碰到正式的 apartment.db。
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const root = path.resolve(__dirname, '..');
const tempBase = path.join(os.tmpdir(), `suite-feature-${process.pid}`);
const tempDb = `${tempBase}.db`;
const tempBackupDir = `${tempBase}-backups`;
const port = 20999 + (process.pid % 1000);
const base = `http://127.0.0.1:${port}`;
let child;
let auth = {};
const { cloud, startTarget, authHeaders, stopTarget, healthAttempts } = require('./test-target');
let checks = 0;
// 模擬的 Telegram Bot API：只在本機收訊息，測試不會真的連到 Telegram。
const telegramCalls = [];
const fakeToken = 'TEST-ONLY:not-a-real-token';
const telegramMock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    telegramCalls.push({ url: req.url, body });
    res.setHeader('Content-Type', 'application/json');
    if (!req.url.startsWith(`/bot${fakeToken}/`)) { res.statusCode = 401; return res.end(JSON.stringify({ ok: false, description: 'Unauthorized' })); }
    if (req.url.endsWith('/getUpdates')) return res.end(JSON.stringify({ ok: true, result: [{ update_id: 1, message: { chat: { id: 987654, type: 'private', first_name: '房東' }, text: '/start' } }] }));
    if (String(body.chat_id) !== '987654') { res.statusCode = 400; return res.end(JSON.stringify({ ok: false, description: 'Bad Request: chat not found' })); }
    res.end(JSON.stringify({ ok: true, result: { message_id: telegramCalls.length } }));
  });
});

const pad = n => String(n).padStart(2, '0');
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (date, days) => { const d = new Date(`${date}T00:00:00`); d.setDate(d.getDate() + days); return localDate(d); };
const shiftYm = (ym, delta) => { const [y, m] = ym.split('-').map(Number); const i = y * 12 + m - 1 + delta; return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`; };
const isOdd = ym => Number(ym.slice(5)) % 2 === 1;

function check(condition, message) {
  checks += 1;
  if (!condition) throw new Error(message);
}
async function waitForHealth() {
  for (let i = 0; i < healthAttempts; i += 1) {
    try { const response = await fetch(`${base}/api/health`); if (response.ok) return response.json(); } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('server did not become healthy');
}
async function request(url, options = {}) {
  const response = await fetch(base + url, { ...options, headers: { 'Content-Type': 'application/json', ...auth, ...(options.headers || {}) }, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`${options.method || 'GET'} ${url} [${response.status}]: ${data.error || 'request failed'}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}
async function expectFailure(url, options, status) {
  try { await request(url, options); } catch (error) {
    if (error.status !== status) throw error;
    checks += 1;
    return error;
  }
  throw new Error(`expected ${status} for ${url}`);
}
const billingRow = async (ym, propertyId, roomId) => (await request(`/api/billing?ym=${ym}&property_id=${propertyId}`)).rows.find(row => row.room_id === roomId);
const meterRow = async (ym, propertyId, roomId) => (await request(`/api/meter-entry?ym=${ym}&property_id=${propertyId}`)).rows.find(row => row.room_id === roomId);

async function main() {
  for (const file of [tempDb, `${tempDb}-wal`, `${tempDb}-shm`]) if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  await new Promise(resolve => telegramMock.listen(0, '127.0.0.1', resolve));
  child = startTarget({ port, tempDb, env: { TELEGRAM_API_BASE: `http://127.0.0.1:${telegramMock.address().port}`, SITE_REPO: 'someone/rent-copy' } });
  const health = await waitForHealth();
  auth = await authHeaders(base);
  check(health.schema_version === 3, 'schema version should be 3');
  // 雲端版要說得出自己是哪一版程式：自動更新其他房東時靠它認版本。
  if (cloud) check(health.build === require('./build-id').fingerprint(path.resolve(__dirname, '..')), 'the cloud site must report the code version it runs');

  const today = localDate();
  const thisYm = today.slice(0, 7);
  const billYm = isOdd(thisYm) ? thisYm : shiftYm(thisYm, 1); // 這一期電費的收費月份
  const nextBillYm = shiftYm(billYm, 2);

  // --- 房子 → 房號（批次輸入）
  const property = await request('/api/properties', { method: 'POST', body: { name: '測試一館', electricity_rate: 5 } });
  const batch = await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: '201,202 301-303、201' } });
  check(batch.created.join() === '201,202,301,302,303' && batch.skipped.length === 0, `batch rooms: ${JSON.stringify(batch)}`);
  const batch2 = await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: '201 401' } });
  check(batch2.created.join() === '401' && batch2.skipped.join() === '201', 'batch rooms should skip existing room numbers');
  await expectFailure(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: '  ' } }, 400);
  const rooms = Object.fromEntries((await request(`/api/rooms?property_id=${property.id}`)).map(room => [room.name, room]));

  // --- 合約欄位：簽約日、起租日、結束日、起始電表、租金、押金；水費預設 0
  const r201 = rooms['201'].id;
  await expectFailure(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { start_date: today, end_date: addDays(today, 30) } }, 400);
  const startDate = `${shiftYm(thisYm, -3)}-01`;
  const created = await request(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { tenant_name: '王小明', phone: '0912345678', sign_date: addDays(startDate, -7), start_date: startDate, end_date: addDays(today, 20), monthly_rent: 8000, deposit_amount: 16000, initial_meter_reading: 1000 } });
  check(created.created === true && created.room.lease_sign_date === addDays(startDate, -7) && created.room.lease_initial_meter_reading === 1000, 'contract fields were not saved');
  check(created.room.lease_water_mode === 'none' && Number(created.room.lease_water_fee) === 0, 'water should default to none / 0');
  check(created.room.lease_start_date === startDate && Number(created.room.lease_monthly_rent) === 8000 && Number(created.room.deposit_amount) === 16000, 'lease basics were not saved');
  check(created.room.room_status === 'lease_expiring', 'room within 30 days of lease end should be flagged');
  const leaseId = created.lease_id;
  let deposits = (await request(`/api/accounts?room_id=${r201}`)).filter(item => item.category === '簽約押金');
  check(deposits.length === 1 && Number(deposits[0].amount) === 16000, 'deposit account item missing');

  // --- 到期前 30 天通知
  let notifications = await request('/api/notifications');
  check(notifications.today === today, `server date should be the local date (${notifications.today} vs ${today})`);
  let item = notifications.items.find(x => x.lease_id === leaseId);
  check(item && item.type === 'lease_expiring' && item.days_left === 20, 'lease expiring notification missing');
  await request(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { end_date: addDays(today, 31) } });
  check(!(await request('/api/notifications')).items.some(x => x.lease_id === leaseId), '31 days left should not notify yet');
  await request(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { end_date: addDays(today, 30) } });
  check((await request('/api/notifications')).items.some(x => x.lease_id === leaseId && x.days_left === 30), '30 days left should notify');
  await request('/api/settings', { method: 'PUT', body: { lease_notify_days: 45 } });
  await request(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { end_date: addDays(today, 40) } });
  notifications = await request('/api/notifications');
  check(notifications.notify_days === 45 && notifications.items.some(x => x.lease_id === leaseId), 'custom notify days not applied');
  await request('/api/settings', { method: 'PUT', body: { lease_notify_days: 30 } });
  await request(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { end_date: addDays(today, -3) } });
  item = (await request('/api/notifications')).items.find(x => x.lease_id === leaseId);
  check(!item, 'an expired lease simply continues: nothing to report');
  await request('/api/settings', { method: 'PUT', body: { lease_notify_days: 0 } });
  await request(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { end_date: addDays(today, 5) } });
  check(!(await request('/api/notifications')).items.some(x => x.lease_id === leaseId), '0 days should turn the expiry notice off');
  await request('/api/settings', { method: 'PUT', body: { lease_notify_days: 30 } });
  item = (await request('/api/notifications')).items.find(x => x.lease_id === leaseId);
  check(item && item.level === 'info' && item.detail.includes('自動續住'), 'the expiry notice is only for information');
  const updated = await request(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { end_date: addDays(today, 200), deposit_amount: 18000, tenant_name: '王大明' } });
  check(updated.created === false && updated.lease_id === leaseId && updated.room.current_tenant_name === '王大明', 'contract update should reuse the lease');
  deposits = (await request(`/api/accounts?room_id=${r201}`)).filter(x => x.category === '簽約押金');
  check(deposits.length === 1 && Number(deposits[0].amount) === 18000, 'deposit account item should follow the lease');

  // --- 快速抄表：(本期 − 上期) × 5。這位房客入住超過一期、之前沒有抄表紀錄，起始度數不自動帶入，上期要自己填
  let meter = await meterRow(billYm, property.id, r201);
  check(meter.prev_reading === null && meter.prev_source === 'stale_initial' && meter.prev_stale_initial === 1000 && meter.curr_reading === null && meter.occupied === true, `meter entry defaults: ${JSON.stringify(meter)}`);
  const saved = await request('/api/meter-entry', { method: 'POST', body: { ym: billYm, entries: [{ room_id: r201, prev_reading: 1000, curr_reading: 1234 }] } });
  check(saved.saved[0].usage === 234 && saved.saved[0].electricity_fee === 1170 && saved.saved[0].prev_reading === 1000, `meter fee: ${JSON.stringify(saved.saved[0])}`);
  let bill = await billingRow(billYm, property.id, r201);
  check(Number(bill.electricity_fee) === 1170 && Number(bill.rent) === 8000 && Number(bill.water_fee) === 0 && Number(bill.due_amount) === 9170, `billing after meter entry: ${JSON.stringify({ e: bill.electricity_fee, r: bill.rent, d: bill.due_amount })}`);
  check(bill.tenant_name === '王大明', 'billing row should show the tenant of that month');
  await expectFailure('/api/meter-entry', { method: 'POST', body: { ym: billYm, entries: [{ room_id: r201, curr_reading: 900 }] } }, 400);
  await expectFailure('/api/meter-entry', { method: 'POST', body: { ym: billYm, entries: [{ room_id: r201 }] } }, 400);

  // 下一期的上期度數 = 這一期的本期度數；更正這一期時下一期跟著更新
  const savedNext = await request('/api/meter-entry', { method: 'POST', body: { ym: nextBillYm, entries: [{ room_id: r201, curr_reading: 1300 }] } });
  check(savedNext.saved[0].prev_reading === 1234 && savedNext.saved[0].usage === 66 && savedNext.saved[0].electricity_fee === 330, 'next period should chain from the previous reading');
  // --- 對帳頁直接輸入度數（PUT /api/billing/:id）
  bill = await request(`/api/billing/${bill.id}`, { method: 'PUT', body: { curr_reading: 1250 } });
  check(bill.usage === 250 && Number(bill.electricity_fee) === 1250 && Number(bill.due_amount) === 9250, 'billing page meter input should recompute the fee');
  meter = await meterRow(nextBillYm, property.id, r201);
  check(meter.prev_reading === 1250 && meter.usage === 50 && meter.fee === 250, `correction should cascade to the next period: ${JSON.stringify(meter)}`);
  const evenBill = await billingRow(shiftYm(billYm, 1), property.id, r201);
  check(Number(evenBill.due_amount) === 8000 && !evenBill.charge_electricity, 'even months should only charge rent');
  // 只改備註不可清掉繳費日
  await request(`/api/billing/${bill.id}`, { method: 'PUT', body: { paid_date: today } });
  const noted = await request(`/api/billing/${bill.id}`, { method: 'PUT', body: { note: '測試備註' } });
  check(noted.paid_date === today && noted.note === '測試備註', 'note update should not clear the paid date');

  // --- 水費：固定金額（每月）
  await request(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { water_mode: 'fixed', water_fee: 300 } });
  bill = await billingRow(billYm, property.id, r201);
  check(Number(bill.water_fee) === 300 && Number(bill.due_amount) === 9550, `fixed water fee: ${bill.water_fee} / ${bill.due_amount}`);
  check(Number((await billingRow(shiftYm(billYm, 1), property.id, r201)).due_amount) === 8300, 'fixed water fee should also apply in even months');
  // --- 水費：起始水表度數 + 單價（跟電費同期）
  await request(`/api/properties/${property.id}`, { method: 'PUT', body: { water_rate: 20 } });
  await request(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { water_mode: 'meter', initial_water_reading: 50 } });
  meter = await meterRow(billYm, property.id, r201);
  check(meter.water_mode === 'meter' && meter.water_prev_reading === 50, 'water meter should start from the initial water reading');
  await request('/api/meter-entry', { method: 'POST', body: { ym: billYm, entries: [{ room_id: r201, water_curr_reading: 62 }] } });
  bill = await billingRow(billYm, property.id, r201);
  check(Number(bill.water_fee) === 240 && Number(bill.electricity_fee) === 1250 && Number(bill.due_amount) === 9490, `metered water fee: ${bill.water_fee} / ${bill.due_amount}`);
  check(Number((await billingRow(shiftYm(billYm, 1), property.id, r201)).water_fee) === 0, 'metered water is charged with electricity only');
  await expectFailure(`/api/rooms/${r201}/contract`, { method: 'PUT', body: { water_mode: 'bogus' } }, 400);

  // --- 租期規則：8/10 起租、隔年 8/9 結束 → 收 12 期；租期外與空房不收租
  const r301 = rooms['301'].id;
  const old = await request(`/api/rooms/${r301}/contract`, { method: 'PUT', body: { tenant_name: '陳舊約', start_date: '2024-08-10', end_date: '2025-08-09', monthly_rent: 9000, deposit_amount: 0 } });
  await request(`/api/leases/${old.lease_id}/end`, { method: 'POST', body: { ended_date: '2025-08-09' } });
  check(Number((await billingRow('2024-07', property.id, r301)).rent) === 0, 'no rent before the lease starts');
  check(Number((await billingRow('2024-08', property.id, r301)).rent) === 9000, 'first month should be billed');
  check(Number((await billingRow('2025-07', property.id, r301)).rent) === 9000, '12th period should be billed');
  const after = await billingRow('2025-08', property.id, r301);
  check(Number(after.rent) === 0 && after.payment_status === '免繳' && after.tenant_name === '', `no 13th period after the lease ended: ${JSON.stringify({ rent: after.rent, s: after.payment_status })}`);

  // --- 租約過期但未辦續約／退租：照常開帳並提醒，且可以辦退租
  const r302 = rooms['302'].id;
  const stale = await request(`/api/rooms/${r302}/contract`, { method: 'PUT', body: { tenant_name: '林過期', start_date: '2024-01-01', end_date: '2024-12-31', monthly_rent: 7000 } });
  check(Number((await billingRow(thisYm, property.id, r302)).rent) === 7000, 'holdover lease should keep billing');
  check(!(await request('/api/notifications')).items.some(x => x.lease_id === stale.lease_id), 'an expired lease should not be reported');
  const staleRooms = async () => (await request(`/api/rooms?property_id=${property.id}`)).find(room => room.id === r302);
  const staleRoom = await staleRooms();
  check(staleRoom.lease_id === stale.lease_id && staleRoom.room_status === 'occupied' && staleRoom.lease_days_left < 0, 'expired lease should stay attached to the room as occupied');
  check((await request(`/api/rent-periods?room_id=${r302}`)).periods.some(x => x.ym === shiftYm(thisYm, 1) && Number(x.due) === 7000), 'a tenant who stays on should be able to pay next month in advance');
  const staleTask = await request('/api/work-orders', { method: 'POST', body: { room_id: r302, type: 'cleaning', title: '續住清潔' } });
  await request(`/api/work-orders/${staleTask.id}`, { method: 'PUT', body: { status: 'completed' } });
  check((await staleRooms()).room_status === 'occupied', 'finishing a cleaning job must not turn an occupied room into a vacant one');
  const renewStart = (await request(`/api/leases/${stale.lease_id}`)).renew_start;
  check(renewStart >= today && renewStart.endsWith('-01'), `a new contract for a tenant who stayed on should start with the next period: ${renewStart}`);
  const moveOut = await request('/api/move-outs', { method: 'POST', body: { room_id: r302, move_out_date: today } });
  check(moveOut.id > 0, 'expired lease should still allow move-out');
  await request(`/api/move-outs/${moveOut.id}/settle`, { method: 'POST', body: {} });
  check(Number((await billingRow(shiftYm(thisYm, -1), property.id, r302)).rent) === 7000, 'months stayed after the contract end should keep their rent after move-out');
  await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: '309' } });
  const r309 = (await request(`/api/rooms?property_id=${property.id}`)).find(room => room.name === '309').id;
  await request(`/api/rooms/${r309}/contract`, { method: 'PUT', body: { tenant_name: '林快到', start_date: `${thisYm}-01`, end_date: addDays(today, 10), monthly_rent: 7000 } });

  // --- 先開帳、後補合約：租金自動帶入；手動改過的租金不被覆蓋
  const r303 = rooms['303'].id;
  check(Number((await billingRow(thisYm, property.id, r303)).due_amount) === 0, 'vacant room should have nothing due');
  await request(`/api/rooms/${r303}/contract`, { method: 'PUT', body: { tenant_name: '張新約', start_date: `${thisYm}-01`, end_date: addDays(today, 365), monthly_rent: 7000 } });
  let b303 = await billingRow(thisYm, property.id, r303);
  check(Number(b303.rent) === 7000, 'rent should follow the lease when the bill is unpaid');
  await request(`/api/billing/${b303.id}`, { method: 'PUT', body: { rent: 6500 } });
  await request(`/api/rooms/${r303}/contract`, { method: 'PUT', body: { monthly_rent: 7500 } });
  check(Number((await billingRow(thisYm, property.id, r303)).rent) === 6500, 'manually edited rent should be kept');
  b303 = await request(`/api/billing/${b303.id}`, { method: 'PUT', body: { rent_auto: true } });
  check(Number(b303.rent) === 7500, 'rent_auto should follow the lease again');

  // --- 抄表提醒統計
  notifications = await request('/api/notifications');
  check(notifications.meter.billing_ym === billYm, 'meter reminder should point at the current billing period');
  if (notifications.meter.in_window) check(notifications.meter.total >= 2 && notifications.meter.done >= 1 && notifications.items.some(x => x.type === 'meter_due'), `meter reminder: ${JSON.stringify(notifications.meter)}`);

  // --- Telegram 通知（對本機的模擬伺服器）
  await expectFailure('/api/telegram/send-now', { method: 'POST', body: {} }, 400);
  await expectFailure('/api/settings', { method: 'PUT', body: { telegram_notify_time: '25:00' } }, 400);
  const detected = await request('/api/telegram/detect-chat', { method: 'POST', body: { token: fakeToken } });
  check(detected.chats.length === 1 && detected.chats[0].id === '987654', 'chat id detection failed');
  let saved_settings = await request('/api/settings', { method: 'PUT', body: { telegram_bot_token: fakeToken, telegram_chat_id: '987654', telegram_notify_time: '08:30' } });
  check(saved_settings.telegram_bot_token === '' && saved_settings.telegram_bot_token_set === '1' && saved_settings.telegram_bot_token_hint === '…oken', 'bot token must be masked in API responses');
  check(!JSON.stringify(await request('/api/settings/network-info')).includes(fakeToken) && !JSON.stringify(await request('/api/settings')).includes(fakeToken), 'bot token leaked through the settings API');
  saved_settings = await request('/api/settings', { method: 'PUT', body: { telegram_chat_id: '987654', telegram_bot_token: '' } });
  check(saved_settings.telegram_bot_token_set === '1', 'an empty token field must not erase the saved token');
  telegramCalls.length = 0;
  await request('/api/telegram/test', { method: 'POST', body: {} });
  check(telegramCalls.length === 1 && telegramCalls[0].url === `/bot${fakeToken}/sendMessage` && String(telegramCalls[0].body.chat_id) === '987654', 'test message was not sent');
  const wrongChat = await expectFailure('/api/telegram/test', { method: 'POST', body: { chat_id: '111' } }, 502);
  check(/找不到這個 Chat ID/.test(wrongChat.message) && !wrongChat.message.includes(fakeToken), 'telegram error should be explained without leaking the token');
  telegramCalls.length = 0;
  const pushed = await request('/api/telegram/send-now', { method: 'POST', body: { only_new: true } });
  const digest = telegramCalls[0]?.body.text || '';
  check(pushed.sent && pushed.count >= 1 && digest.includes('R.E.N.T 通知') && digest.includes('309') && digest.includes('林快到'), `telegram digest: ${digest}`);
  const again = await request('/api/telegram/send-now', { method: 'POST', body: { only_new: true } });
  check(again.sent === false && telegramCalls.length === 1, 'the same reminder stage must not be pushed twice');
  await request('/api/settings', { method: 'PUT', body: { telegram_include_names: '0' } });
  telegramCalls.length = 0;
  await request('/api/telegram/send-now', { method: 'POST', body: {} });
  check(telegramCalls.length === 1 && telegramCalls[0].body.text.includes('309') && !telegramCalls[0].body.text.includes('林快到'), 'tenant names should be removable from telegram messages');
  // 英文訊息：標題、說明、日期都換，房子和房客的名字不動；不含姓名的設定一樣有效
  await expectFailure('/api/settings', { method: 'PUT', body: { telegram_lang: 'fr' } }, 400);
  await request('/api/settings', { method: 'PUT', body: { telegram_lang: 'en', telegram_include_names: '1' } });
  telegramCalls.length = 0;
  await request('/api/telegram/test', { method: 'POST', body: {} });
  await request('/api/telegram/send-now', { method: 'POST', body: {} });
  await request('/api/settings', { method: 'PUT', body: { telegram_include_names: '0' } });
  await request('/api/telegram/send-now', { method: 'POST', body: {} });
  const [enTest, enDigest, enNoNames] = telegramCalls.map(call => call.body.text);
  const own = (await request('/api/notifications')).items.map(x => x.tenant_name).concat((await request('/api/properties')).map(x => x.name)).filter(Boolean);
  const leftover = own.reduce((text, name) => text.replaceAll(name, ''), `${enTest}${enDigest}`).replaceAll('　', '');
  check(/^✅ R\.E\.N\.T: Telegram is set up/.test(enTest) && /R\.E\.N\.T reminders, [A-Z][a-z]{2} \d/.test(enDigest) && /lease ends in/.test(enDigest) && !/[\u3400-\u9fff]/.test(leftover), `the English digest should have no Chinese: ${enDigest}`);
  check(enDigest.includes('林快到') && enNoNames.includes('309') && !enNoNames.includes('林快到'), 'names can be left out of the English digest too');
  await request('/api/settings', { method: 'PUT', body: { telegram_lang: 'zh' } });
  saved_settings = await request('/api/settings', { method: 'PUT', body: { telegram_bot_token_clear: true } });
  check(saved_settings.telegram_bot_token_set === '0', 'token should be removable');

  // --- 緊急聯絡人（姓名、電話、與承租人關係）：新建與修改合約都要能存、能讀
  const emProperty = await request('/api/properties', { method: 'POST', body: { name: '緊急聯絡人測試屋', electricity_rate: 5 } });
  await request(`/api/properties/${emProperty.id}/rooms/batch`, { method: 'POST', body: { names: 'E1' } });
  const emRoom = (await request(`/api/rooms?property_id=${emProperty.id}`))[0];
  await request(`/api/rooms/${emRoom.id}/contract`, { method: 'PUT', body: { tenant_name: '王小華', phone: '0911000111', start_date: today, end_date: addDays(today, 364), monthly_rent: 7000,
    emergency_contact_name: '王大明', emergency_contact_phone: '0922000222', emergency_contact_relation: '父親' } });
  let emSaved = await request(`/api/rooms/${emRoom.id}`);
  check(emSaved.current_tenant_emergency_contact_name === '王大明' && emSaved.current_tenant_emergency_contact_phone === '0922000222' && emSaved.current_tenant_emergency_contact_relation === '父親', `emergency contact not saved on new contract: ${JSON.stringify([emSaved.current_tenant_emergency_contact_name, emSaved.current_tenant_emergency_contact_phone, emSaved.current_tenant_emergency_contact_relation])}`);
  await request(`/api/rooms/${emRoom.id}/contract`, { method: 'PUT', body: { tenant_name: '王小華', emergency_contact_name: '陳美玉', emergency_contact_phone: '0933000333', emergency_contact_relation: '母親' } });
  emSaved = await request(`/api/rooms/${emRoom.id}`);
  check(emSaved.current_tenant_emergency_contact_name === '陳美玉' && emSaved.current_tenant_emergency_contact_phone === '0933000333' && emSaved.current_tenant_emergency_contact_relation === '母親' && emSaved.current_tenant_phone === '0911000111', 'emergency contact not updated on existing contract');
  check((await request('/api/rooms')).find(item => item.id === emRoom.id).current_tenant_emergency_contact_relation === '母親', 'room list should carry the emergency contact for the mobile form');

  // --- 重算的平衡：收款、抄表後「只重算有變動的那一間」，結果必須和「全部重算」一模一樣
  const freshGet = async url => { const r = await fetch(base + url, { headers: { ...auth, 'Cache-Control': 'no-cache' } }); if (!r.ok) throw new Error(`GET ${url} [${r.status}]`); return r.json(); };
  const heavyUrls = ['/api/notifications', `/api/overview?ym=${thisYm}`, '/api/rooms', '/api/rooms-management', '/api/properties', `/api/meter-entry?ym=${billYm}`, `/api/billing?ym=${thisYm}&property_id=${emProperty.id}`, `/api/billing?ym=${billYm}&property_id=${emProperty.id}`];
  const snapshot = async () => { const out = {}; for (const url of heavyUrls) out[url] = JSON.stringify(await freshGet(url)); return out; };
  const sameAsFullRecompute = async label => {
    const incremental = await snapshot();
    await request('/api/admin/recompute', { method: 'POST', body: {} });
    const full = await snapshot();
    for (const url of heavyUrls) check(incremental[url] === full[url], `${label}: ${url} differs between incremental and full recompute`);
  };
  await snapshot();   // 先算過一次，後面的操作才會走「只重算有變動」的路
  const emBill = await billingRow(thisYm, emProperty.id, emRoom.id);
  const emPay = await request(`/api/billing/${emBill.id}/payments`, { method: 'POST', body: { amount: 3000, payment_date: today, method: 'transfer' } });
  check(Number((await freshGet('/api/rooms')).find(item => item.id === emRoom.id).billing_paid) === 3000, 'room list should show the new payment right away');
  await sameAsFullRecompute('after payment');
  await request(`/api/payments/${emPay.payment.id}`, { method: 'PUT', body: { amount: 7000 } });
  check((await freshGet('/api/rooms')).find(item => item.id === emRoom.id).billing_status === '已繳清', 'room list should follow an edited payment');
  await sameAsFullRecompute('after payment edit');
  await request('/api/meter-entry', { method: 'POST', body: { ym: billYm, entries: [{ room_id: emRoom.id, prev_reading: 100, curr_reading: 500 }] } });
  check((await freshGet(`/api/meter-entry?ym=${billYm}`)).rows.find(item => item.room_id === emRoom.id).curr_reading === 500, 'meter list should show the new reading');
  await sameAsFullRecompute('after meter entry');
  await request(`/api/billing/${emBill.id}`, { method: 'PUT', body: { rent: 7500 } });
  await sameAsFullRecompute('after manual rent');
  await request(`/api/payments/${emPay.payment.id}`, { method: 'DELETE' });
  check(Number((await freshGet('/api/rooms')).find(item => item.id === emRoom.id).billing_paid) === 0, 'room list should follow a deleted payment');
  await sameAsFullRecompute('after payment delete');
  await request('/api/meter-entry', { method: 'POST', body: { ym: billYm, entries: [{ room_id: emRoom.id, curr_reading: '' }] } });
  await sameAsFullRecompute('after clearing a reading');
  await request(`/api/billing/${emBill.id}`, { method: 'PUT', body: { rent_auto: true } });

  // --- 繳費核對：金額判讀（文字／照片辨識結果）＋ 少繳、溢繳計算
  const payParse = require('../public/pay-parse.js');
  const parsedBank = payParse.parse('轉 帳 成 功\n轉出帳號 012-345-678901\n轉入帳號 (822) 0000123456789012\n轉 帳 金 額 NT$ 8, 500\n手續 費 15 元\n交易時間 2026/12/05 14:32:10\n可用餘額 123,456', { today });
  check(parsedBank.amount === 8500 && parsedBank.date === '2026-12-05', `bank screenshot text should give 8500 on 2026-12-05, got ${parsedBank.amount} ${parsedBank.date}`);
  check(payParse.parse('房東你好，12月房租已轉 8500，帳號末五碼 54321', { today }).amount === 8500, 'chat message should give 8500');
  check(payParse.parse('交易日期：115/12/05 轉入金額：９,２００元', { today }).amount === 9200, 'full-width digits and ROC date should parse');
  check(payParse.parse('交易日期：115/12/05 轉入金額：9,200元', { today }).date === '2026-12-05', 'ROC year should convert to 2026');
  check(payParse.parse('收到 7000 另外電費 1200 共 8200', { today, expected: [8200] }).amount === 8200, 'the amount matching the bill should win');
  check(payParse.parse('你好我明天再轉', { today }).amount === null, 'text without an amount should give null');
  await request(`/api/properties/${emProperty.id}/rooms/batch`, { method: 'POST', body: { names: 'E2' } });
  const pcRoom = (await request(`/api/rooms?property_id=${emProperty.id}`)).find(item => item.name === 'E2');
  await request(`/api/rooms/${pcRoom.id}/contract`, { method: 'PUT', body: { tenant_name: '核對測試', start_date: `${shiftYm(thisYm, -1)}-01`, end_date: addDays(today, 300), monthly_rent: 7000, water_mode: 'fixed', water_fee: 300 } });
  const pcBase = await request(`/api/payment-check?room_id=${pcRoom.id}&ym=${thisYm}`);
  check(pcBase.due_amount === 7300 && pcBase.unpaid_amount === 7300 && pcBase.verdict === 'none' && pcBase.tenant_name === '核對測試', `payment check base wrong: ${JSON.stringify([pcBase.due_amount, pcBase.unpaid_amount, pcBase.verdict, pcBase.tenant_name])}`);
  check(pcBase.meter_missing === isOdd(thisYm), 'odd month without a reading should warn that electricity is not included yet');
  const pcExact = await request(`/api/payment-check?room_id=${pcRoom.id}&ym=${thisYm}&amount=7300`);
  check(pcExact.verdict === 'exact' && pcExact.difference === 0, 'exact amount should be exact');
  const pcShort = await request(`/api/payment-check?room_id=${pcRoom.id}&ym=${thisYm}&amount=7000`);
  check(pcShort.verdict === 'short' && pcShort.shortage === 300 && pcShort.unpaid_after === 300, 'paying 7000 of 7300 should be 300 short');
  const pcOver = await request(`/api/payment-check?room_id=${pcRoom.id}&ym=${thisYm}&amount=8000`);
  check(pcOver.verdict === 'over' && pcOver.overpayment === 700, 'paying 8000 of 7300 should be 700 over');
  check((await request(`/api/billing?ym=${thisYm}&property_id=${emProperty.id}`)).rows.find(item => item.room_id === pcRoom.id).paid_amount === 0, 'payment check must not record anything');
  await request(`/api/billing/${pcBase.billing_id}/payments`, { method: 'POST', body: { amount: 7000, payment_date: today, method: 'transfer' } });
  const pcSecond = await request(`/api/payment-check?room_id=${pcRoom.id}&ym=${thisYm}&amount=300`);
  check(pcSecond.verdict === 'exact' && pcSecond.paid_amount === 7000 && pcSecond.paid_after === 7300, 'second payment of 300 should settle the bill');
  const pcDuplicate = await request(`/api/payment-check?room_id=${pcRoom.id}&ym=${thisYm}&amount=7000`);
  check(pcDuplicate.possible_duplicate === true && pcDuplicate.verdict === 'over' && pcDuplicate.overpayment === 6700, 'same amount again should be flagged as a possible duplicate');
  const pcPrev = await request(`/api/payment-check?room_id=${pcRoom.id}&ym=${thisYm}&amount=7600`);
  check(pcPrev.other_unpaid.some(item => item.ym === shiftYm(thisYm, -1)) === false, 'previous month has no bill yet, so nothing else is unpaid');
  await request(`/api/billing?ym=${shiftYm(thisYm, -1)}&property_id=${emProperty.id}`);
  const pcBoth = await request(`/api/payment-check?room_id=${pcRoom.id}&ym=${thisYm}&amount=7600`);
  check(pcBoth.other_unpaid.some(item => item.ym === shiftYm(thisYm, -1) && Number(item.unpaid_amount) === 7300) && Boolean(pcBoth.hint), `overpaying by exactly last month's debt should give a hint: ${JSON.stringify([pcBoth.other_unpaid, pcBoth.hint])}`);
  await expectFailure('/api/payment-check?room_id=999999&ym=' + thisYm, {}, 404);
  await expectFailure(`/api/payment-check?room_id=${pcRoom.id}&ym=2026-13`, {}, 400);
  await expectFailure(`/api/payment-check?room_id=${pcRoom.id}&ym=${thisYm}&amount=-5`, {}, 400);
  check((await request('/api/room-options')).some(item => item.id === pcRoom.id && item.property_name === '緊急聯絡人測試屋' && item.tenant_name === '核對測試'), 'room options should list the room with its tenant');

  // --- 房東模式：只看出租狀況與收款進度的摘要，數字要跟管理者首頁一致
  await request(`/api/properties/${emProperty.id}/rooms/batch`, { method: 'POST', body: { names: 'E3' } });
  const llNear = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;
  const llFind = (summary, roomId) => summary.properties.flatMap(p => p.rooms.map(room => ({ ...room, property_name: p.name }))).find(room => room.id === roomId);
  const ll = await request('/api/landlord-summary');
  const llOverview = await request('/api/overview');
  check(ll.ym === thisYm && ll.is_current === true && ll.next_ym === null && ll.current_ym === thisYm, 'landlord summary should default to the current month');
  check(ll.totals.room_count === llOverview.room_count && ll.totals.rented_count === llOverview.rented_count && ll.totals.rented_count + ll.totals.vacant_count === ll.totals.room_count,
    `landlord occupancy should match the manager overview: ${JSON.stringify([ll.totals.room_count, ll.totals.rented_count, llOverview.room_count, llOverview.rented_count])}`);
  check(llNear(ll.totals.due, llOverview.total_due) && llNear(ll.totals.unpaid, llOverview.total_unpaid) && llNear(ll.totals.paid, llOverview.total_paid), 'landlord totals should match the manager overview');
  check(llNear(ll.totals.collected + ll.totals.unpaid, ll.totals.due) && llNear(ll.totals.collected + ll.totals.overpaid, ll.totals.paid), 'collected + unpaid should equal due, and collected + overpaid should equal paid');
  for (const key of ['room_count', 'rented_count', 'due', 'unpaid', 'collected', 'paid_rooms', 'pending_rooms', 'overdue_rooms', 'billable_rooms']) {
    check(llNear(ll.properties.reduce((sum, p) => sum + p[key], 0), ll.totals[key]), `landlord per-house ${key} should add up to the total`);
  }
  check(ll.totals.paid_rooms + ll.totals.pending_rooms + ll.totals.overdue_rooms === ll.totals.billable_rooms, 'every billable room is paid, pending or overdue');
  check(ll.totals.overdue_rooms === (await request('/api/notifications')).counts.unpaid, 'overdue rooms should match the unpaid reminder');
  check(ll.totals.unpaid > 0 && ll.totals.collection_rate < 100 && ll.totals.collection_rate >= 0, 'collection rate must stay below 100% while money is still owed');
  const llRoom = llFind(ll, pcRoom.id);
  check(llRoom.property_name === '緊急聯絡人測試屋' && llRoom.tenant_name === '核對測試' && llRoom.rented === true && llRoom.due === 7300 && llRoom.paid === 7000 && llRoom.unpaid === 300 && ['pending', 'overdue'].includes(llRoom.state),
    `landlord room row wrong: ${JSON.stringify(llRoom)}`);
  check((llRoom.state === 'overdue') === (Number(ll.today.slice(8)) > 25) && (llRoom.state === 'overdue' ? llRoom.overdue_days === Number(ll.today.slice(8)) - 25 : llRoom.overdue_days === null), 'a bill is overdue only after the rent due day');
  const llVacant = ll.properties.find(p => p.id === emProperty.id).rooms.find(room => room.name === 'E3');
  check(llVacant.state === 'vacant' && llVacant.rented === false && llVacant.due === 0 && llVacant.tenant_name === '' && llVacant.lease_end === null, `an empty room should show as vacant: ${JSON.stringify(llVacant)}`);
  check(ll.earlier_unpaid.count >= 1 && ll.earlier_unpaid.total >= 7300 && ll.earlier_unpaid.rows.some(row => row.room_id === pcRoom.id && row.ym === shiftYm(thisYm, -1) && Number(row.unpaid) === 7300), 'earlier months that are still unpaid should be listed');
  // 改繳租日之後，「待繳／逾期」的判斷要跟著變（繳租日有記起來，改合約時必須重查）。
  for (const dueDay of [28, 1]) {
    await request(`/api/rooms/${pcRoom.id}/contract`, { method: 'PUT', body: { rent_due_day: dueDay } });
    const changed = llFind(await request('/api/landlord-summary'), pcRoom.id);
    check(changed.state === (Number(ll.today.slice(8)) > dueDay ? 'overdue' : 'pending') && changed.unpaid === 300, `rent due day ${dueDay} should give the matching state, got ${changed.state}`);
  }
  check((await request('/api/landlord-summary')).totals.overdue_rooms === (await request('/api/notifications')).counts.unpaid, 'overdue rooms should still match the unpaid reminder after changing the due day');
  // 管理者收完尾款後，房東畫面要立刻跟上（只重算那一間，結果要對）。
  await request(`/api/billing/${pcBase.billing_id}/payments`, { method: 'POST', body: { amount: 300, payment_date: today, method: 'cash' } });
  const llAfter = await request('/api/landlord-summary');
  check(llFind(llAfter, pcRoom.id).state === 'paid' && llFind(llAfter, pcRoom.id).unpaid === 0 && llAfter.totals.paid_rooms === ll.totals.paid_rooms + 1 && llNear(llAfter.totals.unpaid, ll.totals.unpaid - 300) && llNear(llAfter.totals.collected, ll.totals.collected + 300),
    'landlord summary should follow a new payment');
  check(JSON.stringify(await request('/api/landlord-summary', { headers: { 'Cache-Control': 'no-cache' } })) === JSON.stringify(llAfter), 'cached and recomputed landlord summary should be identical');
  const llPrev = await request(`/api/landlord-summary?ym=${shiftYm(thisYm, -1)}`);
  check(llPrev.ym === shiftYm(thisYm, -1) && llPrev.is_current === false && llPrev.next_ym === thisYm && llFind(llPrev, pcRoom.id).state === 'overdue' && llFind(llPrev, pcRoom.id).unpaid === 7300 && llFind(llPrev, pcRoom.id).tenant_name === '核對測試',
    'last month should show the unpaid bill as overdue');
  check((await request('/api/landlord-summary?ym=2999-12')).ym === thisYm, 'future months should fall back to the current month');
  const llOldest = await request('/api/landlord-summary?ym=2000-01');
  check(llOldest.ym > '2000-01' && llOldest.prev_ym === null, 'months before the first bill should fall back to the first month with data');
  const landlordPage = await fetch(`${base}/landlord`);
  const landlordHtml = await landlordPage.text();
  check(landlordPage.status === 200 && landlordHtml.includes('/landlord.js') && landlordHtml.includes('房東模式') && (await fetch(`${base}/landlord.js`)).status === 200 && (await fetch(`${base}/landlord.css`)).status === 200, 'landlord page missing');
  check((await (await fetch(`${base}/`, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } })).text()).includes('data-up="mode-landlord"') && (await (await fetch(`${base}/m`)).text()).includes('data-mode-landlord'), 'both manager screens should offer the landlord mode switch');
  if (cloud) check((await fetch(`${base}/api/landlord-summary`)).status === 401, 'landlord summary must require login in the cloud');

  const landlordManifest = await (await fetch(`${base}/landlord.webmanifest`)).json();
  check(landlordHtml.includes('/landlord.webmanifest') && landlordManifest.start_url === '/landlord', 'home screen icon added from the landlord page must open the landlord page');

  // --- 刪除測試租約：自動開出來的 0 元帳單不算帳務，不能因此擋住刪除；真的有應收的照樣擋
  const delRoomZero = await request('/api/rooms', { method: 'POST', body: { property_id: property.id, name: 'DEL-0', rent: 0 } });
  const delLeaseZero = await request('/api/leases', { method: 'POST', body: { room_id: delRoomZero.id, name: '1', phone: '2', start_date: today, end_date: addDays(today, 364), monthly_rent: 0, deposit_amount: 0, first_rent_amount: 0 } });
  const delRoomReal = await request('/api/rooms', { method: 'POST', body: { property_id: property.id, name: 'DEL-1', rent: 6000 } });
  const delLeaseReal = await request('/api/leases', { method: 'POST', body: { room_id: delRoomReal.id, name: '真的有帳', phone: '0900111222', start_date: today, end_date: addDays(today, 364), monthly_rent: 6000, deposit_amount: 0, first_rent_amount: 0 } });
  const delBills = (await request(`/api/billing?ym=${thisYm}&property_id=${property.id}`)).rows;
  const delBillZero = delBills.find(row => row.room_id === delRoomZero.id);
  const delBillReal = delBills.find(row => row.room_id === delRoomReal.id);
  check(delBillZero && delBillZero.due_amount === 0 && delBillReal && delBillReal.due_amount === 6000, `delete test bills: ${JSON.stringify([delBillZero?.due_amount, delBillReal?.due_amount])}`);
  const oneLease = await request(`/api/leases/${delLeaseReal.id}`);
  check(oneLease.id === delLeaseReal.id && oneLease.tenant_name === '真的有帳' && oneLease.account_items.every(item => item.lease_id === delLeaseReal.id), 'a single lease should come back with its own id and items');
  const delBlockedActive = await expectFailure(`/api/leases/${delLeaseZero.id}`, { method: 'DELETE' }, 409);
  check(delBlockedActive.data.blockers.some(blocker => blocker.includes('現行租約')), 'an active lease must not be deletable');
  await request(`/api/leases/${delLeaseZero.id}/end`, { method: 'POST' });
  await request(`/api/leases/${delLeaseReal.id}/end`, { method: 'POST' });
  const delZero = await request(`/api/leases/${delLeaseZero.id}`, { method: 'DELETE' });
  check(delZero.deleted === true && !(await request('/api/leases?view=all')).some(lease => lease.id === delLeaseZero.id), 'ended lease with only zero bills should be deletable');
  check((await request(`/api/tenants/${delLeaseZero.tenant_id}`, { method: 'DELETE' })).deleted === true, 'tenant of the deleted test lease should be deletable');
  const delBlockedReal = await expectFailure(`/api/leases/${delLeaseReal.id}`, { method: 'DELETE' }, 409);
  check(delBlockedReal.data.blockers.some(blocker => blocker.includes('報帳')), `lease with a real bill must stay: ${JSON.stringify(delBlockedReal.data.blockers)}`);
  check((await request('/api/rooms')).some(room => room.id === delRoomZero.id), 'deleting a lease must not delete the room');

  if (!cloud) {
    // --- 備份（寫到暫存資料夾，不碰專案的 backups/）
    fs.mkdirSync(tempBackupDir, { recursive: true });
    await request('/api/settings', { method: 'PUT', body: { backup_location: tempBackupDir } });
    const backup = await request('/api/backups', { method: 'POST', body: {} });
    check(fs.existsSync(path.join(tempBackupDir, backup.name)) && backup.size > 0, 'manual backup file missing');
    const backups = await request('/api/backups');
    check(backups.dir === tempBackupDir && backups.files.some(file => file.name === backup.name), 'backup list should include the new backup');
    check(!fs.readdirSync(tempBackupDir).some(name => name.endsWith('.partial')), 'no half-written backup may be left behind');

    // --- 自動備份時間：到點才備份；錯過的下次補做
    const { isBackupDue } = require('../core/backup-schedule');
    const at = (day, clock) => new Date(`2026-12-${day}T${clock}:00`);
    check(isBackupDue(at(24, '22:00'), '22:00', at(23, '22:00').getTime()) && !isBackupDue(at(24, '21:59'), '22:00', at(23, '22:00').getTime()), 'backup should run exactly from the chosen time');
    check(!isBackupDue(at(24, '23:00'), '22:00', at(24, '22:00').getTime()), 'only one automatic backup per day');
    check(isBackupDue(at(24, '09:00'), '22:00', at(22, '22:00').getTime()) && isBackupDue(at(24, '09:00'), '22:00', 0), 'a missed or first backup should be made up');
    await request('/api/settings', { method: 'PUT', body: { backup_time: '21:30', backup_keep: 5 } });
    const timed = await request('/api/backups');
    check(timed.time === '21:30' && timed.keep === 5, 'backup time should be saved');
    await expectFailure('/api/settings', { method: 'PUT', body: { backup_time: '25:00' } }, 400);
    await expectFailure('/api/settings', { method: 'PUT', body: { backup_keep: 0 } }, 400);
    await expectFailure('/api/settings', { method: 'PUT', body: { backup_location: path.join(root, 'public') } }, 400);
    await expectFailure('/api/settings', { method: 'PUT', body: { backup_location: path.join(tempBackupDir, 'missing') } }, 400);
    check((await request('/api/backups')).dir === tempBackupDir, 'a refused folder must not replace the current one');
    // --- 選資料夾
    check((await request('/api/backups/folders')).folders.length > 0, 'folder picker should start with places and drives');
    const madeFolder = await request('/api/backups/folders', { method: 'POST', body: { parent: tempBackupDir, name: '我的備份' } });
    const browsed = await request(`/api/backups/folders?path=${encodeURIComponent(tempBackupDir)}`);
    check(browsed.folders.length === 1 && browsed.folders[0].path === madeFolder.path && browsed.parent === path.dirname(tempBackupDir), `folder picker lists folders only: ${JSON.stringify(browsed)}`);
    await expectFailure('/api/backups/folders', { method: 'POST', body: { parent: tempBackupDir, name: '..' } }, 400);
    await expectFailure('/api/backups/folders', { method: 'POST', body: { parent: tempBackupDir, name: 'a/b' } }, 400);
    await expectFailure(`/api/backups/folders?path=${encodeURIComponent(path.join(tempBackupDir, 'missing'))}`, {}, 404);
  } else {
    // --- 雲端版沒有本機資料夾：備份改為下載
    const backups = await request('/api/backups');
    await expectFailure('/api/backups/folders', {}, 404);
    // --- 從雲端版下載備份到電腦（對雲端模擬器實際跑一次）
    const pcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rent-pc-backup-'));
    Object.assign(process.env, { RENT_CLOUD_BACKUP_DIR: pcDir, RENT_NO_SCHEDULE: '1' });
    const pcBackup = require('./cloud-backup');
    await pcBackup.save({ url: base, folder: pcDir, time: '03:00', keep: 30, password: /^APP_PASSWORD=(.*)$/m.exec(fs.readFileSync(path.join(root, '.dev.vars'), 'utf8'))[1].trim() });
    const pcFile = await pcBackup.runBackup('auto');
    const pcData = JSON.parse(fs.readFileSync(path.join(pcDir, pcFile.name), 'utf8'));
    check(pcData.platform === 'cloudflare' && pcData.tables.rooms.length === (await request('/api/rooms')).length, 'the PC backup should hold every cloud room');
    // 雲端版網頁上的「自動備份到電腦」：改設定、按立即備份，電腦下次來問時照做；還原資料時這些設定不受影響
    const pcFolder = path.join(pcDir, '新資料夾');
    await expectFailure('/api/pc-backup', { method: 'PUT', body: { enabled: true, time: '03:00', folder: '\\\\server\\share', keep: 30 } }, 400);
    await request('/api/pc-backup', { method: 'PUT', body: { enabled: false, time: '05:20', folder: pcFolder, keep: 7 } });
    check((await request('/api/pc-backup/run', { method: 'POST', body: {} })).run_pending, 'the cloud should remember the request');
    await pcBackup.tick();
    const pcState = await request('/api/pc-backup');
    check(!pcState.run_pending && pcState.settings.time === '05:20' && pcState.report.count === 1 && fs.readdirSync(pcFolder).length === 1 && pcBackup.publicState().keep === 7, 'the PC should follow the cloud settings and report back');
    check((await fetch(`${base}/api/pc-backup`)).status === 401 && (await fetch(`${base}/api/pc-backup/agent`, { method: 'POST', body: '{}' })).status === 401, 'PC backup settings must require login');
    check(!(await request('/api/admin/export')).tables._meta, 'PC backup settings are not part of the data');
    fs.rmSync(pcDir, { recursive: true, force: true });
    check(backups.cloud === true && (await request('/api/backups', { method: 'POST', body: {} })).download === '/api/admin/export', 'cloud backup should point to the download');
  }

  // --- 退租結算：一張表一次完成；從押金扣的欠款會沖掉帳上的未繳；房客變成歷史資料
  await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: 'MO-1' } });
  const moRoom = (await request(`/api/rooms?property_id=${property.id}`)).find(room => room.name === 'MO-1');
  const moIn = await request(`/api/rooms/${moRoom.id}/contract`, { method: 'PUT', body: { tenant_name: '退租測試', start_date: `${thisYm}-01`, end_date: addDays(today, 300), monthly_rent: 6000, deposit_amount: 12000 } });
  await request(`/api/billing?ym=${thisYm}&property_id=${property.id}`);
  const moPreview = await request(`/api/rooms/${moRoom.id}/move-out-preview`);
  check(moPreview.deposit_amount === 12000 && moPreview.unpaid_total === 6000 && moPreview.unpaid_bills.length === 1 && moPreview.tenant_name === '退租測試' && !moPreview.draft, 'move-out preview should show the deposit and what is still owed');
  const moDone = await request('/api/move-outs', { method: 'POST', body: { lease_id: moIn.lease_id, move_out_date: today, unpaid_rent: 6000, unpaid_electricity: 800, cleaning_fee: 500, note: '測試', settle: true } });
  check(moDone.settlement_status === 'settled' && moDone.refund_amount === 4700, 'one call should settle the move-out and work out the refund');
  const moBill = await billingRow(thisYm, property.id, moRoom.id);
  check(moBill && moBill.unpaid_amount === 0 && moBill.paid_amount === 6000, 'rent taken from the deposit should clear the unpaid bill');
  const moTenant = (await request('/api/tenants?view=historical')).find(tenant => tenant.name === '退租測試');
  check(moTenant && !moTenant.current_lease_id && !(await request('/api/tenants?view=current')).some(tenant => tenant.name === '退租測試'), 'the tenant should move to the history list');
  const moEdit = await request(`/api/tenants/${moTenant.id}`, { method: 'PUT', body: { name: '退租測試', phone: '0900000001', national_id: 'A100000002', birth_date: '1990-01-02', guarantor_name: '補填保證人' } });
  const moAgain = (await request('/api/tenants?view=historical')).find(tenant => tenant.id === moTenant.id);
  check(moEdit.national_id === 'A100000002' && moAgain.guarantor_name === '補填保證人' && moAgain.birth_date === '1990-01-02' && moAgain.last_place.endsWith('MO-1') && moAgain.last_end_date === today, 'a former tenant should stay editable, and in the history list');
  check(!(await request(`/api/rooms/${moRoom.id}`)).current_tenant_name, 'editing a former tenant should not put them back in the room');
  check(!(await request(`/api/rooms/${moRoom.id}`)).lease_id && (await request('/api/move-outs')).some(item => item.id === moDone.id), 'the room should be free again and the settlement kept');
  await expectFailure(`/api/rooms/${moRoom.id}/move-out-preview`, {}, 404);

  // --- 工務單：維修、清潔、其他同一種單；退租後自動開清潔的，有扣修繕費再開一張維修的
  const ordersUrl = '/api/work-orders', openOrders = async () => request(`${ordersUrl}?room_id=${moRoom.id}&status=open`), roomNow = async () => request(`/api/rooms/${moRoom.id}`);
  const afterOut = await roomNow(), [cleanOrder] = await openOrders();
  check(afterOut.open_orders === 1 && cleanOrder.type === 'cleaning' && afterOut.room_status === 'cleaning', 'a move-out should leave one open cleaning order');
  const repairOrder = await request(ordersUrl, { method: 'POST', body: { room_id: moRoom.id, type: 'repair', title: '冷氣不冷', cost: 1200 } });
  const withRepair = (await request(`/api/rooms-management?property_id=${property.id}`)).find(room => room.id === moRoom.id);
  check(withRepair.open_orders === 2 && withRepair.room_status === 'repairing', 'open work orders should show on the room');
  await request(`${ordersUrl}/${repairOrder.id}`, { method: 'PUT', body: { status: 'completed' } });
  check((await roomNow()).room_status === 'cleaning', 'finishing the repair should leave the room waiting for cleaning');
  // 先登記、之後才修：費用可以空白，做完才補；費用記在做完的那個月。
  const orderExpense = async id => (await roomNow()).account_items.filter(item => item.source_type === 'repair' && item.source_id === id);
  const later = await request(ordersUrl, { method: 'POST', body: { room_id: moRoom.id, title: '水管漏水', date: '2026-01-20', note: '已約師傅' } });
  check(later.type === 'repair' && later.cost === 0 && later.completed_date === null && later.is_billable && !(await orderExpense(later.id)).length, `a work order can be logged without a cost: ${JSON.stringify(later)}`);
  const doneLater = await request(`${ordersUrl}/${later.id}`, { method: 'PUT', body: { status: 'completed', cost: 1500, completed_date: '2026-02-03' } });
  const [laterItem] = await orderExpense(later.id);
  check(doneLater.completed_date === '2026-02-03' && doneLater.date === '2026-01-20' && doneLater.note === '已約師傅' && laterItem?.year_month === '2026-02' && laterItem.category === '修繕' && Number(laterItem.amount) === 1500, `finishing should fill in the details and book the month it was done: ${JSON.stringify(laterItem)}`);
  check((await request(`${ordersUrl}?ym=2026-02`)).some(x => x.id === later.id) && !(await request(`${ordersUrl}?ym=2026-01`)).some(x => x.id === later.id), 'work orders should be listed under the month they were done');
  const changedLater = await request(`${ordersUrl}/${later.id}`, { method: 'PUT', body: { type: 'cleaning', cost: 1800, note: '改成清潔' } }), changedItems = await orderExpense(later.id);
  check(changedLater.status === 'completed' && changedLater.completed_date === '2026-02-03' && changedLater.note === '改成清潔' && changedItems.length === 1 && changedItems[0].category === '清潔費' && Number(changedItems[0].amount) === 1800, 'a finished order can still be changed, type included');
  for (const body of [{ completed_date: '2026-02-31' }, { type: 'party' }, { status: 'maybe' }]) await expectFailure(`${ordersUrl}/${later.id}`, { method: 'PUT', body }, 400);
  check((await request(`${ordersUrl}/${later.id}`, { method: 'PUT', body: { status: 'pending' } })).completed_date === null, 'reopening should clear the completed date');
  check((await request(`${ordersUrl}/${later.id}`, { method: 'PUT', body: { status: 'completed' } })).completed_date === today, 'finishing without a date means today');
  check((await request(`/api/reports?type=work_orders&ym=${thisYm}`)).rows.some(row => row.includes('水管漏水') && row.includes('清潔')), 'the work order report should list it with its type');
  await request(`${ordersUrl}/${later.id}`, { method: 'DELETE' });
  await request(`${ordersUrl}/${cleanOrder.id}`, { method: 'PUT', body: { status: 'completed' } });
  const other = await request(ordersUrl, { method: 'POST', body: { room_id: moRoom.id, type: 'other', title: '' } });
  const allDone = await roomNow();
  check(other.title === '其他' && allDone.open_orders === 1 && allDone.room_status === 'vacant' && allDone.room_status_label === '空房' && allDone.status_override === '', `with repairs and cleaning done the room should look like any other empty room: ${allDone.room_status} ${allDone.status_override}`);
  const oldWord = await request(`/api/rooms/${moRoom.id}`, { method: 'PUT', body: { status_override: 'available' } });
  check(oldWord.status_override === '' && (await roomNow()).room_status === 'vacant', 'the old "rentable" status is just an empty room now');
  await request(`${ordersUrl}/${other.id}`, { method: 'DELETE' });
  // 舊備份裡分開的維修單、清潔單，還原後要合併成工務單，內容與帳目不變。
  const oldBackup = await request('/api/admin/export'), itemsBefore = oldBackup.tables.monthly_account_items.length, place = { property_id: property.id, room_id: moRoom.id };
  oldBackup.tables.housekeeping_tasks = [
    { id: 9001, ...place, type: 'cleaning', title: '舊清潔單', description: '擦窗戶', cost: 500, status: 'completed', due_date: '2026-03-05', completed_date: '2026-03-06', note: '阿姨' },
    { id: 9002, ...place, type: 'inspection', title: '舊巡檢', description: '', cost: 0, status: 'pending', due_date: '', completed_date: null, note: '', created_at: '2026-03-07 10:00:00' }];
  for (const row of oldBackup.tables.repair_records) { delete row.type; delete row.completed_date; }
  oldBackup.tables.repair_records.push({ id: 9003, ...place, date: '2026-03-01', title: '舊維修單', description: '廚房', content: '廚房', cost: 0, status: '已完成', is_billable: 1, note: '已約師傅' });
  await request('/api/admin/import', { method: 'POST', body: { confirm: 'REPLACE', backup: oldBackup } });
  const merged = await request(`${ordersUrl}?room_id=${moRoom.id}`), byTitle = title => merged.find(x => x.title === title), oldClean = byTitle('舊清潔單'), oldRepair = byTitle('舊維修單');
  check(oldClean?.type === 'cleaning' && oldClean.note === '擦窗戶\n阿姨' && oldClean.completed_date === '2026-03-06' && !oldClean.is_billable && Number(oldClean.cost) === 500 && byTitle('舊巡檢')?.date === '2026-03-07', `old cleaning sheets should become work orders: ${JSON.stringify(oldClean)}`);
  check(oldRepair?.type === 'repair' && oldRepair.status === 'completed' && oldRepair.note === '廚房\n已約師傅', `old repair sheets should keep their notes: ${JSON.stringify(oldRepair)}`);
  const newBackup = await request('/api/admin/export');
  check(!newBackup.tables.housekeeping_tasks.length && newBackup.tables.monthly_account_items.length === itemsBefore, 'merging must not leave copies or change the books');
  for (const title of ['舊清潔單', '舊巡檢', '舊維修單']) await request(`${ordersUrl}/${byTitle(title).id}`, { method: 'DELETE' });
  const moIn2 = await request(`/api/rooms/${moRoom.id}/contract`, { method: 'PUT', body: { tenant_name: '退租測試二', start_date: `${thisYm}-01`, end_date: addDays(today, 300), monthly_rent: 6000, deposit_amount: 12000 } });
  await request('/api/move-outs', { method: 'POST', body: { lease_id: moIn2.lease_id, move_out_date: today, repair_deduction: 1500, settle: true } });
  check((await openOrders()).map(x => x.type).sort().join() === 'cleaning,repair' && (await roomNow()).room_status === 'repairing', 'a move-out with a repair charge should open both orders');
  await expectFailure(`/api/move-outs/${moDone.id}/settle`, { method: 'POST' }, 409);

  // --- 已收第一個月租金：打勾記到起租月的帳單，取消打勾就刪掉；改起租月會跟著搬
  await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: 'FR-1 FR-2' } });
  const frRooms = (await request(`/api/rooms?property_id=${property.id}`)).filter(room => room.name.startsWith('FR-'));
  const fr = frRooms.find(room => room.name === 'FR-1').id, nextYm = shiftYm(thisYm, 1), laterYm = shiftYm(thisYm, 2);
  const frSave = body => request(`/api/rooms/${fr}/contract`, { method: 'PUT', body });
  const frInfo = async () => (await request(`/api/rooms/${fr}`)).first_rent;
  await expectFailure(`/api/rooms/${fr}/contract`, { method: 'PUT', body: { tenant_name: '沒填租金', start_date: `${nextYm}-01`, end_date: addDays(today, 400), first_rent_paid: true } }, 400);
  check(!(await request(`/api/rooms/${fr}`)).lease_id, 'a refused check-in should not leave a lease behind');
  await frSave({ tenant_name: '首月測試', sign_date: today, start_date: `${nextYm}-01`, end_date: addDays(today, 400), monthly_rent: 9000, water_mode: 'fixed', water_fee: 200, first_rent_paid: true });
  let frBill = await billingRow(nextYm, property.id, fr);
  let info = await frInfo();
  check(frBill.paid_amount === 9200 && frBill.unpaid_amount === 0 && info.paid && info.ym === nextYm && info.payment_date === today, 'ticking the first rent should pay the bill of the month the lease starts');
  await frSave({ monthly_rent: 9500 });
  frBill = await billingRow(nextYm, property.id, fr);
  check(frBill.due_amount === 9700 && frBill.paid_amount === 9700, 'correcting the rent before the first month is over should correct the payment');
  await frSave({ start_date: `${laterYm}-01` });
  check((await billingRow(nextYm, property.id, fr)).paid_amount === 0 && (await billingRow(laterYm, property.id, fr)).paid_amount === 9700, 'moving the start month should move the payment');
  await frSave({ start_date: `${nextYm}-01`, first_rent_paid: false });
  check((await billingRow(nextYm, property.id, fr)).unpaid_amount === 9700 && !(await frInfo()).paid, 'unticking should remove the payment');
  await frSave({ lease_note: '沒有動打勾' });
  check(!(await frInfo()).paid, 'saving without the tick should not record a payment');
  await frSave({ first_rent_paid: true });
  await frSave({ first_rent_paid: true });
  check((await billingRow(nextYm, property.id, fr)).paid_amount === 9700, 'saving twice should not record the payment twice');
  const fr2 = frRooms.find(room => room.name === 'FR-2').id, oldYm = shiftYm(thisYm, -3);
  await request(`/api/rooms/${fr2}/contract`, { method: 'PUT', body: { tenant_name: '舊約', start_date: `${oldYm}-01`, end_date: addDays(today, 200), monthly_rent: 5000, first_rent_paid: true } });
  await request(`/api/rooms/${fr2}/contract`, { method: 'PUT', body: { monthly_rent: 6000, first_rent_paid: true } });
  check((await billingRow(oldYm, property.id, fr2)).paid_amount === 5000, 'raising the rent later should not rewrite what was collected at signing');

  // --- 同一個月交接：新舊房客各一張帳單，收款、電費、退租都不混在一起
  const hoYm = Number(thisYm.slice(5)) % 2 ? thisYm : shiftYm(thisYm, -1); // 一定是奇數月（要收電費）
  await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: 'HO-1' } });
  const ho = (await request(`/api/rooms?property_id=${property.id}`)).find(room => room.name === 'HO-1').id;
  const hoContract = body => request(`/api/rooms/${ho}/contract`, { method: 'PUT', body });
  const hoBills = async () => (await request(`/api/billing?ym=${hoYm}&property_id=${property.id}`)).rows.filter(row => row.room_id === ho);
  const hoOld = await hoContract({ tenant_name: '舊房客', start_date: `${shiftYm(hoYm, -4)}-01`, end_date: `${shiftYm(hoYm, 8)}-28`, monthly_rent: 8000, deposit_amount: 16000, initial_meter_reading: 100 });
  await hoBills();
  await request('/api/meter-entry', { method: 'POST', body: { ym: hoYm, reading_date: `${hoYm}-01`, entries: [{ room_id: ho, prev_reading: 100, curr_reading: 200 }] } });
  const hoOldBill = (await hoBills())[0];
  await request(`/api/billing/${hoOldBill.id}/payments`, { method: 'POST', body: { amount: 8000 } });
  await request('/api/move-outs', { method: 'POST', body: { lease_id: hoOld.lease_id, move_out_date: `${hoYm}-10`, settle: true } });
  await hoContract({ tenant_name: '新房客', start_date: `${hoYm}-15`, end_date: `${shiftYm(hoYm, 11)}-14`, monthly_rent: 9000, initial_meter_reading: 210, first_rent_paid: true });
  let [hoA, hoB] = await hoBills();
  check((await hoBills()).length === 2 && hoA.tenant_name === '舊房客' && hoB.tenant_name === '新房客' && hoA.shared_month, 'a handover month should have one bill per tenant');
  check(hoA.rent === 8000 && hoA.paid_amount === 8000 && hoA.electricity_fee === 500 && hoA.unpaid_amount === 500, 'the previous tenant keeps their rent, payment and electricity');
  check(hoB.rent === 9000 && hoB.paid_amount === 9000 && hoB.electricity_fee === null && hoB.unpaid_amount === 0 && hoB.overpaid_amount === 0 && !hoB.meter_here, 'the new tenant should not be mixed with the previous one');
  await request(`/api/billing/${hoA.id}/payments`, { method: 'POST', body: { amount: 500 } });
  [hoA, hoB] = await hoBills();
  check(hoA.payment_status === '已繳清' && hoB.paid_amount === 9000, 'a payment should stay on the bill it was made for');
  const hoItems = (await request(`/api/accounts?ym=${hoYm}`)).filter(item => item.room_id === ho && item.source_type === 'billing');
  check(hoItems.filter(item => item.category === '租金').map(item => `${item.tenant_name}${item.amount}`).sort().join() === ['新房客9000', '舊房客8000'].sort().join(), 'income should be listed per tenant');
  const hoCheck = await request(`/api/payment-check?room_id=${ho}&ym=${hoYm}`);
  check(hoCheck.tenant_name === '新房客' && (await request(`/api/payment-check?room_id=${ho}&ym=${hoYm}&tenant_id=${hoA.tenant_id}`)).tenant_name === '舊房客', 'payment check should let the user pick the tenant');
  check((await request(`/api/rooms/${ho}`)).billings.filter(bill => bill.ym === hoYm).length === 2, 'room history should show both bills');

  // --- 空房也要抄表：跟有人住的排在一起、算在進度裡；空著時的電費不算任何人的，度數接給下一位
  await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: 'VA-1 VA-2' } });
  const vaRooms = (await request(`/api/rooms?property_id=${property.id}`)).filter(room => room.name.startsWith('VA-'));
  const [va, vb] = vaRooms.map(room => room.id), vaYm = hoYm, vaPrev = shiftYm(hoYm, -2), readDay = `${shiftYm(vaYm, -1)}-28`;
  const vaBills = async (room, ym = vaYm) => (await request(`/api/billing?ym=${ym}&property_id=${property.id}`)).rows.filter(row => row.room_id === room);
  const vaRead = (room, ym, curr_reading, reading_date, extra = {}) => request('/api/meter-entry', { method: 'POST', body: { ym, reading_date, entries: [{ room_id: room, curr_reading, ...extra }] } });
  const vaList = await request(`/api/meter-entry?ym=${vaYm}&property_id=${property.id}`);
  check(vaList.total_count === vaList.rows.length && vaList.rows.map(x => x.room_name).join() === vaList.rows.map(x => x.room_name).sort().join() && vaList.rows.find(x => x.room_id === va).occupied === false, 'vacant rooms should be listed with the others and counted');
  await vaRead(va, vaPrev, 150, `${shiftYm(vaPrev, -1)}-28`, { prev_reading: 100 });
  await vaRead(va, vaYm, 180, readDay);
  const vacantBill = (await vaBills(va))[0];
  check(vacantBill.curr_reading === 180 && vacantBill.prev_reading === 150 && vacantBill.due_amount === 0 && vacantBill.unpaid_amount === 0, `a vacant room keeps its reading but owes nothing: ${JSON.stringify([vacantBill.due_amount, vacantBill.prev_reading])}`);
  await request(`/api/rooms/${va}/contract`, { method: 'PUT', body: { tenant_name: '空房後入住', start_date: `${vaYm}-01`, end_date: addDays(today, 300), monthly_rent: 6000 } });
  const vaTenant = (await vaBills(va))[0];
  check(vaTenant.due_amount === 6000 && !Number(vaTenant.electricity_fee), 'a new tenant should not pay for electricity used before moving in');
  check((await meterRow(shiftYm(vaYm, 2), property.id, va)).prev_reading === 180, 'the reading taken while vacant should be the next starting point');
  const vaOld = await request(`/api/rooms/${vb}/contract`, { method: 'PUT', body: { tenant_name: '搬走的人', start_date: `${shiftYm(vaYm, -5)}-01`, end_date: `${shiftYm(vaYm, 7)}-28`, monthly_rent: 7000, initial_meter_reading: 100 } });
  await request('/api/move-outs', { method: 'POST', body: { lease_id: vaOld.lease_id, move_out_date: `${shiftYm(vaYm, -1)}-10`, settle: true } });
  await vaRead(vb, vaYm, 300, readDay);
  check((await vaBills(vb)).every(bill => bill.due_amount === 0), 'a reading taken after the tenant left should not become their debt');

  // --- 答應少收：本月調整；記一筆收支選租金＝收款，不會變成兩筆收入
  await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: 'AD-1' } });
  const ad = (await request(`/api/rooms?property_id=${property.id}`)).find(room => room.name === 'AD-1').id;
  await request(`/api/rooms/${ad}/contract`, { method: 'PUT', body: { tenant_name: '減免測試', start_date: `${thisYm}-01`, end_date: addDays(today, 300), monthly_rent: 14500 } });
  const adBill = () => billingRow(thisYm, property.id, ad);
  const adRent = async () => (await request(`/api/accounts?ym=${thisYm}&room_id=${ad}&category=${encodeURIComponent('租金')}`)).filter(item => item.room_id === ad).reduce((sum, item) => sum + item.amount, 0);
  await adBill();
  const adPaid = await request('/api/accounts', { method: 'POST', body: { room_id: ad, year_month: thisYm, type: 'income', category: '租金', amount: 12500 } });
  check(adPaid.recorded_as === 'payment' && adPaid.billing.paid_amount === 12500 && adPaid.billing.payment_status === '短繳' && await adRent() === 14500, 'rent entered as income should be a payment on the bill, not a second income');
  const waived = await request(`/api/billing/${adPaid.billing.id}`, { method: 'PUT', body: { waive_rest: true } });
  check(waived.adjustment === -2000 && waived.due_amount === 12500 && waived.rent === 14500 && waived.payment_status === '已繳清' && await adRent() === 12500, 'agreeing to a lower amount should settle the month and lower the income');
  check((await request(`/api/billing/${waived.id}`, { method: 'PUT', body: { adjustment: -1000 } })).unpaid_amount === 1000, 'the adjustment should be editable');
  await expectFailure(`/api/billing/${waived.id}`, { method: 'PUT', body: { adjustment: -20000 } }, 400);
  check((await request(`/api/billing/${waived.id}`, { method: 'PUT', body: { adjustment: '' } })).unpaid_amount === 2000, 'clearing the adjustment should restore the bill');
  const adOne = await request(`/api/billing/${waived.id}/payments`, { method: 'POST', body: { amount: 1500, waive_rest: true } });
  check(adOne.billing.payment_status === '已繳清' && adOne.billing.adjustment === -500, 'a payment can waive what is left');
  const adOther = await request('/api/accounts', { method: 'POST', body: { room_id: ad, year_month: thisYm, type: 'income', category: '其他', amount: 300 } });
  check(adOther.source_type === 'manual' && (await adBill()).paid_amount === 14000, 'other income should stay a plain entry');

  // --- 計費期間：自動找出下一筆租金是哪一期、可以改期；押金繳租日與兩種備註
  await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: 'PD-1 PD-2' } });
  const pdRooms = (await request(`/api/rooms?property_id=${property.id}`)).filter(room => room.name.startsWith('PD-'));
  const [pd, pd2] = pdRooms.map(room => room.id);
  const pdStart = `${shiftYm(thisYm, -6)}-15`, pdYm = delta => shiftYm(thisYm, delta - 6);
  await request(`/api/rooms/${pd}/contract`, { method: 'PUT', body: { tenant_name: '期間測試', sign_date: pdStart, start_date: pdStart, end_date: `${pdYm(12)}-14`, monthly_rent: 6500, deposit_amount: 13000, first_rent_paid: true, room_note: '窗戶朝南', tenant_note: '晚上才在' } });
  const periodsOf = room => request(`/api/rent-periods?room_id=${room}`);
  const nextOf = async room => { const data = await periodsOf(room); return data.periods.find(x => x.key === data.suggested); };
  const pdRoom = await request(`/api/rooms/${pd}`);
  check(pdRoom.note === '窗戶朝南' && pdRoom.current_tenant_note === '晚上才在' && pdRoom.lease_rent_due_day === 25, 'room note, tenant note and the default due day should be saved');
  await request(`/api/rooms/${pd}/contract`, { method: 'PUT', body: { guarantor_name: '保證人甲', guarantor_national_id: 'A100000001', guarantor_household_address: '測試市測試路 1 號' } });
  const pdTenant = (await request(`/api/rooms/${pd}`)).tenant;
  check(pdTenant.guarantor_national_id === 'A100000001' && pdTenant.guarantor_household_address === '測試市測試路 1 號' && pdTenant.note === '晚上才在', 'guarantor id and address should be saved without touching the rest');
  let pdNext = await nextOf(pd);
  check(pdNext.ym === pdYm(1) && pdNext.period_start === `${pdYm(1)}-15` && pdNext.period_end === `${pdYm(2)}-14`, 'after the first month the next rent should be the second period');
  check((await periodsOf(pd)).periods.length === 19 && !(await request(`/api/rooms/${pd}`)).billings.some(bill => bill.ym === pdYm(1)), 'listing periods should not create bills');
  const pdPay = await request('/api/accounts', { method: 'POST', body: { room_id: pd, year_month: pdNext.ym, tenant_id: pdNext.tenant_id, type: 'income', category: '租金', amount: 6500, payment_date: pdStart } });
  check(pdPay.recorded_as === 'payment' && pdPay.billing.period_start === `${pdYm(1)}-15` && pdPay.payment.payment_date === pdStart, 'rent should land on the chosen period with its own payment date');
  await request('/api/payments', { method: 'POST', body: { room_id: pd, year_month: pdYm(2), tenant_id: pdNext.tenant_id, amount: 5000 } });
  pdNext = await nextOf(pd);
  check(pdNext.ym === pdYm(2) && pdNext.unpaid === 1500, 'a partly paid period should come first');
  // 補登時選錯期：改到別期，兩期的帳都要跟著變
  const moved = await request(`/api/payments/${pdPay.payment.id}`, { method: 'PUT', body: { year_month: pdYm(4), tenant_id: pdNext.tenant_id } });
  const pdAll = (await periodsOf(pd)).periods;
  check(moved.billing.ym === pdYm(4) && moved.billing.payment_status === '已繳清' && moved.payment.amount === 6500, 'a payment can be moved to another period');
  check(pdAll.find(x => x.ym === pdYm(1)).unpaid === 6500 && pdAll.find(x => x.ym === pdYm(4)).settled && (await nextOf(pd)).ym === pdYm(1), 'the old period should be unpaid again after moving');
  await expectFailure(`/api/payments/${pdPay.payment.id}`, { method: 'PUT', body: { year_month: pdYm(-3) } }, 400);
  check((await request(`/api/payments/${pdPay.payment.id}`)).year_month === pdYm(4), 'a refused move should change nothing');
  // 以前就住著、現在才補進系統的租約：從現在這一期開始，不會叫人從頭收
  await request(`/api/rooms/${pd2}/contract`, { method: 'PUT', body: { tenant_name: '舊約補登', start_date: `${shiftYm(thisYm, -8)}-01`, end_date: `${shiftYm(thisYm, 3)}-28`, monthly_rent: 5000 } });
  check((await nextOf(pd2)).ym === thisYm, 'a lease entered late should start from the current period');

  // --- 以前的租金跳過不算：指定從哪一期開始算；單獨一期也可以勾；取消就恢復
  await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: 'SK-1' } });
  const sk = (await request(`/api/rooms?property_id=${property.id}`)).find(room => room.name === 'SK-1').id;
  const skYm = delta => shiftYm(thisYm, delta), skSave = body => request(`/api/rooms/${sk}/contract`, { method: 'PUT', body: { tenant_name: '久住房客', start_date: `${skYm(-30)}-01`, end_date: `${skYm(6)}-28`, monthly_rent: 5000, ...body } });
  const skBill = async ym => billingRow(ym, property.id, sk), skOwed = async () => (await request('/api/tenants')).find(x => x.name === '久住房客').unpaid_amount;
  const skArrears = async () => (await request('/api/notifications')).items.find(x => x.type === 'arrears' && x.room_id === sk);
  await skSave({ first_rent_paid: true });
  for (const delta of [-20, -10, -3]) check((await skBill(skYm(delta))).unpaid_amount === 5000, 'without the tick old months count as unpaid');
  check((await skArrears())?.title.includes('個月房租未繳'), 'a paid first month long ago makes every later month overdue');
  await skSave({ skip_before: thisYm });
  check((await request(`/api/rooms/${sk}`)).skip_before === thisYm && await skOwed() === 5000 && !(await skArrears()), 'skipped months should not be owed any more');
  const skOld = await skBill(skYm(-10));
  check(skOld.payment_status === '已跳過' && skOld.due_amount === 0 && skOld.unpaid_amount === 0 && skOld.rent === 5000, 'a skipped month should say so');
  check(!(await request(`/api/accounts?ym=${skYm(-10)}&room_id=${sk}`)).some(x => x.category === '租金'), 'a skipped month is not income');
  check((await nextOf(sk)).ym === thisYm && (await periodsOf(sk)).periods.filter(x => x.skipped).length === 29, 'the next rent should be the first counted period');
  check((await request(`/api/rooms/${sk}/move-out-preview`)).unpaid_total <= 5000, 'settling should not ask for skipped months');
  const skPaid = await request('/api/payments', { method: 'POST', body: { room_id: sk, year_month: skYm(-10), amount: 3000 } });
  check(skPaid.billing.unpaid_amount === 0 && skPaid.billing.overpaid_amount === 0 && (await request(`/api/accounts?ym=${skYm(-10)}&room_id=${sk}`)).find(x => x.category === '租金').amount === 3000, 'money recorded on a skipped month counts as received only');
  await skSave({ skip_before: skYm(-2) });
  check(await skOwed() === 15000 && (await nextOf(sk)).ym === skYm(-2), 'counting from an earlier period should open every bill since then');
  const skOne = await skBill(skYm(-1));
  check((await request(`/api/billing/${skOne.id}`, { method: 'PUT', body: { skipped: true } })).unpaid_amount === 0 && await skOwed() === 10000, 'one period can be skipped on its own');
  check((await request(`/api/billing/${skOne.id}`, { method: 'PUT', body: { skipped: false } })).unpaid_amount === 5000, 'and counted again');
  await skSave({});
  check((await request(`/api/rooms/${sk}`)).skip_before === skYm(-2), 'saving the contract without touching the tick should keep it');
  await expectFailure(`/api/rooms/${sk}/contract`, { method: 'PUT', body: { skip_before: skYm(5) } }, 400);
  await skSave({ skip_before: '' });
  check((await skBill(skYm(-20))).unpaid_amount === 5000, 'removing the tick brings the old months back');

  // --- 先抄表、後補登租約：起始度數要補進那一次抄表的上期度數，電費才算得出來；更正起始度數也跟著改
  await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: 'LATE-1,LATE-2,LATE-3,LATE-4' } });
  const lateRooms = (await request(`/api/rooms?property_id=${property.id}`)).filter(room => /^LATE-[1234]$/.test(room.name)).map(room => room.id);
  // 入住在抄表那一期之內才自動帶入；入住超過一期的不帶入（lateOld）。
  const lateYm = isOdd(thisYm) ? thisYm : shiftYm(thisYm, 1), lateStart = `${shiftYm(lateYm, -2)}-02`, lateOld = `${shiftYm(thisYm, -11)}-01`;
  const lateRead = (id, ym, curr) => request('/api/electricity-readings', { method: 'POST', body: { room_id: id, ym, curr_reading: curr } });
  const lateSave = (id, body) => request(`/api/rooms/${id}/contract`, { method: 'PUT', body: { tenant_name: `補登${id}`, start_date: lateStart, end_date: addDays(today, 200), monthly_rent: 5000, skip_before: thisYm, ...body } });
  const lateBill = id => billingRow(lateYm, property.id, id);
  await lateRead(lateRooms[0], lateYm, 2200);
  await lateSave(lateRooms[0], { initial_meter_reading: 2000 });
  let late = await lateBill(lateRooms[0]);
  check(late.prev_reading === 2000 && late.usage === 200 && late.electricity_fee === 1000, `a reading taken before the lease was entered must be billed from the start value: ${JSON.stringify([late.prev_reading, late.usage, late.electricity_fee])}`);
  check(late.prev_auto === true && late.prev_source === 'lease_initial', `an auto-filled previous value is marked so the screen can lock it: ${JSON.stringify([late.prev_auto, late.prev_source])}`);
  await lateSave(lateRooms[0], { initial_meter_reading: 2100 });
  late = await lateBill(lateRooms[0]);
  check(late.prev_reading === 2100 && late.electricity_fee === 500, 'correcting the start value corrects the first bill');
  await request('/api/electricity-readings', { method: 'POST', body: { room_id: lateRooms[0], ym: lateYm, prev_reading: 2150 } });
  await lateSave(lateRooms[0], { initial_meter_reading: 2050 });
  late = await lateBill(lateRooms[0]);
  check(late.electricity_fee === 250 && late.prev_auto === false && late.prev_source === 'saved', 'a previous value typed by hand is left alone and is not locked');
  await lateRead(lateRooms[1], shiftYm(lateYm, -2), 2000);
  await lateRead(lateRooms[1], lateYm, 2200);
  await lateSave(lateRooms[1], { initial_meter_reading: 1000, start_date: lateOld });
  late = await lateBill(lateRooms[1]);
  check(late.electricity_fee === 1000 && late.prev_auto === true && late.prev_source === 'previous_reading', 'with an earlier reading the start value does not touch the current bill');
  // 入住超過一期、中間沒有抄表紀錄：起始度數不帶入，要自己填上期
  await lateSave(lateRooms[2], { initial_meter_reading: 1050, start_date: lateOld });
  let lateEntry = (await request(`/api/meter-entry?ym=${lateYm}&property_id=${property.id}`)).rows.find(row => row.room_id === lateRooms[2]);
  check(lateEntry.prev_reading === null && lateEntry.prev_stale_initial === 1050 && lateEntry.prev_auto === false, `a start value older than one period is not offered as the previous reading: ${JSON.stringify([lateEntry.prev_reading, lateEntry.prev_stale_initial, lateEntry.prev_auto])}`);
  await lateRead(lateRooms[2], lateYm, 1200);
  late = await lateBill(lateRooms[2]);
  check(late.prev_reading === null && late.electricity_fee === null && late.prev_stale_initial === 1050, `...and is not used to bill: ${JSON.stringify([late.prev_reading, late.electricity_fee])}`);
  await lateSave(lateRooms[2], { initial_meter_reading: 1050, start_date: lateOld });
  check((await lateBill(lateRooms[2])).electricity_fee === null, 'saving the contract again does not bring it in either');
  await request('/api/electricity-readings', { method: 'POST', body: { room_id: lateRooms[2], ym: lateYm, prev_reading: 1100 } });
  late = await lateBill(lateRooms[2]);
  check(late.usage === 100 && late.electricity_fee === 500 && late.prev_auto === false, `once the previous value is typed the bill is made: ${JSON.stringify([late.usage, late.electricity_fee])}`);
  const lateOut = await request(`/api/rooms/${lateRooms[2]}/move-out-preview`);
  check(lateOut.meter.value === 1200, 'move-out still starts from the last reading');
  await lateRead(lateRooms[3], lateYm, 2200);
  await lateSave(lateRooms[3], { initial_meter_reading: 2300 });
  check((await lateBill(lateRooms[3])).electricity_fee === null, 'a start value above the reading is not billed');

  // --- 只抄水表的店面（電費自己繳台電、水費不固定收）：有抄的那一期才收；沒抄不收、也不算「還沒抄」；下次從上次接著算
  const wsProp = (await request('/api/properties', { method: 'POST', body: { name: '水表測試館', electricity_rate: 5, water_rate: 20 } })).id;
  const wsPage = ym => request(`/api/meter-entry?ym=${ym}&property_id=${wsProp}`);
  await request(`/api/properties/${wsProp}/rooms/batch`, { method: 'POST', body: { names: 'WS-0' } });
  const wsYm2 = shiftYm(lateYm, 2), wsYm4 = shiftYm(lateYm, 4), wsBefore = await wsPage(wsYm2);
  await request(`/api/properties/${wsProp}/rooms/batch`, { method: 'POST', body: { names: 'WS-1' } });
  const ws = (await request(`/api/rooms?property_id=${wsProp}`)).find(room => room.name === 'WS-1').id;
  await request(`/api/rooms/${ws}/contract`, { method: 'PUT', body: { tenant_name: '水表店面', start_date: today, end_date: addDays(today, 364), monthly_rent: 30000, own_power: 1, water_mode: 'meter', initial_water_reading: 2294 } });
  const wsRate = 20;
  let wsNow = await wsPage(wsYm2), wsRow = wsNow.rows.find(row => row.room_id === ws);
  check(wsRow && wsRow.water_only === true && wsRow.water_prev_reading === 2294 && wsNow.total_count === wsBefore.total_count, `an unread water-only room is listed but not counted as waiting: ${JSON.stringify([wsRow?.water_only, wsRow?.water_prev_reading, wsNow.total_count, wsBefore.total_count])}`);
  await request('/api/meter-entry', { method: 'POST', body: { ym: wsYm2, entries: [{ room_id: ws, water_curr_reading: 2300 }] } });
  wsNow = await wsPage(wsYm2);
  check(wsNow.total_count === wsBefore.total_count + 1 && wsNow.done_count === wsBefore.done_count + 1, 'once read, the water-only room counts as done');
  const wsBill = await billingRow(wsYm2, wsProp, ws);
  check(wsRate > 0 && Number(wsBill.water_fee) === 6 * wsRate, 'the water read in a period is billed in that period');
  check(wsBill.meter_here === true && wsBill.power_skipped === true, 'the bill of a room that pays its own power bill must not ask for an electricity reading');
  wsRow = (await wsPage(wsYm4)).rows.find(row => row.room_id === ws);
  check(wsRow.water_prev_reading === 2300 && wsRow.water_curr_reading === null && Number((await billingRow(wsYm4, wsProp, ws)).water_fee) === 0, 'a period without a water reading bills nothing and the next one continues from the last reading');

  // --- 退租結算：最後一期電費、其他收支、退得比押金多或房客要補
  const seIn = async (name, extra = {}) => {
    await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: name } });
    const id = (await request(`/api/rooms?property_id=${property.id}`)).find(room => room.name === name).id;
    const { lease_id } = await request(`/api/rooms/${id}/contract`, { method: 'PUT', body: { tenant_name: `結算 ${name}`, start_date: `${shiftYm(thisYm, -5)}-15`, end_date: addDays(today, 300), monthly_rent: 6000, deposit_amount: 12000, initial_meter_reading: 100, skip_before: thisYm, ...extra } });
    return { id, lease_id };
  };
  const seRate = property.electricity_rate, seNextYm = isOdd(shiftYm(thisYm, 1)) ? shiftYm(thisYm, 1) : shiftYm(thisYm, 2);
  const se1 = await seIn('SE-1');
  const sePreview = (id, date = today) => request(`/api/rooms/${id}/move-out-preview?date=${date}`);
  check((await sePreview(se1.id)).meter.value === 100 && (await sePreview(se1.id)).meter.source === 'lease_initial', 'without a reading the contract reading is the last one');
  const seBefore = (await sePreview(se1.id)).unpaid_total;
  await request('/api/meter-entry', { method: 'POST', body: { ym: seNextYm, entries: [{ room_id: se1.id, prev_reading: 100, curr_reading: 130 }] } });
  const seAfter = await sePreview(se1.id);
  check(seAfter.meter.value === 130 && seAfter.meter.source === 'previous_reading' && seAfter.meter.date === today && seAfter.meter.rate === seRate && seAfter.date === today, 'the last reading should be filled in');
  check(seAfter.unpaid_total === seBefore + 30 * seRate && seAfter.unpaid_bills.some(bill => bill.meter_only && bill.ym === seNextYm), 'electricity already read but billed later should be settled too, without the rent');
  const seDone = await request('/api/move-outs', { method: 'POST', body: { lease_id: se1.lease_id, move_out_date: today, final_meter_reading: 150, unpaid_rent: seAfter.unpaid_total, unpaid_electricity: 20 * seRate,
    items: [{ type: 'charge', label: '最後幾天租金', amount: 1000 }, { type: 'give', label: '搬遷補貼', amount: 20000 }, { type: 'charge', label: '', amount: 0 }], settle: true, waive_unpaid: true } });
  const seRefund = 12000 - seAfter.unpaid_total - 20 * seRate - 1000 + 20000;
  check(seDone.refund_amount === seRefund && seDone.balance_amount === seRefund && seRefund > 12000 && seDone.items.length === 2 && seDone.items[1].label === '搬遷補貼', `the refund may be more than the deposit: ${JSON.stringify([seDone.refund_amount, seRefund])}`);
  check((await request(`/api/accounts?room_id=${se1.id}`)).find(x => x.category === '退租押金').amount === seRefund, 'the refund should be recorded as paid out');
  const seBills = (await request(`/api/rooms/${se1.id}`)).billings;
  check(seBills.every(bill => bill.unpaid_amount === 0) && seBills.find(bill => bill.ym === seNextYm).due_amount === 30 * seRate, 'nothing should stay unpaid after settling, and the next period only has the electricity');
  // 用電期第一天就退租（還沒到那個月的繳租日）：已經抄的電費還是他的。不管哪一天跑測試都會測到。
  const seFirst = `${shiftYm(seNextYm, -2)}-01`, se1b = await seIn('SE-1B', { start_date: `${shiftYm(seNextYm, -7)}-15` });
  await request('/api/meter-entry', { method: 'POST', body: { ym: seNextYm, reading_date: seFirst, entries: [{ room_id: se1b.id, prev_reading: 100, curr_reading: 130, reading_date: seFirst }] } });
  await request('/api/move-outs', { method: 'POST', body: { lease_id: se1b.lease_id, move_out_date: seFirst, unpaid_rent: (await sePreview(se1b.id, seFirst)).unpaid_total, settle: true, waive_unpaid: true } });
  const seFirstBill = (await request(`/api/rooms/${se1b.id}`)).billings.find(bill => bill.ym === seNextYm);
  check(seFirstBill?.due_amount === 30 * seRate && seFirstBill.paid_amount === 30 * seRate && seFirstBill.unpaid_amount === 0, `electricity read before moving out on the first day of a period stays on that tenant's bill: ${JSON.stringify(seFirstBill)}`);
  await request(`/api/rooms/${se1.id}/contract`, { method: 'PUT', body: { tenant_name: '接著住', start_date: today, end_date: addDays(today, 300), monthly_rent: 6000 } });
  const seNew = (await request(`/api/meter-entry?ym=${shiftYm(seNextYm, 2)}&property_id=${property.id}`)).rows.find(row => row.room_id === se1.id);
  check(seNew.prev_reading === 150 && seNew.prev_source === 'move_out', `the next tenant should start from the move-out reading: ${JSON.stringify(seNew)}`);
  const se2 = await seIn('SE-2');
  const seShort = await request('/api/move-outs', { method: 'POST', body: { lease_id: se2.lease_id, move_out_date: today, repair_deduction: 13000, items: [{ type: 'charge', label: '鑰匙', amount: 500 }], settle: true, waive_unpaid: true } });
  check(seShort.balance_amount === -1500 && seShort.refund_amount === 0 && (await request(`/api/accounts?room_id=${se2.id}`)).find(x => x.category === '退租補收').amount === 1500, 'the tenant may have to pay extra');
  check((await request(`/api/rooms/${se2.id}`)).billings.every(bill => bill.unpaid_amount === 0), 'what was not collected is closed with the settlement');
  const noteRoom = await seIn('SE-6');
  await request(`/api/tenants/${(await request(`/api/rooms/${noteRoom.id}`)).tenant.id}`, { method: 'PUT', body: { note: '房客的備註' } });
  const roomNoted = await request(`/api/rooms/${noteRoom.id}`, { method: 'PUT', body: { name: 'SE-6', note: '房間的備註' } });
  check(roomNoted.note === '房間的備註' && roomNoted.current_tenant_note === '房客的備註', `the room note must not overwrite the tenant note: ${roomNoted.current_tenant_note}`);
  // 收支可以記到哪一天；月份跟著日期走。舊的寫法（只給月份）照樣能存。
  const datedItem = await request('/api/accounts', { method: 'POST', body: { room_id: noteRoom.id, type: 'expense', category: '清潔費', amount: 300, item_date: '2031-03-17' } });
  check(datedItem.year_month === '2031-03' && datedItem.item_date === '2031-03-17', `an expense should keep its date: ${datedItem.year_month} ${datedItem.item_date}`);
  check((await request(`/api/accounts?ym=2031-03&room_id=${noteRoom.id}`))[0].item_date === '2031-03-17', 'the list should return the date');
  const movedItem = await request(`/api/accounts/${datedItem.id}`, { method: 'PUT', body: { year_month: '2031-04', type: 'expense', category: '清潔費', amount: 300 } });
  check(movedItem.year_month === '2031-04' && movedItem.item_date === '', 'moving an item to another month must not keep a date from the old month');
  await expectFailure('/api/accounts', { method: 'POST', body: { room_id: noteRoom.id, type: 'expense', category: '清潔費', amount: 1, item_date: '2031-02-31' } }, 400);
  await request(`/api/accounts/${datedItem.id}`, { method: 'DELETE' });
  // 電費公告單：標題與公告文字每棟各自記住，平常編輯房子不會洗掉；聯絡資訊共用。
  const noticeProp = (await request('/api/rooms')).find(room => room.id === noteRoom.id).property_id;
  await request(`/api/properties/${noticeProp}`, { method: 'PUT', body: { notice_title: '測試社區', notice_text: '第一行\n第二行' } });
  const keptNotice = await request(`/api/properties/${noticeProp}`, { method: 'PUT', body: { name: (await request('/api/properties')).find(p => p.id === noticeProp).name, electricity_rate: 5 } });
  check(keptNotice.notice_title === '測試社區' && keptNotice.notice_text === '第一行\n第二行', 'editing a house must keep its notice text');
  check((await request('/api/settings', { method: 'PUT', body: { notice_contact: '有問題請洽管理人' } })).notice_contact === '有問題請洽管理人', 'the notice contact line should be saved');
  // 公告單的樣式與圖片：只留認得的欄位；純文字同步更新；舊的純文字寫法仍可用。
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', imagesUrl = `/api/properties/${noticeProp}/notice-images`;
  const picture = await request(imagesUrl, { method: 'POST', body: { data: png } });
  check((await request(imagesUrl)).some(item => item.id === picture.id && item.data === png), 'an uploaded notice picture should come back');
  for (const data of ['data:text/html;base64,PGI+', 'data:image/svg+xml;base64,PHN2Zz4=', '']) await expectFailure(imagesUrl, { method: 'POST', body: { data } }, 400);
  const styled = await request(`/api/properties/${noticeProp}`, { method: 'PUT', body: { notice_rich: [{ t: '重要：', c: '#D00000', s: 1.5, onclick: 'x' }, { t: '準時繳費\n', c: 'red;background:url(x)' }, { img: picture.id, w: 400 }, { img: 'x' }], notice_style: { title: { c: '#1d4ed8', s: 9, img: picture.id, h: 20 }, note: { s: 1.2 } } } });
  check(styled.notice_text === '重要：準時繳費' && styled.notice_rich === JSON.stringify([{ t: '重要：', c: '#d00000', s: 1.5 }, { t: '準時繳費\n' }, { img: picture.id, w: 100 }]), `notice text styles should be cleaned: ${styled.notice_rich}`);
  check(styled.notice_style === JSON.stringify({ title: { c: '#1d4ed8', s: 3, img: picture.id, h: 20 }, note: { s: 1.2 } }) && styled.notice_title === '測試社區', `the title style should be kept: ${styled.notice_style}`);
  check((await request(`/api/properties/${noticeProp}`, { method: 'PUT', body: { electricity_rate: 5 } })).notice_rich === styled.notice_rich, 'editing a house must keep the notice styles');
  // 版面：樣式、每一欄、每一列放什麼；不認得的丟掉。
  const noticeLangOf = async lang => JSON.parse((await request(`/api/properties/${noticeProp}`, { method: 'PUT', body: { notice_style: { lang } } })).notice_style).lang;
  check(await noticeLangOf('en') === 'en' && await noticeLangOf('fr') === undefined, 'the notice language is kept for each property');
  const laid = JSON.parse((await request(`/api/properties/${noticeProp}`, { method: 'PUT', body: { notice_style: { look: 'blue', cols: [{ k: 'room', h: '房間' }, { k: 'evil' }, { k: 'water' }, { k: 'text', t: '月底前繳', x: 1 }], rows: [{ r: noteRoom.id, t: '免收' }, { k: 'sum', t: 'x' }, { k: 'text', t: '以下空白' }, { k: 'zzz' }, null], off: ['7', 'a', 7] } } })).notice_style);
  check(JSON.stringify(laid) === JSON.stringify({ title: {}, note: {}, look: 'blue', cols: [{ k: 'room', h: '房間' }, { k: 'water' }, { k: 'text', t: '月底前繳' }], rows: [{ r: noteRoom.id, t: '免收' }, { k: 'sum' }, { k: 'text', t: '以下空白' }], off: [7] }), `the notice layout should be cleaned: ${JSON.stringify(laid)}`);
  check((await request(`/api/properties/${noticeProp}`, { method: 'PUT', body: { notice_style: { look: 'x"><b>' } } })).notice_style === JSON.stringify({ title: {}, note: {} }), 'an unknown notice look should fall back to the original one');
  check((await request(`/api/properties/${noticeProp}`, { method: 'PUT', body: { notice_text: '只有文字' } })).notice_rich === '', 'plain notice text should replace the styled one');
  // 每一頁都有淺色／深色切換，而且在樣式之前載入（畫面不會先閃一下別的顏色）。
  for (const page of ['/', '/m', '/landlord', '/login.html']) {
    const html = await (await fetch(`${base}${page}`, { headers: page === '/m' ? { 'User-Agent': 'iPhone' } : {} })).text(), at = html.indexOf('/theme.js');
    check(at > 0 && at < html.search(/<link rel="stylesheet"|<style>/), `${page} should load the light/dark switch before its styles`);
  }
  check(/RentTheme/.test(await (await fetch(`${base}/theme.js`)).text()), 'the light/dark switch is missing');
  const noticePage = await fetch(`${base}/meter-notice`), noticeScript = await fetch(`${base}/meter-notice.js`);
  check(noticePage.status === 200 && /size: A4 portrait/.test(await noticePage.text()) && /toBlob/.test(await noticeScript.text()), 'the meter notice page (print or save as a picture) is missing');
  check(/event\.key !== 'Escape' \|\| event\.isComposing/.test(await (await fetch(`${base}/app.js`)).text()), 'Esc should close desktop pop-ups (but not while picking characters)');
  // 自己繳台電的房間（店面）：抄表畫面、公告單、「還有幾間沒抄」都不算；已經有度數的照樣顯示，改回來就恢復。
  const shop = await request('/api/rooms', { method: 'POST', body: { property_id: noticeProp, name: '店面測試', own_power: 1 } });
  const meterOf = async () => [await request(`/api/meter-entry?property_id=${noticeProp}`), await request(`/api/electricity?ym=&property_id=${noticeProp}`)];
  let [shopPhone, shopPc] = await meterOf();
  check(shop.own_power === 1 && !shopPhone.rows.some(row => row.room_id === shop.id) && !shopPc.rows.some(row => row.room_id === shop.id), 'a room that pays its own power bill must not be listed for meter reading or on the notice');
  check([shopPhone, shopPc].every(page => page.own_power_rooms.some(row => row.room_id === shop.id && row.last === null)) && shopPhone.total_count === shopPhone.rows.length, 'the meter pages should say which rooms are left out');
  const shopBill = (await request(`/api/billing?ym=${shopPc.ym}&property_id=${noticeProp}`)).rows.find(row => row.room_id === shop.id);
  check(shopBill && shopBill.meter_here === false, 'the monthly bill of such a room should not ask for a meter reading');
  const dueBefore = (await request('/api/notifications')).meter;
  await request(`/api/rooms/${shop.id}`, { method: 'PUT', body: { note: '只改備註' } });
  check((await request(`/api/rooms/${shop.id}`)).own_power === 1, 'editing other fields must keep the own-power switch');
  // 合約畫面也能改；沒送這個欄位時維持原樣。
  const shopLease = { tenant_name: '店面房客', start_date: today, end_date: addDays(today, 364), monthly_rent: 36000, deposit_amount: 72000 };
  await request(`/api/rooms/${shop.id}/contract`, { method: 'PUT', body: shopLease });
  check((await request(`/api/rooms/${shop.id}`)).own_power === 1, 'moving in must keep the own-power switch when the form does not send it');
  await request(`/api/rooms/${shop.id}/contract`, { method: 'PUT', body: { ...shopLease, own_power: 0 } });
  check((await request('/api/rooms')).find(row => row.id === shop.id).own_power === 0, 'the contract form should switch the room back to meter reading');
  await request(`/api/rooms/${shop.id}/contract`, { method: 'PUT', body: { ...shopLease, own_power: 1 } });
  check(!(await meterOf())[0].rows.some(row => row.room_id === shop.id), 'the contract form should take an occupied room off the meter list');
  // 台電帳單的度數：合約起始度數照填；每期度數另外記，補登多期、改、刪都可以，完全不影響帳務。
  await request(`/api/rooms/${shop.id}/contract`, { method: 'PUT', body: { ...shopLease, initial_meter_reading: 1000 } });
  const moneyOf = async () => JSON.stringify([(await request(`/api/billing?ym=${shopPc.ym}&property_id=${noticeProp}`)).rows.map(row => [row.room_id, row.due_amount, row.electricity_fee]), (await request('/api/accounts')).map(row => [row.id, row.amount]), (await request('/api/notifications')).meter]);
  await moneyOf(); // 第一次讀會把本月帳單開好，第二次才是穩定的數字。
  const moneyBefore = await moneyOf(), logUrl = `/api/rooms/${shop.id}/power-logs`, logYm = delta => { const n = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 + delta; return `${Math.floor(n / 12)}-${String(n % 12 + 1).padStart(2, '0')}`; };
  const logged = await request(logUrl, { method: 'PUT', body: { logs: [{ ym: logYm(0), reading: 1200 }, { ym: logYm(-4), reading: 800 }, { ym: logYm(-2), reading: 900 }] } });
  check(logged.logs.map(log => log.reading).join() === '1200,900,800' && logged.starts.some(start => start.reading === 1000), 'several power bills should be saved at once, newest first, with the starting reading');
  check(await moneyOf() === moneyBefore, 'power bill readings must not change bills, income/expenses or the meter reminder');
  check((await meterOf()).every(page => page.own_power_rooms.find(row => row.room_id === shop.id).last.reading === 1200 && !page.rows.some(row => row.room_id === shop.id)), 'the meter pages should show the latest power bill without asking for a reading');
  const shopOut = await request(`/api/rooms/${shop.id}/move-out-preview`);
  check(shopOut.meter.own_power === true && shopOut.meter.value === 1200, 'the move-out form should start from the latest power bill and not charge for it');
  await expectFailure(logUrl, { method: 'PUT', body: { logs: [{ ym: logYm(0), reading: 1 }, { ym: logYm(0), reading: 2 }] } }, 400);
  await expectFailure(logUrl, { method: 'PUT', body: { logs: [{ ym: logYm(0), reading: -1 }] } }, 400);
  check((await request(logUrl)).logs.length === 3, 'a rejected save must keep the old readings');
  await request(logUrl, { method: 'PUT', body: { logs: [{ ym: logYm(0), reading: 1250 }] } });
  check((await request(logUrl)).logs.length === 1, 'removed readings should be deleted');
  await expectFailure('/api/electricity-readings', { method: 'POST', body: { room_id: shop.id, ym: shopPc.ym, curr_reading: 1300 } }, 400);
  // 以前是專用電表時已經抄的那一期，切換後照樣看得到、清得掉。
  await request(`/api/rooms/${shop.id}`, { method: 'PUT', body: { own_power: 0 } });
  await request('/api/electricity-readings', { method: 'POST', body: { room_id: shop.id, ym: shopPc.ym, prev_reading: 0, curr_reading: 50 } });
  await request(`/api/rooms/${shop.id}`, { method: 'PUT', body: { own_power: 1 } });
  check((await meterOf())[1].rows.some(row => row.room_id === shop.id), 'a reading that is already there must stay visible so it can be cleared');
  await request('/api/electricity-readings', { method: 'POST', body: { room_id: shop.id, ym: shopPc.ym, curr_reading: '' } });
  await request(`/api/rooms/${shop.id}`, { method: 'PUT', body: { own_power: 0 } });
  [shopPhone, shopPc] = await meterOf();
  const dueAfter = (await request('/api/notifications')).meter;
  check(shopPhone.rows.some(row => row.room_id === shop.id) && shopPc.rows.some(row => row.room_id === shop.id) && !shopPc.own_power_rooms.length, 'switching it back should list the room again');
  check(!dueBefore.in_window || dueAfter.total === dueBefore.total + 1, `the meter reminder should not count own-power rooms: ${dueBefore.total} ${dueAfter.total}`);
  await request(`/api/rooms/${shop.id}?force=1`, { method: 'DELETE' });
  // 電腦的「電費抄表」打開就是手機在抄的那一期；填錯月份的度數找得到，清空後下一期改接正確的度數。
  const meterPhone = await request('/api/meter-entry'), meterPc = await request('/api/electricity?ym=');
  check(meterPc.ym === meterPhone.ym && meterPc.periods.includes(meterPc.ym) && meterPc.periods.length >= 20, `both layouts should open the same meter period: ${meterPc.ym} ${meterPhone.ym}`);
  const wrongYm = `${meterPc.ym.slice(0, 5)}${String(Number(meterPc.ym.slice(5)) + 1).padStart(2, '0')}`, afterYm = Number(meterPc.ym.slice(5)) === 11 ? `${Number(meterPc.ym.slice(0, 4)) + 1}-01` : `${meterPc.ym.slice(0, 5)}${String(Number(meterPc.ym.slice(5)) + 2).padStart(2, '0')}`;
  const meterRoom = noteRoom.id, saveOn = (ym, value) => request('/api/electricity-readings', { method: 'POST', body: { room_id: meterRoom, ym, curr_reading: value } });
  const pcRow = async ym => (await request(`/api/electricity?ym=${ym}`)).rows.find(row => row.room_id === meterRoom);
  await request('/api/meter-entry', { method: 'POST', body: { entries: [{ room_id: meterRoom, curr_reading: 5000 }] } });
  check((await pcRow('')).curr_reading === 5000, 'a reading entered on the phone must show up on the desktop page');
  await saveOn(wrongYm, 5000); await saveOn(afterYm, 5100);
  await request('/api/electricity-readings', { method: 'POST', body: { room_id: meterRoom, ym: wrongYm, prev_reading: 5000, curr_reading: 5050 } });
  check((await pcRow(afterYm)).usage === 50 && (await request('/api/electricity')).periods.includes(wrongYm), 'readings saved in a wrong month should be listed');
  await saveOn(wrongYm, '');
  const relinked = await pcRow(afterYm);
  check(relinked.prev_reading === 5000 && relinked.usage === 100 && !(await request('/api/electricity')).periods.includes(wrongYm), `clearing a wrong month should relink the next period: ${JSON.stringify([relinked.prev_reading, relinked.usage])}`);
  for (const ym of [afterYm, meterPc.ym]) await saveOn(ym, '');
  // 收支明細的淨額要等於真正收到的錢：押金抵掉的欠租不能算兩次收入
  const seNet = async id => (await request(`/api/accounts?room_id=${id}`)).reduce((sum, x) => sum + (x.type === 'income' ? x.amount : -x.amount), 0);
  const seCase = async (name, start, months, body) => {
    const room = await seIn(name, { start_date: start, skip_before: '' });
    for (const ym of months) await billingRow(ym, property.id, room.id);
    const preview = await sePreview(room.id);
    check(preview.unpaid_total === months.length * 6000, `${name} should owe ${months.length} months: ${preview.unpaid_total}`);
    const done = await request('/api/move-outs', { method: 'POST', body: { lease_id: room.lease_id, move_out_date: today, unpaid_rent: preview.unpaid_total, cleaning_fee: 1000, ...body, settle: true, waive_unpaid: true } });
    return [done.balance_amount, await seNet(room.id)];
  };
  const seOne = await seCase('SE-4', `${thisYm}-01`, [thisYm], { items: [{ type: 'give', label: '補貼', amount: 1500 }] });
  check(seOne[0] === 6500 && seOne[1] === 5500, `rent taken from the deposit must be income once: ${seOne}`);
  const seFrom = today.endsWith('-01') ? -2 : -1;   // 1 日退租的話，當月那一期還沒開始，不收
  const seTwo = await seCase('SE-5', `${shiftYm(thisYm, seFrom)}-01`, [shiftYm(thisYm, seFrom), shiftYm(thisYm, seFrom + 1)], {});
  check(seTwo[0] === -1000 && seTwo[1] === 13000, `the same when the tenant pays extra: ${seTwo}`);
  await expectFailure('/api/move-outs', { method: 'POST', body: { lease_id: (await seIn('SE-3')).lease_id, items: [{ label: '錯', amount: -5 }] } }, 400);

  // --- 英文 CSV：欄名、狀態、類型換成英文，使用者輸入的內容不動，數字和中文版完全一樣
  const csvOf = async url => { const r = await fetch(base + url, { headers: auth }); return { name: decodeURIComponent(r.headers.get('content-disposition')), rows: (await r.text()).replace(/^\uFEFF/, '').split('\r\n') }; };
  const exportUrls = [`/api/export/billing?ym=${thisYm}`, `/api/export/accounts?ym=${thisYm}`, '/api/export/rooms', '/api/export/work-orders',
    ...['monthly_billing', 'unpaid', 'account_items', 'deposits', 'leases_expiring', 'move_ins', 'move_outs', 'work_orders', 'work_orders_open'].map(type => `/api/export/report?type=${type}&ym=${thisYm}`)];
  for (const url of exportUrls) {
    const zh = await csvOf(url), en = await csvOf(`${url}${url.includes('?') ? '&' : '?'}lang=en`), digits = list => list.slice(1).join('\n').replace(/[^0-9\n]/g, '');
    check(/[\u3400-\u9fff]/.test(zh.rows[0]) && !/[\u3400-\u9fff]/.test(en.rows[0]) && !/[\u3400-\u9fff]/.test(en.name) && en.rows[0].split(',').length === zh.rows[0].split(',').length, `English headings and file name: ${url} ${en.rows[0]}`);
    check(en.rows.length === zh.rows.length && digits(en.rows) === digits(zh.rows), `the English file must hold the same rows and numbers: ${url}`);
  }
  const enBilling = (await csvOf(`${exportUrls[0]}&lang=en`)).rows.join('\n');
  check(/,(Yes|No),/.test(enBilling) && !/,(是|否),|已繳清|未繳/.test(enBilling), 'statuses in the English file should be English');

  // --- 刪除測試房客：沒有帳務的舊租約一起刪；有帳務的整個不動
  await request(`/api/properties/${property.id}/rooms/batch`, { method: 'POST', body: { names: 'DT-1' } });
  const dtRoom = (await request(`/api/rooms?property_id=${property.id}`)).find(room => room.name === 'DT-1').id;
  const dtLease = async (name, rent) => (await request(`/api/rooms/${dtRoom}/contract`, { method: 'PUT', body: { tenant_name: name, start_date: `${thisYm}-01`, end_date: addDays(today, 300), monthly_rent: rent } })).lease_id;
  const dt1 = await request(`/api/leases/${await dtLease('刪除測試一', 0)}`);
  await expectFailure(`/api/tenants/${dt1.tenant_id}`, { method: 'DELETE' }, 409);
  await request(`/api/leases/${dt1.id}/end`, { method: 'POST', body: {} });
  await request(`/api/tenants/${dt1.tenant_id}`, { method: 'DELETE' });
  await expectFailure(`/api/leases/${dt1.id}`, {}, 404);
  const dt2 = await request(`/api/leases/${await dtLease('刪除測試二', 7000)}`);
  await request(`/api/billing?ym=${thisYm}&property_id=${property.id}`);
  await request(`/api/leases/${dt2.id}/end`, { method: 'POST', body: {} });
  await expectFailure(`/api/tenants/${dt2.tenant_id}`, { method: 'DELETE' }, 409);
  check((await request(`/api/leases/${dt2.id}`)).id === dt2.id, 'a refused tenant deletion should keep the lease');

  // --- 完整備份／還原（JSON）：也是把資料從電腦搬到雲端的方法
  const exported = await request('/api/admin/export');
  check(exported.app === 'R.E.N.T' && exported.format === 1 && exported.tables.rooms.length > 0 && exported.tables.leases.length > 0 && !Object.keys(exported.tables).some(name => name.startsWith('_') || name.startsWith('sqlite_')), 'export should contain every data table and no internal tables');
  await expectFailure('/api/admin/import', { method: 'POST', body: { backup: exported } }, 400);
  await expectFailure('/api/admin/import', { method: 'POST', body: { confirm: 'REPLACE', backup: { app: 'other' } } }, 400);
  const extraProperty = await request('/api/properties', { method: 'POST', body: { name: '還原後應該消失', electricity_rate: 5 } });
  const billingBefore = await request(`/api/billing?ym=${exported.tables.monthly_billings[0].ym}`);
  const restored = await request('/api/admin/import', { method: 'POST', body: { confirm: 'REPLACE', backup: exported } });
  check(restored.ok && restored.imported.rooms === exported.tables.rooms.length, 'restore should report imported rows');
  const exportedAgain = await request('/api/admin/export');
  check(!(await request('/api/properties')).some(item => item.id === extraProperty.id), 'restore should replace current data');
  check(JSON.stringify(exportedAgain.tables) === JSON.stringify(exported.tables), 'export → restore → export should be identical');
  const billingAfter = await request(`/api/billing?ym=${exported.tables.monthly_billings[0].ym}`);
  check(billingAfter.rows.length === billingBefore.rows.length - 0 && billingAfter.rows.length > 0, 'billing page should still work after restore');
  const afterRestore = await request('/api/properties', { method: 'POST', body: { name: '還原後新增', electricity_rate: 5 } });
  check(afterRestore.id > Math.max(...exported.tables.properties.map(item => item.id)), 'new ids should continue after the restored ones');

  // --- 月底收租檢查：把系統日期調到當月最後一天、下個月 1 日各看一次（只能在電腦版做）
  if (!cloud) {
    const checkDb = `${tempBase}-monthend.db`, preload = `${tempBase}-date.js`;
    fs.writeFileSync(preload, 'const Real = Date, shift = new Real(process.env.FAKE_NOW).getTime() - Real.now(); global.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift); } static now() { return Real.now() + shift; } };');
    const at = async (fakeNow, work) => {
      const other = require('child_process').spawn(process.execPath, ['-r', preload, 'server.js'], { cwd: root, env: { ...process.env, APARTMENT_DB_PATH: checkDb, PORT: String(port + 1000), FAKE_NOW: fakeNow, TELEGRAM_API_BASE: 'http://127.0.0.1:9' }, stdio: 'ignore' });
      const call = async (url, method = 'GET', body = undefined) => { const response = await fetch(`http://127.0.0.1:${port + 1000}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); if (!response.ok) throw new Error(`${url} ${response.status}`); return response.json(); };
      try {
        for (let i = 0; ; i += 1) { try { await call('/api/health'); break; } catch (error) { if (i > 60) throw error; await new Promise(resolve => setTimeout(resolve, 100)); } }
        return await work(call);
      } finally { other.kill(); await new Promise(resolve => { other.on('exit', resolve); if (other.exitCode !== null || other.signalCode) resolve(); }); }
    };
    const monthCheck = async call => { const data = await call('/api/notifications'); return { item: data.items.find(x => x.type === 'month_check'), unpaidItem: data.items.some(x => x.type === 'unpaid'), total: data.counts.total }; };
    try {
      await at('2026-04-30T10:00:00', async call => {
        const house = await call('/api/properties', 'POST', { name: '月底' });
        await call(`/api/properties/${house.id}/rooms/batch`, 'POST', { names: 'A B C' });
        const [a, b] = await call('/api/rooms');
        await call(`/api/rooms/${a.id}/contract`, 'PUT', { tenant_name: '甲', start_date: '2026-04-01', end_date: '2027-03-31', monthly_rent: 5000, first_rent_paid: true });
        await call(`/api/rooms/${b.id}/contract`, 'PUT', { tenant_name: '乙', start_date: '2026-04-10', end_date: '2027-04-09', monthly_rent: 6000 });
        const found = await monthCheck(call);
        check(found.item && found.item.title.includes('2 間裡有 1 間沒繳清') && found.item.detail.includes('月底 B 未繳 $6,000') && !found.unpaidItem, 'the last day of the month should list every unpaid room');
      });
      await at('2026-05-01T10:00:00', async call => {
        check((await monthCheck(call)).item?.ym === '2026-04', 'unpaid rent from last month should still show on the 1st');
        const b = (await call('/api/rooms')).find(room => room.name === 'B');
        await call('/api/payments', 'POST', { room_id: b.id, year_month: '2026-04', amount: 6000 });
        check(!(await monthCheck(call)).item, 'the check should disappear once last month is settled');
      });
      await at('2026-04-30T20:00:00', async call => {
        const found = await monthCheck(call);
        check(found.item?.title === '4 月收租檢查：2 間全部繳清', 'the check should also say when everything is paid');
      });
      await at('2026-04-20T10:00:00', async call => check(!(await monthCheck(call)).item, 'no month check on ordinary days'));
      // 合約到期沒退租就是續住：平常不提醒，累積欠滿兩個月才通知。
      let stay;
      await at('2026-05-20T10:00:00', async call => {
        stay = (await call('/api/rooms')).find(room => room.name === 'C');
        await call(`/api/rooms/${stay.id}/contract`, 'PUT', { tenant_name: '丙', start_date: '2025-06-14', end_date: '2026-06-13', monthly_rent: 5000 });
        await call('/api/payments', 'POST', { room_id: stay.id, year_month: '2026-05', amount: 5000 });
        for (const room of (await call('/api/rooms')).filter(x => x.id !== stay.id)) for (const ym of ['2026-05', '2026-06', '2026-07']) await call('/api/payments', 'POST', { room_id: room.id, year_month: ym, amount: 6000 });
      });
      const aboutStay = async call => { const data = await call('/api/notifications'); return { all: data.items.filter(x => x.type !== 'meter_due'), arrears: data.items.find(x => x.type === 'arrears') }; };
      await at('2026-06-28T10:00:00', async call => check((await aboutStay(call)).all.length === 0, 'one unpaid month after the contract end should stay quiet'));
      await at('2026-07-20T10:00:00', async call => check((await aboutStay(call)).all.length === 0, 'the second month is not overdue before its due day'));
      await at('2026-07-26T10:00:00', async call => {
        const { all, arrears } = await aboutStay(call);
        check(all.length === 1 && arrears.title === '月底 C 累積 2 個月房租未繳，共 $10,000' && arrears.detail.includes('06/14–07/13 $5,000、07/14–08/13 $5,000') && arrears.ym === '2026-06', `two unpaid months should be reported: ${JSON.stringify(all)}`);
        await call('/api/payments', 'POST', { room_id: stay.id, year_month: '2026-06', amount: 2000 });
        check(!(await aboutStay(call)).arrears, 'a part payment brings it below two months');
        const next = await call(`/api/rent-periods?room_id=${stay.id}`);
        check(next.suggested.startsWith('2026-06|') && next.periods.some(x => x.ym === '2026-08'), 'payments should keep following the periods after the contract end');
        const old = (await call('/api/rooms')).find(room => room.id === stay.id).lease_id;
        const renewed = await call(`/api/leases/${old}/renew`, 'POST', { monthly_rent: 5500 });
        check(renewed.start_date === '2026-08-14' && (await call(`/api/rooms/${stay.id}`)).room_status === 'occupied', `a new contract should start with the next period: ${renewed.start_date}`);
        const bills = (await call(`/api/billing?ym=2026-07&property_id=${stay.property_id}`)).rows.find(row => row.room_id === stay.id);
        check(Number(bills.rent) === 5000, 'months stayed before the new contract keep the old rent');
      });
    } finally { for (const file of [preload, checkDb, `${checkDb}-wal`, `${checkDb}-shm`]) fs.rmSync(file, { force: true }); }
  }

  // --- 手機版路由
  const phoneUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
  const desktopUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
  if (!cloud) {
    const phoneHome = await fetch(`${base}/`, { redirect: 'manual', headers: { 'User-Agent': phoneUa } });
    check(phoneHome.status === 302 && phoneHome.headers.get('location') === '/m', 'phones should be redirected to /m');
    // 手機只有一個介面：以前選過「電腦版」的手機也一樣進 /m。
    const chosen = await fetch(`${base}/?ui=desktop`, { redirect: 'manual', headers: { 'User-Agent': phoneUa, Cookie: 'ui=desktop' } });
    check(chosen.status === 302 && chosen.headers.get('location') === '/m', 'phones should always get the phone UI');
  } else {
    // 雲端版的首頁是靜態檔，手機導向改由頁面裡的小段程式處理。
    check(/location\.replace\('\/m'/.test(await (await fetch(`${base}/`)).text()), 'home page should redirect phones to /m on the client');
    // 沒登入不能讀資料；網頁本身可以開。
    check((await fetch(`${base}/api/rooms`)).status === 401 && (await fetch(`${base}/api/admin/export`)).status === 401, 'cloud API must require login');
    check((await fetch(`${base}/api/properties`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' })).status === 403, 'cross-site writes must be rejected');
    check((await fetch(`${base}/login`)).status === 200, 'login page missing');
  }
  check((await fetch(`${base}/`, { redirect: 'manual', headers: { 'User-Agent': desktopUa } })).status === 200, 'desktop should get the desktop UI');
  const mobile = await fetch(`${base}/m`);
  const mobileHtml = await mobile.text();
  check(mobile.status === 200 && /<html/i.test(mobileHtml), 'mobile app page missing');
  for (const file of ['mobile-pages.js', 'mobile.js']) {
    const source = await (await fetch(`${base}/${file}`)).text();
    check(mobileHtml.includes(`src="/${file}"`) && !/ui=desktop|電腦版/.test(source), `${file} should be loaded and never send people to the desktop UI`);
  }
  // 按到視窗外面不能關閉，否則資料打到一半會不見。
  for (const file of ['app.js', 'mobile.js', 'landlord.js']) {
    const source = await (await fetch(`${base}/${file}`)).text();
    check(!/target\.id === '(modal|sheet)'|target === dialog/.test(source), `${file}: clicking outside a pop-up must not close it`);
  }
  const manifest = await fetch(`${base}/manifest.webmanifest`);
  check(manifest.status === 200 && (await manifest.json()).start_url === '/m', 'web app manifest missing');
  const network = await request('/api/settings/network-info');
  check(network.mobilePath === '/m' && (cloud ? network.cloud === true && network.cloudMobileUrl === `${base}/m` : network.port === port), 'network info should expose the mobile path');

  // 更新：由使用者決定；備份網址與備份密碼。
  const released = await (await fetch(`${base}/version.json`)).json();
  const update = await request('/api/update');
  check(/^\d+\.\d+\.\d+$/.test(released.version) && released.notes.length > 0 && update.version === released.version && update.how === (cloud ? 'actions' : 'installer'), 'the site should report its version and how to update');
  for (const html of [mobileHtml, await (await fetch(`${base}/`, { headers: { 'User-Agent': desktopUa } })).text()]) check(/site-tools\.js/.test(html) && /site-tools\.css/.test(html), 'both UIs should load the update notice');
  if (cloud) {
    const isWanted = async () => (await (await fetch(`${base}/api/update-wanted`)).json()).wanted;
    check(await isWanted() === false && update.wanted === null && update.page === 'https://github.com/someone/rent-copy/actions/workflows/deploy.yml', 'nothing is installed until the owner asks');
    await expectFailure('/api/update', { method: 'POST', body: { version: 'x' } }, 400);
    check((await fetch(`${base}/api/update`, { method: 'POST', body: '{"version":"9.9.9"}' })).status === 401 && await isWanted() === false, 'only the signed-in owner can ask for an update');
    check((await request('/api/update', { method: 'POST', body: { version: '9.9.9' } })).wanted.version === '9.9.9' && await isWanted() === true, 'asking for an update should be visible to the owner’s own workflow');
    check((await request('/api/update', { method: 'POST', body: { cancel: true } })).wanted === null && await isWanted() === false, 'the request can be cancelled');

    const file = (key, path = '/api/backup-file/RENT-backup.json') => fetch(base + path, { headers: key ? { Authorization: `Bearer ${key}` } : {} });
    check((await file()).status === 401 && (await file('0'.repeat(48))).status === 401, 'the backup address needs its key');
    const link = await request('/api/backup-link', { method: 'POST', body: {} });
    const plain = await (await file(link.key)).json();
    check(plain.app === 'R.E.N.T' && plain.tables.rooms.length > 0 && !plain.tables._meta, 'the key should download the full backup');
    const options = await request('/api/backup-options');
    check(options.link.last_at && !JSON.stringify(options).includes(link.key) && (await file(link.key, '/api/rooms')).status === 401, 'the key is shown once and opens nothing else');
    const second = await request('/api/backup-link', { method: 'POST', body: {} });
    check((await file(link.key)).status === 401 && (await file(second.key)).status === 200, 'a new key replaces the old one');

    // 備份密碼：和瀏覽器一樣，先算成金鑰再送出。
    const { subtle } = globalThis.crypto, b64 = bytes => Buffer.from(bytes).toString('base64'), salt = Buffer.alloc(16, 7), iterations = 100000;
    const derive = async password => new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, await subtle.importKey('raw', Buffer.from(password), 'PBKDF2', false, ['deriveBits']), 256));
    await expectFailure('/api/backup-password', { method: 'PUT', body: { key: b64(Buffer.alloc(8)), salt: b64(salt), iterations } }, 400);
    check((await request('/api/backup-password', { method: 'PUT', body: { key: b64(await derive('test only')), salt: b64(salt), iterations } })).encrypted === true, 'a backup password can be set');
    const sealed = await request('/api/admin/export'), viaKey = await (await file(second.key)).json();
    check(sealed.encrypted === 1 && !sealed.tables && viaKey.encrypted === 1 && sealed.iv !== viaKey.iv && sealed.rooms === plain.tables.rooms.length && !JSON.stringify(sealed).includes(plain.tables.properties[0].name), 'every backup file is encrypted once a password is set');
    const open = async password => JSON.parse(Buffer.from(await subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(sealed.iv, 'base64') }, await subtle.importKey('raw', await derive(password), 'AES-GCM', false, ['decrypt']), Buffer.from(sealed.data, 'base64'))).toString('utf8'));
    const opened = await open('test only');
    check(JSON.stringify(opened.tables) === JSON.stringify(plain.tables), 'the right password gives back the same data');
    check(await open('wrong').then(() => false, () => true), 'a wrong password must not open the file');
    await expectFailure('/api/admin/import', { method: 'POST', body: { confirm: 'REPLACE', backup: sealed } }, 400);
    await request('/api/admin/import', { method: 'POST', body: { confirm: 'REPLACE', backup: opened } });
    check((await request('/api/backup-options')).encrypted === true, 'restoring data must not remove the backup password');
    check((await request('/api/backup-password', { method: 'DELETE' })).encrypted === false && Boolean((await request('/api/admin/export')).tables), 'the password can be removed');
    check((await request('/api/backup-link', { method: 'DELETE' })).link === null && (await file(second.key)).status === 401, 'the backup address can be switched off');
  }

  console.log(`feature ok: ${checks} checks (batch rooms, contract, emergency contact, expiry notice, meter entry, water, rent periods, holdover, telegram, incremental recompute, payment check, landlord mode, backup, restore, mobile route)${cloud ? ' [cloud]' : ''}`);
}
main().catch(error => { console.error(`feature failed: ${error.message}`); process.exitCode = 1; }).finally(() => {
  stopTarget(child);
  telegramMock.close();
  setTimeout(() => {
    for (const file of [tempDb, `${tempDb}-wal`, `${tempDb}-shm`]) if (fs.existsSync(file)) fs.rmSync(file, { force: true });
    if (fs.existsSync(tempBackupDir)) fs.rmSync(tempBackupDir, { recursive: true, force: true });
  }, 300);
});
