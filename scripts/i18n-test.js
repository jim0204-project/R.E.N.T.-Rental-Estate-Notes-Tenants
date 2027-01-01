// 介面語言檢查：每一段介面文字都有標記 T、都有英文，而且中文模式的輸出和原本一字不差。
// 新增文字後如果沒過，照訊息把英文補進 public/i18n-en.js。
const { spawnSync } = require('child_process');
if (!process.execArgv.includes('--expose-internals')) {   // 用 Node 內建的語法分析器，不必另外安裝
  process.exit(spawnSync(process.execPath, ['--expose-internals', __filename], { stdio: 'inherit' }).status);
}
const acorn = require('internal/deps/acorn/acorn/dist/acorn');
const walk = require('internal/deps/acorn/acorn-walk/dist/walk');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const { create, keysOf, HAN, SLOT } = require('../public/i18n');
require('../public/i18n-en');
const EN = globalThis.RENT_EN;
let checks = 0;
const failures = [];
const check = (ok, message) => { checks += 1; if (!ok) failures.push(message); };
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// 不翻的中文：程式判斷、存進資料庫的值，和印在公告單上給房客看的字。
const KEEP = {
  'app.js': ['租金', '電費', '租金 + 電費', '簽約押金', '訂金', '其他', '退租押金', '修繕', '清潔費', '代墊退還'],
  'app-upgrade.js': ['未繳', '中文'],
  'landlord.js': ['空房'],
  'meter-notice.js': ['房號', '上期度數', '本期度數', '使用度數', '單價', '金額', '水費', '合計', '房客', '抄表日', '繳費期限', '備註', '已繳', '簽名', '說明', '公', '{0} {1} {2}-{3}月 電費表({4}月繳納電費)', '{0}○○', '○○'],
  'mobile.js': ['已繳清', '溢繳', '短繳', '未繳'],
  'mobile-pages.js': ['租金', '電費', '租金 + 電費', '簽約押金', '訂金', '其他', '修繕', '清潔費', '退租押金', '代墊退還', '未繳金額', '應繳金額', '金額', '實退金額', '費用', '月租', '房源', '房號', '房客姓名', '房客', '項目', '標題', '內容', '任務類型', '中文'],
  'pay-check.js': ['繳費核對'],
  'site-tools.js': ['RENT-備份-{0}.json'],
};
const strings = (file, found) => {
  const source = read(file);
  walk.fullAncestor(acorn.parse(source, { ecmaVersion: 'latest', sourceType: /^import /m.test(source) ? 'module' : 'script', locations: true }), (node, ancestors) => {
    const text = node.type === 'Literal' && typeof node.value === 'string' ? node.value : node.type === 'TemplateLiteral' ? node.quasis.map(q => q.value.cooked).join(SLOT) : '';
    if (!HAN.test(text)) return;
    const parent = ancestors[ancestors.length - 2];
    const marked = (parent.type === 'TaggedTemplateExpression' && parent.tag.name === 'T') || (parent.type === 'CallExpression' && parent.callee.name === 'T');
    found({ text, marked, where: `${file}:${node.loc.start.line}` });
  });
};

