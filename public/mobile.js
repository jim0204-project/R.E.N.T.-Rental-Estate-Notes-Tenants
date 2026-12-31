// R.E.N.T 手機介面：每天會用到的五個分頁。「更多」裡的各頁在 mobile-pages.js。與電腦畫面共用同一組 API。
'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (date, days) => { const d = new Date(`${date}T00:00:00`); d.setDate(d.getDate() + days); return localDate(d); };
const addMonths = (date, months) => { const d = new Date(`${date}T00:00:00`); const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + months); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return localDate(d); };
const shiftYm = (ym, delta) => { const [y, m] = ym.split('-').map(Number); const i = y * 12 + m - 1 + delta; return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`; };
const isOdd = ym => Number(ym.slice(5)) % 2 === 1;
const money = n => `$${Math.round(Number(n) || 0).toLocaleString('en-US')}`;
const numText = n => (n === null || n === undefined || n === '' ? '' : String(Number(n)));
const ymLabel = ym => T`${ym.slice(0, 4)} 年 ${Number(ym.slice(5))} 月`;
const store = { get: key => { try { return localStorage.getItem(key); } catch (_) { return null; } }, set: (key, value) => { try { localStorage.setItem(key, value); } catch (_) {} } };

const state = {
  tab: 'home',
  properties: [],
  propertyId: store.get('m.property') || '',
  meterYm: null,
  billYm: localDate().slice(0, 7),
  billFilter: 'all',
  ym: localDate().slice(0, 7), // 收支明細、報表看的月份
  accountType: 'all', taskView: 'open', reportType: 'monthly_billing',
  find: '',
  notifications: null,
};

async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json' }, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json().catch(() => ({}));
  // 雲端版：登入逾期或尚未登入時，帶到登入頁，登入後再回到原本的畫面。
  if (response.status === 401 && data.login_required) { location.href = `/login.html?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`; await new Promise(() => {}); }
  if (!response.ok) { const error = new Error(T.server(data.error) || T`連線失敗（${response.status}）`); error.data = data; throw error; }
  return data;
}
let toastTimer = null;
function toast(message, error = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, error ? 4200 : 2200);
}
const guard = task => Promise.resolve().then(task).catch(error => { console.error(error); toast(error.message === 'Failed to fetch' ? T('連不上系統，請確認手機有網路') : (error.message || T('操作失敗')), true); });

// ---------- 底部表單 ----------
// 按到表單外面不關閉，免得資料打到一半不見；只有取消／關閉、儲存會關。
let sheetSave = null;
function openSheet(title, html, onSave, saveLabel = T('儲存')) {
  $('#sheet-title').textContent = title;
  $('#sheet-body').innerHTML = html;
  $('#sheet-body').scrollTop = 0;
  const save = $('#sheet-save');
  save.hidden = !onSave;
  save.textContent = saveLabel;
  save.disabled = false;
  $('#sheet-cancel').textContent = onSave ? T('取消') : T('關閉');
  sheetSave = onSave || null;
  sheetAfterClose = null;
  $('#sheet').hidden = false;
}
let sheetAfterClose = null;
function closeSheet() { $('#sheet').hidden = true; $('#sheet-body').innerHTML = ''; sheetSave = null; const after = sheetAfterClose; sheetAfterClose = null; if (after) after(); }
$('#sheet-cancel').addEventListener('click', closeSheet);
$('#sheet-save').addEventListener('click', () => {
  if (!sheetSave) return;
  const button = $('#sheet-save');
  button.disabled = true;
  guard(async () => { await sheetSave(); }).finally(() => { button.disabled = false; });
});
const fieldHtml = (label, control, hint = '', required = false) => `<div class="field"><label>${esc(label)}${required ? '<em>*</em>' : ''}</label>${control}${hint ? `<div class="hint">${hint}</div>` : ''}</div>`;
const inputHtml = (id, type, value = '', attrs = '') => `<input id="${id}" type="${type}" value="${esc(value ?? '')}" ${attrs}>`;
const numberInput = (id, value = '', attrs = '') => inputHtml(id, 'text', numText(value), `inputmode="decimal" autocomplete="off" ${attrs}`);
const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };

// ---------- 共用 ----------
async function loadProperties() {
  state.properties = await api('/api/properties');
  if (state.propertyId && !state.properties.some(p => String(p.id) === String(state.propertyId))) state.propertyId = '';
  return state.properties;
}
function propertyChips(allowAll = true) {
  if (state.properties.length <= 1 && !allowAll) return '';
  const chips = state.properties.map(p => `<button type="button" class="chip ${String(p.id) === String(state.propertyId) ? 'active' : ''}" data-property="${p.id}">${esc(p.name)}</button>`).join('');
  return `<div class="chips">${allowAll ? T`<button type="button" class="chip ${state.propertyId ? '' : 'active'}" data-property="">全部</button>` : ''}${chips}</div>`;
}
function setAppbar(title, sub = '') { $('#appbar-title').textContent = title; $('#appbar-sub').textContent = sub; }
function setBadges(notifications) {
  state.notifications = notifications;
  const total = notifications.counts.total;
  $('#dot-home').hidden = !total; $('#dot-home').textContent = total;
  $('#dot-meter').hidden = !notifications.meter.missing; $('#dot-meter').textContent = notifications.meter.missing;
}
async function refreshBadges() { try { setBadges(await api('/api/notifications')); } catch (_) {} }
// 切換到房東模式：只看出租狀況與收款進度的精簡畫面；這台裝置會記住選擇。
function switchToLandlordMode() {
  try { localStorage.setItem('rent_mode', 'landlord'); } catch { /* 不能記住也照樣切換 */ }
  location.href = '/landlord';
}

// 連續輸入（抄表、收款）時，把紅點的更新合併成一次：停手 1.5 秒後才向伺服器問最新的提醒。
let badgeTimer = null;
function refreshBadgesLater(ms = 1500) { clearTimeout(badgeTimer); badgeTimer = setTimeout(refreshBadges, ms); }

// ---------- 首頁 ----------
async function renderHome() {
  setAppbar('R.E.N.T', 'Rental Estate, Notes & Tenants');
  const ym = localDate().slice(0, 7);
  const [notifications, overview] = await Promise.all([api('/api/notifications'), api(`/api/overview?ym=${ym}`)]);
  setBadges(notifications);
  const icons = { arrears: '🔴', lease_expiring: '⏰', lease_starting: '🔑', meter_due: '⚡', unpaid: '💰', month_check: '📋' };
  const alerts = notifications.items.map(item => `<button type="button" class="alert ${item.level}" data-alert="${item.type}" data-ym="${item.ym || ''}" data-room="${item.room_id || ''}">
      <span class="ico">${icons[item.type] || '•'}</span><span class="grow"><b>${esc(T.server(item.title))}</b><small>${esc(T.list(item.detail || ''))}</small></span><span class="chev">›</span></button>`).join('');
  $('#view').innerHTML = T`
    <h2>待辦提醒</h2>
    ${alerts || T('<div class="alert ok"><span class="ico">✅</span><span class="grow"><b>目前沒有待辦事項</b><small>該抄表、逾期未繳、累積欠租兩個月時會出現在這裡</small></span></div>')}
    <h2>${ymLabel(ym)}</h2>
    <div class="stats">
      <div class="stat"><span>出租中</span><b>${overview.rented_count}<small>／${overview.room_count} 間</small></b></div>
      <div class="stat"><span>空房</span><b>${overview.room_count - overview.rented_count}<small>間</small></b></div>
      <div class="stat"><span>本月應收</span><b>${money(overview.total_due)}</b></div>
      <div class="stat good"><span>已收</span><b>${money(overview.total_paid)}</b></div>
      <div class="stat ${overview.total_unpaid > 0 ? 'bad' : ''}"><span>未收</span><b>${money(overview.total_unpaid)}</b></div>
      <div class="stat"><span>租約將到期</span><b>${overview.expiring_lease_count}<small>件</small></b></div>
      <button type="button" class="stat" data-go="accounts"><span>本月支出</span><b>${money(overview.total_expense)}</b></button>
      <button type="button" class="stat" data-go="accounts"><span>本月淨額</span><b>${signed(overview.net_amount)}</b></button>
    </div>
    <div class="stack">
      <button type="button" class="btn primary block" data-go="meter">⚡ 抄電表</button>
      <button type="button" class="btn block" data-go="billing">💰 對帳／收款</button>
      <button type="button" class="btn block" data-pay-check="1">🧾 繳費核對（轉帳截圖／文字）</button>
      <button type="button" class="btn block" data-do="account-new">🧾 記一筆收支</button>
      ${overview.repairing_count + overview.cleaning_count ? T`<button type="button" class="btn block" data-go="tasks">🛠️ 待修繕 ${overview.repairing_count} 間、待打掃 ${overview.cleaning_count} 間</button>` : ''}
    </div>`;
}

// ---------- 抄表 ----------
function meterCalc(row, value) {
  if (value === '' || value === null) return { text: row.prev_reading == null ? (row.prev_stale_initial != null ? T('入住超過一期：上期要自己填（點房號）') : row.occupied ? T('上期：未設定（點房號補上）') : T('上期：還沒有紀錄')) : T`上期 ${numText(row.prev_reading)}`, bad: false };
  const curr = Number(value);
  if (!Number.isFinite(curr)) return { text: T('請輸入數字'), bad: true };
  if (row.prev_reading == null) return row.occupied ? { text: T('缺上期度數（點房號補上）'), bad: true } : { text: T('第一次抄表，下一期開始算用電'), bad: false };
  const usage = Math.round((curr - row.prev_reading) * 100) / 100;
  if (usage < 0) return { text: T`小於上期 ${numText(row.prev_reading)}`, bad: true };
  return { text: T`上期 ${numText(row.prev_reading)}｜用 ${numText(usage)} 度${row.occupied ? ` = ${money(usage * row.rate)}` : T('（空房不收費）')}`, bad: false };
}
let meterRows = [];
async function renderMeter() {
  await loadProperties();
  const data = await api(`/api/meter-entry?${state.meterYm ? `ym=${state.meterYm}&` : ''}${state.propertyId ? `property_id=${state.propertyId}` : ''}`);
  state.meterYm = data.ym;
  meterRows = data.rows;
  setAppbar(T('抄電表'), T`只要輸入本期度數，電費自動計算`);
  const startM = Number(data.period_start_ym.slice(5)), endM = Number(data.period_end_ym.slice(5));
  const rowHtml = row => {
    const calc = meterCalc(row, row.curr_reading);
    const water = row.water_mode === 'meter' ? T`<div class="meter-input"><label>水表 本期</label><input type="text" inputmode="decimal" autocomplete="off" enterkeyhint="next" data-water="${row.room_id}" value="${numText(row.water_curr_reading)}" placeholder="${row.water_prev_reading == null ? '' : T`上期 ${numText(row.water_prev_reading)}`}"></div>` : '';
    return `<div class="meter-row ${row.curr_reading != null ? 'done' : ''}" data-row="${row.room_id}">
      <button type="button" class="meter-room" data-meter-detail="${row.room_id}">
        <b>${esc(row.room_name)}</b>
        <span>${esc(row.tenant_name || (row.occupied ? '' : T('空房')))}</span>
        <span class="calc ${calc.bad ? 'bad' : ''}" data-calc="${row.room_id}">${esc(calc.text)}</span>
      </button>
      <div class="meter-inputs">${row.water_only ? '' : T`<div class="meter-input"><label>本期度數</label><input type="text" inputmode="decimal" autocomplete="off" enterkeyhint="next" data-meter="${row.room_id}" value="${numText(row.curr_reading)}"></div>`}${water}</div>
    </div>`;
  };
  // 每一棟自成一段，棟名捲動時停在最上面；只看一棟時上面已經選了，不用再寫。
  const houses = [...new Set(data.rows.map(row => row.property_name))].map(name => [name, data.rows.filter(row => row.property_name === name)]);
  const housesHtml = houses.map(([name, rows]) => `<section class="meter-house">${state.propertyId ? '' : `<h2 class="meter-house-name"><span>${esc(name)}</span><small data-house="${esc(name)}">${houseDone(rows)}</small></h2>`}${rows.map(rowHtml).join('')}</section>`).join('');
  $('#view').innerHTML = T`
    ${propertyChips(true)}
    <div class="period">
      <button type="button" data-meter-shift="-2" aria-label="上一期">‹</button>
      <div><b>${data.period_start_ym.slice(0, 4)} 年 ${startM}–${endM} 月用電</b><small>${Number(data.ym.slice(5))} 月收費${data.ym === data.suggested_ym ? T('｜本期') : ''}</small></div>
      <button type="button" data-meter-shift="2" aria-label="下一期">›</button>
    </div>
    <div class="card"><div class="row"><span>已抄 <b id="meter-done">${data.done_count}</b>／<span id="meter-total">${data.total_count}</span> 間</span><span class="small muted">輸入後自動儲存</span></div>
      <div class="progress"><i id="meter-bar" style="width:${data.total_count ? Math.round(data.done_count / data.total_count * 100) : 0}%"></i></div></div>
    <a class="btn block sm" href="/meter-notice?ym=${data.ym}${state.propertyId ? `&property_id=${state.propertyId}` : ''}" style="margin-bottom:12px">🖼 這一期的電費公告單（存成圖片／列印）</a>
    ${housesHtml || T('<div class="empty">還沒有房間。<br>請先到「房間」新增房號。</div>')}
    ${data.own_power_rooms.length ? T`<div class="section-title">台電帳單（不用每期抄，想到再補登）</div>${data.own_power_rooms.map(room => `<button type="button" class="card power-room" data-do="power-log" data-id="${room.room_id}"><span><b>${esc(room.room_name)}</b>${state.propertyId ? '' : T`　<span class="muted">${esc(room.property_name)}</span>`}<small>${esc(PowerLog.last(room))}</small></span><span aria-hidden="true">›</span></button>`).join('')}` : ''}`;
}
const meterDone = rows => rows.filter(r => (r.water_only ? r.water_curr_reading : r.curr_reading) != null).length;
// 只抄水表的房間不固定收：這一期有抄才算進去。
const meterTotal = rows => rows.filter(r => !r.water_only || r.water_curr_reading != null).length;
const houseDone = rows => T`已抄 ${meterDone(rows)}／${meterTotal(rows)} 間`;
function updateMeterProgress() {
  const done = meterDone(meterRows);
  for (const el of $$('[data-house]')) el.textContent = houseDone(meterRows.filter(row => row.property_name === el.dataset.house));
  if ($('#meter-done')) $('#meter-done').textContent = done;
  if ($('#meter-total')) $('#meter-total').textContent = meterTotal(meterRows);
  if ($('#meter-bar')) $('#meter-bar').style.width = `${meterTotal(meterRows) ? Math.round(done / meterTotal(meterRows) * 100) : 0}%`;
}
async function saveMeterInput(input, kind) {
  const roomId = Number(kind === 'water' ? input.dataset.water : input.dataset.meter);
  const row = meterRows.find(r => r.room_id === roomId);
  const rowEl = input.closest('.meter-row');
  const value = input.value.trim();
  const original = numText(kind === 'water' ? row.water_curr_reading : row.curr_reading);
  if (value === original) return;
  if (value !== '' && !Number.isFinite(Number(value))) { rowEl.classList.add('error'); toast(T('請輸入數字'), true); return; }
  try {
    const result = await api('/api/meter-entry', { method: 'POST', body: { ym: state.meterYm, entries: [{ room_id: roomId, [kind === 'water' ? 'water_curr_reading' : 'curr_reading']: value }] } });
    const saved = result.saved[0];
    rowEl.classList.remove('error');
    if (kind === 'water') { row.water_curr_reading = value === '' ? null : Number(value); toast(Number(row.water_rate) > 0 ? T`${row.room_name} 水表已儲存${saved.water_fee != null ? T`，水費 ${money(saved.water_fee)}` : ''}` : T`${row.room_name} 水表已儲存；尚未設定水費單價，請到「房間」點房子旁的 ✎ 設定`, !(Number(row.water_rate) > 0)); }
    else {
      row.curr_reading = saved.curr_reading; row.prev_reading = saved.prev_reading;
      rowEl.classList.toggle('done', saved.curr_reading != null);
      const calc = meterCalc(row, saved.curr_reading);
      const calcEl = $(`[data-calc="${roomId}"]`); calcEl.textContent = calc.text; calcEl.classList.toggle('bad', calc.bad);
      toast(saved.curr_reading == null ? T`${row.room_name} 已清除` : saved.missing_prev ? T`${row.room_name} 已儲存${row.occupied ? T('，但缺上期度數') : ''}` : T`${row.room_name} 已儲存：${numText(saved.usage)} 度${row.occupied ? ` ${money(saved.electricity_fee)}` : ''}`);
      updateMeterProgress();
      const meter = state.notifications && state.notifications.meter;
      if (meter && meter.in_window && meter.billing_ym === state.meterYm) {
        meter.missing = Math.max(0, meter.missing + (original === '' ? 0 : 1) - (saved.curr_reading == null ? 0 : 1));
        $('#dot-meter').hidden = !meter.missing; $('#dot-meter').textContent = meter.missing;
      }
      refreshBadgesLater();
    }
  } catch (error) {
    rowEl.classList.add('error');
    toast(error.message, true);
  }
}
// 打勾的地方：只有點在框上（和框四周一點點）才算。點旁邊的字或卡片空白不會打勾、也不會取消，免得不小心碰到。
document.addEventListener('click', event => {
  const label = event.target.closest('label');
  if (!label || event.target.matches('input')) return;
  const box = label.control || label.querySelector('input[type=checkbox]');
  if (!box || box.type !== 'checkbox') return;
  const r = box.getBoundingClientRect(), x = event.clientX, y = event.clientY, margin = 12;
  if (!(x >= r.left - margin && x <= r.right + margin && y >= r.top - margin && y <= r.bottom + margin)) event.preventDefault();
}, true);
// 自動帶入的上期度數先上鎖，點一下確認後才能改，才不會不小心蓋掉。
function lockAutoPrev(id, isAuto) {
  const el = $(`#${id}`);
  if (!el || !isAuto || el.value === '') return;
  el.readOnly = true; el.classList.add('locked');
  el.onclick = () => {
    if (!el.readOnly) return;
    if (!confirm(T`上期度數 ${el.value} 是自動帶入的。\n\n確定要自己改嗎？`)) { el.blur(); return; }
    el.readOnly = false; el.classList.remove('locked'); el.focus(); el.select();
  };
}
const prevHint = row => (row.prev_stale_initial != null ? T`入住已超過一期，合約的起始度數（${numText(row.prev_stale_initial)}）沒有自動帶入。請填最近一次已經收過電費的度數`
  : `${{ lease_initial: T('自動帶入：合約的起始電表度數'), previous_reading: T('自動帶入：上一期的抄表'), move_out: T('自動帶入：前一位房客退租當天的度數'), power_log: T('自動帶入：最近一次台電帳單的度數') }[row.prev_source] || (row.prev_source === 'none' ? T('第一次抄表請手動輸入') : '')}${row.prev_auto ? T('。要改請點一下') : ''}`);
