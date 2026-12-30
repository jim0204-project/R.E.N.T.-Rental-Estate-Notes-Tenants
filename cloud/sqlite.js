// 把 Cloudflare Durable Object 的 SQLite（ctx.storage.sql）包成 better-sqlite3 的樣子，
// 讓 core/api.js 與 core/schema.js 不用改寫就能在雲端執行。只實作專案用到的介面：
//   db.prepare(sql).get/all/run(...args)、db.exec(sql)、db.transaction(fn)、db.pragma('table_info(x)')
// 另外累計每次請求的查詢數與讀寫列數（Cloudflare 免費額度以「讀寫列數」計算），方便檢查用量。

function createDb(ctx, options = {}) {
  const sql = ctx.storage.sql;
  // version：資料每被改動一次就加一，用來判斷快取還能不能用。
  const stats = { queries: 0, rowsRead: 0, rowsWritten: 0, version: 0, top: new Map() };
  // 同一次請求裡，完全相同的查詢只真的查一次（任何寫入都會清掉，所以不會讀到舊資料）。
  const memo = options.memo === false ? null : new Map();
  const copyRows = rows => rows.map(row => ({ ...row }));
  const READ_ONLY = /^\s*(SELECT|PRAGMA\s+table_info)\b/i;

  const execute = (query, args) => {
    // better-sqlite3 允許把參數放在單一陣列裡傳入。
    const bindings = (args.length === 1 && Array.isArray(args[0]) ? args[0] : args).map(value => (value === undefined ? null : value));
    const readOnly = READ_ONLY.test(query);
    const memoKey = readOnly && memo ? `${query}\u0000${JSON.stringify(bindings)}` : null;
    if (memoKey && memo.has(memoKey)) return copyRows(memo.get(memoKey));
    const cursor = sql.exec(query, ...bindings);
    const rows = cursor.toArray();
    if (!readOnly || cursor.rowsWritten > 0) { stats.version += 1; if (memo) memo.clear(); }
    else if (memoKey) memo.set(memoKey, copyRows(rows));
    stats.queries += 1;
    stats.rowsRead += cursor.rowsRead;
    stats.rowsWritten += cursor.rowsWritten;
    // 開發用：統計哪些查詢最花額度（設定 SQL_PROFILE=1 才啟用）。
    if (options.profile) { const key = query.replace(/\s+/g, ' ').trim().slice(0, 110); const entry = stats.top.get(key) || [0, 0]; entry[0] += 1; entry[1] += cursor.rowsRead; stats.top.set(key, entry); }
    return rows;
  };

  const db = {
    stats,
    resetStats() { stats.queries = 0; stats.rowsRead = 0; stats.rowsWritten = 0; stats.top.clear(); if (memo) memo.clear(); },
    prepare(query) {
      const isInsert = /^\s*(INSERT|REPLACE)\b/i.test(query);
      return {
        get: (...args) => execute(query, args)[0],
        all: (...args) => execute(query, args),
        run: (...args) => {
          execute(query, args);
          // 新增資料後多半會馬上用到新的 id，所以立刻取回；其他寫入沒有人讀 changes，就不多查一次。
          if (isInsert) { const meta = sql.exec('SELECT last_insert_rowid() AS id, changes() AS changes').one(); return { lastInsertRowid: meta.id, changes: meta.changes }; }
          return { lastInsertRowid: 0, get changes() { return sql.exec('SELECT changes() AS changes').one().changes; } };
        },
      };
    },
    exec(query) { execute(query, []); return db; },
    // 交易失敗會整個復原，所以結束時（不論成敗）都把版本號加一、清掉重用的查詢結果。
    transaction(fn) { return (...args) => { try { return ctx.storage.transactionSync(() => fn(...args)); } finally { stats.version += 1; if (memo) memo.clear(); } }; },
    // Durable Object 不開放 user_version、journal_mode 這類設定；外鍵預設就是開啟的。
    pragma(text) {
      const tableInfo = /^\s*table_info\((\w+)\)\s*$/i.exec(String(text));
      if (tableInfo) return execute(`PRAGMA table_info(${tableInfo[1]})`, []);
      return [];
    },
  };
  return db;
}

module.exports = createDb;
