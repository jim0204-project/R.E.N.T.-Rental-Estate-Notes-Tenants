// 退租結算表：電腦版與手機版共用同一份欄位與算法，外觀由各自傳入的 ui 決定。
// 一律用房客的角度算，最後由房客簽收：收＝房客拿到的（押金、答應給的費用），支＝房客要付的（欠租、電費、清潔費…）。
// 結算 = 收 − 支。正數是房客實收（可以比押金多），負數是要當場跟房客收的。
(function () {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const money = value => `$${(Math.round((Number(value) || 0) * 100) / 100).toLocaleString('en-US')}`;
  const round2 = value => Math.round(value * 100) / 100;
  const CHARGES = [['unpaid_rent', T('欠繳的房租與費用')], ['unpaid_electricity', T('最後一期電費')], ['repair_deduction', T('修繕費')], ['cleaning_fee', T('清潔費')]];
  const text = id => $(`#${id}`).value.trim();
  const amount = id => Number(text(id)) || 0;
  const slash = date => String(date || '').replace(/-/g, '/');
  const itemHtml = (item = {}) => T`<div class="mo-item field form-row"><select data-mo="type" aria-label="收或支"><option value="give"${item.type === 'give' ? ' selected' : ''}>收</option><option value="charge"${item.type === 'give' ? '' : ' selected'}>支</option></select>
    <input data-mo="label" type="text" value="${esc(item.label || '')}" placeholder="項目，例如：最後幾天租金" autocomplete="off"><input data-mo="amount" type="text" inputmode="decimal" value="${esc(item.amount || '')}" placeholder="金額" autocomplete="off">
    <button type="button" data-mo-remove aria-label="刪除這一項">✕</button></div>`;

  function html(info, ui) {
    const old = info.draft || {};
    const items = [...(old.items || []), ...(old.other_deduction > 0 ? [{ type: 'charge', label: T('其他扣款'), amount: old.other_deduction }] : [])];
    return [
      ui.field(T('退租日期'), ui.date('mo-date', old.move_out_date || info.date)),
      ui.section(T('最後一期用電'), info.meter.own_power ? T('台電帳單：度數只做紀錄，不會自動算電費') : T('輸入退租當天的電表度數，電費自動算')),
      ui.field(T('上次抄表度數'), ui.number('mo-meter-prev', info.meter.value ?? '')),
      ui.field(T('退租當天度數'), ui.number('mo-meter-curr', old.final_meter_reading ?? '')),
      ui.info('mo-meter-info'),
      ui.section(T('收'), T('房客拿回的')),
      ui.field(T('押金'), ui.number('mo-deposit', old.deposit_amount ?? info.deposit_amount), T('簽約時收的')),
      ui.section(T('支'), T('房客要付的，沒有的項目留 0')),
      ...CHARGES.map(([key, label]) => ui.field(label, ui.number(`mo-${key}`, old[key] ?? (key === 'unpaid_rent' ? info.unpaid_total : 0)))),
      ui.info('mo-unpaid-info'),
      ui.section(T('其他收支'), T('以房客的角度：收＝房客拿到，支＝房客要付。可以加很多項')),
      `<div id="mo-items" class="form-wide">${(items.length ? items : [{}]).map(itemHtml).join('')}</div>`,
      T`<div class="form-wide mo-add"><button type="button" class="btn small sm" id="mo-add">＋ 再加一項</button></div>`,
      ui.field(T('說明'), T`<textarea id="mo-note" placeholder="例如：沙發修理費 1,500">${esc(old.note || '')}</textarea>`),
      '<div class="mo-result form-wide" id="mo-result"></div>',
    ].join('');
  }

  // load(date)：換退租日期時重新查那一天為止的欠款。
  function bind(info, load) {
    let unpaid = info, filledFee = null;
    const meter = info.meter;
    const rows = () => [...document.querySelectorAll('#mo-items .mo-item')].map(row => Object.fromEntries([...row.querySelectorAll('[data-mo]')].map(el => [el.dataset.mo, el.value.trim()])));
    const sums = () => {
      const deposit = amount('mo-deposit'), list = rows();
      const sum = type => list.filter(item => item.type === type).reduce((total, item) => total + (Number(item.amount) || 0), 0);
      const charge = CHARGES.reduce((total, [key]) => total + amount(`mo-${key}`), 0) + sum('charge'), give = sum('give');
      return { deposit, charge: round2(charge), give: round2(give), left: round2(deposit - charge + give) };
    };
    const outcome = left => (left > 0 ? T`房客實收 ${money(left)}` : left < 0 ? T`要當場跟房客收 ${money(-left)}` : T('剛好結清，不用收也不用退'));
    const show = () => {
      const { deposit, left } = sums();
      // 一筆一筆列出來，跟房客對帳、簽收時照著唸。
      const lines = [[true, T('押金'), deposit], ...CHARGES.map(([key, label]) => [false, label, amount(`mo-${key}`)]),
        ...rows().map(item => [item.type === 'give', item.label || T('其他'), Number(item.amount) || 0])].filter(line => line[2] > 0);
      $('#mo-result').innerHTML = lines.map(([gets, label, value]) => `<div><span><i class="${gets ? 'in' : 'out'}">${gets ? T('收') : T('支')}</i>${esc(label)}</span><span>${gets ? '+' : '−'}${money(value)}</span></div>`).join('')
        + T`<div class="total"><span>結算</span><b class="${left >= 0 ? 'positive' : 'negative'}">${left < 0 ? '−' : ''}${money(Math.abs(left))}</b></div><small>${outcome(left)}</small>`;
      const bills = unpaid.unpaid_bills.map(bill => T`${Number(bill.ym.slice(5))} 月${bill.meter_only ? T('電費') : ''} ${money(bill.unpaid_amount)}`).join(T('、')), less = round2(unpaid.unpaid_total - amount('mo-unpaid_rent'));
      $('#mo-unpaid-info').textContent = unpaid.unpaid_total > 0 ? T`帳上未繳：${bills}${less > 0 ? T`。少收的 ${money(less)} 完成退租後不再列為未繳` : ''}` : T('帳上沒有欠款');
    };
    const usage = () => (text('mo-meter-curr') === '' || text('mo-meter-prev') === '' ? null : round2(Number(text('mo-meter-curr')) - Number(text('mo-meter-prev'))));
    const showMeter = () => {
      const used = usage(), box = $('#mo-meter-info');
      const source = { previous_reading: T`上次是 ${slash(meter.date)} 抄的`, lease_initial: T('還沒抄過表，用合約的起始電表度數'), move_out: T`上次是 ${slash(meter.date)} 前一位房客退租時抄的`, power_log: T`上次是 ${slash(meter.ym)} 台電帳單的度數` }[meter.source] || T('還沒有抄表紀錄，請自己輸入上次度數');
      box.textContent = used == null ? source : used < 0 ? T`退租當天度數比上次少 ${-used} 度，請確認` : meter.own_power ? T`用 ${used} 度，由房客自己繳台電，不算進結算（${source}）` : T`用 ${used} 度 × ${meter.rate} 元 = ${money(used * meter.rate)}（${source}）`;
      box.classList.toggle('warn', used < 0);
    };
    const fillFee = () => {
      const used = usage();
      if (!meter.own_power && (used != null || filledFee !== null)) { filledFee = String(used > 0 ? round2(used * meter.rate) : 0); $('#mo-unpaid_electricity').value = filledFee; }
      showMeter(); show();
    };
    ['mo-meter-prev', 'mo-meter-curr'].forEach(id => $(`#${id}`).addEventListener('input', fillFee));
    ['mo-deposit', ...CHARGES.map(([key]) => `mo-${key}`)].forEach(id => $(`#${id}`).addEventListener('input', show));
    $('#mo-items').addEventListener('input', show);
    $('#mo-items').addEventListener('click', event => { if (event.target.closest('[data-mo-remove]')) { event.target.closest('.mo-item').remove(); show(); } });
    $('#mo-add').addEventListener('click', () => { $('#mo-items').insertAdjacentHTML('beforeend', itemHtml()); $('#mo-items .mo-item:last-child [data-mo="label"]').focus(); });
    $('#mo-date').addEventListener('change', async () => {
      const date = text('mo-date');
      if (!date) return;
      const next = await load(date).catch(() => null);
      if (!next || !$('#mo-date') || text('mo-date') !== date) return;
      if (amount('mo-unpaid_rent') === unpaid.unpaid_total) $('#mo-unpaid_rent').value = next.unpaid_total;
      unpaid = next; show();
    });
    showMeter(); show();
    return {
      // 送出前檢查，回傳要存的內容；有問題就丟出訊息。
      body() {
        if (!text('mo-date')) throw new Error(T('請輸入退租日期'));
        const numbers = { 'mo-deposit': T('押金'), 'mo-meter-prev': T('上次抄表度數'), 'mo-meter-curr': T('退租當天度數'), ...Object.fromEntries(CHARGES.map(([key, label]) => [`mo-${key}`, label])) };
        for (const [id, label] of Object.entries(numbers)) if (!(Number(text(id)) >= 0)) throw new Error(T`「${label}」請輸入數字`);
        if (!meter.own_power && text('mo-meter-curr') !== '' && text('mo-meter-prev') === '') throw new Error(T('請輸入上次抄表度數，才能算最後一期電費'));
        if (usage() < 0) throw new Error(T('退租當天度數比上次抄表少，請確認'));
        const items = rows().filter(item => item.label || item.amount);
        for (const item of items) if (!(Number(item.amount) > 0)) throw new Error(T`其他收支「${item.label || T('未命名')}」請輸入金額`);
        return { lease_id: info.lease_id, move_out_date: text('mo-date'), final_meter_reading: text('mo-meter-curr'), deposit_amount: amount('mo-deposit'), ...Object.fromEntries(CHARGES.map(([key]) => [key, amount(`mo-${key}`)])), other_deduction: 0,
          items: items.map(item => ({ ...item, amount: Number(item.amount) })), note: text('mo-note'), settle: true, waive_unpaid: true };
      },
      summary: () => T`${info.property_name} ${info.room_name}｜${info.tenant_name}\n${outcome(sums().left)}`,
    };
  }
  // 退租紀錄用的一行字：其他收支與電表度數。
  const describe = row => [...(row.items || []).map(item => `${item.type === 'give' ? T('收') : T('支')} ${item.label} ${money(item.amount)}`), ...(row.final_meter_reading == null ? [] : [T`電表 ${row.final_meter_reading}`])].join(T('、'));
  window.MoveOutForm = { html, bind, describe, CHARGES };
})();
