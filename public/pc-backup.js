// 雲端版的「自動備份到電腦」設定（電腦版設定頁、手機版「更多」共用）。
// 設定存在雲端，家裡的電腦每 15 分鐘來讀一次；這裡不會直接碰到電腦的檔案。
'use strict';
window.PcBackup = (() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const size = bytes => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
  let timer = null;

  function statusHtml(state) {
    const r = state.report;
    if (!state.connected) return T('<p class="pc-note">還沒有電腦連上。這是選用功能：要先在 Windows 電腦安裝 R.E.N.T，再點兩下資料夾裡的「雲端備份設定」，輸入一次密碼。</p>');
    const lines = [`<b>${r.last_ok ? T`上次成功：${esc(r.last_ok.slice(5, 16))}（${size(r.size)}）` : T('還沒有備份過')}</b>`,
      T`<p class="pc-note">資料夾內 ${r.count} 份．電腦「${esc(r.computer)}」最後回報 ${esc(r.seen_at.slice(5, 16))}</p>`];
    if (r.error) lines.push(T`<p class="pc-note" style="color:var(--pc-red)">${esc(r.error_at.slice(5, 16))} 備份失敗：${esc(r.error)}</p>`);
    if (state.run_pending) lines.push(T`<p class="pc-note" style="color:var(--pc-orange)">已通知電腦馬上備份，最多等 15 分鐘。</p>`);
    if (state.minutes_since_seen > 45) lines.push(T('<p class="pc-note" style="color:var(--pc-orange)">電腦有一陣子沒回報了，可能關機或睡眠中；開機登入後會自動補做。</p>'));
    return lines.join('');
  }
  function showBadge(badge, state) {
    if (!badge) return;
    const [text, color] = !state.connected ? [T('尚未連上電腦'), 'muted'] : state.report.error ? [T('上次失敗'), 'orange'] : state.settings.enabled ? [T`每天 ${state.settings.time}`, 'green'] : [T('已關閉'), 'muted'];
    badge.textContent = text; badge.className = `game-badge ${color}`;
  }

  // box：放在哪個元素裡；api、toast 用所在頁面自己的。
  async function mount(box, { api, toast, badge = null }) {
    clearInterval(timer);
    let state = await api('/api/pc-backup');
    const s = state.settings;
    box.innerHTML = T`<div class="pc">
      <p class="pc-hint">電腦每天把雲端的全部資料下載一份，存到電腦上指定的資料夾（放在 iCloud 雲碟或 Google 雲端硬碟的資料夾裡就會自動上傳）。電腦要開著並登入；錯過的會在開機登入後補做。</p>
      <div class="pc-section" data-pcb="status"></div>
      <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" data-pcb="enabled" style="width:22px;height:22px;min-height:0;flex:none"${s.enabled ? ' checked' : ''}> 每天自動備份</label>
      <label class="pc-field"><span>每天幾點備份（電腦的時間）</span><input class="pc-input" type="time" data-pcb="time" value="${esc(s.time)}"></label>
      <label class="pc-field"><span>備份到電腦上的哪個資料夾</span><input class="pc-input" type="text" data-pcb="folder" value="${esc(s.folder)}" placeholder="例如 G:\\我的雲端硬碟\\RENT" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label class="pc-field"><span>自動備份保留幾份</span><input class="pc-input" type="number" min="1" max="365" inputmode="numeric" data-pcb="keep" value="${esc(s.keep)}"></label>
      <div class="pc-actions"><button type="button" class="btn" data-pcb="save">儲存設定</button><button type="button" class="btn primary" data-pcb="run">立即備份一次</button></div>
      <p class="pc-hint">電腦每 15 分鐘讀一次設定，所以修改和「立即備份」都不是馬上執行。換資料夾後，舊資料夾裡的備份不會搬過去，也不會刪除。備份檔含房客個資，資料夾不要分享給別人。</p></div>`;
    const part = name => box.querySelector(`[data-pcb="${name}"]`);
    const show = next => { state = next; part('status').innerHTML = statusHtml(state); part('run').disabled = !state.connected; showBadge(badge, state); };
    const save = () => api('/api/pc-backup', { method: 'PUT', body: { enabled: part('enabled').checked, time: part('time').value, folder: part('folder').value.trim(), keep: Number(part('keep').value) } });
    const work = action => async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try { await action(); } catch (error) { toast(error.message, true); }
      button.disabled = button === part('run') && !state.connected;
    };
    part('save').addEventListener('click', work(async () => { show(await save()); toast(T('設定已儲存，電腦 15 分鐘內會讀到')); }));
    part('run').addEventListener('click', work(async () => { await save(); show(await api('/api/pc-backup/run', { method: 'POST', body: {} })); toast(T('已通知電腦，最多等 15 分鐘')); }));
    show(state);
    // 等電腦執行「立即備份」時自動更新狀態；只更新狀態文字，不動輸入中的欄位。
    timer = setInterval(async () => {
      if (!box.isConnected || !part('status')) return clearInterval(timer);
      if (!state.run_pending || document.hidden || !box.offsetParent) return;
      try { show(await api('/api/pc-backup')); } catch (_) { /* 下次再試 */ }
    }, 20000);
  }
  return { mount };
})();
