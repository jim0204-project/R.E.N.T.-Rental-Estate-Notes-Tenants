// 計費期間：電腦版、手機版、繳費核對共用。
// 資料來自 /api/rent-periods：每一期的起訖、應繳、已收，以及這次該繳哪一期（suggested）。
(function () {
  'use strict';
  const money = value => `$${Math.round(Number(value) || 0).toLocaleString('en-US')}`;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const day = date => date.split('-').map(Number);
  // 2026/7/15–8/14；跨年時後面也寫年份。
  function text(period) {
    if (!period || !period.period_start) return '';
    const [y1, m1, d1] = day(period.period_start), [y2, m2, d2] = day(period.period_end);
    return `${y1}/${m1}/${d1}–${y1 === y2 ? '' : `${y2}/`}${m2}/${d2}`;
  }
  const status = p => (p.skipped ? T('已跳過') : p.settled ? T('已繳清') : p.paid > 0 && p.unpaid > 0 ? T`還差 ${money(p.unpaid)}` : T`未收 ${money(p.unpaid)}`);
  // 目前的房客排前面；以前的房客另外分組，補登舊帳才會用到。
  function optionsHtml(data, selected) {
    const option = p => T`<option value="${p.key}" ${p.key === selected ? 'selected' : ''}>${text(p)}｜${status(p)}</option>`;
    const own = data.periods.filter(p => p.tenant_id === data.tenant_id);
    const others = data.periods.filter(p => p.tenant_id !== data.tenant_id);
    if (!others.length) return own.map(option).join('');
    const groups = new Map();
    for (const p of others) groups.set(p.tenant_id, [...(groups.get(p.tenant_id) || []), p]);
    return `<optgroup label="${esc(own[0]?.tenant_name || T('目前房客'))}">${own.map(option).join('')}</optgroup>`
      + [...groups.values()].map(list => T`<optgroup label="${esc(list[0].tenant_name)}（以前的房客）">${list.map(option).join('')}</optgroup>`).join('');
  }
  const find = (data, key) => data.periods.find(p => p.key === key) || null;
  // 核對這筆金額：剛好、少繳、多繳，或選到已經繳清的期間。
  function verdict(data, period, amount) {
    if (!period) return { text: '', tone: '' };
    const base = T`應繳 ${money(period.due)}，已收 ${money(period.paid)}`;
    const next = find(data, data.suggested);
    const older = next && !next.settled && next.tenant_id === period.tenant_id && next.ym < period.ym ? T`。注意：更早的 ${text(next)} 還沒繳清` : '';
    if (period.skipped) return { text: T('這一期設定為跳過不計算；存檔後只會記下這筆收款'), tone: 'warn' };
    if (period.settled) return { text: T`⚠️ 這一期已經繳清（${base}），請確認期間有沒有選錯`, tone: 'warn' };
    if (!(amount > 0)) return { text: T`${base}，還差 ${money(period.unpaid)}${older}`, tone: older ? 'warn' : '' };
    const diff = Math.round((amount - period.unpaid) * 100) / 100;
    if (diff === 0) return { text: T`✅ 剛好繳清（${base}）${older}`, tone: older ? 'warn' : '' };
    return diff < 0 ? { text: T`⚠️ 少 ${money(-diff)}（${base}）${older}`, tone: 'warn' } : { text: T`⚠️ 多 ${money(diff)}，會記成這一期溢繳（${base}）${older}`, tone: 'warn' };
  }
  // 修改一筆收款時，先把它自己從那一期扣掉，核對才會準。
  function without(data, payment) {
    const key = `${payment.year_month}|${payment.tenant_id}`;
    return { ...data, periods: data.periods.map(p => {
      if (p.key !== key) return p;
      const paid = Math.max(0, p.paid - Number(payment.amount));
      return { ...p, paid, unpaid: p.skipped ? 0 : Math.max(0, p.due - paid), settled: false };
    }) };
  }
  // 「以前的租金跳過不算」：住了一段時間的房客現在才補登時用，辦理入住與合約表單共用。
  const pad = n => String(n).padStart(2, '0');
  const lastDay = (y, m) => new Date(y, m, 0).getDate();
  const startIn = (start, index) => { const [y, m, d] = day(start), n = y * 12 + m - 1 + index, year = Math.floor(n / 12), month = (n % 12) + 1; return `${year}-${pad(month)}-${pad(Math.min(d, lastDay(year, month)))}`; };
  const dayBefore = date => { const [y, m, d] = day(date), x = new Date(y, m - 1, d - 1); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
  const periodAt = (start, index) => ({ ym: startIn(start, index).slice(0, 7), period_start: startIn(start, index), period_end: dayBefore(startIn(start, index + 1)) });
  // 回傳從第一期到「目前這一期的下一期」；還沒過完第一期就沒有以前的可以跳過。
  function periodsUntilNow(start, today) {
    if (!/^20\d\d-\d\d-\d\d$/.test(start || '') || start > today) return [];
    const list = [periodAt(start, 0)];
    while (list[list.length - 1].period_start <= today) list.push(periodAt(start, list.length));
    return list.length > 2 ? list : [];
  }
  const skipHtml = ui => `<div id="skip-wrap" class="form-wide" hidden>${ui.check('skip-on', T('以前的租金都收過了，跳過不計算'), '<small id="skip-info"></small>')}<div id="skip-from-wrap" hidden>${ui.field(T('從哪一期開始記帳（選到的這一期也要記）'), '<select id="skip-from"></select>')}<div id="skip-help" class="hint small muted" style="margin:6px 0 14px" data-pay="${ui.payPage}"></div></div></div>`;
  // startInput 是起租日期欄位；saved 是目前存著的「從哪一期開始算」（YYYY-MM，沒有就是空的）。
  function bindSkip(startInput, saved, today) {
    const el = id => document.getElementById(id), firstStart = startInput.value;
    let periods = [];
    el('skip-on').checked = Boolean(saved);
    const show = () => {
      const on = el('skip-on').checked, index = periods.findIndex(p => p.ym === el('skip-from').value);
      el('skip-from-wrap').hidden = !on;
      if (!periods.length) return;
      el('skip-info').textContent = on ? T`前面 ${index} 期（${text({ ...periods[0], period_end: periods[index - 1].period_end })}）當作以前收過：不算未繳，也不會記成收入` : T`從起租到現在有 ${periods.length - 1} 期。不想一期一期補登就打勾。`;
      const now = periods[periods.length - 2], pay = el('skip-help').dataset.pay;
      el('skip-help').textContent = periods[index].period_start > now.period_start
        ? T`目前這一期（${text(now)}）也跳過，不會有收入紀錄。想留下收款紀錄，請改選目前這一期。`
        : T`${text(periods[index])} 起，沒登記收款就算未繳。已經收到的，存檔後到「${pay}」登記，收款日期填實際收到的那天。`;
    };
    const refresh = () => {
      const before = el('skip-from').value || saved;
      periods = periodsUntilNow(startInput.value, today);
      el('skip-wrap').hidden = !periods.length;
      const now = periods.length - 2;
      el('skip-from').innerHTML = periods.slice(1).reverse().map(p => `<option value="${p.ym}">${text(p)}${p === periods[now] ? T('（目前這一期）') : p === periods[now + 1] ? T('（下一期）') : ''}</option>`).join('');
      if (periods.length) el('skip-from').value = periods.slice(1).some(p => p.ym === before) ? before : periods[now].ym;
      show();
    };
    el('skip-on').addEventListener('change', show); el('skip-from').addEventListener('change', show);
    startInput.addEventListener('input', refresh); startInput.addEventListener('change', refresh);
    refresh();
    // 沒有改就回傳 undefined，伺服器不會動到原本的設定。
    return () => {
      if (!periods.length) return undefined;
      if (!el('skip-on').checked) return saved ? '' : undefined;
      return el('skip-from').value === saved && startInput.value === firstStart ? undefined : el('skip-from').value;
    };
  }
  // 起始電表度數的提示。規則和伺服器的 resolvePrevReading 一致：
  // 起租後已經抄過表、也有上期度數 → 從最近一次抄表接著算，不看這一格；
  // 入住在抄表那一期之內 → 那一期從這一格算起；入住超過一期才補登 → 不自動帶入，上期度數要到抄表頁自己填。
  const meterHelpHtml = '<div id="meter-help" class="hint small muted" style="margin:6px 0 0"></div>';
  // readings()：目前這一間的抄表紀錄（還沒選房間時回傳 null）；metered()：是不是專用電表。回傳重新整理用的函式。
  function bindMeterHelp(startInput, today, { readings, metered }) {
    let turn = 0;
    const show = async () => {
      const mine = turn += 1, help = document.getElementById('meter-help'), start = startInput.value;
      let message = '';
      if (metered() && periodsUntilNow(start, today).length) {
        const rows = await readings().catch(() => null);
        if (mine !== turn) return;
        const last = (rows || []).filter(row => row.curr_reading !== null).sort((a, b) => (a.ym < b.ym ? 1 : -1))[0];
        const [year, month] = last ? last.ym.split('-').map(Number) : [];
        const end = last && dayBefore(`${year}-${pad(month)}-01`), read = last && (last.reading_date && last.reading_date < end ? last.reading_date : end);
        const upTo = last && (month === 1 ? `${year - 1}/12` : `${year}/${month - 1}`);
        // 那一期從哪一天開始：入住比它早，就是入住超過一期。
        const periodStart = last && (month > 2 ? `${year}-${pad(month - 2)}-01` : `${year - 1}-${pad(month + 10)}-01`);
        if (last && read >= start && last.prev_reading === null && start < periodStart) message = T`補登：這一間抄過 ${upTo} 月底 ${last.curr_reading} 度，但入住已超過一期，這一格不會自動帶進去。這格填入住當天的度數就好；那一期的電費，請到「電費抄表」的上期電表填「最近一次已經收過電費」的度數。`;
        else if (last && read >= start && last.prev_reading === null) message = T`這一間已經抄過 ${upTo} 月底 ${last.curr_reading} 度，那一期的電費會從這一格算起。`;
        else if (last && read >= start) message = T`補登：這一間已經抄到 ${upTo} 月底 ${last.curr_reading} 度，下次電費會從那裡接著算。這格不影響，可以留空。`;
        else if (rows) message = T('補登：這格填入住當天的度數就好。入住超過一期（兩個月）的，下次抄表不會自動帶這個數字當上期，要在抄表時自己填「最近一次已經收過電費」的度數。');
      }
      help.textContent = message;
    };
    startInput.addEventListener('change', show);
    show();
    return show;
  }
  window.RentPeriods = { text, optionsHtml, find, verdict, without, skipHtml, bindSkip, meterHelpHtml, bindMeterHelp };
})();
