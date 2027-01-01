// 手機介面「更多」裡的各頁：收支明細、工務單、退租紀錄、報表、匯入電費表、設定、備份，以及房間設定與房間紀錄。
// 在 mobile.js 之前載入，共用那邊的小工具（$、api、openSheet、fieldHtml、state…），都是按下去才用到。
'use strict';

const optionsHtml = (pairs, selected) => pairs.map(([value, label]) => `<option value="${esc(value)}"${String(value) === String(selected ?? '') ? ' selected' : ''}>${esc(label)}</option>`).join('');
const selectHtml = (id, pairs, selected, attrs = '') => `<select id="${id}" ${attrs}>${optionsHtml(pairs, selected)}</select>`;
const signed = value => `${Number(value) < 0 ? '−' : ''}${money(Math.abs(Number(value) || 0))}`;
// 房間下拉清單：一棟一組；有人住的標 ● 加房客姓名，沒人住的標 ○。
const roomSelectHtml = (id, rooms) => {
  const groups = new Map();
  for (const r of rooms) groups.set(r.property_name, [...(groups.get(r.property_name) || []), r]);
  const option = r => T`<option value="${r.id}">${r.current_tenant_name ? '●' : '○'} ${esc(r.property_name)} ${esc(r.name)}　${esc(r.current_tenant_name || T.server(r.room_status_label) || T('空房'))}</option>`;
  return T`<select id="${id}"><option value="">請選擇房間</option>${[...groups].map(([name, list]) => T`<optgroup label="${esc(name)}（${list.length} 間）">${list.map(option).join('')}</optgroup>`).join('')}</select>`;
};
const propertyQuery = () => (state.propertyId ? `&property_id=${state.propertyId}` : '');
const backHtml = T('<button type="button" class="back" data-go="more">‹ 更多</button>');
const monthHtml = () => T`<div class="period"><button type="button" data-do="month" data-step="-1" aria-label="上個月">‹</button><div><b>${ymLabel(state.ym)}</b></div><button type="button" data-do="month" data-step="1" aria-label="下個月">›</button></div>`;
const choiceHtml = (action, pairs, selected) => `<div class="chips">${pairs.map(([value, label]) => `<button type="button" class="chip ${value === selected ? 'active' : ''}" data-do="${action}" data-value="${value}">${label}</button>`).join('')}</div>`;

// 刪除：底下還有歷史資料時伺服器會先擋下，再問一次才連同歷史資料刪除。
async function deleteWithHistory(url, name) {
  try { await api(url, { method: 'DELETE' }); } catch (error) {
    if (!error.data?.need_force) throw error;
    if (!confirm(T`「${name}」裡面還有租約或帳務紀錄。\n\n確定要連同這些紀錄一起刪除嗎？刪除後不能復原。`)) return false;
    await api(`${url}?force=1`, { method: 'DELETE' });
  }
  return true;
}

// ---------- 頁內搜尋：打字就篩選畫面上標了 data-find 的項目 ----------
const findHtml = placeholder => `<div class="field"><input type="search" data-find-box placeholder="${placeholder}" value="${esc(state.find)}" autocomplete="off"></div>`;
function applyFind() {
  const box = $('[data-find-box]');
  if (!box) return;
  state.find = box.value;
  const q = box.value.trim().toLowerCase();
  $$('#view [data-find]').forEach(el => { el.hidden = Boolean(q) && !el.dataset.find.toLowerCase().includes(q); });
  $$('#view .house').forEach(el => { el.hidden = Boolean(q) && !$('[data-find]:not([hidden])', el); });
}
document.addEventListener('input', event => { if (event.target.matches('[data-find-box]')) applyFind(); });

