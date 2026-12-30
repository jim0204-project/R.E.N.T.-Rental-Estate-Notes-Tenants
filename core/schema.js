// R.E.N.T 資料庫結構與相容式升級（只新增、不改寫既有資料）。
// 電腦版（better-sqlite3）與雲端版（Durable Object SQLite）共用；db 需提供 exec / prepare / pragma('table_info(x)')。
// nowSql：預設值用的「現在時間」SQL。電腦版用本機時區；雲端沒有本機時區，固定用台北時間（+8 小時）。
const SCHEMA_VERSION = 3;

function migrate(db, options = {}) {
const nowSql = options.nowSql || "datetime('now','localtime')";

db.exec(`
CREATE TABLE IF NOT EXISTS properties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT DEFAULT '',
  note TEXT DEFAULT '',
  electricity_rate REAL NOT NULL DEFAULT 5,
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  rent REAL NOT NULL DEFAULT 0,
  tenant_name TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  social_id TEXT DEFAULT '',
  note TEXT DEFAULT '',
  is_rented INTEGER NOT NULL DEFAULT 0,
  status TEXT DEFAULT 'vacant',
  status_override TEXT DEFAULT '',
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
  current_tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);

CREATE TABLE IF NOT EXISTS electricity_readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  ym TEXT NOT NULL,
  period_start_ym TEXT,
  period_end_ym TEXT,
  billing_ym TEXT,
  room_number TEXT DEFAULT '',
  prev_reading REAL,
  curr_reading REAL,
  usage REAL,
  rate REAL NOT NULL DEFAULT 5,
  fee REAL,
  source TEXT NOT NULL DEFAULT 'manual',
  import_batch_id INTEGER,
  source_file_name TEXT DEFAULT '',
  source_file_hash TEXT DEFAULT '',
  source_sheet_name TEXT DEFAULT '',
  source_sheet_title TEXT DEFAULT '',
  force_in_billing INTEGER NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql}),
  UNIQUE(room_id, ym)
);

CREATE TABLE IF NOT EXISTS electricity_import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  period_start_year INTEGER NOT NULL,
  period_start_month INTEGER NOT NULL,
  period_end_year INTEGER NOT NULL,
  period_end_month INTEGER NOT NULL,
  billing_year INTEGER NOT NULL,
  billing_month INTEGER NOT NULL,
  unit_price REAL NOT NULL DEFAULT 5,
  force_in_billing INTEGER NOT NULL DEFAULT 0,
  filename TEXT NOT NULL DEFAULT '',
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  invalid_rows INTEGER NOT NULL DEFAULT 0,
  imported_rows INTEGER NOT NULL DEFAULT 0,
  updated_rows INTEGER NOT NULL DEFAULT 0,
  skipped_rows INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'preview',
  preview_json TEXT NOT NULL DEFAULT '[]',
  source_file_name TEXT NOT NULL DEFAULT '',
  source_file_hash TEXT NOT NULL DEFAULT '',
  sheet_name TEXT NOT NULL DEFAULT '',
  sheet_title TEXT NOT NULL DEFAULT '',
  roc_year INTEGER,
  reading_period_start TEXT,
  reading_period_end TEXT,
  billing_year_month TEXT,
  row_count INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  warning_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  selected_mode TEXT NOT NULL DEFAULT 'latest_unimported',
  reimport_of_id INTEGER,
  updated_at TEXT,
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  committed_at TEXT
);

CREATE TABLE IF NOT EXISTS repair_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
  date TEXT NOT NULL,
  title TEXT DEFAULT '',
  description TEXT DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  cost REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '待處理',
  is_billable INTEGER NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);

CREATE TABLE IF NOT EXISTS monthly_billings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  ym TEXT NOT NULL,
  rent REAL NOT NULL DEFAULT 0,
  charge_electricity INTEGER NOT NULL DEFAULT 0,
  electricity_fee REAL,
  due_amount REAL NOT NULL DEFAULT 0,
  paid_amount REAL NOT NULL DEFAULT 0,
  unpaid_amount REAL NOT NULL DEFAULT 0,
  overpaid_amount REAL NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT '未繳',
  paid_date TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql}),
  water_fee REAL NOT NULL DEFAULT 0,
  rent_manual INTEGER NOT NULL DEFAULT 0,
  adjustment REAL NOT NULL DEFAULT 0,
  tenant_id INTEGER
);

CREATE TABLE IF NOT EXISTS tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  social_id TEXT DEFAULT '',
  social_account_id TEXT DEFAULT '',
  id_number_optional TEXT DEFAULT '',
  national_id TEXT DEFAULT '',
  birth_date TEXT DEFAULT '',
  household_address TEXT DEFAULT '',
  registered_address TEXT DEFAULT '',
  emergency_contact_name TEXT DEFAULT '',
  emergency_contact_relation TEXT DEFAULT '',
  emergency_contact_phone TEXT DEFAULT '',
  guarantor_name TEXT DEFAULT '',
  guarantor_phone TEXT DEFAULT '',
  is_archived INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  archived_reason TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);

CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  social_id TEXT DEFAULT '',
  reserved_date TEXT NOT NULL,
  expected_move_in_date TEXT NOT NULL,
  deposit_amount REAL NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);

CREATE TABLE IF NOT EXISTS leases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  monthly_rent REAL NOT NULL DEFAULT 0,
  deposit_amount REAL NOT NULL DEFAULT 0,
  rent_due_day INTEGER NOT NULL DEFAULT 5,
  electricity_billing_rule TEXT NOT NULL DEFAULT 'odd_month',
  status TEXT NOT NULL DEFAULT 'active',
  is_archived INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  archived_reason TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);

CREATE TABLE IF NOT EXISTS monthly_account_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year_month TEXT NOT NULL,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
  lease_id INTEGER REFERENCES leases(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  category TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  source_type TEXT NOT NULL DEFAULT 'manual',
  source_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);

CREATE TABLE IF NOT EXISTS payment_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year_month TEXT NOT NULL,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
  billing_id INTEGER REFERENCES monthly_billings(id) ON DELETE SET NULL,
  amount REAL NOT NULL DEFAULT 0,
  payment_date TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);

CREATE TABLE IF NOT EXISTS move_outs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lease_id INTEGER NOT NULL REFERENCES leases(id) ON DELETE RESTRICT,
  move_out_date TEXT NOT NULL,
  final_meter_reading REAL,
  reason TEXT DEFAULT '',
  deposit_amount REAL NOT NULL DEFAULT 0,
  unpaid_rent REAL NOT NULL DEFAULT 0,
  unpaid_electricity REAL NOT NULL DEFAULT 0,
  repair_deduction REAL NOT NULL DEFAULT 0,
  cleaning_fee REAL NOT NULL DEFAULT 0,
  other_deduction REAL NOT NULL DEFAULT 0,
  refund_amount REAL NOT NULL DEFAULT 0,
  settlement_status TEXT NOT NULL DEFAULT 'draft',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);

CREATE TABLE IF NOT EXISTS notice_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (${nowSql})
);
CREATE TABLE IF NOT EXISTS power_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  ym TEXT NOT NULL,
  reading REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql}),
  UNIQUE(room_id, ym)
);
CREATE TABLE IF NOT EXISTS housekeeping_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'cleaning',
  title TEXT NOT NULL DEFAULT '',
  description TEXT DEFAULT '',
  cost REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  due_date TEXT,
  completed_date TEXT,
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (${nowSql}),
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (${nowSql})
);
`);

function columns(table) {
  return new Set(db.pragma(`table_info(${table})`).map(x => x.name));
}

function addColumn(table, name, definition) {
  if (!columns(table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
}

// Existing installations predate the formal tenant/lease model. These are
// additive columns only; the legacy room fields remain the source of truth for
// old screens and exports.
addColumn('rooms', 'status_override', "TEXT DEFAULT ''");
addColumn('rooms', 'status', "TEXT DEFAULT 'vacant'");
addColumn('rooms', 'tenant_id', 'INTEGER');
addColumn('rooms', 'current_tenant_id', 'INTEGER');
// 1＝台電帳單（例如店面，房客自己繳台電）：不用抄表、不列入電費公告單；0＝專用電表。
addColumn('rooms', 'own_power', 'INTEGER DEFAULT 0');
addColumn('tenants', 'social_account_id', "TEXT DEFAULT ''");
addColumn('tenants', 'national_id', "TEXT DEFAULT ''");
addColumn('tenants', 'birth_date', "TEXT DEFAULT ''");
addColumn('tenants', 'household_address', "TEXT DEFAULT ''");
addColumn('tenants', 'registered_address', "TEXT DEFAULT ''");
addColumn('tenants', 'emergency_contact_relation', "TEXT DEFAULT ''");
addColumn('tenants', 'guarantor_name', "TEXT DEFAULT ''");
addColumn('tenants', 'guarantor_phone', "TEXT DEFAULT ''");
addColumn('tenants', 'guarantor_national_id', "TEXT DEFAULT ''");
addColumn('tenants', 'guarantor_household_address', "TEXT DEFAULT ''");
addColumn('tenants', 'is_archived', 'INTEGER NOT NULL DEFAULT 0');
addColumn('tenants', 'archived_at', 'TEXT');
addColumn('tenants', 'archived_reason', "TEXT DEFAULT ''");
addColumn('leases', 'is_archived', 'INTEGER NOT NULL DEFAULT 0');
addColumn('leases', 'archived_at', 'TEXT');
addColumn('leases', 'archived_reason', "TEXT DEFAULT ''");
addColumn('electricity_readings', 'period_start_ym', 'TEXT');
addColumn('electricity_readings', 'period_end_ym', 'TEXT');
addColumn('electricity_readings', 'billing_ym', 'TEXT');
addColumn('electricity_readings', 'room_number', "TEXT DEFAULT ''");
addColumn('electricity_readings', 'source', "TEXT NOT NULL DEFAULT 'manual'");
addColumn('electricity_readings', 'import_batch_id', 'INTEGER');
addColumn('electricity_readings', 'source_file_name', "TEXT DEFAULT ''");
addColumn('electricity_readings', 'source_file_hash', "TEXT DEFAULT ''");
addColumn('electricity_readings', 'source_sheet_name', "TEXT DEFAULT ''");
addColumn('electricity_readings', 'source_sheet_title', "TEXT DEFAULT ''");
addColumn('electricity_readings', 'force_in_billing', 'INTEGER NOT NULL DEFAULT 0');
addColumn('electricity_readings', 'note', "TEXT DEFAULT ''");
addColumn('move_outs', 'reason', "TEXT DEFAULT ''");
addColumn('repair_records', 'tenant_id', 'INTEGER');
addColumn('repair_records', 'title', "TEXT DEFAULT ''");
addColumn('repair_records', 'description', "TEXT DEFAULT ''");
addColumn('repair_records', 'is_billable', 'INTEGER NOT NULL DEFAULT 0');
addColumn('repair_records', 'completed_date', 'TEXT');
addColumn('repair_records', 'type', "TEXT NOT NULL DEFAULT 'repair'");
addColumn('electricity_import_batches', 'source_file_name', "TEXT NOT NULL DEFAULT ''");
addColumn('electricity_import_batches', 'source_file_hash', "TEXT NOT NULL DEFAULT ''");
addColumn('electricity_import_batches', 'sheet_name', "TEXT NOT NULL DEFAULT ''");
addColumn('electricity_import_batches', 'sheet_title', "TEXT NOT NULL DEFAULT ''");
addColumn('electricity_import_batches', 'roc_year', 'INTEGER');
addColumn('electricity_import_batches', 'reading_period_start', 'TEXT');
addColumn('electricity_import_batches', 'reading_period_end', 'TEXT');
addColumn('electricity_import_batches', 'billing_year_month', 'TEXT');
addColumn('electricity_import_batches', 'row_count', 'INTEGER NOT NULL DEFAULT 0');
addColumn('electricity_import_batches', 'imported_count', 'INTEGER NOT NULL DEFAULT 0');
addColumn('electricity_import_batches', 'warning_count', 'INTEGER NOT NULL DEFAULT 0');
addColumn('electricity_import_batches', 'error_count', 'INTEGER NOT NULL DEFAULT 0');
addColumn('electricity_import_batches', 'selected_mode', "TEXT NOT NULL DEFAULT 'latest_unimported'");
addColumn('electricity_import_batches', 'reimport_of_id', 'INTEGER');
addColumn('electricity_import_batches', 'updated_at', 'TEXT');

// 2026-12 升級：租約補上簽約日／起始電表／水費設定；抄表紀錄補上水表欄位；
// 報帳補上水費與「手動改過租金」旗標。全部為新增欄位，不改寫既有資料。
addColumn('leases', 'sign_date', "TEXT DEFAULT ''");
addColumn('leases', 'initial_meter_reading', 'REAL');
addColumn('leases', 'water_mode', "TEXT NOT NULL DEFAULT 'none'"); // none=不收 | fixed=固定月費 | meter=水表計費
addColumn('leases', 'water_fee', 'REAL NOT NULL DEFAULT 0');
addColumn('leases', 'initial_water_reading', 'REAL');
addColumn('leases', 'ended_date', 'TEXT'); // 實際退租／終止日（可能早於合約結束日）
addColumn('leases', 'first_rent_payment_id', 'INTEGER'); // 簽約時打勾「已收第一個月租金」所記的那筆收款
addColumn('leases', 'skipped_periods', "TEXT DEFAULT ''"); // 打勾跳過、不算未繳的計費期間：2025-01,2025-02,…
addColumn('move_outs', 'extra_items', "TEXT DEFAULT ''"); // 退租結算的其他收支：[{ type: 'charge'|'give', label, amount }]
addColumn('move_outs', 'balance_amount', 'REAL'); // 結算金額（房客的角度）：正數是房客實收（可能比押金多），負數是要跟房客收的
addColumn('properties', 'water_rate', 'REAL NOT NULL DEFAULT 0');
// 電費公告單：標題用的名稱（例如社區名）與表格下方的公告文字，每棟各自記住。
addColumn('properties', 'notice_title', "TEXT DEFAULT ''");
addColumn('properties', 'notice_text', "TEXT DEFAULT ''");
// 公告單的字體大小、顏色與圖片位置（JSON）；notice_text 仍存純文字。
addColumn('properties', 'notice_rich', "TEXT DEFAULT ''");
addColumn('properties', 'notice_style', "TEXT DEFAULT ''");
// 收支是哪一天的；舊資料只有月份，留空。
addColumn('monthly_account_items', 'item_date', "TEXT DEFAULT ''");
addColumn('electricity_readings', 'reading_date', "TEXT DEFAULT ''");
addColumn('electricity_readings', 'water_prev_reading', 'REAL');
addColumn('electricity_readings', 'water_curr_reading', 'REAL');
addColumn('electricity_readings', 'water_usage', 'REAL');
addColumn('electricity_readings', 'water_rate', 'REAL');
addColumn('electricity_readings', 'water_fee', 'REAL');
addColumn('monthly_billings', 'water_fee', 'REAL NOT NULL DEFAULT 0');
addColumn('monthly_billings', 'rent_manual', 'INTEGER NOT NULL DEFAULT 0');
// 帳單改成「每間房、每個月、每位房客一張」（tenant_id；空房是 NULL），同一個月交接時新舊房客分開算。
// 舊資料表限制一間房一個月只能一張，這種限制不能直接拿掉，所以換一張新表再把資料原封不動搬過去。
// adjustment：本月調整（減免是負數、加收是正數）。
if (!columns('monthly_billings').has('tenant_id')) {
  db.transaction(() => {
    const kept = 'id, property_id, room_id, ym, rent, charge_electricity, electricity_fee, due_amount, paid_amount, unpaid_amount, overpaid_amount, payment_status, paid_date, note, created_at, updated_at, water_fee, rent_manual';
    const count = sql => db.prepare(sql).get().n;
    const linked = 'SELECT COUNT(*) AS n FROM payment_records WHERE billing_id IS NOT NULL';
    const before = [count('SELECT COUNT(*) AS n FROM monthly_billings'), count(linked)];
    // 移除舊表時，收款紀錄對帳單的連結會被清空，先記下來再接回去。
    db.exec('CREATE TABLE upgrade_payment_links AS SELECT id, billing_id FROM payment_records WHERE billing_id IS NOT NULL');
    db.exec(`CREATE TABLE monthly_billings_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
      room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      ym TEXT NOT NULL,
      rent REAL NOT NULL DEFAULT 0,
      charge_electricity INTEGER NOT NULL DEFAULT 0,
      electricity_fee REAL,
      due_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      unpaid_amount REAL NOT NULL DEFAULT 0,
      overpaid_amount REAL NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT '未繳',
      paid_date TEXT DEFAULT '',
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (${nowSql}),
      updated_at TEXT NOT NULL DEFAULT (${nowSql}),
      water_fee REAL NOT NULL DEFAULT 0,
      rent_manual INTEGER NOT NULL DEFAULT 0,
      adjustment REAL NOT NULL DEFAULT 0,
      tenant_id INTEGER
    )`);
    db.exec(`INSERT INTO monthly_billings_new (${kept}) SELECT ${kept} FROM monthly_billings`);
    db.exec('DROP TABLE monthly_billings');
    db.exec('ALTER TABLE monthly_billings_new RENAME TO monthly_billings');
    db.exec('UPDATE payment_records SET billing_id=(SELECT k.billing_id FROM upgrade_payment_links k WHERE k.id=payment_records.id) WHERE id IN (SELECT id FROM upgrade_payment_links)');
    db.exec('DROP TABLE upgrade_payment_links');
    const after = [count('SELECT COUNT(*) AS n FROM monthly_billings'), count(linked)];
    // 筆數對不上就整個取消，資料維持升級前的樣子。
    if (before.join() !== after.join()) throw new Error(`帳單升級檢查失敗（${before} → ${after}），已取消`);
  })();
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_monthly_billings_owner ON monthly_billings(room_id, ym, COALESCE(tenant_id,0))');
db.exec('CREATE INDEX IF NOT EXISTS idx_monthly_billings_tenant ON monthly_billings(tenant_id)');
// 已推播過的通知（Telegram），避免同一件事每天重複通知。
db.exec(`CREATE TABLE IF NOT EXISTS notification_log (
  key TEXT PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT 'telegram',
  sent_at TEXT NOT NULL DEFAULT (${nowSql})
)`);

// Backfill additive metadata for batches created by the earlier single-sheet
// importer. The legacy columns remain intact and existing rows are preserved.
db.exec(`
UPDATE electricity_import_batches
SET source_file_name = CASE WHEN COALESCE(source_file_name,'')='' THEN filename ELSE source_file_name END,
    reading_period_start = CASE WHEN COALESCE(reading_period_start,'')='' THEN printf('%04d-%02d', period_start_year, period_start_month) ELSE reading_period_start END,
    reading_period_end = CASE WHEN COALESCE(reading_period_end,'')='' THEN printf('%04d-%02d', period_end_year, period_end_month) ELSE reading_period_end END,
    billing_year_month = CASE WHEN COALESCE(billing_year_month,'')='' THEN printf('%04d-%02d', billing_year, billing_month) ELSE billing_year_month END,
    row_count = CASE WHEN row_count=0 THEN total_rows ELSE row_count END,
    imported_count = CASE WHEN imported_count=0 THEN imported_rows ELSE imported_count END,
    error_count = CASE WHEN error_count=0 THEN invalid_rows ELSE error_count END,
    updated_at = COALESCE(updated_at, committed_at, created_at)
WHERE 1=1;
`);

// Normalize new fields from the original repair content column without
// changing or removing the original value.
db.exec(`
UPDATE repair_records SET title = CASE WHEN COALESCE(title,'')='' THEN content ELSE title END
WHERE COALESCE(content,'') <> '' AND COALESCE(title,'')='';
UPDATE repair_records SET description = CASE WHEN COALESCE(description,'')='' THEN content ELSE description END
WHERE COALESCE(content,'') <> '' AND COALESCE(description,'')='';
`);

const defaultSettings = {
  default_electricity_rate: '5',
  electricity_rule: 'odd_month',
  default_rent_due_day: '25',
  theme: 'dark-game',
  backup_location: '',
  lease_notify_days: '30',
  meter_remind_day: '25',
  auto_backup: '1',
  backup_time: '03:00',
  backup_keep: '14',
  telegram_enabled: '0',
  telegram_bot_token: '',
  telegram_chat_id: '',
  telegram_notify_time: '09:00',
  telegram_include_names: '1',
};
const insertSetting = db.prepare(`INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)`);
for (const [key, value] of Object.entries(defaultSettings)) insertSetting.run(key, value);

// 2026-12-27，只做一次：預設繳租日由 5 日改成 25 日（已經簽好的合約不動）；
// 備註統一成「房間備註」「房客備註」兩種，原本寫在合約備註的文字搬到那位房客的備註。
if (!db.prepare("SELECT 1 FROM app_settings WHERE key='upgrade_two_notes'").get()) {
  db.transaction(() => {
    db.exec("UPDATE app_settings SET value='25' WHERE key='default_rent_due_day' AND value='5'");
    const auto = '由既有房間出租資料相容建立%';
    for (const lease of db.prepare("SELECT id, tenant_id, note FROM leases WHERE COALESCE(note,'')<>'' AND note NOT LIKE ? ORDER BY id").all(auto)) {
      const old = db.prepare('SELECT note FROM tenants WHERE id=?').get(lease.tenant_id)?.note || '';
      if (!old.includes(lease.note)) db.prepare('UPDATE tenants SET note=? WHERE id=?').run(old ? `${old}\n${lease.note}` : lease.note, lease.tenant_id);
      db.prepare("UPDATE leases SET note='' WHERE id=?").run(lease.id);
    }
    insertSetting.run('upgrade_two_notes', '1');
  })();
}

// Helpful indexes are safe to create repeatedly and do not rewrite user rows.
db.exec(`
CREATE INDEX IF NOT EXISTS idx_rooms_property_id ON rooms(property_id);
CREATE INDEX IF NOT EXISTS idx_rooms_tenant_id ON rooms(tenant_id);
CREATE INDEX IF NOT EXISTS idx_rooms_current_tenant_id ON rooms(current_tenant_id);
CREATE INDEX IF NOT EXISTS idx_leases_room_status ON leases(room_id, status);
CREATE INDEX IF NOT EXISTS idx_leases_end_date ON leases(end_date);
CREATE INDEX IF NOT EXISTS idx_leases_start_date ON leases(start_date);
CREATE INDEX IF NOT EXISTS idx_leases_tenant_id ON leases(tenant_id);
CREATE INDEX IF NOT EXISTS idx_reservations_room_status ON reservations(room_id, status);
CREATE INDEX IF NOT EXISTS idx_monthly_account_items_month_room ON monthly_account_items(year_month, room_id);
CREATE INDEX IF NOT EXISTS idx_monthly_account_items_source ON monthly_account_items(source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_monthly_account_items_room ON monthly_account_items(room_id, year_month);
CREATE INDEX IF NOT EXISTS idx_monthly_billings_ym_unpaid ON monthly_billings(ym, unpaid_amount);
CREATE INDEX IF NOT EXISTS idx_monthly_billings_unpaid_only ON monthly_billings(ym, unpaid_amount) WHERE unpaid_amount>0;
CREATE INDEX IF NOT EXISTS idx_electricity_readings_ym_curr ON electricity_readings(ym, curr_reading, room_id);
CREATE INDEX IF NOT EXISTS idx_payment_records_month_room ON payment_records(year_month, room_id);
CREATE INDEX IF NOT EXISTS idx_payment_records_billing_id ON payment_records(billing_id);
CREATE INDEX IF NOT EXISTS idx_move_outs_room_date ON move_outs(room_id, move_out_date);
CREATE INDEX IF NOT EXISTS idx_housekeeping_tasks_room_status ON housekeeping_tasks(room_id, status);
CREATE INDEX IF NOT EXISTS idx_repair_records_room_status ON repair_records(room_id, status);
CREATE INDEX IF NOT EXISTS idx_electricity_import_batches_property ON electricity_import_batches(property_id, billing_year, billing_month);
CREATE INDEX IF NOT EXISTS idx_electricity_readings_import_batch ON electricity_readings(import_batch_id);
`);

// Keep legacy aliases useful for the new tenant detail panel without
// overwriting any user-entered values.
db.exec(`
UPDATE tenants SET social_account_id = social_id
WHERE COALESCE(social_account_id,'')='' AND COALESCE(social_id,'')<>'';
UPDATE tenants SET registered_address = household_address
WHERE COALESCE(registered_address,'')='' AND COALESCE(household_address,'')<>'';
UPDATE tenants SET national_id = id_number_optional
WHERE COALESCE(national_id,'')='' AND COALESCE(id_number_optional,'')<>'';
UPDATE tenants SET id_number_optional = national_id
WHERE COALESCE(id_number_optional,'')='' AND COALESCE(national_id,'')<>'';
UPDATE rooms SET current_tenant_id = tenant_id
WHERE current_tenant_id IS NULL AND tenant_id IS NOT NULL;
`);

// Migrate legacy room occupants into the new tenant/lease model only when the
// old row actually has a tenant name. Existing data remains untouched and the
// migration is idempotent on subsequent starts.
const legacyRooms = db.prepare(`
  SELECT r.*, p.name AS property_name
  FROM rooms r JOIN properties p ON p.id=r.property_id
  WHERE COALESCE(r.tenant_name,'') <> ''
    AND NOT EXISTS (SELECT 1 FROM leases l WHERE l.room_id=r.id AND l.status IN ('active','expiring'))
`).all();
const findTenant = db.prepare('SELECT * FROM tenants WHERE name=? AND phone=? AND social_id=? ORDER BY id LIMIT 1');
const createTenant = db.prepare(`INSERT INTO tenants (name, phone, social_id, note) VALUES (?,?,?,?)`);
const setRoomTenant = db.prepare(`UPDATE rooms SET tenant_id=?, current_tenant_id=?, updated_at=${nowSql} WHERE id=?`);
const createLegacyLease = db.prepare(`
  INSERT INTO leases (property_id, room_id, tenant_id, start_date, end_date, monthly_rent,
    deposit_amount, rent_due_day, electricity_billing_rule, status, note)
  VALUES (?,?,?,?,?,?,?,?,?,?,?)
`);
for (const room of legacyRooms) {
  let tenant = findTenant.get(room.tenant_name, room.phone || '', room.social_id || '');
  if (!tenant) {
    const info = createTenant.run(room.tenant_name, room.phone || '', room.social_id || '', '由既有房間資料相容匯入');
    tenant = db.prepare('SELECT * FROM tenants WHERE id=?').get(info.lastInsertRowid);
  }
  setRoomTenant.run(tenant.id, tenant.id, room.id);
  createLegacyLease.run(
    room.property_id,
    room.id,
    tenant.id,
    String(room.created_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10),
    '2099-12-31',
    Number(room.rent) || 0,
    0,
    5,
    'odd_month',
    'active',
    '由既有房間出租資料相容建立，請於租約管理補齊日期'
  );
}

// 以前完成的退租結算，押金抵掉的欠款沒有記支出，押金和租金各算了一次收入；補上缺的那一筆（已經有的不會重複補）。
db.exec(`INSERT INTO monthly_account_items (year_month, property_id, room_id, tenant_id, lease_id, type, category, amount, note, source_type, source_id)
  SELECT substr(mo.move_out_date,1,7), mo.property_id, mo.room_id, mo.tenant_id, mo.lease_id, 'expense', '押金抵欠款', SUM(pr.amount), '押金抵欠繳的房租與費用（收入已記在每月報帳）', 'move_out', mo.id
  FROM move_outs mo JOIN payment_records pr ON pr.room_id=mo.room_id AND pr.tenant_id=mo.tenant_id AND pr.payment_date=mo.move_out_date AND pr.note='退租時從押金扣抵'
  WHERE mo.settlement_status='settled' AND NOT EXISTS (SELECT 1 FROM monthly_account_items ai WHERE ai.source_type='move_out' AND ai.source_id=mo.id AND ai.category='押金抵欠款')
  GROUP BY mo.id`);

mergeWorkOrders(db);
return SCHEMA_VERSION;
}

// 維修單與清潔單合併成「工務單」：都放在 repair_records，用 type 區分。以前的清潔單整筆搬過去；
// 已經做完的照舊不記支出，帳目不會變。升級時跑一次，還原舊備份後也要跑。
function mergeWorkOrders(db) {
  const move = () => {
    db.exec(`INSERT INTO repair_records (property_id, room_id, type, date, title, description, cost, status, is_billable, completed_date, note, created_at, updated_at)
      SELECT property_id, room_id, type, COALESCE(NULLIF(due_date,''), NULLIF(completed_date,''), substr(created_at,1,10)), title, description, cost, status,
        CASE WHEN status='completed' THEN 0 ELSE 1 END, completed_date, note, created_at, updated_at
      FROM housekeeping_tasks ORDER BY id`);
    db.exec('DELETE FROM housekeeping_tasks');
  };
  if (!db.prepare('SELECT 1 FROM housekeeping_tasks LIMIT 1').get()) return;
  if (db.transaction) db.transaction(move)(); else move();
}

module.exports = migrate;
module.exports.SCHEMA_VERSION = SCHEMA_VERSION;
module.exports.mergeWorkOrders = mergeWorkOrders;
