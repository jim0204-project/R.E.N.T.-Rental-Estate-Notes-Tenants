// Suite Quest frontend: native browser JavaScript, no external UI dependency.
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }; // 本機日期（toISOString 是 UTC，早上 8 點前會差一天）
const currentYm = () => today().slice(0, 7);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = value => value === null || value === undefined || value === '' ? '$0' : `$${Number(value).toLocaleString('zh-TW', { maximumFractionDigits: 2 })}`;
const signedMoney = (value, positive = false) => `${Number(value) < 0 ? '-' : positive ? '+' : ''}${money(Math.abs(Number(value) || 0))}`;
const ROOM_STATUS_OPTIONS = [
  ['vacant', T('空房')], ['reserved', T('已預約')], ['occupied', T('已入住')], ['lease_expiring', T('租約即將到期')],
  ['move_out_pending', T('退租處理中')], ['settlement_pending', T('待結算')], ['cleaning', T('待打掃')], ['repairing', T('待修繕')],
  ['inactive', T('停用')],
];

async function api(url, options = {}) {
  const opts = { ...options, headers: { ...(options.headers || {}) } };
  if (opts.body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const response = await fetch(url, opts);
  const data = await response.json().catch(() => ({}));
  // 雲端版：登入逾期或尚未登入時，帶到登入頁，登入後再回到原本的畫面。
  if (response.status === 401 && data.login_required) { location.href = `/login.html?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`; await new Promise(() => {}); }
  if (!response.ok) throw Object.assign(new Error(T.server(data.error) || T('請求失敗')), { status: response.status, data });
  return data;
}

let toastTimer;
function toast(message, error = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast ${error ? 'error' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
}
function safe(task) { return Promise.resolve(task).catch(error => { console.error(error); toast(error.message || T('操作失敗'), true); }); }
function apiReason(error) {
  const { reason, blockers } = error?.data || {};
  return `${T.server(reason) || error?.message || T('操作失敗')}${blockers?.length ? T`：${blockers.map(T.server).join(T('、'))}` : ''}`;
}
// 停止輸入 0.25 秒後才查詢，不要每打一個字就查一次。
function debounced(task) { let timer; return () => { clearTimeout(timer); timer = setTimeout(() => safe(task()), 250); }; }
// 姓名全是數字、或電話只有一兩碼，多半是隨手建立的測試資料。
const looksLikeTest = (name, phone) => /^\d+$/.test(String(name || '').trim()) || [1, 2].includes(String(phone || '').trim().length);
// 有備註才出現的標誌；內容要點房號或房客姓名打開看。
// 帳單、退租自動產生的備註跟著介面語言；自己寫的備註照原樣
const accountNote = x => (x.source_type === 'manual' ? x.note : T.server(x.note));
const noteBadge = (note, where) => (String(note || '').trim() ? T`<span class="note-badge" title="點${where}看備註">備註</span>` : '');
const testBadge = isTest => (isTest ? T('<span class="test-data-badge">疑似測試資料</span>') : '');
// 表單存檔後更新畫面上的列表；表單也可能是從房間詳情頁開的，那時更新房間詳情。
async function reloadPage(name) {
  if (!$(`#page-${name}`).hidden) await pageLoaders[name]();
  else if (!$('#page-room-detail').hidden && roomDetailId) await openRoomDetail(roomDetailId);
}
function refreshManagementLists() { for (const name of ['rooms', 'tenants']) if (!$(`#page-${name}`).hidden) safe(pageLoaders[name]()); }
const LEASE_STATUS = { active: T('有效'), renewed: T('已續約'), ended: T('已結束'), cancelled: T('已取消') };
const ORDER_TYPES = { repair: T('維修'), cleaning: T('清潔'), inspection: T('巡檢'), other: T('其他') };
const ORDER_STATUS = { pending: T('待處理'), processing: T('處理中'), completed: T('已完成') };
const STATUS_TONES = { occupied: 'green', lease_expiring: 'orange', move_out_pending: 'orange', settlement_pending: 'red', repairing: 'red', reserved: 'purple', cleaning: 'blue' };
function statusHtml(code, label, manual = false) { return `<span class="game-badge ${STATUS_TONES[code] || 'muted'}">${esc(T.server(label || code || '—'))}${manual ? T(' · 手動') : ''}</span>`; }
const chipsHtml = chips => chips.map(([label, value, tone]) => `<span class="filter-chip ${tone}">${label} <b>${esc(value)}</b></span>`).join('');
const factsHtml = facts => facts.map(([label, value]) => `<div><small>${label}</small><b>${esc(value || '—')}</b></div>`).join('');
function field(label, input, help = '') { return `<div class="form-row"><label>${esc(label)}${help ? `<small>${esc(help)}</small>` : ''}</label>${input}</div>`; }
function formGridWide(...fields) { return `<div class="form-grid-wide">${fields.join('')}</div>`; }
function input(id, type = 'text', value = '', attrs = '') { return `<input id="${id}" type="${type}" value="${esc(value)}" ${attrs}>`; }
function textarea(id, value = '', attrs = '') { return `<textarea id="${id}" ${attrs}>${esc(value)}</textarea>`; }
function select(id, options, value = '', attrs = '') { return `<select id="${id}" ${attrs}>${options.map(x => `<option value="${esc(x.value)}" ${String(x.value) === String(value) ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>`; }
function emptyRow(colspan, message = T('目前沒有資料')) { return `<tr><td colspan="${colspan}" class="empty-cell">${esc(message)}</td></tr>`; }

// 讀表單欄位的值；空白的數字欄當作 0。
const val = id => $(`#${id}`).value;
const num = id => Number(val(id) || 0);
const asOptions = pairs => pairs.map(([value, label]) => ({ value, label }));
// 有 id 就更新、沒有就新增。
const saveRecord = (path, id, body) => api(id ? `${path}/${id}` : path, { method: id ? 'PUT' : 'POST', body });
// 刪除：若還有歷史資料，伺服器會先擋下，再問一次才連同歷史資料刪除。
async function deleteRecord(url, question, done, doneWithHistory) {
  try { await api(url, { method: 'DELETE' }); toast(done); } catch (error) {
    if (!error.data?.need_force) throw error;
    if (!confirm(T`${error.message}，${question}`)) return false;
    await api(`${url}?force=1`, { method: 'DELETE' }); toast(doneWithHistory);
  }
  return true;
}
// 按到視窗外面不關閉，免得資料打到一半不見；只有 ×、取消、儲存會關。
let modalDirty = false; // 視窗打開後有沒有動過內容
function openModal(title, html, onOk, okLabel = T('儲存')) {
  modalDirty = false;
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal-ok').textContent = okLabel;
  $('#modal').hidden = false;
  $('#modal-ok').onclick = async () => {
    $('#modal-ok').disabled = true;
    try { await onOk(); } catch (error) { console.error(error); toast(error.message || T('操作失敗'), true); } finally { $('#modal-ok').disabled = false; }
  };
}
function closeModal() { $('#modal').hidden = true; }
$('#modal').addEventListener('input', () => { modalDirty = true; });
// 按 Esc 關視窗，不用捲到上面或下面找按鈕；已經打了字會先問一次。選字（注音）中的 Esc 不算。
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || $('#modal').hidden) return;
  event.preventDefault();
  if (modalDirty && !confirm(T('資料還沒儲存，確定要關閉嗎？'))) return;
  closeModal();
});

const pageTitles = {
  overview: T('首頁'), rooms: T('房間', 'Rooms'), tenants: T('房客', 'Tenants'),
  electricity: T('電費抄表'), billing: T('每月報帳'), accounts: T('收支明細'),
  orders: T('工務單'), moveouts: T('退租紀錄'), reports: T('報表中心'), settings: T('設定'), 'room-detail': T('房間詳情'),
};
const pageLoaders = {};
let pageHeadHome = null; // 標題列目前借放在頂端列的那一頁，換頁時放回去
function showPage(name) {
  const page = $(`#page-${name}`);
  if (!page) return;
  $$('.page').forEach(x => { x.hidden = true; });
  page.hidden = false;
  $$('#nav button').forEach(button => button.classList.toggle('active', button.dataset.page === name));
  // 每一頁的標題、篩選和按鈕都放進頂端列，往下捲也一直看得到。
  const slot = $('#topbar-page'), head = page.querySelector('.page-head') || (pageHeadHome === page ? slot.firstElementChild : null);
  if (slot.firstElementChild && slot.firstElementChild !== head) pageHeadHome.prepend(slot.firstElementChild);
  if (head && head.parentElement !== slot) { pageHeadHome = page; slot.append(head); }
  const hint = page.querySelector(':scope > p.hint');
  if (hint) hint.hidden = true;
  $('#topbar-hint').hidden = !hint;
  $('#topbar-hint').textContent = $('#topbar-hint').title = hint ? hint.textContent : '';
  document.title = T`${pageTitles[name] || name}｜R.E.N.T`;
  $('#sidebar').classList.remove('open');
  if (pageLoaders[name]) safe(pageLoaders[name]());
}

function fillYm(yearSelector, monthSelector, onChange) {
  const year = $(yearSelector), month = $(monthSelector);
  if (!year || !month) return;
  const nowDate = new Date();
  const yearNow = nowDate.getFullYear(), monthNow = nowDate.getMonth() + 1;
  year.innerHTML = Array.from({ length: 6 }, (_, i) => yearNow - 3 + i).map(y => T`<option value="${y}" ${y === yearNow ? 'selected' : ''}>${y} 年</option>`).join('');
  month.innerHTML = Array.from({ length: 12 }, (_, i) => i + 1).map(m => T`<option value="${m}" ${m === monthNow ? 'selected' : ''}>${m} 月</option>`).join('');
  year.onchange = month.onchange = onChange;
}
function ymOf(yearSelector, monthSelector) { return `${$(yearSelector).value}-${String($(monthSelector).value).padStart(2, '0')}`; }
function setOptions(selector, rows, includeAll = false, allLabel = T('全部房源')) {
  const element = $(selector);
  if (!element) return;
  const current = element.value;
  element.innerHTML = includeAll ? `<option value="">${esc(allLabel)}</option>` : '';
  rows.forEach(row => element.add(new Option(row.name, row.id)));
  if ([...element.options].some(option => option.value === current)) element.value = current;
}

let propertiesCache = [];
let roomsCache = [];
let billingCache = [];
let accountCache = [];
async function loadPropertiesCache() { propertiesCache = await api('/api/properties'); return propertiesCache; }
async function loadRoomsCache() { roomsCache = await api('/api/rooms'); return roomsCache; }
async function preparePropertySelect(selector, includeAll = false, label = T('全部房源')) { const rows = await loadPropertiesCache(); setOptions(selector, rows, includeAll, label); return rows; }
async function roomOptionsHtml(selected = '', onlyAvailable = false) {
  const rows = roomsCache.length ? roomsCache : await loadRoomsCache();
  const filtered = onlyAvailable ? rows.filter(r => ['vacant', 'reserved'].includes(r.room_status)) : rows;
  // 一棟一組；有人住的標 ● 加房客姓名，沒人住的標 ○，一眼分得出來。
  const option = r => {
    const lived = Boolean(r.current_tenant_name) || ['occupied', 'lease_expiring', 'move_out_pending'].includes(r.room_status);
    return T`<option class="${lived ? 'room-lived' : 'room-empty'}" value="${r.id}" data-property-id="${r.property_id}" ${String(r.id) === String(selected) ? 'selected' : ''}>${lived ? '●' : '○'} ${esc(r.property_name)} ${esc(r.name)}　${esc((lived && r.current_tenant_name) || T.server(r.room_status_label))}</option>`;
  };
  const groups = new Map();
  for (const r of filtered) groups.set(r.property_name, [...(groups.get(r.property_name) || []), r]);
  return [...groups].map(([name, list]) => T`<optgroup label="── ${esc(name)}（${list.length} 間）──">${list.map(option).join('')}</optgroup>`).join('');
}
function roomById(id) { return roomsCache.find(r => String(r.id) === String(id)); }
async function roomField(selected = '', onlyAvailable = false) {
  await loadRoomsCache();
  return field(T('房間 *'), T`<select id="f-room"><option value="">請選擇房間</option>${await roomOptionsHtml(selected, onlyAvailable)}</select>`);
}
function pickedRoomId(message = T('請先選擇房號。')) {
  const room = roomById(val('f-room'));
  if (!room) throw new Error(message);
  return room.id;
}

// Navigation and shared interactions.
document.addEventListener('click', event => {
  const pageButton = event.target.closest('[data-page]');
  if (pageButton) { event.preventDefault(); if (pageButton.dataset.roomStatus) pendingRoomStatus = pageButton.dataset.roomStatus; showPage(pageButton.dataset.page); return; }
  const actionButton = event.target.closest('[data-action]');
  if (!actionButton) return;
  event.preventDefault();
  const { action, id } = actionButton.dataset;
  const actions = {
    'close-modal': closeModal,
    'open-property': () => openPropertyForm(id), 'delete-property': () => deleteProperty(id),
    'open-room': () => openRoomForm(id), 'power-log': () => openPowerLog(id), 'delete-room': () => deleteRoom(id), 'room-detail': () => openRoomDetail(id),
    'open-tenant': () => openTenantForm(id), 'tenant-detail': () => openTenantDetail(id), 'delete-tenant': () => deleteTenant(id), 'archive-tenant': () => archiveTenant(id, actionButton.dataset.archived === '1'),
    'open-contract': () => openContractForm(actionButton.dataset.roomId || id), 'renew-lease': () => openRenewForm(id), 'delete-lease': () => deleteLease(id), 
    'open-payment': () => openPaymentForm(id), 'open-account': () => openAccountForm(id, actionButton.dataset.roomId), 'edit-account': () => openAccountForm(id), 'delete-account': () => deleteAccount(id),
    'room-orders': () => openRoomOrders(actionButton.dataset.roomId), 'open-order': () => openOrder({ roomId: actionButton.dataset.roomId }), 'edit-order': () => openOrder({ id }), 'complete-order': () => openOrder({ id, done: true }), 'delete-order': () => deleteOrder(id),
    'open-moveout': () => openMoveoutForm(id, actionButton.dataset.leaseId, actionButton.dataset.roomId), 'edit-moveout': () => openMoveoutForm(id), 'toggle-skip': () => toggleSkip(id, actionButton.dataset.skip === '1'),
    'load-report': loadReport, 'save-settings': saveSettings,
    'select-import-sheet': () => selectElectricityImportSheet(actionButton.dataset.sheet), 'view-import-batch': () => viewElectricityImportBatch(id), 'reimport-batch': () => reimportElectricityBatch(id),
  };
  if (actions[action]) safe(actions[action]());
});
$('#mobile-menu').onclick = () => $('#sidebar').classList.toggle('open');

// 首頁
pageLoaders.overview = async function loadOverview() {
  const ym = ymOf('#ov-year', '#ov-month');
  const stats = await api(`/api/overview?ym=${ym}`);
  $('#ov-elec-hint').className = `banner ${stats.odd_month ? 'warning' : 'info'}`;
  $('#ov-elec-hint').innerHTML = T`${stats.odd_month ? '⚡' : '💧'} ${ym} 是<b>${stats.odd_month ? T('奇數月，本月收電費') : T('偶數月，本月不收電費')}</b>，報帳金額已依規則計算。`;
  const cards = [
    ['🏢', T('房源', 'Properties'), stats.property_count, 'blue'], ['🛏️', T('房間', 'Rooms'), stats.room_count, 'purple'], ['🔑', T('已入住'), stats.rented_count, 'green'],
    ['🚪', T('空房'), stats.vacant_count, 'blue'], ['📅', T('進行中預約'), stats.reserved_count, 'purple'], ['🛠️', T('待修繕'), stats.repairing_count, 'red'],
    ['🧹', T('待打掃'), stats.cleaning_count, 'orange'], ['💰', T('本月應收'), money(stats.total_due), 'gold'], ['💳', T('本月實收'), money(stats.total_paid), 'green'],
    ['🚨', T('本月未收'), money(stats.total_unpaid), 'red'], ['💸', T('本月支出'), money(stats.total_expense), 'orange'], ['📈', T('本月淨額'), money(stats.net_amount), stats.net_amount >= 0 ? 'green' : 'red'],
    ['⏳', T('30 天內到期'), stats.expiring_lease_count, 'orange'], ['⚠️', T('欠費房間'), stats.unpaid_room_count, 'red'],
  ];
  $('#ov-stats').innerHTML = cards.map(([icon, label, value, tone]) => `<div class="stat-card ${tone}"><div class="stat-icon">${icon}</div><div><div class="label">${label}</div><div class="value">${value}</div></div></div>`).join('');
  const todos = [
    ['💳', T('待收租金'), stats.unpaid_room_count, 'red', 'billing'], ['⏳', T('即將到期租約'), stats.expiring_lease_count, 'orange', 'rooms" data-room-status="lease_expiring'],
    ['🛠️', T('待處理修繕'), stats.repairing_count, 'red', 'orders'], ['🧹', T('待打掃房間'), stats.cleaning_count, 'orange', 'orders'],
    ['🚚', T('待退租結算'), stats.pending_move_out_count, 'red', 'moveouts'],
  ];
  $('#ov-todos').innerHTML = todos.map(([icon, label, count, tone, page]) => `<button class="todo-row" data-page="${page}"><span class="todo-icon">${icon}</span><span><b>${label}</b><small>${count ? T`${count} 個項目需要處理` : T('目前沒有待辦')}</small></span><span class="game-badge ${count ? tone : 'green'}">${count ? T('待處理') : T('沒問題')}</span><span class="todo-arrow">→</span></button>`).join('');
};

// Properties and rooms（房源列表、房源與房間表單在 app-upgrade.js）.
async function deleteProperty(id) {
  const p = propertiesCache.find(x => String(x.id) === String(id));
  if (!p || !confirm(T`確定刪除房源「${p.name}」和裡面所有房間？若有歷史資料，系統會先再次警告。`)) return;
  if (await deleteRecord(`/api/properties/${id}`, T('確定連同歷史資料刪除？'), T('房源已刪除'), T('房源及其資料已刪除'))) await loadRooms();
}

// 從首頁的待辦點進來時，要先套用的狀態篩選（選單內容要等載入後才有）。
let pendingRoomStatus = null;
// 「房間」頁：房源是分組的標題，房間、入住、續約、退租都在這一頁。
async function loadRooms() {
  const properties = await preparePropertySelect('#room-prop-filter', true);
  const statusSelect = $('#room-status-filter');
  const currentStatus = pendingRoomStatus ?? statusSelect.value;
  pendingRoomStatus = null;
  statusSelect.innerHTML = T`<option value="">全部狀態</option>${ROOM_STATUS_OPTIONS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}`;
  statusSelect.value = currentStatus;
  const params = new URLSearchParams({ ym: currentYm() });
  const propertyId = $('#room-prop-filter').value, searching = Boolean(statusSelect.value || $('#room-search').value.trim());
  if (propertyId) params.set('property_id', propertyId);
  if (statusSelect.value) params.set('status', statusSelect.value);
  if ($('#room-search').value.trim()) params.set('q', $('#room-search').value.trim());
  const rows = await api(`/api/rooms-management?${params}`);
  const dateLabel = value => !value ? '—' : value === '2099-12-31' ? T('無期限') : value;
  const roomRow = (r, index) => {
    const overpaid = Number(r.billing_overpaid) > 0;
    const unpaid = Number(r.billing_unpaid) > 0;
    // 原則：空房 → 辦理入住；有人住 → 退租結算；每一間都可以開工務單。
    const main = r.lease_id
      ? T`<button class="btn tiny danger" data-action="open-moveout" data-room-id="${r.id}">退租結算</button>`
      : T`<button class="btn tiny primary" data-action="open-contract" data-id="${r.id}">辦理入住</button>`;
    const actions = main + orderButton(r, 'tiny');
    const tenant = r.lease_id ? T`<button class="link-button" data-action="open-contract" data-id="${r.id}" title="修改合約或房客資料">${esc(r.current_tenant_name || '—')}</button>` : esc(r.current_tenant_name || '—');
    return `<tr><td>${index + 1}</td><td><button class="link-button" data-action="room-detail" data-id="${r.id}">${esc(r.name)}</button>${noteBadge(r.note, T('房號'))}</td><td>${statusHtml(r.management_status, r.management_status_label)}</td><td>${tenant}${r.lease_id ? noteBadge(r.current_tenant_note, T('房客姓名')) : ''}</td><td class="money-cell">${money(r.lease_monthly_rent ?? r.rent)}</td><td>${esc(dateLabel(r.lease_start_date))}</td><td>${esc(r.lease_end_display || dateLabel(r.lease_end_date))}${r.lease_days_left < 0 ? T('<small class="period-text">續住中</small>') : ''}</td><td>${money(r.this_month_due)}</td><td class="${unpaid ? 'negative' : overpaid ? 'positive' : ''}">${unpaid ? `-${money(r.this_month_unpaid)}` : overpaid ? T`溢繳 ${money(r.billing_overpaid)}` : '$0'}</td><td><div class="table-actions">${actions}</div></td></tr>`;
  };
  const groups = properties.filter(p => !propertyId || String(p.id) === propertyId).map(p => ({ p, rooms: rows.filter(r => r.property_id === p.id) })).filter(group => group.rooms.length || !searching);
  $('#room-table tbody').innerHTML = groups.map(({ p, rooms }) => {
    const facts = [p.address, T`電費 ${p.electricity_rate} 元／度`, Number(p.water_rate) > 0 ? T`水費 ${p.water_rate} 元／度` : '', T`${p.room_count} 間，${p.rented_count} 間出租中`].filter(Boolean).map(esc).join(T('｜'));
    return T`<tr class="group-row"><td colspan="10"><div class="group-head"><div><b>🏢 ${esc(p.name)}</b><small>${facts}</small></div><div class="table-actions"><button class="btn tiny primary" data-up="batch-rooms" data-id="${p.id}">＋ 新增房號</button><button class="btn tiny" data-action="open-property" data-id="${p.id}">編輯房源</button><button class="btn tiny danger" data-action="delete-property" data-id="${p.id}">刪除房源</button></div></div></td></tr>`
      + (rooms.map(roomRow).join('') || emptyRow(10, T('這個房源還沒有房間，按右邊的「＋ 新增房號」')));
  }).join('') || emptyRow(10, properties.length ? T('沒有符合條件的房間') : T('還沒有任何房源。先按右上角的「＋ 新增房源」，再新增房號'));
  roomsCache = rows;
}
pageLoaders.rooms = loadRooms;
async function deleteRoom(id) {
  const room = roomById(id) || await api(`/api/rooms/${id}`);
  if (!confirm(T`確定刪除房間「${room.name}」？`)) return;
  if (await deleteRecord(`/api/rooms/${id}`, T('確定仍要刪除？'), T('房間已刪除'), T('房間及其歷史資料已刪除'))) { if ($('#page-rooms').hidden) showPage('rooms'); else await loadRooms(); }
}

let roomDetailId = null;
async function openRoomDetail(id) {
  roomDetailId = id;
  showPage('room-detail');
  const r = await api(`/api/rooms/${id}?ym=${currentYm()}`);
  $('#rd-title').textContent = `${r.property_name} · ${r.name}`;
  $('#rd-actions').innerHTML = (r.lease_id
    ? T`<button class="btn small danger" data-action="open-moveout" data-room-id="${r.id}">退租結算</button>`
    : T`<button class="btn small primary" data-action="open-contract" data-id="${r.id}">辦理入住</button>`) + orderButton(r, 'small')
    + (r.lease_id ? T`<button class="btn small" data-action="open-contract" data-id="${r.id}">合約／房客</button><button class="btn small" data-action="renew-lease" data-id="${r.lease_id}">續約</button>` : '')
    + T`<button class="btn small" data-action="open-room" data-id="${r.id}">編輯房間</button>${Number(r.own_power) ? T`<button class="btn small" data-action="power-log" data-id="${r.id}">台電帳單度數</button>` : ''}<button class="btn small" data-action="open-account" data-room-id="${r.id}">新增報帳</button>`
    + (r.lease_id ? '' : T`<button class="btn small danger" data-action="delete-room" data-id="${r.id}">刪除房間</button>`);
  const orders = r.orders.slice(0, 8).map((x, i) => T`<tr><td>${i + 1}</td><td>${esc(x.date)}</td><td>${esc(ORDER_TYPES[x.type] || x.type)}</td><td title="${esc(T.known(x.note || x.title))}">${esc(T.known(x.title))}</td><td>${Number(x.cost) ? money(x.cost) : '—'}</td><td>${esc(ORDER_STATUS[x.status] || x.status)}</td><td>${x.is_billable ? T('要') : T('不要')}</td><td><button class="btn tiny" data-action="edit-order" data-id="${x.id}">編輯</button></td></tr>`).join('') || emptyRow(8, T('尚無工務單'));
  // 空房的月份系統也會開一張 0 元帳單備用，沒有房客也沒有金額的不列出來。
  const bills = (r.billings || []).filter(x => x.tenant_id || x.period_start || Number(x.due_amount) || Number(x.paid_amount)).slice(0, 12).map((x, i) => `<tr><td>${i + 1}</td><td>${esc(x.ym)}${x.period_start ? `<small class="period-text">${RentPeriods.text(x)}</small>` : ''}</td><td>${esc(x.tenant_name || '—')}</td><td>${money(x.rent)}</td><td>${x.charge_electricity ? money(x.electricity_fee) : '—'}</td><td>${money(x.due_amount)}</td><td>${money(x.paid_amount)}</td><td>${paymentHtml(x.payment_status)}</td><td>${x.period_start && (x.skipped || x.unpaid_amount > 0) ? T`<input type="checkbox" data-action="toggle-skip" data-id="${x.id}" data-skip="${x.skipped ? 0 : 1}"${x.skipped ? ' checked' : ''} aria-label="跳過 ${esc(x.ym)}">` : '—'}</td></tr>`).join('') || emptyRow(9, T('尚無報帳紀錄'));
  const leases = (r.leases || []).map((x, i) => `<tr><td>${i + 1}</td><td>${esc(x.start_date)}</td><td>${esc(x.end_date)}</td><td><button class="link-button" data-action="tenant-detail" data-id="${x.tenant_id}">${esc(x.tenant_name)}</button></td><td>${money(x.monthly_rent)}</td><td>${esc(LEASE_STATUS[x.status] || x.status)}</td></tr>`).join('') || emptyRow(6, T('尚無租約'));
  $('#rd-info').innerHTML = T`<div class="panel detail-main"><div class="detail-status">${statusHtml(r.room_status, r.room_status_label, r.status_manual)}</div><div class="detail-title"><h2>${esc(r.name)}</h2></div><div class="detail-facts"><div><small>目前房客</small><b>${esc(r.current_tenant_name || T('待招募'))}</b></div><div><small>月租金</small><b>${money(r.lease_monthly_rent ?? r.rent)}</b></div><div><small>本月應收</small><b>${money(r.billing_due)}</b></div><div><small>本月實收</small><b>${money(r.billing_paid)}</b></div><div><small>租約到期</small><b>${esc(r.lease_end_date || '—')}${r.lease_id && r.lease_days_left < 0 ? T('（續住中）') : ''}</b></div><div><small>押金</small><b>${money(r.deposit_amount)}</b></div></div><div class="detail-note"><b>房間備註</b>${esc(r.note || T('沒有備註'))}</div>${r.lease_id ? T`<div class="detail-note"><b>房客備註</b>${esc(r.current_tenant_note || T('沒有備註'))}</div>` : ''}</div><div class="panel wide"><div class="panel-head"><h2>📘 租約歷史</h2></div><div class="table-wrap nested"><table><thead><tr><th>#</th><th>開始</th><th>結束</th><th>房客</th><th>月租</th><th>狀態</th></tr></thead><tbody>${leases}</tbody></table></div></div><div class="panel wide"><div class="panel-head"><h2>💰 報帳紀錄</h2><small class="muted-text">勾「跳過」就不算未繳</small></div><div class="table-wrap nested"><table><thead><tr><th>#</th><th>年月</th><th>房客</th><th>租金</th><th>電費</th><th>應繳</th><th>實繳</th><th>狀態</th><th>跳過</th></tr></thead><tbody>${bills}</tbody></table></div></div><div class="panel wide"><div class="panel-head"><h2>🧾 收款紀錄</h2></div>${paymentTable((r.payments || []).slice(0, 24))}</div><div class="panel wide"><div class="panel-head"><h2>🛠️ 工務單</h2><button class="btn small primary" data-action="open-order" data-room-id="${r.id}">＋ 新增</button></div><div class="table-wrap nested"><table><thead><tr><th>#</th><th>日期</th><th>類型</th><th>內容</th><th>費用</th><th>狀態</th><th>記到支出</th><th>操作</th></tr></thead><tbody>${orders}</tbody></table></div></div>`;
}

// 房客基本資料欄位：新增房客、辦理入住、房客明細都用這一份。[欄位, 標題, 表單 id, 輸入類型]
const TENANT_FIELDS = [
  ['name', T('姓名'), 'f-name'], ['birth_date', T('出生年月日'), 'f-birth-date', 'date'], ['phone', T('聯絡電話'), 'f-phone'], ['national_id', T('身分證／居留證字號'), 'f-national-id'],
  ['household_address', T('戶籍地址'), 'f-household-address'], ['social_account_id', T('社群帳號 ID'), 'f-social'],
  ['emergency_contact_name', T('緊急聯絡人'), 'f-emergency-name'], ['emergency_contact_relation', T('關係'), 'f-emergency-relation'], ['emergency_contact_phone', T('緊急聯絡人電話'), 'f-emergency-phone'],
  ['guarantor_name', T('保證人'), 'f-guarantor-name'], ['guarantor_phone', T('保證人電話'), 'f-guarantor-phone'],
  ['guarantor_national_id', T('保證人身分證字號'), 'f-guarantor-national-id'], ['guarantor_household_address', T('保證人戶籍地址'), 'f-guarantor-address'],
];
// 舊資料可能只存在另一個欄位名稱裡。
const TENANT_OLD_NAMES = { national_id: 'id_number_optional', household_address: 'registered_address', social_account_id: 'social_id' };
const tenantValue = (tenant, key) => tenant[key] || tenant[TENANT_OLD_NAMES[key]] || '';
const tenantFacts = tenant => TENANT_FIELDS.map(([key, label]) => [label, tenantValue(tenant, key)]);
const tenantFormFields = (tenant = {}, nameLabel = T('姓名 *')) => TENANT_FIELDS.map(([key, label, id, type]) => field(key === 'name' ? nameLabel : label, input(id, type, tenantValue(tenant, key)), key === 'phone' ? T('電話或社群帳號至少一項') : ''));
const readTenantForm = () => Object.fromEntries(TENANT_FIELDS.map(([key, , id]) => [key, val(id).trim()]));

// Tenant roster.
pageLoaders.tenants = async function loadTenants() {
  const q = $('#tenant-search').value.trim();
  const view = $('#tenant-filter').value;
  const query = new URLSearchParams({ view });
  if (q) query.set('q', q);
  const rows = await api(`/api/tenants?${query}`);
  $('#tenant-table tbody').innerHTML = rows.map((t, i) => {
    const archive = `<button class="btn tiny" data-action="archive-tenant" data-id="${t.id}" data-archived="${t.is_archived ? '1' : '0'}">${t.is_archived ? T('解除封存') : T('封存')}</button>`;
    return T`<tr><td>${i + 1}</td><td><button class="link-button" data-action="tenant-detail" data-id="${t.id}">${esc(t.name)}</button>${noteBadge(t.note, T('姓名'))} ${testBadge(!t.current_lease_id && looksLikeTest(t.name, t.phone))}</td><td>${esc(t.birth_date || '—')}</td><td>${esc(t.phone || '—')}</td><td>${esc(t.national_id || t.id_number_optional || '—')}</td><td>${esc(t.social_account_id || t.social_id || '—')}</td><td>${esc(t.current_property_name || '—')}</td><td>${esc(t.current_room_name || (t.last_place ? T`曾住 ${t.last_place}` : '—'))}</td><td>${statusHtml(t.tenant_status, t.tenant_status_label)}</td><td>${esc(t.lease_end_date || (t.last_end_date ? T`${t.last_end_date} 已結束` : '—'))}</td><td><div class="table-actions"><button class="btn tiny" data-action="open-tenant" data-id="${t.id}">編輯</button>${archive}<button class="btn tiny danger" data-action="delete-tenant" data-id="${t.id}">刪除</button></div></td></tr>`;
  }).join('') || emptyRow(11, T('尚無房客資料。房客入住時按右上角的「辦理入住」，就會出現在這裡'));
};
// 只用來修改既有房客的資料；新房客一律從「辦理入住」建立，才會跟房間、合約連在一起。
async function openTenantForm(id) {
  const t = await api(`/api/tenants/${id}`);
  openModal(T('編輯房客'), formGridWide(
    ...tenantFormFields(t), field(T('資料狀態'), select('f-archived', asOptions([['0', T('一般資料')], ['1', T('封存／歷史資料')]]), t.is_archived ? '1' : '0')), field(T('房客備註'), textarea('f-note', t.note)),
  ), async () => {
    await saveRecord('/api/tenants', id, { ...readTenantForm(), is_archived: num('f-archived'), note: val('f-note') });
    closeModal(); toast(T('房客資料已更新')); refreshManagementLists();
    if (!$('#page-room-detail').hidden) await openRoomDetail(roomDetailId);
  });
}
async function openTenantDetail(id) {
  const t = await api(`/api/tenants/${id}`);
  const facts = T`<div class="detail-facts tenant-profile-facts">${factsHtml([...tenantFacts(t), [T('資料狀態'), t.is_archived ? T('封存／歷史資料') : T('一般資料')]])}</div><div class="detail-note"><b>房客備註</b>${esc(t.note || T('沒有備註'))}</div>`;
  const leases = t.leases?.map(x => `<tr><td>${esc(x.property_name)}</td><td>${esc(x.room_name)}</td><td>${esc(x.start_date)}</td><td>${esc(x.end_date)}</td><td>${statusHtml(x.status, LEASE_STATUS[x.status])}</td><td>${['active', 'expiring'].includes(x.status) ? '' : T`<button class="btn tiny danger" data-action="delete-lease" data-id="${x.id}">刪除</button>`}</td></tr>`).join('') || emptyRow(6);
  openModal(T`房客：${t.name}`, T`${facts}<h3 class="modal-section-title">租約歷史</h3><div class="table-wrap nested"><table><thead><tr><th>房源</th><th>房號</th><th>開始</th><th>結束</th><th>狀態</th><th></th></tr></thead><tbody>${leases}</tbody></table></div>`, () => openTenantForm(id), T('編輯資料'));
}
// 封存與刪除：房客、租約共用。伺服器不允許時，把原因完整顯示出來。
async function changeRecord(url, options, message) {
  try { await api(url, options); toast(message); refreshManagementLists(); } catch (error) { toast(apiReason(error), true); }
}
const archiveOptions = archived => ({ method: 'POST', body: { archived, reason: T('手動清理測試／歷史資料') } });
async function archiveTenant(id, alreadyArchived = false) {
  const tenant = await api(`/api/tenants/${id}`);
  const action = alreadyArchived ? T('解除封存') : T('封存');
  if (!confirm(T`確定要${action}房客嗎？\n\n房客：${tenant.name}\n電話：${tenant.phone || '—'}\n\n${alreadyArchived ? T('解除封存後會回到一般房客清單。') : T('封存後會從一般房客清單隱藏，可在「已封存」查看。')}`)) return;
  await changeRecord(`/api/tenants/${id}/archive`, archiveOptions(!alreadyArchived), alreadyArchived ? T('已解除房客封存') : T('已封存房客資料'));
}
async function deleteTenant(id) {
  const tenant = await api(`/api/tenants/${id}`);
  if (!confirm(T`確定要刪除此房客嗎？\n\n房客：${tenant.name}\n電話：${tenant.phone || '—'}\n\n只能刪除沒有任何帳務的測試資料，底下已結束的舊租約會一起刪除，刪除後不能復原。`)) return;
  await changeRecord(`/api/tenants/${id}`, { method: 'DELETE' }, T('已刪除測試資料'));
}

// 租約：續約在房間那一列；歷史租約在房客明細裡看。
// 續約從原租約結束的隔天開始。
const findLease = id => api(`/api/leases/${id}`);
const leaseSummary = lease => T`房源：${lease.property_name}\n房號：${lease.room_name}\n房客：${lease.tenant_name}\n租約期間：${lease.start_date} ～ ${lease.end_date}`;
async function openRenewForm(id) {
  const l = await findLease(id);
  const start = l.renew_start;
  openModal(T('換新約（調整租金或押金時才需要）'), field(T('新開始日'), input('f-start', 'date', start)) + field(T('新結束日'), input('f-end', 'date', upAddYear(start)))
    + field(T('新月租'), input('f-rent', 'number', l.monthly_rent, 'min="0"')) + field(T('押金沿用'), select('f-carry', asOptions([['1', T('沿用原押金')], ['0', T('重新設定')]]), '1'))
    + field(T('新押金'), input('f-deposit', 'number', l.deposit_amount, 'min="0"')), async () => {
    await api(`/api/leases/${id}/renew`, { method: 'POST', body: { start_date: val('f-start'), end_date: val('f-end'), monthly_rent: num('f-rent'), carry_deposit: val('f-carry') === '1', deposit_amount: num('f-deposit') } });
    closeModal(); toast(T('租約已續約')); await reloadPage('rooms');
  });
}
async function deleteLease(id) {
  if (!confirm(T`確定要刪除此租約嗎？\n\n${leaseSummary(await findLease(id))}\n\n此動作只允許刪除沒有帳務關聯的測試資料。`)) return;
  closeModal();
  await changeRecord(`/api/leases/${id}`, { method: 'DELETE' }, T('已刪除測試資料'));
}

// Electricity.
// 抄表期間的說法跟手機一樣：1 月收費的那一期 = 前兩個月（11–12 月）的用電。
function meterPeriodText(ym) {
  if (Number(ym.slice(5)) % 2 === 0) return T`${ym.slice(0, 4)} 年 ${Number(ym.slice(5))} 月（不收電費的月份）`;
  const end = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)) - 2, 1), start = new Date(end.getFullYear(), end.getMonth() - 1, 1);
  return T`${start.getFullYear()} 年 ${start.getMonth() + 1}–${end.getMonth() + 1} 月用電（${Number(ym.slice(5))} 月收費）`;
}
pageLoaders.electricity = async function loadElectricity() {
  await Promise.allSettled([...meterSaves]); // 剛輸入的先存完再換期間或房源
  await preparePropertySelect('#elec-prop', false);
  const propertyId = $('#elec-prop').value;
  const property = propertiesCache.find(x => String(x.id) === String(propertyId));
  if (property && $('#elec-import-rate').dataset.propertyId !== String(property.id)) { $('#elec-import-rate').value = property.electricity_rate; $('#elec-import-rate').dataset.propertyId = String(property.id); }
  updateElectricityImportWarning();
  await loadElectricityImportHistory();
  if (!propertyId) { $('#elec-table tbody').innerHTML = emptyRow(10, T('請先建立房源')); return; }
  // 第一次打開不指定，由系統給目前該抄的那一期，和手機「抄表」一致。
  const data = await api(`/api/electricity?ym=${$('#elec-ym').value}&property_id=${propertyId}`);
  const ym = data.ym;
  $('#elec-notice').href = `/meter-notice?ym=${ym}&property_id=${propertyId}`;
  $('#elec-ym').innerHTML = data.periods.map(value => `<option value="${value}" ${value === ym ? 'selected' : ''}>${meterPeriodText(value)}${value === data.suggested_ym ? T('｜本期') : ''}</option>`).join('');
  $('#elec-banner').className = `banner ${data.odd_month ? 'warning' : 'info'}`;
  $('#elec-banner').textContent = data.odd_month ? T`${meterPeriodText(ym)}，和手機「抄表」是同一份資料` : T`${Number(ym.slice(5))} 月不是抄表月份，這裡的度數不會收電費；填錯的話，把度數清空就好`;
  $('#elec-own').hidden = !data.own_power_rooms.length;
  $('#elec-own').innerHTML = T`台電帳單（不用抄、不列入公告單，想到再補登度數）：${data.own_power_rooms.map(room => T`<button class="btn small" data-action="power-log" data-id="${room.room_id}">${esc(room.room_name)}｜${esc(PowerLog.last(room))}</button>`).join(' ')}`;
  // 自動帶入的上期度數上鎖（Tab、Enter 會跳過），點一下確認後才能改，大量輸入時才不會不小心蓋掉。
  const cell = (r, name, label) => {
    const lock = name === 'prev' && r.prev_auto, stale = name === 'prev' && r.prev_stale_initial != null;
    const title = lock ? T`${prevSourceText(r.prev_source)}。要改請點一下` : stale ? T`入住已超過一期，合約的起始度數（${r.prev_stale_initial}）沒有自動帶入。請填最近一次已經收過電費的度數` : '';
    return `<td>${lock ? lockButton(r.prev_source) : ''}<input class="inline-number${lock ? ' meter-locked' : stale ? ' meter-need' : ''}" data-meter-field="${name}_reading" type="text" inputmode="decimal" autocomplete="off" value="${r[`${name}_reading`] ?? ''}" data-saved="${r[`${name}_reading`] ?? ''}" placeholder="${stale ? T('請填上期') : label}" title="${esc(title)}"${lock ? ' readonly tabindex="-1"' : ''}></td>`;
  };
  $('#elec-table tbody').innerHTML = data.rows.map((r, i) => `<tr data-room-id="${r.room_id}" data-ym="${ym}" data-rate="${r.rate}"><td>${i + 1}</td><td>${esc(r.property_name)}</td><td><b>${esc(r.room_name)}</b></td>${cell(r, 'prev', T('上期'))}${cell(r, 'curr', T('本期'))}<td class="cell-usage"></td><td>${r.rate}</td><td class="cell-fee"></td><td>${r.charge_electricity ? T('<span class="game-badge orange">收取</span>') : T('<span class="game-badge muted">不收</span>')}</td><td class="cell-state muted-text">${r.curr_reading != null ? T('已儲存') : r.prev_source === 'saved' ? T('上期已儲存，本期還沒填') : '—'}</td></tr>`).join('') || emptyRow(10, T('此房源沒有房間'));
  $$('#elec-table tr[data-room-id]').forEach(showMeterCalc);
  await loadWaterMeters(ym, propertyId);
};
// 水表計費的房間（例如電費自己繳台電的店面）：水表度數在這裡抄。有抄的那一期才算水費，沒抄不收，下次從上次的度數接著算。
const WATER_RATE_WHERE = T('到「房間」頁，這棟房源那一列右邊按「編輯房源」，填「水費單價」');
async function loadWaterMeters(ym, propertyId) {
  const rows = (await api(`/api/meter-entry?ym=${ym}&property_id=${propertyId}`)).rows.filter(r => r.water_mode === 'meter');
  const box = $('#elec-water');
  box.hidden = !rows.length;
  if (!rows.length) { box.innerHTML = ''; return; }
  const noRate = rows.some(r => !(Number(r.water_rate) > 0));
  const cell = (r, name, label) => `<td><input class="inline-number" data-water-field="water_${name}_reading" type="text" inputmode="decimal" autocomplete="off" value="${r[`water_${name}_reading`] ?? ''}" data-saved="${r[`water_${name}_reading`] ?? ''}" placeholder="${label}"></td>`;
  box.innerHTML = T`<div class="panel-head"><div><h2>💧 水表抄表</h2><p class="hint">有去抄的那一期才算水費，列入 ${Number(ym.slice(5))} 月的報帳；沒抄的那一期不收，下次從上次的度數接著算。${noRate ? T`<br><b class="negative">還沒設定水費單價，水費會是 0 元：${WATER_RATE_WHERE}。</b>` : ''}</p></div></div>
    <div class="table-wrap"><table id="water-table"><thead><tr><th>房號</th><th>房客</th><th>上期水表</th><th>本期水表</th><th>用水度數</th><th>單價</th><th>水費</th><th>儲存狀態</th></tr></thead><tbody>
    ${rows.map(r => `<tr data-room-id="${r.room_id}" data-ym="${ym}" data-rate="${Number(r.water_rate) || 0}"><td><b>${esc(r.room_name)}</b></td><td>${esc(r.tenant_name || '')}</td>${cell(r, 'prev', T('上期'))}${cell(r, 'curr', T('有抄再填'))}<td class="cell-usage"></td><td>${Number(r.water_rate) || 0}</td><td class="cell-fee"></td><td class="cell-state muted-text">${r.water_curr_reading == null ? T('這一期沒抄') : T('已儲存')}</td></tr>`).join('')}
    </tbody></table></div>`;
  $$('#water-table tr[data-room-id]').forEach(showMeterCalc);
}
async function saveWaterRow(row) {
  const changed = meterInputs(row).filter(el => el.value.trim() !== el.dataset.saved);
  if (!changed.length) return;
  if (changed.some(el => !Number.isFinite(Number(el.value)))) { showMeterState(row, T('請輸入數字'), 'negative'); return; }
  showMeterState(row, T('儲存中…'));
  try {
    await api('/api/meter-entry', { method: 'POST', body: { ym: row.dataset.ym, entries: [{ room_id: Number(row.dataset.roomId), ...Object.fromEntries(changed.map(el => [el.dataset.waterField, el.value.trim()])) }] } });
    for (const el of changed) el.dataset.saved = el.value.trim();
    const curr = row.querySelector('[data-water-field="water_curr_reading"]').value.trim();
    showMeterState(row, curr === '' ? T('這一期沒抄') : T('✓ 已儲存'), curr === '' ? 'muted-text' : 'positive');
  } catch (error) {
    showMeterState(row, T('沒有存到'), 'negative');
    toast(error.message || T('儲存失敗'), true);
  }
}
$('#elec-water').addEventListener('input', event => { if (event.target.dataset.waterField) showMeterCalc(event.target.closest('tr')); });
$('#elec-water').addEventListener('change', event => {
  if (!event.target.dataset.waterField) return;
  const row = event.target.closest('tr');
  const task = (row.saving || Promise.resolve()).then(() => saveWaterRow(row)).finally(() => meterSaves.delete(task));
  row.saving = task; meterSaves.add(task);
});
$('#elec-water').addEventListener('keydown', event => { if (event.key === 'Enter' && event.target.dataset.waterField) { event.preventDefault(); event.target.blur(); } });
// 打勾的地方：只有點在框上（和框四周一點點）才算。點旁邊的字或空白不會打勾、也不會取消，免得滑鼠不小心點到。
const TICK_MARGIN = 8;
document.addEventListener('click', event => {
  const label = event.target.closest('label');
  if (!label || event.target.matches('input')) return;
  const box = label.control || label.querySelector('input[type=checkbox]');
  if (!box || box.type !== 'checkbox') return;
  const r = box.getBoundingClientRect(), x = event.clientX, y = event.clientY;
  const near = x >= r.left - TICK_MARGIN && x <= r.right + TICK_MARGIN && y >= r.top - TICK_MARGIN && y <= r.bottom + TICK_MARGIN;
  if (!near) event.preventDefault();
}, true);
// 頂端列會隨視窗寬度換行變高：量出它和房間清單標題列的高度，讓標題列、房源列能固定在它下面。
const stickyMeasure = new ResizeObserver(() => {
  const set = (name, el) => { if (el.offsetHeight) document.documentElement.style.setProperty(name, `${el.offsetHeight}px`); };
  set('--topbar-h', $('.topbar')); set('--room-head-h', $('#room-table thead'));
});
stickyMeasure.observe($('.topbar')); stickyMeasure.observe($('#room-table thead'));
const PREV_SOURCE = { lease_initial: T('合約的起始電表度數'), previous_reading: T('上一期的本期度數'), move_out: T('前一位房客退租當天的度數'), power_log: T('最近一次台電帳單的度數') };
const prevSourceText = source => (PREV_SOURCE[source] ? T`自動帶入：${PREV_SOURCE[source]}` : T('自動帶入'));
// 上鎖格子前面的鎖頭：點它（或點那個數字）會跳出說明，並問要不要解鎖。
const lockButton = source => T`<button type="button" class="lock-btn" tabindex="-1" data-why="${esc(PREV_SOURCE[source] || '')}" title="這個上期度數是自動帶入的，已上鎖。點一下看說明">🔒</button>`;
// 點了上鎖的上期度數：說明為什麼上鎖，確認後解鎖。回傳有沒有解開。
function unlockPrev(input, roomName) {
  if (!input.readOnly) return true;
  const lock = input.parentElement.querySelector('.lock-btn'), why = lock?.dataset.why;
  if (!confirm(T`🔒 ${roomName} 的上期度數 ${input.value} 是系統自動帶入的${why ? T`（${why}）` : ''}。\n\n上鎖是為了避免連續輸入時不小心改到；不用改的話，直接填本期度數就好。\n\n要解鎖自己改嗎？`)) { input.blur(); return false; }
  if (lock) lock.remove();
  input.readOnly = false; input.removeAttribute('tabindex'); input.classList.remove('meter-locked', 'auto');
  input.focus(); input.select();
  return true;
}
// 電費抄表：打字當下就在畫面上算好，離開格子（或按 Enter）自動存那一間，不重畫整張表，才不會打斷輸入。
const meterSaves = new Set();
const meterInputs = row => [...row.querySelectorAll('[data-meter-field], [data-water-field]')];
function showMeterCalc(row) {
  const [prev, curr] = meterInputs(row).map(el => (el.value.trim() === '' ? NaN : Number(el.value)));
  const usage = Math.round((curr - prev) * 100) / 100, known = Number.isFinite(usage);
  row.querySelector('.cell-usage').textContent = known ? usage : '—';
  row.querySelector('.cell-usage').classList.toggle('negative', usage < 0);
  row.querySelector('.cell-fee').textContent = known && usage >= 0 ? money(Math.round(usage * Number(row.dataset.rate) * 100) / 100) : '—';
}
function showMeterState(row, text, tone = 'muted-text') { const el = row.querySelector('.cell-state'); el.textContent = text; el.className = `cell-state ${tone}`; }
async function saveMeterRow(row) {
  const changed = meterInputs(row).filter(el => el.value.trim() !== el.dataset.saved);
  if (!changed.length) return;
  if (changed.some(el => !Number.isFinite(Number(el.value)))) { showMeterState(row, T('請輸入數字'), 'negative'); return; }
  const sent = Object.fromEntries(changed.map(el => [el.dataset.meterField, el.value.trim()]));
  showMeterState(row, T('儲存中…'));
  try {
    const { saved: [saved] } = await api('/api/meter-entry', { method: 'POST', body: { ym: row.dataset.ym, entries: [{ room_id: Number(row.dataset.roomId), ...sent }] } });
    for (const el of meterInputs(row)) {
      const name = el.dataset.meterField, before = el.dataset.saved;
      el.dataset.saved = saved[name] ?? '';
      // 存檔途中又改過的格子不要蓋掉。
      if (el.value.trim() === (sent[name] ?? before)) el.value = el.dataset.saved;
    }
    showMeterCalc(row);
    // 只填了上期、本期還沒填：說「上期已儲存」；把原本的本期度數刪掉才是「已清空」。
    const state = saved.curr_reading != null ? T('✓ 已儲存') : sent.curr_reading === '' || saved.prev_reading == null ? T('已清空') : T('✓ 上期已儲存，本期還沒填');
    showMeterState(row, state, 'positive');
    upRefreshNotificationsLater();
  } catch (error) {
    showMeterState(row, T('沒有存到'), 'negative');
    toast(error.message || T('儲存失敗'), true);
  }
}
$('#elec-table').addEventListener('input', event => { if (event.target.dataset.meterField) showMeterCalc(event.target.closest('tr')); });
$('#elec-table').addEventListener('change', event => {
  if (!event.target.dataset.meterField) return;
  const row = event.target.closest('tr');
  // 同一間一次只存一筆，後改的排在後面。
  const task = (row.saving || Promise.resolve()).then(() => saveMeterRow(row)).finally(() => meterSaves.delete(task));
  row.saving = task; meterSaves.add(task);
});
$('#elec-table').addEventListener('click', event => { if (event.target.matches('.meter-locked, .lock-btn')) unlockPrev(event.target.parentElement.querySelector('input'), event.target.closest('tr').children[2].textContent); });
$('#elec-table').addEventListener('keydown', event => {
  const name = event.target.dataset.meterField;
  if (event.key !== 'Enter' || !name) return;
  event.preventDefault();
  const inputs = $$(`#elec-table [data-meter-field="${name}"]`).filter(el => !el.readOnly || el === event.target), next = inputs[inputs.indexOf(event.target) + 1];
  if (next) { next.focus(); next.select(); } else event.target.blur();
});