// ---------- 收支明細 ----------
const ACCOUNT_CATEGORIES = { income: ['租金', '電費', '租金 + 電費', '簽約押金', '訂金', '其他'], expense: ['修繕', '清潔費', '退租押金', '代墊退還', '其他'] };
const BILL_CATEGORIES = ['租金', '租金 + 電費', '電費'];
let accountRows = [];
async function renderAccounts() {
  await loadProperties();
  setAppbar(T('收支明細'), T('每個月的收入與支出'));
  accountRows = await api(`/api/accounts?ym=${state.ym}${propertyQuery()}`);
  const total = type => accountRows.filter(x => x.type === type).reduce((sum, x) => sum + Number(x.amount), 0);
  const income = total('income'), expense = total('expense');
  const rows = accountRows.filter(x => state.accountType === 'all' || x.type === state.accountType);
  const row = x => `<button type="button" class="menu-item" data-do="account" data-id="${x.id}" data-find="${esc([T.server(x.category), x.property_name, x.room_name, x.tenant_name, x.note].join(' '))}">
      <span>${esc(T.server(x.category))}<small>${esc([x.item_date ? `${Number(x.item_date.slice(5, 7))}/${Number(x.item_date.slice(8))}` : '', `${x.property_name} ${x.room_name}`, x.tenant_name, x.source_type === 'manual' ? x.note : T.server(x.note)].filter(Boolean).join(T('｜')))}</small></span>
      <span class="nowrap amount ${x.type === 'income' ? 'in' : 'out'}">${x.type === 'income' ? '+' : '−'}${money(x.amount)}</span></button>`;
  $('#view').innerHTML = T`${backHtml}${propertyChips(true)}${monthHtml()}
    <div class="stats three">
      <div class="stat good"><span>收入</span><b>${money(income)}</b></div><div class="stat bad"><span>支出</span><b>${money(expense)}</b></div>
      <div class="stat"><span>淨額</span><b>${signed(income - expense)}</b></div></div>
    <button type="button" class="btn primary block" data-do="account-new" style="margin-bottom:12px">＋ 記一筆收支</button>
    ${choiceHtml('account-type', [['all', T`全部 ${accountRows.length}`], ['income', T('收入')], ['expense', T('支出')]], state.accountType)}
    ${findHtml(T('搜尋項目、房號、房客、備註'))}
    ${rows.length ? `<div class="card">${rows.map(row).join('')}</div>` : T('<div class="empty">這個月沒有收支紀錄</div>')}
    <a class="btn block sm" href="/api/export/accounts?ym=${state.ym}${propertyQuery()}" download>匯出 CSV</a>`;
}
async function openAccountRow(id) {
  const x = accountRows.find(row => row.id === Number(id));
  if (!x) return;
  if (x.source_type !== 'billing') return openAccountSheet(x);
  // 這筆由帳單自動產生，要改就到對帳改。
  state.billYm = x.year_month; state.billFilter = 'all';
  await show('billing');
  $('[data-find-box]').value = x.room_name; applyFind();
  toast(T('這筆由帳單自動產生，請在「明細」修改'));
}
// 房客繳的租金、電費就是「收款」：自動帶出這次該繳的那一期，直接記到那張帳單，不會多記一筆收入。
async function openAccountSheet(x = null) {
  const rooms = x ? [] : await api('/api/rooms');
  const type = x?.type || 'income';
  const categories = kind => { const list = ACCOUNT_CATEGORIES[kind]; return (x && x.type === kind && !list.includes(x.category) ? [x.category, ...list] : list).map(name => [name, T.server(name)]); };
  let rent = null;
  // 以前只記月份的舊資料先帶 1 號；在看別的月份時新增，也先帶那個月。
  const dateAtOpen = x ? x.item_date || `${x.year_month}-01` : state.tab === 'accounts' && state.ym !== localDate().slice(0, 7) ? `${state.ym}-01` : localDate();
  openSheet(x ? T('修改收支') : T('記一筆收支'), `
    ${x ? `<div class="card small muted">${esc(x.property_name)} ${esc(x.room_name)}${x.tenant_name ? T`｜${esc(x.tenant_name)}` : ''}</div>` : fieldHtml(T('房間'), roomSelectHtml('ac-room', rooms), '', true)}
    <div class="two">${fieldHtml(T('類型'), selectHtml('ac-type', [['income', T('收入')], ['expense', T('支出')]], type))}${fieldHtml(T('項目'), selectHtml('ac-category', categories(type), x?.category || '租金'))}</div>
    <div id="ac-rent" hidden></div>
    <div id="ac-plain"><div class="two">${fieldHtml(T('日期'), inputHtml('ac-date', 'date', dateAtOpen), '', true)}${fieldHtml(T('金額'), numberInput('ac-amount', x?.amount ?? ''), '', true)}</div>
    ${fieldHtml(T('備註'), `<textarea id="ac-note">${esc(x?.note || '')}</textarea>`)}</div>
    ${x ? T`<button type="button" class="btn block danger" data-do="account-delete" data-id="${x.id}">刪除這一筆</button>` : ''}`, async () => {
    if (!x && !val('ac-room')) throw new Error(T('請選擇房間'));
    if (rent) {
      const { p, body } = readPaymentFields(rent);
      const { billing } = await api('/api/payments', { method: 'POST', body: { ...body, room_id: Number(val('ac-room')), waive_rest: !$('#pay-waive-row').hidden && $('#pay-waive').checked } });
      toast(T`租金已入帳：${RentPeriods.text(p)} ${paidText(billing)}`);
    } else {
      const amount = Number(val('ac-amount'));
      if (!(amount > 0)) throw new Error(T('請輸入金額'));
      const date = val('ac-date');
      if (!date) throw new Error(T('請選擇日期'));
      // 舊資料沒填過日期、這次也沒改，就維持只有月份。
      const body = { ...(x && !x.item_date && date === dateAtOpen ? { year_month: x.year_month } : { item_date: date }), type: val('ac-type'), category: val('ac-category'), amount, note: val('ac-note'), ...(x ? {} : { room_id: Number(val('ac-room')) }) };
      await api(x ? `/api/accounts/${x.id}` : '/api/accounts', { method: x ? 'PUT' : 'POST', body });
      toast(T('已儲存'));
    }
    closeSheet(); await show(state.tab, true); refreshBadgesLater();
  });
  let turn = 0;
  const loadRent = async () => {
    const mine = ++turn, category = val('ac-category');
    const wanted = !x && val('ac-room') && val('ac-type') === 'income' && BILL_CATEGORIES.includes(category);
    const data = wanted ? await api(`/api/rent-periods?room_id=${val('ac-room')}`) : null;
    if (mine !== turn || !$('#ac-rent')) return;
    // 只收電費時，只列出真的有電費的那幾期。
    if (data && category === '電費') { data.periods = data.periods.filter(p => Number(p.electricity_fee) > 0); data.suggested = (data.periods.find(p => p.unpaid > 0) || data.periods[data.periods.length - 1])?.key; }
    rent = data?.periods.length ? data : null;
    $('#ac-rent').hidden = !rent; $('#ac-plain').hidden = Boolean(rent);
    $('#ac-rent').innerHTML = rent ? paymentFields(rent, rent.suggested) : '';
    if (rent) bindPaymentFields(rent, false, p => (category === '電費' ? Math.min(p.unpaid, p.electricity_fee) : p.unpaid));
  };
  $('#ac-type').addEventListener('change', () => { $('#ac-category').innerHTML = optionsHtml(categories(val('ac-type')), ''); guard(loadRent); });
  $('#ac-category').addEventListener('change', () => guard(loadRent));
  if (!x) $('#ac-room').addEventListener('change', () => guard(loadRent));
}

