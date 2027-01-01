'use strict';
// 電費公告單：A4 直式一張。房間多就縮小、分兩三欄；房間少就放大，剩下的空間給公告文字。
(() => {
  const $ = selector => document.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const num = value => (value === null || value === undefined || value === '' ? '' : Number(value).toLocaleString('en-US', { maximumFractionDigits: 2, useGrouping: false }));
  async function api(url, options = {}) {
    const opts = { ...options, headers: { ...(options.headers || {}) } };
    if (opts.body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(opts.body); }
    const response = await fetch(url, opts);
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && data.login_required) { location.href = `/login.html?next=${encodeURIComponent(location.pathname + location.search)}`; await new Promise(() => {}); }
    if (!response.ok) throw new Error(T.server(data.error) || T('讀取失敗'));
    return data;
  }
  const state = { properties: [], property: null, ym: '', rows: [], contact: '', style: { title: {}, note: {} }, bills: new Map(), images: new Map(), noteSize: 0, titleSize: 0 };
  const say = (message, bad = false) => { $('#n-state').textContent = message; $('#n-state').classList.toggle('bad', bad); };
  const guard = task => Promise.resolve().then(task).catch(error => say(error.message === 'Failed to fetch' ? T('連不上系統，請確認網路') : error.message, true));

  // 2027-01 收費的那一期 = 2026 年 11–12 月用電 → 「115 11-12月 電費表(1月繳納電費)」
  function periodOf(ym) {
    const bill = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)) - 1, 1);
    const end = new Date(bill.getFullYear(), bill.getMonth() - 1, 1), start = new Date(bill.getFullYear(), bill.getMonth() - 2, 1);
    return { roc: start.getFullYear() - 1911, from: start.getMonth() + 1, to: end.getMonth() + 1, bill: bill.getMonth() + 1, year: start.getFullYear() };
  }
  // 公告單印哪一種語言：每一棟各自記住；沒選過就跟著介面。
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const noticeLang = () => state.style.lang || T.lang, english = () => noticeLang() === 'en';
  const headText = () => {
    const p = periodOf(state.ym), name = $('#n-title').value.trim() || state.property.name;
    return english() ? `${name} Electricity ${MONTHS[p.from - 1]}–${MONTHS[p.to - 1]} ${p.year} (due in ${MONTHS[p.bill - 1]})` : `${name} ${p.roc} ${p.from}-${p.to}月 電費表(${p.bill}月繳納電費)`;
  };

  // ---------- 樣式與表格內容 ----------
  // gap：各區塊的間隔；colGap：分欄時中間的空隙；big：金額放大幾倍。
  const LOOKS = {
    classic: { name: T('原本格式') }, zebra: { name: T('灰底條紋') }, blue: { name: T('藍色表頭') }, lines: { name: T('綠色橫線'), gap: 1, colGap: 4 }, round: { name: T('橘色圓角'), gap: 2.5 },
    bold: { name: T('黑白強對比') }, amount: { name: T('金額特大'), big: 1.3 }, simple: { name: T('極簡'), gap: 1.5, colGap: 5 }, cards: { name: T('每戶一格'), gap: 2.5, cards: true }, notice: { name: T('公告在上'), gap: 2.5 },
  };
  // 每一欄可以放的內容：選單上的名稱、印出來的欄名（中文、英文）。
  const COLUMNS = {
    room: [T('房號'), '房號', 'Room'], prev: [T('上期度數'), '上期度數', 'Previous'], curr: [T('本期度數'), '本期度數', 'Current'], usage: [T('使用度數'), '使用度數', 'Used'], rate: [T('每度單價'), '單價', 'Price'], fee: [T('電費金額'), '金額', 'Amount'],
    water: [T('水費'), '水費', 'Water'], total: [T('電費＋水費'), '合計', 'Total'], tenant: [T('房客（只印姓，例如 王○○）'), '房客', 'Tenant'], date: [T('抄表日期'), '抄表日', 'Read on'], due: [T('繳費期限'), '繳費期限', 'Due'],
    note: [T('備註（每一列各自打字）'), '備註', 'Note'], tick: [T('已繳打勾格 □'), '已繳', 'Paid'], sign: [T('簽名（留白）'), '簽名', 'Signature'], text: [T('自己打字（每一間都一樣）'), '說明', 'Details'], blank: [T('空白'), '', ''],
  };
  const DEFAULT_COLUMNS = ['room', 'prev', 'curr', 'usage', 'fee', 'note'].map(k => ({ k }));
  const SUMS = ['usage', 'fee', 'water', 'total'], REPEATABLE = ['text', 'blank'], FROM_BILL = ['water', 'total', 'tenant', 'due'];
  const look = () => LOOKS[state.style.look] || LOOKS.classic;
  const columnsNow = () => (state.style.cols?.length ? state.style.cols : DEFAULT_COLUMNS);
  const printedName = k => COLUMNS[k][english() ? 2 : 1], headOf = col => col.h || printedName(col.k);
  const round2 = value => Math.round(value * 100) / 100;
  // 一行字大約多寬（中文一個字 1 格、英數半格多一點），用來決定字最大能多大。
  const widthOf = value => [...String(value)].reduce((w, ch) => w + (ch.charCodeAt(0) < 0x2000 ? 0.6 : 1), 0) || 1;
  // 實際要印的列：照設定的順序；設定之後才新增的房間，自動接在它前一間的後面。
  function linesNow() {
    const rooms = state.rows, off = new Set(state.style.off || []), known = new Set(rooms.map(r => r.room_id));
    const lines = (state.style.rows || []).filter(line => !line.r || known.has(line.r)), used = new Set(lines.map(line => line.r));
    rooms.forEach((room, i) => {
      if (used.has(room.room_id) || off.has(room.room_id)) return;
      const before = rooms.slice(0, i).map(r => r.room_id).reverse().find(id => used.has(id));
      lines.splice(before ? lines.findIndex(line => line.r === before) + 1 : 0, 0, { r: room.room_id });
      used.add(room.room_id);
    });
    return lines;
  }
  function valuesOf(r) {
    const prev = r.prev_reading, curr = r.curr_reading, usage = prev == null || curr == null ? null : round2(curr - prev);
    const amount = usage == null || usage < 0 ? null : r.fee ?? round2(usage * Number(r.rate)), fee = amount == null ? null : Math.round(amount);
    const bill = state.bills.get(r.room_id), water = bill ? Math.round(Number(bill.water_fee) || 0) : null;
    const dayText = (m, d) => (english() ? `${MONTHS[m - 1]} ${d}` : `${m}/${d}`);
    const day = Number(bill?.rent_due_day) || 0, [year, month] = state.ym.split('-').map(Number);
    return { room: r.room_name, prev, curr, usage, rate: r.rate, fee, water, total: fee == null ? null : fee + (water || 0),
      tenant: bill?.tenant_name ? `${[...bill.tenant_name][0]}${/^[A-Za-z]/.test(bill.tenant_name) ? '.' : '○○'}` : '', date: r.reading_date ? dayText(Number(r.reading_date.slice(5, 7)), Number(r.reading_date.slice(8, 10))) : '',
      due: day ? dayText(month, Math.min(day, new Date(year, month, 0).getDate())) : '' };
  }
  // 把每一列變成一格一格的文字，表格和「每戶一格」共用。
  function gridOf(cols, lines, byId) {
    const all = new Map(lines.filter(line => line.r).map(line => [line.r, valuesOf(byId.get(line.r))]));
    const sumAt = cols.findIndex(col => !SUMS.includes(col.k));
    return lines.map(line => {
      if (line.k === 'text') return { kind: 'text', text: line.t || '' };
      const values = all.get(line.r);
      return { kind: line.k || 'room', cells: cols.map((col, i) => {
        if (line.k === 'blank') return '';
        if (line.k === 'sum') return SUMS.includes(col.k) ? num(round2([...all.values()].reduce((sum, x) => sum + (Number(x[col.k]) || 0), 0))) : i === sumAt ? printedName('total') : '';
        if (['prev', 'curr', 'rate', ...SUMS].includes(col.k)) return num(values[col.k]);
        return { note: line.t, tick: '□', text: col.t }[col.k] ?? (['sign', 'blank', 'note', 'text'].includes(col.k) ? '' : values[col.k]);
      }) };
    });
  }
  const cellClass = (col, row, value) => [`k-${col.k}`, col.k === 'curr' && row.kind === 'room' && value !== '' ? 'curr' : '', col.k === (row.hasTotal ? 'total' : 'fee') ? 'big' : ''].filter(Boolean).join(' ');
  function tablesHtml(cols, grid, { columns, perColumn, rowH, font, widths, tableW }) {
    const hasTotal = cols.some(col => col.k === 'total');
    const line = row => `<tr style="height:${rowH}mm">${row.kind === 'text'
      ? `<td colspan="${cols.length}"><span style="font-size:${Math.min(1, (tableW - 2) / (widthOf(row.text) * font))}em">${esc(row.text)}</span></td>`
      : cols.map((col, i) => `<td class="${cellClass(col, { ...row, hasTotal }, row.cells[i])}">${esc(row.cells[i])}</td>`).join('')}</tr>`;
    const filler = `<tr style="height:${rowH}mm">${'<td></td>'.repeat(cols.length)}</tr>`; // 最後一欄比較短時補空白列，框線才會對齊
    const group = widths ? `<colgroup>${widths.map(w => `<col style="width:${w}%">`).join('')}</colgroup>` : '';
    const parts = Array.from({ length: columns }, (_, i) => grid.slice(i * perColumn, (i + 1) * perColumn)).filter((list, i) => list.length || !i);
    return `<div class="n-tables">${parts.map(list => `<table style="font-size:${font}mm">${group}<thead><tr style="height:${rowH}mm">${cols.map(col => `<th>${esc(headOf(col))}</th>`).join('')}</tr></thead><tbody>${list.map(line).join('')}${grid.length ? filler.repeat(perColumn - list.length) : ''}</tbody></table>`).join('')}</div>`;
  }
  function cardsHtml(cols, grid, { across, cardH, font }) {
    const top = Math.max(0, cols.findIndex(col => col.k === 'room')), hasTotal = cols.some(col => col.k === 'total');
    const card = row => {
      if (row.kind === 'text') return `<div class="n-card words" style="height:${cardH}mm">${esc(row.text)}</div>`;
      if (row.kind === 'blank') return `<div class="n-card empty" style="height:${cardH}mm"></div>`;
      const shown = cols.map((col, i) => [col, row.cells[i]]).filter(([col, value], i) => i !== top && (row.kind !== 'sum' || SUMS.includes(col.k)));
      return `<div class="n-card" style="height:${cardH}mm"><div class="c-top">${esc(row.kind === 'sum' ? printedName('total') : row.cells[top])}</div>${shown.map(([col, value]) => `<div class="c-line"><span>${esc(headOf(col))}</span><b class="${cellClass(col, { ...row, hasTotal }, value)}">${esc(value)}</b></div>`).join('')}</div>`;
    };
    return `<div class="n-cards" style="grid-template-columns:repeat(${across},1fr);font-size:${font}mm">${grid.map(card).join('')}</div>`;
  }
  // 版面怎麼排：units 是直的要分幾份，min／max 是一份最矮最高幾公釐，html 依那個高度畫出來。
  const SHEET_WIDTH = 194;
  function layoutOf(style, cols, grid, hasNote, custom) {
    if (style.cards) {
      const lineUnits = Math.max(1, ...grid.filter(row => row.cells).flatMap(row => cols.map((col, i) => widthOf(headOf(col)) + widthOf(row.cells[i]) + 0.8))), lineCount = 1.9 + (cols.length - 1) * 1.28, tallest = Math.min(120, lineCount * (hasNote ? 6 : 7) + 5.4);
      const fontFor = (across, cardH) => Math.min(7, (cardH - 3.4) / lineCount, ((SHEET_WIDTH - 2 * (across - 1)) / across - 5) / lineUnits);
      const best = room => { // 一排放幾格字會最大
        let pick = [1, 0];
        for (let across = 2; across <= 8; across += 1) { const down = Math.max(1, Math.ceil(grid.length / across)), font = fontFor(across, Math.min(tallest, room / down) - 2); if (font > pick[1] + 0.01) pick = [across, font]; }
        return pick[0];
      };
      return room => { const across = best(room), units = Math.max(1, Math.ceil(grid.length / across)); return { units, min: 12, max: tallest, fontMax: 7.4, html: unit => cardsHtml(cols, grid, { across, cardH: unit - 2, font: Math.max(1, fontFor(across, unit - 2)) }) }; };
    }
    const columns = grid.length <= 44 ? 1 : grid.length <= 88 ? 2 : 3, perColumn = Math.max(1, Math.ceil(grid.length / columns)), tableW = (SHEET_WIDTH - (style.colGap || 0) * (columns - 1)) / columns;
    let fontMax = [0, 7.4, 4.2, 3.1][columns], widths = null; // 一欄最大約 21pt；分欄後欄位變窄，字要小一點
    if (custom || style.big || columns > 1) {
      // 欄位是自己選的，或分成兩三欄比較擠：照內容的長短分配寬度，字小到每一格都放得下。
      const units = cols.map((col, i) => Math.max(['sign', 'blank', 'note'].includes(col.k) ? 3.6 : 1.6, widthOf(headOf(col)), ...grid.filter(row => row.cells).map(row => widthOf(row.cells[i]) * (style.big && ['fee', 'total'].includes(col.k) ? style.big : 1))) + 0.7), sum = units.reduce((a, b) => a + b, 0);
      widths = units.map(unit => unit / sum * 100);
      fontMax = Math.min(fontMax, tableW / sum);
    }
    const fill = style.big ? 0.58 : 0.66;
    // 沒有公告文字時，表格可以再大一點把紙填滿；再擠也要看得清楚。
    return () => ({ units: perColumn + 1, min: 4.6, max: hasNote ? 12.5 : 16, fontMax, html: rowH => tablesHtml(cols, grid, { columns, perColumn, rowH, font: Math.min(fontMax, rowH * fill), widths, tableW }) });
  }

  // 版面全部用公釐算，印出來才會剛好一張。
  const PAGE = 296 - 16; // 紙高扣掉上下邊界
  const NOTE_WIDTH = 185; // 公告文字區扣掉邊界後的寬度
  const ratio = id => { const img = state.images.get(id); return img && img.naturalWidth ? img.naturalHeight / img.naturalWidth : 0; };
  function pictureEl(id, width) {
    const img = document.createElement('img');
    img.src = state.images.get(id)?.src || ''; img.alt = '';
    img.style.width = `${width}mm`; img.style.height = `${width * ratio(id)}mm`;
    return img;
  }
  function draw() {
    if (!state.property) return;
    const sheet = $('#sheet'), rows = state.rows, contact = $('#n-contact').value.trim(), { title, note: noteStyle } = state.style;
    const runs = editor.get().filter(run => !NoticeEditor.isImage(run) || ratio(run.img)), note = NoticeEditor.plain(runs), hasNote = runs.length > 0;
    const style = look(), cols = columnsNow(), lines = linesNow(), grid = gridOf(cols, lines, new Map(rows.map(r => [r.room_id, r])));
    const gap = style.gap || 0, footH = contact ? 10 : 0, fixed = footH + gap * (contact ? 3 : 2); // 聯絡資訊與各區塊間隔固定占掉的高度
    sheet.className = `sheet look-${Object.keys(LOOKS).find(key => LOOKS[key] === style)}`;
    sheet.style.setProperty('--gap', `${gap}mm`);
    // 公告至少要留的高度：先估會排成幾行（中文一個字算 1 格、英數算半格，一行約 38 格），再加上圖片的高度。
    const noteLines = note.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(widthOf(line) / 38)), 0);
    const pictures = runs.filter(NoticeEditor.isImage).reduce((sum, run) => sum + run.w / 100 * NOTE_WIDTH * ratio(run.img), 0);
    const noteMin = hasNote ? Math.max(18, Math.min(90, noteLines * 6.6 + 8) + pictures) : 0;
    const layout = layoutOf(style, cols, grid, hasNote, Boolean(state.style.cols?.length))(PAGE - 13 - fixed - noteMin), ROW_MIN = layout.min;
    const html = rowH => `<h1 class="n-head"><span style="font-size:${titleSize}mm${title.c ? `;color:${title.c}` : ''}">${esc(headText())}</span></h1>
        ${layout.html(rowH)}
        ${hasNote ? `<div class="n-note${/^\s*\d+[.、．)]/m.test(note) ? ' left' : ''}"><div class="n-text"></div></div>` : '<div class="n-spacer"></div>'}
        ${contact ? `<div class="n-foot" style="height:${footH}mm;font-size:${Math.min(5.6, 184 / widthOf(contact))}mm">${esc(contact)}</div>` : ''}`;
    let rowH = 0, imageScale = 1, titleSize = 0;
    const paint = next => {
      rowH = next;
      sheet.innerHTML = html(rowH);
      if (ratio(title.img)) sheet.querySelector('.n-head').prepend(pictureEl(title.img, title.h / ratio(title.img)));
      if (hasNote) NoticeEditor.render(sheet.querySelector('.n-text'), runs, { fontSize: s => `${s}em`, image: run => pictureEl(run.img, run.w / 100 * NOTE_WIDTH * imageScale) });
    };
    // 標題的高度會隨字的大小、換行與圖片改變，先排一次量出來，剩下的才分給表格。
    const rowFor = headH => Math.min(layout.max, Math.max(ROW_MIN, (PAGE - headH - fixed - noteMin) / layout.units), (PAGE - headH - fixed - (hasNote ? 18 : 0)) / layout.units);
    const titleFor = height => Math.min(8, Math.max(6.4, Math.min(layout.fontMax, height * 0.66) * 1.05), 184 / widthOf(headText())) * (title.s || 1);
    titleSize = titleFor(rowFor(13));
    paint(rowFor(13));
    paint(rowFor(sheet.querySelector('.n-head').offsetHeight / (sheet.offsetWidth / 210)));
    // 保險：萬一還是超出一張（字型不同、房間特別多），再縮到放得下為止。
    const over = () => sheet.scrollHeight > sheet.clientHeight + 1;
    for (let i = 0; i < 40 && over(); i += 1) paint(rowH * 0.97);
    // 公告文字放大到剛好填滿剩下的空間。
    if (hasNote) {
      const fits = size => {
        const text = sheet.querySelector('.n-text'), box = text.parentElement, style = getComputedStyle(box);
        text.style.fontSize = `${size}mm`;
        return !over() && text.scrollHeight <= box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) && text.scrollWidth <= box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 1;
      };
      const largest = (low, high) => {
        if (fits(high)) return high;
        for (let i = 0; i < 12; i += 1) { const mid = (low + high) / 2; if (fits(mid)) low = mid; else high = mid; }
        return low;
      };
      // 圖片太大擠不下時，圖片先縮小，字才不會小到看不見。
      while (runs.some(NoticeEditor.isImage) && !fits(3.4) && imageScale > 0.15) { imageScale *= 0.92; paint(rowH); }
      const auto = largest(1.6, 11);
      let size = auto * (noteStyle.s || 1);
      // 要比自動大小更大，就把表格的列高讓一點出來。
      while (size > auto && !fits(size) && rowH * 0.96 > ROW_MIN) paint(rowH * 0.96);
      if (size > auto) size = largest(auto, size);
      sheet.querySelector('.n-text').style.fontSize = `${size}mm`;
      state.noteSize = size;
    }
    state.titleSize = titleSize;
    // 畫面比紙窄（手機）就等比縮小預覽；列印時不受影響。
    document.documentElement.style.setProperty('--zoom', Math.min(1, (document.documentElement.clientWidth - 24) / sheet.offsetWidth));
    const hidden = rows.filter(r => !lines.some(line => line.r === r.room_id)).map(r => r.room_name);
    const missing = rows.filter(r => r.curr_reading == null).length;
    const noPrev = rows.filter(r => r.curr_reading != null && r.prev_reading == null).length;
    const skipped = state.skipped?.length ? T`${state.skipped.map(room => room.room_name).join(T('、'))} 是台電帳單，沒有列入（要改：房間 → 點房號，改「電費」）。` : '';
    $('#n-warn').textContent = [rows.length ? (missing ? T`這一期還有 ${missing} 間沒抄表，印出來那幾間會是空白。` : '') : T('這棟沒有要列的房間。'), noPrev ? T`有 ${noPrev} 間沒有「上期度數」，使用度數和金額會是空白；到抄表頁點那一間補上就會算出來。` : '', hidden.length ? T`設定成不印的房間：${hidden.join(T('、'))}。` : '', skipped].filter(Boolean).join(' ');
    $('#n-warn').hidden = !$('#n-warn').textContent;
    document.title = T`${headText()}｜R.E.N.T`;
  }

  // 存成圖片：照畫面上排好的位置畫到畫布上（A4、約 200dpi），手機可以直接存進相簿。
  function toCanvas() {
    draw();
    const sheet = $('#sheet');
    sheet.style.transform = 'none';
    const W = 1654, k = W / sheet.offsetWidth, origin = sheet.getBoundingClientRect();
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = Math.round(sheet.offsetHeight * k);
    const c = canvas.getContext('2d'), family = getComputedStyle(sheet).fontFamily;
    c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height);
    const box = target => { const r = target.getBoundingClientRect(); return { x: (r.left - origin.left) * k, y: (r.top - origin.top) * k, w: r.width * k, h: r.height * k }; };
    const shape = (b, radius, inset = 0) => { c.beginPath(); c.roundRect(b.x + inset, b.y + inset, b.w - inset * 2, b.h - inset * 2, Math.max(0, radius - inset)); };
    // 文字：每個字照畫面上實際排好的位置、大小、顏色畫。
    const drawText = (node, style) => {
      const range = document.createRange(), pieces = [];
      let at = 0;
      for (const ch of node.data) {
        range.setStart(node, at); range.setEnd(node, at += ch.length);
        if (ch === '\n') continue;
        const r = box(range), last = pieces[pieces.length - 1];
        if (!r.w) continue;
        if (last && Math.abs(last.y - r.y) < 3 && Math.abs(last.x + last.w - r.x) < 3) { last.t += ch; last.w = r.x + r.w - last.x; }
        else pieces.push({ ...r, t: ch });
      }
      if (!pieces.length) return;
      c.font = `${style.fontWeight} ${parseFloat(style.fontSize) * k}px ${family}`; c.fillStyle = style.color;
      const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = c.measureText('公');
      for (const piece of pieces) c.fillText(piece.t, piece.x, up ? piece.y + piece.h * up / (up + down) : piece.y + piece.h * 0.8, piece.w + 2);
    };
    const drawEl = el => {
      const style = getComputedStyle(el), b = box(el), radius = parseFloat(style.borderTopLeftRadius) * k || 0;
      if (!b.w || !b.h) return;
      if (el.nodeName === 'IMG') { c.drawImage(el, b.x, b.y, b.w, b.h); return; }
      if (!/^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor)) { c.fillStyle = style.backgroundColor; shape(b, radius); c.fill(); }
      c.save();
      if (radius && style.overflow === 'hidden') { shape(b, radius); c.clip(); }
      for (const child of el.childNodes) { if (child.nodeType === 3) drawText(child, style); else if (child.nodeType === 1) drawEl(child); }
      c.restore();
      const sides = ['Top', 'Right', 'Bottom', 'Left'].map(side => ({ w: style[`border${side}Style`] === 'none' ? 0 : parseFloat(style[`border${side}Width`]) * k, color: style[`border${side}Color`] }));
      if (radius && sides[0].w) { c.strokeStyle = sides[0].color; c.lineWidth = sides[0].w; shape(b, radius, sides[0].w / 2); c.stroke(); return; }
      // 表格相鄰的格子共用一條線，畫在交界上；其他的畫在自己的範圍裡。
      const shared = /^T[HD]$/.test(el.nodeName) && style.borderCollapse === 'collapse';
      const [top, right, bottom, left] = sides.map(side => (shared ? 0 : side.w / 2)), x2 = b.x + b.w, y2 = b.y + b.h;
      [[b.x, b.y + top, x2, b.y + top], [x2 - right, b.y, x2 - right, y2], [b.x, y2 - bottom, x2, y2 - bottom], [b.x + left, b.y, b.x + left, y2]].forEach((line, i) => {
        if (!sides[i].w) return;
        c.strokeStyle = sides[i].color; c.lineWidth = sides[i].w;
        c.beginPath(); c.moveTo(line[0], line[1]); c.lineTo(line[2], line[3]); c.stroke();
      });
    };
    c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.lineCap = 'square';
    for (const child of sheet.children) drawEl(child);
    sheet.style.transform = '';
    return canvas;
  }
  let pictureUrl = '';
  async function savePicture() {
    await loading; await saveProperty(); await saveContact();
    const blob = await new Promise(resolve => toCanvas().toBlob(resolve, 'image/png'));
    if (!blob) throw new Error(T('圖片產生失敗，請改用列印'));
    const name = `${headText().replace(/[\\/:*?"<>|]/g, ' ').trim()}.png`;
    if (pictureUrl) URL.revokeObjectURL(pictureUrl);
    pictureUrl = URL.createObjectURL(blob);
    // 電腦直接下載；手機顯示圖片，長按就能存進相簿，也可以按「分享／儲存」。
    if (!matchMedia('(pointer: coarse)').matches) {
      const link = Object.assign(document.createElement('a'), { href: pictureUrl, download: name });
      document.body.append(link); link.click(); link.remove();
      say(T`✓ 已下載「${name}」`);
      return;
    }
    $('#p-img').src = pictureUrl;
    $('#picture').hidden = false;
    const file = new File([blob], name, { type: 'image/png' });
    const canShare = Boolean(navigator.canShare && navigator.canShare({ files: [file] }));
    $('#p-share').hidden = !canShare;
    $('#p-share').onclick = () => navigator.share({ files: [file] }).catch(() => {});
  }
  $('#n-image').addEventListener('click', () => guard(savePicture));
  $('#p-close').addEventListener('click', () => { $('#picture').hidden = true; });

  const readJson = (value, fallback) => { try { return JSON.parse(value || '') || fallback; } catch { return fallback; } };
  // 圖片跟著房子載入一次；先解碼好，排版時才知道長寬。
  async function addImage(id, data, images = state.images) {
    const img = new Image();
    img.src = data;
    await img.decode().catch(() => {});
    images.set(id, img);
  }
  async function loadImages(property) {
    if (state.imagesOf === property.id) return state.images;
    const images = new Map();
    await Promise.all((await api(`/api/properties/${property.id}/notice-images`)).map(item => addImage(item.id, item.data, images)));
    return images;
  }
  // 先縮小再上傳：手機照片動輒好幾 MB，公告單用不到那麼大。QR code 這類存成 PNG 才不會糊。
  async function shrink(file) {
    const url = URL.createObjectURL(file), img = new Image();
    img.src = url;
    try { await img.decode(); } catch { throw new Error(T('這個檔案讀不出圖片，請換一張（JPG 或 PNG）')); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    for (let side = 1400; side >= 300; side = Math.round(side * 0.75)) {
      const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight)), canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const c = canvas.getContext('2d');
      c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); c.drawImage(img, 0, 0, canvas.width, canvas.height);
      const png = canvas.toDataURL('image/png');
      if (png.length < 400000) return png;
      const jpeg = canvas.toDataURL('image/jpeg', 0.86);
      if (jpeg.length < 700000) return jpeg;
    }
    throw new Error(T('圖片太大，請先裁切再試'));
  }
  async function upload(file) {
    if (!file) return null;
    say(T('圖片處理中…'));
    const property = state.property, data = await shrink(file);
    const { id } = await api(`/api/properties/${property.id}/notice-images`, { method: 'POST', body: { data } });
    if (property !== state.property) return null;
    await addImage(id, data);
    return id;
  }

  // 水費、房客、繳費期限在每月報帳裡，表格有用到才去拿。
  async function billsOf(property, ym, cols) {
    if (!(cols || []).some(col => FROM_BILL.includes(col.k))) return new Map();
    const bills = new Map();
    // 同一個月有兩位房客時，用這次抄表的那一位。
    for (const row of (await api(`/api/billing?ym=${ym}&property_id=${property.id}`)).rows) if (row.occupied && (!bills.has(row.room_id) || row.meter_here)) bills.set(row.room_id, row);
    return bills;
  }

  // 全部拿到了才一起換上，中途列印或存圖才不會少了公告內容。
  let loading = Promise.resolve();
  const load = (property, ym) => (loading = loadNotice(property, ym));
  async function loadNotice(property, ym) {
    const turn = state.turn = (state.turn || 0) + 1;
    const style = readJson(property.notice_style, {});
    const [data, images] = await Promise.all([api(`/api/electricity?ym=${ym}&property_id=${property.id}`), loadImages(property)]);
    const bills = await billsOf(property, data.ym, style.cols);
    if (turn !== state.turn) return;
    Object.assign(state, { property, images, bills, imagesOf: property.id });
    state.ym = data.ym;
    state.rows = data.rows;
    state.skipped = data.own_power_rooms || [];
    const periods = data.periods.filter(ym => Number(ym.slice(5)) % 2 === 1);
    if (!periods.includes(state.ym)) periods.unshift(state.ym);
    $('#n-ym').innerHTML = periods.map(ym => { const p = periodOf(ym); return T`<option value="${ym}" ${ym === state.ym ? 'selected' : ''}>${p.year} 年 ${p.from}–${p.to} 月用電（${p.bill} 月收費）${ym === data.suggested_ym ? T('｜本期') : ''}</option>`; }).join('');
    $('#n-title').value = state.property.notice_title || '';
    $('#n-title').placeholder = state.property.name;
    state.style = { ...style, title: style.title || {}, note: style.note || {} };
    editor.set(readJson(state.property.notice_rich, null) || (state.property.notice_text ? [{ t: state.property.notice_text }] : []));
    showTitleImage(); drawLooks(); showTableTools();
    $('#n-looks').scrollLeft = $('[aria-pressed=true]').offsetLeft - $('#n-looks').offsetLeft - 40; // 手機上直接看得到現在選的樣式
    state.saved = JSON.stringify(noticeBody());
    history.replaceState(null, '', `${location.pathname}?ym=${state.ym}&property_id=${state.property.id}`);
    draw();
  }
  const noticeBody = () => ({ notice_title: $('#n-title').value.trim(), notice_rich: editor.get(), notice_style: state.style });
  // 改完停一下就自動存；一次只存一筆，後改的不會被先改的蓋掉。
  let saveTimer = 0, saving = Promise.resolve();
  function saveProperty() {
    clearTimeout(saveTimer);
    saving = saving.catch(() => {}).then(async () => {
      const property = state.property, body = noticeBody(), key = JSON.stringify(body);
      if (!property || state.saved === undefined || key === state.saved) return;
      say(T('儲存中…'));
      Object.assign(property, await api(`/api/properties/${property.id}`, { method: 'PUT', body }));
      if (property === state.property) state.saved = key;
      say(T`✓ 已記住「${property.name}」的公告單設定`);
    });
    return saving;
  }
  function changed() {
    draw();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => guard(saveProperty), 900);
  }
  async function saveContact() {
    const value = $('#n-contact').value.trim();
    if (value === state.contact) return;
    say(T('儲存中…'));
    await api('/api/settings', { method: 'PUT', body: { notice_contact: value } });
    state.contact = value;
    say(T('✓ 已記住聯絡資訊'));
  }

  // ---------- 標題與公告的工具列 ----------
  const COLORS = [['', T('黑色'), '#111111'], ['#d00000', T('紅色'), '#d00000'], ['#1d4ed8', T('藍色'), '#1d4ed8'], ['#15803d', T('綠色'), '#15803d'], ['#c2410c', T('橘色'), '#c2410c']];
  const step = (value, up, min, max) => Math.min(max, Math.max(min, Math.round((value || 1) * (up ? 1.15 : 1 / 1.15) * 100) / 100));
  const setOr = (target, key, value, normal) => { if (value === normal || !value) delete target[key]; else target[key] = value; return target; };
  function toolbar(bar, { size, color, image, reset, imageLabel }) {
    bar.innerHTML = T`<button type="button" data-size="0" aria-label="字縮小">A−</button><button type="button" data-size="1" aria-label="字放大"><b>A＋</b></button>
      ${COLORS.map(([value, name, shown]) => `<button type="button" class="dot" data-color="${value}" style="background:${shown}" aria-label="${name}" title="${name}"></button>`).join('')}
      <label class="more">其他顏色<input type="color" value="#7c3aed" aria-label="其他顏色"></label>
      <label class="more">🖼 ${imageLabel}<input type="file" accept="image/*" aria-label="${imageLabel}"></label>
      <button type="button" data-reset>清除樣式</button>`;
    // 按按鈕時不要搶走游標，選到的字才不會跑掉。
    bar.addEventListener('pointerdown', event => { if (event.target.closest('button')) event.preventDefault(); });
    bar.addEventListener('mousedown', event => { if (event.target.closest('button')) event.preventDefault(); });
    bar.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.dataset.size !== undefined) size(button.dataset.size === '1');
      else if (button.dataset.color !== undefined) color(button.dataset.color);
      else reset();
    });
    bar.querySelector('input[type=color]').addEventListener('change', event => color(event.target.value));
    bar.querySelector('input[type=file]').addEventListener('change', event => { const file = event.target.files[0]; event.target.value = ''; guard(() => image(file)); });
  }
  const LIMIT = T('一張 A4 放得下的最大字就是這樣了');
  const editor = NoticeEditor.create($('#n-text'), {
    imageSrc: id => state.images.get(id)?.src, onChange: () => changed(), onPasteImage: file => guard(() => addToNote(file)),
    onImage: width => { $('#note-image').hidden = width === null; if (width !== null) $('#note-image-size').value = width; },
  });
  try { $('#n-text').contentEditable = 'plaintext-only'; } catch { $('#n-text').contentEditable = 'true'; }
  async function addToNote(file) {
    const id = await upload(file);
    if (!id) return;
    editor.insertImage(id, 20);
    say(T('✓ 圖片已放進公告內容，拉一下就能改大小'));
  }
  toolbar($('#note-bar'), {
    imageLabel: T('插入圖片'), image: addToNote,
    size(up) {
      if (editor.hasSelection()) { editor.style(run => setOr(run, 's', step(run.s, up, 0.4, 4), 1)); return; }
      const before = state.noteSize, old = state.style.note.s;
      setOr(state.style.note, 's', step(old, up, 0.3, 3), 1);
      changed();
      if (up && state.noteSize <= before + 0.01) { setOr(state.style.note, 's', old, 1); changed(); say(LIMIT); }
    },
    color: value => (editor.hasSelection() ? editor.style : editor.styleAll)(run => setOr(run, 'c', value, '')),
    reset() { state.style.note = {}; editor.styleAll(run => ({ t: run.t })); },
  });
  $('#note-image-size').addEventListener('input', event => editor.resizeImage(Number(event.target.value)));
  $('#note-image-remove').addEventListener('click', () => editor.removeImage());

  function showTitleImage() { const { img, h } = state.style.title; $('#title-image').hidden = !img; if (img) $('#title-image-size').value = h; }
  toolbar($('#title-bar'), {
    imageLabel: T('放圖片'),
    async image(file) { const id = await upload(file); if (!id) return; Object.assign(state.style.title, { img: id, h: state.style.title.h || 14 }); showTitleImage(); changed(); say(T('✓ 圖片已放在標題左邊，拉一下就能改大小')); },
    size(up) { setOr(state.style.title, 's', step(state.style.title.s, up, 0.5, 3), 1); changed(); },
    color(value) { setOr(state.style.title, 'c', value, ''); changed(); },
    reset() { delete state.style.title.s; delete state.style.title.c; changed(); },
  });
  $('#title-image-size').addEventListener('input', event => { state.style.title.h = Number(event.target.value); changed(); });
  $('#title-image-remove').addEventListener('click', () => { delete state.style.title.img; delete state.style.title.h; showTitleImage(); changed(); });

  // ---------- 樣式與表格內容的選單 ----------
  // 縮圖就是用同一套樣式畫的小公告單，選到什麼就是什麼。
  function drawLooks() {
    const cols = DEFAULT_COLUMNS.slice(0, 5), sample = [['201', '1200', '1350', '150', '750'], ['202', '860', '1000', '140', '700'], ['203', '2310', '2400', '90', '450'], ['204', '505', '700', '195', '975'], ['205', '90', '260', '170', '850'], ['206', '430', '560', '130', '650']].map(cells => ({ kind: 'room', cells }));
    $('#n-looks').innerHTML = Object.entries(LOOKS).map(([key, style]) => T`<button type="button" data-look="${key}"><span class="paper"><span class="sheet look-${key}" style="--gap:${(style.gap || 0) * 2}mm"><span class="n-head" style="font-size:13mm;min-height:26mm">電費表</span>
      ${style.cards ? cardsHtml(cols, sample, { across: 2, cardH: 48, font: 6.4 }) : tablesHtml(cols, sample, { columns: 1, perColumn: 6, rowH: 21, font: 8.4, tableW: SHEET_WIDTH })}
      <span class="n-note"><span class="n-text">公告內容</span></span><span class="n-foot" style="height:16mm;font-size:8mm">聯絡資訊</span></span></span>${style.name}</button>`).join('');
  }
  drawLooks();
  $('#n-lang').addEventListener('click', event => {
    const button = event.target.closest('[data-lang]');
    if (!button || !state.property) return;
    state.style.lang = button.dataset.lang;
    drawLooks(); showTableTools(); changed();
  });
  $('#n-looks').addEventListener('click', event => {
    const button = event.target.closest('[data-look]');
    if (!button || !state.property) return;
    setOr(state.style, 'look', button.dataset.look, 'classic');
    showTableTools(); changed();
  });
  const optionsOf = (list, value) => list.map(([key, name]) => `<option value="${esc(key)}"${String(key) === String(value) ? ' selected' : ''}>${esc(name)}</option>`).join('');
  function showTableTools() {
    const now = state.style.look || 'classic', cols = columnsNow(), lines = linesNow(), names = new Map(state.rows.map(r => [r.room_id, r.room_name])), hasNoteColumn = cols.some(col => col.k === 'note');
    document.querySelectorAll('[data-look]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.look === now)));
    document.querySelectorAll('[data-lang]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.lang === noticeLang())));
    $('#n-cols').innerHTML = cols.map((col, i) => T`<div class="pick" data-i="${i}"><span>第 ${i + 1} 欄</span><select aria-label="第 ${i + 1} 欄放什麼">${optionsOf(Object.entries(COLUMNS).map(([key, [name]]) => [key, name]), col.k)}</select>
      <input data-key="h" maxlength="12" value="${esc(col.h || '')}" placeholder="欄名：${esc(printedName(col.k) || T('不寫'))}" aria-label="第 ${i + 1} 欄的欄名"><button type="button" aria-label="刪掉第 ${i + 1} 欄"${cols.length === 1 ? ' disabled' : ''}>✕</button>
      ${col.k === 'text' ? T`<input class="wide" data-key="t" maxlength="16" value="${esc(col.t || '')}" placeholder="每一間都印這幾個字" aria-label="第 ${i + 1} 欄的文字">` : ''}</div>`).join('');
    $('#n-col-add').disabled = cols.length >= 9;
    const choices = value => T`<optgroup label="房間">${optionsOf(state.rows.map(r => [r.room_id, r.room_name]), value)}</optgroup><optgroup label="其他">${optionsOf([['sum', T('合計')], ['blank', T('空白列')], ['text', T('自己打字')], ['hide', T('不印這一列')]], value)}</optgroup>`;
    $('#n-rows').innerHTML = lines.map((line, i) => T`<div class="pick" data-i="${i}"><span>第 ${i + 1} 列</span><select aria-label="第 ${i + 1} 列放什麼"${line.k === 'text' || (line.r && hasNoteColumn) ? '' : ' style="grid-column:2 / -1"'}>${choices(line.r || line.k)}</select>${line.k === 'text' || (line.r && hasNoteColumn) ? T`<input data-key="t" style="grid-column:3 / -1" maxlength="${line.r ? 16 : 60}" value="${esc(line.t || '')}" placeholder="${line.r ? T('備註') : T('這一列要印的字')}" aria-label="第 ${i + 1} 列的文字">` : ''}</div>`).join('');
    const hidden = (state.style.off || []).filter(id => names.has(id)).map(id => names.get(id));
    $('#n-rows-info').textContent = T`現在 ${lines.length} 列，${state.style.rows ? T('內容有改過') : T('照房號排')}${hidden.length ? T`；沒印：${hidden.join(T('、'))}` : ''}`;
  }
  // 改了要用到水費、房客、期限的欄位時，先把帳單資料拿來再畫。
  async function tableChanged() {
    showTableTools();
    const { property, ym } = state;
    if (!state.bills.size) { const bills = await billsOf(property, ym, state.style.cols); if (property !== state.property || ym !== state.ym) return; state.bills = bills; }
    changed();
  }
  const editCols = change => guard(() => { const cols = columnsNow().map(col => ({ ...col })); change(cols); state.style.cols = cols; return tableChanged(); });
  const editRows = change => guard(() => { const lines = linesNow().map(line => ({ ...line })), off = new Set(state.style.off || []); change(lines, off); state.style.rows = lines; setOr(state.style, 'off', off.size ? [...off] : null); return tableChanged(); });
  const indexOf = event => Number(event.target.closest('.pick').dataset.i);
  $('#n-cols').addEventListener('change', event => {
    if (event.target.nodeName !== 'SELECT') return;
    const i = indexOf(event), k = event.target.value;
    // 選到別欄已經有的內容就兩欄對調，等於換順序。
    editCols(cols => { const other = REPEATABLE.includes(k) ? -1 : cols.findIndex(col => col.k === k); if (other >= 0) [cols[i], cols[other]] = [cols[other], cols[i]]; else cols[i] = { k }; });
  });
  $('#n-cols').addEventListener('click', event => { if (event.target.closest('button')) { const i = indexOf(event); editCols(cols => cols.splice(i, 1)); } });
  $('#n-col-add').addEventListener('click', () => editCols(cols => { const free = Object.keys(COLUMNS).find(k => !REPEATABLE.includes(k) && !cols.some(col => col.k === k)); cols.push({ k: free || 'blank' }); }));
  $('#n-col-reset').addEventListener('click', () => { delete state.style.cols; showTableTools(); changed(); });
  $('#n-rows').addEventListener('change', event => {
    if (event.target.nodeName !== 'SELECT') return;
    const i = indexOf(event), value = event.target.value;
    editRows((lines, off) => {
      const old = lines[i], room = Number(value), other = room ? lines.findIndex(line => line.r === room) : -1;
      if (other >= 0) { [lines[i], lines[other]] = [lines[other], old]; return; }
      if (old.r) off.add(old.r);
      if (room) { off.delete(room); lines[i] = { r: room }; } else if (value === 'hide') lines.splice(i, 1); else lines[i] = { k: value };
    });
  });
  // 打字時只重畫公告單，不重畫選單，游標才不會跑掉。
  const typed = (list, event, max) => { const key = event.target.dataset.key; if (!key) return; const item = list[indexOf(event)]; setOr(item, key, event.target.value.trim().slice(0, max)); changed(); };
  $('#n-cols').addEventListener('input', event => { if (event.target.dataset.key) { state.style.cols = columnsNow().map(col => ({ ...col })); typed(state.style.cols, event, 16); } });
  $('#n-rows').addEventListener('input', event => { if (event.target.dataset.key) { state.style.rows = linesNow().map(line => ({ ...line })); typed(state.style.rows, event, 60); } });
  $('#n-row-add').addEventListener('click', () => editRows(lines => lines.push({ k: lines.some(line => line.k === 'sum') ? 'blank' : 'sum' })));
  $('#n-row-reset').addEventListener('click', () => { delete state.style.rows; delete state.style.off; showTableTools(); changed(); });
  $('#n-all').addEventListener('click', () => guard(async () => {
    const others = state.properties.filter(property => property !== state.property);
    if (!others.length) { say(T('目前只有這一棟')); return; }
    if (!confirm(T`把這個樣式、欄位和語言也套用到：${others.map(property => property.name).join(T('、'))}？\n（標題、公告內容、每一列的設定不會動）`)) return;
    await saveProperty();
    const { look: chosen, cols, lang } = state.style;
    for (const property of others) {
      const { look: oldLook, cols: oldCols, lang: oldLang, ...rest } = readJson(property.notice_style, {});
      Object.assign(property, await api(`/api/properties/${property.id}`, { method: 'PUT', body: { notice_style: { ...rest, ...(chosen && { look: chosen }), ...(cols && { cols }), ...(lang && { lang }) } } }));
    }
    say(T('✓ 每一棟都改成這個樣式、欄位和語言了'));
  }));

  $('#n-title').addEventListener('input', changed);
  $('#n-contact').addEventListener('input', draw);
  for (const id of ['n-title', 'n-text']) $(`#${id}`).addEventListener('blur', () => guard(saveProperty));
  document.addEventListener('visibilitychange', () => { if (document.hidden) guard(saveProperty); });
  $('#n-contact').addEventListener('change', () => guard(saveContact));
  $('#n-prop').addEventListener('change', () => guard(async () => { await saveProperty(); await load(state.properties.find(p => String(p.id) === $('#n-prop').value), state.ym); }));
  $('#n-ym').addEventListener('change', () => guard(async () => { await saveProperty(); await load(state.property, $('#n-ym').value); }));
  // 還沒存完的先存，再開列印。
  $('#n-print').addEventListener('click', () => guard(async () => { await loading; await saveProperty(); await saveContact(); draw(); window.print(); }));
  $('#n-back').addEventListener('click', event => {
    event.preventDefault();
    guard(async () => { await saveProperty(); if (history.length > 1 && document.referrer.startsWith(location.origin)) history.back(); else location.href = '/'; });
  });
  window.addEventListener('resize', draw);
  window.addEventListener('beforeprint', draw);

  guard(async () => {
    const query = new URLSearchParams(location.search);
    const [properties, settings] = await Promise.all([api('/api/properties'), api('/api/settings')]);
    state.properties = properties;
    if (!properties.length) { $('#n-warn').hidden = false; $('#n-warn').textContent = T('還沒有房子，請先到系統裡新增。'); return; }
    const property = properties.find(p => String(p.id) === query.get('property_id')) || properties[0], ym = /^\d{4}-\d{2}$/.test(query.get('ym') || '') ? query.get('ym') : '';
    state.contact = settings.notice_contact || '';
    $('#n-contact').value = state.contact;
    $('#n-prop').innerHTML = properties.map(p => `<option value="${p.id}" ${p.id === property.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    await load(property, ym);
  });
})();