let electricityImportBatchId = null;
function setElectricityImportWarning(month) { $('#elec-import-even-warning').hidden = !month || month % 2 === 1; }
function updateElectricityImportWarning() { setElectricityImportWarning(num('elec-import-billing-month')); }
const IMPORT_STATUS_TONES = { amount_mismatch: 'orange', usage_mismatch: 'orange', duplicate_update: 'purple' };
function importPreviewStatus(row) {
  const tone = row.importable ? IMPORT_STATUS_TONES[row.status] : 'red';
  return tone ? `<span class="game-badge ${tone}">${esc(T.server(row.statusLabel))}</span>` : T('<span class="game-badge green">可匯入</span>');
}
const IMPORT_SHEET_STATUS = { imported: [T('已匯入'), 'purple'], recommended: [T('本次建議匯入'), 'gold'], available: [T('未匯入'), 'green'], unrecognized: [T('無法解析'), 'red'] };
function importYmRange(start, end) { return start && end ? T`${start}～${end}` : '—'; }
function updateImportCommitLabel() {
  $('#elec-import-commit').textContent = { overwrite: T('✅ 確認覆蓋匯入'), cancel: T('取消此批次') }[val('elec-import-duplicate-action')] || T('✅ 確認匯入（略過重複）');
}
function renderElectricityImportSheets(data) {
  const sheets = data.sheets || [];
  if (sheets.length) $('.import-sheets-panel').open = true;   // 讀到工作表就自動展開，不用自己再點
  const recognized = sheets.filter(sheet => sheet.recognized);
  const imported = recognized.filter(sheet => sheet.alreadyImported).length;
  $('#elec-import-sheets-meta').innerHTML = chipsHtml([
    [T('可識別工作表'), recognized.length, 'blue'], [T('已匯入工作表'), imported, 'purple'], [T('未匯入工作表'), recognized.length - imported, 'green'],
    [T('本次建議'), data.selectedSheet?.sheetName || (data.noNewSheet ? T('沒有新的工作表') : data.needsManualSheet ? T('請手動選擇') : '—'), 'gold'],
  ]);
  $('#elec-import-sheets-table tbody').innerHTML = sheets.map(sheet => `<tr><td><b>${esc(sheet.sheetName)}</b>${sheet.sheetTitle && sheet.sheetTitle !== sheet.sheetName ? `<small class="muted-text">${esc(sheet.sheetTitle)}</small>` : ''}</td><td>${importYmRange(sheet.periodStartYm, sheet.periodEndYm)}</td><td>${esc(sheet.billingYm || '—')}</td><td>${sheet.rowCount || 0}</td><td><span class="game-badge ${IMPORT_SHEET_STATUS[sheet.status][1]}">${IMPORT_SHEET_STATUS[sheet.status][0]}</span>${sheet.reason ? `<small class="muted-text">${esc(T.server(sheet.reason))}</small>` : ''}</td><td>${sheet.recognized ? T`<button class="btn tiny" data-action="select-import-sheet" data-sheet="${esc(sheet.sheetName)}">選擇</button>` : '—'}</td></tr>`).join('') || emptyRow(6, T('尚未讀取 XLSX 工作表'));
  const picker = $('#elec-import-sheet');
  const current = picker.value;
  picker.innerHTML = T`<option value="">請選擇工作表</option>${recognized.map(sheet => `<option value="${esc(sheet.sheetName)}">${esc(sheet.sheetName)} · ${esc(sheet.billingYm || '—')} · ${sheet.alreadyImported ? T('已匯入') : T('未匯入')}</option>`).join('')}`;
  if ([...picker.options].some(option => option.value === current)) picker.value = current;
  picker.disabled = val('elec-import-mode') !== 'manual';
}
function renderElectricityImportPreview(data) {
  electricityImportBatchId = data.batchId || null;
  renderElectricityImportSheets(data);
  const selected = data.selectedSheet || {};
  const s = data.summary || {};
  const duplicateMessage = data.duplicate ? T`工作表「${data.duplicate.sheetName || selected.sheetName || '—'}」已匯入過（批次 #${data.duplicate.id}），請選擇重複處理方式。` : '';
  const noNewMessage = data.noNewSheet ? T('此 XLSX 檔案目前沒有新的未匯入工作表。') : data.needsManualSheet ? T('請從工作表下拉選單選擇要預覽的工作表，再按一次產生預覽。') : '';
  $('#elec-import-workbook-meta').textContent = duplicateMessage || noNewMessage || (selected.sheetName ? T`已選 ${selected.sheetName} · ${selected.billingYm || '—'}` : T('已讀取工作表清單'));
  $('#elec-import-file-name').textContent = data.filename ? `${data.filename}${selected.sheetName ? ` · ${selected.sheetName}` : ''}${data.periodStartYm ? T` · ${data.periodStartYm}～${data.periodEndYm} → ${data.billingYm}` : ''}` : '';
  setElectricityImportWarning(Number(String(data.billingYm || selected.billingYm || '').slice(5)));
  $('#elec-import-summary').innerHTML = chipsHtml([
    [T('預覽批次'), data.batchId ? `#${data.batchId}` : '—', 'purple'], [T('資料列'), s.totalRows || 0, 'blue'], [T('可匯入'), s.validRows || 0, 'green'],
    [T('新增'), s.insertRows || 0, 'gold'], [T('更新'), s.updateRows || 0, 'purple'], [T('警告'), s.warningCount || 0, 'orange'], [T('錯誤'), s.invalidRows || 0, 'red'],
  ]);
  $('#elec-import-table tbody').innerHTML = (data.rows || []).map(row => `<tr class="${row.importable ? '' : 'import-invalid'}"><td>${row.rowNumber}</td><td>${esc(row.propertyName)}</td><td><b>${esc(row.roomNumber || '—')}</b></td><td>${row.roomMatched ? T('<span class="positive">✓ 存在</span>') : T('<span class="negative">✕ 不存在</span>')}</td><td>${row.previousReading ?? '—'}</td><td>${row.currentReading ?? '—'}</td><td>${row.usageKwh ?? '—'}${row.sourceUsage !== null && row.sourceUsage !== undefined && row.sourceUsage !== row.usageKwh ? T`<small class="muted-text">原始 ${row.sourceUsage}</small>` : ''}</td><td>${row.unitPrice}</td><td class="money-cell">${row.computedAmount === null ? '—' : money(row.computedAmount)}</td><td>${row.sourceAmount === null || row.sourceAmount === undefined ? '—' : money(row.sourceAmount)}</td><td class="${row.diff ? 'negative' : ''}">${row.diff === null ? '—' : signedMoney(row.diff)}</td><td class="ellipsis" title="${esc((row.errors || []).map(T.server).join(T('；')))}">${esc(row.note || row.errors?.map(T.server).join(T('；')) || '—')}</td><td>${importPreviewStatus(row)}${row.duplicate ? T('<small class="muted-text">已有同房號收款月份資料</small>') : ''}</td></tr>`).join('') || emptyRow(13, noNewMessage || T('沒有可預覽資料'));
  $('#elec-import-preview-wrap').hidden = !data.batchId;
  $('#elec-import-commit').disabled = !data.batchId || !s.validRows || Boolean(data.noNewSheet || data.needsManualSheet);
  if (!data.duplicate) $('#elec-import-duplicate-action').value = 'skip';
  updateImportCommitLabel();
}
const IMPORT_BATCH_STATUS = { committed: [T('已完成'), 'green'], cancelled: [T('已取消'), 'red'] };
async function loadElectricityImportHistory() {
  const propertyId = val('elec-prop');
  const rows = propertyId ? await api(`/api/electricity/import/batches?property_id=${propertyId}`) : [];
  $('#elec-import-history-table tbody').innerHTML = rows.map(batch => {
    const [status, tone] = IMPORT_BATCH_STATUS[batch.status] || [T('預覽中'), 'orange'];
    return T`<tr><td title="${esc(batch.source_file_name)}">${esc(batch.source_file_name || '—')}</td><td><b>${esc(batch.sheet_name || '—')}</b></td><td>${importYmRange(batch.periodStartYm, batch.periodEndYm)}</td><td>${esc(batch.billingYm || '—')}</td><td>${batch.imported_count ?? batch.imported_rows ?? 0}</td><td>${batch.warning_count || 0}／${batch.error_count || batch.invalid_rows || 0}</td><td>${esc(batch.committed_at || batch.created_at || '—')}</td><td><span class="game-badge ${tone}">${status}</span></td><td class="table-actions"><button class="btn tiny" data-action="view-import-batch" data-id="${batch.id}">查看明細</button><button class="btn tiny primary" data-action="reimport-batch" data-id="${batch.id}">重新匯入</button></td></tr>`;
  }).join('') || emptyRow(9, T('尚無匯入歷史'));
}
async function viewElectricityImportBatch(id) {
  const { batch, rows } = await api(`/api/electricity/import/batches/${id}`);
  const importable = rows.filter(row => row.importable).length;
  const facts = [[T('檔案'), batch.source_file_name || batch.filename], [T('工作表'), batch.sheet_name], [T('抄表期間'), importYmRange(batch.periodStartYm, batch.periodEndYm)], [T('收款月份'), batch.billingYm]];
  const chips = [[T('資料列'), rows.length, 'blue'], [T('可匯入'), importable, 'green'], [T('錯誤'), rows.length - importable, 'red'], [T('警告'), batch.warning_count || 0, 'orange']];
  openModal(T`匯入批次 #${batch.id} 明細`, T`<div class="detail-grid">${factsHtml(facts)}</div><div class="chip-row">${chipsHtml(chips)}</div><div class="table-wrap"><table><thead><tr><th>房號</th><th>上期</th><th>本期</th><th>使用度數</th><th>系統金額</th><th>狀態</th></tr></thead><tbody>${rows.map(row => `<tr><td>${esc(row.roomNumber || '—')}</td><td>${row.previousReading ?? '—'}</td><td>${row.currentReading ?? '—'}</td><td>${row.usageKwh ?? '—'}</td><td>${row.computedAmount == null ? '—' : money(row.computedAmount)}</td><td>${importPreviewStatus(row)}</td></tr>`).join('') || emptyRow(6, T('沒有明細'))}</tbody></table></div>`, () => closeModal(), T('關閉'));
}
async function reimportElectricityBatch(id) {
  if (!confirm(T('要重新產生此匯入批次的預覽嗎？確認匯入時仍可選擇略過或覆蓋重複資料。'))) return;
  const data = await api(`/api/electricity/import/batches/${id}/reimport-preview`, { method: 'POST', body: {} });
  $('#elec-import-mode').value = 'manual';
  renderElectricityImportPreview(data);
  toast(T`已建立重新匯入預覽批次 #${data.batchId}`);
}
function selectElectricityImportSheet(sheetName) {
  $('#elec-import-mode').value = 'manual';
  $('#elec-import-sheet').disabled = false;
  $('#elec-import-sheet').value = sheetName;
  $('#elec-import-workbook-meta').textContent = T`已指定工作表 ${sheetName}，請重新產生預覽`;
}
async function createElectricityImportPreview() {
  const file = $('#elec-import-file').files[0];
  if (!file) throw new Error(T('請先選擇 XLSX 檔案'));
  if (!val('elec-prop')) throw new Error(T('請先選擇房源'));
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
  const mode = val('elec-import-mode');
  const period = name => ymOf(`#elec-import-${name}-year`, `#elec-import-${name}-month`);
  renderElectricityImportPreview(await api('/api/electricity/import/preview', { method: 'POST', body: {
    filename: file.name, file_base64: btoa(binary), property_id: num('elec-prop'), mode, sheet_name: mode === 'manual' ? val('elec-import-sheet') : '',
    period_start_ym: period('start'), period_end_ym: period('end'), billing_ym: period('billing'), unit_price: num('elec-import-rate'), force_in_billing: $('#elec-import-force').checked,
  } }));
}
async function commitElectricityImport() {
  if (!electricityImportBatchId) throw new Error(T('請先產生匯入預覽'));
  const action = val('elec-import-duplicate-action');
  if (!confirm(action === 'overwrite' ? T('此操作會覆蓋同房號、同收款月份的電費資料，確定要匯入嗎？') : action === 'cancel' ? T('確定取消此預覽批次嗎？') : T('確定匯入嗎？重複資料會略過，只有按下確認後才會寫入 SQLite。'))) return;
  const data = await api('/api/electricity/import/commit', { method: 'POST', body: { batch_id: electricityImportBatchId, duplicate_action: action } });
  if (data.cancelled) toast(T('已取消匯入批次'));
  else toast(T`匯入完成：新增 ${data.summary.importedRows} 筆、更新 ${data.summary.updatedRows} 筆、略過 ${data.summary.skippedRows} 筆`);
  electricityImportBatchId = null;
  $('#elec-import-preview-wrap').hidden = true;
  $('#elec-import-commit').disabled = true;
  await pageLoaders.electricity();
}