// ---------- 工務單 ----------
const ORDER_STATUS = { pending: T('待處理'), processing: T('處理中'), completed: T('已完成') };
const ORDER_TYPES = { repair: T('維修'), cleaning: T('清潔'), inspection: T('巡檢'), other: T('其他') };
const orderCard = x => T`<div class="bill" data-find="${esc([x.property_name, x.room_name, ORDER_TYPES[x.type], T.known(x.title), x.note].join(' '))}">
      <div class="bill-head"><div class="grow"><b>${esc(x.room_name)}</b><span class="t">${esc(x.property_name)}・${esc(ORDER_TYPES[x.type] || x.type)}</span></div><span class="badge ${x.status === 'completed' ? 'green' : 'orange'}">${esc(ORDER_STATUS[x.status] || x.status)}</span></div>
      <div class="bill-lines"><div><span>${esc(T.known(x.title) || '—')}</span><span class="nowrap">${Number(x.cost) > 0 ? money(x.cost) : ''}</span></div><div class="muted small"><span>日期 ${esc(x.date)}${x.completed_date ? T`　完成 ${esc(x.completed_date)}` : ''}</span></div>${x.note ? `<div class="muted small"><span class="order-note">${esc(T.known(x.note))}</span></div>` : ''}</div>
      <div class="bill-actions">${x.status === 'completed' ? '' : T`<button type="button" class="btn primary grow" data-do="order-done" data-id="${x.id}">做完了</button>`}<button type="button" class="btn ${x.status === 'completed' ? 'grow' : ''}" data-do="order-edit" data-id="${x.id}">修改</button></div></div>`;
async function renderTasks() {
  await loadProperties();
  setAppbar(T('工務單'), T('維修、清潔、巡檢與其他'));
  const all = await api(`/api/work-orders?${propertyQuery().slice(1)}`);
  const open = all.filter(x => x.status !== 'completed'), rows = state.taskView === 'open' ? open : all.filter(x => x.status === 'completed');
  $('#view').innerHTML = T`${backHtml}${propertyChips(true)}
    <button type="button" class="btn block" style="margin-bottom:12px" data-do="order-new">＋ 工務單</button>
    ${choiceHtml('task-view', [['open', T`還沒做完 ${open.length}`], ['done', T('已完成')]], state.taskView)}
    ${findHtml(T('搜尋房號、類型、內容'))}
    ${rows.map(orderCard).join('') || `<div class="empty">${state.taskView === 'open' ? T('沒有還沒做完的工務單') : T('還沒有完成的紀錄')}</div>`}`;
}

// ---------- 退租紀錄 ----------
async function renderMoveOuts() {
  setAppbar(T('退租紀錄'), T('每次退租的結算結果'));
  const rows = await api('/api/move-outs');
  const card = x => {
    const draft = x.settlement_status === 'draft', detail = MoveOutForm.describe(x);
    const charges = MoveOutForm.CHARGES.filter(([key]) => Number(x[key]) > 0).map(([key, label]) => T`<div><span>支　${label}</span><span>−${money(x[key])}</span></div>`).join('');
    return T`<div class="bill" data-find="${esc([x.property_name, x.room_name, x.tenant_name].join(' '))}">
      <div class="bill-head"><div class="grow"><b>${esc(x.room_name)}</b><span class="t">${esc(x.property_name)}</span><span class="t">${esc(x.tenant_name)}</span><small class="period-line">${esc(x.move_out_date)} 退租</small></div><span class="badge ${draft ? 'orange' : 'green'}">${draft ? T('待結算') : T('已結算')}</span></div>
      <div class="bill-lines"><div><span>收　押金</span><span>${money(x.deposit_amount)}</span></div>${charges}${Number(x.other_deduction) > 0 ? T`<div><span>支　其他扣款</span><span>−${money(x.other_deduction)}</span></div>` : ''}${detail ? `<div class="muted small"><span>${esc(detail)}</span></div>` : ''}
        <div class="total"><span>${x.balance_amount < 0 ? T('向房客收') : T('房客實收')}</span><span>${money(Math.abs(x.balance_amount ?? x.refund_amount))}</span></div>${x.note ? `<div class="muted small"><span>${esc(x.note)}</span></div>` : ''}</div>
      <div class="bill-actions">${draft ? T`<button type="button" class="btn primary grow" data-move-out="${x.room_id}">繼續結算</button>` : ''}<button type="button" class="btn ${draft ? '' : 'grow'}" data-tenant="${x.tenant_id}">房客資料</button></div></div>`;
  };
  $('#view').innerHTML = `${backHtml}${rows.length ? findHtml(T('搜尋房號、房客')) : ''}${rows.map(card).join('') || T('<div class="empty">還沒有退租紀錄。<br>要辦退租，請到「房間」點那一間。</div>')}`;
}