function openMeterDetail(roomId) {
  const row = meterRows.find(r => r.room_id === Number(roomId));
  if (!row) return;
  const water = row.water_mode === 'meter' ? T`<div class="section-title">水表</div><div class="two">${fieldHtml(T('上期水表度數'), numberInput('md-wprev', row.water_prev_reading))}${fieldHtml(T('本期水表度數'), numberInput('md-wcurr', row.water_curr_reading))}</div>` : '';
  openSheet(T`${row.room_name}｜電表`, T`
    <div class="two">${fieldHtml(T('上期度數'), numberInput('md-prev', row.prev_reading), prevHint(row))}
    ${fieldHtml(T('本期度數'), numberInput('md-curr', row.curr_reading))}</div>
    ${fieldHtml(T('抄表日期'), inputHtml('md-date', 'date', row.reading_date || localDate()))}
    ${water}
    <div class="card small muted">電費 =（本期度數 − 上期度數）× ${numText(row.rate)} 元／度<br>若換過電表，請把上期度數改成新電表的起始度數。</div>`, async () => {
    const entry = { room_id: row.room_id, prev_reading: val('md-prev'), curr_reading: val('md-curr'), reading_date: val('md-date') };
    if (row.water_mode === 'meter') { entry.water_prev_reading = val('md-wprev'); entry.water_curr_reading = val('md-wcurr'); }
    await api('/api/meter-entry', { method: 'POST', body: { ym: state.meterYm, entries: [entry] } });
    closeSheet(); toast(T('已儲存')); await renderMeter(); refreshBadges();
  });
  lockAutoPrev('md-prev', row.prev_auto);
}