// Accounts.
const ACCOUNT_CATEGORIES = { income: ['租金', '電費', '租金 + 電費', '簽約押金', '訂金', '其他'], expense: ['退租押金', '修繕', '清潔費', '代墊退還', '其他'] };
// current：系統自動記的項目（例如押金抵欠款）不在清單裡，修改時也要保留原本的項目。
const categoryOptions = (type, current = '') => (current && !ACCOUNT_CATEGORIES[type].includes(current) ? [current, ...ACCOUNT_CATEGORIES[type]] : ACCOUNT_CATEGORIES[type]).map(name => ({ value: name, label: T.server(name) }));
pageLoaders.accounts = async function loadAccounts() {
  const ym = ymOf('#account-year', '#account-month');
  accountCache = await api(`/api/accounts?${new URLSearchParams({ ym, type: val('account-type') })}`);
  const total = type => accountCache.filter(x => x.type === type).reduce((sum, x) => sum + Number(x.amount), 0);
  const income = total('income'), expense = total('expense');
  $('#account-totals').innerHTML = [[T('收入合計'), income, 'green'], [T('支出合計'), expense, 'red'], [T('本月淨額'), income - expense, income >= expense ? 'blue' : 'orange']].map(([label, value, tone]) => `<div class="stat-card ${tone}"><div class="label">${label}</div><div class="value">${money(value)}</div></div>`).join('');
  $('#account-export').href = `/api/export/accounts?ym=${ym}`;
  $('#account-table tbody').innerHTML = accountCache.map((x, i) => {
    const [label, tone, amountClass, sign] = x.type === 'income' ? [T('收入'), 'green', 'positive', '+'] : [T('支出'), 'red', 'negative', '-'];
    return `<tr><td>${i + 1}</td><td>${esc(x.item_date || x.year_month)}</td><td>${esc(x.property_name)}</td><td>${esc(x.room_name)}</td><td>${esc(x.tenant_name || '—')}</td><td><span class="game-badge ${tone}">${label}</span></td><td>${esc(T.server(x.category))}</td><td class="${amountClass}">${sign}${money(x.amount)}</td><td class="ellipsis" title="${esc(accountNote(x))}">${esc(accountNote(x) || '—')}</td><td>${x.source_type === 'billing' ? T('<button class="btn tiny" data-page="billing" title="這筆由帳單自動產生，請到每月報帳修改">每月報帳</button>') : T`<button class="btn tiny" data-action="edit-account" data-id="${x.id}">編輯</button><button class="btn tiny danger" data-action="delete-account" data-id="${x.id}">刪除</button>`}</td></tr>`;
  }).join('') || emptyRow(10, T('目前沒有收支項目'));
};
// 房客繳的租金、電費就是「收款」：自動找出這次該繳的那一期、核對金額，直接記到那張帳單，不另外多記一筆收入。
const BILL_CATEGORIES = ['租金', '租金 + 電費', '電費'];
async function openAccountForm(id, presetRoomId = '') {
  const x = id ? accountCache.find(row => String(row.id) === String(id)) : { year_month: currentYm(), item_date: today(), type: 'income', category: '租金', amount: '', note: '', room_id: presetRoomId };
  if (!x) throw new Error(T('找不到這筆收支，請重新整理'));
  let rent = null; // 收租金時的期間資料；其他項目是 null
  const dateAtOpen = x.item_date || `${x.year_month}-01`; // 以前只記月份的舊資料先帶 1 號
  openModal(id ? T('編輯收支項目') : T('新增收支項目'), field(T('日期 *'), input('f-date', 'date', dateAtOpen)) + await roomField(x.room_id)
    + field(T('類型'), select('f-type', asOptions([['income', T('收入')], ['expense', T('支出')]]), x.type)) + field(T('項目'), select('f-category', categoryOptions(x.type, x.category), x.category))
    + '<div id="f-rent-part" hidden></div>'
    + field(T('金額'), input('f-amount', 'number', x.amount, 'min="0"')) + waiveHtml + field(T('備註'), textarea('f-note', x.note)), async () => {
    const roomId = pickedRoomId(T('請先選擇房號，避免帳目無法歸屬。'));
    if (num('f-amount') <= 0) throw new Error(T('請輸入金額'));
    const p = rent && RentPeriods.find(rent, val('f-period'));
    const date = val('f-date');
    if (!date) throw new Error(T('請選擇日期'));
    const body = { room_id: roomId, type: val('f-type'), category: val('f-category'), amount: num('f-amount'), note: val('f-note') };
    // 收租金：月份跟著計費期間，日期就是收款日。舊資料沒填過日期、這次也沒改，就維持只有月份。
    if (p) Object.assign(body, { year_month: p.ym, tenant_id: p.tenant_id, payment_date: date, waive_rest: waiveOn() });
    else if (id && !x.item_date && date === dateAtOpen) body.year_month = x.year_month;
    else body.item_date = date;
    const result = await saveRecord('/api/accounts', id, body);
    closeModal();
    toast(result?.recorded_as === 'payment' ? T`租金已入帳：${RentPeriods.text(p)} ${paidText(result.billing)}` : id ? T('收支項目已更新') : T('收支項目已新增'));
    await reloadPage('accounts');
    if (!$('#page-overview').hidden) await pageLoaders.overview();
    if (!$('#page-room-detail').hidden) await openRoomDetail(roomDetailId);
    upRefreshNotifications();
  });
  let latest = 0;
  const loadRent = async () => {
    const turn = ++latest, room = roomById(val('f-room')), category = val('f-category');
    const wanted = !id && val('f-type') === 'income' && BILL_CATEGORIES.includes(category) && room;
    const data = wanted ? await api(`/api/rent-periods?room_id=${room.id}`) : null;
    if (turn !== latest || !$('#f-rent-part')) return;
    // 只收電費時，只列出真的有電費的那幾期。
    if (data && category === '電費') { data.periods = data.periods.filter(p => Number(p.electricity_fee) > 0); data.suggested = (data.periods.find(p => p.unpaid > 0) || data.periods[data.periods.length - 1])?.key; }
    rent = data?.periods.length ? data : null;
    $('#f-rent-part').hidden = !rent;
    $('#f-rent-part').innerHTML = rent ? periodHtml(rent, rent.suggested) : '';
    $('#f-waive-row').hidden = true;
    $('#f-amount').oninput = null;
    if (rent) bindPeriod(rent, { amountOf: p => (category === '電費' ? Math.min(p.unpaid, p.electricity_fee) : p.unpaid) });
  };
  $('#f-type').onchange = () => { $('#f-category').innerHTML = categoryOptions(val('f-type')).map(o => `<option value="${o.value}">${o.label}</option>`).join(''); safe(loadRent()); };
  for (const inputId of ['f-room', 'f-category']) $(`#${inputId}`).onchange = () => safe(loadRent());
  await loadRent();
}
async function deleteAccount(id) {
  if (!confirm(T('確定刪除此收支項目？'))) return;
  await api(`/api/accounts/${id}`, { method: 'DELETE' });
  toast(T('收支項目已刪除')); await pageLoaders.accounts();
}