// ---------- 報表 ----------
const REPORT_TYPES = [['monthly_billing', T('每月報帳總表')], ['account_items', T('每月收支明細')], ['unpaid', T('欠費／短繳清單')], ['leases_expiring', T('合約到期明細')], ['move_ins', T('入住明細')], ['move_outs', T('退租明細')], ['work_orders', T('工務單明細')], ['work_orders_open', T('還沒做完的工務單')], ['deposits', T('押金收退明細')]];
const REPORT_WORDS = { active: T('有效'), expiring: T('快到期'), renewed: T('已續約'), ended: T('已結束'), cancelled: T('已取消'), settled: T('已結算'), draft: T('待結算'), ...ORDER_STATUS, ...ORDER_TYPES };
const REPORT_MAIN = ['未繳金額', '應繳金額', '金額', '實退金額', '費用', '月租'];
async function renderReports() {
  await loadProperties();
  setAppbar(T('報表'), T('點一列看完整內容'));
  const query = `type=${state.reportType}&ym=${state.ym}${propertyQuery()}`;
  const data = await api(`/api/reports?${query}`);
  const at = names => data.columns.findIndex(name => names.includes(name));
  const property = at(['房源']), room = at(['房號']), tenant = at(['房客姓名', '房客']), extra = at(['項目', '標題', '內容', '任務類型']);
  const main = data.columns.indexOf(REPORT_MAIN.find(name => data.columns.includes(name) && (name !== '未繳金額' || state.reportType === 'unpaid')));
  const word = value => (typeof value === 'string' && Object.hasOwn(REPORT_WORDS, value) ? REPORT_WORDS[value] : T.server(value));
  const cell = (value, column) => (/金額|押金|租金|月租|電費|水費|費用|扣款|補繳|合計|調整/.test(column) && typeof value === 'number' ? signed(value) : String(word(value) ?? ''));
  const row = values => `<details class="card report" data-find="${esc(values.map(word).join(' '))}"><summary><span class="grow"><b>${esc(values[room])}</b> <span class="muted small">${esc([values[property], values[tenant], extra < 0 ? '' : word(values[extra])].filter(Boolean).join(T('｜')))}</span></span>${main < 0 ? '' : `<span class="nowrap">${cell(values[main], data.columns[main])}</span>`}</summary>
      ${values.map((value, i) => ([property, room, tenant].includes(i) || value === '' || value === null ? '' : `<div class="kv"><span>${esc(T.server(data.columns[i]))}</span><span>${esc(cell(value, data.columns[i]))}</span></div>`)).join('')}</details>`;
  $('#view').innerHTML = T`${backHtml}${fieldHtml(T('報表'), selectHtml('rp-type', REPORT_TYPES, state.reportType))}${propertyChips(true)}${monthHtml()}
    ${data.rows.length ? findHtml(T('搜尋房號、房客')) : ''}
    <p class="muted small">共 ${data.rows.length} 筆</p>
    ${data.rows.map(row).join('') || T('<div class="empty">沒有資料</div>')}
    <div class="stack"><a class="btn block" href="/api/export/report?${query}" download>匯出這份報表（CSV）</a><a class="btn block" href="/api/export/rooms" download>匯出房間清單（CSV）</a></div>`;
  $('#rp-type').addEventListener('change', event => { state.reportType = event.target.value; show('reports'); });
}

