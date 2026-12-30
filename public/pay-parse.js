// 繳費核對用：從「轉帳通知的文字」或「照片辨識出來的文字」裡找出金額與日期。
// 瀏覽器（電腦版、手機版）與測試程式（Node）共用同一份。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RentPayParse = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const FULL_WIDTH = { '，': ',', '．': '.', '＄': '$', '：': ':', '／': '/', '－': '-', '（': '(', '）': ')', '＊': '*', '　': ' ' };
  function normalize(text) {
    return String(text || '')
      .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/[Ａ-Ｚａ-ｚ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/[，．＄：／－（）＊　]/g, ch => FULL_WIDTH[ch])
      .replace(/([\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])/g, '$1')   // 照片辨識會在中文字之間加空白：「轉 帳 金 額」
      .replace(/(\d)\s*,\s*(\d{3})(?!\d)/g, '$1,$2')     // 照片辨識常把 8,500 拆成「8, 500」
      .replace(/(\d)\s*,\s*(\d{3})(?!\d)/g, '$1,$2')
      .replace(/\r/g, '');
  }
  const pad = n => String(n).padStart(2, '0');
  const validDate = (y, m, d) => y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31;

  // 找出文字裡的日期（西元、民國、只有月日都接受），回傳 YYYY-MM-DD；找不到回傳空字串。
  function findDate(text, today) {
    const thisYear = Number(String(today || '').slice(0, 4)) || new Date().getFullYear();
    let match = /(\d{2,4})\s*[\/\-.年]\s*(\d{1,2})\s*[\/\-.月]\s*(\d{1,2})/.exec(text);
    if (match) {
      let year = Number(match[1]);
      if (year < 200) year += 1911;                  // 民國年
      if (validDate(year, Number(match[2]), Number(match[3]))) return `${year}-${pad(match[2])}-${pad(match[3])}`;
    }
    match = /(?:^|[^\d\/])(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*日?(?![\d\/])/.exec(text);
    if (match && validDate(thisYear, Number(match[1]), Number(match[2]))) return `${thisYear}-${pad(match[1])}-${pad(match[2])}`;
    return '';
  }

  const KEY_AMOUNT = /(轉帳金額|轉出金額|轉入金額|交易金額|付款金額|匯款金額|繳費金額|存入金額|入帳金額|實付金額|支付金額|總金額|金額|已轉帳|已轉|轉帳|匯款|匯入|存入|入帳|轉入|收到|付款|支付|繳|房租|租金|amount|total|paid|transfer)/i;
  const KEY_BALANCE = /(餘額|結餘|balance)/i;
  const KEY_FEE = /(手續費|fee)/i;
  const KEY_ID = /(帳號|帳戶|戶號|代碼|代號|序號|編號|單號|末|後)\s*[\d五四六七八五碼:：#＃()\-\s]*$/;
  const CURRENCY_BEFORE = /(NT\s*\$|NTD|TWD|新[臺台]幣|[$＄])\s*$/i;
  const CURRENCY_AFTER = /^\s*(元|塊|圓|NTD|TWD)/i;

  // expected：可能的正確答案（例如這間房的尚欠金額、應繳金額、租金），辨識結果剛好相符時優先採用。
  function parse(text, options) {
    const opts = options || {};
    const expected = (opts.expected || []).map(Number).filter(n => Number.isFinite(n) && n > 0);
    const clean = normalize(text);
    const date = findDate(clean, opts.today);
    // 先把日期、時間遮掉，免得「2026/12/05 14:32」被當成金額。
    const masked = clean
      .replace(/\d{2,4}\s*[\/\-.年]\s*\d{1,2}\s*[\/\-.月]\s*\d{1,2}\s*日?/g, m => ' '.repeat(m.length))
      .replace(/\d{1,2}\s*:\s*\d{2}(\s*:\s*\d{2})?/g, m => ' '.repeat(m.length))
      .replace(/\d{1,2}\s*月\s*\d{1,2}\s*日/g, m => ' '.repeat(m.length));
    const found = new Map();
    const pattern = /\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?/g;
    let match;
    while ((match = pattern.exec(masked))) {
      const raw = match[0];
      const before = masked.slice(Math.max(0, match.index - 14), match.index);
      const after = masked.slice(match.index + raw.length, match.index + raw.length + 6);
      const hasComma = raw.includes(',');
      const digits = raw.replace(/[,.]/g, '');
      const value = Math.round(Number(raw.replace(/,/g, '')) * 100) / 100;
      if (!Number.isFinite(value) || value <= 0) continue;
      if (/[*xX＊]\s*$/.test(before) || /^\s*[*xX＊]/.test(after)) continue;        // 遮罩過的帳號片段
      if (!hasComma && digits.length >= 8) continue;                               // 帳號、電話、交易序號
      if (!hasComma && /^0\d+$/.test(raw)) continue;                               // 0 開頭的不是金額
      if (/\(\s*$/.test(before) && /^\s*\)/.test(after) && digits.length === 3) continue;   // (822) 銀行代碼
      if (/^\s*[-–]\s*\d/.test(after) || /\d\s*[-–]\s*$/.test(before)) continue;   // 123-456-789 這類帳號
      let score = 0;
      const nearBefore = before.slice(-10);
      if (CURRENCY_BEFORE.test(before)) score += 5;
      if (CURRENCY_AFTER.test(after)) score += 5;
      if (KEY_AMOUNT.test(before)) score += 6;
      if (hasComma) score += 2;
      if (value >= 1000) score += 1;
      if (KEY_BALANCE.test(nearBefore)) score -= 9;
      if (KEY_FEE.test(nearBefore)) score -= 9;
      if (KEY_ID.test(before)) score -= 6;
      if (value < 100) score -= 3;
      if (expected.includes(value)) score += 10;
      const previous = found.get(value);
      if (!previous || score > previous.score) found.set(value, { value, score, index: match.index, text: raw });
    }
    const amounts = [...found.values()].sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 6);
    const best = amounts.length && amounts[0].score > -3 ? amounts[0].value : null;
    return { amount: best, amounts: amounts.map(item => ({ value: item.value, score: item.score })), date, text: clean.trim() };
  }

  return { parse, normalize, findDate };
});