// 工務單：維修、清潔、巡檢、其他都是同一種單，類型在細項裡選。
pageLoaders.orders = async function loadOrders() {
  await preparePropertySelect('#order-prop', true);
  const rows = await api(`/api/work-orders?property_id=${val('order-prop')}&type=${val('order-type')}&status=${val('order-status')}`);
  $('#order-table tbody').innerHTML = rows.map((x, i) => T`<tr><td>${i + 1}</td><td>${esc(x.date)}${x.completed_date ? T`<small class="period-text">完成 ${esc(x.completed_date)}</small>` : ''}</td><td>${esc(x.property_name)}</td><td>${esc(x.room_name)}</td><td>${esc(ORDER_TYPES[x.type] || x.type)}</td><td class="ellipsis" title="${esc(T.known(x.title))}">${esc(T.known(x.title))}</td><td class="ellipsis" title="${esc(T.known(x.note))}">${esc(T.known(x.note) || '—')}</td><td>${Number(x.cost) ? money(x.cost) : '—'}</td><td>${statusHtml({ completed: 'available', processing: 'reserved' }[x.status] || 'lease_expiring', ORDER_STATUS[x.status])}</td><td>${x.is_billable ? T('要') : T('不要')}</td><td><div class="table-actions">${x.status !== 'completed' ? T`<button class="btn tiny primary" data-action="complete-order" data-id="${x.id}">做完了</button>` : ''}<button class="btn tiny" data-action="edit-order" data-id="${x.id}">編輯</button><button class="btn tiny danger" data-action="delete-order" data-id="${x.id}">刪除</button></div></td></tr>`).join('') || emptyRow(11, val('order-status') === 'open' ? T('沒有還沒做完的工務單') : T('沒有工務單'));
};
async function deleteOrder(id) {
  if (!confirm(T('確定刪除這張工務單？'))) return;
  await api(`/api/work-orders/${id}`, { method: 'DELETE' });
  toast(T('工務單已刪除')); await pageLoaders.orders();
}
const orderButton = (room, size) => T`<button class="btn ${size}${room.open_orders ? ' pending' : ''}" data-action="room-orders" data-room-id="${room.id}">工務單${room.open_orders ? T`・${room.open_orders} 張未完成` : ''}</button>`;
// 從房間開：沒有未完成的就直接開新的；有的話先列出來，也可以再開一張。
async function openRoomOrders(roomId) {
  const room = await api(`/api/rooms/${roomId}`);
  const open = room.orders.filter(x => x.status !== 'completed');
  if (!open.length) return openOrder({ roomId });
  openModal(T`${room.property_name} ${room.name}｜工務單`, T`<p class="hint">這間還有 ${open.length} 張沒做完。</p><div class="table-wrap"><table style="min-width:0"><tbody>${open.map(x => T`<tr><td>${esc(x.date)}</td><td>${esc(ORDER_TYPES[x.type] || x.type)}</td><td class="ellipsis" title="${esc(T.known(x.note || x.title))}">${esc(T.known(x.title))}</td><td>${Number(x.cost) ? money(x.cost) : ''}</td><td><div class="table-actions"><button class="btn tiny primary" data-action="complete-order" data-id="${x.id}">做完了</button><button class="btn tiny" data-action="edit-order" data-id="${x.id}">編輯</button></div></td></tr>`).join('')}</tbody></table></div>`,
    () => openOrder({ roomId }), T('＋ 再開一張'));
}
// id：改某一張；roomId：幫這間開新的；都沒有就先選房間。done：按「做完了」，先跳出來補細項再結案。
async function openOrder({ id, roomId, done = false } = {}) {
  const old = id ? await api(`/api/work-orders/${id}`) : null;
  const room = !old && roomId ? await api(`/api/rooms/${roomId}`) : null;
  const x = old || { type: 'repair', title: '', cost: '', status: 'pending', is_billable: true, note: '', date: today() };
  const status = done ? 'completed' : x.status;
  const place = room ? T`${room.property_name} ${room.name}｜` : old ? T`${old.property_name} ${old.room_name}｜` : '';
  openModal(`${place}${done ? T('做完了') : T('工務單')}`, (done ? T('<p class="hint">知道的就補上，不知道可以空白，按「完成」就結案。之後想改，按「編輯」。</p>') : '') + formGridWide(
    place ? '' : await roomField(),
    field(T('類型'), select('f-type', asOptions(Object.entries(ORDER_TYPES)), x.type)),
    field(T('要做什麼'), input('f-title', 'text', x.title, T('placeholder="例如：冷氣不冷、退租後清潔"'))),
    field(T('日期'), input('f-date', 'date', x.date || '')),
    field(T('費用'), input('f-cost', 'number', x.cost || '', 'min="0"'), done ? '' : T('還不知道可以空白')),
    field(T('記到支出'), select('f-billable', asOptions([['1', T('要')], ['0', T('不要')]]), x.is_billable ? '1' : '0')),
    field(T('狀態'), select('f-status', asOptions(Object.entries(ORDER_STATUS)), status)),
    `<div id="f-done-row"${status === 'completed' ? '' : ' hidden'}>${field(T('完成日期'), input('f-done', 'date', x.completed_date || (x.status === 'completed' && x.date) || today()), T('費用記在這個月'))}</div>`,
    field(T('備註'), textarea('f-note', x.note, T('placeholder="例如：師傅、材料、處理情形"'))),
  ), async () => {
    const body = { room_id: room?.id || old?.room_id || pickedRoomId(), type: val('f-type'), title: val('f-title'), note: val('f-note'), cost: num('f-cost'), status: val('f-status'), date: val('f-date'), completed_date: val('f-done'), is_billable: num('f-billable') };
    await saveRecord('/api/work-orders', old?.id, body);
    closeModal(); toast(body.status === 'completed' ? T('工務單已完成') : T('工務單已儲存'));
    await reloadPage($('#page-orders').hidden ? 'rooms' : 'orders');
  }, done ? T('完成') : T('儲存'));
  $('#f-status').onchange = event => { $('#f-done-row').hidden = event.target.value !== 'completed'; };
}