// ---------- 匯入電費表（XLSX） ----------
let importData = null;
const importRange = x => (x.periodStartYm ? T`${x.periodStartYm}～${x.periodEndYm}，${x.billingYm} 收款` : T('看不出期間'));
async function renderImport() {
  const properties = await loadProperties();
  setAppbar(T('匯入電費表'), T('從 Excel 一次帶入整棟的度數'));
  importData = null;
  const selected = state.propertyId || properties[0]?.id || '', now = localDate().slice(0, 7);
  $('#view').innerHTML = `${backHtml}
    ${properties.length ? T`${fieldHtml(T('房子'), selectHtml('im-property', properties.map(p => [p.id, p.name]), selected))}
    ${fieldHtml(T('Excel 檔案'), '<input id="im-file" type="file" accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel">', T('選好就會先列出內容給你看，按「確認匯入」才會寫入'))}
    <details class="card report"><summary><span class="grow">其他選項</span></summary>
      <p class="muted small">工作表自己有寫期間時，會用工作表上的。</p>
      <div class="two">${fieldHtml(T('用電期間 從'), inputHtml('im-start', 'month', now))}${fieldHtml(T('到'), inputHtml('im-end', 'month', now))}</div>
      <div class="two">${fieldHtml(T('收款月份'), inputHtml('im-billing', 'month', now))}${fieldHtml(T('電費單價（元／度）'), numberInput('im-rate', ''), T('留白用房子設定的'))}</div>
      <label class="card check-card"><input type="checkbox" id="im-force"><span><b>偶數月也要收這批電費</b><small class="muted">平常只有奇數月收電費</small></span></label></details>
    <div id="im-result"></div><h2>以前匯入過的</h2><div id="im-history"></div>` : T('<div class="empty">請先到「房間」新增房子</div>')}`;
  if (!properties.length) return;
  $('#im-file').addEventListener('change', () => guard(() => previewImport()));
  $('#im-property').addEventListener('change', () => guard(async () => { $('#im-result').innerHTML = ''; await loadImportHistory(); if ($('#im-file').files[0]) await previewImport(); }));
  await loadImportHistory();
}
async function previewImport(sheetName = '') {
  const file = $('#im-file').files[0];
  if (!file) throw new Error(T('請先選擇 Excel 檔案'));
  $('#im-result').innerHTML = T('<div class="empty">讀取中…</div>');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
    drawImport(await api('/api/electricity/import/preview', { method: 'POST', body: { filename: file.name, file_base64: btoa(binary), property_id: Number(val('im-property')), mode: sheetName ? 'manual' : 'latest_unimported', sheet_name: sheetName,
      period_start_ym: val('im-start'), period_end_ym: val('im-end'), billing_ym: val('im-billing'), unit_price: val('im-rate') === '' ? undefined : Number(val('im-rate')), force_in_billing: $('#im-force').checked } }));
  } catch (error) { $('#im-result').innerHTML = ''; throw error; }
}
const importRow = row => T`<div class="kv"><span>${esc(row.roomNumber || '—')}　<small>${row.previousReading ?? '—'} → ${row.currentReading ?? '—'}${row.usageKwh == null ? '' : T`，${row.usageKwh} 度`}</small></span><span class="${row.importable ? '' : 'amount out'}">${row.importable ? money(row.computedAmount) : esc(row.errors?.map(T.server).join(T('；')) || T.server(row.statusLabel) || T('不能匯入'))}</span></div>`;
function drawImport(data) {
  importData = data;
  const s = data.summary || {}, sheets = (data.sheets || []).filter(x => x.recognized), selected = data.selectedSheet?.sheetName || '';
  const picker = sheets.length > 1 || !data.batchId ? fieldHtml(T('工作表'), selectHtml('im-sheet', [...(selected ? [] : [['', T('請選擇')]]), ...sheets.map(x => [x.sheetName, T`${x.sheetName}｜${x.billingYm || '—'} 收款${x.alreadyImported ? T('｜已匯入過') : ''}`])], selected)) : '';
  $('#im-result').innerHTML = T`<h2>要匯入的內容</h2>${picker}
    ${data.batchId ? T`<div class="card"><div class="kv"><span>${esc(selected)}</span><span>${esc(importRange(data))}</span></div><div class="kv"><span>可以匯入</span><span>${s.validRows} 間${s.updateRows ? T`（其中 ${s.updateRows} 間已經有度數）` : ''}</span></div>${s.invalidRows ? T`<div class="kv"><span>不能匯入</span><span class="amount out">${s.invalidRows} 列</span></div>` : ''}</div>
      <div class="card">${data.rows.map(importRow).join('')}</div>
      ${s.updateRows ? fieldHtml(T('已經有度數的房間'), selectHtml('im-duplicate', [['skip', T('保留原本的，不要蓋掉')], ['overwrite', T('用這份 Excel 蓋掉')]], 'skip')) : ''}
      <button type="button" class="btn primary block" data-do="import-commit"${s.validRows ? '' : ' disabled'}>確認匯入</button>`
    : `<div class="card muted">${data.noNewSheet ? T('這個檔案的工作表都匯入過了。要重新匯入，請從上面選一張。') : T('請從上面選一張工作表。')}</div>`}`;
  $('#im-sheet')?.addEventListener('change', event => { if (event.target.value) guard(() => previewImport(event.target.value)); });
}
async function commitImport() {
  const overwrite = val('im-duplicate') === 'overwrite';
  if (!confirm(overwrite ? T('會蓋掉這些房間原本的度數，確定匯入？') : T('確定匯入？'))) return;
  const { summary } = await api('/api/electricity/import/commit', { method: 'POST', body: { batch_id: importData.batchId, duplicate_action: overwrite ? 'overwrite' : 'skip' } });
  toast(T`匯入完成：新增 ${summary.importedRows} 間、更新 ${summary.updatedRows} 間、略過 ${summary.skippedRows} 間`);
  await show('import'); refreshBadgesLater();
}
async function loadImportHistory() {
  const rows = (await api(`/api/electricity/import/batches?property_id=${val('im-property')}`)).filter(x => x.status === 'committed');
  $('#im-history').innerHTML = rows.length ? `<div class="card">${rows.map(x => T`<button type="button" class="menu-item" data-do="import-batch" data-id="${x.id}"><span>${esc(x.sheet_name || x.source_file_name)}<small>${esc(importRange(x))}｜匯入 ${x.imported_count ?? 0} 間｜${esc(x.committed_at || '')}</small></span><span class="muted">›</span></button>`).join('')}</div>` : T('<div class="empty">還沒有匯入過</div>');
}
async function openImportBatch(id) {
  const { batch, rows } = await api(`/api/electricity/import/batches/${id}`);
  openSheet(batch.sheet_name || T('匯入紀錄'), `<div class="card small muted">${esc(batch.source_file_name || batch.filename)}<br>${esc(importRange(batch))}</div><div class="card">${rows.map(importRow).join('')}</div>`, async () => {
    const data = await api(`/api/electricity/import/batches/${id}/reimport-preview`, { method: 'POST', body: {} });
    closeSheet(); drawImport(data); $('#im-result').scrollIntoView();
  }, T('重新匯入'));
}

