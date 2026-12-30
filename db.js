// 電腦版資料庫：專案資料夾裡的 apartment.db（SQLite）。結構與升級邏輯在 core/schema.js，和雲端版共用。
// 測試可用 APARTMENT_DB_PATH 指到暫存資料庫，不會碰到正式資料。
const Database = require('better-sqlite3');
const path = require('path');
const migrate = require('./core/schema');

const databasePath = process.env.APARTMENT_DB_PATH || path.join(__dirname, 'apartment.db');
const db = new Database(databasePath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
migrate(db);
db.pragma(`user_version = ${migrate.SCHEMA_VERSION}`);

module.exports = db;