const used = { ui: new Set(), server: new Set() };
for (const name of fs.readdirSync(path.join(root, 'public')).filter(name => name.endsWith('.js') && !/^(i18n|i18n-en|pay-parse)\.js$/.test(name))) {
  strings(`public/${name}`, ({ text, marked, where }) => {
    if (!marked) { check(keysOf(text).every(key => (KEEP[name] || []).includes(key)), `${where} 沒有標記 T：${text.replaceAll(SLOT, '…').slice(0, 60)}`); return; }
    for (const key of keysOf(text)) { used.ui.add(key); check(key in EN.ui, `${where} 沒有英文：${key}`); }
  });
}
for (const name of fs.readdirSync(path.join(root, 'public')).filter(name => name.endsWith('.html'))) {
  const html = read(`public/${name}`);
  for (const key of keysOf(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, ''))) { used.ui.add(key); check(key in EN.ui, `public/${name} 沒有英文：${key}`); }
  for (const [, key] of html.matchAll(/T\('([^']*)'\)/g)) { used.ui.add(key); check(key in EN.ui, `public/${name} 沒有英文：${key}`); }
  check(html.indexOf('i18n.js') > 0 && html.indexOf('T.page()') > html.indexOf('</main>'), `public/${name} 要載入 i18n.js 並在內容之後呼叫 T.page()`);
}
// 伺服器：匯入用的 Excel 欄名、SQL、檔名、只給 Telegram 或主控台的文字不用翻。
const SERVER_KEEP = /SELECT|repair_records WHERE|rr\.status|\.csv$|^報表_|^(🏠|✅) R\.E\.N\.T|^…還有|^之後每天|^自動備份失敗：|^R\.E\.N\.T 套房管理系統|^(房間號碼|房間|室號|上期讀數|上月度數|前期度數|前次讀數|本期讀數|本月度數|目前度數|本次讀數|使用量|用電度數|用電量|應收金額|註記|說明|房間狀態|收支明細)$/;
for (const file of ['core/api.js', 'core/router.js', 'cloud/worker.js', 'cloud/site.js', 'cloud/pc-backup.js', 'server.js']) {
  strings(file, ({ text, where }) => {
    let n = 0;
    const key = text.replaceAll(SLOT, () => `{${n++}}`), keys = key in EN.server ? [key] : keysOf(text);
    for (const key of keys) if (!SERVER_KEEP.test(key)) check(key in EN.server || key in EN.ui, `${where} 沒有英文：${key}`);
  });
}
for (const [part, table] of Object.entries(EN)) for (const [key, english] of Object.entries(table)) {
  const slots = text => new Set((text.match(/\{\d+/g) || []));
  check([...slots(english)].every(slot => slots(key).has(slot)), `${part}「${key}」的英文用了沒有的 {n}：${english}`);
  if (part === 'ui') { check(used.ui.has(key), `「${key}」已經沒有地方用到，請從 i18n-en.js 刪掉`); check(!/["<>]/.test(english), `「${key}」的英文不能有 " < >：${english}`); }
}

// 實際翻一次。
const zh = create(null), en = create(EN);
const same = (actual, expected) => check(actual === expected, `應該是「${expected}」，得到「${actual}」`);
const days = 1, name = '押金';   // 房客剛好叫「押金」也不能被翻掉
const cases = T => [T`剩 ${days} 天`, T`剩 ${12} 天`, T`<b title="修改">${name}</b>　應繳 ${'$5'}，已收 ${'$3'}`, T('儲存'), T`${name}｜${name}`];
same(cases(zh).join('\n'), `剩 1 天\n剩 12 天\n<b title="修改">押金</b>　應繳 $5，已收 $3\n儲存\n押金｜押金`);
same(cases(en).join('\n'), '1 day left\n12 days left\n<b title="Edit">押金</b> due $5, already paid $3\nSave\n押金 | 押金');
same(zh.server('幸福大樓 201 合約剩 5 天到期'), '幸福大樓 201 合約剩 5 天到期');
same(en.server('幸福大樓 201 合約剩 5 天到期'), '幸福大樓 201: lease ends in 5 days');
same(en.server('該抄電表了：11–12 月這一期還有 1 間沒抄'), 'Time to read the meters: 1 room left for Nov–Dec');
same(en.list('幸福大樓 201 還差 $500、幸福大樓 202 未繳 $7,500'), '幸福大樓 201 is $500 short, 幸福大樓 202 owes $7,500');
same(en.server('王小明說冷氣會滴水'), '王小明說冷氣會滴水');
same(en.known('退租後清潔'), 'Cleaning after move-out');
same(en.known('電費 小明代墊'), '電費 小明代墊');
same(en.server('訂金不可小於 0'), 'Holding deposit cannot be less than 0');

if (failures.length) { console.error([...new Set(failures)].join('\n')); console.error(`\ni18n：${failures.length} 項沒過（共 ${checks} 項）`); process.exit(1); }
console.log(`i18n ok: ${checks} checks`);