// ---------- 設定 ----------
async function renderSettings() {
  setAppbar(T('設定'), T('語言、提醒、預設值、Telegram'));
  const s = await api('/api/settings');
  const tokenSet = s.telegram_bot_token_set === '1';
  $('#view').innerHTML = T`${backHtml}<h2>語言 Language</h2>${choiceHtml('language', [['zh', '中文'], ['en', 'English']], T.lang)}<p class="small muted">只改這台裝置的畫面和匯出的 CSV 檔。公告單的語言在公告單頁面選，Telegram 的在 Telegram 設定選。</p><h2>提醒與預設值</h2><div class="card">
      <div class="two">${fieldHtml(T('合約到期前幾天告知'), numberInput('st-notify', s.lease_notify_days || 30), T('填 0 就不告知'))}${fieldHtml(T('偶數月幾號起提醒抄表'), numberInput('st-meter', s.meter_remind_day || 25))}</div>
      <div class="two">${fieldHtml(T('預設電費單價'), numberInput('st-rate', s.default_electricity_rate), T('元／度'))}${fieldHtml(T('預設每月繳租日'), numberInput('st-due', s.default_rent_due_day))}</div>
      <button type="button" class="btn primary block" data-do="settings-save">儲存</button></div>
    <h2>Telegram 通知</h2><div class="card">
      <details class="report" style="margin-bottom:12px"><summary><span class="grow">第一次怎麼設定</span></summary><ol class="small muted steps"><li>在 Telegram 搜尋 @BotFather，傳 /newbot 建立機器人，取得 Bot Token。</li><li>把 Token 貼到下面，再到 Telegram 對你的機器人按「開始」。</li><li>按「偵測 Chat ID」→「儲存」→「傳送測試訊息」。</li></ol></details>
      ${fieldHtml('Bot Token', inputHtml('tg-token', 'password', '', `autocomplete="off" placeholder="${tokenSet ? T`已設定（${esc(s.telegram_bot_token_hint)}），要換才輸入` : T('例如 123456789:AAxxxxxxxx')}"`))}
      ${fieldHtml('Chat ID', inputHtml('tg-chat', 'text', s.telegram_chat_id || '', 'autocomplete="off"'))}
      <button type="button" class="btn block sm" data-do="tg-detect" style="margin-bottom:12px">偵測 Chat ID</button>
      <div class="two">${fieldHtml(T('每日推播'), selectHtml('tg-enabled', [['1', T('啟用')], ['0', T('停用')]], s.telegram_enabled || '0'))}${fieldHtml(T('推播時間'), inputHtml('tg-time', 'time', s.telegram_notify_time || '09:00'))}</div>
      ${fieldHtml(T('訊息內容'), selectHtml('tg-names', [['1', T('包含房客姓名')], ['0', T('只顯示房號')]], s.telegram_include_names ?? '1'))}
      ${fieldHtml(T('訊息語言'), selectHtml('tg-lang', [['zh', '中文'], ['en', 'English']], s.telegram_lang || (tokenSet ? 'zh' : T.lang)))}
      ${s.telegram_last_error ? T`<p class="small amount out">上次推播失敗：${esc(s.telegram_last_error)}</p>` : ''}
      <button type="button" class="btn primary block" data-do="tg-save">儲存</button>
      <div class="two" style="margin-top:10px"><button type="button" class="btn sm" data-do="tg-test">傳送測試訊息</button><button type="button" class="btn sm" data-do="tg-send">推播目前的提醒</button></div>
      ${tokenSet ? T('<button type="button" class="btn block sm danger" data-do="tg-clear" style="margin-top:10px">移除 Token</button>') : ''}</div>
    <h2>程式版本</h2><div class="card" id="version-info"></div>`;
  SiteTools.mountVersion($('#version-info'));
}
const saveTelegram = () => api('/api/settings', { method: 'PUT', body: { telegram_chat_id: val('tg-chat'), telegram_enabled: val('tg-enabled'), telegram_notify_time: val('tg-time') || '09:00', telegram_include_names: val('tg-names'), telegram_lang: val('tg-lang'), ...(val('tg-token') && { telegram_bot_token: val('tg-token') }) } });

// ---------- 備份 ----------
async function renderBackup() {
  setAppbar(T('備份'), '');
  const b = await api('/api/backups'), latest = b.files[0];
  $('#view').innerHTML = T`${backHtml}${b.cloud ? T('<h2>自動備份到指定資料夾</h2><div class="card" id="device-backup"></div><h2>電腦背景備份（不用開網頁）</h2><div class="card" id="pc-backup"></div>') : T`<h2>自動備份</h2><div class="card">
      <div class="kv"><span>每天自動備份</span><span>${b.auto_backup ? T`${esc(b.time)}，保留 ${b.keep} 份` : T('已關閉')}</span></div><div class="kv"><span>最近一份</span><span>${latest ? esc(latest.modified) : T('尚無')}</span></div>
      <button type="button" class="btn block sm" data-do="backup-now" style="margin-top:10px">立即備份</button></div>`}
    <h2>備份檔</h2><div class="card">
      ${b.cloud ? T('<p class="small muted" style="margin-top:0">資料存在 Cloudflare 雲端，誤刪時可還原到 30 天內任一時間。</p>') : ''}
      <div class="stack" style="margin-top:0"><a class="btn block" href="/api/admin/export" download data-do="backup-file">下載完整備份檔</a>
      <button type="button" class="btn block danger" data-do="restore">從備份檔還原…</button></div>
      <p class="small muted">備份檔含房客個資，請妥善保存。還原會取代目前所有資料。</p><input type="file" id="restore-file" accept=".json,application/json" hidden></div>
    <h2>數字對不上時</h2><div class="card"><button type="button" class="btn block" data-do="recompute">重新計算全部資料</button><p class="small muted">平常會自動算，不用按。</p></div>`;
  $('#restore-file').addEventListener('change', event => guard(() => restoreBackup(event.target)));
  if (b.cloud) { await SiteTools.mountBackup($('#device-backup'), { api, toast }); await PcBackup.mount($('#pc-backup'), { api, toast }); }
}
async function restoreBackup(picker) {
  const file = picker.files[0];
  if (!file) return;
  const backup = await SiteTools.readBackup(file).finally(() => { picker.value = ''; });   // 有設密碼的會先問密碼
  if (!backup) return;
  const count = name => (backup.tables[name] || []).length;
  if (!confirm(T`確定要用這份備份取代目前「所有」資料嗎？\n\n備份時間：${backup.exported_at || T('不明')}\n內容：${count('properties')} 間房子、${count('rooms')} 個房間、${count('leases')} 份租約\n\n目前的資料會被整個換掉。`)) return;
  const { imported } = await api('/api/admin/import', { method: 'POST', body: { confirm: 'REPLACE', backup } });
  toast(T`還原完成：${imported.rooms || 0} 個房間、${imported.leases || 0} 份租約`);
  setTimeout(() => location.reload(), 1200);
}

