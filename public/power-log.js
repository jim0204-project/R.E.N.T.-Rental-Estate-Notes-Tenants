// 台電帳單度數：電費由房客直接繳台電的房間，每次帳單的度數記在這裡（電腦版與手機版共用）。
// 只做紀錄：不進帳單、收支、報表與電費公告單，也不會提醒要抄。可以一次補登很多期。
(function () {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const round2 = value => Math.round(value * 100) / 100;
  const shift = (ym, months) => { const [y, m] = ym.split('-').map(Number), n = y * 12 + m - 1 + months; return `${Math.floor(n / 12)}-${String(n % 12 + 1).padStart(2, '0')}`; };
  const monthText = ym => T`${ym.slice(0, 4)} 年 ${Number(ym.slice(5))} 月`;
  const last = room => (room.last ? T`${monthText(room.last.ym)}：${room.last.reading} 度` : T('還沒有紀錄'));

  function rowHtml(months, log = {}) {
    return T`<div class="pl-item field form-row"><select data-pl="ym" aria-label="帳單月份"><option value="">帳單月份</option>${months.map(ym => `<option value="${ym}"${ym === log.ym ? ' selected' : ''}>${monthText(ym)}</option>`).join('')}</select>
      <input data-pl="reading" type="text" inputmode="decimal" autocomplete="off" value="${esc(log.reading ?? '')}" placeholder="電表度數" aria-label="電表度數">
      <button type="button" data-pl-remove aria-label="刪除這一期">✕</button><small data-pl-usage></small></div>`;
  }
  function monthsOf(info) {
    const oldest = [shift(info.ym, -72), ...info.logs.map(log => log.ym), ...info.starts.map(start => start.date.slice(0, 7))].sort()[0];
    const months = [];
    for (let ym = [shift(info.ym, 1), ...info.logs.map(log => log.ym)].sort().pop(); ym >= oldest; ym = shift(ym, -1)) months.push(ym);
    return months;
  }
  function html(info) {
    const start = info.starts[info.starts.length - 1];
    return T`<div class="pl-box form-wide"><p class="pl-note">只做紀錄，不會列入收支報表與電費公告單，也不會提醒要抄。隔一段時間再一次補登好幾期也可以。</p>
      <p class="pl-note">${start ? T`合約起始度數：${esc(start.date.replace(/-/g, '/'))}　<b>${start.reading}</b> 度` : T('合約還沒填「起始電表度數」，第一期會算不出用了幾度。')}</p>
      <button type="button" class="btn small sm" id="pl-add">＋ 再加一期</button><div id="pl-items"></div></div>`;
  }
  function bind(info) {
    const months = monthsOf(info), box = $('#pl-items');
    const rows = () => [...box.querySelectorAll('.pl-item')].map(el => ({ el, ym: el.querySelector('[data-pl="ym"]').value, reading: el.querySelector('[data-pl="reading"]').value.trim() }));
    const filled = () => rows().filter(row => row.ym && row.reading !== '' && Number(row.reading) >= 0).sort((a, b) => a.ym.localeCompare(b.ym));
    // 每一期用了幾度：減掉上一期；中間換過房客就改減新合約的起始度數。
    const calc = () => {
      rows().forEach(row => { row.el.querySelector('[data-pl-usage]').textContent = ''; row.el.classList.remove('bad'); });
      let before = null;
      for (const row of filled()) {
        for (const start of info.starts) {
          const ym = start.date.slice(0, 7);
          if (ym <= row.ym && (!before || ym > before.ym || (ym === before.ym && start.reading >= before.reading))) before = { ym, reading: start.reading, start: true };
        }
        const value = Number(row.reading), used = before && round2(value - before.reading);
        row.el.classList.toggle('bad', used < 0);
        row.el.querySelector('[data-pl-usage]').textContent = !before ? T('第一筆紀錄') : used < 0 ? T`比${before.start ? T('起始度數') : T('上一期')}少 ${-used} 度，請確認（換過電表就不用管）` : T`${before.start ? T('從起始度數算') : T`從 ${monthText(before.ym)}算`}，用了 ${used} 度`;
        before = { ym: row.ym, reading: value };
      }
    };
    // 台電兩個月一期：預設帶最新一期的兩個月後；已經是最新的，就往更早的補。
    const add = focus => {
      const used = rows().map(row => row.ym).filter(Boolean).sort();
      const next = used.length ? shift(used[used.length - 1], 2) : info.ym;
      const back = used.length ? shift(used[0], -2) : '';
      box.insertAdjacentHTML('afterbegin', rowHtml(months, { ym: next <= info.ym ? next : back }));
      if (focus) box.querySelector('[data-pl="reading"]').focus();
    };
    box.innerHTML = info.logs.map(log => rowHtml(months, log)).join('');
    add(false);
    box.addEventListener('input', calc); box.addEventListener('change', calc);
    box.addEventListener('click', event => { if (event.target.closest('[data-pl-remove]')) { event.target.closest('.pl-item').remove(); calc(); } });
    $('#pl-add').addEventListener('click', () => add(true));
    calc();
    return {
      // 沒填度數的那幾列不存；原本有、現在清空或按 ✕ 的就是刪除。
      body() {
        const list = rows().filter(row => row.reading !== ''), seen = new Set();
        for (const row of list) {
          if (!(Number(row.reading) >= 0)) throw new Error(T('度數請輸入數字'));
          if (!row.ym) throw new Error(T`度數 ${row.reading} 還沒選帳單月份`);
          if (seen.has(row.ym)) throw new Error(T`${monthText(row.ym)}重複了，同一個月只能有一筆`);
          seen.add(row.ym);
        }
        return { logs: list.map(row => ({ ym: row.ym, reading: Number(row.reading) })) };
      },
    };
  }
  window.PowerLog = { html, bind, last };
})();