// Move-out.
pageLoaders.moveouts = async function loadMoveouts() {
  const rows = await api('/api/move-outs');
  $('#moveout-table tbody').innerHTML = rows.map((x, i) => {
    const charges = MoveOutForm.CHARGES.reduce((sum, [key]) => sum + Number(x[key]), Number(x.other_deduction)) + x.items.filter(item => item.type !== 'give').reduce((sum, item) => sum + item.amount, 0);
    const actions = x.settlement_status === 'draft' ? T`<button class="btn tiny primary" data-action="edit-moveout" data-id="${x.id}">繼續結算</button>` : '';
    const detail = MoveOutForm.describe(x);
    return `<tr><td>${i + 1}</td><td>${esc(x.move_out_date)}</td><td>${esc(x.property_name)}</td><td>${esc(x.room_name)}</td><td><button class="link-button" data-action="tenant-detail" data-id="${x.tenant_id}">${esc(x.tenant_name)}</button></td><td>${money(x.deposit_amount)}</td><td class="negative">-${money(charges)}${detail ? `<small class="period-text">${esc(detail)}</small>` : ''}</td><td class="${x.balance_amount < 0 ? 'negative' : 'positive'}">${x.balance_amount < 0 ? T`−${money(-x.balance_amount)}<small class="period-text">向房客收</small>` : T`${money(x.refund_amount)}<small class="period-text">房客實收</small>`}</td><td>${statusHtml(x.settlement_status, x.settlement_status === 'settled' ? T('已結算') : T('待結算'))}</td><td>${actions}</td></tr>`;
  }).join('') || emptyRow(10, T('尚無退租紀錄'));
};
// 表單外觀：move-out.js、rent-periods.js 的共用欄位用電腦版的樣式畫。
const formUi = {
  payPage: T('每月報帳'), field, date: (id, value) => input(id, 'date', value), number: (id, value) => input(id, 'number', value, 'min="0" step="any"'),
  section: (title, hint) => `<div class="form-section">${title}<small>${hint}</small></div>`, info: id => `<div id="${id}" class="bill-info form-wide"></div>`,
  check: (id, label, hint) => `<div class="form-row checkbox-row"><label><input id="${id}" type="checkbox"> ${label}</label>${hint}</div>`,
};
// 台電帳單度數：只做紀錄，可以一次補登多期（欄位與算法在 power-log.js）。
async function openPowerLog(roomId) {
  const info = await api(`/api/rooms/${roomId}/power-logs`);
  let form;
  openModal(T`台電帳單度數｜${info.property_name} ${info.room_name}`, PowerLog.html(info), async () => {
    await api(`/api/rooms/${roomId}/power-logs`, { method: 'PUT', body: form.body() });
    closeModal(); toast(T('台電帳單度數已儲存'));
    if (!$('#page-electricity').hidden) await pageLoaders.electricity();
  });
  form = PowerLog.bind(info);
}
// 退租結算：從房間那一列打開，填完按「完成退租」一次做完（欄位與算法在 move-out.js）。
// id 是填到一半的舊結算（退租紀錄頁的「繼續結算」）；平常只給 roomId。
async function openMoveoutForm(id, presetLeaseId = null, roomId = null) {
  const targetRoomId = roomId || (id ? (await api(`/api/move-outs/${id}`)).room_id : null);
  if (!targetRoomId) throw new Error(T('請到「房間」按那一間的「退租結算」'));
  const load = date => api(`/api/rooms/${targetRoomId}/move-out-preview${date ? `?date=${date}` : ''}`);
  const info = await load();
  let form;
  openModal(T('退租結算'), formGridWide(
    T`<div class="form-section">${esc(info.property_name)} ${esc(info.room_name)}｜${esc(info.tenant_name)}<small>租約 ${esc(info.start_date)} ～ ${esc(info.end_date)}</small></div>`,
    MoveOutForm.html(info, formUi),
  ), async () => {
    const body = form.body();
    if (!confirm(T`確定完成退租？\n\n${form.summary()}\n\n完成後租約結束，房間變成待整理，房客移到歷史資料。這個動作不能復原。`)) return;
    await saveRecord('/api/move-outs', info.draft?.id, body);
    closeModal(); toast(T('退租完成，房客已移到「房客」的歷史資料'));
    if (!$('#page-moveouts').hidden) await pageLoaders.moveouts(); else if (!$('#page-room-detail').hidden) await reloadPage('rooms'); else refreshManagementLists();
    upRefreshNotifications();
  }, T('完成退租'));
  form = MoveOutForm.bind(info, load);
}
// 房間詳情的報帳紀錄：勾「跳過」那一期就不算未繳，取消打勾就恢復計算。
async function toggleSkip(billingId, skipped) {
  try { await api(`/api/billing/${billingId}`, { method: 'PUT', body: { skipped } }); toast(skipped ? T('這一期已跳過，不算未繳') : T('這一期恢復計算')); }
  finally { await openRoomDetail(roomDetailId); upRefreshNotifications(); }
}

