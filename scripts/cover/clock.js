// 示範畫面的日期固定在 2026-12-28，圖片不會因為哪天重做而變樣。Node 和瀏覽器都載入這段。
(() => {
  const Real = Date, shift = Real.parse('2026-12-28T12:30:00+08:00') - Real.now();
  globalThis.Date = class extends Real {
    constructor(...args) { if (args.length) super(...args); else super(Real.now() + shift); }
    static now() { return Real.now() + shift; }
  };
})();