// ---------- 房間設定、房間紀錄 ----------
async function openRoomSettings(id) {
  const [room, properties] = await Promise.all([api(`/api/rooms/${id}`), loadProperties()]);
  openSheet(T`${room.name}｜房間設定`, `
    <div class="two">${fieldHtml(T('房號'), inputHtml('rs-name', 'text', room.name, 'autocomplete="off"'), '', true)}${fieldHtml(T('房子'), selectHtml('rs-property', properties.map(p => [p.id, p.name]), room.property_id))}</div>
    ${fieldHtml(T('房間狀態'), selectHtml('rs-status', [['', T('自動判斷')], ['cleaning', T('待打掃')], ['repairing', T('待修繕')], ['inactive', T('停用')]], room.status_override || ''), T('平常選「自動判斷」就好'))}
    ${fieldHtml(T('房間備註'), `<textarea id="rs-note">${esc(room.note || '')}</textarea>`)}
    ${fieldHtml(T('電費'), selectHtml('rs-power', [['0', T('專用電表（要抄表）')], ['1', T('台電帳單（度數只做紀錄）')]], Number(room.own_power) ? '1' : '0'), T('店面這類直接收到台電帳單的，選第二個'))}
    ${room.lease_id ? '' : T`<button type="button" class="btn block danger" data-delete-room="${room.id}">刪除房間</button>`}`, async () => {
    if (!val('rs-name')) throw new Error(T('請輸入房號'));
    await api(`/api/rooms/${room.id}`, { method: 'PUT', body: { name: val('rs-name'), property_id: Number(val('rs-property')), status_override: val('rs-status'), note: val('rs-note'), own_power: Number(val('rs-power')) } });
    closeSheet(); toast(T('已儲存')); await show(state.tab, true);
  });
}
// 台電帳單度數：只做紀錄，可以一次補登多期（欄位與算法在 power-log.js）。
async function openPowerLog(id) {
  const info = await api(`/api/rooms/${id}/power-logs`);
  let form;
  openSheet(T`${info.room_name}｜台電帳單度數`, PowerLog.html(info), async () => {
    await api(`/api/rooms/${id}/power-logs`, { method: 'PUT', body: form.body() });
    closeSheet(); toast(T('台電帳單度數已儲存')); await show(state.tab, true);
  });
  form = PowerLog.bind(info);
}
async function openRoomHistory(id) {
  const r = await api(`/api/rooms/${id}`);
  // 空房的月份系統也會開一張 0 元帳單備用，不列出來。
  const bills = r.billings.filter(x => x.tenant_id || x.period_start || Number(x.due_amount) || Number(x.paid_amount));
  const bill = x => T`<div class="kv"><span>${esc(x.period_start ? RentPeriods.text(x) : x.ym)}<small>${esc(x.tenant_name || '')}　應繳 ${money(x.due_amount)}，已收 ${money(x.paid_amount)}</small></span><span class="nowrap">${statusBadge(x.payment_status)}${x.period_start && (x.skipped || Number(x.unpaid_amount) > 0) ? `<button type="button" class="btn sm mini" data-do="skip" data-id="${x.id}" data-room-id="${r.id}" data-value="${x.skipped ? 0 : 1}">${x.skipped ? T('恢復') : T('跳過')}</button>` : ''}</span></div>`;
  const pay = x => T`<div class="kv"><span>${esc(x.payment_date)}　${esc(METHOD_LABELS[x.method] || x.method)}<small>${esc([RentPeriods.text(x) || x.year_month, x.tenant_name, x.note].filter(Boolean).join(T('｜')))}</small></span><span class="nowrap">${money(x.amount)}<button type="button" class="btn sm mini" data-edit-payment="${x.id}">改</button></span></div>`;
  const lease = x => T`<div class="kv"><span>${esc(x.start_date)} ～ ${esc(x.ended_date || x.end_date)}<small>月租 ${money(x.monthly_rent)}，${esc(REPORT_WORDS[x.status] || x.status)}</small></span><span class="nowrap">${esc(x.tenant_name)}<button type="button" class="btn sm mini" data-tenant="${x.tenant_id}">資料</button></span></div>`;
  const order = x => T`<div class="kv"><span>${esc(T.known(x.title) || '—')}<small>${esc(x.date)}　${esc(ORDER_TYPES[x.type] || x.type)}　${esc(ORDER_STATUS[x.status] || x.status)}</small></span><span>${money(x.cost)}</span></div>`;
  const part = (title, rows, html) => (rows.length ? `<div class="section-title">${title}</div><div class="card history">${rows.map(html).join('')}</div>` : '');
  openSheet(T`${r.property_name} ${r.name}｜紀錄`, part(T('每一期帳單'), bills, bill) + part(T('收款'), r.payments, pay) + part(T('租約'), r.leases, lease) + part(T('工務單'), r.orders, order) || T('<div class="empty">這間房還沒有紀錄</div>'), null);
}