// Reports.
async function loadReport() {
  const params = new URLSearchParams({ type: val('report-type'), ym: ymOf('#report-year', '#report-month') });
  if (val('report-prop')) params.set('property_id', val('report-prop'));
  const data = await api(`/api/reports?${params}`);
  $('#report-export').href = `/api/export/report?${params}`;
  $('#report-meta').innerHTML = T`<span class="filter-chip purple">${data.columns.length} 欄</span><span class="filter-chip blue">${data.rows.length} 筆</span><span class="filter-chip">${esc(data.ym)}</span>`;
  $('#report-table thead').innerHTML = `<tr>${data.columns.map(T.server).map(x => `<th title="${esc(x)}">${esc(x)}</th>`).join('')}</tr>`;
  $('#report-table tbody').innerHTML = data.rows.map(row => `<tr>${row.map(T.server).map(value => `<td class="ellipsis" title="${esc(value)}">${esc(value)}</td>`).join('')}</tr>`).join('') || emptyRow(data.columns.length, T('此篩選沒有資料'));
}
pageLoaders.reports = async function loadReportsPage() { await preparePropertySelect('#report-prop', true); await loadReport(); };

// Filters and initial setup.
const reload = name => () => safe(pageLoaders[name]());
for (const [id, page] of [['room-prop-filter', 'rooms'], ['room-status-filter', 'rooms'], ['tenant-filter', 'tenants'], ['order-status', 'orders'], ['order-type', 'orders'],
  ['bill-prop', 'billing'], ['bill-status-filter', 'billing'], ['account-type', 'accounts'], ['order-prop', 'orders'], ['elec-prop', 'electricity'], ['elec-ym', 'electricity']]) $(`#${id}`).onchange = reload(page);
