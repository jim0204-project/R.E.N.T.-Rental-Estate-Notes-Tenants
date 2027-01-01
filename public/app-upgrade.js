// 2026-12 升級（電腦版）：對帳頁直接抄表、快速抄表視窗、房間合約欄位、批次房號、通知、Telegram、備份。
// 在 app.js 之後載入，共用那邊的小工具（$、api、field、val、num…）。其他頁面（房客、租約、電費、收支、工務單…）在 app.js。
'use strict';

const upNum = value => (value === null || value === undefined || value === '' ? '' : String(Number(value)));
const upShiftYm = (ym, delta) => { const [y, m] = ym.split('-').map(Number); const i = y * 12 + m - 1 + delta; return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`; };
const upAddYear = date => { const d = new Date(`${date}T00:00:00`); d.setFullYear(d.getFullYear() + 1); d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const upLocal = { get: key => { try { return localStorage.getItem(key); } catch (_) { return null; } }, set: (key, value) => { try { localStorage.setItem(key, value); } catch (_) {} } };

const PAYMENT_TONES = { 已繳清: 'green', 溢繳: 'purple', 短繳: 'orange', 免繳: 'muted', 已跳過: 'muted' };
function paymentHtml(status) { return `<span class="game-badge ${PAYMENT_TONES[status] || 'red'}">${esc(T.server(status || '未繳'))}</span>`; }

// ---------------------------------------------------------------------------
// 對帳（每月報帳）：電表度數直接在這一頁輸入，電費 =（本期 − 上期）× 單價
// ---------------------------------------------------------------------------
let billFocusAfterLoad = null;
pageLoaders.billing = async function loadBilling() {
  await preparePropertySelect('#bill-prop', false);
  const propertyId = $('#bill-prop').value;
  if (!propertyId) { $('#bill-table tbody').innerHTML = emptyRow(17, T('請先建立房源與房間')); return; }
  const ym = ymOf('#bill-year', '#bill-month');
  const params = new URLSearchParams({ ym, property_id: propertyId });
  if ($('#bill-status-filter').value) params.set('payment_status', $('#bill-status-filter').value);
  if ($('#bill-search').value.trim()) params.set('q', $('#bill-search').value.trim());
  const hideVacant = $('#bill-hide-vacant').checked;
  if (hideVacant) params.set('occupied', '1');
  $('#bill-export').href = `/api/export/billing?ym=${ym}&property_id=${propertyId}`;
  const data = await api(`/api/billing?${params}`);
  billingCache = data.rows;
  const total = key => money(data.rows.reduce((sum, x) => sum + Number(x[key]), 0));
  const periodText = T`${Number(upShiftYm(ym, -2).slice(5))}–${Number(upShiftYm(ym, -1).slice(5))} 月`;
  const missing = data.odd_month ? data.rows.filter(x => x.meter_here && x.curr_reading == null).length : 0;
  $('#bill-elec-banner').className = `banner ${data.odd_month ? 'warning' : 'info'}`;
  $('#bill-elec-banner').innerHTML = data.odd_month
    ? T`⚡ ${ym} 奇數月：本月收 <b>${periodText}</b> 的電費。${missing ? T`還有 <b>${missing}</b> 間尚未輸入本期度數。` : hideVacant ? T('出租中的房間都已抄表。') : T('所有房間都已抄表。')}`
    : T`💧 ${ym} 偶數月：本月只收租金${data.rows.some(x => Number(x.water_fee) > 0) ? T('與固定水費') : ''}，電費下個月收（本月底抄表）。`;
  $('#bill-totals').innerHTML = chipsHtml([[T('應收'), total('due_amount'), 'gold'], [T('實收'), total('paid_amount'), 'green'], [T('未收'), total('unpaid_amount'), 'red'], [T('溢繳'), total('overpaid_amount'), 'purple']]);
  const meterCells = b => {
    // power_skipped：電費自己繳台電（只抄水表）的房間，這裡不能填電表度數。
    if (!b.meter_here || b.power_skipped || (!data.odd_month && !b.force_in_billing && b.curr_reading == null)) return '<td class="num muted-text">—</td><td class="num muted-text">—</td><td class="num">—</td><td class="num">—</td>';
    const prev = b.prev_reading ?? b.prev_suggested;
    const auto = b.prev_reading == null && b.prev_suggested != null, lock = Boolean(b.prev_auto);
    const title = lock ? T`${prevSourceText(b.prev_source)}。要改請點一下` : b.prev_stale_initial != null ? T`入住已超過一期，合約的起始度數（${b.prev_stale_initial}）沒有自動帶入。請填最近一次已經收過電費的度數` : b.prev_source === 'none' ? T('第一次抄表，請輸入上期度數') : '';
    return T`<td class="num">${lock ? lockButton(b.prev_source) : ''}<input class="meter-prev ${lock ? 'auto meter-locked' : ''}" data-field="prev_reading" type="number" min="0" step="any" value="${upNum(prev)}" title="${esc(title)}" placeholder="${b.prev_stale_initial != null ? T('請填') : ''}" data-auto="${auto ? 1 : 0}" data-room="${esc(b.room_name)}"${lock ? ' readonly tabindex="-1"' : ''}></td>
      <td class="num"><input class="meter-curr ${b.curr_reading == null ? 'need' : ''}" data-field="curr_reading" type="number" min="0" step="any" value="${upNum(b.curr_reading)}" placeholder="輸入度數"></td>
      <td class="num">${b.usage == null ? '—' : upNum(b.usage)}</td><td class="num">${b.charge_electricity && b.electricity_fee != null ? money(b.electricity_fee) : '—'}</td>`;
  };
  $('#bill-table tbody').innerHTML = data.rows.map((b, i) => T`<tr data-billing-id="${b.id}" class="${b.occupied ? '' : 'vacant-row'}"><td>${i + 1}</td><td><button class="link-button" data-action="room-detail" data-id="${b.room_id}">${esc(b.room_name)}</button></td><td title="${esc(b.tenant_name || '')}">${esc(b.tenant_name || (b.occupied ? '—' : T('空房')))}${b.shared_month ? T(' <small class="muted-text">（本月交接）</small>') : ''}${b.period_start ? `<small class="period-text">${RentPeriods.text(b)}</small>` : ''}</td>
    <td><input class="inline-number" data-field="rent" type="number" min="0" value="${b.rent}" title="${b.rent_manual ? T('已手動調整（清空可恢復跟隨合約）') : T('跟隨合約租金')}"></td>
    ${meterCells(b)}
    <td class="num">${Number(b.water_fee) > 0 ? money(b.water_fee) : '—'}</td>
    <td><input class="inline-number ${b.adjustment ? 'adjusted' : ''}" data-field="adjustment" type="number" value="${b.adjustment || ''}" placeholder="0" title="答應少收填負數，例如 -2000；加收填正數"></td>
    <td class="money-cell">${money(b.due_amount)}</td><td class="money-cell">${money(b.paid_amount)} ${b.payment_count ? T`<button class="link-button small-link" data-up="bill-payments" data-id="${b.id}" title="看收款紀錄，可修改金額、日期、計費期間">${b.payment_count} 筆</button>` : T('<small class="muted-text">0 筆</small>')}</td>
    <td class="${b.unpaid_amount ? 'negative' : b.overpaid_amount ? 'positive' : ''}">${b.unpaid_amount ? `-${money(b.unpaid_amount)}` : b.overpaid_amount ? `+${money(b.overpaid_amount)}` : '$0'}${b.unpaid_amount > 0 && b.paid_amount > 0 ? T`<br><button class="btn tiny" data-up="waive-rest" data-id="${b.id}" title="答應房客少收，這個月就算繳清">少收的算減免</button>` : ''}</td>
    <td>${paymentHtml(b.payment_status)}</td><td><input data-field="paid_date" type="date" value="${esc(b.paid_date)}"></td><td><input data-field="note" value="${esc(b.note)}" title="${esc(b.note)}"></td>
    <td><button class="btn tiny primary" data-action="open-payment" data-id="${b.id}">＋收款</button></td></tr>`).join('') || emptyRow(17, hideVacant ? T('沒有出租中的房間（可取消「隱藏空房」）') : T('無符合條件的報帳資料'));
  $$('#bill-table [data-field]').forEach(el => { el.onchange = () => safe(updateBillingField(el)); });
  $$('#bill-table :is(.meter-locked, .lock-btn)').forEach(el => { el.onclick = () => { const input = el.parentElement.querySelector('input'); unlockPrev(input, input.dataset.room); }; });
  $$('#bill-table input.meter-curr').forEach(el => {
    el.onkeydown = event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const inputs = $$('#bill-table input.meter-curr');
      const next = inputs[inputs.indexOf(el) + 1];
      billFocusAfterLoad = next ? next.closest('tr').dataset.billingId : null;
      el.blur();
      if (billFocusAfterLoad && el.value === el.defaultValue) { next.focus(); next.select(); billFocusAfterLoad = null; }
    };
  });
  if (billFocusAfterLoad) {
    const target = $(`#bill-table tr[data-billing-id="${billFocusAfterLoad}"] input.meter-curr`);
    billFocusAfterLoad = null;
    if (target) { target.focus(); target.select(); }
  }
};
async function updateBillingField(element) {
  const row = element.closest('tr');
  const fieldName = element.dataset.field;
  let body;
  if (fieldName === 'rent') body = element.value === '' ? { rent_auto: true } : { rent: Number(element.value) };
  else if (fieldName === 'curr_reading') {
    // 上期度數若是自動帶入、還沒存過，跟著本期一起存，之後就固定下來。
    const prev = row.querySelector('[data-field="prev_reading"]');
    body = { curr_reading: element.value };
    if (prev && prev.dataset.auto === '1' && prev.value !== '') body.prev_reading = prev.value;
  } else body = { [fieldName]: element.value };
  try {
    const result = await api(`/api/billing/${row.dataset.billingId}`, { method: 'PUT', body });
    if (fieldName === 'curr_reading' && result.usage != null) toast(T`用電 ${upNum(result.usage)} 度，電費 ${money(Math.round(result.usage * result.rate * 100) / 100)}`);
    else if (fieldName === 'curr_reading' && element.value !== '') toast(T('已儲存，但缺上期度數，請補上'), true);
    else toast(T('報帳已更新'));
  } finally { await pageLoaders.billing(); upRefreshNotificationsLater(); }
}
// 「不足的部分算減免」打勾欄：收款金額比應繳少時才出現。waive.on() 是有沒有勾。
const waiveHtml = '<div class="form-row checkbox-row form-wide" id="f-waive-row" hidden><label><input id="f-waive" type="checkbox"> <span id="f-waive-text"></span></label></div>';
function showWaive(unpaid) {
  const rest = Number(unpaid) - num('f-amount');
  $('#f-waive-row').hidden = !(num('f-amount') > 0 && rest > 0);
  $('#f-waive-text').textContent = T`答應房客少收 ${money(rest)}，這個月就算繳清`;
}
const waiveOn = () => !$('#f-waive-row').hidden && $('#f-waive').checked;
// 收租金共用的「計費期間＋自動核對」：收款、記一筆收支、修改收款都用這一段。
// 期間自動帶下一期，金額自動帶那一期還差多少；補登以前的就改選期間。
const periodHtml = (data, key) => field(T('計費期間'), `<select id="f-period">${RentPeriods.optionsHtml(data, key)}</select>`, T('自動帶入下一期，補登以前的可以改')) + '<div id="f-period-info" class="bill-info"></div>';
function bindPeriod(data, { fill = true, amountOf = p => p.unpaid } = {}) {
  let filled = null;
  const show = () => {
    const p = RentPeriods.find(data, val('f-period')), result = RentPeriods.verdict(data, p, num('f-amount'));
    $('#f-period-info').textContent = result.text;
    $('#f-period-info').className = `bill-info ${result.tone}`;
    if ($('#f-waive-row')) showWaive(p.unpaid);
  };
  const pick = () => {
    if (fill && (val('f-amount') === '' || val('f-amount') === filled)) {
      const amount = amountOf(RentPeriods.find(data, val('f-period')));
      filled = amount > 0 ? String(amount) : '';
      $('#f-amount').value = filled;
    }
    show();
  };
  $('#f-period').onchange = pick; $('#f-amount').oninput = show; pick();
}
const METHOD_OPTIONS = [['cash', T('現金')], ['transfer', T('轉帳')], ['line_pay', 'LINE Pay'], ['other', T('其他')]];
const paymentFields = (payment = {}) => field(T('收款日期'), input('f-date', 'date', payment.payment_date || today())) + field(T('方式'), select('f-method', asOptions(METHOD_OPTIONS), payment.method || 'cash')) + field(T('備註'), input('f-note', 'text', payment.note || ''));
const paidText = b => (b.unpaid_amount > 0 ? T`還差 ${money(b.unpaid_amount)}` : b.overpaid_amount > 0 ? T`溢繳 ${money(b.overpaid_amount)}` : T('已繳清'));
async function openPaymentForm(billingId) {
  const b = billingCache.find(x => String(x.id) === String(billingId));
  if (!b) return toast(T('請先開啟每月報帳頁'), true);
  const data = await api(`/api/rent-periods?room_id=${b.room_id}`);
  const own = RentPeriods.find(data, `${b.ym}|${b.tenant_id}`);
  // 這一列已經繳清，就直接帶到下一期。沒有租約的房間沒有期間可選，照舊記在這張帳單。
  const key = own && own.settled && own.tenant_id === data.tenant_id ? data.suggested : own?.key;
  openModal(T`收款：${b.room_name}${b.tenant_name ? T`｜${b.tenant_name}` : ''}`, (own ? periodHtml(data, key) : '') + field(T('本次收款金額 *'), input('f-amount', 'number', '', 'min="0"')) + waiveHtml + paymentFields(), async () => {
    const amount = num('f-amount');
    if (amount <= 0) throw new Error(T('請輸入收款金額'));
    const body = { amount, payment_date: val('f-date'), method: val('f-method'), note: val('f-note'), waive_rest: waiveOn() };
    const p = own && RentPeriods.find(data, val('f-period'));
    const { billing } = p ? await api('/api/payments', { method: 'POST', body: { ...body, room_id: b.room_id, year_month: p.ym, tenant_id: p.tenant_id } })
      : await api(`/api/billing/${b.id}/payments`, { method: 'POST', body });
    closeModal(); toast(T`收款已入帳${p ? T`：${RentPeriods.text(p)} ${paidText(billing)}` : ''}`); await pageLoaders.billing(); upRefreshNotifications();
  }, T('確認收款'));
  if (own) bindPeriod(data);
}
// 收款紀錄：每月報帳的「幾筆」和房間明細都用這一份，可以改金額、日期、計費期間。
const paymentRows = rows => rows.map(x => T`<tr><td>${esc(RentPeriods.text(x) || x.year_month)}</td><td>${esc(x.tenant_name || '—')}</td><td>${esc(x.payment_date)}</td><td class="money-cell">${money(x.amount)}</td><td>${esc(Object.fromEntries(METHOD_OPTIONS)[x.method] || x.method)}</td><td>${esc(x.note || '—')}</td><td><button class="btn tiny" data-up="edit-payment" data-id="${x.id}">修改</button> <button class="btn tiny danger" data-up="delete-payment" data-id="${x.id}">刪除</button></td></tr>`).join('') || emptyRow(7, T('尚無收款紀錄'));
const paymentTable = rows => T`<div class="table-wrap nested"><table><thead><tr><th>計費期間</th><th>房客</th><th>收款日期</th><th>金額</th><th>方式</th><th>備註</th><th></th></tr></thead><tbody>${paymentRows(rows)}</tbody></table></div>`;
async function openBillPayments(billingId) {
  const b = billingCache.find(x => String(x.id) === String(billingId));
  const rows = (await api(`/api/payments?ym=${b.ym}&room_id=${b.room_id}`)).filter(x => x.billing_id === b.id).map(x => ({ ...x, period_start: b.period_start, period_end: b.period_end }));
  openModal(T`收款紀錄：${b.room_name}${b.tenant_name ? T`｜${b.tenant_name}` : ''}`, paymentTable(rows), () => { closeModal(); }, T('關閉'));
}
async function refreshAfterPayment() {
  if (!$('#page-billing').hidden) await pageLoaders.billing();
  if (!$('#page-room-detail').hidden) await openRoomDetail(roomDetailId);
  upRefreshNotifications();
}
async function editPayment(id) {
  const payment = await api(`/api/payments/${id}`);
  const data = RentPeriods.without(await api(`/api/rent-periods?room_id=${payment.room_id}`), payment);
  const own = RentPeriods.find(data, `${payment.year_month}|${payment.tenant_id}`);
  // 原本的期間查不到（例如沒有租約的舊資料）時，仍可改金額和日期。
  openModal(T`修改收款：${payment.room_name}${payment.tenant_name ? T`｜${payment.tenant_name}` : ''}`, (own ? periodHtml(data, own.key) : '') + field(T('金額 *'), input('f-amount', 'number', payment.amount, 'min="0"')) + paymentFields(payment), async () => {
    if (num('f-amount') <= 0) throw new Error(T('請輸入金額；要取消這筆收款請用「刪除」'));
    const p = own && RentPeriods.find(data, val('f-period'));
    const { billing } = await api(`/api/payments/${id}`, { method: 'PUT', body: { amount: num('f-amount'), payment_date: val('f-date'), method: val('f-method'), note: val('f-note'), ...(p ? { year_month: p.ym, tenant_id: p.tenant_id } : {}) } });
    closeModal(); toast(T`收款已修改${p ? T`：${RentPeriods.text(p)} ${paidText(billing)}` : ''}`); await refreshAfterPayment();
  });
  if (own) bindPeriod(data, { fill: false });
}
async function deletePayment(id) {
  if (!confirm(T('確定刪除這筆收款紀錄？'))) return;
  await api(`/api/payments/${id}`, { method: 'DELETE' });
  closeModal(); toast(T('收款紀錄已刪除')); await refreshAfterPayment();
}
async function waiveBillRest(billingId) {
  const b = billingCache.find(x => String(x.id) === String(billingId));
  if (!b || !confirm(T`${b.room_name}${b.tenant_name ? T`｜${b.tenant_name}` : ''} ${Number(b.ym.slice(5))} 月\n\n少收的 ${money(b.unpaid_amount)} 算減免，這個月就算繳清？\n（之後把「本月調整」清空就能恢復）`)) return;
  await api(`/api/billing/${b.id}`, { method: 'PUT', body: { waive_rest: true } });
  toast(T('已記為減免，這個月繳清')); await pageLoaders.billing(); upRefreshNotifications();
}

