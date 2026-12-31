// 房東模式：只讀取 /api/landlord-summary，一頁看完「出租狀況」與「收款進度」。不提供任何修改功能。
(() => {
  'use strict';
  const MODE_KEY = 'rent_mode';
  const $ = (selector, root = document) => root.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const money = value => `$${Math.round(Number(value) || 0).toLocaleString('en-US')}`;
  const monthLabel = ym => T`${Number(ym.slice(0, 4))} 年 ${Number(ym.slice(5))} 月`;
  const view = { ym: null, data: null, loadedAt: null, showAllUnpaid: false, closed: new Set(), busy: false };
  const main = $('#ll');
  const dialog = $('#ll-room');

  // 記住這台裝置用的是房東模式：下次開啟首頁會直接進來這一頁。
  try { localStorage.setItem(MODE_KEY, 'landlord'); } catch { /* 無痕模式等情況：不記住也能用 */ }

  const ICONS = {
    paid: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.6l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pending: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.6V8l2.9 1.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    overdue: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.2v5.6M8 12.4v.2" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    nodue: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 8h7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    rented: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.6l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    vacant: '',
  };
  const STATE_LABEL = { paid: T('已繳清'), pending: T('待繳'), overdue: T('逾期未繳'), nodue: T('無應收'), vacant: T('空房') };
  const glyph = (state, small) => `<i class="ll-glyph ${state}${small ? ' sm' : ''}">${ICONS[state] || ''}</i>`;
  const stateText = room => {
    if (room.state === 'vacant') return T.server(room.status_label || '空房');
    if (room.state === 'overdue') return room.overdue_days ? T`逾期 ${room.overdue_days} 天` : T('逾期未繳');
    return STATE_LABEL[room.state];
  };
  const meter = (percent, label, small) => {
    const empty = percent === null || percent === undefined;
    const width = empty ? 0 : Math.max(0, Math.min(100, percent));
    // 0% 時整條都是底色，不畫出一小段，免得看起來像已經收到一些。
    return `<div class="ll-meter${small ? ' sm' : ''}${empty ? ' is-empty' : ''}" role="img" aria-label="${esc(label)}" title="${esc(label)}">${width > 0 ? `<span style="width:${width}%"></span>` : ''}</div>`;
  };
  const leaseText = days => (days < 0 ? T('續住中') : days === 0 ? T('今天到期') : T`剩 ${days} 天`);

  async function load(ym) {
    const response = await fetch(`/api/landlord-summary${ym ? `?ym=${encodeURIComponent(ym)}` : ''}`, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    if (response.status === 401) {
      location.href = `/login.html?next=${encodeURIComponent('/landlord')}`;
      throw new Error(T('請先登入'));
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(T.server(body.error) || T`讀取失敗（${response.status}）`);
    return body;
  }

  const allRooms = data => data.properties.flatMap(property => property.rooms.map(room => ({ ...room, property_id: property.id, property_name: property.name })));

  function tileOccupancy(data) {
    const t = data.totals;
    const others = new Map();
    for (const room of allRooms(data)) if (!room.rented) others.set(room.status_label || '空房', (others.get(room.status_label || '空房') || 0) + 1);
    // 未出租的房間若有不同狀況（待修繕、已預約…）才列出明細；全部都是空房就不重複。
    const breakdown = others.size > 1 || (others.size === 1 && !others.has('空房')) ? [...others].map(([label, count]) => `${T.server(label)} ${count}`).join(T('、')) : '';
    const label = T`出租率 ${t.occupancy_rate ?? 0}%：${t.rented_count} 間出租中，共 ${t.room_count} 間`;
    return T`<article class="ll-tile" data-tile="occupancy">
      <h2>出租狀況${data.is_current ? '' : T('（目前）')}</h2>
      <p class="ll-hero"><b>${t.rented_count}</b><span>／ ${t.room_count} 間出租中</span></p>
      ${meter(t.room_count ? t.occupancy_rate : null, label)}
      <p class="ll-foot">${t.vacant_count ? T`出租率 ${t.occupancy_rate}%，還有 ${t.vacant_count} 間沒租出去` : T('全部都租出去了')}${t.vacant_count && breakdown ? `<small>${esc(breakdown)}</small>` : ''}</p>
      <div class="ll-stats">
        <span class="ll-stat">${glyph('rented', true)}出租中 <b>${t.rented_count}</b> 間</span>
        <span class="ll-stat">${glyph('vacant', true)}未出租 <b>${t.vacant_count}</b> 間</span>
      </div>
    </article>`;
  }

  function tileCollection(data) {
    const t = data.totals;
    const month = Number(data.ym.slice(5));
    const label = t.due > 0 ? T`收款進度 ${t.collection_rate}%：已收 ${money(t.collected)}，應收 ${money(t.due)}` : T('這個月沒有應收款項');
    const unpaidRooms = t.pending_rooms + t.overdue_rooms;
    let foot = T('這個月沒有應收款項');
    if (t.due > 0) foot = t.unpaid > 0 ? T`已收 ${t.collection_rate}%，還有 ${money(t.unpaid)} 沒收到（${unpaidRooms} 間）` : T('應收的都收齊了');
    return T`<article class="ll-tile" data-tile="collection">
      <h2>${month} 月收款進度</h2>
      <p class="ll-hero"><b>${money(t.collected)}</b><span>已收／應收 ${money(t.due)}</span></p>
      ${meter(t.due > 0 ? t.collection_rate : null, label)}
      <p class="ll-foot">${foot}${t.overpaid > 0 ? T`<small>另外有房客多繳了 ${money(t.overpaid)}</small>` : ''}</p>
      <div class="ll-stats">
        <span class="ll-stat">${glyph('paid', true)}已繳清 <b>${t.paid_rooms}</b> 間</span>
        <span class="ll-stat">${glyph('pending', true)}待繳 <b>${t.pending_rooms}</b> 間</span>
        <span class="ll-stat">${glyph('overdue', true)}逾期 <b>${t.overdue_rooms}</b> 間</span>
      </div>
    </article>`;
  }

  function houses(data) {
    if (data.properties.length < 2) return '';
    const cards = data.properties.map(p => {
      const unpaidRooms = p.pending_rooms + p.overdue_rooms;
      const label = p.due > 0 ? T`${p.name}：已收 ${money(p.collected)}，應收 ${money(p.due)}（${p.collection_rate}%）` : T`${p.name}：這個月沒有應收款項`;
      return T`<a class="ll-house" href="#house-${p.id}" data-house="${p.id}">
        <div class="ll-house-head"><strong>${esc(p.name)}</strong><span>${data.is_current ? T`出租 ${p.rented_count}／${p.room_count} 間` : T`共 ${p.room_count} 間`}</span></div>
        <div class="ll-house-bar">${meter(p.due > 0 ? p.collection_rate : null, label, true)}<b>${p.due > 0 ? `${p.collection_rate}%` : '—'}</b></div>
        <div class="ll-house-foot"><span>已收 <b>${money(p.collected)}</b>／${money(p.due)}</span><span>${p.unpaid > 0 ? T`未收 <b>${money(p.unpaid)}</b>（${unpaidRooms} 間${p.overdue_rooms ? T`，逾期 ${p.overdue_rooms}` : ''}）` : p.due > 0 ? T('已收齊') : T('無應收')}</span></div>
      </a>`;
    }).join('');
    return T`<section class="ll-card ll-houses-wrap"><div class="ll-section-head"><h2>各棟狀況</h2><span>收款進度｜點一下看那一棟的房間</span></div><div class="ll-houses">${cards}</div></section>`;
  }

  function unpaidCard(data) {
    const t = data.totals;
    const rows = allRooms(data).filter(room => room.unpaid > 0)
      .sort((a, b) => (b.state === 'overdue') - (a.state === 'overdue') || (b.overdue_days || 0) - (a.overdue_days || 0) || b.unpaid - a.unpaid);
    const limit = 8;
    const shown = view.showAllUnpaid ? rows : rows.slice(0, limit);
    let body;
    if (!rows.length) body = `<p class="ll-ok">${t.due > 0 ? T`${glyph('paid')}這個月應收的都收齊了` : T`${glyph('nodue')}這個月沒有應收款項`}</p>`;
    else {
      body = `<div class="ll-list">${shown.map(room => `<button type="button" class="ll-row" data-room="${room.id}">
        ${glyph(room.state)}
        <span class="ll-row-main"><b>${esc(room.property_name)} ${esc(room.name)}</b><small>${esc([room.tenant_name, stateText(room)].filter(Boolean).join('・'))}</small></span>
        <span class="ll-row-amt"><b>${money(room.unpaid)}</b>${room.paid > 0 ? T`<small>已收 ${money(room.paid)}</small>` : ''}</span>
      </button>`).join('')}</div>${rows.length > limit ? `<button type="button" class="ll-more" data-act="toggle-unpaid">${view.showAllUnpaid ? T('只看前 8 間') : T`顯示全部 ${rows.length} 間`}</button>` : ''}`;
    }
    const e = data.earlier_unpaid;
    const earlier = e.count ? T`<details class="ll-earlier"><summary>更早的月份還有 <b>${money(e.total)}</b> 沒收到（${e.count} 筆）</summary><ul>${e.rows.map(row => T`<li><span>${esc(row.property_name)} ${esc(row.room_name)}・${Number(row.ym.slice(5))} 月</span><span>${money(row.unpaid)}</span></li>`).join('')}${e.count > e.rows.length ? T`<li><span>…還有 ${e.count - e.rows.length} 筆</span><span></span></li>` : ''}</ul></details>` : '';
    return T`<section class="ll-card" data-card="unpaid"><div class="ll-section-head"><h2>還沒收到的</h2><span>${rows.length ? T`${rows.length} 間・共 ${money(t.unpaid)}` : ''}</span></div>${body}${earlier}</section>`;
  }

  function expiringCard(data) {
    if (!data.is_current) return '';
    const rows = allRooms(data).filter(room => room.rented && room.days_left !== null && room.days_left >= 0 && room.days_left <= data.notify_days).sort((a, b) => a.days_left - b.days_left);
    if (!rows.length) return '';
    return T`<section class="ll-card" data-card="expiring"><div class="ll-section-head"><h2>租約快到期</h2><span>${data.notify_days} 天內・${rows.length} 間</span></div><div class="ll-list">${rows.map(room => `<button type="button" class="ll-row" data-room="${room.id}">
      ${glyph('pending')}
      <span class="ll-row-main"><b>${esc(room.property_name)} ${esc(room.name)}</b><small>${esc([room.tenant_name, T`${room.lease_end} 到期`].filter(Boolean).join('・'))}</small></span>
      <span class="ll-row-amt"><b>${leaseText(room.days_left)}</b></span>
    </button>`).join('')}</div></section>`;
  }

  function vacantCard(data) {
    if (!data.is_current) return '';
    const groups = data.properties.map(p => ({ name: p.name, rooms: p.rooms.filter(room => !room.rented) })).filter(group => group.rooms.length);
    if (!groups.length) return '';
    const count = groups.reduce((sum, group) => sum + group.rooms.length, 0);
    return T`<section class="ll-card" data-card="vacant"><div class="ll-section-head"><h2>沒租出去的房間</h2><span>${count} 間</span></div><div class="ll-text-list">${groups.map(group => T`<p><b>${esc(group.name)}</b>（${group.rooms.length} 間）：${group.rooms.map(room => esc(room.name) + (room.status_label && room.status_label !== '空房' ? T`（${esc(T.server(room.status_label))}）` : '')).join(T('、'))}</p>`).join('')}</div></section>`;
  }

  function roomsCard(data) {
    const legend = ['paid', 'pending', 'overdue', 'nodue'].map(state => `<span>${glyph(state, true)}${STATE_LABEL[state]}</span>`).join('') + (data.is_current ? T`<span>${glyph('vacant', true)}沒租出去</span>` : '');
    const groups = data.properties.map(p => {
      const summary = data.is_current ? T`出租 ${p.rented_count}／${p.room_count} 間${p.due > 0 ? T`・已繳清 ${p.paid_rooms}／${p.billable_rooms} 間` : ''}` : T`應收 ${p.billable_rooms} 間・已繳清 ${p.paid_rooms} 間`;
      return `<details class="ll-group" id="house-${p.id}" data-group="${p.id}"${view.closed.has(p.id) ? '' : ' open'}>
        <summary><strong>${esc(p.name)}</strong><span>${summary}</span></summary>
        <div class="ll-chips">${p.rooms.map(room => `<button type="button" class="ll-chip st-${room.state}" data-room="${room.id}" title="${esc(T`${p.name} ${room.name}：${stateText(room)}${room.unpaid > 0 ? ` ${money(room.unpaid)}` : ''}`)}">
          <span class="ll-chip-name">${esc(room.name)}</span>
          <span class="ll-chip-state">${glyph(room.state, true)}${esc(room.state === 'overdue' ? T('逾期') : stateText(room))}</span>
        </button>`).join('') || T('<p class="ll-foot">這一棟還沒有房間</p>')}</div>
      </details>`;
    }).join('');
    return T`<section class="ll-card ll-rooms"><div class="ll-section-head"><h2>房間一覽</h2><span>點房號看細節</span></div><div class="ll-legend">${legend}</div>${groups}</section>`;
  }

  function render() {
    const data = view.data;
    const time = view.loadedAt ? `${String(view.loadedAt.getHours()).padStart(2, '0')}:${String(view.loadedAt.getMinutes()).padStart(2, '0')}` : '';
    const monthBar = T`<div class="ll-month">
      <button type="button" class="ll-nav" data-ym="${data.prev_ym || ''}" aria-label="上個月"${data.prev_ym ? '' : ' disabled'}>‹</button>
      <strong>${monthLabel(data.ym)}</strong>
      <button type="button" class="ll-nav" data-ym="${data.next_ym || ''}" aria-label="下個月"${data.next_ym ? '' : ' disabled'}>›</button>
      ${data.is_current ? '' : T`<button type="button" class="ll-pill" data-ym="${data.current_ym}">回到本月</button>`}
      <button type="button" class="ll-pill ll-refresh" data-act="refresh" aria-label="重新整理（上次更新 ${time}）" title="重新整理">↻ <span>${time}</span></button>
    </div>`;
    if (!data.totals.room_count) {
      main.innerHTML = T`${monthBar}<p class="ll-empty">還沒有房間資料。<br>請切換到「管理者」模式新增房子與房間。</p>`;
      return;
    }
    const side = unpaidCard(data) + expiringCard(data) + vacantCard(data);
    main.innerHTML = `${monthBar}<section class="ll-kpis">${tileOccupancy(data)}${tileCollection(data)}</section>${houses(data)}<div class="ll-side">${side}</div>${roomsCard(data)}`;
  }

  async function refresh(ym, quiet) {
    if (view.busy) return;
    view.busy = true;
    try {
      const data = await load(ym === undefined ? view.ym : ym);
      // 換月份時（或跨日後月份變了）從頭顯示；同一個月重新整理則保留展開狀態。
      if (data.ym !== (view.data && view.data.ym)) view.showAllUnpaid = false;
      // 房間很多時，房間一覽預設只展開第一棟，其餘點一下再展開。
      if (!view.data && data.totals.room_count > 150) data.properties.slice(1).forEach(property => view.closed.add(property.id));
      view.data = data;
      view.ym = data.is_current ? null : data.ym;
      view.loadedAt = new Date();
      render();
    } catch (error) {
      if (!quiet || !view.data) {
        const old = $('.ll-error', main);
        if (old) old.remove();
        if (!view.data) main.innerHTML = '';
        main.insertAdjacentHTML('afterbegin', T`<p class="ll-error" role="alert">讀取失敗：${esc(error.message)}　<button type="button" class="ll-pill" data-act="refresh">再試一次</button></p>`);
      }
    } finally {
      view.busy = false;
    }
  }

  function openRoom(id) {
    const room = allRooms(view.data).find(item => item.id === Number(id));
    if (!room) return;
    const month = Number(view.data.ym.slice(5));
    const rows = [];
    if (room.tenant_name) rows.push([T('房客'), esc(room.tenant_name)]);
    if (room.tenant_phone) rows.push([T('電話'), `<a href="tel:${esc(String(room.tenant_phone).replace(/[^\d+]/g, ''))}">${esc(room.tenant_phone)}</a>`]);
    if (room.rented && room.rent !== null) rows.push([T('月租'), money(room.rent)]);
    if (room.rented && room.lease_end) rows.push([T('租約到期'), T`${esc(room.lease_end)}（${leaseText(room.days_left)}）`]);
    if (view.data.is_current && room.state !== 'vacant') rows.push([T('目前狀態'), esc(T.server(room.status_label) || (room.rented ? T('出租中') : T('空房')))]);
    const bill = room.due > 0
      ? [[T`${month} 月應收`, money(room.due)], [T('已收'), money(room.paid)], [room.overpaid > 0 ? T('多繳') : T('還沒收到'), money(room.overpaid > 0 ? room.overpaid : room.unpaid)]]
      : [[T`${month} 月應收`, T('無')]];
    const list = pairs => pairs.map(([key, value]) => `<dt>${key}</dt><dd>${value}</dd>`).join('');
    dialog.innerHTML = T`<header><div><small>${esc(room.property_name)}</small><h3>${esc(room.name)}</h3></div><button type="button" class="ll-x" data-act="close" aria-label="關閉">✕</button></header>
      <p class="ll-dialog-state">${glyph(room.state)}${esc(stateText(room))}${room.unpaid > 0 ? ` ${money(room.unpaid)}` : ''}</p>
      <dl class="ll-dl">${list(rows)}${rows.length ? '<div class="sep"></div>' : ''}${list(bill)}</dl>
      <p class="ll-note">這裡只能查看。要登記收款或修改資料，請切換到「管理者」模式。</p>`;
    if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
  }
  const closeRoom = () => { if (typeof dialog.close === 'function') dialog.close(); else dialog.removeAttribute('open'); };

  document.addEventListener('click', event => {
    const mode = event.target.closest('.mode-switch [data-mode]');
    if (mode) {
      if (mode.dataset.mode !== 'manager') return;
      try { localStorage.setItem(MODE_KEY, 'manager'); } catch { /* 不能記住也照樣切換 */ }
      location.href = '/';
      return;
    }
    if (event.target.closest('[data-act="close"]')) return closeRoom();
    const act = event.target.closest('[data-act]');
    if (act && act.dataset.act === 'refresh') return refresh();
    if (act && act.dataset.act === 'toggle-unpaid') { view.showAllUnpaid = !view.showAllUnpaid; return render(); }
    const month = event.target.closest('[data-ym]');
    if (month && month.dataset.ym) return refresh(month.dataset.ym === view.data.current_ym ? null : month.dataset.ym);
    const house = event.target.closest('[data-house]');
    if (house) { const group = $(`#house-${house.dataset.house}`); if (group) { group.open = true; view.closed.delete(Number(house.dataset.house)); } return; }
    const room = event.target.closest('[data-room]');
    if (room) openRoom(room.dataset.room);
  });
  // 記住哪幾棟被收起來，重新整理後維持原樣。
  main.addEventListener('toggle', event => {
    const group = event.target.closest && event.target.closest('[data-group]');
    if (!group) return;
    const id = Number(group.dataset.group);
    if (group.open) view.closed.delete(id); else view.closed.add(id);
  }, true);
  // 回到畫面時、以及開著的時候每 5 分鐘，自動拿最新的數字（管理者那邊剛登記的收款會出現）。
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !dialog.open) refresh(undefined, true); });
  setInterval(() => { if (document.visibilityState === 'visible' && !dialog.open) refresh(undefined, true); }, 5 * 60 * 1000);

  refresh(null);
})();