for (const [id, page] of [['room-search', 'rooms'], ['tenant-search', 'tenants'], ['bill-search', 'billing']]) $(`#${id}`).oninput = debounced(() => pageLoaders[page]());
$('#report-type').onchange = () => safe(loadReport());
for (const [prefix, page] of [['ov', 'overview'], ['bill', 'billing'], ['account', 'accounts'], ['report', 'reports']]) fillYm(`#${prefix}-year`, `#${prefix}-month`, reload(page));
for (const part of ['start', 'end', 'billing']) fillYm(`#elec-import-${part}-year`, `#elec-import-${part}-month`, updateElectricityImportWarning);
$('#elec-import-preview').onclick = () => safe(createElectricityImportPreview());
$('#elec-import-commit').onclick = () => safe(commitElectricityImport());
$('#elec-import-mode').onchange = () => { $('#elec-import-sheet').disabled = $('#elec-import-mode').value !== 'manual'; updateImportCommitLabel(); };
$('#elec-import-duplicate-action').onchange = updateImportCommitLabel;
$('#elec-import-history-refresh').onclick = event => { event.preventDefault(); safe(loadElectricityImportHistory()); };   // 按鈕在標題列上，不要順便把區塊折起來
const initialPage = { '/settings': 'settings', '/rooms': 'rooms' }[location.pathname] || 'overview';
// 等 app-upgrade.js 也載入後再顯示第一頁，確保用到的是新版的頁面載入函式。
document.addEventListener('DOMContentLoaded', () => showPage(initialPage));
