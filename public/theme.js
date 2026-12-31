'use strict';
// 畫面顏色：淺色、深色，或跟隨裝置設定。每台裝置各自記住；放在 <head> 裡，畫面一出現就是對的顏色。
window.RentTheme = (() => {
  const KEY = 'rent_theme', root = document.documentElement, systemDark = matchMedia('(prefers-color-scheme: dark)');
  let picked = null;
  try { picked = localStorage.getItem(KEY); } catch { /* 無痕模式不能存，照預設 */ }
  // 還沒選過：電腦版維持原本的深色，其他頁面跟隨裝置。
  const choice = () => (['auto', 'light', 'dark'].includes(picked) ? picked : root.dataset.themeDefault || 'auto');
  const current = () => (choice() === 'auto' ? (systemDark.matches ? 'dark' : 'light') : choice());
  function apply() {
    root.dataset.theme = current();
    const toLight = current() === 'dark', next = toLight ? T('淺色') : T('深色');
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      button.textContent = `${toLight ? '☀️' : '🌙'}${button.dataset.themeToggle === 'icon' ? '' : ` ${next}`}`;
      button.title = T`切換成${next}畫面`;
      button.setAttribute('aria-label', button.title);
    }
  }
  function set(value) {
    picked = value;
    try { localStorage.setItem(KEY, value); } catch { /* 這次開著時有效 */ }
    apply();
  }
  systemDark.addEventListener('change', apply);
  // 同一台裝置開了兩個分頁時一起換。
  window.addEventListener('storage', event => { if (event.key === KEY) { picked = event.newValue; apply(); } });
  document.addEventListener('DOMContentLoaded', apply);
  document.addEventListener('click', event => { if (event.target.closest('[data-theme-toggle]')) set(current() === 'dark' ? 'light' : 'dark'); });
  apply();
  return { choice, set };
})();
