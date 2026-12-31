// 繳費核對（電腦版、手機版共用的畫面元件）
// 流程：選照片或貼上文字 → 照片在這台裝置上辨識成文字（不上傳、不儲存）→ 找出金額
//       → 選房號與月份 → 伺服器算出「剛好／少繳／溢繳」→ 可以直接登記收款。
(function () {
  'use strict';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const money = value => `$${Math.round(Number(value) || 0).toLocaleString('en-US')}`;
  const pad = n => String(n).padStart(2, '0');
  const localDate = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const shiftYm = (ym, delta) => { const [y, m] = ym.split('-').map(Number); const i = y * 12 + m - 1 + delta; return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`; };
  const ymLabel = ym => T`${ym.slice(0, 4)} 年 ${Number(ym.slice(5))} 月`;
  const METHOD_LABEL = { transfer: T('轉帳'), cash: T('現金'), line_pay: 'LINE Pay', other: T('其他') };

  // ---------- 照片文字辨識 ----------
  // 使用開源的 Tesseract，程式與語言檔都放在本站的 /vendor/tesseract，不會連到外部網站。
  const OCR_BASE = '/vendor/tesseract';
  let scriptLoading = null;
  let worker = null;
  let workerLoading = null;
  let idleTimer = null;
  let progressListener = null;
  const STATUS_TEXT = { 'loading tesseract core': T('載入辨識元件'), 'initializing tesseract': T('啟動辨識元件'), 'loading language traineddata': T('載入中文字庫（第一次較久）'), 'initializing api': T('準備中'), 'recognizing text': T('辨識文字中') };

  function loadScript() {
    if (window.Tesseract) return Promise.resolve();
    if (!scriptLoading) {
      scriptLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = `${OCR_BASE}/tesseract.min.js`;
        script.onload = resolve;
        script.onerror = () => { scriptLoading = null; reject(new Error(T('文字辨識元件載入失敗，請確認網路後再試一次'))); };
        document.head.appendChild(script);
      });
    }
    return scriptLoading;
  }
  async function getWorker() {
    await loadScript();
    if (!worker) {
      if (!workerLoading) {
        workerLoading = window.Tesseract.createWorker(['chi_tra', 'eng'], 1, {
          workerPath: `${OCR_BASE}/worker.min.js`, corePath: OCR_BASE, langPath: `${OCR_BASE}/lang`,
          logger: message => { if (progressListener) progressListener(STATUS_TEXT[message.status] || T('處理中'), message.status === 'recognizing text' ? message.progress : null); },
        }).then(created => { worker = created; workerLoading = null; return created; }, error => { workerLoading = null; throw error; });
      }
      await workerLoading;
    }
    // 閒置三分鐘就收掉，把記憶體還給手機。
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (worker) { worker.terminate(); worker = null; } }, 3 * 60 * 1000);
    return worker;
  }
  async function loadBitmap(blob) {
    if (window.createImageBitmap) { try { return await createImageBitmap(blob); } catch (_) { /* 換下面的方法再試 */ } }
    return new Promise((resolve, reject) => {
      const image = new Image();
      const url = URL.createObjectURL(blob);
      image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error(T('這個檔案不是可以讀取的圖片'))); };
      image.src = url;
    });
  }
  // 把照片縮放到適合辨識的大小；深色模式的截圖（深底淺字）先反相成淺底深字，辨識才準。
  async function prepareImage(blob) {
    const bitmap = await loadBitmap(blob);
    const width = bitmap.width || bitmap.naturalWidth, height = bitmap.height || bitmap.naturalHeight;
    if (!width || !height) throw new Error(T('這個檔案不是可以讀取的圖片'));
    const longSide = Math.max(width, height);
    const scale = longSide > 2400 ? 2400 / longSide : longSide < 1100 ? Math.min(2.5, 1100 / longSide) : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    if (bitmap.close) bitmap.close();
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const data = pixels.data;
    let total = 0, count = 0;
    for (let i = 0; i < data.length; i += 4 * 97) { total += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114; count += 1; }
    if (count && total / count < 110) {
      for (let i = 0; i < data.length; i += 4) { data[i] = 255 - data[i]; data[i + 1] = 255 - data[i + 1]; data[i + 2] = 255 - data[i + 2]; }
      context.putImageData(pixels, 0, 0);
    }
    return canvas;
  }
  async function recognize(blob, onProgress) {
    progressListener = onProgress || null;
    try {
      if (onProgress) onProgress(T('準備照片'), null);
      const canvas = await prepareImage(blob);
      const ocr = await getWorker();
      const { data } = await ocr.recognize(canvas);
      return String(data.text || '').trim();
    } finally { progressListener = null; }
  }

  // ---------- 畫面 ----------
  function mount(container, options) {
    const api = options.api;
    const toast = options.toast || (() => {});
    const mobile = Boolean(options.mobile);
    const today = localDate();
    const thisYm = today.slice(0, 7);
    const state = {
      rooms: [], propertyId: '', roomId: options.roomId ? String(options.roomId) : '', ym: options.ym || thisYm,
      periods: null, periodsRoom: '', key: '', tenantId: '',
      amountEdited: false, dateEdited: false, parsed: null, base: null, check: null, error: '', seq: 0, imageUrl: '', recorded: '', saving: false, closed: false,
    };
    container.innerHTML = T`<div class="pc">
      <section class="pc-section">
        <h3><b>1</b>繳費證明<small>照片或文字，擇一即可</small></h3>
        <div class="pc-actions">
          <button type="button" class="btn" data-pc="pick">📷 ${mobile ? T('從相簿選照片') : T('選擇圖片檔')}</button>
          <button type="button" class="btn" data-pc="paste">📋 貼上</button>
        </div>
        <input type="file" accept="image/*" data-pc-file class="pc-file" tabindex="-1" aria-hidden="true">
        <p class="pc-hint">${mobile ? T('選轉帳成功的截圖，或把房客傳來的轉帳文字貼在下面。') : T('也可以把圖片拖進這個視窗，或按 Ctrl+V 貼上截圖／文字。')}照片只在這台裝置上辨識，不會上傳或儲存。</p>
        <div class="pc-preview" data-pc-preview hidden>
          <img alt="繳費證明預覽" data-pc-image>
          <div class="pc-progress"><span data-pc-status></span><div class="pc-bar"><i data-pc-bar></i></div></div>
          <button type="button" class="pc-remove" data-pc="clear-image" aria-label="移除照片">✕</button>
        </div>
        <textarea class="pc-input" data-pc-text rows="3" placeholder="把轉帳通知的文字貼在這裡（照片辨識出的文字也會出現在這裡，可以修改）"></textarea>
      </section>
      <section class="pc-section">
        <h3><b>2</b>房號與月份</h3>
        <div class="pc-grid">
          <label class="pc-field"><span>房子</span><select class="pc-input" data-pc-property></select></label>
          <label class="pc-field"><span>房號</span><select class="pc-input" data-pc-room></select></label>
          <label class="pc-field"><span>計費期間（自動帶下一期）</span><select class="pc-input" data-pc-ym></select></label>
        </div>
      </section>
      <section class="pc-section">
        <h3><b>3</b>這次繳的金額</h3>
        <div class="pc-grid">
          <label class="pc-field"><span>金額</span><input class="pc-input pc-amount" data-pc-amount type="text" inputmode="decimal" autocomplete="off" placeholder="自動帶入，也可自己輸入"></label>
          <label class="pc-field"><span>繳費日期</span><input class="pc-input" data-pc-date type="date" value="${today}"></label>
          <label class="pc-field"><span>方式</span><select class="pc-input" data-pc-method>${Object.entries(METHOD_LABEL).map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>
        </div>
        <div class="pc-candidates" data-pc-candidates></div>
      </section>
      <div data-pc-result aria-live="polite"></div>
    </div>`;
    const q = selector => container.querySelector(selector);
    const els = { text: q('[data-pc-text]'), amount: q('[data-pc-amount]'), date: q('[data-pc-date]'), method: q('[data-pc-method]'), property: q('[data-pc-property]'), room: q('[data-pc-room]'),
      ym: q('[data-pc-ym]'), file: q('[data-pc-file]'), preview: q('[data-pc-preview]'), image: q('[data-pc-image]'), status: q('[data-pc-status]'), bar: q('[data-pc-bar]'), candidates: q('[data-pc-candidates]'), result: q('[data-pc-result]') };

    const amountValue = () => {
      const cleaned = els.amount.value.replace(/[\s,，$＄元]/g, '');
      if (cleaned === '') return null;
      const value = Number(cleaned);
      return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : NaN;
    };

    // 有租約的房間列出每一期，自動選這次該繳的那一期；沒有租約的只能選月份。
    function fillPeriods() {
      if (state.periods) {
        const picked = window.RentPeriods.find(state.periods, state.key);
        state.ym = picked.ym; state.tenantId = picked.tenant_id;
        els.ym.innerHTML = window.RentPeriods.optionsHtml(state.periods, state.key);
        return;
      }
      state.tenantId = '';
      const months = [];
      for (let delta = -4; delta <= 1; delta += 1) months.push(shiftYm(thisYm, delta));
      if (!months.includes(state.ym)) months.push(state.ym);
      months.sort();
      els.ym.innerHTML = months.map(ym => `<option value="${ym}" ${ym === state.ym ? 'selected' : ''}>${ymLabel(ym)}${ym === thisYm ? T('（本月）') : ''}</option>`).join('');
    }
    function fillRooms() {
      const properties = [];
      for (const room of state.rooms) if (!properties.some(p => p.id === room.property_id)) properties.push({ id: room.property_id, name: room.property_name });
      const selected = state.rooms.find(room => String(room.id) === state.roomId);
      if (selected) state.propertyId = String(selected.property_id);
      else if (properties.length === 1) state.propertyId = String(properties[0].id);
      els.property.innerHTML = (properties.length > 1 ? T('<option value="">全部房子</option>') : '') + properties.map(p => `<option value="${p.id}" ${String(p.id) === state.propertyId ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
      const option = room => `<option value="${room.id}" ${String(room.id) === state.roomId ? 'selected' : ''}>${esc(room.name)}${room.tenant_name ? T`｜${esc(room.tenant_name)}` : Number(room.is_rented) ? '' : T('（空房）')}</option>`;
      const visible = state.propertyId ? state.rooms.filter(room => String(room.property_id) === state.propertyId) : state.rooms;
      const body = state.propertyId ? visible.map(option).join('')
        : properties.map(p => `<optgroup label="${esc(p.name)}">${visible.filter(room => room.property_id === p.id).map(option).join('')}</optgroup>`).join('');
      els.room.innerHTML = `<option value="">${state.rooms.length ? T('請選擇房號') : T('尚未建立房間')}</option>${body}`;
    }

    // 從文字找金額；已經選好房間時，金額剛好等於「尚欠／應繳／租金」的優先。
    function reparse() {
      const base = state.base;
      const expected = base ? [base.unpaid_amount, base.due_amount, base.rent, base.unpaid_amount + base.other_unpaid_total] : [];
      state.parsed = window.RentPayParse.parse(els.text.value, { today, expected });
      if (!state.amountEdited) els.amount.value = state.parsed.amount == null ? '' : String(state.parsed.amount);
      if (!state.dateEdited && state.parsed.date && state.parsed.date <= today) els.date.value = state.parsed.date;
      const current = amountValue();
      const others = state.parsed.amounts.filter(item => item.value !== current);
      els.candidates.innerHTML = els.text.value.trim() === '' ? ''
        : state.parsed.amounts.length === 0 ? T('<span class="pc-note">文字裡沒有找到金額，請直接在上面輸入。</span>')
        : others.length ? T`<span class="pc-note">文字裡的其他數字：</span>${others.map(item => `<button type="button" class="pc-chip" data-pc-pick="${item.value}">${money(item.value)}</button>`).join('')}` : '';
    }

    function renderResult() {
      if (state.closed) return;
      const done = state.recorded ? `<div class="pc-done">✅ ${esc(state.recorded)}</div>` : '';
      if (!state.roomId) { els.result.innerHTML = T`${done}<div class="pc-card pc-idle">選好房號之後，會自動帶出那個月的應繳金額並計算是否少繳或溢繳。</div>`; return; }
      if (state.error) { els.result.innerHTML = T`${done}<div class="pc-card pc-short"><div class="pc-verdict">無法計算</div><div class="pc-message">${esc(state.error)}</div></div>`; return; }
      const check = state.check;
      if (!check) { els.result.innerHTML = T`${done}<div class="pc-card pc-idle">計算中…</div>`; return; }
      const amount = check.amount;
      const parts = [T`租金 ${money(check.rent)}`];
      if (check.electricity_fee != null) parts.push(T`電費 ${money(check.electricity_fee)}${check.usage != null ? T`（${Number(check.usage)} 度）` : ''}`);
      if (Number(check.water_fee) > 0) parts.push(T`水費 ${money(check.water_fee)}`);
      if (Number(check.adjustment)) parts.push(T`本月調整 ${Number(check.adjustment) < 0 ? '-' : '+'}${money(Math.abs(check.adjustment))}`);
      const tone = check.verdict === 'exact' ? 'pc-ok' : check.verdict === 'short' ? 'pc-short' : check.verdict === 'over' ? 'pc-over' : 'pc-idle';
      const verdict = check.verdict === 'exact' ? T('✅ 剛好繳清') : check.verdict === 'short' ? T`⚠️ 少繳 ${money(check.shortage)}` : check.verdict === 'over' ? T`💡 溢繳 ${money(check.overpayment)}`
        : Number(check.unpaid_amount) > 0 ? T`尚欠 ${money(check.unpaid_amount)}` : Number(check.due_amount) > 0 ? T('這一期已繳清') : T('這一期沒有應繳金額');
      const notes = [];
      if (check.hint) notes.push(check.hint);
      if (check.meter_missing) notes.push(T('⚡ 這個月要收電費，但這間房還沒抄表，所以應繳金額還不含電費。'));
      if (!check.occupied) notes.push(T('這間房這個月沒有租約（空房或尚未起租）。'));
      if (check.possible_duplicate) notes.push(T('這個金額和已經登記過的一筆收款相同，請確認不是重複登記。'));
      if (check.other_unpaid.length) notes.push(T`另外還有未繳清的月份：${check.other_unpaid.map(row => T`${Number(row.ym.slice(5))} 月 ${money(row.unpaid_amount)}`).join(T('、'))}`);
      const paidList = check.payments.length ? T`<div class="pc-paid">已登記的收款：${check.payments.map(p => T`${esc(String(p.payment_date).slice(5).replace('-', '/'))} ${money(p.amount)}（${METHOD_LABEL[p.method] || T('其他')}）`).join(T('、'))}</div>` : '';
      const line = (label, value, cls = '') => `<div class="pc-line ${cls}"><span>${label}</span><b>${value}</b></div>`;
      els.result.innerHTML = T`${done}<div class="pc-card ${tone}">
        <div class="pc-who">${esc(check.property_name)} ${esc(check.room_name)}${check.tenant_name ? T`｜${esc(check.tenant_name)}` : ''}｜${window.RentPeriods.text(check) || ymLabel(check.ym)}</div>
        <div class="pc-verdict">${verdict}</div>
        ${check.message ? `<div class="pc-message">${esc(T.server(check.message))}</div>` : ''}
        <div class="pc-lines">
          ${line(T('應繳'), money(check.due_amount))}
          <div class="pc-breakdown">${parts.join(T(' ＋ '))}</div>
          ${line(T('已繳'), money(check.paid_amount))}
          ${line(T('尚欠'), money(check.unpaid_amount))}
          ${amount == null ? '' : line(T('這次繳'), money(amount), 'pc-this')}
          ${amount == null ? '' : check.verdict === 'over' ? line(T('繳完後溢繳'), money(check.overpayment), 'pc-after') : line(T('繳完後尚欠'), money(check.unpaid_after), 'pc-after')}
        </div>
        ${notes.map(note => `<div class="pc-note">${esc(note)}</div>`).join('')}
        ${paidList}
        ${amount == null ? T('<div class="pc-note">輸入金額（或選照片、貼文字）後就會算出少繳或溢繳。</div>')
          : T`${check.verdict === 'short' ? T`<label class="pc-waive"><input type="checkbox" data-pc-waive> 答應房客少收 ${money(check.shortage)}，這個月就算繳清</label>` : ''}<button type="button" class="btn primary pc-record" data-pc="record" ${state.saving ? 'disabled' : ''}>登記這筆收款 ${money(amount)}</button>`}
      </div>`;
    }

    async function refresh() {
      const seq = ++state.seq;
      state.error = '';
      if (!state.roomId) { state.base = null; state.check = null; reparse(); renderResult(); return; }
      try {
        if (state.periodsRoom !== state.roomId) {
          state.check = null; renderResult();
          const data = await api(`/api/rent-periods?room_id=${state.roomId}`);
          if (seq !== state.seq) return;
          state.periods = data.periods.length ? data : null;
          state.key = data.suggested || data.periods[0]?.key || '';
          state.periodsRoom = state.roomId;
          fillPeriods();
        }
        const sameBase = state.base && String(state.base.room_id) === state.roomId && state.base.ym === state.ym;
        if (!sameBase) {
          state.check = null; renderResult();
          const base = await api(`/api/payment-check?room_id=${state.roomId}&ym=${state.ym}${state.tenantId ? `&tenant_id=${state.tenantId}` : ''}`);
          if (seq !== state.seq) return;
          state.base = base;
          reparse();
        }
        const amount = amountValue();
        if (Number.isNaN(amount)) throw new Error(T('金額請輸入大於 0 的數字'));
        const check = amount === null ? state.base : await api(`/api/payment-check?room_id=${state.roomId}&ym=${state.ym}${state.tenantId ? `&tenant_id=${state.tenantId}` : ''}&amount=${amount}`);
        if (seq !== state.seq) return;
        state.check = check;
      } catch (error) {
        if (seq !== state.seq) return;
        state.check = null; state.error = error.message || T('計算失敗');
      }
      renderResult();
    }

    function showProgress(text, ratio) {
      els.status.textContent = ratio == null ? `${text}…` : `${text} ${Math.round(ratio * 100)}%`;
      els.bar.style.width = ratio == null ? '12%' : `${Math.max(12, Math.round(ratio * 100))}%`;
    }
    function clearImage() {
      if (state.imageUrl) URL.revokeObjectURL(state.imageUrl);
      state.imageUrl = '';
      els.preview.hidden = true;
      els.image.removeAttribute('src');
      els.file.value = '';
    }
    async function handleImage(blob) {
      if (!blob || !/^image\//.test(blob.type || 'image/')) { toast(T('請選擇圖片檔（截圖或照片）'), true); return; }
      clearImage();
      state.imageUrl = URL.createObjectURL(blob);
      els.image.src = state.imageUrl;
      els.preview.hidden = false;
      els.preview.classList.add('busy');
      showProgress(T('準備照片'), null);
      try {
        const text = await recognize(blob, showProgress);
        if (state.closed) return;
        els.preview.classList.remove('busy');
        if (!text) { els.status.textContent = T('照片裡沒有辨識到文字，請改貼文字或直接輸入金額'); toast(T('照片裡沒有辨識到文字'), true); return; }
        els.text.value = text;
        state.amountEdited = false; state.dateEdited = false; state.recorded = '';
        reparse();
        els.status.textContent = state.parsed.amount == null ? T('辨識完成，但沒有找到金額，請自己輸入') : T`辨識完成：找到金額 ${money(state.parsed.amount)}（請核對一下）`;
        refresh();
      } catch (error) {
        if (state.closed) return;
        els.preview.classList.remove('busy');
        els.status.textContent = T('辨識失敗');
        toast(error.message || T('照片辨識失敗，請改貼文字或直接輸入金額'), true);
      }
    }
    function applyText(text) {
      els.text.value = text;
      state.amountEdited = false; state.dateEdited = false; state.recorded = '';
      reparse(); refresh();
    }
    async function pasteFromClipboard() {
      try {
        if (navigator.clipboard && navigator.clipboard.read) {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            const imageType = item.types.find(type => type.startsWith('image/'));
            if (imageType) return handleImage(await item.getType(imageType));
          }
          for (const item of items) if (item.types.includes('text/plain')) return applyText(await (await item.getType('text/plain')).text());
        } else if (navigator.clipboard && navigator.clipboard.readText) return applyText(await navigator.clipboard.readText());
        throw new Error('empty');
      } catch (_) {
        els.text.focus();
        toast(mobile ? T('請長按下面的文字框，選「貼上」') : T('請點一下文字框再按 Ctrl+V 貼上'), true);
      }
    }
    async function record() {
      const check = state.check;
      const amount = amountValue();
      if (!check || !amount || state.saving) return;
      if (check.possible_duplicate && !confirm(T`${check.room_name} 這個月已經登記過一筆 ${money(amount)} 的收款。\n確定要再登記一筆嗎？`)) return;
      if (!check.occupied && !confirm(T`${check.room_name} 在 ${ymLabel(check.ym)} 沒有租約。\n確定要登記這筆收款嗎？`)) return;
      const waive = Boolean(els.result.querySelector('[data-pc-waive]')?.checked);
      state.saving = true; renderResult();
      try {
        const date = els.date.value || today;
        await api(`/api/billing/${check.billing_id}/payments`, { method: 'POST', body: { amount, payment_date: date, method: els.method.value, note: '繳費核對', waive_rest: waive } });
        const summary = check.verdict === 'exact' ? T('已繳清') : waive ? T`少收 ${money(check.shortage)} 算減免，已繳清` : check.verdict === 'short' ? T`還差 ${money(check.shortage)}` : T`溢繳 ${money(check.overpayment)}`;
        state.recorded = T`已登記 ${check.property_name} ${check.room_name} ${window.RentPeriods.text(check) || T`${Number(check.ym.slice(5))} 月`} 收款 ${money(amount)}（${summary}）`;
        toast(T`已登記收款 ${money(amount)}`);
        // 清掉這一筆的證明，方便接著核對下一筆。
        clearImage(); els.text.value = ''; els.amount.value = ''; els.date.value = today;
        state.amountEdited = false; state.dateEdited = false; state.base = null; state.periodsRoom = '';
        if (options.onRecorded) { try { await options.onRecorded(check); } catch (error) { console.error(error); } }
      } catch (error) { toast(error.message || T('登記失敗'), true); }
      state.saving = false;
      refresh();
    }

    // ---------- 事件 ----------
    let textTimer = null, amountTimer = null;
    els.text.addEventListener('input', () => { clearTimeout(textTimer); textTimer = setTimeout(() => { state.amountEdited = false; state.dateEdited = false; state.recorded = ''; reparse(); refresh(); }, 350); });
    els.amount.addEventListener('input', () => { state.amountEdited = els.amount.value.trim() !== ''; state.recorded = ''; clearTimeout(amountTimer); amountTimer = setTimeout(() => { reparse(); refresh(); }, 350); });
    els.date.addEventListener('change', () => { state.dateEdited = true; });
    els.property.addEventListener('change', () => { state.propertyId = els.property.value; state.roomId = ''; state.base = null; fillRooms(); refresh(); });
    els.room.addEventListener('change', () => { state.roomId = els.room.value; state.base = null; state.recorded = ''; refresh(); });
    els.ym.addEventListener('change', () => { if (state.periods) { state.key = els.ym.value; fillPeriods(); } else state.ym = els.ym.value; state.base = null; state.recorded = ''; refresh(); });
    els.file.addEventListener('change', () => { if (els.file.files[0]) handleImage(els.file.files[0]); });
    container.addEventListener('click', event => {
      const pick = event.target.closest('[data-pc-pick]');
      if (pick) { els.amount.value = pick.dataset.pcPick; state.amountEdited = true; reparse(); refresh(); return; }
      const button = event.target.closest('[data-pc]');
      if (!button) return;
      if (button.dataset.pc === 'pick') els.file.click();
      if (button.dataset.pc === 'paste') pasteFromClipboard();
      if (button.dataset.pc === 'clear-image') clearImage();
      if (button.dataset.pc === 'record') record();
    });
    // 電腦上按 Ctrl+V：貼的是圖片就拿去辨識；貼的是文字、而且游標不在輸入框裡，就放進文字框。
    container.addEventListener('paste', event => {
      const data = event.clipboardData;
      if (!data) return;
      const file = [...(data.files || [])].find(item => item.type.startsWith('image/'));
      if (file) { event.preventDefault(); handleImage(file); return; }
      if (event.target.matches('input, textarea')) return;
      const text = data.getData('text/plain');
      if (text) { event.preventDefault(); applyText(text); }
    });
    container.addEventListener('dragover', event => { if (event.dataTransfer && [...event.dataTransfer.types].includes('Files')) { event.preventDefault(); container.firstElementChild.classList.add('pc-dragging'); } });
    container.addEventListener('dragleave', () => container.firstElementChild.classList.remove('pc-dragging'));
    container.addEventListener('drop', event => {
      container.firstElementChild.classList.remove('pc-dragging');
      const file = event.dataTransfer && [...event.dataTransfer.files].find(item => item.type.startsWith('image/'));
      if (file) { event.preventDefault(); handleImage(file); }
    });

    fillPeriods(); fillRooms(); renderResult();
    api('/api/room-options').then(rooms => { if (state.closed) return; state.rooms = rooms; fillRooms(); refresh(); })
      .catch(error => { state.error = error.message || T('讀取房間清單失敗'); state.roomId = state.roomId || '0'; renderResult(); });

    return { destroy() { state.closed = true; state.seq += 1; clearImage(); clearTimeout(textTimer); clearTimeout(amountTimer); } };
  }

  window.RentPayCheck = { mount, recognize };
})();