// ---------------------------------------------------------------------------
// 快速抄表視窗：只有房號＋本期度數
// ---------------------------------------------------------------------------
let quickMeterData = null;
async function openQuickMeter(propertyId = null, ym = null) {
  await loadPropertiesCache();
  const selectedProperty = propertyId ?? ($('#page-billing').hidden ? '' : $('#bill-prop').value) ?? '';
  const draw = async (property, billingYm) => {
    quickMeterData = await api(`/api/meter-entry?${billingYm ? `ym=${billingYm}&` : ''}${property ? `property_id=${property}` : ''}`);
    const d = quickMeterData;
    const periods = [-4, -2, 0, 2].map(delta => upShiftYm(d.suggested_ym, delta));
    if (!periods.includes(d.ym)) periods.push(d.ym);
    const label = value => `${meterPeriodText(value)}${value === d.suggested_ym ? T('｜本期') : ''}`;
    $('#modal-body').innerHTML = T`<div class="quick-meter">
      <div class="quick-meter-head">
        <select id="qm-prop"><option value="">全部房源</option>${propertiesCache.map(p => `<option value="${p.id}" ${String(p.id) === String(property) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <select id="qm-ym">${periods.sort().map(value => `<option value="${value}" ${value === d.ym ? 'selected' : ''}>${label(value)}</option>`).join('')}</select>
        <span class="muted-text">已抄 ${d.done_count}／${d.total_count} 間｜Enter 跳下一間</span>
      </div>
      <div class="quick-meter-scroll"><table><thead><tr><th>房號</th><th>房客</th><th style="text-align:right">上期</th><th>本期度數</th><th style="text-align:right">用電</th><th style="text-align:right">電費</th></tr></thead><tbody>
      ${d.rows.filter(r => !r.water_only).map(r => `<tr data-room="${r.room_id}"><td class="room">${esc(r.room_name)}${property ? '' : ` <small class="muted-text">${esc(r.property_name)}</small>`}</td><td>${esc(r.tenant_name || (r.occupied ? '' : T('空房')))}</td>
        <td class="num">${r.prev_reading == null ? `<span class="muted-text"${r.prev_stale_initial != null ? T(' title="入住已超過一期，合約的起始度數沒有自動帶入"') : ''}>${r.prev_stale_initial != null ? T('要自己填') : T('未設定')}</span>` : upNum(r.prev_reading)}</td>
        <td><input type="number" min="0" step="any" inputmode="decimal" data-qm="${r.room_id}" value="${upNum(r.curr_reading)}"></td>
        <td class="num" data-qm-usage>${r.usage == null ? '—' : upNum(r.usage)}</td><td class="num" data-qm-fee>${r.fee == null || !r.occupied ? '—' : money(r.fee)}</td></tr>`).join('') || T('<tr><td colspan="6" class="empty-cell">沒有房間</td></tr>')}
      </tbody></table></div>
      <p class="hint" style="margin-top:10px">上期度數自動帶入（剛入住的第一期用合約的起始電表度數；入住超過一期才補登的不帶入，請到「電費抄表」自己填上期電表）。電費 =（本期 − 上期）× 單價，會自動列入 ${Number(d.ym.slice(5))} 月的報帳。空房只記度數，不收電費。</p></div>`;
    $('#qm-prop').onchange = () => safe(draw($('#qm-prop').value, $('#qm-ym').value));
    $('#qm-ym').onchange = () => safe(draw($('#qm-prop').value, $('#qm-ym').value));
    const inputs = $$('#modal-body [data-qm]');
    inputs.forEach((el, index) => {
      el.oninput = () => {
        const r = d.rows.find(x => x.room_id === Number(el.dataset.qm));
        const tr = el.closest('tr');
        const usage = el.value === '' || r.prev_reading == null ? null : Math.round((Number(el.value) - r.prev_reading) * 100) / 100;
        tr.classList.toggle('bad', usage != null && usage < 0);
        tr.querySelector('[data-qm-usage]').textContent = usage == null ? '—' : upNum(usage);
        tr.querySelector('[data-qm-fee]').textContent = usage == null || usage < 0 || !r.occupied ? '—' : money(Math.round(usage * r.rate * 100) / 100);
      };
      el.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); const next = inputs[index + 1]; if (next) { next.focus(); next.select(); } } };
    });
    const first = inputs.find(el => el.value === '') || inputs[0];
    if (first) first.focus();
  };
  openModal(T('⚡ 快速抄表'), '<div class="quick-meter"></div>', async () => {
    const d = quickMeterData;
    const entries = $$('#modal-body [data-qm]').map(el => ({ el, row: d.rows.find(x => x.room_id === Number(el.dataset.qm)) }))
      .filter(x => x.el.value !== upNum(x.row.curr_reading)).map(x => ({ room_id: x.row.room_id, curr_reading: x.el.value }));
    if (!entries.length) { closeModal(); return; }
    const result = await api('/api/meter-entry', { method: 'POST', body: { ym: d.ym, entries } });
    const missingPrev = result.saved.filter(x => x.missing_prev && d.rows.find(row => row.room_id === x.room_id).occupied).length;
    closeModal();
    toast(T`已儲存 ${result.saved.length} 間${missingPrev ? T`，其中 ${missingPrev} 間缺上期度數，請到報帳頁補上` : ''}`, Boolean(missingPrev));
    if (!$('#page-billing').hidden) await pageLoaders.billing();
    if (!$('#page-electricity').hidden && pageLoaders.electricity) await pageLoaders.electricity();
    upRefreshNotifications();
  }, T('儲存全部'));
  await draw(selectedProperty, ym);
}

// ---------------------------------------------------------------------------
// 房源：批次新增房號、水費單價
// ---------------------------------------------------------------------------
async function openPropertyForm(id) {
  if (id) await loadPropertiesCache();
  const p = id ? propertiesCache.find(x => String(x.id) === String(id)) : { name: '', address: '', electricity_rate: 5, water_rate: 0, note: '' };
  if (id && !p) return toast(T('找不到房源'), true);
  openModal(id ? T('編輯房源') : T('新增房源'), field(T('房源名稱 *'), input('f-name', 'text', p.name)) + field(T('地址'), input('f-address', 'text', p.address)) + field(T('電費單價（元／度）'), input('f-rate', 'number', p.electricity_rate, 'min="0" step="0.1"')) + field(T('水費單價（元／度）'), input('f-water-rate', 'number', p.water_rate ?? 0, 'min="0" step="0.1"'), T('只有用水表計費的房間會用到')) + field(T('備註'), textarea('f-note', p.note)), async () => {
    await saveRecord('/api/properties', id, { name: val('f-name').trim(), address: val('f-address'), electricity_rate: num('f-rate'), water_rate: num('f-water-rate'), note: val('f-note') });
    closeModal(); toast(id ? T('房源已更新') : T('房源已建立，接著按它右邊的「＋ 新增房號」')); await reloadPage('rooms');
  });
}
function openBatchRooms(propertyId) {
  const p = propertiesCache.find(x => String(x.id) === String(propertyId));
  if (!p) return;
  openModal(T`${p.name}｜新增房號`, field(T('房號 *'), textarea('f-room-names', '', T('rows="4" placeholder="201 202 203 或 301-305"')), T('可一次輸入多個：用空白、逗號或換行分開；連號可寫 301-305。已存在的房號會自動略過。')), async () => {
    const names = val('f-room-names').trim();
    if (!names) throw new Error(T('請輸入房號'));
    const result = await api(`/api/properties/${p.id}/rooms/batch`, { method: 'POST', body: { names } });
    closeModal(); toast(T`已新增 ${result.created.length} 間${result.skipped.length ? T`，略過 ${result.skipped.length} 間（已存在）` : ''}`); await reloadPage('rooms');
  }, T('新增'));
}

// ---------------------------------------------------------------------------
// 房間與入住。規則只有一條：房間只管房間；房客與合約一律從「辦理入住」進來。
//   新增／編輯房間 → openRoomForm（房源、房號、備註、手動狀態）
//   辦理入住、修改合約或房客 → openContractForm（同一個表單；有租約時是修改）
// ---------------------------------------------------------------------------
async function openRoomForm(id) {
  await loadPropertiesCache();
  if (!propertiesCache.length) throw new Error(T('請先按「＋ 新增房源」建立房源'));
  const r = id ? await api(`/api/rooms/${id}`) : { property_id: $('#room-prop-filter')?.value || propertiesCache[0].id, name: '', note: '', status_override: '' };
  const statuses = asOptions([['', T('自動判斷')], ...ROOM_STATUS_OPTIONS.filter(([value]) => ['cleaning', 'repairing', 'inactive'].includes(value))]);
  openModal(id ? T`編輯房間 ${r.name}` : T('新增房間'), formGridWide(
    field(T('房源 *'), select('f-property', propertiesCache.map(p => ({ value: p.id, label: p.name })), r.property_id)),
    field(T('房號 *'), input('f-room-name', 'text', r.name)),
    field(T('手動狀態'), select('f-status', statuses, r.status_override || ''), T('平常選「自動判斷」即可')),
    field(T('房間備註'), input('f-note', 'text', r.note || '')),
    field(T('電費'), select('f-own-power', asOptions([['0', T('專用電表（要抄表，列入電費公告單）')], ['1', T('台電帳單（房客自己繳，度數只做紀錄）')]]), Number(r.own_power) ? '1' : '0'), T('店面這類直接收到台電帳單的，選第二個')),
  ) + (id ? '' : T('<p class="hint">這裡只建立房間。房客住進來時，在房間列表按那一間的「辦理入住」。一次要建很多間，按那個房源右邊的「＋ 新增房號」。</p>')), async () => {
    const name = val('f-room-name').trim();
    if (!name) throw new Error(T('請輸入房號'));
    await saveRecord('/api/rooms', id, { property_id: num('f-property'), name, status_override: val('f-status'), note: val('f-note'), own_power: num('f-own-power') });
    closeModal(); toast(id ? T('房間已更新') : T('房間已建立，房客入住時按「辦理入住」'));
    await reloadPage('rooms');
  });
}

// roomId 有值：那一間的入住或合約修改；沒有值：先從空房裡選一間。
// 第一個月的期間：1/1 起租 → 1/1–1/31；1/15 起租 → 1/15–2/14。
function upFirstPeriod(start) {
  const [y, m, day] = start.split('-').map(Number);
  const next = new Date(y, m, Math.min(day, new Date(y, m + 1, 0).getDate()) - 1);
  return `${m}/${day}–${next.getMonth() + 1}/${next.getDate()}`;
}
// 「已收第一個月租金」打勾欄。info 是既有租約的狀態；新入住沒有。
function firstRentHtml(info, rent) {
  if (info?.renewed) return '';
  if (info && !info.paid && info.other_paid > 0 && info.other_paid >= Number(rent)) return T`<div class="form-row form-wide"><label>第一個月租金</label><span class="hint">已在每月報帳收了 ${money(info.other_paid)}</span></div>`;
  const hint = info?.paid ? T`已收 ${money(info.amount)}（${esc(info.payment_date)}）。取消打勾會刪除這筆收款。` : T('有收才打勾，會記成那個月帳單的收款；還沒收先不勾，之後收到再回來勾。');
  return T`<div class="form-row checkbox-row form-wide"><label><input id="f-first-rent" type="checkbox"${info?.paid ? ' checked' : ''}> 已收第一個月租金<span id="f-first-rent-text" class="first-rent-text"></span></label><small>${hint}</small></div>`;
}
async function openContractForm(roomId) {
  await loadRoomsCache();
  const vacant = roomsCache.filter(room => !room.lease_id);
  if (!roomId && !vacant.length) throw new Error(roomsCache.length ? T('目前沒有空房。要修改在住房客，請到「房間」按那一間的「合約／房客」') : T('請先到「房間」新增房源與房號'));
  const [r, settings] = await Promise.all([roomId ? api(`/api/rooms/${roomId}`) : { tenant: {} }, api('/api/settings')]);
  const t = r.tenant || {};
  const has = Boolean(r.lease_id);
  const endDate = has && r.lease_end_date !== '2099-12-31' ? r.lease_end_date : '';
  const roomPart = roomId
    ? T`<div class="form-section">房間：${esc(r.property_name)} ${esc(r.name)}<small>${has ? `${esc(T.server(r.room_status_label))}${r.lease_days_left != null ? T`（${r.lease_days_left < 0 ? T('合約到期後續住中') : T`剩 ${r.lease_days_left} 天`}）` : ''}` : T('目前是空房')}</small></div>`
    : T`<div class="form-section">房間</div>${field(T('住進哪一間 *'), T`<select id="f-room"><option value="">請選擇空房</option>${vacant.map(room => `<option value="${room.id}">${esc(room.property_name)} · ${esc(room.name)}</option>`).join('')}</select>`)}`;
  const html = formGridWide(
    roomPart,
    T('<div class="form-section">房客</div>'),
    field(T('房客姓名 *'), input('f-tenant', 'text', has ? r.current_tenant_name : '')), field(T('聯絡電話'), input('f-phone', 'text', has ? r.current_tenant_phone : '')),
    field(T('社群帳號 ID'), input('f-social', 'text', tenantValue(t, 'social_account_id'))),
    field(T('出生年月日'), input('f-birth-date', 'date', t.birth_date || '')), field(T('身分證／居留證字號'), input('f-national-id', 'text', tenantValue(t, 'national_id'))), field(T('戶籍地址'), input('f-household-address', 'text', tenantValue(t, 'household_address'))),
    field(T('緊急聯絡人姓名'), input('f-emergency-name', 'text', t.emergency_contact_name || '')), field(T('緊急聯絡人電話'), input('f-emergency-phone', 'tel', t.emergency_contact_phone || '')),
    field(T('緊急聯絡人關係'), input('f-emergency-relation', 'text', t.emergency_contact_relation || '', T('placeholder="例如：父親、母親、配偶、朋友"'))),
    field(T('保證人'), input('f-guarantor-name', 'text', t.guarantor_name || '')), field(T('保證人電話'), input('f-guarantor-phone', 'tel', t.guarantor_phone || '')),
    field(T('保證人身分證字號'), input('f-guarantor-national-id', 'text', t.guarantor_national_id || '')), field(T('保證人戶籍地址'), input('f-guarantor-address', 'text', t.guarantor_household_address || '')),
    T('<div class="form-section">合約</div>'),
    field(T('簽約日期'), input('f-sign', 'date', has ? r.lease_sign_date : today())),
    field(T('起租日期 *'), input('f-start', 'date', has ? r.lease_start_date : '')), field(T('結束日期 *'), input('f-end', 'date', endDate), has ? T('到期沒退租就自動續住，不用改') : T('自動帶起租日加一年，可以改')),
    field(T('租金（每月）'), input('f-rent', 'number', has ? r.lease_monthly_rent : (r.rent || ''), 'min="0"')), field(T('押金'), input('f-deposit', 'number', has ? r.deposit_amount : '', 'min="0"'), has ? '' : T('自動帶租金的兩倍，可以改')),
    field(T('每月繳租日'), input('f-due-day', 'number', has ? r.lease_rent_due_day : (settings.default_rent_due_day || 25), 'min="1" max="31"')),
    field(T('電費'), select('f-power', asOptions([['0', T('專用電表')], ['1', T('台電帳單')]]), Number(r.own_power) ? '1' : '0'), T('台電帳單：度數只做紀錄，不用每期抄')),
    field(T('起始電表度數'), input('f-meter', 'number', has ? upNum(r.lease_initial_meter_reading) : '', 'min="0" step="any"') + RentPeriods.meterHelpHtml, T('剛入住：填當天的度數')),
    field(T('水費'), select('f-water-mode', asOptions([['none', T('不收（0 元）')], ['fixed', T('固定金額（每月）')], ['meter', T('水表計費')]]), has ? r.lease_water_mode : 'none')),
    `<div id="f-water-fixed-wrap">${field(T('固定水費（每月）'), input('f-water-fee', 'number', has ? upNum(r.lease_water_fee) : '', 'min="0"'))}</div>`,
    `<div id="f-water-meter-wrap">${field(T('起始水表度數'), input('f-water-init', 'number', has ? upNum(r.lease_initial_water_reading) : '', 'min="0" step="any"'), T('入住當天的水表度數'))}</div>`,
    '<div id="f-water-help" class="hint form-wide" style="margin:-6px 0 8px;font-size:13px"></div>',
    firstRentHtml(r.first_rent, r.lease_monthly_rent),
    RentPeriods.skipHtml(formUi),
    T('<div class="form-section">備註</div>'),
    field(T('房間備註'), textarea('f-room-note', r.note || '')), field(T('房客備註'), textarea('f-tenant-note', t.note || '')),
  );
  let skipValue;
  openModal(has ? T('合約／房客') : T('辦理入住'), html, async () => {
    const targetId = roomId || val('f-room');
    if (!targetId) throw new Error(T('請選擇要住進哪一間'));
    if (!val('f-tenant').trim()) throw new Error(T('請輸入房客姓名'));
    if (!val('f-start') || !val('f-end')) throw new Error(T('請輸入起租日期與結束日期'));
    if (val('f-end') < val('f-start')) throw new Error(T('結束日期不可早於起租日期'));
    const mode = val('f-water-mode');
    await api(`/api/rooms/${targetId}/contract`, { method: 'PUT', body: {
      tenant_name: val('f-tenant').trim(), phone: val('f-phone'), sign_date: val('f-sign'), start_date: val('f-start'), end_date: val('f-end'),
      monthly_rent: num('f-rent'), deposit_amount: num('f-deposit'), rent_due_day: num('f-due-day') || undefined, initial_meter_reading: val('f-meter'),
      water_mode: mode, water_fee: mode === 'fixed' ? num('f-water-fee') : 0, initial_water_reading: mode === 'meter' ? val('f-water-init') : '', first_rent_paid: $('#f-first-rent')?.checked, skip_before: skipValue(),
      birth_date: val('f-birth-date'), national_id: val('f-national-id'), household_address: val('f-household-address'), social_account_id: val('f-social'),
      emergency_contact_name: val('f-emergency-name'), emergency_contact_relation: val('f-emergency-relation'), emergency_contact_phone: val('f-emergency-phone'),
      guarantor_name: val('f-guarantor-name'), guarantor_phone: val('f-guarantor-phone'), guarantor_national_id: val('f-guarantor-national-id'), guarantor_household_address: val('f-guarantor-address'), own_power: num('f-power'), room_note: val('f-room-note'), tenant_note: val('f-tenant-note') || (has ? '' : undefined) } });
    closeModal(); toast(has ? T('合約與房客資料已更新') : T('入住完成，租約已建立'));
    if (!$('#page-room-detail').hidden) await reloadPage('rooms'); else refreshManagementLists();
    if (!$('#page-overview').hidden) safe(pageLoaders.overview());
    upRefreshNotifications();
  }, has ? T('儲存') : T('確認入住'));
  skipValue = RentPeriods.bindSkip($('#f-start'), r.skip_before || '', today());
  const showFirstRent = () => {
    if (!$('#f-first-rent-text')) return;
    const water = val('f-water-mode') === 'fixed' ? num('f-water-fee') : 0;
    $('#f-first-rent-text').textContent = val('f-start') ? T`${upFirstPeriod(val('f-start'))}，${money(num('f-rent') + water)}${water ? T`（含固定水費 ${money(water)}）` : ''}` : T('先填起租日期與租金');
  };
  // 押金＝租金兩倍、結束日＝起租日加一年減一天。自己改過的就不再自動蓋掉。
  let autoDeposit = '', autoEnd = has && val('f-start') ? upAddYear(val('f-start')) : '';
  const syncRent = () => {
    if (!has && val('f-deposit') === autoDeposit) { autoDeposit = num('f-rent') > 0 ? String(num('f-rent') * 2) : ''; $('#f-deposit').value = autoDeposit; }
    showFirstRent();
  };
  const syncStart = () => {
    const start = val('f-start');
    if (start >= '2000' && (!val('f-end') || val('f-end') === autoEnd)) { autoEnd = upAddYear(start); $('#f-end').value = autoEnd; }
    showFirstRent();
  };
  $('#f-rent').oninput = syncRent; $('#f-water-fee').oninput = showFirstRent; $('#f-start').onchange = syncStart;
  // 水表計費：寫清楚什麼時候收、每度多少、單價要去哪裡改。
  const waterRate = Number(propertiesCache.find(p => String(p.id) === String(r.property_id))?.water_rate) || 0;
  $('#f-water-help').innerHTML = T`不固定收也可以：到「電費抄表」頁的「💧 水表抄表」填度數，有抄的那一期才算水費，沒抄不收。<br>${waterRate > 0 ? T`目前每度 ${upNum(waterRate)} 元（整棟共用）。要改：${WATER_RATE_WHERE}。` : T`<b class="negative">還沒設定每度單價：${WATER_RATE_WHERE}。</b>`}`;
  const syncWater = () => { showFirstRent(); $('#f-water-fixed-wrap').hidden = val('f-water-mode') !== 'fixed'; $('#f-water-meter-wrap').hidden = $('#f-water-help').hidden = val('f-water-mode') !== 'meter'; };
  $('#f-water-mode').onchange = syncWater; syncWater(); syncRent();
  const readingsOf = async () => { const id = roomId || val('f-room'); return id ? (roomId ? r : await api(`/api/rooms/${id}`)).readings || [] : null; };
  const showMeterHelp = RentPeriods.bindMeterHelp($('#f-start'), today(), { readings: readingsOf, metered: () => val('f-power') !== '1' });
  $('#f-power').addEventListener('change', showMeterHelp);
  // 選了空房就帶入那一間的預設租金、電費方式與房間備註。
  if ($('#f-room')) $('#f-room').onchange = () => { const room = roomById(val('f-room')); if (!room) return; if (!val('f-rent') && Number(room.rent)) $('#f-rent').value = room.rent; $('#f-room-note').value = room.note || ''; $('#f-power').value = Number(room.own_power) ? '1' : '0'; syncRent(); showMeterHelp(); };
}

// ---------------------------------------------------------------------------
// 通知：鈴鐺＋首頁提醒
// ---------------------------------------------------------------------------
const upAlertIcons = { arrears: '🔴', lease_expiring: '⏰', lease_starting: '🔑', meter_due: '⚡', unpaid: '💰', month_check: '📋' };
let upNotifications = null;
const upAlertHtml = item => `<button class="alert-item ${item.level}" data-up="alert" data-ym="${item.ym || ''}" data-type="${item.type}" data-room="${item.room_id || ''}"><span class="ico">${upAlertIcons[item.type] || '•'}</span><span><b>${esc(T.server(item.title))}</b><small>${esc(T.list(item.detail || ''))}</small></span></button>`;
// 繳費核對：用轉帳截圖或文字找出金額，選房號後算出少繳／溢繳，可直接登記收款。
let payCheckWidget = null;
function openPayCheck() {
  if (payCheckWidget) payCheckWidget.destroy();
  const ym = $('#bill-year') && $('#bill-month') && !$('#page-billing').hidden ? `${$('#bill-year').value}-${String($('#bill-month').value).padStart(2, '0')}` : undefined;
  openModal(T('🧾 繳費核對'), '<div id="pay-check-host"></div>', async () => { if (payCheckWidget) payCheckWidget.destroy(); payCheckWidget = null; closeModal(); }, T('關閉'));
  payCheckWidget = RentPayCheck.mount($('#pay-check-host'), {
    api, toast, mobile: false, ym: /^\d{4}-\d{2}$/.test(ym || '') ? ym : undefined,
    onRecorded: async () => { if (!$('#page-billing').hidden) await pageLoaders.billing(); upRefreshNotificationsLater(); },
  });
}
// 連續輸入（例如一間一間打電表度數）時，把提醒的更新合併成一次：停手 1.5 秒後才更新。
let upNotifyTimer = null;
function upRefreshNotificationsLater(ms = 1500) { clearTimeout(upNotifyTimer); upNotifyTimer = setTimeout(upRefreshNotifications, ms); }
async function upRefreshNotifications() {
  clearTimeout(upNotifyTimer);
  try {
    upNotifications = await api('/api/notifications');
    const count = upNotifications.counts.total;
    $('#notify-count').hidden = !count; $('#notify-count').textContent = count;
    if ($('#ov-alerts')) $('#ov-alerts').innerHTML = upNotifications.items.map(upAlertHtml).join('');
  } catch (error) { console.error(error); }
}
function openNotifications() {
  const data = upNotifications;
  if (!data) return;
  openModal(T('🔔 通知'), T`<div class="alert-list">${data.items.map(upAlertHtml).join('') || T('<div class="banner info">目前沒有待辦提醒。</div>')}</div><p class="hint">合約到期沒退租就自動續住，不用辦續約，累積欠滿兩個月房租才通知；偶數月底提醒抄表；合約期間內超過繳租日未繳清會提醒；每月最後一天會核對整個月的收租。可在「設定」調整天數，或設定 Telegram 推播到手機。</p>`, async () => closeModal(), T('關閉'));
}
function handleAlert(type, roomId, ym) {
  closeModal();
  if (type === 'meter_due') return openQuickMeter('', upNotifications?.meter?.billing_ym);
  if (type === 'arrears') return openRoomDetail(roomId);
  if (type === 'unpaid' || type === 'month_check') { $('#bill-year').value = ym.slice(0, 4); $('#bill-month').value = String(Number(ym.slice(5))); return showPage('billing'); }
  if (roomId) return openContractForm(roomId);
  return showPage('rooms');
}

// ---------------------------------------------------------------------------
// 設定：提醒天數、手機網址、Telegram、備份
// ---------------------------------------------------------------------------
pageLoaders.settings = async function loadSettingsPage() {
  const n = await api('/api/settings/network-info');
  const cloud = Boolean(n.cloud);
  $('#language').innerHTML = `<div class="form-row"><label>${T('語言 Language')}</label></div><div class="filters">${[['zh', '中文'], ['en', 'English']].map(([value, name]) => `<button type="button" class="btn${value === T.lang ? ' primary' : ''}" data-up="language" data-value="${value}" aria-pressed="${value === T.lang}">${name}</button>`).join('')}</div>`
    + T('<p class="hint">只改這台裝置的畫面和匯出的 CSV 檔。公告單的語言在公告單頁面選，Telegram 的在 Telegram 設定選。</p>');
  upIsCloud = cloud;
  const rows = cloud ? [[T('手機、電腦都用這個'), n.publicUrl]]
    : [[T('手機版（Tailscale，出門在外用）'), n.tailscaleMobileUrl || T('尚未偵測到 Tailscale，請確認這台電腦的 Tailscale 已連線')], [T('手機版（家中 Wi-Fi）'), n.lanMobileUrl || T('尚未偵測到區網 IP')],
    [T('電腦版（本機）'), n.localFrontendUrl], [T('電腦版（Tailscale）'), n.tailscaleFrontendUrl || T('尚未偵測到 Tailscale IP')], [T('電腦版（區網）'), n.lanUrl || T('尚未偵測到區網 IP')]];
  if ($('#net-title')) $('#net-title').textContent = cloud ? T('雲端連線網址') : T('本機與 Tailscale 連線網址');
  if ($('#net-hint')) $('#net-hint').textContent = cloud ? T('系統放在 Cloudflare 雲端：任何裝置開下方網址、輸入登入密碼就能使用，不需要 Tailscale，家裡的電腦也不用開著。') : T('手機開啟 Tailscale 後，用下方「手機版」網址就能從外面連回這台電腦操作。');
  $('#net-rows').innerHTML = rows.map(([label, value]) => `<div class="net-row"><span>${esc(label)}</span><b title="${esc(value)}">${esc(value)}</b>${value.startsWith('http') ? T`<button class="btn tiny copy-btn" data-copy="${esc(value)}">複製</button>` : ''}</div>`).join('')
    + T('<p class="hint" style="margin-top:10px">手機第一次開啟後，用瀏覽器的「加入主畫面」就會像 App 一樣有桌面圖示。同一個網址，手機會自動用手機的畫面，不用選版本。</p>')
    + (cloud ? T('<div class="btn-row"><button class="btn" type="button" data-up="logout">登出這台裝置</button></div>') : '');
  $$('.copy-btn').forEach(button => { button.onclick = async () => { try { await navigator.clipboard.writeText(button.dataset.copy); button.textContent = T('已複製'); toast(T('網址已複製')); } catch (_) { toast(T('複製失敗，請手動選取'), true); } }; });
  const s = n.settings || await api('/api/settings');
  $('#settings-form').innerHTML = field(T('合約到期前幾天告知一次'), input('s-notify-days', 'number', s.lease_notify_days || 30, 'min="0" max="365"'), T('填 0 就不告知；到期後自動續住'))
    + field(T('抄表提醒（偶數月幾號起）'), input('s-meter-day', 'number', s.meter_remind_day || 25, 'min="1" max="31"'))
    + field(T('預設電費單價'), input('s-rate', 'number', s.default_electricity_rate, 'min="0" step="0.1"'))
    + field(T('預設租金繳費日'), input('s-due-day', 'number', s.default_rent_due_day, 'min="1" max="31"'));
  const tokenSet = s.telegram_bot_token_set === '1';
  const ready = tokenSet && s.telegram_chat_id;
  $('#tg-status').textContent = ready ? (s.telegram_enabled === '1' ? T('已啟用') : T('已設定，未啟用')) : T('未設定');
  $('#tg-status').className = `game-badge ${ready && s.telegram_enabled === '1' ? 'green' : ready ? 'orange' : 'muted'}`;
  $('#telegram-form').innerHTML = T`<ol class="tg-steps"><li>在 Telegram 搜尋 <code>@BotFather</code>，傳 <code>/newbot</code> 建立機器人，取得 <b>Bot Token</b>。</li><li>把 Token 貼到下方後，在 Telegram 對你的機器人按「開始」（或傳任何一句話）。</li><li>按「偵測 Chat ID」→「儲存」→「傳送測試訊息」。</li></ol>`
    + field('Bot Token', input('tg-token', 'password', '', `autocomplete="off" placeholder="${tokenSet ? T`已設定（${esc(s.telegram_bot_token_hint)}），要更換才需要重新輸入` : T('例如 123456789:AAxxxxxxxx')}"`), cloud ? T('Token 只存在你自己的雲端資料庫，畫面上不會再顯示') : T('Token 只存在這台電腦的資料庫，畫面上不會再顯示'))
    + field('Chat ID', T`<div style="display:flex;gap:8px">${input('tg-chat', 'text', s.telegram_chat_id || '', T('autocomplete="off" placeholder="按右邊按鈕自動偵測" style="flex:1"'))}<button class="btn small" type="button" data-up="tg-detect">偵測 Chat ID</button></div>`)
    + field(T('每日推播'), select('tg-enabled', asOptions([['1', T('啟用')], ['0', T('停用')]]), s.telegram_enabled || '0'))
    + field(T('推播時間'), input('tg-time', 'time', s.telegram_notify_time || '09:00'), T('累積欠租兩個月、逾期未繳、月底收租檢查、抄表、合約快到期（一次）'))
    + field(T('訊息內容'), select('tg-names', asOptions([['1', T('包含房客姓名')], ['0', T('只顯示房號，不含姓名')]]), s.telegram_include_names ?? '1'))
    + field(T('訊息語言'), select('tg-lang', asOptions([['zh', '中文'], ['en', 'English']]), s.telegram_lang || (tokenSet ? 'zh' : T.lang)))
    + T`<div class="btn-row"><button class="btn primary" type="button" data-up="tg-save">儲存</button><button class="btn" type="button" data-up="tg-test">傳送測試訊息</button><button class="btn" type="button" data-up="tg-send">立即推播目前的提醒</button>${tokenSet ? T('<button class="btn danger" type="button" data-up="tg-clear">移除 Token</button>') : ''}</div>`
    + (s.telegram_last_error ? T`<p class="hint" style="color:var(--game-red)">上次推播失敗：${esc(s.telegram_last_error)}</p>` : s.telegram_last_run ? T`<p class="hint">上次自動推播檢查：${esc(s.telegram_last_run)}</p>` : '');
  await upLoadBackups(true);
  if ($('#backup-title')) $('#backup-title').textContent = cloud ? T('資料備份') : T('資料備份（本機版的資料）');
  $('#device-backup').hidden = !cloud;
  if (cloud) await SiteTools.mountBackup($('#device-backup-info'), { api, toast });
  SiteTools.mountVersion($('#version-info'));
  $('#cloud-backup').hidden = false;
  if (cloud) { $('#cloud-backup-title').textContent = T('電腦背景備份（不用開網頁）'); await PcBackup.mount($('#cloud-backup-info'), { api, toast, badge: $('#cb-badge') }); }
  else await upLoadCloudBackup(true);
  if (location.hash === '#cloud-backup') $('#cloud-backup').scrollIntoView();
};
let upIsCloud = false;
// 從備份檔還原：會取代目前所有資料，所以要再三確認。
function upRestoreFromFile() {
  const picker = $('#restore-file');
  picker.value = '';
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    try {
      const backup = await SiteTools.readBackup(file);   // 有設密碼的會先問密碼
      if (!backup) return;
      const count = name => (backup.tables[name] || []).length;
      if (!confirm(T`確定要用這份備份取代目前「所有」資料嗎？\n\n備份時間：${backup.exported_at || T('不明')}\n內容：${count('properties')} 間房子、${count('rooms')} 個房間、${count('leases')} 份租約\n\n目前的資料會被整個換掉。`)) return;
      const result = await api('/api/admin/import', { method: 'POST', body: { confirm: 'REPLACE', backup } });
      toast(T`還原完成：${result.imported.rooms || 0} 個房間、${result.imported.leases || 0} 份租約`);
      setTimeout(() => location.reload(), 1200);
    } catch (error) { toast(error.message, true); }
  };
  picker.click();
}
const UP_BACKUP_BUTTONS = T('<div class="btn-row"><button class="btn" type="button" data-up="backup-download">下載完整備份檔</button><button class="btn danger" type="button" data-up="backup-restore">從備份檔還原…</button></div><p class="hint">備份檔（JSON）包含全部資料，也可以用來把資料搬到另一邊（電腦版 ⇄ 雲端版）。檔案內含房客個資與 Telegram Token，請妥善保存。</p><div class="btn-row"><button class="btn" type="button" data-up="recompute">重新計算全部資料</button></div><p class="hint">系統平常只重算有變動的房間（收款、抄表），其他修改才全部重算。若覺得畫面上的數字沒跟上，可以按這個強制全部重算一次。</p>');
// withForm：重新整理設定欄位；只更新備份清單時不動它，才不會蓋掉還沒儲存的輸入。
async function upLoadBackups(withForm = false) {
  const b = await api('/api/backups');
  if (b.cloud) {
    $('#backup-info').innerHTML = T('<div class="net-row"><span>存放位置</span><b>Cloudflare 雲端</b></div><div class="net-row"><span>誤刪救援</span><b>可還原到 30 天內任一時間點</b></div>') + UP_BACKUP_BUTTONS;
    return;
  }
  if (withForm || !$('#backup-form')) {
    $('#backup-info').innerHTML = T`<div id="backup-form" class="backup-form">${field(T('每天自動備份'), select('b-auto', asOptions([['1', T('開啟')], ['0', T('關閉')]]), b.auto_backup ? '1' : '0'))
      + field(T('自動備份時間'), input('b-time', 'time', b.time), T('那時電腦沒開的話，下次啟動系統後會自動補做'))
      + field(T('備份資料夾'), T`<div class="backup-dir">${input('b-dir', 'text', b.location, `placeholder="${esc(b.default_dir)}"`)}<button class="btn small" type="button" data-up="backup-pick">選擇資料夾</button></div>`, T('留白＝放在系統的 backups 資料夾。選 OneDrive 或 Google 雲端硬碟的資料夾，備份就會同步到雲端'))
      + field(T('自動備份保留幾份'), input('b-keep', 'number', b.keep, 'min="1" max="365"'), T('超過的從最舊的開始刪；手動備份不會自動刪'))}
      <div class="btn-row"><button class="btn primary" type="button" data-up="backup-now">馬上備份</button><button class="btn" type="button" data-up="backup-save">儲存備份設定</button></div></div><div id="backup-status" class="backup-status"></div><hr class="backup-line">${UP_BACKUP_BUTTONS}`;
  }
  const missing = b.location && !b.custom_location_ok;
  $('#backup-status').innerHTML = T`<div class="net-row"><span>目前備份到</span><b title="${esc(b.dir)}">${esc(b.dir)}</b></div>`
    + (missing ? T`<p class="hint" style="color:var(--game-red)">找不到「${esc(b.location)}」（隨身碟沒插或資料夾被移走？），暫時改放在上面的位置。</p>` : '')
    + (b.last_error ? T`<p class="hint" style="color:var(--game-red)">上次自動備份失敗：${esc(b.last_error)}</p>` : '')
    + `<ul class="backup-list">${b.files.slice(0, 20).map(f => T`<li><span>${esc(f.name)}</span><span>${esc(f.modified)}　${(f.size / 1024 / 1024).toFixed(1)} MB</span></li>`).join('') || T('<li>尚無備份</li>')}</ul>`;
}
async function saveBackupSettings() {
  await api('/api/settings', { method: 'PUT', body: { auto_backup: val('b-auto'), backup_time: val('b-time'), backup_keep: val('b-keep'), backup_location: val('b-dir').trim() } });
}
// 雲端版的資料每天下載到這台電腦（由 Windows 排程執行，本機版關著也會做）。
async function upLoadCloudBackup(withForm = false, given = null) {
  const c = given || await api('/api/cloud-backup');
  if (withForm || !$('#cb-form')) {
    $('#cloud-backup-info').innerHTML = T`<div id="cb-form" class="backup-form">${field(T('每天自動備份'), select('cb-enabled', asOptions([['1', T('開啟')], ['0', T('關閉')]]), c.enabled ? '1' : '0'))
      + field(T('自動備份時間'), input('cb-time', 'time', c.time), T('本機版關著也會執行。那時電腦沒開的話，下次開機登入後會自動補做'))
      + field(T('備份資料夾'), T`<div class="backup-dir">${input('cb-folder', 'text', c.folder, T('placeholder="按右邊按鈕選擇"'))}<button class="btn small" type="button" data-up="cb-pick">選擇資料夾</button></div>`)
      + field(T('自動備份保留幾份'), input('cb-keep', 'number', c.keep, 'min="1" max="365"'), T('一天一份，超過的從最舊的開始刪；手動備份不會自動刪'))
      + field(T('雲端版網址'), input('cb-url', 'url', c.url, T('placeholder="https://rent.你的帳號.workers.dev"')))
      + field(T('雲端版登入密碼'), input('cb-password', 'password', '', `autocomplete="new-password" placeholder="${c.password_set ? T('已儲存，雲端改過密碼才需要重新輸入') : T('請輸入一次')}"`), T('加密存在這台電腦，不會顯示，也不會上傳'))}
      <div class="btn-row"><button class="btn primary" type="button" data-up="cb-run">馬上備份</button><button class="btn" type="button" data-up="cb-save">儲存設定</button></div></div><div id="cb-status" class="backup-status"></div>`;
  }
  const s = c.status || {};
  const ready = c.password_set && c.folder;
  $('#cb-badge').textContent = !ready ? T('尚未設定') : s.error ? T('上次失敗') : c.enabled ? T`每天 ${c.time}` : T('已關閉');
  $('#cb-badge').className = `game-badge ${!ready || !c.enabled ? 'muted' : s.error ? 'orange' : 'green'}`;
  $('#cb-status').innerHTML = (s.error ? T`<p class="hint" style="color:var(--game-red)">${esc(s.error_at)} 備份失敗：${esc(s.error)}</p>` : '')
    + (s.last_ok ? T`<div class="net-row"><span>上次成功</span><b>${esc(s.last_ok)}（${esc(s.properties)} 間房子、${esc(s.rooms)} 個房間）</b></div>` : '')
    + (ready ? `<ul class="backup-list">${c.files.map(f => T`<li><span>${esc(f.name)}</span><span>${esc(f.modified)}　${(f.size / 1024).toFixed(0)} KB</span></li>`).join('') || T('<li>尚無備份</li>')}</ul>` : '')
    + T('<p class="hint">備份檔含房客個資。要還原時，到雲端版「設定 → 從備份檔還原」選這裡的檔案。</p>');
}
async function saveCloudBackup() {
  const saved = await api('/api/cloud-backup', { method: 'PUT', body: { enabled: val('cb-enabled') === '1', time: val('cb-time'), folder: val('cb-folder').trim(), keep: val('cb-keep'), url: val('cb-url').trim(), password: val('cb-password') } });
  await upLoadCloudBackup(true, saved);
}
// 選備份資料夾：瀏覽的是「執行系統的那台電腦」，用手機遠端操作也可以選。
async function openFolderPicker(start, onPick) {
  let current = '';
  const show = async target => {
    let data;
    try { data = await api(`/api/backups/folders?path=${encodeURIComponent(target)}`); } catch (error) { if (!target || current) throw error; data = await api('/api/backups/folders'); }
    current = data.path;
    $('#folder-path').textContent = current || T('請選一個位置');
    $('#folder-list').innerHTML = (data.parent !== null ? T`<button type="button" class="folder-item" data-folder="${esc(data.parent)}">⬆ 上一層</button>` : '')
      + (data.folders.map(folder => `<button type="button" class="folder-item" data-folder="${esc(folder.path)}">📁 ${esc(folder.name)}</button>`).join('') || T('<p class="hint">裡面沒有其他資料夾，可以直接選用這裡。</p>'));
    $('#folder-new').hidden = !current;
  };
  openModal(T('選擇備份資料夾'), T('<div class="folder-picker"><b id="folder-path"></b><div id="folder-list"></div><div id="folder-new" hidden><input id="folder-name" type="text" placeholder="新資料夾名稱"><button type="button" class="btn small" id="folder-create">在這裡新增資料夾</button></div></div>'), async () => {
    if (!current) throw new Error(T('請先點進一個資料夾'));
    closeModal();
    await onPick(current);
  }, T('用這個資料夾'));
  const guarded = action => action().catch(error => toast(error.message, true));
  $('#folder-list').onclick = event => { const item = event.target.closest('[data-folder]'); if (item) guarded(() => show(item.dataset.folder)); };
  $('#folder-create').onclick = () => guarded(async () => { const made = await api('/api/backups/folders', { method: 'POST', body: { parent: current, name: $('#folder-name').value } }); $('#folder-name').value = ''; await show(made.path); });
  await show(start);
}
async function saveSettings() {
  await api('/api/settings', { method: 'PUT', body: { lease_notify_days: val('s-notify-days') || 30, meter_remind_day: val('s-meter-day') || 25, default_electricity_rate: val('s-rate'), default_rent_due_day: val('s-due-day') } });
  toast(T('設定已儲存')); await pageLoaders.settings(); upRefreshNotifications();
}
async function saveTelegram(silent = false) {
  const token = val('tg-token').trim();
  const body = { telegram_chat_id: val('tg-chat').trim(), telegram_enabled: val('tg-enabled'), telegram_notify_time: val('tg-time') || '09:00', telegram_include_names: val('tg-names'), telegram_lang: val('tg-lang'), ...(token && { telegram_bot_token: token }) };
  await api('/api/settings', { method: 'PUT', body });
  if (!silent) { toast(T('Telegram 設定已儲存')); await pageLoaders.settings(); }
}

// 首頁：把「30 天內到期」等提醒帶進來
const upOriginalOverview = pageLoaders.overview;
pageLoaders.overview = async function loadOverviewWithAlerts() { await upOriginalOverview(); await upRefreshNotifications(); };

document.addEventListener('click', event => {
  const button = event.target.closest('[data-up]');
  if (!button) return;
  event.preventDefault();
  const id = button.dataset.id;
  const handlers = {
    'quick-meter': () => ($('#page-electricity').hidden ? openQuickMeter() : openQuickMeter($('#elec-prop').value, $('#elec-ym').value || null)),
    'pay-check': () => openPayCheck(),
    // 切換到房東模式：只看出租狀況與收款進度的精簡畫面；這台裝置會記住選擇。
    'mode-landlord': () => { try { localStorage.setItem('rent_mode', 'landlord'); } catch { /* 不能記住也照樣切換 */ } location.href = '/landlord'; },
    language: () => { if (button.dataset.value !== T.lang) T.set(button.dataset.value); },
    'recompute': async () => { await api('/api/admin/recompute', { method: 'POST', body: {} }); toast(T('已重新計算全部資料')); await pageLoaders.settings(); upRefreshNotifications(); },
    'notifications': () => openNotifications(),
    'alert': () => handleAlert(button.dataset.type, button.dataset.room, button.dataset.ym),
    'waive-rest': () => waiveBillRest(id),
    'bill-payments': () => openBillPayments(id),
    'edit-payment': () => editPayment(id),
    'delete-payment': () => deletePayment(id),
    'batch-rooms': () => openBatchRooms(id),
    'backup-pick': () => openFolderPicker($('#b-dir').value.trim(), async folder => { $('#b-dir').value = folder; await saveBackupSettings(); toast(T('備份資料夾已設定')); await upLoadBackups(true); }),
    // 這裡只填入、不立刻儲存：第一次設定時密碼可能還沒輸入。
    'cb-pick': () => openFolderPicker($('#cb-folder').value.trim(), async folder => { $('#cb-folder').value = folder; toast(T('已選擇，請按「儲存設定」')); }),
    'cb-save': async () => { await saveCloudBackup(); toast(T('雲端備份設定已儲存')); },
    'cb-run': async () => {
      await saveCloudBackup();
      toast(T('正在從雲端下載…'));
      try { const result = await api('/api/cloud-backup/run', { method: 'POST', body: {} }); toast(T`已備份：${result.name}`); } finally { await upLoadCloudBackup(); }
    },
    'backup-save': async () => { await saveBackupSettings(); toast(T('備份設定已儲存')); await upLoadBackups(true); },
    'backup-now': async () => { await saveBackupSettings(); const result = await api('/api/backups', { method: 'POST', body: {} }); toast(T`已備份：${result.name}`); await upLoadBackups(); },
    'backup-download': async () => { location.href = '/api/admin/export'; toast(T('備份檔下載中（內含房客個資，請妥善保存）')); },
    'backup-restore': async () => upRestoreFromFile(),
    'logout': async () => { await api('/api/logout', { method: 'POST', body: {} }); location.href = '/login.html'; },
    'tg-save': () => saveTelegram(),
    'tg-detect': async () => {
      const result = await api('/api/telegram/detect-chat', { method: 'POST', body: { token: $('#tg-token').value.trim() } });
      if (!result.chats.length) throw new Error(T('還沒偵測到對話：請先在 Telegram 對你的機器人按「開始」或傳一則訊息，再按一次'));
      $('#tg-chat').value = result.chats[result.chats.length - 1].id;
      toast(result.chats.length === 1 ? T`已偵測到：${result.chats[0].name || result.chats[0].id}` : T`偵測到 ${result.chats.length} 個對話，已填入最近的一個（${result.chats[result.chats.length - 1].name || ''}）`);
    },
    'tg-test': async () => { await saveTelegram(true); await api('/api/telegram/test', { method: 'POST', body: {} }); toast(T('測試訊息已送出，請看 Telegram')); await pageLoaders.settings(); },
    'tg-send': async () => { await saveTelegram(true); const result = await api('/api/telegram/send-now', { method: 'POST', body: {} }); toast(result.sent ? T`已推播 ${result.count} 項提醒` : T('目前沒有需要提醒的事項')); },
    'tg-clear': async () => { if (!confirm(T('確定移除已儲存的 Bot Token？移除後將停止 Telegram 推播。'))) return; await api('/api/settings', { method: 'PUT', body: { telegram_bot_token_clear: true, telegram_enabled: '0' } }); toast(T('已移除 Token')); await pageLoaders.settings(); },
  };
  if (handlers[button.dataset.up]) safe(handlers[button.dataset.up]());
});
$('#bill-hide-vacant').checked = upLocal.get('bill.hideVacant') === '1';
$('#bill-hide-vacant').onchange = () => { upLocal.set('bill.hideVacant', $('#bill-hide-vacant').checked ? '1' : '0'); safe(pageLoaders.billing()); };
upRefreshNotifications();
setInterval(upRefreshNotifications, 10 * 60 * 1000);