// ---------- 對帳 ----------
let billRows = [];
const statusBadge = status => `<span class="badge ${status === '已繳清' ? 'green' : status === '溢繳' ? 'blue' : status === '短繳' ? 'orange' : status === '未繳' ? 'red' : ''}">${esc(T.server(status))}</span>`;
async function renderBilling() {
  await loadProperties();
  setAppbar(T('對帳'), T('租金＋電費＋水費，收款後自動更新'));
  const properties = state.propertyId ? state.properties.filter(p => String(p.id) === String(state.propertyId)) : state.properties;
  const results = await Promise.all(properties.map(p => api(`/api/billing?ym=${state.billYm}&property_id=${p.id}`)));
  billRows = results.flatMap(r => r.rows).filter(billVisible);
  drawBilling();
}
const billVisible = r => r.occupied || Number(r.due_amount) > 0 || Number(r.paid_amount) > 0;
// 收款或抄表後只重抓那一棟的帳，其他棟沿用畫面上的資料（房子多的時候快很多，也省流量）。
async function refreshBillingProperty(propertyId) {
  const fresh = (await api(`/api/billing?ym=${state.billYm}&property_id=${propertyId}`)).rows.filter(billVisible);
  const at = billRows.findIndex(r => r.property_id === propertyId);
  const rest = billRows.filter(r => r.property_id !== propertyId);
  const before = at < 0 ? rest.length : billRows.slice(0, at).filter(r => r.property_id !== propertyId).length;
  billRows = [...rest.slice(0, before), ...fresh, ...rest.slice(before)];
  const scroll = window.scrollY;
  drawBilling();
  window.scrollTo(0, scroll);
}
function drawBilling() {
  const odd = isOdd(state.billYm);
  const sum = key => billRows.reduce((total, row) => total + (Number(row[key]) || 0), 0);
  const filtered = billRows.filter(row => state.billFilter === 'all' || (state.billFilter === 'unpaid' ? Number(row.unpaid_amount) > 0 : Number(row.unpaid_amount) === 0));
  const card = row => {
    const needMeter = odd && row.meter_here && !row.power_skipped && row.curr_reading == null;   // 電費自己繳台電的房間不用抄電表
    const prev = row.prev_reading ?? row.prev_suggested;
    const meterLine = odd ? (row.curr_reading == null ? '' : T`<div><span>電費　<span class="muted small">${numText(row.prev_reading)} → ${numText(row.curr_reading)}，${numText(row.usage)} 度</span></span><span>${money(row.electricity_fee)}</span></div>`) : '';
    return T`<div class="bill" data-bill="${row.id}" data-find="${esc([row.property_name, row.room_name, row.tenant_name].join(' '))}">
      <div class="bill-head"><div class="grow"><b>${esc(row.room_name)}</b>${state.propertyId ? '' : `<span class="t">${esc(row.property_name)}</span>`}<span class="t">${esc(row.tenant_name || T('（空房）'))}${row.shared_month ? T('・本月交接') : ''}</span>${row.period_start ? `<small class="period-line">${RentPeriods.text(row)}</small>` : ''}</div>${statusBadge(row.payment_status)}</div>
      <div class="bill-lines">
        <div><span>租金</span><span>${money(row.rent)}</span></div>
        ${meterLine}
        ${Number(row.water_fee) > 0 ? T`<div><span>水費</span><span>${money(row.water_fee)}</span></div>` : ''}
        ${Number(row.adjustment) ? T`<div><span>本月調整${Number(row.adjustment) < 0 ? T('（減免）') : ''}</span><span>${Number(row.adjustment) < 0 ? '-' : '+'}${money(Math.abs(row.adjustment))}</span></div>` : ''}
        <div class="total"><span>應繳</span><span>${money(row.due_amount)}</span></div>
        ${Number(row.paid_amount) > 0 ? T`<div><span>已收</span><span>${money(row.paid_amount)}</span></div>` : ''}
        ${Number(row.unpaid_amount) > 0 && Number(row.paid_amount) > 0 ? T`<div class="owe"><span>尚欠</span><span>${money(row.unpaid_amount)}</span></div>` : ''}
      </div>
      ${needMeter ? T`<div class="bill-meter"><span>⚡ 尚未抄表<br><span class="muted">上期 ${prev == null ? T('未設定') : numText(prev)}，輸入本期度數自動算電費</span></span>
        <div class="meter-input"><label>本期度數</label><input type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done" data-bill-meter="${row.id}"></div></div>` : ''}
      <div class="bill-actions">
        ${Number(row.unpaid_amount) > 0 ? T`<button type="button" class="btn primary grow" data-pay="${row.id}">收款 ${money(row.unpaid_amount)}</button>` : ''}
        <button type="button" class="btn ${Number(row.unpaid_amount) > 0 ? '' : 'grow'}" data-bill-detail="${row.id}">明細</button>
      </div></div>`;
  };
  $('#view').innerHTML = T`
    ${propertyChips(true)}
    <div class="period">
      <button type="button" data-bill-shift="-1" aria-label="上個月">‹</button>
      <div><b>${ymLabel(state.billYm)}</b><small>${odd ? T`收租金＋${Number(shiftYm(state.billYm, -2).slice(5))}–${Number(shiftYm(state.billYm, -1).slice(5))} 月電費` : T('只收租金（電費奇數月收）')}</small></div>
      <button type="button" data-bill-shift="1" aria-label="下個月">›</button>
    </div>
    <button type="button" class="btn block sm" data-pay-check="1" style="margin-bottom:10px">🧾 繳費核對：用轉帳截圖或文字核對金額</button>
    ${findHtml(T('搜尋房號、房客'))}
    <div class="stats">
      <div class="stat"><span>應收</span><b>${money(sum('due_amount'))}</b></div>
      <div class="stat ${sum('unpaid_amount') > 0 ? 'bad' : 'good'}"><span>未收</span><b>${money(sum('unpaid_amount'))}</b></div>
    </div>
    <div class="chips">
      ${[['all', T`全部 ${billRows.length}`], ['unpaid', T`未繳清 ${billRows.filter(r => Number(r.unpaid_amount) > 0).length}`], ['paid', T('已繳清')]].map(([key, label]) => `<button type="button" class="chip ${state.billFilter === key ? 'active' : ''}" data-bill-filter="${key}">${label}</button>`).join('')}
    </div>
    ${filtered.map(card).join('') || `<div class="empty">${billRows.length ? T('這個分類沒有資料') : T('這個月沒有出租中的房間。<br>請先到「房間」輸入合約資料。')}</div>`}`;
  applyFind();
}
// 繳費核對：選轉帳截圖或貼文字 → 選房號 → 算出少繳／溢繳，可直接登記收款。
function openPayCheckSheet() {
  openSheet(T('繳費核對'), '<div id="pay-check-host"></div>', null);
  let recorded = false;
  const widget = RentPayCheck.mount($('#pay-check-host'), {
    api, toast, mobile: true, ym: state.tab === 'billing' ? state.billYm : undefined,
    onRecorded: async check => { recorded = true; if (state.tab === 'billing' && billRows.length) await refreshBillingProperty(check.property_id); },
  });
  // 關掉視窗後，把底下的畫面更新成最新（有登記收款才需要）。
  sheetAfterClose = () => { widget.destroy(); if (recorded) { if (state.tab !== 'billing') show(state.tab, true); refreshBadgesLater(); } };
}
const METHOD_LABELS = { cash: T('現金'), transfer: T('轉帳'), line_pay: 'LINE Pay', other: T('其他') };
const paidText = b => (b.unpaid_amount > 0 ? T`還差 ${money(b.unpaid_amount)}` : b.overpaid_amount > 0 ? T`溢繳 ${money(b.overpaid_amount)}` : T('已繳清'));
// 收款與修改收款共用的欄位：計費期間（自動帶下一期，可以改）、金額、日期、方式、備註，並即時核對金額。
const paymentFields = (data, key, payment = {}) => `
    ${key ? `${fieldHtml(T('計費期間'), `<select id="pay-period">${RentPeriods.optionsHtml(data, key)}</select>`, T('補登以前的可以改選那一期'))}<div class="card small" id="pay-check"></div>` : ''}
    ${fieldHtml(T('收款金額'), numberInput('pay-amount', payment.amount ?? ''), '', true)}
    <label class="card check-card" id="pay-waive-row" hidden><input type="checkbox" id="pay-waive"><span><b id="pay-waive-text"></b></span></label>
    <div class="two">${fieldHtml(T('收款日期'), inputHtml('pay-date', 'date', payment.payment_date || localDate()))}
    ${fieldHtml(T('方式'), `<select id="pay-method">${Object.entries(METHOD_LABELS).map(([value, label]) => `<option value="${value}" ${value === (payment.method || store.get('m.payMethod')) ? 'selected' : ''}>${label}</option>`).join('')}</select>`)}</div>
    ${fieldHtml(T('備註'), inputHtml('pay-note', 'text', payment.note || ''))}`;
function bindPaymentFields(data, editing = false, amountOf = p => p.unpaid) {
  if (!$('#pay-period')) return;
  let filled = null;
  const show = () => {
    const p = RentPeriods.find(data, $('#pay-period').value), amount = Number(val('pay-amount')) || 0, result = RentPeriods.verdict(data, p, amount), rest = p.unpaid - amount;
    $('#pay-check').textContent = result.text;
    // 收得比應繳少：可以勾「答應少收」，這個月就算繳清。
    $('#pay-waive-row').hidden = editing || !(amount > 0 && rest > 0);
    $('#pay-waive-text').textContent = T`答應房客少收 ${money(rest)}，這個月就算繳清`;
  };
  const pick = () => {
    const p = RentPeriods.find(data, $('#pay-period').value);
    if (!editing && (val('pay-amount') === '' || val('pay-amount') === filled)) { filled = amountOf(p) > 0 ? numText(amountOf(p)) : ''; $('#pay-amount').value = filled; }
    show();
  };
  $('#pay-period').addEventListener('change', pick); $('#pay-amount').addEventListener('input', show); pick();
}
function readPaymentFields(data) {
  const amount = Number(val('pay-amount'));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error(T('請輸入收款金額'));
  const p = $('#pay-period') ? RentPeriods.find(data, $('#pay-period').value) : null;
  return { p, body: { amount, payment_date: val('pay-date'), method: val('pay-method'), note: val('pay-note'), ...(p ? { year_month: p.ym, tenant_id: p.tenant_id } : {}) } };
}
async function openPaySheet(id) {
  const row = billRows.find(r => r.id === Number(id));
  if (!row) return;
  const data = await api(`/api/rent-periods?room_id=${row.room_id}`);
  const own = RentPeriods.find(data, `${row.ym}|${row.tenant_id}`);
  openSheet(T`${row.room_name}${row.tenant_name ? T`｜${row.tenant_name}` : ''}｜收款`, paymentFields(data, own?.key, own ? {} : { amount: row.unpaid_amount }), async () => {
    const { p, body } = readPaymentFields(data);
    store.set('m.payMethod', body.method);
    body.waive_rest = !$('#pay-waive-row').hidden && $('#pay-waive').checked;
    const { billing } = p ? await api('/api/payments', { method: 'POST', body: { ...body, room_id: row.room_id } }) : await api(`/api/billing/${row.id}/payments`, { method: 'POST', body });
    closeSheet(); toast(T`已收款 ${money(body.amount)}${p ? T`：${RentPeriods.text(p)} ${paidText(billing)}` : ''}`); await refreshBillingProperty(row.property_id); refreshBadgesLater();
  }, T('確認收款'));
  bindPaymentFields(data);
}
async function openEditPaymentSheet(id) {
  const payment = await api(`/api/payments/${id}`);
  const data = RentPeriods.without(await api(`/api/rent-periods?room_id=${payment.room_id}`), payment);
  const own = RentPeriods.find(data, `${payment.year_month}|${payment.tenant_id}`);
  openSheet(T`${payment.room_name}｜修改收款`, paymentFields(data, own?.key, payment), async () => {
    const { p, body } = readPaymentFields(data);
    const { billing } = await api(`/api/payments/${id}`, { method: 'PUT', body });
    closeSheet(); toast(T`已修改${p ? T`：${RentPeriods.text(p)} ${paidText(billing)}` : ''}`); if (state.tab === 'billing') await refreshBillingProperty(payment.property_id); else await show(state.tab, true); refreshBadgesLater();
  });
  bindPaymentFields(data, true);
}
async function openBillDetail(id) {
  const row = billRows.find(r => r.id === Number(id));
  if (!row) return;
  const payments = (await api(`/api/payments?ym=${row.ym}&room_id=${row.room_id}`)).filter(p => p.billing_id === row.id);
  const prev = row.prev_reading ?? row.prev_suggested;
  const water = row.water_mode === 'meter' ? `<div class="two">${fieldHtml(T('上期水表'), numberInput('bd-wprev', row.water_prev_reading ?? row.water_prev_suggested))}${fieldHtml(T('本期水表'), numberInput('bd-wcurr', row.water_curr_reading))}</div>` : '';
  openSheet(T`${row.room_name}${row.tenant_name ? T`｜${row.tenant_name}` : ''}｜${ymLabel(row.ym)}`, T`
    ${fieldHtml(T('租金'), numberInput('bd-rent', row.rent), row.rent_manual ? T('已手動調整；清空後儲存可恢復跟隨合約租金') : T('預設跟隨合約租金，可針對這個月調整'))}
    ${fieldHtml(T('本月調整'), inputHtml('bd-adjust', 'text', row.adjustment ? numText(row.adjustment) : '', 'inputmode="text" autocomplete="off" placeholder="0"'), T('答應少收填負數，例如 -2000；加收填正數'))}
    ${Number(row.unpaid_amount) > 0 && Number(row.paid_amount) > 0 ? T`<button type="button" class="btn block" data-waive="${row.id}" style="margin-bottom:14px">少收的 ${money(row.unpaid_amount)} 算減免，這個月繳清</button>` : ''}
    ${row.period_start && (row.skipped || Number(row.unpaid_amount) > 0) ? formUi.check('bd-skip', T('跳過這一期，不算未繳'), T('<small class="muted">以前已經收過、不想補登的才勾</small>')) : ''}
    ${row.meter_here && !row.power_skipped ? T`<div class="section-title">電表${isOdd(row.ym) ? '' : T('（本月不收電費）')}</div>
    <div class="two">${fieldHtml(T('上期度數'), numberInput('bd-prev', prev), prevHint(row))}${fieldHtml(T('本期度數'), numberInput('bd-curr', row.curr_reading))}</div>` : ''}
    ${row.meter_here && water ? `${row.power_skipped ? T('<div class="section-title">水表</div>') : ''}${water}` : ''}
    ${fieldHtml(T('備註'), inputHtml('bd-note', 'text', row.note || ''))}
    <div class="section-title">收款紀錄</div>
    <div class="card">${payments.map(p => T`<div class="kv"><span>${esc(p.payment_date)}　${esc(METHOD_LABELS[p.method] || p.method)}${p.note ? T`　${esc(p.note)}` : ''}</span><span class="nowrap">${money(p.amount)} <button type="button" class="btn sm" data-edit-payment="${p.id}" style="min-height:30px;margin-left:6px">改</button><button type="button" class="btn sm danger" data-del-payment="${p.id}" style="min-height:30px;margin-left:6px">刪</button></span></div>`).join('') || T('<div class="muted small">尚無收款紀錄</div>')}</div>`, async () => {
    const body = { note: val('bd-note') };
    if ($('#bd-skip') && $('#bd-skip').checked !== Boolean(row.skipped)) body.skipped = $('#bd-skip').checked;
    if (val('bd-rent') === '') body.rent_auto = true; else if (Number(val('bd-rent')) !== Number(row.rent)) body.rent = val('bd-rent');
    if ((Number(val('bd-adjust')) || 0) !== (Number(row.adjustment) || 0) || Number.isNaN(Number(val('bd-adjust')))) body.adjustment = val('bd-adjust');
    if (row.meter_here && !row.power_skipped && (val('bd-curr') !== numText(row.curr_reading) || val('bd-prev') !== numText(prev))) { body.curr_reading = val('bd-curr'); body.prev_reading = val('bd-prev'); }
    if (row.meter_here && row.water_mode === 'meter') { body.water_prev_reading = val('bd-wprev'); body.water_curr_reading = val('bd-wcurr'); }
    await api(`/api/billing/${row.id}`, { method: 'PUT', body });
    closeSheet(); toast(T('已儲存')); await renderBilling();
  });
  lockAutoPrev('bd-prev', row.prev_auto);
}

// ---------- 房間 ----------
let roomList = [];
// 有備註才出現；內容點房號打開看。
const noteBadge = note => (String(note || '').trim() ? T('<i class="note-badge">備註</i>') : '');
function roomTile(room) {
  const kind = room.room_status === 'lease_expiring' ? 'expiring' : ['occupied', 'move_out_pending', 'settlement_pending'].includes(room.room_status) ? 'occupied' : ['vacant'].includes(room.room_status) ? '' : 'other';
  const line = room.lease_id ? (room.room_status === 'lease_expiring' ? T`剩 ${room.lease_days_left} 天` : money(room.lease_monthly_rent)) : (kind === 'other' ? T.server(room.room_status_label) : T('空房'));
  return `<button type="button" class="room ${kind}" data-room="${room.id}" data-find="${esc([room.property_name, room.name, room.current_tenant_name, room.current_tenant_phone].join(' '))}"><b>${esc(room.name)}${noteBadge(room.note)}</b><span>${esc(room.current_tenant_name || '')}${room.lease_id ? noteBadge(room.current_tenant_note) : ''}</span><span>${esc(line)}</span></button>`;
}
async function renderRooms() {
  setAppbar(T('房間', 'Rooms'), T('點房號輸入合約；依房子分類'));
  const [properties, rooms] = await Promise.all([loadProperties(), api('/api/rooms')]);
  roomList = rooms;
  const collator = new Intl.Collator('zh-Hant', { numeric: true });
  $('#view').innerHTML = T('<button type="button" class="btn block sm" data-tenants="historical" style="margin-bottom:10px">👤 房客資料（含已退租）：查看、補填</button>') + (rooms.length ? findHtml(T('搜尋房號、房客、電話')) : '') + properties.map(p => {
    const list = rooms.filter(r => r.property_id === p.id).sort((a, b) => collator.compare(a.name, b.name));
    const rented = list.filter(r => r.lease_id || r.is_rented).length;
    return T`<section class="house">
      <div class="house-head"><div class="grow"><b>${esc(p.name)}</b><small>${rented}／${list.length} 間出租中｜電費 ${numText(p.electricity_rate)} 元／度${Number(p.water_rate) > 0 ? T`｜水費 ${numText(p.water_rate)} 元／度` : ''}</small></div>
        <div class="house-tools"><button type="button" class="icon-btn" data-edit-house="${p.id}" aria-label="編輯房子">✎</button></div></div>
      <div class="rooms">${list.map(roomTile).join('')}<button type="button" class="room add" data-add-rooms="${p.id}">＋ 房號</button></div>
    </section>`;
  }).join('') + T`<button type="button" class="btn block" id="add-house">＋ 新增房子</button>`;
}
function openHouseSheet(id) {
  const p = id ? state.properties.find(x => x.id === Number(id)) : null;
  openSheet(p ? T('編輯房子') : T('新增房子'), `
    ${fieldHtml(T('房子名稱'), inputHtml('h-name', 'text', p?.name || '', T('placeholder="例如：中山路 10 號"')), '', true)}
    ${fieldHtml(T('地址'), inputHtml('h-address', 'text', p?.address || ''))}
    <div class="two">${fieldHtml(T('電費（元／度）'), numberInput('h-rate', p?.electricity_rate ?? 5))}${fieldHtml(T('水費（元／度）'), numberInput('h-water', p?.water_rate ?? 0), T('用水表計費才需要'))}</div>
    ${fieldHtml(T('備註'), inputHtml('h-note', 'text', p?.note || ''))}
    ${p ? T`<button type="button" class="btn block danger" data-do="house-delete" data-id="${p.id}">刪除這間房子</button>` : ''}`, async () => {
    if (!val('h-name')) throw new Error(T('請輸入房子名稱'));
    const body = { name: val('h-name'), address: val('h-address'), electricity_rate: val('h-rate') || 5, water_rate: val('h-water') || 0, note: val('h-note') };
    await api(p ? `/api/properties/${p.id}` : '/api/properties', { method: p ? 'PUT' : 'POST', body });
    closeSheet(); toast(T('已儲存')); await renderRooms();
  });
}
function openAddRoomsSheet(propertyId) {
  const p = state.properties.find(x => x.id === Number(propertyId));
  openSheet(T`${p.name}｜新增房號`, `
    ${fieldHtml(T('房號'), T`<textarea id="ar-names" placeholder="201 202 203&#10;或 301-305" autocapitalize="characters"></textarea>`, T('可一次輸入多個：用空白或逗號分開，連號可寫 301-305。已存在的房號會自動略過。'), true)}`, async () => {
    if (!val('ar-names')) throw new Error(T('請輸入房號'));
    const result = await api(`/api/properties/${p.id}/rooms/batch`, { method: 'POST', body: { names: val('ar-names') } });
    closeSheet(); toast(T`新增 ${result.created.length} 間${result.skipped.length ? T`，略過 ${result.skipped.length} 間（已存在）` : ''}`); await renderRooms();
  }, T('新增'));
}
// 「已收第一個月租金」打勾欄：1/1 起租 → 1/1–1/31。info 是既有租約的狀態；新入住沒有。
function firstRentHtml(info, rent) {
  if (info?.renewed) return '';
  if (info && !info.paid && info.other_paid > 0 && info.other_paid >= Number(rent)) return T`<div class="card small muted">第一個月租金：已在對帳收款收了 ${money(info.other_paid)}</div>`;
  const hint = info?.paid ? T`已收 ${money(info.amount)}（${esc(info.payment_date)}）。取消打勾會刪除這筆收款。` : T('有收才打勾，會記成那個月帳單的收款；還沒收先不勾，之後收到再回來勾。');
  return T`<label class="card check-card"><input type="checkbox" id="c-first-rent"${info?.paid ? ' checked' : ''}><span><b>已收第一個月租金</b><small id="c-first-rent-text"></small><small class="muted">${hint}</small></span></label>`;
}
function showFirstRent() {
  if (!$('#c-first-rent-text')) return;
  const start = val('c-start'), water = $('#c-water-mode').dataset.value === 'fixed' ? Number(val('c-water-fee')) || 0 : 0;
  const day = date => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
  $('#c-first-rent-text').textContent = start ? T`${day(start)}–${day(addDays(addMonths(start, 1), -1))}，${money((Number(val('c-rent')) || 0) + water)}${water ? T`（含固定水費 ${money(water)}）` : ''}` : T('先填起租日期與租金');
}
async function openRoomSheet(roomId) {
  const room = roomList.find(r => r.id === Number(roomId));
  if (!room) return;
  const has = Boolean(room.lease_id);
  const waterMode = has ? room.lease_water_mode : 'none', ownPower = Number(room.own_power) ? 1 : 0;
  const detail = has ? await api(`/api/rooms/${room.id}`) : {};
  const firstRent = detail.first_rent || null, person = detail.tenant || {};
  const dueDay = has ? room.lease_rent_due_day : (await api('/api/settings')).default_rent_due_day || 25;
  const status = has ? `<div class="card"><div class="row"><span>${esc(T.server(room.room_status_label))}</span><span class="badge ${room.room_status === 'lease_expiring' ? 'orange' : 'green'}">${room.lease_days_left < 0 ? T('合約到期後續住中') : T`剩 ${room.lease_days_left} 天`}</span></div></div>` : '';
  let skipValue;
  // 原則：空房 → 填下面的表辦理入住；有人住 → 退租結算；每一間都可以開工務單。
  openSheet(T`${room.property_name} ${room.name}｜${has ? T('合約資料') : T('辦理入住')}`, T`
    <div class="room-actions">${has ? T`<button type="button" class="btn danger" data-move-out="${room.id}">退租結算</button>` : ''}${orderButton(room)}</div>
    ${status}
    <div class="two">${fieldHtml(T('房客姓名'), inputHtml('c-tenant', 'text', room.current_tenant_name || '', 'autocomplete="off"'), '', true)}${fieldHtml(T('電話'), inputHtml('c-phone', 'tel', room.current_tenant_phone || '', 'autocomplete="off"'))}</div>
    <div class="two">${fieldHtml(T('出生年月日'), inputHtml('c-birth', 'date', person.birth_date || ''))}${fieldHtml(T('身分證／居留證'), inputHtml('c-national-id', 'text', person.national_id || person.id_number_optional || '', 'autocomplete="off"'))}</div>
    ${fieldHtml(T('戶籍地址'), inputHtml('c-address', 'text', person.household_address || person.registered_address || '', 'autocomplete="off"'))}
    ${fieldHtml(T('社群帳號 ID'), inputHtml('c-social', 'text', tenantValue(person, 'social_account_id'), 'autocomplete="off"'))}
    <div class="section-title">緊急聯絡人</div>
    <div class="two">${fieldHtml(T('姓名'), inputHtml('c-em-name', 'text', room.current_tenant_emergency_contact_name || '', 'autocomplete="off"'))}${fieldHtml(T('電話'), inputHtml('c-em-phone', 'tel', room.current_tenant_emergency_contact_phone || '', 'autocomplete="off"'))}</div>
    ${fieldHtml(T('與承租人關係'), inputHtml('c-em-relation', 'text', room.current_tenant_emergency_contact_relation || '', T('autocomplete="off" placeholder="例如：父親、母親、配偶、朋友"')))}
    <div class="section-title">保證人</div>
    <div class="two">${fieldHtml(T('姓名'), inputHtml('c-gu-name', 'text', person.guarantor_name || '', 'autocomplete="off"'))}${fieldHtml(T('電話'), inputHtml('c-gu-phone', 'tel', person.guarantor_phone || '', 'autocomplete="off"'))}</div>
    ${fieldHtml(T('身分證字號'), inputHtml('c-gu-id', 'text', person.guarantor_national_id || '', 'autocomplete="off"'))}
    ${fieldHtml(T('戶籍地址'), inputHtml('c-gu-address', 'text', person.guarantor_household_address || '', 'autocomplete="off"'))}
    <div class="section-title">合約</div>
    ${fieldHtml(T('簽約日期'), inputHtml('c-sign', 'date', has ? room.lease_sign_date : localDate()))}
    <div class="two">${fieldHtml(T('起租日期'), inputHtml('c-start', 'date', has ? room.lease_start_date : ''), '', true)}${fieldHtml(T('結束日期'), inputHtml('c-end', 'date', has && room.lease_end_date !== '2099-12-31' ? room.lease_end_date : ''), '', true)}</div>
    <div class="quick" style="margin:-6px 0 12px"><button type="button" data-term="12">租一年</button><button type="button" data-term="6">半年</button><button type="button" data-term="24">兩年</button></div>
    <div class="two">${fieldHtml(T('租金（每月）'), numberInput('c-rent', has ? room.lease_monthly_rent : (room.rent || '')), '', true)}${fieldHtml(T('押金'), numberInput('c-deposit', has ? room.deposit_amount : ''), has ? '' : T('自動帶租金兩倍，可以改'))}</div>
    ${fieldHtml(T('每月繳租日'), numberInput('c-due', dueDay))}
    <div class="section-title">電費</div>
    <div class="seg" id="c-power" data-value="${ownPower}">
      <button type="button" data-power="0" class="${ownPower ? '' : 'active'}">專用電表</button>
      <button type="button" data-power="1" class="${ownPower ? 'active' : ''}">台電帳單</button>
    </div>
    <div style="margin-top:10px">${fieldHtml(T('起始電表度數'), numberInput('c-meter', has ? room.lease_initial_meter_reading : '') + RentPeriods.meterHelpHtml, T('剛入住：填當天的度數'))}</div>
    <div id="c-power-own" ${ownPower ? '' : 'hidden'}><p class="small muted" style="margin:0 2px 10px">房客自己繳台電：度數只做紀錄，不列入收支報表與電費公告單，也不用每期抄。</p>
      ${ownPower && has ? T`<button type="button" class="btn block" data-do="contract-power-log" data-id="${room.id}">儲存並登記台電帳單度數</button>` : ''}</div>
    <div class="section-title">水費</div>
    <div class="seg" id="c-water-mode" data-value="${waterMode}">
      <button type="button" data-water-mode="none" class="${waterMode === 'none' ? 'active' : ''}">不收（0）</button>
      <button type="button" data-water-mode="fixed" class="${waterMode === 'fixed' ? 'active' : ''}">固定金額</button>
      <button type="button" data-water-mode="meter" class="${waterMode === 'meter' ? 'active' : ''}">水表計費</button>
    </div>
    <div id="c-water-fixed" ${waterMode === 'fixed' ? '' : 'hidden'} style="margin-top:10px">${fieldHtml(T('固定水費（每月）'), numberInput('c-water-fee', has ? room.lease_water_fee : ''), T('每個月跟租金一起收'))}</div>
    <div id="c-water-meter" ${waterMode === 'meter' ? '' : 'hidden'} style="margin-top:10px">${fieldHtml(T('起始水表度數'), numberInput('c-water-init', has ? room.lease_initial_water_reading : ''), (() => { const rate = Number((state.properties || []).find(p => String(p.id) === String(room.property_id))?.water_rate) || 0, where = T('到「房間」點這棟房子名稱旁的 ✎，填「水費（元／度）」');
      return T`不固定收也可以：到「抄表」填這一間的水表度數，有抄的那一期才算水費，沒抄不收。<br>${rate > 0 ? T`目前每度 ${numText(rate)} 元（整棟共用）。要改：${where}。` : T`<b style="color:var(--danger, #dc2626)">還沒設定每度單價：${where}。</b>`}`; })())}</div>
    <div style="height:12px"></div>
    ${firstRentHtml(firstRent, room.lease_monthly_rent)}
    ${RentPeriods.skipHtml(formUi)}
    ${fieldHtml(T('房間備註'), `<textarea id="c-room-note">${esc(room.note || '')}</textarea>`)}
    ${fieldHtml(T('房客備註'), `<textarea id="c-tenant-note">${esc(has ? room.current_tenant_note : '')}</textarea>`)}
    <div class="stack">
      ${has ? T`<button type="button" class="btn block" data-renew="${room.id}">續約</button>` : ''}
      <button type="button" class="btn block" data-do="room-history" data-id="${room.id}">以前的帳單、收款、租約紀錄</button>
      <button type="button" class="btn block" data-do="room-settings" data-id="${room.id}">房間設定（房號、狀態、刪除）</button>
    </div>`, async () => {
    if (!val('c-tenant')) throw new Error(T('請輸入房客姓名'));
    if (!val('c-start') || !val('c-end')) throw new Error(T('請輸入起租日期與結束日期'));
    if (val('c-end') < val('c-start')) throw new Error(T('結束日期不可早於起租日期'));
    const mode = $('#c-water-mode').dataset.value;
    await api(`/api/rooms/${room.id}/contract`, { method: 'PUT', body: {
      tenant_name: val('c-tenant'), phone: val('c-phone'), emergency_contact_name: val('c-em-name'), emergency_contact_phone: val('c-em-phone'), emergency_contact_relation: val('c-em-relation'),
      birth_date: val('c-birth'), national_id: val('c-national-id'), household_address: val('c-address'), social_account_id: val('c-social'), guarantor_name: val('c-gu-name'), guarantor_phone: val('c-gu-phone'), guarantor_national_id: val('c-gu-id'), guarantor_household_address: val('c-gu-address'), sign_date: val('c-sign'), start_date: val('c-start'), end_date: val('c-end'),
      monthly_rent: val('c-rent') || 0, deposit_amount: val('c-deposit') || 0, initial_meter_reading: val('c-meter'), rent_due_day: val('c-due') || undefined,
      water_mode: mode, water_fee: mode === 'fixed' ? (val('c-water-fee') || 0) : 0, initial_water_reading: mode === 'meter' ? val('c-water-init') : '', own_power: Number($('#c-power').dataset.value), room_note: val('c-room-note'), tenant_note: val('c-tenant-note') || (has ? '' : undefined), first_rent_paid: $('#c-first-rent')?.checked, skip_before: skipValue() } });
    closeSheet(); toast(has ? T('合約已更新') : T('租約已建立')); await renderRooms(); refreshBadges();
  });
  skipValue = RentPeriods.bindSkip($('#c-start'), detail.skip_before || '', localDate());
  RentPeriods.bindMeterHelp($('#c-start'), localDate(), { metered: () => $('#c-power').dataset.value !== '1', readings: async () => (detail.readings ? detail : await api(`/api/rooms/${room.id}`)).readings || [] });
  // 押金＝租金兩倍、結束日＝起租日加一年減一天。自己改過的就不再自動蓋掉。
  const yearEnd = start => addDays(addMonths(start, 12), -1);
  let autoDeposit = '', autoEnd = has ? yearEnd(room.lease_start_date) : '';
  const syncRent = () => { if (!has && val('c-deposit') === autoDeposit) { autoDeposit = Number(val('c-rent')) > 0 ? numText(Number(val('c-rent')) * 2) : ''; $('#c-deposit').value = autoDeposit; } showFirstRent(); };
  const syncStart = () => { const start = val('c-start'); if (start >= '2000' && (!val('c-end') || val('c-end') === autoEnd)) { autoEnd = yearEnd(start); $('#c-end').value = autoEnd; } showFirstRent(); };
  $('#c-rent').addEventListener('input', syncRent); $('#c-start').addEventListener('input', syncStart); $('#c-water-fee').addEventListener('input', showFirstRent);
  syncRent();
}
// 房客名冊：已退租的也在這裡，點名字就能補填或修改資料。
let tenantRows = [];
const TENANT_MUST = [['phone', T('電話')], ['birth_date', T('生日')], ['national_id', T('身分證')], ['household_address', T('戶籍地址')]];
const tenantValue = (t, key) => t[key] || t[{ national_id: 'id_number_optional', household_address: 'registered_address', social_account_id: 'social_id' }[key]] || '';
async function openTenantsSheet(view = 'historical') {
  const lists = await Promise.all((view === 'historical' ? ['historical', 'archived'] : ['current']).map(name => api(`/api/tenants?view=${name}`)));
  tenantRows = lists.flat().sort((a, b) => (b.last_end_date || '').localeCompare(a.last_end_date || ''));
  const row = t => {
    const missing = TENANT_MUST.filter(([key]) => !tenantValue(t, key)).map(([, label]) => label);
    const place = [t.last_place, view === 'historical' && t.last_end_date ? T`${t.last_end_date} 退租` : ''].filter(Boolean).join(T('｜'));
    return `<button type="button" class="menu-item" data-tenant="${t.id}" data-tenant-view="${view}"><span>${esc(t.name)}<small>${esc(place || T('沒有租約紀錄'))}</small>${missing.length ? T`<small class="tenant-missing">未填：${missing.join(T('、'))}</small>` : ''}</span><span class="muted">›</span></button>`;
  };
  openSheet(T('房客資料'), T`
    <div class="chips">${[['historical', T('已退租')], ['current', T('在住')]].map(([key, label]) => `<button type="button" class="chip ${key === view ? 'active' : ''}" data-tenants="${key}">${label}</button>`).join('')}</div>
    <div class="field"><input id="tn-search" type="search" placeholder="搜尋姓名、電話、房號" autocomplete="off"></div>
    <div class="card" id="tn-list"></div>`, null);
  const draw = () => {
    const q = val('tn-search').toLowerCase();
    const rows = tenantRows.filter(t => [t.name, t.phone, t.last_place].some(x => String(x || '').toLowerCase().includes(q)));
    $('#tn-list').innerHTML = rows.map(row).join('') || `<div class="muted small">${q ? T('找不到符合的房客') : view === 'historical' ? T('還沒有退租的房客') : T('目前沒有在住的房客')}</div>`;
  };
  $('#tn-search').addEventListener('input', draw); draw();
}
async function openTenantSheet(id, view) {
  const t = await api(`/api/tenants/${id}`);
  const value = key => tenantValue(t, key);
  const box = (label, key, type = 'text') => fieldHtml(label, inputHtml(`tn-${key}`, type, value(key), 'autocomplete="off"'));
  const keys = ['name', 'phone', 'birth_date', 'national_id', 'household_address', 'social_account_id', 'emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relation', 'guarantor_name', 'guarantor_phone', 'guarantor_national_id', 'guarantor_household_address', 'note'];
  const stays = t.leases.map(x => T`<div class="kv"><span>${esc(x.property_name)} ${esc(x.room_name)}</span><span class="nowrap">${esc(x.start_date)} ～ ${esc(x.ended_date || x.end_date)}${['active', 'expiring'].includes(x.status) ? '' : T`<button type="button" class="btn sm mini" data-do="lease-delete" data-id="${x.id}" aria-label="刪除這份租約">✕</button>`}</span></div>`).join('');
  const living = t.leases.some(x => ['active', 'expiring'].includes(x.status));
  openSheet(T`${t.name}｜房客資料`, T`
    ${stays ? `<div class="card small">${stays}</div>` : ''}
    <div class="two">${fieldHtml(T('姓名'), inputHtml('tn-name', 'text', t.name, 'autocomplete="off"'), '', true)}${box(T('電話'), 'phone', 'tel')}</div>
    <div class="two">${box(T('出生年月日'), 'birth_date', 'date')}${box(T('身分證／居留證'), 'national_id')}</div>
    ${box(T('戶籍地址'), 'household_address')}${box(T('社群帳號 ID'), 'social_account_id')}
    <div class="section-title">緊急聯絡人</div>
    <div class="two">${box(T('姓名'), 'emergency_contact_name')}${box(T('電話'), 'emergency_contact_phone', 'tel')}</div>${box(T('與承租人關係'), 'emergency_contact_relation')}
    <div class="section-title">保證人</div>
    <div class="two">${box(T('姓名'), 'guarantor_name')}${box(T('電話'), 'guarantor_phone', 'tel')}</div>${box(T('身分證字號'), 'guarantor_national_id')}${box(T('戶籍地址'), 'guarantor_household_address')}
    ${fieldHtml(T('房客備註'), `<textarea id="tn-note">${esc(t.note || '')}</textarea>`)}
    ${living ? '' : T`<div class="two"><button type="button" class="btn sm" data-do="tenant-archive" data-id="${t.id}" data-value="${t.is_archived ? 0 : 1}">${t.is_archived ? T('解除封存') : T('封存')}</button><button type="button" class="btn sm danger" data-do="tenant-delete" data-id="${t.id}">刪除房客</button></div>`}`, async () => {
    if (!val('tn-name')) throw new Error(T('請輸入房客姓名'));
    await api(`/api/tenants/${id}`, { method: 'PUT', body: Object.fromEntries(keys.map(key => [key, val(`tn-${key}`)])) });
    toast(T('房客資料已儲存'));
    if (view) await openTenantsSheet(view); else closeSheet();
    if (state.tab !== 'more') await show(state.tab, true);
  });
}
// 表單外觀：move-out.js、rent-periods.js 的共用欄位用手機版的樣式畫。
const formUi = {
  payPage: T('對帳'), field: fieldHtml, date: (id, value) => inputHtml(id, 'date', value), number: (id, value) => numberInput(id, value),
  section: (title, hint) => `<div class="section-title form-wide">${title}<small>${hint}</small></div>`, info: id => `<div id="${id}" class="card small muted form-wide"></div>`,
  check: (id, label, hint) => `<label class="card check-card"><input type="checkbox" id="${id}"><span><b>${label}</b>${hint}</span></label>`,
};
// 退租結算：完成後租約結束，房客變成歷史資料（欄位與算法在 move-out.js）。
async function openMoveOutSheet(roomId) {
  const load = date => api(`/api/rooms/${roomId}/move-out-preview${date ? `?date=${date}` : ''}`);
  const info = await load();
  let form;
  openSheet(T`${info.property_name} ${info.room_name}｜退租結算`, T`
    <div class="card small muted">房客 ${esc(info.tenant_name)}，租約 ${esc(info.start_date)} ～ ${esc(info.end_date)}。</div>
    <div class="mo-grid">${MoveOutForm.html(info, formUi)}</div>`, async () => {
    const body = form.body();
    if (!confirm(T`確定完成退租？\n\n${form.summary()}\n\n完成後租約結束，房客移到歷史資料。這個動作不能復原。`)) return;
    await api(info.draft ? `/api/move-outs/${info.draft.id}` : '/api/move-outs', { method: info.draft ? 'PUT' : 'POST', body });
    closeSheet(); toast(T('退租完成')); await show(state.tab, true); refreshBadges();
  }, T('完成退租'));
  form = MoveOutForm.bind(info, load);
}
// 工務單：維修、清潔、巡檢、其他都是同一種單，類型在細項裡選。
const orderButton = room => T`<button type="button" class="btn${room.open_orders ? ' pending' : ''}" data-order-room="${room.id}">工務單${room.open_orders ? T`・${room.open_orders} 張未完成` : ''}</button>`;
// 從房間開：沒有未完成的就直接開新的；有的話先列出來，也可以再開一張。
async function openRoomOrders(roomId) {
  const room = await api(`/api/rooms/${roomId}`);
  const open = room.orders.filter(x => x.status !== 'completed');
  if (!open.length) return openOrderSheet({ room });
  openSheet(T`${room.property_name} ${room.name}｜工務單`, T`<div class="card small muted">這間還有 ${open.length} 張沒做完。</div>${open.map(x => orderCard({ ...x, room_name: room.name, property_name: room.property_name })).join('')}
    <button type="button" class="btn block" data-do="order-new" data-for="${room.id}">＋ 再開一張</button>`, null);
}
// id：改某一張；room：幫這間開新的；都沒有就先選房間。done：按「做完了」，先跳出來補細項再結案。
async function openOrderSheet({ id = null, room = null, done = false } = {}) {
  const old = id ? await api(`/api/work-orders/${id}`) : null;
  const rooms = room || old ? [] : await api('/api/rooms');
  const x = old || { type: 'repair', title: '', cost: '', status: 'pending', is_billable: true, note: '', date: localDate() };
  const status = done ? 'completed' : x.status;
  const place = room ? T`${room.property_name} ${room.name}｜` : old ? T`${old.property_name} ${old.room_name}｜` : '';
  openSheet(`${place}${done ? T('做完了') : T('工務單')}`, `
    ${done ? T('<div class="card small muted">知道的就補上，不知道可以空白，按「完成」就結案。之後想改，在「已完成」裡按「修改」。</div>') : ''}
    ${place ? '' : fieldHtml(T('房間'), roomSelectHtml('t-room', rooms), '', true)}
    <div class="two">${fieldHtml(T('類型'), selectHtml('t-type', Object.entries(ORDER_TYPES), x.type))}${fieldHtml(T('狀態'), selectHtml('t-status', Object.entries(ORDER_STATUS), status))}</div>
    ${fieldHtml(T('要做什麼'), inputHtml('t-title', 'text', x.title, T('placeholder="例如：冷氣不冷、退租後清潔"')))}
    <div class="two">${fieldHtml(T('日期'), inputHtml('t-date', 'date', x.date || ''))}${fieldHtml(T('費用'), numberInput('t-cost', x.cost || ''), done ? '' : T('還不知道可以空白'))}</div>
    <div class="two">${fieldHtml(T('記到支出'), selectHtml('t-billable', [['1', T('要')], ['0', T('不要')]], x.is_billable ? '1' : '0'))}<div id="t-done-row"${status === 'completed' ? '' : ' hidden'}>${fieldHtml(T('完成日期'), inputHtml('t-done', 'date', x.completed_date || (x.status === 'completed' && x.date) || localDate()), T('費用記在這個月'))}</div></div>
    ${fieldHtml(T('備註'), T`<textarea id="t-note" placeholder="例如：師傅、材料、處理情形">${esc(x.note || '')}</textarea>`)}
    ${old && !done ? T`<button type="button" class="btn block danger" data-do="order-delete" data-id="${old.id}">刪除這張工務單</button>` : ''}`, async () => {
    const targetRoom = room?.id || old?.room_id || Number(val('t-room'));
    if (!targetRoom) throw new Error(T('請選擇房間'));
    const body = { room_id: targetRoom, type: val('t-type'), title: val('t-title'), cost: Number(val('t-cost')) || 0, status: val('t-status'), note: val('t-note'), date: val('t-date'), completed_date: val('t-done'), is_billable: Number(val('t-billable')) };
    await api(old ? `/api/work-orders/${old.id}` : '/api/work-orders', { method: old ? 'PUT' : 'POST', body });
    closeSheet(); toast(body.status === 'completed' ? T('工務單已完成') : T('工務單已儲存')); await show(state.tab, true); refreshBadges();
  }, done ? T('完成') : T('儲存'));
  $('#t-status').addEventListener('change', event => { $('#t-done-row').hidden = event.target.value !== 'completed'; });
}
async function openRenewSheet(roomId) {
  const room = roomList.find(r => r.id === Number(roomId));
  // 已經到期續住中的，新約從下一期開始，續住期間的帳不受影響。
  const start = (await api(`/api/leases/${room.lease_id}`)).renew_start;
  openSheet(T`${room.name}｜續約`, T`
    <div class="card small muted">原租約 ${esc(room.lease_start_date)} ～ ${esc(room.lease_end_date)}，房客 ${esc(room.current_tenant_name)}。<br>要調整租金或押金時才需要續約；水費設定沿用。</div>
    ${fieldHtml(T('簽約日期'), inputHtml('rn-sign', 'date', localDate()))}
    <div class="two">${fieldHtml(T('新起租日期'), inputHtml('rn-start', 'date', start), '', true)}${fieldHtml(T('新結束日期'), inputHtml('rn-end', 'date', addDays(addMonths(start, 12), -1)), '', true)}</div>
    <div class="two">${fieldHtml(T('租金（每月）'), numberInput('rn-rent', room.lease_monthly_rent), '', true)}${fieldHtml(T('押金'), numberInput('rn-deposit', room.deposit_amount), T('沒改就沿用原押金'))}</div>`, async () => {
    if (!val('rn-start') || !val('rn-end') || val('rn-end') < val('rn-start')) throw new Error(T('請確認起訖日期'));
    await api(`/api/leases/${room.lease_id}/renew`, { method: 'POST', body: { sign_date: val('rn-sign'), start_date: val('rn-start'), end_date: val('rn-end'), monthly_rent: val('rn-rent') || 0, ...(Number(val('rn-deposit')) === Number(room.deposit_amount) ? { carry_deposit: true } : { carry_deposit: false, deposit_amount: val('rn-deposit') || 0 }) } });
    closeSheet(); toast(T('已續約')); await renderRooms(); refreshBadges();
  }, T('確認續約'));
}

// ---------- 更多 ----------
async function renderMore() {
  setAppbar(T('更多'), '');
  const network = await api('/api/settings/network-info');
  const item = (attrs, icon, title, sub = '') => `<button type="button" class="menu-item" ${attrs}><span>${icon} ${title}${sub ? `<small>${sub}</small>` : ''}</span><span class="muted">›</span></button>`;
  $('#view').innerHTML = T`
    <h2>畫面顏色</h2>
    ${choiceHtml('theme', [['auto', T('📱 跟隨手機')], ['light', T('☀️ 淺色')], ['dark', T('🌙 深色')]], RentTheme.choice())}
    <h2>帳務與紀錄</h2>
    <div class="card">
      ${item('data-go="accounts"', '🧾', T('收支明細'), T('每個月的收入、支出、淨額'))}
      ${item('data-go="reports"', '📊', T('報表'), T('總表、欠費、到期、押金，可匯出 CSV'))}
      ${item('data-go="tasks"', '🛠️', T('工務單'), T('維修、清潔等，還沒做完的與以前的紀錄'))}
      ${item('data-tenants="historical"', '👤', T('房客資料'), T('含已退租的，可以補填'))}
      ${item('data-go="moveouts"', '🚚', T('退租紀錄'), T('每次退租的結算結果'))}
      ${item('data-go="import"', '📥', T('匯入電費表'), T('從 Excel 一次帶入整棟的度數'))}
    </div>
    <h2>系統</h2>
    <div class="card">
      ${item('data-go="settings"', '⚙️', T('設定'), T('語言、提醒天數、預設值、Telegram 通知、程式版本'))}
      ${item('data-go="backup"', '💾', T('備份'), T('自動備份、備份密碼、下載、還原'))}
      ${item('data-mode-landlord', '👀', T('切換到房東模式'), T('只看出租狀況與收款進度'))}
      ${item('id="how-install"', '📱', T('加到手機主畫面'), T('像 App 一樣從桌面圖示開啟'))}
      ${network.cloud ? item('id="logout"', '🚪', T('登出'), T('這台裝置下次開啟要重新輸入密碼')) : ''}
    </div>`;
}

// ---------- 分頁與事件 ----------
const renderers = { home: renderHome, meter: renderMeter, billing: renderBilling, rooms: renderRooms, more: renderMore,
  accounts: renderAccounts, reports: renderReports, tasks: renderTasks, moveouts: renderMoveOuts, import: renderImport, settings: renderSettings, backup: renderBackup };
const TABS = ['home', 'meter', 'billing', 'rooms', 'more']; // 其他的都是「更多」裡的頁面
async function show(tab, keepScroll = false) {
  if (tab !== state.tab) state.find = '';
  state.tab = tab;
  $$('.tabbar button').forEach(button => button.classList.toggle('active', button.dataset.tab === (TABS.includes(tab) ? tab : 'more')));
  const refresh = $('#btn-refresh');
  refresh.classList.add('spin');
  const scroll = window.scrollY;
  // 先記網址再載入：「更多」裡的頁面多記一步，手機的返回鍵才會回到「更多」。
  if (location.hash !== `#${tab}`) history[TABS.includes(tab) ? 'replaceState' : 'pushState'](null, '', `#${tab}`);
  await guard(renderers[tab]);
  applyFind();
  refresh.classList.remove('spin');
  window.scrollTo(0, keepScroll ? scroll : 0);
}
const tabInUrl = () => (Object.hasOwn(renderers, location.hash.slice(1)) ? location.hash.slice(1) : 'home');
window.addEventListener('popstate', () => { if (!$('#sheet').hidden) closeSheet(); show(tabInUrl()); });
$$('.tabbar button').forEach(button => button.addEventListener('click', () => show(button.dataset.tab)));
$('#btn-refresh').addEventListener('click', () => show(state.tab, true));

document.addEventListener('click', event => {
  const target = event.target.closest('button, a');
  if (!target || target.closest('.tabbar')) return;
  const data = target.dataset;
  if (data.payCheck) return openPayCheckSheet();
  if ('modeLandlord' in data) return switchToLandlordMode();
  if (data.go) return show(data.go);
  if (data.property !== undefined) { state.propertyId = data.property; store.set('m.property', data.property); return show(state.tab); }
  if (data.alert) {
    if (data.alert === 'meter_due') { state.meterYm = null; return show('meter'); }
    if (['unpaid', 'month_check', 'arrears'].includes(data.alert)) { state.billYm = data.ym || localDate().slice(0, 7); state.billFilter = 'unpaid'; return show('billing'); }
    return guard(async () => { await show('rooms'); if (data.room) await openRoomSheet(data.room); });
  }
  if (data.meterShift) { state.meterYm = shiftYm(state.meterYm, Number(data.meterShift)); return show('meter'); }
  if (data.meterDetail) return openMeterDetail(data.meterDetail);
  if (data.billShift) { state.billYm = shiftYm(state.billYm, Number(data.billShift)); return show('billing'); }
  if (data.billFilter) { state.billFilter = data.billFilter; return show('billing'); }
  if (data.pay) return guard(() => openPaySheet(data.pay));
  if (data.waive) return guard(async () => {
    const row = billRows.find(r => r.id === Number(data.waive));
    if (!confirm(T`少收的 ${money(row.unpaid_amount)} 算減免，這個月就算繳清？`)) return;
    await api(`/api/billing/${row.id}`, { method: 'PUT', body: { waive_rest: true } });
    closeSheet(); toast(T('已記為減免，這個月繳清')); await refreshBillingProperty(row.property_id); refreshBadgesLater();
  });
  if (data.billDetail) return guard(() => openBillDetail(data.billDetail));
  if (data.editPayment) return guard(() => openEditPaymentSheet(data.editPayment));
  if (data.delPayment) return guard(async () => { if (!confirm(T('確定刪除這筆收款紀錄？'))) return; await api(`/api/payments/${data.delPayment}`, { method: 'DELETE' }); closeSheet(); toast(T('已刪除')); await show(state.tab, true); });
  if (data.room) return guard(() => openRoomSheet(data.room));
  if (data.tenants) return guard(() => openTenantsSheet(data.tenants));
  if (data.tenant) return guard(() => openTenantSheet(data.tenant, data.tenantView));
  if (data.editHouse) return openHouseSheet(data.editHouse);
  if (target.id === 'add-house') return openHouseSheet(null);
  if (data.addRooms) return openAddRoomsSheet(data.addRooms);
  if (data.power) {
    const seg = $('#c-power'); seg.dataset.value = data.power;
    $$('button', seg).forEach(button => button.classList.toggle('active', button === target));
    $('#c-power-own').hidden = data.power !== '1';
    return;
  }
  if (data.waterMode) {
    const seg = $('#c-water-mode'); seg.dataset.value = data.waterMode;
    $$('button', seg).forEach(button => button.classList.toggle('active', button === target));
    $('#c-water-fixed').hidden = data.waterMode !== 'fixed'; $('#c-water-meter').hidden = data.waterMode !== 'meter'; showFirstRent();
    return;
  }
  if (data.term) { const start = val('c-start') || localDate(); $('#c-start').value = start; $('#c-end').value = addDays(addMonths(start, Number(data.term)), -1); showFirstRent(); return; }
  if (data.renew) return guard(() => openRenewSheet(data.renew));
  if (data.moveOut) return guard(() => openMoveOutSheet(data.moveOut));
  if (data.orderRoom) return guard(() => openRoomOrders(data.orderRoom));
  if (data.deleteRoom) return guard(async () => {
    const room = await api(`/api/rooms/${data.deleteRoom}`);
    if (!confirm(T`確定刪除房間 ${room.name}？`) || !await deleteWithHistory(`/api/rooms/${room.id}`, room.name)) return;
    closeSheet(); toast(T('已刪除')); await show(state.tab, true);
  });
  if (target.id === 'logout') return guard(async () => { await api('/api/logout', { method: 'POST', body: {} }); location.href = '/login.html'; });
  if (target.id === 'how-install') return openSheet(T('加到主畫面'), T`<div class="card"><b>iPhone（Safari）</b><div class="small muted" style="margin-top:4px">點下方「分享」按鈕 → 「加入主畫面」。</div></div>
    <div class="card"><b>Android（Chrome）</b><div class="small muted" style="margin-top:4px">點右上角「⋮」→「加到主畫面」。</div></div>`, null);
});
// 抄表輸入：離開欄位自動儲存；即時試算；Enter 跳到下一間。
document.addEventListener('input', event => {
  const input = event.target;
  if (input.dataset.meter) {
    const row = meterRows.find(r => r.room_id === Number(input.dataset.meter));
    const calc = meterCalc(row, input.value.trim());
    const el = $(`[data-calc="${row.room_id}"]`); el.textContent = calc.text; el.classList.toggle('bad', calc.bad);
  }
});
document.addEventListener('change', event => {
  const input = event.target;
  if (input.dataset.meter) return saveMeterInput(input, 'electricity');
  if (input.dataset.water) return saveMeterInput(input, 'water');
  if (input.dataset.billMeter) return guard(async () => {
    const value = input.value.trim();
    if (value === '') return;
    if (!Number.isFinite(Number(value))) throw new Error(T('請輸入數字'));
    const row = billRows.find(r => r.id === Number(input.dataset.billMeter));
    const result = await api(`/api/billing/${row.id}`, { method: 'PUT', body: { curr_reading: value } });
    toast(result.usage == null ? T`${row.room_name} 已儲存，但缺上期度數（請點「明細」補上）` : T`${row.room_name}：${numText(result.usage)} 度，電費 ${money(result.electricity_fee)}`);
    await refreshBillingProperty(row.property_id); refreshBadgesLater();
  });
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !event.target.matches('[data-meter], [data-water], [data-bill-meter]')) return;
  event.preventDefault();
  const inputs = $$('[data-meter], [data-water], [data-bill-meter]');
  const next = inputs[inputs.indexOf(event.target) + 1];
  if (next) { next.focus(); next.select(); } else event.target.blur();
});
// 回到前景時更新資料（例如電腦上剛改過）；正在輸入時不打斷。
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !$('#sheet').hidden) return;
  if (document.activeElement && document.activeElement.matches('input, textarea, select')) return;
  show(state.tab, true);
});

show(tabInUrl());