// ---------- 這些頁面的按鈕 ----------
const pageActions = {
  month: d => { state.ym = shiftYm(state.ym, Number(d.step)); return show(state.tab); },
  'account-type': d => { state.accountType = d.value; return show('accounts', true); },
  account: d => openAccountRow(d.id),
  'account-new': () => openAccountSheet(),
  'account-delete': async d => { if (!confirm(T('確定刪除這一筆？'))) return; await api(`/api/accounts/${d.id}`, { method: 'DELETE' }); closeSheet(); toast(T('已刪除')); await show(state.tab, true); },
  language: d => { if (d.value !== T.lang) T.set(d.value); },
  theme: d => { RentTheme.set(d.value); return show('more', true); },
  'task-view': d => { state.taskView = d.value; return show('tasks'); },
  'order-new': async d => openOrderSheet({ room: d.for ? await api(`/api/rooms/${d.for}`) : null }),
  'order-edit': d => openOrderSheet({ id: d.id }),
  'order-done': d => openOrderSheet({ id: d.id, done: true }),
  'order-delete': async d => { if (!confirm(T('確定刪除這張工務單？'))) return; await api(`/api/work-orders/${d.id}`, { method: 'DELETE' }); closeSheet(); toast(T('已刪除')); await show(state.tab, true); },
  'import-commit': () => commitImport(),
  'import-batch': d => openImportBatch(d.id),
  'settings-save': async () => { await api('/api/settings', { method: 'PUT', body: { lease_notify_days: val('st-notify') || 30, meter_remind_day: val('st-meter') || 25, default_electricity_rate: val('st-rate'), default_rent_due_day: val('st-due') } }); toast(T('設定已儲存')); refreshBadges(); },
  'tg-save': async () => { await saveTelegram(); toast(T('Telegram 設定已儲存')); await show('settings', true); },
  'tg-detect': async () => {
    const { chats } = await api('/api/telegram/detect-chat', { method: 'POST', body: { token: val('tg-token') } });
    if (!chats.length) throw new Error(T('還沒偵測到：請先在 Telegram 對你的機器人按「開始」，再按一次'));
    const chat = chats[chats.length - 1];
    $('#tg-chat').value = chat.id; toast(T`已偵測到：${chat.name || chat.id}，請按「儲存」`);
  },
  'tg-test': async () => { await saveTelegram(); await api('/api/telegram/test', { method: 'POST', body: {} }); toast(T('測試訊息已送出，請看 Telegram')); },
  'tg-send': async () => { await saveTelegram(); const result = await api('/api/telegram/send-now', { method: 'POST', body: {} }); toast(result.sent ? T`已推播 ${result.count} 項提醒` : T('目前沒有需要提醒的事項')); },
  'tg-clear': async () => { if (!confirm(T('確定移除 Bot Token？移除後就不會再推播。'))) return; await api('/api/settings', { method: 'PUT', body: { telegram_bot_token_clear: true, telegram_enabled: '0' } }); toast(T('已移除')); await show('settings', true); },
  'backup-now': async () => { const result = await api('/api/backups', { method: 'POST', body: {} }); toast(T`已備份：${result.name}`); await show('backup', true); },
  restore: () => $('#restore-file').click(),
  recompute: async () => { await api('/api/admin/recompute', { method: 'POST', body: {} }); toast(T('已重新計算')); refreshBadges(); },
  'room-settings': d => openRoomSettings(d.id),
  'room-history': d => openRoomHistory(d.id),
  'power-log': d => openPowerLog(d.id),
  // 從合約畫面過來：先把合約存好，剛填的起始度數才不會不見。
  'contract-power-log': async d => { await sheetSave(); await openPowerLog(d.id); },
  skip: async d => { await api(`/api/billing/${d.id}`, { method: 'PUT', body: { skipped: d.value === '1' } }); toast(d.value === '1' ? T('這一期已跳過，不算未繳') : T('這一期恢復計算')); await openRoomHistory(d.roomId); refreshBadgesLater(); },
  'house-delete': async d => {
    const p = state.properties.find(x => x.id === Number(d.id));
    if (!confirm(T`確定刪除「${p.name}」和裡面所有房間？`) || !await deleteWithHistory(`/api/properties/${p.id}`, p.name)) return;
    closeSheet(); toast(T('已刪除')); await show('rooms');
  },
  'tenant-archive': async d => { await api(`/api/tenants/${d.id}/archive`, { method: 'POST', body: { archived: d.value === '1', reason: T('手動封存') } }); closeSheet(); toast(d.value === '1' ? T('已封存') : T('已解除封存')); },
  'tenant-delete': async d => { if (!confirm(T('確定刪除這位房客？\n\n只能刪除沒有任何帳務的資料，刪除後不能復原。'))) return; await api(`/api/tenants/${d.id}`, { method: 'DELETE' }); closeSheet(); toast(T('已刪除')); await show(state.tab, true); },
  'lease-delete': async d => { if (!confirm(T('確定刪除這份租約？\n\n只能刪除沒有任何帳務的租約，刪除後不能復原。'))) return; await api(`/api/leases/${d.id}`, { method: 'DELETE' }); closeSheet(); toast(T('已刪除')); await show(state.tab, true); },
};
document.addEventListener('click', event => {
  const button = event.target.closest('[data-do]');
  if (button && pageActions[button.dataset.do]) guard(() => pageActions[button.dataset.do](button.dataset));
});
