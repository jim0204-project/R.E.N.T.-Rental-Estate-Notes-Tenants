'use strict';
// 介面語言：中文（預設）或英文，每台裝置各自記住。放在 <head> 裡，其他程式之前。
//   T`剩 ${n} 天`、T('儲存')   系統自己的文字；中文時原樣輸出，英文時查 i18n-en.js
//   T('房間', 'Rooms')         同一個中文在這裡要用別的英文時，直接寫在後面（HTML 用 data-en）
//   T.server(文字)             伺服器傳回來的訊息與標籤（整句比對，認不得就原樣顯示）
//   T.list(文字)               同上，用「、」隔開的一串，一項一項翻
//   T.known(文字)              系統自動寫的標題、備註；要整句一樣才翻，使用者自己寫的不動
//   T.page()                   把 HTML 檔裡寫好的文字換成英文
// 只翻系統自己的文字；房客姓名、備註這些使用者輸入的內容不會動到。
// 新增或修改文字後，node scripts/i18n-test.js 會列出哪一句還沒有英文。
(root => {
  const KEY = 'rent_lang', HAN = /[\u3400-\u9fff]/, SLOT = '\ue000';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // 一段文字＝標籤、引號、換行之間含有中文的部分；${} 依序記成 {0}、{1}…
  const RUN = /[^<>"\n]*[\u3400-\u9fff][^<>"\n]*/g;
  // 夾在資料中間、沒有中文字的全形標點，英文時換成半形
  const MARKS = { '，': ', ', '、': ', ', '：': ': ', '；': '; ', '。': '. ', '（': ' (', '）': ')', '｜': ' | ', '／': '/', '～': ' – ', '　': ' ', '？': '?', '！': '!', '「': '“', '」': '”', '・': ' · ' };
  const marks = text => text.replace(/[，、：；。（）｜／～　？！「」・]/g, mark => MARKS[mark]);
  const numbered = run => { let n = 0; return run.trim().replace(/\ue000/g, () => `{${n++}}`); };
  const keysOf = text => (text.match(RUN) || []).map(numbered);
  // 英文裡的 {0:s}＝不是 1 就加 s；{0:mon}＝月份名稱
  const fill = (value, format) => (format === 's' ? (String(value).trim() === '1' ? '' : 's') : format === 'mon' ? MONTHS[Number(value) - 1] || value : value);

  function build(strings, table) {   // 把模板換成英文，回傳 [文字, 位置, 文字, 位置…]
    const joined = strings.join(SLOT), parts = [];
    let at = 0, slot = 0;
    const push = text => { for (const [i, piece] of text.split(SLOT).entries()) { if (i) parts.push([slot++]); if (piece) parts.push(marks(piece)); } };
    for (const match of joined.matchAll(RUN)) {
      push(joined.slice(at, match.index));
      const run = match[0], english = table[numbered(run)], first = slot;
      at = match.index + run.length;
      if (english === undefined) { push(run); continue; }
      parts.push(marks(/^\s*/.exec(run)[0]));
      for (const piece of english.split(/(\{\d+(?::\w+)?\})/)) {
        const m = /^\{(\d+)(?::(\w+))?\}$/.exec(piece);
        parts.push(m ? [first + Number(m[1]), m[2]] : piece);
      }
      parts.push(marks(/\s*$/.exec(run)[0]));
      slot = first + run.split(SLOT).length - 1;
    }
    push(joined.slice(at));
    return parts;
  }
  const render = (parts, values) => parts.map(part => (typeof part === 'string' ? part : fill(values[part[0]], part[1]))).join('');

  function create(table) {   // table 是 null 就是中文
    const templates = new WeakMap(), plain = new Map();
    const T = (text, ...values) => {
      if (Array.isArray(text)) {
        if (!table) return text.reduce((out, piece, i) => out + values[i - 1] + piece);
        if (!templates.has(text)) templates.set(text, build(text, table.ui));
        return render(templates.get(text), values);
      }
      if (!table || typeof text !== 'string') return text;
      if (values.length) return values[0];
      if (!plain.has(text)) plain.set(text, render(build([text], table.ui), []));
      return plain.get(text);
    };
    let patterns = null;
    const server = text => {
      if (!table || typeof text !== 'string' || !HAN.test(text)) return text;
      const exact = table.server[text] ?? table.ui[text];
      if (exact !== undefined) return exact;
      patterns = patterns || Object.entries(table.server).filter(([key]) => key.includes('{'))
        .sort((a, b) => b[0].replace(/\{\d+\}/g, '').length - a[0].replace(/\{\d+\}/g, '').length)
        .map(([key, english]) => [new RegExp(`^${key.split(/\{\d+\}/).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([\\s\\S]*?)')}$`), english]);
      for (const [pattern, english] of patterns) {
        const found = pattern.exec(text);
        if (found) return english.replace(/\{(\d+)(?::(\w+))?\}/g, (_, i, format) => fill(server(found[Number(i) + 1]), format));
      }
      return text;
    };
    T.server = server;
    T.list = text => (table && typeof text === 'string' ? text.split('、').map(server).join(', ').replace(/｜/g, ' | ') : text);
    T.known = text => (table && table.server[text]) || text;
    T.lang = table ? 'en' : 'zh';
    return T;
  }

  if (!root.document) { module.exports = { create, keysOf, HAN, SLOT }; return; }

  let lang = 'zh';
  try { if (localStorage.getItem(KEY) === 'en') lang = 'en'; } catch { /* 無痕模式不能存，照預設 */ }
  if (lang === 'en') {
    document.documentElement.lang = 'en';
    // 英文比中文長：換成英文字型、表格欄名可以折行、手機標題列放得下
    document.write(`<style>
      html[lang="en"] body, html[lang="en"] .table-wrap th { font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif; }
      html[lang="en"] body:has(> .stage) { font-family: "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif; } html[lang="en"] .stage ~ *, html[lang="en"] .tools { font-family: "Segoe UI", -apple-system, "Microsoft JhengHei", sans-serif; }
      html[lang="en"] .table-wrap th { white-space: normal; letter-spacing: 0; line-height: 1.25; }
      @media (max-width: 480px) { html[lang="en"] .appbar-title strong { font-size: 16px; line-height: 1.15; } html[lang="en"] #appbar-sub { display: none; } }
    </style>`);
    // 匯出的 CSV 跟著介面語言
    document.addEventListener('click', event => { const link = event.target.closest?.('a[href^="/api/export/"]'); if (link && !/[?&]lang=/.test(link.href)) link.href += `${link.href.includes('?') ? '&' : '?'}lang=en`; }, true);
    if (!root.RENT_EN) document.write('<script src="/i18n-en.js"><\/script>');
  }
  let current = null;
  const ready = () => (current = current || create(lang === 'en' ? root.RENT_EN || null : null));
  const T = (...args) => ready()(...args);
  T.lang = lang;
  T.server = text => ready().server(text);
  T.list = text => ready().list(text);
  T.known = text => ready().known(text);
  T.set = value => { try { localStorage.setItem(KEY, value); } catch { /* 不能記住 */ } location.reload(); };
  T.page = () => {
    if (lang !== 'en') return;
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.currentNode; node; node = walker.nextNode()) {
      if (node.nodeType === 3) {
        const parent = node.parentElement;
        if (!HAN.test(node.data) || /^(SCRIPT|STYLE)$/.test(parent.tagName)) continue;
        if (parent.tagName === 'OPTION' && !parent.hasAttribute('value')) parent.setAttribute('value', parent.value);   // 選項的值維持中文，只換顯示
        node.data = parent.dataset.en ? node.data.replace(node.data.trim(), parent.dataset.en) : T(node.data);
      } else for (const name of ['placeholder', 'title', 'aria-label', 'alt', 'data-placeholder']) if (HAN.test(node.getAttribute(name) || '')) node.setAttribute(name, T(node.getAttribute(name)));
    }
  };
  root.T = T;
})(globalThis);
