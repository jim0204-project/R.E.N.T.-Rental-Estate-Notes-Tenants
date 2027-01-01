// R.E.N.T 核心：所有商業邏輯與 API 路由。電腦版（Node + better-sqlite3）與雲端版（Cloudflare Durable Object）共用這一份。
// 不直接碰檔案系統、網路介面或行程；那些差異都由 platform 提供。
//   app      — Express 或相容的路由器（get/post/put/delete/use）
//   db       — better-sqlite3 相容介面（prepare().get/all/run、transaction、exec），同步執行
//   platform — now()/today()、health()、sendPage()、xlsx()、backups、networkInfo()、telegramApiBase
const crypto = require('crypto');
const { SCHEMA_VERSION, mergeWorkOrders } = require('./schema');
const { create: createText } = require('../public/i18n');
require('../public/i18n-en');
// 匯出的 CSV 與 Telegram 訊息的英文，和畫面用同一份對照表。exact：整句一樣才翻，使用者自己打的字不動。
let englishText = null;
const english = () => (englishText = englishText || Object.assign(createText(globalThis.RENT_EN), { exact: value => globalThis.RENT_EN.server[value] ?? globalThis.RENT_EN.ui[value] ?? value }));
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

module.exports = function createApi({ app, db, platform }) {
const ROOM_STATUSES = ['vacant', 'reserved', 'occupied', 'lease_expiring', 'move_out_pending', 'settlement_pending', 'cleaning', 'repairing', 'inactive'];
const ROOM_STATUS_LABELS = {
  vacant: '空房',
  reserved: '已預約',
  occupied: '已入住',
  lease_expiring: '即將到期',
  move_out_pending: '即將退租',
  settlement_pending: '退租待結算',
  cleaning: '待打掃',
  repairing: '待修繕',
  inactive: '停用',
};
const ROOM_STATUS_CLASS = {
  vacant: 'muted', reserved: 'purple', occupied: 'green', lease_expiring: 'orange',
  move_out_pending: 'orange', settlement_pending: 'red', cleaning: 'blue',
  repairing: 'red', inactive: 'muted',
};
const RENTED_STATUSES = ['occupied', 'lease_expiring', 'move_out_pending', 'settlement_pending'];
const VACANT_STATUSES = ['vacant'];
const PAYMENT_METHODS = ['cash', 'transfer', 'line_pay', 'other'];
const ACCOUNT_TYPES = ['income', 'expense'];
const VALID_ACCOUNT_CATEGORIES = ['租金', '電費', '水費', '租金 + 電費', '簽約押金', '訂金', '其他', '退租押金', '押金抵欠款', '退租補收', '修繕', '清潔費', '代墊退還'];

const now = platform.now;
// 日期一律由平台以「當地時間」提供（toISOString 是 UTC，台灣早上 8 點前會差一天）。
const today = platform.today;
const currentYm = () => today().slice(0, 7);
const isOddMonth = ym => Number(String(ym || '').split('-')[1]) % 2 === 1;
const validYm = ym => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(ym || ''));
const shiftYm = (ym, delta) => {
  const [y, m] = String(ym).split('-').map(Number);
  const index = y * 12 + (m - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
};
const monthEnd = ym => { const [y, m] = String(ym).split('-').map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };
// 電費兩個月抄一次：偶數月底抄表，奇數月收費。回傳「現在該抄／該收的那一期」的收費月份。
const suggestedBillingYm = (date = today()) => { const ym = date.slice(0, 7); return isOddMonth(ym) ? ym : shiftYm(ym, 1); };
const WATER_MODES = ['none', 'fixed', 'meter'];
const validDate = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const [year, month, day] = String(value).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return !Number.isNaN(date.getTime()) && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};
const dateDiff = (from, to) => Math.ceil((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000);
const addDays = (value, count) => {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};

class AppError extends Error {
  constructor(status, message, data = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}
const bad = (message, data) => { throw new AppError(400, message, data); };
const notFound = message => { throw new AppError(404, message); };
const conflict = (message, data) => { throw new AppError(409, message, data); };
const asNumber = (value, fallback = 0) => {
  if (value === '' || value === null || value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const nonNegative = (value, label, fallback = 0) => {
  const n = asNumber(value, fallback);
  if (n === null || n < 0) bad(`${label}不可小於 0`);
  return n;
};
const text = (value, fallback = '') => value === null || value === undefined ? fallback : String(value).trim();
const optionalId = value => value === '' || value === null || value === undefined ? null : Number(value);
const transaction = fn => db.transaction(fn)();
// 金額與度數一律取到小數第二位。
const round2 = value => Math.round((Number(value) || 0) * 100) / 100;
const isOpenLease = lease => ['active', 'expiring'].includes(lease.status);
const isClosedLease = lease => ['ended', 'cancelled'].includes(lease.status);
const containsText = (query, values) => { const q = String(query).toLowerCase(); return values.some(value => String(value || '').toLowerCase().includes(q)); };

// ---------------------------------------------------------------------------
// 資料庫小工具。表名與欄位名只會來自程式裡寫死的文字，絕不放使用者傳來的內容；值一律用 ? 帶入。
// ---------------------------------------------------------------------------
const getRow = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
const rowOr404 = (table, id, message) => getRow(table, id) || notFound(message);
const countRows = (tableAndWhere, ...params) => db.prepare(`SELECT COUNT(*) AS c FROM ${tableAndWhere}`).get(...params).c;
const deleteRow = (table, id) => db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
function insertRow(table, values) {
  const columns = Object.keys(values);
  return db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...Object.values(values)).lastInsertRowid;
}
function updateRow(table, id, values = {}) {
  const changes = { ...values, updated_at: now() };
  db.prepare(`UPDATE ${table} SET ${Object.keys(changes).map(column => `${column}=?`).join(',')} WHERE id=?`).run(...Object.values(changes), id);
}
// 查清單：conditions 是 [條件, 值]，有給值的條件才會加進 WHERE；同一個值會填滿該條件裡的每個問號。
function listRows(select, conditions, orderBy) {
  const active = conditions.filter(([, value]) => value);
  const where = active.length ? ` WHERE ${active.map(([clause]) => clause).join(' AND ')}` : '';
  const params = active.flatMap(([clause, value]) => Array(clause.split('?').length - 1).fill(value));
  return db.prepare(`${select}${where} ORDER BY ${orderBy}`).all(...params);
}
const likeAny = (columns, query) => [`(${columns.map(column => `${column} LIKE ?`).join(' OR ')})`, query && `%${query}%`];
const getSetting = key => db.prepare('SELECT value FROM app_settings WHERE key=?').get(key)?.value;
const defaultRentDueDay = () => Number(getSetting('default_rent_due_day') || 25);

const joinPlace = alias => `JOIN properties p ON p.id=${alias}.property_id JOIN rooms r ON r.id=${alias}.room_id`;
const ROOM_SELECT = 'SELECT r.*, p.name AS property_name, p.electricity_rate FROM rooms r JOIN properties p ON p.id=r.property_id';
const LEASE_PLACE_SELECT = `SELECT l.*, r.name AS room_name, p.name AS property_name, t.name AS tenant_name, t.phone AS tenant_phone
  FROM leases l ${joinPlace('l')} JOIN tenants t ON t.id=l.tenant_id`;
// 租約一併帶出的房客資料，欄位名稱都加上 tenant_ 前綴。
const LEASE_TENANT_FIELDS = ['name', 'birth_date', 'phone', 'national_id', 'social_id', 'social_account_id', 'household_address', 'registered_address',
  'emergency_contact_name', 'emergency_contact_relation', 'emergency_contact_phone', 'guarantor_name', 'guarantor_phone', 'guarantor_national_id', 'guarantor_household_address', 'note'];
const LEASE_TENANT_COLUMNS = LEASE_TENANT_FIELDS.map(field => `t.${field} AS tenant_${field}`).join(', ');
const findLease = (where, ...params) => db.prepare(`SELECT l.*, ${LEASE_TENANT_COLUMNS} FROM leases l JOIN tenants t ON t.id=l.tenant_id WHERE ${where}`).get(...params) || null;

const TENANT_PROFILE_KEYS = [
  'phone', 'social_id', 'social_account_id', 'birth_date', 'national_id', 'id_number_optional', 'household_address', 'registered_address',
  'emergency_contact_name', 'emergency_contact_relation', 'emergency_contact_phone', 'guarantor_name', 'guarantor_phone', 'guarantor_national_id', 'guarantor_household_address',
  'note', 'tenant_note', 'is_archived', 'archived_reason',
];
const hasTenantDetails = body => TENANT_PROFILE_KEYS.some(key => body[key] !== undefined);
const NOT_ARCHIVED = { is_archived: 0, archived_at: null, archived_reason: '' };
function tenantProfileValues(body = {}, existing = {}) {
  const plain = key => text(body[key], existing[key] || '');
  // 新舊欄位名稱並存：有傳這個欄位就用它，否則用另一個名稱的值，都沒傳就保留原值。
  const paired = (key, alias) => body[key] !== undefined ? text(body[key]) : text(body[alias], existing[key] || existing[alias] || '');
  const nationalId = paired('national_id', 'id_number_optional');
  return {
    name: text(body.name ?? body.tenant_name, existing.name || ''),
    birth_date: plain('birth_date'),
    phone: plain('phone'),
    social_id: paired('social_id', 'social_account_id'),
    social_account_id: paired('social_account_id', 'social_id'),
    id_number_optional: nationalId,
    national_id: nationalId,
    household_address: paired('household_address', 'registered_address'),
    registered_address: paired('registered_address', 'household_address'),
    emergency_contact_name: plain('emergency_contact_name'),
    emergency_contact_relation: plain('emergency_contact_relation'),
    emergency_contact_phone: plain('emergency_contact_phone'),
    guarantor_name: plain('guarantor_name'),
    guarantor_phone: plain('guarantor_phone'),
    guarantor_national_id: plain('guarantor_national_id'),
    guarantor_household_address: plain('guarantor_household_address'),
    note: text(body.note ?? body.tenant_note, existing.note || ''),
    archived_reason: plain('archived_reason'),
    is_archived: Number(body.is_archived === undefined ? existing.is_archived : body.is_archived) ? 1 : 0,
  };
}
function insertTenant(values) {
  if (!values.name) bad('房客姓名不可為空');
  return tenantOr404(insertRow('tenants', { ...values, archived_at: values.is_archived ? now() : null }));
}
function updateTenantProfile(existing, body = {}) {
  const values = tenantProfileValues(body, existing);
  if (!values.name) bad('房客姓名不可為空');
  updateRow('tenants', existing.id, { ...values, ...(values.is_archived ? { archived_at: existing.archived_at ?? now() } : NOT_ARCHIVED) });
  const updated = tenantOr404(existing.id);
  const { tenant_name, phone, social_id } = roomTenantFields(updated);
  db.prepare('UPDATE rooms SET tenant_name=?, phone=?, social_id=?, updated_at=? WHERE current_tenant_id=? OR tenant_id=?')
    .run(tenant_name, phone, social_id, now(), updated.id, updated.id);
  return updated;
}
// 房間上記錄的房客欄位；沒有房客就清空。
const roomTenantFields = tenant => ({
  tenant_id: tenant?.id ?? null, current_tenant_id: tenant?.id ?? null, tenant_name: tenant?.name || '',
  phone: tenant?.phone || '', social_id: tenant?.social_id || tenant?.social_account_id || '',
});
// 租約結束：清空房間上的房客，房間轉為待打掃（或待修繕）。
function vacateRoom(lease, statusOverride = 'cleaning') {
  updateRow('rooms', lease.room_id, { is_rented: 0, ...roomTenantFields(null), status_override: statusOverride });
  updateRow('tenants', lease.tenant_id);
}

function calcPaymentStatus(due, paid) {
  if ((!paid || paid === 0) && (!due || due === 0)) return '免繳';
  if (!paid || paid === 0) return '未繳';
  if (paid < due) return '短繳';
  if (paid === due) return '已繳清';
  return '溢繳';
}

function getSettingsMap() {
  return Object.fromEntries(db.prepare('SELECT key, value FROM app_settings ORDER BY key').all().map(x => [x.key, x.value]));
}

// 已經起租、還沒退租的租約。合約到期不用辦續約：沒有退租就是繼續住，一直有效到退租為止。
function getActiveLease(roomId, asOf = today()) {
  return findLease("l.room_id=? AND l.status IN ('active','expiring') AND l.start_date <= ? ORDER BY l.start_date DESC, l.id DESC LIMIT 1", roomId, asOf);
}
const getLatestLease = roomId => findLease('l.room_id=? ORDER BY l.start_date DESC, l.id DESC LIMIT 1', roomId);

// 現行租約：住著的那一份；沒有的話，再看有沒有「已簽約但尚未起租」的。
function getCurrentLease(roomId, asOf = today()) {
  return getActiveLease(roomId, asOf)
    || findLease("l.room_id=? AND l.status IN ('active','expiring') AND COALESCE(l.is_archived,0)=0 ORDER BY l.start_date DESC, l.id DESC LIMIT 1", roomId);
}

// 帳務以實際結束日為準：提早退租會早於合約結束日，到期後續住才退租（或才換新約）會晚於合約結束日。
function leaseEffectiveEnd(lease) {
  if (lease.status === 'renewed') return lease.ended_date > lease.end_date ? lease.ended_date : lease.end_date;
  if (!isClosedLease(lease)) return lease.end_date;
  const actual = lease.ended_date || db.prepare('SELECT MAX(move_out_date) AS d FROM move_outs WHERE lease_id=?').get(lease.id)?.d;
  if (actual) return actual;
  // 舊資料沒有記實際結束日，用最後修改日估計。
  const closed = String(lease.updated_at || '').slice(0, 10) || lease.end_date;
  return closed < lease.end_date ? closed : lease.end_date;
}

// ym 這張帳單的計費期間：以起租日為每期起算日。例：6/15 起租 → 7 月的帳單是 7/15–8/14。
const periodStartOf = (lease, ym) => (ym === lease.start_date.slice(0, 7) ? lease.start_date
  : `${ym}-${String(Math.min(Number(lease.start_date.slice(8, 10)), Number(monthEnd(ym).slice(8, 10)))).padStart(2, '0')}`);
const leasePeriod = (lease, ym) => ({ period_start: periodStartOf(lease, ym), period_end: addDays(periodStartOf(lease, shiftYm(ym, 1)), -1) });

// 這份租約在 ym 這個月要不要收租：以「起租日」為每期起算日，該月有新的一期開始才收。
// 例：8/10 起租、隔年 8/9 退租 → 8 月～隔年 7 月共 12 期，隔年 8 月不再收。
// 合約到期但沒有退租就是續住，每個月照常收，直到退租。
function leaseBillsMonth(lease, ym) {
  const startYm = lease.start_date.slice(0, 7);
  if (ym < startYm) return false;
  if (ym === startYm) return true;
  return isOpenLease(lease) || periodStartOf(lease, ym) < leaseEffectiveEnd(lease);
}

// 使用者打勾「跳過、不計算」的計費期間（例如住了很久的房客，現在才把資料補進系統）。
// 跳過的期間不算未繳；裡面真的有登記收款的，只記實際收到的錢。
const skippedOf = lease => new Set(String(lease?.skipped_periods || '').split(',').filter(Boolean));
const tenantLeases = (roomId, tenantId) => db.prepare("SELECT * FROM leases WHERE room_id=? AND tenant_id=? AND status<>'cancelled' ORDER BY start_date, id").all(roomId, tenantId);
const skippedOfTenant = leases => new Set(leases.flatMap(lease => [...skippedOf(lease)]));
// 從起租那一期就開始跳過的話，回傳第一個要計算的期間；不是這種情況回傳 ''。
function countedFrom(leases, skipped = skippedOfTenant(leases)) {
  let ym = leases.length ? leases[0].start_date.slice(0, 7) : '';
  if (!skipped.has(ym)) return '';
  while (skipped.has(ym)) ym = shiftYm(ym, 1);
  return ym;
}
function saveSkipped(roomId, tenantId, change) {
  const leases = tenantLeases(roomId, tenantId);
  const skipped = change(skippedOfTenant(leases), leases);
  for (const lease of leases) updateRow('leases', lease.id, { skipped_periods: [...skipped].sort().join(',') });
  touchRoom(roomId);
}
// 「從 before 這一期開始算，前面的都跳過」；before 是空的＝全部恢復計算。
function skipBefore(lease, before) {
  const from = text(before);
  if (from && (!validYm(from) || from > shiftYm(currentYm(), 1))) bad('請選擇從哪一期開始算');
  saveSkipped(lease.room_id, lease.tenant_id, (old, leases) => {
    const skipped = new Set();
    if (from) for (let ym = leases[0].start_date.slice(0, 7); ym < from; ym = shiftYm(ym, 1)) skipped.add(ym);
    return skipped;
  });
  const months = new Set(db.prepare('SELECT ym FROM monthly_billings WHERE room_id=?').all(lease.room_id).map(row => row.ym));
  // 指定要從哪一期開始算，就把那一期到現在的帳單開好，欠款才會完整。
  if (from) for (let ym = from; ym <= currentYm() && periodStartOf(lease, ym) <= today(); ym = shiftYm(ym, 1)) months.add(ym);
  for (const ym of [...months].sort()) recomputeMonth(lease.room_id, ym);
}

// 某個月份適用的租約；同月份新舊租約交接時以較新的為準。
function leaseForMonth(roomId, ym) {
  const candidates = db.prepare(`SELECT * FROM leases WHERE room_id=? AND status<>'cancelled' AND start_date<=? ORDER BY start_date DESC, id DESC`).all(roomId, monthEnd(ym));
  return candidates.find(lease => leaseBillsMonth(lease, ym)) || null;
}

// 報帳基準：有租約的月份用租約的租金與固定水費；沒建租約、只在房間上標記「已出租」的舊資料沿用房間租金；空房不收租。
function billingBasis(room, ym) {
  const lease = leaseForMonth(room.id, ym);
  if (lease) return { lease, occupied: true, rent: Number(lease.monthly_rent) || 0, waterFixed: lease.water_mode === 'fixed' ? Number(lease.water_fee) || 0 : 0 };
  if (Number(room.is_rented) === 1 && !getCurrentLease(room.id)) return { lease: null, occupied: true, rent: Number(room.rent) || 0, waterFixed: 0 };
  return { lease: null, occupied: false, rent: 0, waterFixed: 0 };
}

// 這個月要收租的所有租約：每位房客一份（同一位房客續約時以新約為準），新的在前。
// 通常只有一份；舊房客月中搬走、新房客同月住進來時會有兩份，帳要分開。
function monthLeases(roomId, ym) {
  const rows = db.prepare(`SELECT * FROM leases WHERE room_id=? AND status<>'cancelled' AND start_date<=? ORDER BY start_date DESC, id DESC`).all(roomId, monthEnd(ym));
  const owners = [];
  for (const lease of rows) {
    if (owners.some(x => x.tenant_id === lease.tenant_id) || !leaseBillsMonth(lease, ym)) continue;
    // 起租日前（或當天）就取消、實際沒住的，不跟後來的房客一起開帳。
    if (owners.length && isClosedLease(lease) && leaseEffectiveEnd(lease) <= lease.start_date) continue;
    owners.push(lease);
  }
  return owners;
}
// ym 這一期用電的那兩個月裡才搬走、但還沒到繳租日所以沒有月帳單的房客（例如 1/1 退租，3 月收的 1–2 月用電已經先抄了）。
function leaseEndedInPeriod(roomId, ym) {
  const lease = db.prepare(`SELECT * FROM leases WHERE room_id=? AND status<>'cancelled' AND start_date<=? ORDER BY start_date DESC, id DESC LIMIT 1`).get(roomId, monthEnd(shiftYm(ym, -1)));
  return lease && leaseEffectiveEnd(lease) >= `${shiftYm(ym, -2)}-01` ? lease : null;
}
// ym 這一期的電表／水表算誰的；沒有人該付（空房）就是 null。這一期用的是前兩個月的電，所以要看抄表當天是誰住：
// 抄表時舊房客還沒搬走 → 舊房客的；舊房客搬走、新房客已經住進來才抄 → 新房客的；
// 中間空著的時候抄 → 只留度數當下一位的上期，不算任何人的（搬走那位的最後一期電費在退租結算時收）。
function meterLeaseFor(roomId, ym, known = {}) {
  const leases = known.leases || monthLeases(roomId, ym);
  if (leases[0] && leases[0].start_date <= monthEnd(shiftYm(ym, -1))) return leases[0];
  const previous = leases[1] || leaseForMonth(roomId, shiftYm(ym, -1)) || leaseForMonth(roomId, shiftYm(ym, -2)) || leaseEndedInPeriod(roomId, ym);
  if (leases[0] && previous?.tenant_id === leases[0].tenant_id) return leases[0];
  if (previous && isOpenLease(previous)) return previous;
  const reading = known.reading !== undefined ? known.reading : db.prepare('SELECT curr_reading, water_curr_reading, reading_date FROM electricity_readings WHERE room_id=? AND ym=?').get(roomId, ym);
  const readOn = (reading && (reading.curr_reading ?? reading.water_curr_reading) != null && reading.reading_date) || today();
  if (previous && readOn <= leaseEffectiveEnd(previous)) return previous;
  return leases[0] && leases[0].start_date <= readOn ? leases[0] : null;
}

// 上期度數自動帶入：取「上一期抄表」與「租約起始度數」中較新的那一個。
// ym 這一期的度數實際上是在 ym 的前一個月底抄的。
// 起租日在這一期開始之前（入住超過一期）、而且上一期沒有抄表紀錄時，起始度數已經不是「上期」：
// 中間多半抄過表、收過電費，只是沒登記。這時不帶入（來源 stale_initial），留給使用者自己填。
// 每期都有抄表的正常情況不受影響。只管電表；水表照舊。
// anyAge：退租結算用，表單上看得到也改得了，所以不管隔多久都帶入。
function resolvePrevReading(roomId, ym, kind = 'electricity', { anyAge = false } = {}) {
  const column = kind === 'water' ? 'water_curr_reading' : 'curr_reading';
  let last = db.prepare(`SELECT ym, reading_date, ${column} AS value FROM electricity_readings WHERE room_id=? AND ym<? AND ${column} IS NOT NULL ORDER BY ym DESC LIMIT 1`).get(roomId, ym);
  const missedPeriod = last?.ym !== shiftYm(ym, -2);   // 上一期沒有抄表紀錄
  // 這一期用電的房客；沒有的話（空房）退回最近一份已經起租的租約。
  const lease = meterLeaseFor(roomId, ym)
    || db.prepare(`SELECT * FROM leases WHERE room_id=? AND status<>'cancelled' AND start_date<=? ORDER BY start_date DESC, id DESC LIMIT 1`).get(roomId, [monthEnd(ym), today()].sort()[0]);
  const initial = lease ? (kind === 'water' ? lease.initial_water_reading : lease.initial_meter_reading) : null;
  let lastDate = null;
  if (last) {
    const nominal = monthEnd(shiftYm(last.ym, -1));
    lastDate = last.reading_date && last.reading_date < nominal ? last.reading_date : nominal;
    last = { value: Number(last.value), source: 'previous_reading', ym: last.ym, date: last.reading_date || nominal };
  }
  // 退租當天抄的度數比定時抄表新：那之前的電費已經跟搬走的房客結清，從那個度數接著算。
  const out = kind === 'water' ? null : db.prepare(`SELECT move_out_date AS date, final_meter_reading AS value FROM move_outs
    WHERE room_id=? AND settlement_status='settled' AND final_meter_reading IS NOT NULL AND move_out_date<=? ORDER BY move_out_date DESC, id DESC LIMIT 1`).get(roomId, monthEnd(ym));
  if (out && (!last || out.date > last.date || (out.date === last.date && out.value >= last.value))) {
    last = { value: Number(out.value), source: 'move_out', date: out.date };
    lastDate = addDays(out.date, -1);
  }
  // 台電帳單的房間，度數記在另外的紀錄裡：退租結算、改回專用電表時從那裡接。
  const log = kind === 'water' ? null : db.prepare('SELECT ym, reading FROM power_logs WHERE room_id=? AND ym<? ORDER BY ym DESC LIMIT 1').get(roomId, ym);
  const logDate = log && [monthEnd(log.ym), today()].sort()[0];
  if (log && (!last || logDate > last.date)) {
    last = { value: Number(log.reading), source: 'power_log', ym: log.ym, date: logDate };
    // 同一個月換房客：起始度數比較大，表示那筆是前一位的。
    lastDate = lease && lease.start_date.slice(0, 7) === log.ym && Number(initial) > last.value ? addDays(lease.start_date, -1) : logDate;
  }
  if (initial !== null && initial !== undefined && (!last || lease.start_date > lastDate)) {
    if (!anyAge && kind !== 'water' && missedPeriod && lease.start_date < `${shiftYm(ym, -2)}-01`) return { value: null, source: 'stale_initial', initial: Number(initial), start_date: lease.start_date };
    return { value: Number(initial), source: 'lease_initial', date: lease.start_date };
  }
  if (last) return last;
  return { value: null, source: 'none' };
}

// 畫面用：這一格的上期度數是不是自動帶入的（還沒存，或存的就是自動帶入的那個數字）。
// 自動帶入的格子會上鎖，要改得先確認，免得大量輸入時不小心蓋掉。
function prevInfo(roomId, ym, saved, kind = 'electricity') {
  const auto = resolvePrevReading(roomId, ym, kind);
  const has = saved !== null && saved !== undefined;
  const isAuto = auto.value !== null && (!has || Number(saved) === auto.value);
  return { value: has ? Number(saved) : auto.value, source: has && !isAuto ? 'saved' : auto.source, auto: isAuto, stale_initial: !has && auto.source === 'stale_initial' ? auto.initial : null };
}

// 合約到期前幾天告知一次；0 = 不告知。
function leaseNotifyDays() {
  const saved = text(getSetting('lease_notify_days')), days = Number(saved);
  return saved !== '' && Number.isFinite(days) && days >= 0 ? Math.min(365, Math.floor(days)) : 30;
}
// 畫面上標示「即將到期」的天數；不告知時仍以 30 天標示。
const leaseSoonDays = () => leaseNotifyDays() || 30;
// 換新約的預設開始日：還沒到期就接在舊約後面；已經到期續住中，就從下一期開始，續住期間的帳不受影響。
function renewStartOf(lease) {
  if (lease.end_date >= today()) return addDays(lease.end_date, 1);
  const start = periodStartOf(lease, currentYm());
  return start >= today() ? start : periodStartOf(lease, shiftYm(currentYm(), 1));
}

// 工務單：維修、清潔、巡檢、其他都是同一種單（資料表沿用 repair_records），類型在細項裡選。
const ORDER_TYPES = { repair: '維修', cleaning: '清潔', inspection: '巡檢', other: '其他' };
const ORDER_STATUS = { pending: '待處理', processing: '處理中', completed: '已完成' };
const PENDING_ORDERS = "repair_records WHERE room_id=? AND status NOT IN ('completed','已完成')";
const pendingOrders = roomId => db.prepare(`SELECT id, type FROM ${PENDING_ORDERS} ORDER BY id DESC`).all(roomId);
// 還沒做完的單對空房狀態的影響：要維修 → 待修繕；要清潔 → 待打掃；巡檢與其他不影響出租。
const orderRoomStatus = roomId => { const types = pendingOrders(roomId).map(order => order.type); return types.includes('repair') ? 'repairing' : types.includes('cleaning') ? 'cleaning' : null; };
function getRoomStatusInfo(room, asOf = today()) {
  const info = (code, extra = {}) => ({ code, label: ROOM_STATUS_LABELS[code], manual: false, ...extra });
  if (room.status_override && ROOM_STATUSES.includes(room.status_override)) return info(room.status_override, { manual: true });
  if (countRows("move_outs WHERE room_id=? AND settlement_status='draft'", room.id)) return info('settlement_pending');

  const lease = getActiveLease(room.id, asOf);
  if (lease) {
    const left = dateDiff(asOf, lease.end_date);
    return info(left >= 0 && left <= leaseSoonDays() ? 'lease_expiring' : 'occupied', { lease });
  }
  const upcoming = getCurrentLease(room.id, asOf);
  if (upcoming) {
    // 提前續約：舊約還沒走完、新約尚未起算，房客其實還住著。
    if (countRows("leases WHERE room_id=? AND status='renewed' AND start_date<=? AND MAX(end_date, COALESCE(ended_date,''))>=?", room.id, asOf, asOf)) return info('occupied', { lease: upcoming });
    return info('reserved', { label: '已簽約待起租', lease: upcoming });
  }
  // 舊資料：只在房間上標記已出租、還沒建立正式租約。
  if (Number(room.is_rented) === 1) return info('occupied', { lease: getLatestLease(room.id) });

  const reservation = db.prepare("SELECT * FROM reservations WHERE room_id=? AND status='active' ORDER BY expected_move_in_date, id LIMIT 1").get(room.id);
  if (reservation) return info('reserved', { reservation });
  const todo = orderRoomStatus(room.id);
  if (todo) return info(todo);
  return info('vacant');
}

function getTenantForRoom(room, lease) {
  if (lease) return { id: lease.tenant_id, ...Object.fromEntries(LEASE_TENANT_FIELDS.map(field => [field, lease[`tenant_${field}`]])) };
  const tenantId = room.current_tenant_id || room.tenant_id;
  if (tenantId) return getRow('tenants', tenantId) || null;
  if (room.tenant_name) return { id: null, name: room.tenant_name, phone: room.phone || '', social_id: room.social_id || '', note: '' };
  return null;
}

// 這間房這個月已經有的帳單，「主要的那一張」（最新的房客）排第一。
function billingsIfPresent(roomId, ym) {
  const rows = db.prepare('SELECT * FROM monthly_billings WHERE room_id=? AND ym=? ORDER BY id DESC').all(roomId, ym);
  if (rows.length < 2) return rows;
  const owner = leaseForMonth(roomId, ym)?.tenant_id;
  return [...rows.filter(x => x.tenant_id === owner), ...rows.filter(x => x.tenant_id !== owner)];
}

// 由其他資料（帳單、押金、修繕、退租…）產生的收支項目：同一來源、同一類別只留一筆。
function upsertAccountItem(item) {
  if (!item.amount || item.amount <= 0) return;
  db.prepare('DELETE FROM monthly_account_items WHERE source_type=? AND source_id=? AND category=?').run(item.source_type, item.source_id, item.category);
  insertRow('monthly_account_items', { ...item, tenant_id: item.tenant_id ?? null, lease_id: item.lease_id ?? null, note: item.note || '' });
}
const addLeaseIncome = (lease, item) => upsertAccountItem({ property_id: lease.property_id, room_id: lease.room_id, tenant_id: lease.tenant_id, lease_id: lease.id, type: 'income', ...item });

function syncBillingAccountItems(billing, lease = null, skipped = false) {
  const owner = lease || (billing.tenant_id ? { tenant_id: billing.tenant_id, id: null } : getLatestLease(billing.room_id));
  const adjustment = Number(billing.adjustment) || 0;
  const rentLabel = adjustment ? `每月報帳（租金 ${Number(billing.rent)}，本月調整 ${adjustment > 0 ? '+' : ''}${adjustment}）` : '每月報帳';
  const wanted = (skipped ? [['租金', billing.due_amount, '每月報帳（這一期跳過計算，只記實收）']] : [['租金', Math.max(0, round2(Number(billing.rent) + adjustment)), rentLabel], ['電費', billing.charge_electricity ? billing.electricity_fee : 0, '電費'], ['水費', billing.water_fee, '水費']])
    .filter(([, amount]) => Number(amount) > 0)
    .map(([category, amount, label]) => ({ category, amount: Number(amount), note: `${label} ${billing.ym}`, tenant_id: owner?.tenant_id ?? null, lease_id: owner?.id ?? null }));
  // 內容沒變就不重寫，避免每次開頁面都刪掉重建收支明細。
  const existing = db.prepare("SELECT category, amount, tenant_id, lease_id FROM monthly_account_items WHERE source_type='billing' AND source_id=?").all(billing.id);
  const signature = rows => JSON.stringify(rows.map(x => [x.category, Number(x.amount), x.tenant_id ?? null, x.lease_id ?? null]).sort());
  if (signature(existing) === signature(wanted)) return;
  db.prepare("DELETE FROM monthly_account_items WHERE source_type='billing' AND source_id=?").run(billing.id);
  for (const item of wanted) upsertAccountItem({ year_month: billing.ym, property_id: billing.property_id, room_id: billing.room_id, type: 'income', source_type: 'billing', source_id: billing.id, ...item });
}

const sameMoney = (a, b) => (a === null || a === undefined ? null : Number(a)) === (b === null || b === undefined ? null : Number(b));

// 度數差 × 單價。任一邊還沒抄就沒有結果；度數倒退（換過表等異常）不計費。
function meterCharge(prev, curr, rate) {
  if (prev === null || prev === undefined || curr === null || curr === undefined) return { usage: null, fee: null };
  const usage = round2(Number(curr) - Number(prev));
  return { usage, fee: usage < 0 ? null : round2(usage * Number(rate)) };
}

// 帳單對到人：bases 是這個月該有帳單的人（每位房客一張；沒人住是一張空房的）。
// 回傳 [{ basis, billing }]；已經收過錢但這個月不再屬於任何租約的帳單會保留在後面。
function matchBillings(room, ym, bases) {
  const owner = value => value ?? null;
  const rows = db.prepare('SELECT * FROM monthly_billings WHERE room_id=? AND ym=? ORDER BY id').all(room.id, ym);
  let pairs = bases.map(basis => ({ basis, billing: rows.find(row => owner(row.tenant_id) === owner(basis.tenantId)) || null }));
  const setOwner = (row, tenantId, changes = {}) => { updateRow('monthly_billings', row.id, { tenant_id: tenantId, ...changes }); touchRoom(room.id); return getRow('monthly_billings', row.id); };
  const leftover = rows.filter(row => !pairs.some(pair => pair.billing === row));
  for (const row of leftover) {
    const payers = db.prepare('SELECT DISTINCT tenant_id FROM payment_records WHERE billing_id=? AND tenant_id IS NOT NULL').all(row.id).map(x => x.tenant_id);
    const open = pairs.filter(pair => !pair.billing);
    const hasMoney = Number(row.paid_amount) > 0 || payers.length > 0 || countRows('payment_records WHERE billing_id=?', row.id) > 0;
    if (owner(row.tenant_id) === null) {
      // 還沒標明是誰的（升級前的帳單，或本來是空房）：有收款的跟著付款的人，沒有的給最新的房客。
      const claim = payers.length ? open.find(pair => payers.includes(pair.basis.tenantId)) : open[0];
      if (claim) { claim.billing = setOwner(row, claim.basis.tenantId); continue; }
      if (payers.length && !rows.some(x => x.tenant_id === payers[0])) { pairs.push({ basis: { lease: null, tenantId: payers[0], occupied: false, rent: 0, waterFixed: 0 }, billing: setOwner(row, payers[0]) }); continue; }
    }
    if (hasMoney) { pairs.push({ basis: { lease: null, tenantId: owner(row.tenant_id), occupied: false, rent: 0, waterFixed: 0 }, billing: row }); continue; }
    if (open.length) { open[0].billing = setOwner(row, open[0].basis.tenantId, { rent_manual: 0, adjustment: 0, note: '', paid_date: '' }); continue; }
    db.prepare("DELETE FROM monthly_account_items WHERE source_type='billing' AND source_id=?").run(row.id);
    deleteRow('monthly_billings', row.id);
    touchRoom(room.id);
  }
  // 空房的月份已經有別人的帳單，就不必再多開一張 0 元的。
  if (pairs.length > 1) pairs = pairs.filter(pair => pair.billing || pair.basis.tenantId || pair.basis.occupied);
  for (const pair of pairs) {
    if (pair.billing) continue;
    pair.billing = getRow('monthly_billings', insertRow('monthly_billings', { property_id: room.property_id, room_id: room.id, ym, tenant_id: owner(pair.basis.tenantId), rent: pair.basis.rent }));
    touchRoom(room.id);
  }
  // 升級前混在同一張的收款，各自歸到付款人的帳單。
  if (pairs.length > 1 && leftover.length) for (const pair of pairs) {
    let moved = 0;
    for (const other of pairs) if (pair !== other && other.basis.tenantId) moved += db.prepare('UPDATE payment_records SET billing_id=? WHERE billing_id=? AND tenant_id=?').run(other.billing.id, pair.billing.id, other.basis.tenantId).changes;
    // 混在一起時，租金會停在先繳的那位房客的金額；拆開後改回自己合約的租金。
    if (moved && pair.basis.lease && !Number(pair.billing.rent_manual)) { updateRow('monthly_billings', pair.billing.id, { rent: pair.basis.rent }); pair.billing = getRow('monthly_billings', pair.billing.id); }
  }
  return pairs;
}

// 台電帳單的房間（例如店面，房客自己繳）不用抄表：抄表畫面、電費公告單、「還有幾間沒抄」都不算它。
// 這一期已經有度數的照樣顯示，才看得到、清得掉。
const meterSkipped = (room, reading) => Number(room.own_power) === 1 && (reading?.curr_reading ?? null) === null && (reading?.water_curr_reading ?? null) === null;
const ownPowerRooms = rooms => rooms.map(room => {
  const id = room.room_id || room.id;
  return { room_id: id, room_name: room.room_name || room.name, property_name: room.property_name, last: db.prepare('SELECT ym, reading FROM power_logs WHERE room_id=? ORDER BY ym DESC LIMIT 1').get(id) || null };
});
// 重算這間房這個月的所有帳單，主要的那一張（最新的房客）排第一。
function recomputeMonth(roomId, ym) {
  if (!validYm(ym)) bad('年月格式錯誤');
  const room = getRow('rooms', roomId);
  if (!room) return [];
  const prop = getRow('properties', room.property_id);
  const reading = db.prepare('SELECT * FROM electricity_readings WHERE room_id=? AND ym=?').get(roomId, ym) || null;
  const rate = reading?.rate ?? prop.electricity_rate ?? 5;
  const waterRate = reading?.water_rate ?? prop.water_rate ?? 0;
  const power = meterCharge(reading?.prev_reading, reading?.curr_reading, rate);
  const waterMeter = meterCharge(reading?.water_prev_reading, reading?.water_curr_reading, waterRate);
  const collectElectricity = isOddMonth(ym) || Boolean(reading?.force_in_billing);

  const leases = monthLeases(roomId, ym);
  const meterLease = meterLeaseFor(roomId, ym, { leases, reading });
  const bases = leases.map(lease => ({ lease, tenantId: lease.tenant_id, occupied: true, rent: Number(lease.monthly_rent) || 0, waterFixed: lease.water_mode === 'fixed' ? Number(lease.water_fee) || 0 : 0 }));
  if (!bases.length && Number(room.is_rented) === 1 && !getCurrentLease(room.id)) bases.push({ lease: null, tenantId: null, occupied: true, rent: Number(room.rent) || 0, waterFixed: 0 });
  // 已經搬走、但這一期的電費還是他的：自己一張。
  else if (meterLease && collectElectricity && (power.fee || waterMeter.fee) && !bases.some(basis => basis.tenantId === meterLease.tenant_id)) bases.push({ lease: null, tenantId: meterLease.tenant_id, occupied: false, rent: 0, waterFixed: 0 });
  if (!bases.length) bases.push({ lease: null, tenantId: null, occupied: false, rent: 0, waterFixed: 0 });

  const pairs = matchBillings(room, ym, bases);
  const meterPair = (meterLease && pairs.find(pair => pair.basis.tenantId === meterLease.tenant_id)) || pairs[0];
  // 用水表計費的合約還是要抄水表，所以照常顯示。
  const noMeter = meterSkipped(room, reading) && !leases.some(lease => lease.water_mode === 'meter');
  return pairs.map(pair => {
    const { basis } = pair;
    let { billing } = pair;
    const meterHere = pair === meterPair;
    const paidRecords = db.prepare('SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS count FROM payment_records WHERE billing_id=?').get(billing.id);
    const paid = paidRecords.count ? Number(paidRecords.total) : Number(billing.paid_amount) || 0;
    // 租金沒被手動改過、也還沒收款時跟著租約走：先開帳、後補租約資料也會自動帶入。
    const rent = !Number(billing.rent_manual) && paid === 0 ? basis.rent : Number(billing.rent) || 0;
    // 空房也會抄表，但沒有人住的那段電費不開帳，免得變成一筆沒有人的欠款。
    const charge = collectElectricity && meterHere && Boolean(meterLease || (basis.occupied && !basis.lease));
    // 固定水費每月收；水表計費跟電費同一期（奇數月）收。
    const water = round2(basis.waterFixed + (charge ? (waterMeter.fee || 0) : 0));
    const electricity = charge ? power.fee : null;
    const full = Math.max(0, round2(rent + water + (electricity || 0) + (Number(billing.adjustment) || 0)));
    const skipped = paid < full && skippedOf(basis.lease).has(ym);
    const due = skipped ? paid : full;
    const amounts = { rent, water_fee: water, charge_electricity: charge ? 1 : 0, electricity_fee: electricity, due_amount: due,
      paid_amount: paid, unpaid_amount: Math.max(0, round2(due - paid)), overpaid_amount: Math.max(0, round2(paid - due)) };
    const status = skipped ? '已跳過' : calcPaymentStatus(due, paid);
    if (billing.payment_status !== status || Object.keys(amounts).some(key => !sameMoney(billing[key], amounts[key]))) {
      updateRow('monthly_billings', billing.id, { ...amounts, payment_status: status });
      billing = getRow('monthly_billings', billing.id);
      touchRoom(roomId);
    }
    const ownMeterLease = meterHere ? meterLease : null;
    syncBillingAccountItems(billing, basis.lease || (collectElectricity ? ownMeterLease : null), skipped);
    const metered = meterHere ? reading : null;
    return {
      ...billing, skipped, ...(basis.lease ? leasePeriod(basis.lease, ym) : { period_start: '', period_end: '' }), meter_here: meterHere && !noMeter, power_skipped: Number(room.own_power) === 1 && (reading?.curr_reading ?? null) === null, usage: meterHere ? power.usage : null, meter_lease_id: basis.lease?.id ?? (collectElectricity ? ownMeterLease?.id ?? null : null),
      prev_reading: metered?.prev_reading ?? null, curr_reading: metered?.curr_reading ?? null, rate, force_in_billing: Boolean(metered?.force_in_billing),
      reading_date: metered?.reading_date || '', occupied: basis.occupied, billing_lease_id: basis.lease?.id ?? null,
      water_mode: basis.lease?.water_mode || 'none', water_fixed: basis.waterFixed, water_metered: charge ? waterMeter.fee : null,
      water_prev_reading: metered?.water_prev_reading ?? null, water_curr_reading: metered?.water_curr_reading ?? null,
      water_usage: meterHere ? waterMeter.usage : null, water_rate: waterRate,
    };
  });
}
// 重算後取其中一張：指定帳單、指定房客，或（pick.meter）電費所在的那張；沒指定就是主要的那一張。
function recomputeBilling(roomId, ym, pick = {}) {
  const rows = recomputeMonth(roomId, ym);
  return (pick.billingId && rows.find(row => row.id === Number(pick.billingId))) || (pick.tenantId && rows.find(row => row.tenant_id === Number(pick.tenantId)))
    || (pick.meter && rows.find(row => row.meter_here)) || rows[0] || null;
}

// ---------------------------------------------------------------------------
// 重算與快取的平衡
// 房間清單、首頁、提醒都要用到「每一間房的狀態、租約、本月帳」。房間一多，每次都全部重算很花資源，
// 所以把算好的結果留著，依照改動的種類決定重算範圍：
//   ・收款、抄表（最頻繁）：只影響那一間 → 只重算那一間（touchRoom）
//   ・其他修改（合約、房間、房源、退租、設定、匯入…）：可能牽動很多間 → 全部重算（dataEpoch 加一）
//   ・換日：到期天數、狀態會跟著變 → 全部重算
// ---------------------------------------------------------------------------
let dataEpoch = 0;
const SELF_SYNCED_ROUTES = [/^POST \/api\/payments$/, /^POST \/api\/billing\/\d+\/payments$/, /^(PUT|DELETE) \/api\/payments\/\d+$/, /^POST \/api\/meter-entry$/, /^PUT \/api\/billing\/\d+$/];
function noteRequest(method, path) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return;
  if (!SELF_SYNCED_ROUTES.some(pattern => pattern.test(`${method} ${path}`))) dataEpoch += 1;
}
const roomMemo = { key: '', map: new Map() };
const roomVersions = new Map();
const dirtyRooms = new Set();      // 上次算提醒之後，帳或電表有變動的房間
function touchRoom(roomId) {
  const id = Number(roomId);
  roomVersions.set(id, (roomVersions.get(id) || 0) + 1);
  dirtyRooms.add(id);
}
function decorateRoom(room, ym = currentYm(), ensureBilling = false) {
  const generation = `${dataEpoch}|${today()}`;
  if (roomMemo.key !== generation) { roomMemo.key = generation; roomMemo.map.clear(); }
  const memoKey = `${room.id}|${ym}|${ensureBilling ? 1 : 0}`;
  // 「順便補開帳單」算出來的結果，不需要補開帳單的畫面也能直接用（帳單已經在了，內容相同）。
  const hit = roomMemo.map.get(memoKey) || (ensureBilling ? null : roomMemo.map.get(`${room.id}|${ym}|1`));
  if (hit && hit.version === (roomVersions.get(Number(room.id)) || 0)) return { ...room, ...hit.extra };
  const extra = decorateRoomExtra(room, ym, ensureBilling);
  // 版本要在算完之後才記：計算過程若順便補開了帳單，版本會跟著變。
  roomMemo.map.set(memoKey, { version: roomVersions.get(Number(room.id)) || 0, extra });
  return { ...room, ...extra };
}
function decorateRoomExtra(room, ym, ensureBilling) {
  const status = getRoomStatusInfo(room);
  if (room.status !== status.code) db.prepare('UPDATE rooms SET status=? WHERE id=?').run(status.code, room.id);
  const lease = status.lease || getCurrentLease(room.id) || null;
  const tenant = getTenantForRoom(room, lease);
  const reservation = status.reservation || db.prepare(`SELECT * FROM reservations WHERE room_id=? AND status='active' ORDER BY id DESC LIMIT 1`).get(room.id) || null;
  // 主要的帳單是目前房客的；同一個月另一位房客（交接）的金額另外列。
  const [billing, ...otherBillings] = ensureBilling ? recomputeMonth(room.id, ym) : billingsIfPresent(room.id, ym);
  const otherSum = key => round2(otherBillings.reduce((sum, row) => sum + Number(row[key]), 0));
  return {
    room_status: status.code,
    room_status_label: status.label,
    status_manual: Boolean(status.manual),
    status_class: ROOM_STATUS_CLASS[status.code] || 'muted',
    tenant_id: tenant?.id ?? room.tenant_id ?? null,
    current_tenant_id: tenant?.id ?? room.current_tenant_id ?? room.tenant_id ?? null,
    current_tenant_name: tenant?.name || '',
    current_tenant_birth_date: tenant?.birth_date || '',
    current_tenant_phone: tenant?.phone || '',
    current_tenant_national_id: tenant?.national_id || '',
    current_tenant_social_id: tenant?.social_id || '',
    current_tenant_social_account_id: tenant?.social_account_id || tenant?.social_id || '',
    current_tenant_household_address: tenant?.household_address || tenant?.registered_address || '',
    current_tenant_registered_address: tenant?.registered_address || tenant?.household_address || '',
    current_tenant_emergency_contact_name: tenant?.emergency_contact_name || '',
    current_tenant_emergency_contact_relation: tenant?.emergency_contact_relation || '',
    current_tenant_emergency_contact_phone: tenant?.emergency_contact_phone || '',
    current_tenant_guarantor_name: tenant?.guarantor_name || '',
    current_tenant_guarantor_phone: tenant?.guarantor_phone || '',
    current_tenant_note: tenant?.note || '',
    lease_id: lease?.id ?? null,
    lease_start_date: lease?.start_date ?? null,
    lease_end_date: lease?.end_date ?? null,
    lease_days_left: lease ? dateDiff(today(), lease.end_date) : null,
    lease_monthly_rent: lease?.monthly_rent ?? null,
    deposit_amount: lease?.deposit_amount ?? 0,
    lease_status: lease?.status ?? null,
    lease_sign_date: lease?.sign_date || '',
    lease_rent_due_day: lease?.rent_due_day ?? null,
    lease_initial_meter_reading: lease?.initial_meter_reading ?? null,
    lease_water_mode: lease?.water_mode || 'none',
    lease_water_fee: lease?.water_fee ?? 0,
    lease_initial_water_reading: lease?.initial_water_reading ?? null,
    lease_note: lease?.note || '',
    reservation_id: reservation?.id ?? null,
    billing_id: billing?.id ?? null,
    billing_due: billing?.due_amount ?? 0,
    billing_paid: billing?.paid_amount ?? 0,
    billing_unpaid: billing?.unpaid_amount ?? 0,
    billing_overpaid: billing?.overpaid_amount ?? 0,
    billing_others: otherBillings.length ? { due: otherSum('due_amount'), paid: otherSum('paid_amount'), unpaid: otherSum('unpaid_amount'), overpaid: otherSum('overpaid_amount') } : null,
    billing_status: billing?.payment_status ?? '未繳',
    billing_ym: billing?.ym ?? ym,
    charge_electricity: Boolean(billing?.charge_electricity),
    open_orders: pendingOrders(room.id).length, // 這間房還沒做完的工務單有幾張
  };
}

const roomOr404 = id => db.prepare(`${ROOM_SELECT} WHERE r.id=?`).get(id) || notFound('找不到房間');
const propertyOr404 = id => rowOr404('properties', id, '找不到房源');
const tenantOr404 = id => rowOr404('tenants', id, '找不到房客');
const leaseOr404 = id => rowOr404('leases', id, '找不到租約');

// 刪除／封存前的檢查：回傳「為什麼不行」的清單，空的代表可以。
const roomReferenceLabel = room => `${room.property_name || '房源'}／${room.name || room.id}`;
function deletionConflict(reason, blockers) {
  if (blockers.length) conflict(reason, { success: false, reason, blockers });
}
function tenantDeletionBlockers(tenant) {
  const rooms = db.prepare(`${ROOM_SELECT} WHERE r.tenant_id=? OR r.current_tenant_id=? ORDER BY p.name, r.name`).all(tenant.id, tenant.id);
  const counts = [
    [countRows('leases WHERE tenant_id=?', tenant.id), '租約紀錄'],
    [rooms.reduce((sum, room) => sum + countRows('monthly_billings WHERE room_id=?', room.id), 0), '每月報帳紀錄'],
    ...[['payment_records', '收款紀錄'], ['move_outs', '退租結算紀錄'], ['monthly_account_items', '收支／押金紀錄'], ['reservations', '訂房紀錄'], ['repair_records', '工務單']]
      .map(([table, label]) => [countRows(`${table} WHERE tenant_id=?`, tenant.id), label]),
  ];
  return [...rooms.map(room => `仍綁定房間 ${roomReferenceLabel(room)}`), ...counts.filter(([count]) => count).map(([count, label]) => `已有 ${count} 筆${label}`)];
}
function tenantArchiveBlockers(tenant) {
  const rooms = db.prepare(`${ROOM_SELECT} WHERE r.current_tenant_id=? OR (r.tenant_id=? AND r.is_rented=1) ORDER BY p.name, r.name`).all(tenant.id, tenant.id);
  const leases = db.prepare(`${LEASE_PLACE_SELECT} WHERE l.tenant_id=? AND l.status IN ('active','expiring')`).all(tenant.id);
  return [...rooms.map(room => `仍綁定現行房間 ${roomReferenceLabel(room)}`), ...leases.map(lease => `仍有現行租約 ${lease.property_name}／${lease.room_name}`)];
}
function leaseArchiveBlockers(lease) {
  const room = db.prepare(`${ROOM_SELECT} WHERE r.id=?`).get(lease.room_id);
  const blockers = [];
  if (isOpenLease(lease)) blockers.push('仍有現行租約');
  if (getActiveLease(lease.room_id)?.id === lease.id) blockers.push('仍為房間的 current lease');
  if (room && (Number(room.is_rented) === 1 || room.current_tenant_id === lease.tenant_id || room.tenant_id === lease.tenant_id)) blockers.push(`仍綁定房間 ${roomReferenceLabel(room)}`);
  return blockers;
}
function leaseDeletionBlockers(lease) {
  const blockers = leaseArchiveBlockers(lease);
  const addCount = (count, label) => { if (count) blockers.push(`已有 ${count} 筆${label}`); };
  // 每個月會自動替每間房開一筆帳單，空房或 0 元租約開出來的是 0 元。
  // 只有租期內「真的有應收或收過錢」的帳單才算帳務，否則測試租約永遠刪不掉。
  const fromYm = String(lease.start_date || '').slice(0, 7);
  const toYm = String(leaseEffectiveEnd(lease) || lease.end_date || '').slice(0, 7) || '9999-12';
  addCount(countRows('monthly_billings WHERE room_id=? AND ym>=? AND ym<=? AND (tenant_id=? OR tenant_id IS NULL) AND (due_amount>0 OR paid_amount>0 OR overpaid_amount>0)', lease.room_id, fromYm, toYm, lease.tenant_id), '每月報帳紀錄');
  addCount(countRows('payment_records WHERE tenant_id=? AND room_id=?', lease.tenant_id, lease.room_id), '收款紀錄');
  addCount(countRows('monthly_account_items WHERE lease_id=? OR (tenant_id=? AND room_id=?)', lease.id, lease.tenant_id, lease.room_id), '收支／押金紀錄');
  if (Number(lease.deposit_amount) > 0 || countRows("monthly_account_items WHERE lease_id=? AND source_type='deposit'", lease.id)) blockers.push('已有押金金額或押金收退紀錄');
  addCount(countRows('move_outs WHERE lease_id=?', lease.id), '退租結算紀錄');
  return blockers;
}
// 封存／取消封存（房客與租約共用）；仍在使用中的不能封存。
function setArchived(table, idKey, row, body, { findBlockers, message, reason }) {
  const archived = body?.archived !== false;
  if (archived) deletionConflict(message, findBlockers(row));
  updateRow(table, row.id, archived ? { is_archived: 1, archived_at: now(), archived_reason: text(body?.reason, reason) } : NOT_ARCHIVED);
  return { success: true, archived, [idKey]: row.id };
}

function ensureTenant(body) {
  const hasInput = body.name !== undefined || body.tenant_name !== undefined || hasTenantDetails(body);
  const requestedId = optionalId(body.tenant_id);
  if (requestedId) {
    const tenant = tenantOr404(requestedId);
    return hasInput ? updateTenantProfile(tenant, body) : tenant;
  }
  const values = tenantProfileValues(body);
  if (!values.name) bad('房客姓名不可為空');
  const tenant = db.prepare('SELECT * FROM tenants WHERE name=? AND phone=? AND (social_id=? OR social_account_id=?) ORDER BY id LIMIT 1')
    .get(values.name, values.phone, values.social_id, values.social_account_id);
  return tenant ? updateTenantProfile(tenant, body) : insertTenant(values);
}

// 租約的補充條件：繳租日、簽約日、起始電表、水費方式。existing 有值時代表更新（未傳的欄位保留原值）。
function leaseTermValues(body = {}, existing = null) {
  const optionalReading = (value, label, fallback) => {
    if (value === undefined) return fallback ?? null;
    if (value === '' || value === null) return null;
    return nonNegative(value, label);
  };
  const signDate = body.sign_date === undefined ? (existing?.sign_date || '') : text(body.sign_date);
  if (signDate && !validDate(signDate)) bad('簽約日期格式無效');
  const waterMode = body.water_mode === undefined ? (existing?.water_mode || 'none') : text(body.water_mode, 'none');
  if (!WATER_MODES.includes(waterMode)) bad('水費方式無效');
  return {
    rent_due_day: Math.min(31, Math.max(1, Math.floor(asNumber(body.rent_due_day, existing?.rent_due_day ?? defaultRentDueDay())))),
    sign_date: signDate,
    initial_meter_reading: optionalReading(body.initial_meter_reading ?? body.initial_reading, '起始電表度數', existing?.initial_meter_reading),
    water_mode: waterMode,
    water_fee: body.water_fee === undefined ? Number(existing?.water_fee) || 0 : nonNegative(body.water_fee, '水費'),
    initial_water_reading: optionalReading(body.initial_water_reading, '起始水表度數', existing?.initial_water_reading),
  };
}

// 修改租約押金時，同步「簽約押金」收支項目（沒有就補、歸零就移除）。
function syncDepositItem(lease) {
  const item = db.prepare(`SELECT * FROM monthly_account_items WHERE lease_id=? AND category='簽約押金' AND source_type='deposit' ORDER BY id LIMIT 1`).get(lease.id);
  const amount = Number(lease.deposit_amount) || 0;
  if (item && amount <= 0) deleteRow('monthly_account_items', item.id);
  else if (item && Number(item.amount) !== amount) updateRow('monthly_account_items', item.id, { amount });
  else if (!item && amount > 0) addLeaseIncome(lease, { year_month: lease.start_date.slice(0, 7), category: '簽約押金', amount, source_type: 'deposit', source_id: lease.id, note: '入住押金' });
}

// 房間的「合約資料」一次存檔：沒有現行租約就建立，有就更新（手機與電腦版共用）。
function saveRoomContract(roomId, body = {}) {
  const room = roomOr404(roomId);
  const current = getCurrentLease(room.id);
  const tenantName = text(body.tenant_name ?? body.name);
  if (!current) {
    if (!tenantName) bad('請輸入房客姓名');
    if (!validDate(text(body.start_date))) bad('請輸入起租日期');
    if (!validDate(text(body.end_date))) bad('請輸入結束日期');
    const lease = createLeaseCore({ ...body, room_id: room.id, name: tenantName, tenant_id: undefined, note: body.tenant_note, lease_note: body.lease_note ?? body.contract_note ?? '' }, { fromLegacyConversion: true });
    if (body.room_note !== undefined) updateRow('rooms', room.id, { note: text(body.room_note) });
    if (body.own_power !== undefined) updateRow('rooms', room.id, { own_power: Number(body.own_power) ? 1 : 0 });
    syncFirstRent(leaseOr404(lease.id), body.first_rent_paid);
    if (body.skip_before !== undefined) skipBefore(leaseOr404(lease.id), body.skip_before);
    return { created: true, lease_id: lease.id };
  }
  const start = text(body.start_date, current.start_date);
  const end = text(body.end_date, current.end_date);
  if (!validDate(start) || !validDate(end) || end < start) bad('起租／結束日期無效（結束日期不可早於起租日期）');
  const rent = nonNegative(body.monthly_rent ?? body.rent, '租金', current.monthly_rent);
  updateRow('leases', current.id, { start_date: start, end_date: end, monthly_rent: rent, deposit_amount: nonNegative(body.deposit_amount, '押金', current.deposit_amount),
    note: text(body.lease_note ?? body.contract_note, current.note), ...leaseTermValues(body, current) });
  const existingTenant = tenantOr404(current.tenant_id);
  const tenant = updateTenantProfile(existingTenant, { ...body, name: tenantName || existingTenant.name, note: body.tenant_note });
  updateRow('rooms', room.id, { rent, is_rented: 1, ...roomTenantFields(tenant), note: text(body.room_note, room.note),
    own_power: body.own_power === undefined ? Number(room.own_power) || 0 : (Number(body.own_power) ? 1 : 0) });
  syncDepositItem(leaseOr404(current.id));
  syncFirstRent(leaseOr404(current.id), body.first_rent_paid, current);
  syncFirstReading(leaseOr404(current.id), current);
  if (body.skip_before !== undefined) skipBefore(leaseOr404(current.id), body.skip_before);
  return { created: false, lease_id: current.id };
}

// 第一個月租金：簽約時就收，由使用者打勾。打勾＝在起租月的帳單記一筆收款（收款日是簽約日），取消打勾＝刪掉那筆。
// 例：12/25 簽約、1/1 起租 → 第一個月是 1/1–1/31，記在 1 月的帳單。固定水費跟租金一起收，所以一起算。
const firstRentPayment = lease => (lease.first_rent_payment_id ? getRow('payment_records', lease.first_rent_payment_id) : null) || null;
// 起租月的帳單上，這位房客另外繳過的錢（同一個月可能還有前一位房客的收款，不能算進來）。
const firstRentOtherPaid = lease => Number(db.prepare('SELECT COALESCE(SUM(amount),0) AS total FROM payment_records WHERE room_id=? AND year_month=? AND (tenant_id=? OR tenant_id IS NULL) AND id<>?')
  .get(lease.room_id, lease.start_date.slice(0, 7), lease.tenant_id, lease.first_rent_payment_id || 0).total);
function firstRentInfo(lease) {
  const payment = firstRentPayment(lease);
  return { ym: lease.start_date.slice(0, 7), paid: Boolean(payment), amount: payment?.amount ?? 0, payment_date: payment?.payment_date ?? '', other_paid: firstRentOtherPaid(lease),
    // 續約的租約沒有「簽約時先收第一個月」這件事，畫面不顯示。
    renewed: countRows("leases WHERE room_id=? AND tenant_id=? AND status='renewed' AND id<>?", lease.room_id, lease.tenant_id, lease.id) > 0 };
}
function syncFirstRent(lease, wanted, before = null) {
  const old = firstRentPayment(lease);
  const keep = wanted === undefined ? Boolean(old) : [true, 1, '1', 'true'].includes(wanted);
  if (!old && !keep) return;
  const ym = lease.start_date.slice(0, 7);
  const payment_date = lease.sign_date || old?.payment_date || today();
  if (old && keep) {
    // 合約改了起租月、簽約日，或第一個月還沒過完就更正金額時，那筆收款跟著改；之後才調租金的，不動當初收的錢。
    const price = x => `${Number(x.monthly_rent)}|${x.water_mode === 'fixed' ? Number(x.water_fee) : 0}`;
    const repriced = before && price(before) !== price(lease) && ym >= currentYm();
    const redated = before && (before.sign_date || '') !== (lease.sign_date || '');
    if (old.year_month === ym && !repriced && !redated) return;
    if (old.year_month === ym && !repriced) { updateRow('payment_records', old.id, { payment_date }); return; }
  }
  if (old) removePayment(old);
  if (!keep) return;
  const billing = recomputeBilling(lease.room_id, ym, { tenantId: lease.tenant_id });
  const rent = Number(billing.rent_manual) ? Number(billing.rent) : Number(lease.monthly_rent) || 0;
  const total = round2(rent + (lease.water_mode === 'fixed' ? Number(lease.water_fee) || 0 : 0) + (Number(billing.adjustment) || 0));
  if (total <= 0) bad('請先填租金，才能勾選「已收第一個月租金」');
  const amount = round2(total - firstRentOtherPaid(lease));
  if (amount <= 0) return;
  const { payment } = createPayment({ room_id: lease.room_id, year_month: ym, tenant_id: lease.tenant_id, amount, payment_date, method: 'other', note: '簽約時收第一個月租金' });
  updateRow('leases', lease.id, { first_rent_payment_id: payment.id });
}

// 先抄了表、後來才補登租約或更正起始度數：入住後第一次抄表的「上期度數」要跟著起始度數，電費才算得出來。
// 上期度數原本是空的，或就是舊的起始度數才會動；自己另外改過的不動。
function syncFirstReading(lease, before = null) {
  for (const [prefix, kind, field] of [['', 'electricity', 'initial_meter_reading'], ['water_', 'water', 'initial_water_reading']]) {
    if (lease[field] === null || lease[field] === undefined) continue;
    const row = db.prepare(`SELECT * FROM electricity_readings WHERE room_id=? AND ym>? AND ${prefix}curr_reading IS NOT NULL
      AND (COALESCE(reading_date,'')='' OR reading_date>=?) ORDER BY ym LIMIT 1`).get(lease.room_id, lease.start_date.slice(0, 7), lease.start_date);
    if (!row || meterLeaseFor(lease.room_id, row.ym)?.tenant_id !== lease.tenant_id) continue;
    const start = resolvePrevReading(lease.room_id, row.ym, kind), saved = row[`${prefix}prev_reading`], old = before?.[field] ?? null;
    if (start.source !== 'lease_initial' || Number(row[`${prefix}curr_reading`]) < start.value) continue;
    if (saved !== null && (old === null || Number(saved) !== Number(old) || Number(saved) === start.value)) continue;
    writeReading(roomOr404(lease.room_id), row.ym, { [`${prefix}prev_reading`]: start.value });
  }
}

function createLeaseCore(body, options = {}) {
  const room = roomOr404(body.room_id);
  const active = getActiveLease(room.id);
  if (active) conflict('此房間已有有效租約，無法重複入住', { lease_id: active.id });
  if (Number(room.is_rented) === 1 && !options.fromLegacyConversion) conflict('此房間目前已入住，請先完成退租');
  const startDate = text(body.start_date || body.move_in_date || today());
  const endDate = text(body.end_date || addDays(startDate, 365));
  if (!validDate(startDate) || !validDate(endDate) || endDate < startDate) bad('租約起訖日期無效');
  const overlapping = db.prepare(`SELECT id FROM leases WHERE room_id=? AND status IN ('active','expiring') AND start_date <= ? AND end_date >= ? LIMIT 1`).get(room.id, endDate, startDate);
  if (overlapping) conflict('同一房間同一期間不可有兩個有效租約', { lease_id: overlapping.id });
  const monthlyRent = nonNegative(body.monthly_rent ?? body.rent ?? room.rent, '房租');
  const deposit = nonNegative(body.deposit_amount, '押金');
  const terms = leaseTermValues(body);
  const tenant = ensureTenant(body);
  const lease = leaseOr404(insertRow('leases', {
    property_id: room.property_id, room_id: room.id, tenant_id: tenant.id, start_date: startDate, end_date: endDate, monthly_rent: monthlyRent, deposit_amount: deposit,
    electricity_billing_rule: text(body.electricity_billing_rule, 'odd_month'), status: 'active', note: text(body.lease_note ?? body.note), ...terms,
  }));
  updateRow('rooms', room.id, { ...roomTenantFields(tenant), rent: monthlyRent, is_rented: 1, status_override: '' });
  updateRow('tenants', tenant.id, NOT_ARCHIVED);

  const month = validYm(body.first_payment_ym) ? body.first_payment_ym : startDate.slice(0, 7);
  addLeaseIncome(lease, { year_month: month, category: '簽約押金', amount: deposit, source_type: 'deposit', source_id: options.sourceId || lease.id, note: '入住押金' });
  const firstRent = nonNegative(body.first_rent_amount ?? body.initial_rent_amount, '首期租金');
  addLeaseIncome(lease, { year_month: month, category: body.first_rent_includes_electricity ? '租金 + 電費' : '租金', amount: firstRent, source_type: 'manual', source_id: lease.id, note: '入住首期租金' });

  // 起始電表度數存在租約上（leases.initial_meter_reading），第一期抄表時自動當作上期度數，
  // 不再寫進抄表紀錄，避免覆蓋同月份前一位房客的那一期。
  syncFirstReading(lease);
  return findLease('l.id=?', lease.id);
}

function getAccountItems(query = {}) {
  return listRows(`SELECT ai.*, p.name AS property_name, r.name AS room_name, COALESCE(t.name, r.tenant_name, '') AS tenant_name,
      l.start_date AS lease_start_date, l.end_date AS lease_end_date
    FROM monthly_account_items ai ${joinPlace('ai')} LEFT JOIN tenants t ON t.id=ai.tenant_id LEFT JOIN leases l ON l.id=ai.lease_id`, [
    ['ai.year_month=?', query.ym || query.year_month], ['ai.property_id=?', query.property_id], ['ai.room_id=?', query.room_id],
    ['ai.tenant_id=?', query.tenant_id], ['ai.lease_id=?', query.lease_id], ['ai.type=?', query.type], ['ai.category=?', query.category],
    likeAny(['p.name', 'r.name', "COALESCE(t.name,r.tenant_name,'')", 'ai.note'], query.q),
  ], "ai.year_month DESC, COALESCE(NULLIF(ai.item_date,''), ai.year_month || '-00') DESC, ai.id DESC");
}

function getBillingRows(ym, propertyId, query = {}, roomId = null) {
  if (!validYm(ym)) bad('年月格式錯誤');
  let rows = listRows(ROOM_SELECT, [['r.property_id=?', propertyId], ['r.id=?', roomId]], 'r.name').flatMap(room => {
    const bills = recomputeMonth(room.id, ym);
    // 同一個月有兩位房客時，先住的排前面。
    return (bills.length > 1 ? bills.reverse() : bills).map(b => {
      const leaseId = b.billing_lease_id || b.meter_lease_id;
      const lease = leaseId ? getRow('leases', leaseId) : null;
      const tenant = lease ? getRow('tenants', lease.tenant_id) : b.tenant_id ? getRow('tenants', b.tenant_id) : (b.occupied ? getTenantForRoom(room, null) : null);
      const payments = db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(amount),0) AS total FROM payment_records WHERE billing_id=?').get(b.id);
      const prevAuto = b.meter_here && b.prev_reading === null ? resolvePrevReading(room.id, ym) : null;
      const prevState = b.meter_here ? prevInfo(room.id, ym, b.prev_reading) : null;
      const waterPrevAuto = b.meter_here && b.water_mode === 'meter' && b.water_prev_reading === null ? resolvePrevReading(room.id, ym, 'water') : null;
      return { ...b, room_name: room.name, property_name: room.property_name, tenant_id: tenant?.id ?? null, shared_month: bills.length > 1,
        // 租約剛結束但這一期電費還是他的、或已經搬走但這個月收過錢的，也要列出來
        occupied: b.occupied || Boolean(b.meter_lease_id) || Boolean(b.tenant_id && (b.due_amount > 0 || b.paid_amount > 0)),
        tenant_name: tenant?.name || '', phone: tenant?.phone || '', social_id: tenant?.social_id || tenant?.social_account_id || '',
        lease_id: lease?.id ?? null, lease_start_date: lease?.start_date ?? null, lease_end_date: lease?.end_date ?? null, rent_due_day: lease?.rent_due_day ?? null,
        prev_suggested: prevAuto?.value ?? null, prev_source: prevState ? prevState.source : 'saved', prev_auto: Boolean(prevState?.auto), prev_stale_initial: prevState?.stale_initial ?? null, water_prev_suggested: waterPrevAuto?.value ?? null,
        payment_count: payments.count, payment_total: payments.total };
    });
  });
  if (query.payment_status) rows = rows.filter(x => x.payment_status === query.payment_status);
  if (query.occupied === '1') rows = rows.filter(x => x.occupied);
  if (query.q) rows = rows.filter(x => containsText(query.q, [x.room_name, x.tenant_name, x.phone, x.social_id]));
  return { odd_month: isOddMonth(ym), rows };
}

// 不是同步完成的功能（備份、Telegram…）：成功回 JSON，失敗交給最後的錯誤處理。
const asyncRoute = (handler, status = 200) => (req, res, next) => { Promise.resolve().then(() => handler(req)).then(result => res.status(status).json(result)).catch(next); };
const queryYm = req => (validYm(req.query.ym) ? req.query.ym : currentYm());

// Health and page routes.
app.get('/api/health', (req, res) => res.json({ app: 'apartment-manager', ok: true, ...platform.health(), schema_version: SCHEMA_VERSION }));
app.get('/settings', (req, res) => platform.sendPage(res, 'index.html'));
app.get('/rooms', (req, res) => platform.sendPage(res, 'index.html'));
app.get(['/map', '/rooms-map', '/room-map', '/reservations'], (req, res) => res.redirect('/rooms'));

// Properties.
const countByStatus = (rooms, codes) => rooms.filter(room => codes.includes(room.room_status)).length;
app.get('/api/properties', (req, res) => {
  res.json(db.prepare('SELECT * FROM properties ORDER BY id').all().map(property => {
    const rooms = db.prepare(`${ROOM_SELECT} WHERE r.property_id=?`).all(property.id).map(room => decorateRoom(room));
    return { ...property, room_count: rooms.length, rented_count: countByStatus(rooms, RENTED_STATUSES), vacant_count: countByStatus(rooms, VACANT_STATUSES),
      reserved_count: countByStatus(rooms, ['reserved']), repair_count: countByStatus(rooms, ['repairing']) };
  }));
});

// 公告單的樣式只留認得的欄位：顏色、大小倍率、圖片編號與寬度。
const noticeColor = value => (/^#[0-9a-f]{6}$/i.test(value || '') ? { c: value.toLowerCase() } : {});
const noticeScale = (value, min, max) => (Number(value) > 0 && Number(value) !== 1 ? { s: Math.min(max, Math.max(min, round2(Number(value)))) } : {});
const noticeImageId = value => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);
// 公告單的版面：樣式名稱、每一欄放什麼（h 欄名、t 固定文字）、每一列放什麼（r 房間，或 k 合計／空白／文字）、不印的房間。
const NOTICE_LOOKS = ['zebra', 'blue', 'lines', 'round', 'bold', 'amount', 'simple', 'cards', 'notice'];
const NOTICE_COLUMNS = ['room', 'prev', 'curr', 'usage', 'rate', 'fee', 'water', 'total', 'tenant', 'date', 'due', 'note', 'tick', 'sign', 'text', 'blank'];
function noticeLayout({ look, cols, rows, off, lang }) {
  const short = (key, value, size) => { const t = String(value ?? '').trim().slice(0, size); return t && { [key]: t }; };
  const ids = list => (Array.isArray(list) ? [...new Set(list.map(Number))].filter(id => Number.isInteger(id) && id > 0).slice(0, 500) : []);
  const columns = (Array.isArray(cols) ? cols : []).filter(col => NOTICE_COLUMNS.includes(col?.k)).slice(0, 9).map(col => ({ k: col.k, ...short('h', col.h, 12), ...(col.k === 'text' && short('t', col.t, 16)) }));
  const lines = (Array.isArray(rows) ? rows : []).slice(0, 500).map(row => (ids([row?.r]).length ? { r: Number(row.r), ...short('t', row.t, 16) } : ['sum', 'blank', 'text'].includes(row?.k) ? { k: row.k, ...(row.k === 'text' && short('t', row.t, 60)) } : null)).filter(Boolean);
  const hidden = ids(off);
  return { ...(NOTICE_LOOKS.includes(look) && { look }), ...(columns.length && { cols: columns }), ...(lines.length && { rows: lines }), ...(hidden.length && { off: hidden }), ...(['zh', 'en'].includes(lang) && { lang }) };
}
function noticeValues(body, existing) {
  const values = { notice_title: text(body.notice_title, existing?.notice_title ?? '').slice(0, 60), notice_text: text(body.notice_text, existing?.notice_text ?? '').slice(0, 2000),
    notice_rich: existing?.notice_rich ?? '', notice_style: existing?.notice_style ?? '' };
  if (Array.isArray(body.notice_rich)) {
    let left = 2000;
    const runs = body.notice_rich.slice(0, 600).map(run => {
      if (run?.img !== undefined) return noticeImageId(run.img) && { img: noticeImageId(run.img), w: Math.min(100, Math.max(5, Math.round(Number(run.w)) || 30)) };
      const t = String(run?.t ?? '').slice(0, left);
      left -= t.length;
      return t && { t, ...noticeColor(run.c), ...noticeScale(run.s, 0.4, 4) };
    }).filter(Boolean);
    values.notice_text = runs.map(run => run.t || '').join('').trim();
    values.notice_rich = runs.length ? JSON.stringify(runs) : '';
  } else if (body.notice_text !== undefined && values.notice_text !== (existing?.notice_text ?? '')) values.notice_rich = '';
  if (body.notice_style && typeof body.notice_style === 'object') {
    const { title = {}, note = {} } = body.notice_style, img = noticeImageId(title.img);
    values.notice_style = JSON.stringify({ title: { ...noticeColor(title.c), ...noticeScale(title.s, 0.5, 3), ...(img && { img, h: Math.min(60, Math.max(6, Math.round(Number(title.h)) || 14)) }) }, note: noticeScale(note.s, 0.3, 3), ...noticeLayout(body.notice_style) });
  }
  return values;
}
function propertyValues(body, existing = null) {
  const name = text(body.name, existing?.name);
  if (!name) bad('房源名稱不可為空');
  return { name, address: text(body.address, existing?.address), note: text(body.note, existing?.note),
    electricity_rate: nonNegative(body.electricity_rate, '電費單價', existing?.electricity_rate ?? 5),
    water_rate: nonNegative(body.water_rate, '水費單價', existing?.water_rate ?? 0),
    ...noticeValues(body, existing) };
}
app.post('/api/properties', (req, res) => res.status(201).json(propertyOr404(insertRow('properties', propertyValues(req.body)))));
app.put('/api/properties/:id', (req, res) => {
  const property = propertyOr404(req.params.id);
  updateRow('properties', property.id, propertyValues(req.body, property));
  res.json(propertyOr404(property.id));
});

// 公告單的圖片：縮小後才上傳，存在資料庫裡，備份會一起帶走。
app.get('/api/properties/:id/notice-images', (req, res) => res.json(db.prepare('SELECT id, data FROM notice_images WHERE property_id=? ORDER BY id').all(propertyOr404(req.params.id).id)));
app.post('/api/properties/:id/notice-images', (req, res) => {
  const property = propertyOr404(req.params.id), data = String(req.body.data || '');
  if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(data)) bad('只能放圖片');
  if (data.length > 1000000) bad('圖片太大');
  // 已經從公告單拿掉、放超過一天的舊圖片順便清掉。
  const used = new Set();
  for (const value of [property.notice_rich, property.notice_style]) for (const match of String(value || '').matchAll(/"img":(\d+)/g)) used.add(Number(match[1]));
  const dayAgo = addDays(today(), -1);
  for (const row of db.prepare('SELECT id, created_at FROM notice_images WHERE property_id=?').all(property.id)) if (!used.has(row.id) && row.created_at.slice(0, 10) < dayAgo) deleteRow('notice_images', row.id);
  if (countRows('notice_images WHERE property_id=?', property.id) >= 30) bad('這一棟的公告單圖片太多了，請先刪掉幾張，明天再加');
  res.status(201).json({ id: insertRow('notice_images', { property_id: property.id, data }) });
});

// 底下還有資料時先擋下來並回報筆數，畫面再次確認後才以 force=1 刪除。
function confirmCascade(req, column, id, tables, message) {
  const counts = Object.fromEntries(Object.entries(tables).map(([key, table]) => [key, countRows(`${table} WHERE ${column}=?`, id)]));
  if (Object.values(counts).some(Number) && req.query.force !== '1') conflict(message, { need_force: true, dependency_counts: counts });
}
app.delete('/api/properties/:id', (req, res) => {
  const property = propertyOr404(req.params.id);
  confirmCascade(req, 'property_id', property.id, { rooms: 'rooms', leases: 'leases', billings: 'monthly_billings', accounts: 'monthly_account_items' }, '此房源仍有資料，請再次確認後以 force=1 刪除');
  deleteRow('properties', property.id);
  res.json({ ok: true });
});

// Rooms and room status.
app.get('/api/rooms', (req, res) => {
  const { property_id, is_rented, status, q } = req.query;
  let rooms = listRows(ROOM_SELECT, [['r.property_id=?', property_id], ['r.is_rented=?', ['0', '1'].includes(is_rented) && is_rented]], 'p.name, r.name')
    .map(room => decorateRoom(room, req.query.ym || currentYm(), req.query.ensure_billing === '1'));
  if (status) rooms = rooms.filter(r => r.room_status === status);
  if (q) rooms = rooms.filter(r => containsText(q, [r.property_name, r.name, r.current_tenant_name, r.tenant_name, r.phone, r.social_id, r.note]));
  res.json(rooms);
});

function tenantDetail(id) {
  const tenant = id ? getRow('tenants', id) : null;
  return tenant ? { ...tenant, social_account_id: tenant.social_account_id || tenant.social_id || '', household_address: tenant.household_address || tenant.registered_address || '' } : null;
}
// Management-table contract: keep the richer room API for the other screens,
// while exposing stable display aliases for the reorganized room list.
app.get('/api/rooms-management', (req, res) => {
  const { property_id, status, q } = req.query;
  let rows = listRows(ROOM_SELECT, [['r.property_id=?', property_id]], 'p.name, r.name').map(room => {
    const decorated = decorateRoom(room, queryYm(req), true);
    const tenant = tenantDetail(decorated.tenant_id);
    return {
      ...decorated,
      tenant_detail: tenant,
      current_tenant: tenant,
      current_lease: decorated.lease_id ? getActiveLease(room.id) || getLatestLease(room.id) : null,
      management_status: decorated.room_status,
      management_status_label: decorated.room_status_label,
      lease_end_display: decorated.lease_end_date === '2099-12-31' ? null : decorated.lease_end_date,
      this_month_due: decorated.billing_due,
      this_month_unpaid: decorated.billing_unpaid,
    };
  });
  if (ROOM_STATUSES.includes(status)) rows = rows.filter(r => r.management_status === status);
  if (q) rows = rows.filter(r => containsText(q, [r.property_name, r.name, r.current_tenant_name, r.current_tenant_phone, r.current_tenant_social_account_id,
    r.current_tenant_national_id, r.current_tenant_household_address, r.current_tenant_guarantor_name]));
  res.json(rows);
});

app.get('/api/rooms/:id/detail', (req, res) => {
  const room = decorateRoom(roomOr404(req.params.id), queryYm(req));
  res.json({ ...room, tenant_detail: tenantDetail(room.tenant_id) });
});

app.get('/api/rooms/:id', (req, res) => {
  const room = roomOr404(req.params.id);
  const decorated = decorateRoom(room, req.query.ym || currentYm());
  const rows = (table, orderBy) => listRows(`SELECT * FROM ${table}`, [['room_id=?', room.id]], orderBy);
  const lease = decorated.lease_id ? getRow('leases', decorated.lease_id) : null;
  const billings = [...new Set(rows('monthly_billings', 'ym DESC').map(billing => billing.ym))].flatMap(ym => recomputeMonth(room.id, ym))
    .map(billing => ({ ...billing, tenant_name: billing.tenant_id ? getRow('tenants', billing.tenant_id)?.name || '' : '' }));
  const periodOf = new Map(billings.map(billing => [billing.id, { period_start: billing.period_start, period_end: billing.period_end }]));
  res.json({
    ...decorated,
    first_rent: lease ? firstRentInfo(lease) : null,
    skip_before: lease ? countedFrom(tenantLeases(room.id, lease.tenant_id)) : '',
    readings: rows('electricity_readings', 'ym DESC'),
    billings,
    orders: rows('repair_records', 'date DESC, id DESC').map(serializeOrder),
    tenant: decorated.tenant_id ? getRow('tenants', decorated.tenant_id) || null : null,
    leases: listRows('SELECT l.*, t.name AS tenant_name, t.phone AS tenant_phone, t.social_id AS tenant_social_id FROM leases l JOIN tenants t ON t.id=l.tenant_id', [['l.room_id=?', room.id]], 'l.start_date DESC'),
    reservations: rows('reservations', 'expected_move_in_date DESC'),
    payments: listRows('SELECT pr.*, b.ym, t.name AS tenant_name FROM payment_records pr LEFT JOIN monthly_billings b ON b.id=pr.billing_id LEFT JOIN tenants t ON t.id=pr.tenant_id', [['pr.room_id=?', room.id]], 'pr.year_month DESC, pr.payment_date DESC, pr.id DESC')
      .map(payment => ({ ...payment, ...periodOf.get(payment.billing_id) })),
    account_items: getAccountItems({ room_id: room.id }),
    move_outs: rows('move_outs', 'move_out_date DESC'),
  });
});

// 依房間表單的內容更新（或建立）房客；沒有房客時回傳 null。
// 這裡的 note 是房間備註，不能寫到房客身上；房客備註另外用 tenant_note。
function syncRoomTenant(room, { note: _roomNote, ...body }) {
  const requestedId = optionalId(body.tenant_id ?? room.current_tenant_id ?? room.tenant_id);
  const name = text(body.tenant_name);
  if (!requestedId) return name ? ensureTenant({ ...body, name, note: body.tenant_note }) : null;
  const tenant = tenantOr404(requestedId);
  return name || hasTenantDetails(body) ? updateTenantProfile(tenant, { ...body, name: body.tenant_name, note: body.tenant_note }) : tenant;
}
function roomStatusOverride(value) {
  const code = text(value);
  if (code === 'available') return ''; // 以前的「可出租」就是空房，現在都交給自動判斷
  if (code && !ROOM_STATUSES.includes(code)) bad('房間狀態無效');
  return code;
}

app.post('/api/rooms', (req, res) => {
  const body = req.body;
  const propertyId = propertyOr404(body.property_id).id;
  const name = text(body.name);
  if (!name) bad('房號不可為空');
  const rent = nonNegative(body.rent, '房租');
  const status_override = roomStatusOverride(body.status_override);
  const tenant = syncRoomTenant({}, body);
  const id = insertRow('rooms', { property_id: propertyId, name, rent, note: text(body.note), is_rented: Number(body.is_rented) ? 1 : 0, status_override, own_power: Number(body.own_power) ? 1 : 0,
    tenant_id: tenant?.id ?? null, current_tenant_id: tenant?.id ?? null,
    tenant_name: tenant?.name || text(body.tenant_name), phone: tenant?.phone || text(body.phone), social_id: tenant?.social_id || text(body.social_id ?? body.social_account_id) });
  res.status(201).json(decorateRoom(roomOr404(id)));
});

app.put('/api/rooms/:id', (req, res) => {
  const room = roomOr404(req.params.id);
  const body = req.body;
  const name = text(body.name, room.name);
  if (!name) bad('房號不可為空');
  const rent = nonNegative(body.rent, '房租', room.rent);
  const status_override = roomStatusOverride(body.status_override ?? room.status_override);
  const tenant = syncRoomTenant(room, body);
  updateRow('rooms', room.id, { property_id: body.property_id ? propertyOr404(body.property_id).id : room.property_id, name, rent, note: text(body.note, room.note),
    is_rented: body.is_rented === undefined ? room.is_rented : (Number(body.is_rented) ? 1 : 0), status_override,
    own_power: body.own_power === undefined ? Number(room.own_power) || 0 : (Number(body.own_power) ? 1 : 0), tenant_id: tenant?.id ?? null, current_tenant_id: tenant?.id ?? null,
    tenant_name: text(body.tenant_name, tenant?.name ?? room.tenant_name), phone: text(body.phone, tenant?.phone ?? room.phone), social_id: text(body.social_id ?? body.social_account_id, tenant?.social_id ?? room.social_id) });
  res.json(decorateRoom(roomOr404(room.id)));
});

// 台電帳單度數：純紀錄，跟計費用的抄表（electricity_readings）完全分開。
const powerLogs = room => ({ room_id: room.id, room_name: room.name, property_name: getRow('properties', room.property_id).name, ym: currentYm(),
  logs: db.prepare('SELECT ym, reading FROM power_logs WHERE room_id=? ORDER BY ym DESC').all(room.id),
  starts: db.prepare("SELECT start_date AS date, initial_meter_reading AS reading FROM leases WHERE room_id=? AND status<>'cancelled' AND initial_meter_reading IS NOT NULL ORDER BY start_date, id").all(room.id) });
app.get('/api/rooms/:id/power-logs', (req, res) => res.json(powerLogs(roomOr404(req.params.id))));
// 一次存整份：畫面上有的就是全部，拿掉的就刪除。
app.put('/api/rooms/:id/power-logs', (req, res) => {
  const room = roomOr404(req.params.id);
  if (!Array.isArray(req.body.logs)) bad('沒有要儲存的度數');
  const logs = req.body.logs.map(log => {
    if (!validYm(log.ym)) bad('請選擇帳單月份');
    if (log.reading === '' || log.reading === null || log.reading === undefined) bad('請輸入度數');
    return { ym: log.ym, reading: nonNegative(log.reading, '度數') };
  });
  if (new Set(logs.map(log => log.ym)).size !== logs.length) bad('同一個月只能有一筆度數');
  transaction(() => {
    db.prepare('DELETE FROM power_logs WHERE room_id=?').run(room.id);
    for (const log of logs) insertRow('power_logs', { room_id: room.id, ...log });
  });
  res.json(powerLogs(room));
});

app.delete('/api/rooms/:id', (req, res) => {
  const room = roomOr404(req.params.id);
  confirmCascade(req, 'room_id', room.id, { leases: 'leases', billings: 'monthly_billings', accounts: 'monthly_account_items', payments: 'payment_records', move_outs: 'move_outs', power_logs: 'power_logs' }, '此房間已有歷史資料，刪除將一併移除');
  deleteRow('rooms', room.id);
  res.json({ ok: true });
});

// Tenants.
app.get('/api/tenants', (req, res) => {
  const { view, q } = req.query;
  const archived = view === 'archived';
  const rows = listRows(`SELECT t.*, r.id AS current_room_id, r.name AS current_room_name, p.name AS current_property_name,
      l.id AS current_lease_id, l.end_date AS lease_end_date,
      COALESCE((SELECT SUM(unpaid_amount) FROM monthly_billings b WHERE b.tenant_id=t.id OR (b.tenant_id IS NULL AND b.room_id=r.id AND b.ym>=substr(l.start_date,1,7))),0) AS unpaid_amount,
      (SELECT p2.name || ' ' || r2.name FROM leases l2 JOIN rooms r2 ON r2.id=l2.room_id JOIN properties p2 ON p2.id=r2.property_id WHERE l2.tenant_id=t.id AND l2.status<>'cancelled' ORDER BY l2.start_date DESC, l2.id DESC LIMIT 1) AS last_place,
      (SELECT COALESCE(l2.ended_date, l2.end_date) FROM leases l2 WHERE l2.tenant_id=t.id AND l2.status<>'cancelled' ORDER BY l2.start_date DESC, l2.id DESC LIMIT 1) AS last_end_date
    FROM tenants t
    LEFT JOIN leases l ON l.tenant_id=t.id AND l.status IN ('active','expiring')
    LEFT JOIN rooms r ON r.id=l.room_id LEFT JOIN properties p ON p.id=r.property_id`, [
    [`COALESCE(t.is_archived,0)=${archived ? 1 : 0}`, true], ['l.id IS NOT NULL', view === 'current'], ['l.id IS NULL', view === 'historical'],
    likeAny(['t.name', 't.phone', 't.social_id', 't.social_account_id', 't.national_id', 't.household_address', 't.emergency_contact_name', 't.guarantor_name', 't.note'], q),
  ], 't.name, t.id');
  const labels = { archived: '已封存', current: '現行房客', historical: '歷史房客' };
  res.json(rows.map(row => {
    const status = row.is_archived ? 'archived' : row.current_lease_id ? 'current' : 'historical';
    return { ...row, is_current: Boolean(row.current_lease_id), tenant_status: status, tenant_status_label: labels[status] };
  }));
});

app.get('/api/tenants/:id', (req, res) => {
  const tenant = tenantOr404(req.params.id);
  res.json({ ...tenant,
    leases: listRows(`SELECT l.*, r.name AS room_name, p.name AS property_name FROM leases l ${joinPlace('l')}`, [['l.tenant_id=?', tenant.id]], 'l.start_date DESC'),
    payments: listRows('SELECT * FROM payment_records', [['tenant_id=?', tenant.id]], 'payment_date DESC'),
    account_items: getAccountItems({ tenant_id: tenant.id }) });
});

app.post('/api/tenants', (req, res) => res.status(201).json(insertTenant(tenantProfileValues(req.body))));
app.put('/api/tenants/:id', (req, res) => {
  const tenant = tenantOr404(req.params.id);
  res.json(updateTenantProfile(tenant, { ...req.body, name: text(req.body.name, tenant.name) }));
});
app.post('/api/tenants/:id/archive', (req, res) => res.json(transaction(() => setArchived('tenants', 'tenant_id', tenantOr404(req.params.id), req.body,
  { findBlockers: tenantArchiveBlockers, message: '此房客仍有現行房間或租約，不能封存。請先退租／結算。', reason: '手動封存房客資料' }))));
app.delete('/api/tenants/:id', (req, res) => res.json(transaction(() => {
  const tenant = tenantOr404(req.params.id);
  // 沒有任何帳務的舊租約（測試資料）跟著房客一起刪；只要有一份不能刪，就全部不動。
  const leases = db.prepare('SELECT * FROM leases WHERE tenant_id=?').all(tenant.id);
  if (leases.every(lease => !leaseDeletionBlockers(lease).length)) leases.forEach(lease => deleteRow('leases', lease.id));
  deletionConflict('此房客仍有有效房間、租約或帳務紀錄，不能直接刪除。請先退租／結算，或改用封存。', tenantDeletionBlockers(tenant));
  deleteRow('tenants', tenant.id);
  return { success: true, deleted: true, tenant_id: tenant.id };
})));

// Reservations.
const RESERVATION_SELECT = `SELECT rs.*, p.name AS property_name, r.name AS room_name, t.name AS tenant_name
  FROM reservations rs ${joinPlace('rs')} LEFT JOIN tenants t ON t.id=rs.tenant_id`;
const reservationOr404 = id => db.prepare(`${RESERVATION_SELECT} WHERE rs.id=?`).get(id) || notFound('找不到訂房紀錄');
function checkRoomReservationAvailability(roomId, expectedDate, ignoreId = 0) {
  // 合約結束日之後可以先接下一位的預約。
  const lease = getActiveLease(roomId, expectedDate);
  if (lease && lease.end_date >= expectedDate) conflict('該日期房間已有有效租約', { lease_id: lease.id });
  const reservation = db.prepare("SELECT id FROM reservations WHERE room_id=? AND status='active' AND expected_move_in_date <= ? AND id<>? LIMIT 1").get(roomId, expectedDate, ignoreId);
  if (reservation) conflict('該房間已有進行中的預約', { reservation_id: reservation.id });
}
const refundReservation = (reservation, amount) => upsertAccountItem({ year_month: reservation.expected_move_in_date.slice(0, 7), property_id: reservation.property_id, room_id: reservation.room_id,
  tenant_id: reservation.tenant_id, type: 'income', category: '代墊退還', amount, source_type: 'manual', source_id: reservation.id, note: '取消訂房退還訂金' });

app.get('/api/reservations', (req, res) => res.json(listRows(RESERVATION_SELECT, [
  ['rs.status=?', req.query.status], ['rs.property_id=?', req.query.property_id], likeAny(['rs.name', 'rs.phone', 'rs.social_id', 'r.name'], req.query.q),
], 'rs.expected_move_in_date, rs.id DESC')));
app.get('/api/reservations/:id', (req, res) => res.json(reservationOr404(req.params.id)));

app.post('/api/reservations', (req, res) => {
  const body = req.body;
  const property = propertyOr404(body.property_id);
  const room = roomOr404(body.room_id);
  if (room.property_id !== property.id) bad('房源與房號不相符');
  const name = text(body.name), phone = text(body.phone), social_id = text(body.social_id);
  if (!name) bad('訂房姓名不可為空');
  if (!phone && !social_id) bad('電話或社群帳號ID至少需填一項');
  const reserved_date = text(body.reserved_date, today());
  const expected_move_in_date = text(body.expected_move_in_date);
  if (!validDate(reserved_date) || !validDate(expected_move_in_date)) bad('預約日期格式無效');
  if (expected_move_in_date < reserved_date) bad('預計入住日不可早於預約日');
  checkRoomReservationAvailability(room.id, expected_move_in_date);
  const deposit_amount = nonNegative(body.deposit_amount, '訂金');
  const tenant_id = optionalId(body.tenant_id);
  if (tenant_id) tenantOr404(tenant_id);
  res.status(201).json(reservationOr404(insertRow('reservations', { property_id: property.id, room_id: room.id, tenant_id, name, phone, social_id,
    reserved_date, expected_move_in_date, deposit_amount, note: text(body.note), status: 'active' })));
});

app.put('/api/reservations/:id', (req, res) => {
  const reservation = reservationOr404(req.params.id);
  const body = req.body;
  if (reservation.status === 'converted') conflict('已轉入住的訂房不可修改');
  const status = text(body.status, reservation.status);
  if (!['active', 'cancelled', 'converted'].includes(status)) bad('訂房狀態無效');
  const expected_move_in_date = text(body.expected_move_in_date, reservation.expected_move_in_date);
  if (!validDate(expected_move_in_date)) bad('預計入住日格式無效');
  if (status === 'active') checkRoomReservationAvailability(reservation.room_id, expected_move_in_date, reservation.id);
  const deposit_amount = nonNegative(body.deposit_amount, '訂金', reservation.deposit_amount);
  updateRow('reservations', reservation.id, { name: text(body.name, reservation.name), phone: text(body.phone, reservation.phone), social_id: text(body.social_id, reservation.social_id),
    expected_move_in_date, deposit_amount, note: text(body.note, reservation.note), status });
  if (status === 'cancelled' && body.refund_deposit) refundReservation(reservation, deposit_amount);
  res.json(reservationOr404(reservation.id));
});

app.post('/api/reservations/:id/cancel', (req, res) => {
  const reservation = reservationOr404(req.params.id);
  if (reservation.status === 'converted') conflict('已轉入住的訂房不可取消');
  updateRow('reservations', reservation.id, { status: 'cancelled' });
  if (req.body?.refund_deposit) refundReservation(reservation, reservation.deposit_amount);
  res.json(reservationOr404(reservation.id));
});

app.post('/api/reservations/:id/convert', (req, res) => res.json(transaction(() => {
  const reservation = reservationOr404(req.params.id);
  if (reservation.status !== 'active') conflict('只有進行中的預約可以轉入住');
  const body = req.body;
  const lease = createLeaseCore({ ...reservation, ...body, room_id: reservation.room_id,
    name: body.name ?? reservation.name, phone: body.phone ?? reservation.phone, social_id: body.social_id ?? reservation.social_id,
    deposit_amount: body.deposit_amount ?? reservation.deposit_amount, start_date: body.start_date ?? reservation.expected_move_in_date }, { sourceId: reservation.id });
  updateRow('reservations', reservation.id, { tenant_id: lease.tenant_id, status: 'converted' });
  return reservationOr404(reservation.id);
})));

// Leases and move-in / renewal.
const LEASE_SELECT = `SELECT l.*, p.name AS property_name, r.name AS room_name, ${LEASE_TENANT_COLUMNS} FROM leases l ${joinPlace('l')} JOIN tenants t ON t.id=l.tenant_id`;
app.get('/api/leases', (req, res) => {
  const { view, current, status, property_id, expiring } = req.query;
  const date = today();
  const notifyDays = leaseSoonDays();
  res.json(listRows(LEASE_SELECT, [
    [`COALESCE(l.is_archived,0)=${view === 'archived' ? 1 : 0}`, true], ["l.status IN ('active','expiring')", current === '1' || expiring === '1'],
    ['l.status=?', status], ['l.property_id=?', property_id], ['l.end_date >= ?', expiring === '1' && date], ['l.end_date <= ?', expiring === '1' && addDays(date, notifyDays)],
  ], 'l.end_date, l.id DESC').map(lease => {
    const days_left = dateDiff(date, lease.end_date);
    const derived = lease.status === 'active' && days_left >= 0 && days_left <= notifyDays ? 'lease_expiring' : lease.status;
    return { ...lease, days_left, derived_status: derived };
  }));
});

app.get('/api/leases/:id', (req, res) => {
  const lease = db.prepare(`${LEASE_SELECT} WHERE l.id=?`).get(req.params.id) || notFound('找不到租約');
  res.json({ ...lease, renew_start: renewStartOf(lease), account_items: getAccountItems({ lease_id: lease.id }),
    payments: db.prepare('SELECT * FROM payment_records WHERE tenant_id=? AND room_id=? ORDER BY payment_date DESC').all(lease.tenant_id, lease.room_id) });
});

app.post('/api/leases', (req, res) => res.status(201).json(transaction(() => createLeaseCore(req.body))));

app.put('/api/leases/:id', (req, res) => {
  const lease = leaseOr404(req.params.id);
  const body = req.body;
  const start = text(body.start_date, lease.start_date);
  const end = text(body.end_date, lease.end_date);
  if (!validDate(start) || !validDate(end) || end < start) bad('租約起訖日期無效');
  const rent = nonNegative(body.monthly_rent, '房租', lease.monthly_rent);
  const deposit = nonNegative(body.deposit_amount, '押金', lease.deposit_amount);
  const status = text(body.status, lease.status);
  if (!['active', 'expiring', 'renewed', 'ended', 'cancelled'].includes(status)) bad('租約狀態無效');
  if (status === 'active' && countRows("leases WHERE room_id=? AND status IN ('active','expiring') AND id<>?", lease.room_id, lease.id)) conflict('同一房間不可有兩個有效租約');
  const closing = isClosedLease({ status });
  updateRow('leases', lease.id, { start_date: start, end_date: end, monthly_rent: rent, deposit_amount: deposit, status,
    electricity_billing_rule: text(body.electricity_billing_rule, lease.electricity_billing_rule), note: text(body.note, lease.note), ...leaseTermValues(body, lease),
    ended_date: closing ? (lease.ended_date || (validDate(body.ended_date) ? body.ended_date : today())) : null });
  syncDepositItem(leaseOr404(lease.id));
  if (closing) vacateRoom(lease);
  else {
    updateRow('rooms', lease.room_id, { rent, is_rented: 1, tenant_id: lease.tenant_id, current_tenant_id: lease.tenant_id, status_override: '' });
    updateRow('tenants', lease.tenant_id, NOT_ARCHIVED);
    syncFirstReading(leaseOr404(lease.id), lease);
  }
  res.json(leaseOr404(lease.id));
});

app.post('/api/leases/:id/archive', (req, res) => res.json(transaction(() => setArchived('leases', 'lease_id', leaseOr404(req.params.id), req.body,
  { findBlockers: leaseArchiveBlockers, message: '此租約仍在使用中，不能封存。請先退租／結算。', reason: '手動封存租約資料' }))));

app.delete('/api/leases/:id', (req, res) => res.json(transaction(() => {
  const lease = leaseOr404(req.params.id);
  deletionConflict('此租約已有帳務或仍在使用中，不能直接刪除。請先退租／結算，或改用封存。', leaseDeletionBlockers(lease));
  deleteRow('leases', lease.id);
  return { success: true, deleted: true, lease_id: lease.id };
})));

app.post('/api/leases/:id/renew', (req, res) => {
  const old = leaseOr404(req.params.id);
  const body = req.body;
  const start_date = body.start_date || renewStartOf(old);
  if (!validDate(start_date)) bad('租約起訖日期無效');
  res.json(transaction(() => {
    // 舊約一直收到新約開始的前一天，中間續住的月份才不會漏帳。
    if (isOpenLease(old)) updateRow('leases', old.id, { status: 'renewed', ended_date: addDays(start_date, -1) });
    return createLeaseCore({ water_mode: old.water_mode, water_fee: old.water_fee, rent_due_day: old.rent_due_day, ...body,
      room_id: old.room_id, tenant_id: old.tenant_id, name: undefined, phone: undefined, social_id: undefined,
      start_date, end_date: body.end_date || addDays(start_date, 365),
      monthly_rent: body.monthly_rent ?? old.monthly_rent, deposit_amount: body.carry_deposit === false ? (body.deposit_amount ?? 0) : old.deposit_amount }, { fromLegacyConversion: true });
  }));
});

app.post('/api/leases/:id/end', (req, res) => {
  const lease = leaseOr404(req.params.id);
  updateRow('leases', lease.id, { status: 'ended', ended_date: lease.ended_date ?? (validDate(req.body?.ended_date) ? req.body.ended_date : today()) });
  vacateRoom(lease);
  res.json(leaseOr404(lease.id));
});

// Monthly billing, electricity and payment records.
app.get('/api/billing', (req, res) => {
  const ym = req.query.ym || currentYm();
  const propertyId = req.query.property_id || db.prepare('SELECT id FROM properties ORDER BY id LIMIT 1').get()?.id;
  if (!propertyId) return res.json({ odd_month: isOddMonth(ym), rows: [] });
  res.json(getBillingRows(ym, propertyId, req.query));
});

// 改一張帳單：租金、本月調整、備註、繳費日，或直接輸入抄表度數。任何一項不合理就整個不存。
app.put('/api/billing/:id', (req, res) => res.json(transaction(() => {
  const billing = rowOr404('monthly_billings', req.params.id, '找不到報帳紀錄');
  const body = req.body;
  const latest = () => recomputeBilling(billing.room_id, billing.ym, { billingId: billing.id });
  touchRoom(billing.room_id);
  if (body.skipped !== undefined) {
    if (!latest().billing_lease_id) bad('這一期沒有租約，不能跳過');
    saveSkipped(billing.room_id, billing.tenant_id, skipped => { if (body.skipped) skipped.add(billing.ym); else skipped.delete(billing.ym); return skipped; });
  }
  if (body.rent_auto) updateRow('monthly_billings', billing.id, { rent_manual: 0 });
  else if (body.rent !== undefined) updateRow('monthly_billings', billing.id, { rent: nonNegative(body.rent, '房租'), rent_manual: 1 });
  if (body.paid_amount !== undefined) {
    const paid_amount = nonNegative(body.paid_amount, '實繳金額');
    if (!countRows('payment_records WHERE billing_id=?', billing.id)) updateRow('monthly_billings', billing.id, { paid_amount });
  }
  if (body.paid_date !== undefined || body.note !== undefined) updateRow('monthly_billings', billing.id, { paid_date: text(body.paid_date, billing.paid_date || ''), note: text(body.note, billing.note || '') });
  if (READING_FIELDS.some(key => body[key] !== undefined)) writeReading(roomOr404(billing.room_id), billing.ym, body);
  if (body.adjustment !== undefined) {
    const adjustment = body.adjustment === '' || body.adjustment === null ? 0 : Number(body.adjustment);
    if (!Number.isFinite(adjustment)) bad('本月調整請填數字，減免填負數，例如 -2000');
    const now = latest();
    if (round2(Number(now.rent) + Number(now.water_fee) + (Number(now.electricity_fee) || 0) + adjustment) < 0) bad('減免的金額不能超過這個月的應繳金額');
    updateRow('monthly_billings', billing.id, { adjustment: round2(adjustment) });
  }
  return body.waive_rest ? waiveRest(billing) : latest();
})));
// 答應房客少收：把還沒收的部分記成「本月調整」，這個月就算繳清。
function waiveRest(billing) {
  const fresh = recomputeBilling(billing.room_id, billing.ym, { billingId: billing.id });
  if (fresh.unpaid_amount > 0) updateRow('monthly_billings', fresh.id, { adjustment: round2((Number(fresh.adjustment) || 0) - fresh.unpaid_amount) });
  touchRoom(billing.room_id);
  return recomputeBilling(billing.room_id, billing.ym, { billingId: fresh.id });
}
// 這間房每一期的租金繳了沒，以及「下一筆租金該算哪一期」。
// 規則：從開始登記的那一期往後找，第一個還沒繳清的就是這次要繳的。
// 「開始登記」＝最早有收款的那一期；都還沒收過，就是建立這份租約當天所在的那一期（以前的租約現在才補進來，不會叫你從頭收）。
// 還沒開帳的月份只估算金額，不會因為查詢就多出帳單。
function rentPeriods(room) {
  const bills = new Map();
  for (const { ym } of db.prepare('SELECT DISTINCT ym FROM monthly_billings WHERE room_id=?').all(room.id)) {
    for (const bill of recomputeMonth(room.id, ym)) if (bill.tenant_id) bills.set(`${ym}|${bill.tenant_id}`, bill);
  }
  const lastYm = shiftYm(currentYm(), 12);
  const seen = new Set(), periods = [];
  for (const lease of db.prepare("SELECT * FROM leases WHERE room_id=? AND status<>'cancelled' ORDER BY start_date DESC, id DESC").all(room.id)) {
    const tenant_name = getRow('tenants', lease.tenant_id)?.name || '';
    for (let ym = lease.start_date.slice(0, 7); ym <= lastYm; ym = shiftYm(ym, 1)) {
      const key = `${ym}|${lease.tenant_id}`;
      if (seen.has(key) || !leaseBillsMonth(lease, ym)) continue;
      seen.add(key);
      const bill = bills.get(key);
      const skipped = bill ? bill.skipped : skippedOf(lease).has(ym);
      const due = bill ? bill.due_amount : skipped ? 0 : round2(Number(lease.monthly_rent) + (lease.water_mode === 'fixed' ? Number(lease.water_fee) || 0 : 0));
      const paid = bill ? Number(bill.paid_amount) : 0;
      periods.push({ key, ym, tenant_id: lease.tenant_id, tenant_name, ...leasePeriod(lease, ym), due, paid, unpaid: bill ? bill.unpaid_amount : due, electricity_fee: bill?.electricity_fee ?? null,
        // 有收款（或已記成減免）而且沒有欠款，才算這一期處理完了。
        skipped, settled: !skipped && Boolean(bill) && bill.unpaid_amount <= 0 && (paid > 0 || Number(bill.adjustment) < 0) });
    }
  }
  periods.sort((a, b) => (a.period_start < b.period_start ? -1 : a.period_start > b.period_start ? 1 : 0));
  const lease = getActiveLease(room.id) || getLatestLease(room.id);
  const own = lease ? periods.filter(x => x.tenant_id === lease.tenant_id) : [];
  const createdOn = String(lease?.created_at || '').slice(0, 10);
  const entered = own.filter(x => x.period_start <= createdOn).pop() || own[0];
  const firstPaid = own.find(x => x.paid > 0);
  // 使用者指定過「從哪一期開始算」就照那一期。
  const chosen = lease ? countedFrom(tenantLeases(room.id, lease.tenant_id)) : '';
  const from = chosen || (firstPaid && firstPaid.ym < entered.ym ? firstPaid : entered)?.ym;
  const next = own.find(x => x.ym >= from && !x.settled && !x.skipped) || own[own.length - 1];
  return { room_id: room.id, room_name: room.name, property_name: room.property_name, tenant_id: lease?.tenant_id ?? null, suggested: next?.key ?? null, periods };
}
app.get('/api/rent-periods', (req, res) => res.json(rentPeriods(roomOr404(req.query.room_id))));

// 寫入一筆抄表紀錄（電表＋水表）。沒傳的欄位保留原值；沒有上期度數時自動帶入
// 「上一期抄表」或「租約起始度數」，所以抄表時只要輸入本期度數。
const READING_FIELDS = ['prev_reading', 'curr_reading', 'rate', 'water_prev_reading', 'water_curr_reading', 'water_rate', 'reading_date'];
function writeReading(room, ym, patch = {}) {
  touchRoom(room.id);
  if (!validYm(ym)) bad('年月格式錯誤');
  const prop = getRow('properties', room.property_id);
  const existing = db.prepare('SELECT * FROM electricity_readings WHERE room_id=? AND ym=?').get(room.id, ym) || null;
  const isBlank = value => value === '' || value === null;
  // 電表與水表的規則相同，差別只有欄位前綴（prev_reading／water_prev_reading）與名稱。
  const readMeter = (prefix, label, rateLabel, defaultRate) => {
    const [prevKey, currKey, rateKey] = ['prev_reading', 'curr_reading', 'rate'].map(key => prefix + key);
    const pick = (key, name) => (patch[key] === undefined ? existing?.[key] ?? null : isBlank(patch[key]) ? null : nonNegative(patch[key], name));
    let prev = pick(prevKey, `上期${label}度數`);
    const curr = pick(currKey, `本期${label}度數`);
    if (prev === null && curr !== null && patch[prevKey] === undefined) prev = resolvePrevReading(room.id, ym, prefix ? 'water' : 'electricity').value;
    if (prev !== null && curr !== null && curr < prev) bad(`${room.name}：本期${label}度數 ${curr} 小於上期度數 ${prev}，請確認（若換過${label}，請一併修改上期度數）`);
    const rate = patch[rateKey] === undefined || isBlank(patch[rateKey]) ? existing?.[rateKey] ?? defaultRate : nonNegative(patch[rateKey], rateLabel);
    return { prev, curr, rate, ...meterCharge(prev, curr, rate), changed: curr !== null && curr !== (existing?.[currKey] ?? null), cleared: curr === null && (existing?.[currKey] ?? null) !== null };
  };
  const power = readMeter('', '電表', '電費單價', prop.electricity_rate ?? 5);
  // 台電帳單的度數不可以進計費用的抄表資料；以前已經收過電費的那幾期仍可更正。
  if (Number(room.own_power) === 1 && power.changed && (existing?.curr_reading ?? null) === null) bad(`${room.name} 是台電帳單，度數請記在「台電帳單度數」，不會列入收支`);
  const water = readMeter('water_', '水表', '水費單價', prop.water_rate ?? 0);

  let readingDate = existing?.reading_date || '';
  if (patch.reading_date) {
    if (!validDate(patch.reading_date)) bad('抄表日期格式無效');
    readingDate = patch.reading_date;
  } else if (power.changed || water.changed) readingDate = today();
  const values = {
    prev_reading: power.prev, curr_reading: power.curr, usage: power.usage, rate: power.rate, fee: power.fee,
    water_prev_reading: water.prev, water_curr_reading: water.curr, water_usage: water.usage, water_fee: water.fee,
    // 還沒有水表度數時不要把單價寫死，之後才輸入水表時用當時的房源單價。
    water_rate: water.prev === null && water.curr === null ? null : water.rate,
    source: text(patch.source, existing?.source || 'manual'), reading_date: readingDate, note: text(patch.reading_note, existing?.note || ''),
    force_in_billing: patch.force_in_billing === undefined ? Number(existing?.force_in_billing) || 0 : (patch.force_in_billing ? 1 : 0),
  };
  if (existing) updateRow('electricity_readings', existing.id, values);
  else insertRow('electricity_readings', { property_id: room.property_id, room_id: room.id, room_number: room.name, ym, billing_ym: ym, period_start_ym: shiftYm(ym, -2), period_end_ym: shiftYm(ym, -1), ...values });

  // 更正了這一期的度數時，下一期的「上期度數」若原本是接這一期的，就跟著更新；清空時改接更早的度數。
  const next = db.prepare('SELECT * FROM electricity_readings WHERE room_id=? AND ym>? ORDER BY ym LIMIT 1').get(room.id, ym);
  const follow = (prefix, meter, defaultRate) => {
    const [nextPrev, nextCurr] = [next[`${prefix}prev_reading`], next[`${prefix}curr_reading`]];
    const linked = nextPrev === null || Number(nextPrev) === Number(existing?.[`${prefix}curr_reading`] ?? NaN);
    // 下一期還沒抄水表時不動它：多半是沒有水表的房間。
    const from = meter.cleared ? resolvePrevReading(room.id, next.ym, prefix ? 'water' : 'electricity').value : meter.curr;
    const usable = nextCurr === null ? !prefix : from === null || nextCurr >= from;
    if (!(meter.changed || meter.cleared) || !linked || !usable) return {};
    const { usage, fee } = meterCharge(from, nextCurr, next[`${prefix}rate`] ?? defaultRate);
    return { [`${prefix}prev_reading`]: from, [`${prefix}usage`]: usage, [`${prefix}fee`]: fee };
  };
  const nextChanges = next ? { ...follow('', power, 5), ...follow('water_', water, 0) } : {};
  if (Object.keys(nextChanges).length) {
    updateRow('electricity_readings', next.id, nextChanges);
    recomputeBilling(room.id, next.ym);
  }
  return recomputeBilling(room.id, ym, { meter: true });
}

// ---------------------------------------------------------------------------
// 電費 XLSX 匯入：同一個檔案每一期一張工作表，自動挑還沒匯入的那一張。先預覽、再確認。
// ---------------------------------------------------------------------------
const normalizeImportHeader = value => String(value ?? '').trim().toLowerCase().replace(/[\s_\-\/\\]/g, '');
// 可辨識的欄位標題（都是 normalizeImportHeader 處理過的寫法：小寫、沒有空白與底線）。
const IMPORT_HEADERS = {
  room_number: ['房號', '房間號碼', '房間', '室號', 'room', 'roomnumber', 'roomno'],
  previous_reading: ['上期度數', '上期讀數', '上月度數', '前期度數', '前次讀數', 'previousreading', 'prevreading'],
  current_reading: ['本期度數', '本期讀數', '本月度數', '目前度數', '本次讀數', 'currentreading', 'currreading'],
  usage: ['使用度數', '使用量', '用電度數', '用電量', 'usage', 'usagekwh', 'kwh'],
  amount: ['電費', '金額', '應收金額', 'amount', 'fee', 'electricityfee'],
  note: ['備註', '註記', '說明', 'note', 'remark', 'remarks'],
};
const normalizeRoomNumber = value => String(value ?? '').trim().replace(/\.0+$/, '').replace(/\s+/g, '');
const parseImportNumber = value => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(String(value).replace(/[,$，\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const importStatusLabels = {
  valid: '可匯入', duplicate_update: '重複資料將更新', room_not_found: '房號不存在',
  current_less: '本期小於上期', amount_mismatch: '金額不一致', usage_mismatch: '使用度數不一致', missing_required: '缺少必要欄位',
};

// 從工作表標題或名稱讀出抄表期間與收款月份，例如「115年1-2月（3月繳納電費）」。民國與西元都可以。
const normalizePeriodText = value => String(value ?? '').replace(/[０-９]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0)).replace(/[－—–﹣]/g, '-').replace(/[　]/g, ' ');
const westernYear = value => (Number(value) >= 1911 ? Number(value) : Number(value) + 1911);
const yearMonth = (year, month) => (Number(month) >= 1 && Number(month) <= 12 ? `${Number(year)}-${String(Number(month)).padStart(2, '0')}` : null);
function parseReadingPeriod(value) {
  const match = normalizePeriodText(value).match(/(?:民國\s*)?((?:19|20)\d{2}|\d{2,3})\s*年?\s*([0-9]{1,2})\s*(?:月)?\s*[-~至]\s*([0-9]{1,2})\s*月?/i);
  if (!match) return null;
  const year = westernYear(match[1]);
  const periodStartYm = yearMonth(year, match[2]);
  const periodEndYm = yearMonth(Number(match[3]) < Number(match[2]) ? year + 1 : year, match[3]);
  return periodStartYm && periodEndYm ? { rocYear: year - 1911, periodStartYm, periodEndYm } : null;
}
function parseBillingYm(value, period) {
  const source = normalizePeriodText(value);
  const explicit = source.match(/(?:收款|繳費|繳納|入帳)\s*(?:月份|年月)?\s*[:：]?\s*((?:19|20)\d{2})[-\/]([0-9]{1,2})/i);
  const full = source.match(/(?:民國\s*)?((?:19|20)\d{2}|\d{2,3})\s*年?\s*([0-9]{1,2})\s*月\s*(?:繳納|收款|收費|入帳|應收)/i);
  const monthOnly = source.match(/([0-9]{1,2})\s*月\s*(?:繳納|收款|收費|入帳|應收)/i);
  const [endYear, endMonth] = period.periodEndYm.split('-').map(Number);
  return (explicit && yearMonth(explicit[1], explicit[2]))
    || (full && yearMonth(westernYear(full[1]), full[2]))
    || (monthOnly && yearMonth(Number(monthOnly[1]) <= endMonth ? endYear + 1 : endYear, monthOnly[1]))
    || period.billingYm || shiftYm(period.periodEndYm, 1);
}
// 工作表沒寫期間時，改用畫面上手動選的期間與收款月份。
function manualPeriod(body) {
  const [periodStartYm, periodEndYm, billingYm] = [body.period_start_ym, body.period_end_ym, body.billing_ym].map(value => text(value));
  if (![periodStartYm, periodEndYm, billingYm].every(validYm) || periodEndYm < periodStartYm) return null;
  return { rocYear: Number(periodStartYm.slice(0, 4)) - 1911, periodStartYm, periodEndYm, billingYm };
}
const importHeaderIndex = sheetRows => sheetRows.findIndex(row => Array.isArray(row) && row.some(cell => IMPORT_HEADERS.room_number.includes(normalizeImportHeader(cell))));
function parseSheetMetadata(sheetName, sheetRows, headerIndex, fallback) {
  const titleRows = sheetRows.slice(0, headerIndex >= 0 ? headerIndex : 8);
  const title = titleRows.flat().map(value => String(value ?? '').trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
  const sheetTitle = (title || sheetName || '').slice(0, 500);
  const written = parseReadingPeriod(sheetTitle) || parseReadingPeriod(sheetName);
  const period = written || fallback;
  if (!period) return { sheetName, sheetTitle, recognized: false, reason: '找不到民國年與抄表月份區間' };
  return { sheetName, sheetTitle, recognized: headerIndex >= 0, reason: headerIndex >= 0 ? '' : '找不到房號欄位標題', ...period, billingYm: parseBillingYm(sheetTitle, period), manualPeriod: !written };
}
function parseSheetRows(sheetRows, headerIndex, sheet, property, rate, roomMap, forceInBilling) {
  const header = sheetRows[headerIndex].map(normalizeImportHeader);
  const columns = Object.fromEntries(Object.entries(IMPORT_HEADERS).map(([key, aliases]) => [key, header.findIndex(value => aliases.includes(value))]));
  const rows = [];
  for (let index = headerIndex + 1; index < sheetRows.length; index += 1) {
    const cells = sheetRows[index];
    if (!cells || cells.every(cell => String(cell ?? '').trim() === '')) continue;
    const cell = key => (columns[key] >= 0 ? cells[columns[key]] : '');
    const roomNumber = normalizeRoomNumber(cell('room_number'));
    const [previousReading, currentReading, sourceUsage, sourceAmount] = ['previous_reading', 'current_reading', 'usage', 'amount'].map(key => parseImportNumber(cell(key)));
    const room = roomNumber ? roomMap.get(roomNumber) : null;
    const { usage: usageKwh } = meterCharge(previousReading, currentReading, rate);
    const computedAmount = usageKwh === null ? null : round2(usageKwh * rate);
    const differs = (source, computed) => source !== null && computed !== null && Math.abs(source - computed) > 0.001;
    const missing = !roomNumber || usageKwh === null;
    const backwards = usageKwh !== null && usageKwh < 0;
    const usageMismatch = differs(sourceUsage, usageKwh);
    const amountMismatch = differs(sourceAmount, computedAmount);
    const duplicate = Boolean(room && countRows('electricity_readings WHERE room_id=? AND ym=?', room.id, sheet.billingYm));
    const errors = [
      missing && '房號、上期度數、本期度數為必填', roomNumber && !room && '房號不存在於此房源', backwards && '本期度數小於上期度數',
      usageMismatch && `XLSX 使用度數 ${sourceUsage} 與系統 ${usageKwh} 不同`, amountMismatch && `XLSX 金額 ${sourceAmount} 與系統 ${computedAmount} 不同`,
    ].filter(Boolean);
    const status = missing ? 'missing_required' : !room ? 'room_not_found' : backwards ? 'current_less'
      : amountMismatch ? 'amount_mismatch' : usageMismatch ? 'usage_mismatch' : duplicate ? 'duplicate_update' : 'valid';
    rows.push({
      rowNumber: index + 1, sheetName: sheet.sheetName, sheetTitle: sheet.sheetTitle, roomNumber, roomId: room?.id ?? null,
      roomMatched: Boolean(room), propertyId: property.id, propertyName: property.name,
      previousReading, currentReading, usageKwh, sourceUsage, unitPrice: rate, computedAmount, sourceAmount,
      diff: sourceAmount === null || computedAmount === null ? null : round2(sourceAmount - computedAmount),
      note: text(cell('note')), status, statusLabel: importStatusLabels[status], errors, importable: !missing && Boolean(room) && !backwards, duplicate,
      billingYm: sheet.billingYm, periodStartYm: sheet.periodStartYm, periodEndYm: sheet.periodEndYm,
      forceInBilling: Boolean(forceInBilling), chargeElectricity: isOddMonth(sheet.billingYm) || Boolean(forceInBilling),
    });
  }
  return rows;
}

const importBatchOr404 = id => db.prepare('SELECT ib.*, p.name AS property_name FROM electricity_import_batches ib JOIN properties p ON p.id=ib.property_id WHERE ib.id=?').get(id) || notFound('找不到電費匯入批次');
// 預覽時解析好的每一列存在批次裡；errorMessage 有給時，資料損毀就中止。
function importBatchRows(batch, errorMessage = '') {
  try { return JSON.parse(batch.preview_json || '[]'); } catch (_) { return errorMessage ? bad(errorMessage) : []; }
}
const importBatchPeriod = batch => ({
  periodStartYm: text(batch.reading_period_start, yearMonth(batch.period_start_year, batch.period_start_month)),
  periodEndYm: text(batch.reading_period_end, yearMonth(batch.period_end_year, batch.period_end_month)),
  billingYm: text(batch.billing_year_month, yearMonth(batch.billing_year, batch.billing_month)),
});
// 這張工作表（同房源、同名稱、同期間）之前匯入過的那一批。
function findImportedBatch(propertyId, sheetName, period, excludeId = 0) {
  return db.prepare("SELECT * FROM electricity_import_batches WHERE property_id=? AND status='committed' AND id<>? ORDER BY id DESC").all(propertyId, excludeId).find(batch => {
    const saved = importBatchPeriod(batch);
    return text(batch.sheet_name) === text(sheetName) && ['periodStartYm', 'periodEndYm', 'billingYm'].every(key => saved[key] === period[key]);
  }) || null;
}
function importSummary(rows, duplicateSheet = false) {
  const valid = rows.filter(row => row.importable);
  const invalidRows = rows.length - valid.length;
  const updateRows = valid.filter(row => row.duplicate).length;
  return {
    totalRows: rows.length, validRows: valid.length, invalidRows, warningCount: rows.filter(row => ['amount_mismatch', 'usage_mismatch'].includes(row.status)).length,
    errorCount: invalidRows, updateRows, insertRows: valid.length - updateRows, importedRows: 0, updatedRows: 0, skippedRows: invalidRows, duplicateSheet,
  };
}
const importSheetSummary = (sheet, selected = null) => ({
  sheetName: sheet.sheetName, sheetTitle: sheet.sheetTitle, recognized: sheet.recognized, reason: sheet.reason || '',
  rocYear: sheet.rocYear ?? null, periodStartYm: sheet.periodStartYm || null, periodEndYm: sheet.periodEndYm || null, billingYm: sheet.billingYm || null,
  rowCount: sheet.totalRows, validRows: sheet.validRows, invalidRows: sheet.invalidRows, warningCount: sheet.warningCount, errorCount: sheet.errorCount,
  alreadyImported: Boolean(sheet.imported), lastImportedBatchId: sheet.imported?.id || null,
  status: !sheet.recognized ? 'unrecognized' : sheet.imported ? 'imported' : sheet === selected ? 'recommended' : 'available',
});
// 建立「預覽中」的匯入批次，並回傳預覽畫面需要的資料。
function createImportPreview(property, sheet, rows, sheets, { rate, forceInBilling, filename, fileHash, mode, reimportOf = null }) {
  const counts = importSummary(rows, Boolean(sheet.imported));
  const [startYear, startMonth] = sheet.periodStartYm.split('-').map(Number);
  const [endYear, endMonth] = sheet.periodEndYm.split('-').map(Number);
  const [billingYear, billingMonth] = sheet.billingYm.split('-').map(Number);
  const period = { periodStartYm: sheet.periodStartYm, periodEndYm: sheet.periodEndYm, billingYm: sheet.billingYm };
  const batchId = insertRow('electricity_import_batches', {
    property_id: property.id, period_start_year: startYear, period_start_month: startMonth, period_end_year: endYear, period_end_month: endMonth, billing_year: billingYear, billing_month: billingMonth,
    reading_period_start: sheet.periodStartYm, reading_period_end: sheet.periodEndYm, billing_year_month: sheet.billingYm, roc_year: sheet.rocYear,
    unit_price: rate, force_in_billing: forceInBilling, filename, source_file_name: filename, source_file_hash: fileHash, sheet_name: sheet.sheetName, sheet_title: sheet.sheetTitle,
    total_rows: rows.length, row_count: rows.length, valid_rows: counts.validRows, invalid_rows: counts.invalidRows, skipped_rows: counts.invalidRows, imported_rows: 0, updated_rows: 0, imported_count: 0,
    warning_count: counts.warningCount, error_count: counts.errorCount, status: 'preview', preview_json: JSON.stringify(rows), selected_mode: mode, reimport_of_id: reimportOf, updated_at: now(),
  });
  const { imported } = sheet;
  return {
    batchId, filename, sourceFileHash: fileHash, property, mode, ...period, unitPrice: rate, forceInBilling: Boolean(forceInBilling), rows,
    selectedSheet: { sheetName: sheet.sheetName, sheetTitle: sheet.sheetTitle, ...period, rocYear: sheet.rocYear, alreadyImported: Boolean(imported), lastImportedBatchId: imported?.id || null },
    sheets, duplicate: imported ? { id: imported.id, sheetName: imported.sheet_name, billingYm: importBatchPeriod(imported).billingYm, committedAt: imported.committed_at, importedRows: imported.imported_rows || imported.imported_count || 0 } : null,
    noNewSheet: false, needsManualSheet: false, summary: counts,
  };
}

app.post('/api/electricity/import/preview', (req, res) => {
  const body = req.body || {};
  const property = propertyOr404(body.property_id);
  const rate = nonNegative(body.unit_price, '電費單價', property.electricity_rate);
  const forceInBilling = body.force_in_billing ? 1 : 0;
  const mode = ['latest', 'manual'].includes(body.mode) ? body.mode : 'latest_unimported';
  const filename = text(body.filename, 'electricity.xlsx');
  if (!text(body.file_base64)) bad('請先選擇 XLSX 檔案');
  const file = Buffer.from(text(body.file_base64), 'base64');
  const fileHash = crypto.createHash('sha256').update(file).digest('hex');
  const xlsx = platform.xlsx();
  let workbook;
  try { workbook = xlsx.read(file, { type: 'buffer', cellDates: false, raw: true }); }
  catch (error) { bad(`XLSX 檔案無法讀取：${error.message}`); }
  if (!workbook.SheetNames?.length) bad('XLSX 沒有工作表');
  const roomMap = new Map(db.prepare('SELECT * FROM rooms WHERE property_id=? ORDER BY name').all(property.id).map(room => [normalizeRoomNumber(room.name), room]));
  const sheets = workbook.SheetNames.map(sheetName => {
    const sheetRows = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '', raw: true });
    const headerIndex = importHeaderIndex(sheetRows);
    const sheet = parseSheetMetadata(sheetName, sheetRows, headerIndex, manualPeriod(body));
    const rows = sheet.recognized ? parseSheetRows(sheetRows, headerIndex, sheet, property, rate, roomMap, forceInBilling) : [];
    return { ...sheet, rows, ...importSummary(rows), imported: sheet.recognized ? findImportedBatch(property.id, sheetName, sheet) : null };
  });
  const recognized = sheets.filter(sheet => sheet.recognized);
  if (!recognized.length) bad('沒有可解析的工作表：請確認工作表名稱包含民國年月份區間，且有房號欄位', { sheets: sheets.map(sheet => importSheetSummary(sheet)) });
  let selected;
  if (mode === 'manual') {
    const sheetName = text(body.sheet_name);
    selected = recognized.find(sheet => sheet.sheetName === sheetName);
    if (sheetName && !selected) bad('指定的工作表無法解析', { sheetName, sheets: recognized.map(sheet => importSheetSummary(sheet)) });
  } else {
    // 自己有寫期間的工作表優先，再比誰的期間最新。
    const newestFirst = (a, b) => ['periodEndYm', 'periodStartYm', 'sheetName'].reduce((order, key) => order || b[key].localeCompare(a[key]), a.manualPeriod - b.manualPeriod);
    selected = recognized.filter(sheet => mode === 'latest' || !sheet.imported).sort(newestFirst)[0];
  }
  const summaries = sheets.map(sheet => importSheetSummary(sheet, selected));
  // 沒有選到工作表：手動模式要請使用者挑一張；自動模式代表每一張都匯入過了。
  if (!selected) return res.json({ batchId: null, filename, sourceFileHash: fileHash, property, mode, sheets: summaries, selectedSheet: null, needsManualSheet: mode === 'manual', noNewSheet: mode !== 'manual', summary: importSummary([]) });
  res.json(createImportPreview(property, selected, selected.rows, summaries, { rate, forceInBilling, filename, fileHash, mode }));
});
app.get('/api/electricity/import/batches', (req, res) => {
  const batches = listRows('SELECT ib.*, p.name AS property_name FROM electricity_import_batches ib JOIN properties p ON p.id=ib.property_id',
    [['ib.property_id=?', req.query.property_id], ['ib.status=?', req.query.status]], 'ib.id DESC');
  res.json(batches.map(batch => ({ ...batch, source_file_name: batch.source_file_name || batch.filename, ...importBatchPeriod(batch), preview_json: undefined })));
});
app.get('/api/electricity/import/batches/:id', (req, res) => {
  const batch = importBatchOr404(req.params.id);
  const period = importBatchPeriod(batch);
  const duplicate = findImportedBatch(batch.property_id, batch.sheet_name, period, batch.id);
  res.json({ batch: { ...batch, preview_json: undefined, ...period }, rows: importBatchRows(batch), duplicate: duplicate ? { id: duplicate.id, committedAt: duplicate.committed_at } : null });
});
app.post('/api/electricity/import/batches/:id/reimport-preview', (req, res) => {
  const previous = importBatchOr404(req.params.id);
  const rows = importBatchRows(previous, '匯入批次預覽資料損毀，無法重新匯入');
  if (!rows.length) bad('此匯入批次沒有可重新預覽的資料');
  const period = importBatchPeriod(previous);
  const sheetName = text(previous.sheet_name, rows[0].sheetName || '');
  const sheet = { sheetName, sheetTitle: previous.sheet_title || rows[0].sheetTitle || '', recognized: true, rocYear: previous.roc_year, ...period, ...importSummary(rows),
    imported: findImportedBatch(previous.property_id, sheetName, period) };
  res.json(createImportPreview(propertyOr404(previous.property_id), sheet, rows, [importSheetSummary(sheet, sheet)], {
    rate: previous.unit_price, forceInBilling: previous.force_in_billing, filename: previous.source_file_name || previous.filename, fileHash: previous.source_file_hash || '', mode: 'manual', reimportOf: previous.id }));
});
app.post('/api/electricity/import/commit', (req, res) => {
  const batch = importBatchOr404(req.body.batch_id);
  const summary = { totalRows: batch.total_rows, validRows: batch.valid_rows, invalidRows: batch.invalid_rows };
  if (batch.status === 'committed') return res.json({ alreadyCommitted: true, batch, summary: { ...summary, importedRows: batch.imported_rows, updatedRows: batch.updated_rows, skippedRows: batch.skipped_rows } });
  if (batch.status === 'cancelled') conflict('此預覽批次已取消，請重新產生預覽');
  const duplicateAction = text(req.body.duplicate_action, 'skip').toLowerCase();
  if (!['skip', 'overwrite', 'cancel', 'prompt'].includes(duplicateAction)) bad('重複匯入處理方式無效');
  const period = importBatchPeriod(batch);
  const duplicate = findImportedBatch(batch.property_id, batch.sheet_name, period, batch.id);
  if (duplicateAction === 'prompt' && duplicate) conflict('此工作表已匯入過。請選擇略過、重新匯入覆蓋或取消。', { duplicateBatchId: duplicate.id });
  if (duplicateAction === 'cancel') {
    updateRow('electricity_import_batches', batch.id, { status: 'cancelled' });
    return res.json({ cancelled: true, batch: importBatchOr404(batch.id), summary: { ...summary, importedRows: 0, updatedRows: 0, skippedRows: batch.total_rows } });
  }
  const rows = importBatchRows(batch, '匯入預覽資料損毀，無法確認匯入');
  const result = transaction(() => {
    let importedRows = 0, updatedRows = 0, skippedRows = 0;
    for (const row of rows) {
      const room = row.importable && row.roomId ? db.prepare('SELECT * FROM rooms WHERE id=? AND property_id=?').get(row.roomId, batch.property_id) : null;
      const previous = room && db.prepare('SELECT id FROM electricity_readings WHERE room_id=? AND ym=?').get(room.id, period.billingYm);
      if (!room || (duplicateAction === 'skip' && previous)) { skippedRows += 1; continue; }
      const values = {
        property_id: batch.property_id, room_number: room.name, period_start_ym: period.periodStartYm, period_end_ym: period.periodEndYm, billing_ym: period.billingYm,
        prev_reading: row.previousReading, curr_reading: row.currentReading, usage: row.usageKwh, rate: batch.unit_price, fee: row.computedAmount, note: row.note || '',
        force_in_billing: batch.force_in_billing ? 1 : 0, source: 'xlsx_import', import_batch_id: batch.id, source_file_name: batch.source_file_name || batch.filename || '',
        source_file_hash: batch.source_file_hash || '', source_sheet_name: batch.sheet_name || row.sheetName || '', source_sheet_title: batch.sheet_title || row.sheetTitle || '',
      };
      if (previous) { updateRow('electricity_readings', previous.id, values); updatedRows += 1; }
      else { insertRow('electricity_readings', { room_id: room.id, ym: period.billingYm, ...values }); importedRows += 1; }
      recomputeBilling(room.id, period.billingYm);
    }
    updateRow('electricity_import_batches', batch.id, { imported_rows: importedRows, updated_rows: updatedRows, imported_count: importedRows, skipped_rows: skippedRows, status: 'committed', committed_at: now() });
    return { importedRows, updatedRows, skippedRows };
  });
  res.json({ alreadyCommitted: false, batch: importBatchOr404(batch.id), duplicateAction, duplicateBatchId: duplicate?.id || null, summary: { ...summary, ...result } });
});

app.get('/api/electricity', (req, res) => {
  const suggested = suggestedBillingYm();
  const ym = req.query.ym || suggested;
  if (!validYm(ym)) bad('年月格式錯誤');
  const columns = ['id', 'ym', 'period_start_ym', 'period_end_ym', 'billing_ym', 'room_number', 'prev_reading', 'curr_reading', 'usage', 'rate', 'fee', 'source', 'import_batch_id',
    'source_file_name', 'source_file_hash', 'source_sheet_name', 'source_sheet_title', 'force_in_billing', 'note', 'reading_date'].map(column => `e.${column}`).join(',');
  const propertyId = req.query.property_id;
  const all = db.prepare(`SELECT r.id AS room_id,r.name AS room_name,r.own_power,p.id AS property_id,p.name AS property_name,p.electricity_rate,${columns}
    FROM rooms r JOIN properties p ON p.id=r.property_id LEFT JOIN electricity_readings e ON e.room_id=r.id AND e.ym=? ${propertyId ? 'WHERE p.id=?' : ''} ORDER BY p.name,r.name`)
    .all(ym, ...(propertyId ? [propertyId] : []));
  const rows = all.filter(row => !meterSkipped(row, row)).map(row => {
      const previous = prevInfo(row.room_id, ym, row.prev_reading);
      return { ...row, prev_reading: previous.value, prev_source: previous.source, prev_auto: previous.auto, prev_stale_initial: previous.stale_initial, rate: row.rate ?? row.electricity_rate, charge_electricity: isOddMonth(ym) || Boolean(row.force_in_billing) };
    });
  // 可以選的期別：近三年的收費月（奇數月），加上其他月份裡真的有度數的（填錯月份的才找得到、清得掉）。
  const from = shiftYm(suggested, -36);
  const used = db.prepare('SELECT DISTINCT ym FROM electricity_readings WHERE ym>=? AND curr_reading IS NOT NULL').all(from).map(row => row.ym);
  const periods = [...new Set([...Array.from({ length: 20 }, (_, i) => shiftYm(suggested, 2 - i * 2)), ...used, ym])].sort().reverse();
  res.json({ ym, suggested_ym: suggested, periods, odd_month: isOddMonth(ym), rows, own_power_rooms: ownPowerRooms(all.filter(row => Number(row.own_power) === 1)) });
});
app.post('/api/electricity-readings', (req, res) => {
  const { room_id, ym, ...patch } = req.body;
  const room = roomOr404(room_id);
  res.status(201).json(transaction(() => writeReading(room, text(ym), { ...patch, reading_note: patch.note })));
});

const paymentOr404 = id => rowOr404('payment_records', id, '找不到收款紀錄');
const PAYMENT_SELECT = `SELECT pr.*, p.name AS property_name, r.name AS room_name, t.name AS tenant_name, b.due_amount, b.payment_status
  FROM payment_records pr ${joinPlace('pr')} LEFT JOIN tenants t ON t.id=pr.tenant_id LEFT JOIN monthly_billings b ON b.id=pr.billing_id`;
app.get('/api/payments', (req, res) => res.json(listRows(PAYMENT_SELECT, [
  ['pr.year_month=?', req.query.ym || req.query.year_month], ['pr.room_id=?', req.query.room_id], ['pr.property_id=?', req.query.property_id],
], 'pr.payment_date DESC, pr.id DESC')));
app.get('/api/payments/:id', (req, res) => res.json(db.prepare(`${PAYMENT_SELECT} WHERE pr.id=?`).get(req.params.id) || notFound('找不到收款紀錄')));

function paymentValues(body, existing = null) {
  const amount = nonNegative(body.amount, '實繳金額', existing?.amount ?? 0);
  const payment_date = text(body.payment_date, existing?.payment_date ?? today());
  if (!validDate(payment_date)) bad('收款日期格式無效');
  const method = text(body.method, existing?.method ?? 'cash');
  if (!PAYMENT_METHODS.includes(method)) bad('收款方式無效');
  return { amount, payment_date, method, note: text(body.note, existing?.note) };
}
function createPayment(body) {
  const room = roomOr404(body.room_id);
  const ym = text(body.year_month || body.ym);
  if (!validYm(ym)) bad('年月格式錯誤');
  const values = paymentValues(body);
  const lease = getActiveLease(room.id) || getLatestLease(room.id);
  const bills = recomputeMonth(room.id, ym);
  const byTenant = tenantId => (tenantId ? bills.find(row => row.tenant_id === Number(tenantId)) : null);
  const billing = (body.billing_id && bills.find(row => row.id === Number(body.billing_id))) || byTenant(body.tenant_id) || byTenant(lease?.tenant_id) || bills[0];
  const tenant_id = body.tenant_id ?? billing.tenant_id ?? lease?.tenant_id ?? null;
  // 空房月份收到的錢（例如搬走後才補繳）：帳單記成付款人的，之後新房客住進來才不會混在一起。
  if (!billing.tenant_id && !billing.occupied && tenant_id) updateRow('monthly_billings', billing.id, { tenant_id });
  const id = insertRow('payment_records', { year_month: ym, property_id: room.property_id, room_id: room.id, tenant_id, billing_id: billing.id, ...values });
  touchRoom(room.id);
  // waive_rest：不足的部分是答應減免的，這個月就算繳清。
  return { payment: getRow('payment_records', id), billing: body.waive_rest ? waiveRest(billing) : recomputeBilling(room.id, ym, { billingId: billing.id }) };
}
app.post('/api/payments', (req, res) => res.status(201).json(transaction(() => createPayment(req.body))));

// 繳費核對：把房客這次繳的金額，對照這間房這一期的帳，算出剛好、少繳或溢繳。
// amount 沒給時只回傳目前的帳（讓畫面先顯示應繳金額）。這裡只計算，不會登記收款。
function paymentCheck(roomId, ym, amountInput, tenantId = null) {
  const room = roomOr404(roomId);
  if (!validYm(ym)) bad('年月格式錯誤');
  const bills = recomputeMonth(room.id, ym);
  const billing = bills.find(row => row.tenant_id === Number(tenantId)) || bills[0];
  const tenantName = row => (row.tenant_id ? getRow('tenants', row.tenant_id)?.name : '') || room.tenant_name || '';
  const due = round2(billing.due_amount), paid = round2(billing.paid_amount), unpaid = round2(billing.unpaid_amount);
  const hasAmount = !(amountInput === undefined || amountInput === null || amountInput === '');
  const amount = hasAmount ? round2(nonNegative(amountInput, '繳費金額')) : null;
  const payments = db.prepare('SELECT id, amount, payment_date, method, note FROM payment_records WHERE billing_id=? ORDER BY payment_date, id').all(billing.id);
  const otherUnpaid = db.prepare('SELECT id AS billing_id, ym, due_amount, paid_amount, unpaid_amount FROM monthly_billings WHERE room_id=? AND ym<>? AND unpaid_amount>0 AND (tenant_id=? OR tenant_id IS NULL) ORDER BY ym').all(room.id, ym, billing.tenant_id ?? null);
  const odd = isOddMonth(ym);
  const result = {
    room_id: room.id, room_name: room.name, property_id: room.property_id, property_name: room.property_name,
    ym, occupied: Boolean(billing.occupied), tenant_name: tenantName(billing), adjustment: round2(billing.adjustment),
    period_start: billing.period_start, period_end: billing.period_end,
    billing_id: billing.id, rent: round2(billing.rent), electricity_fee: billing.electricity_fee == null ? null : round2(billing.electricity_fee),
    water_fee: round2(billing.water_fee), charge_electricity: Boolean(Number(billing.charge_electricity)),
    usage: billing.usage, prev_reading: billing.prev_reading, curr_reading: billing.curr_reading,
    // 奇數月要收電費，但還沒抄表：應繳金額還不含電費，提醒使用者先抄表。
    meter_missing: Boolean(billing.occupied) && billing.meter_here && odd && billing.curr_reading == null,
    due_amount: due, paid_amount: paid, unpaid_amount: unpaid, overpaid_amount: round2(billing.overpaid_amount), payment_status: billing.payment_status,
    payments, other_unpaid: otherUnpaid, other_unpaid_total: round2(otherUnpaid.reduce((sum, row) => sum + Number(row.unpaid_amount), 0)),
    amount, verdict: 'none', difference: 0, shortage: 0, overpayment: 0, paid_after: paid, unpaid_after: unpaid, possible_duplicate: false, message: '',
  };
  if (amount === null) return result;
  const paidAfter = round2(paid + amount);
  const difference = round2(paidAfter - due);          // 正數＝溢繳，負數＝少繳
  result.paid_after = paidAfter;
  result.difference = difference;
  result.unpaid_after = Math.max(0, -difference);
  result.shortage = Math.max(0, -difference);
  result.overpayment = Math.max(0, difference);
  result.verdict = difference === 0 ? 'exact' : difference < 0 ? 'short' : 'over';
  result.possible_duplicate = payments.some(payment => round2(payment.amount) === amount);
  const fmt = value => `$${Math.round(value).toLocaleString('en-US')}`;
  if (billing.skipped) Object.assign(result, { verdict: 'exact', difference: 0, overpayment: 0, message: '這一期設定為跳過不計算，只會記下這筆收款' });
  else if (!billing.occupied && due === 0) result.message = `這個月這間房沒有應繳金額（空房或未起租），這筆 ${fmt(amount)} 全部算溢繳`;
  else if (result.verdict === 'exact') result.message = paid > 0 ? `加上之前已繳的 ${fmt(paid)}，剛好繳清` : '金額正確，剛好繳清';
  else if (result.verdict === 'short') result.message = `少繳 ${fmt(result.shortage)}（應繳 ${fmt(due)}${paid > 0 ? `，之前已繳 ${fmt(paid)}` : ''}）`;
  else if (unpaid === 0) result.message = `這一期已經繳清，這筆 ${fmt(amount)} 全部是溢繳`;
  else result.message = `溢繳 ${fmt(result.overpayment)}（這期只需再繳 ${fmt(unpaid)}）`;
  // 溢繳的錢剛好等於其他月份的欠款時，多半是一次繳了好幾個月。
  if (result.verdict === 'over' && otherUnpaid.length) {
    const exact = otherUnpaid.find(row => round2(row.unpaid_amount) === result.overpayment);
    if (exact) result.hint = `多出來的 ${fmt(result.overpayment)} 剛好等於 ${Number(exact.ym.slice(5))} 月的欠款，可能是一起繳了`;
    else if (result.other_unpaid_total === result.overpayment) result.hint = `多出來的 ${fmt(result.overpayment)} 剛好等於其他月份的欠款合計`;
  }
  return result;
}
// 選房號用的輕量清單（繳費核對等下拉選單用），不做任何計算。
app.get('/api/room-options', (req, res) => res.json(db.prepare(`SELECT r.id, r.name, r.property_id, p.name AS property_name, r.tenant_name, r.is_rented
  FROM rooms r JOIN properties p ON p.id=r.property_id ORDER BY p.name, r.name`).all()));
// 手動要求全部重算（設定頁的「重新計算全部資料」）；平常不需要，當作保險。
app.post('/api/admin/recompute', (req, res) => { dataEpoch += 1; res.json({ ok: true }); });
app.get('/api/payment-check', (req, res) => res.json(paymentCheck(req.query.room_id, text(req.query.ym) || currentYm(), req.query.amount, req.query.tenant_id)));
app.post('/api/billing/:id/payments', (req, res) => {
  const billing = rowOr404('monthly_billings', req.params.id, '找不到報帳紀錄');
  res.status(201).json(transaction(() => createPayment({ ...req.body, room_id: billing.room_id, year_month: billing.ym, billing_id: billing.id, tenant_id: billing.tenant_id ?? undefined })));
});
// 修改收款：金額、日期、方式，以及算在哪一期（year_month ＋ tenant_id）。
app.put('/api/payments/:id', (req, res) => {
  const payment = paymentOr404(req.params.id);
  res.json(transaction(() => {
    updateRow('payment_records', payment.id, paymentValues(req.body, payment));
    touchRoom(payment.room_id);
    const ym = text(req.body.year_month, payment.year_month), tenantId = Number(req.body.tenant_id ?? payment.tenant_id) || null;
    let billingId = payment.billing_id;
    if (ym !== payment.year_month || tenantId !== payment.tenant_id) {
      const target = recomputeMonth(payment.room_id, ym).find(row => row.tenant_id === tenantId) || bad('這位房客在那個月沒有租約，不能改到那一期');
      updateRow('payment_records', payment.id, { year_month: ym, tenant_id: tenantId, billing_id: target.id });
      // 改到別期之後，就不再是「簽約時收的第一個月租金」。
      db.prepare('UPDATE leases SET first_rent_payment_id=NULL WHERE first_rent_payment_id=?').run(payment.id);
      leaveBilling(payment);
      billingId = target.id;
    }
    return { payment: getRow('payment_records', payment.id), billing: recomputeBilling(payment.room_id, ym, { billingId }) };
  }));
});
// 收款離開一張帳單（刪除或改到別期）：最後一筆離開時，已繳金額要歸零（否則會沿用舊的合計，看起來還是已繳）。
function leaveBilling(payment) {
  if (payment.billing_id && !countRows('payment_records WHERE billing_id=?', payment.billing_id)) updateRow('monthly_billings', payment.billing_id, { paid_amount: 0 });
  return recomputeBilling(payment.room_id, payment.year_month, { billingId: payment.billing_id });
}
function removePayment(payment) {
  deleteRow('payment_records', payment.id);
  db.prepare('UPDATE leases SET first_rent_payment_id=NULL WHERE first_rent_payment_id=?').run(payment.id);
  touchRoom(payment.room_id);
  return leaveBilling(payment);
}
app.delete('/api/payments/:id', (req, res) => {
  const payment = paymentOr404(req.params.id);
  res.json({ ok: true, billing: transaction(() => removePayment(payment)) });
});

// Accounts / custom income and expenses.
const accountOr404 = id => rowOr404('monthly_account_items', id, '找不到收支項目');
function accountValues(body, existing = null) {
  // 有填日期就以日期為準，月份跟著日期走。
  const item_date = text(body.item_date, existing?.item_date ?? '');
  if (item_date && !validDate(item_date)) bad('日期格式無效');
  const year_month = body.item_date ? item_date.slice(0, 7) : text(body.year_month || body.ym, existing?.year_month);
  if (!validYm(year_month)) bad('年月格式錯誤');
  const type = text(body.type, existing?.type);
  if (!ACCOUNT_TYPES.includes(type)) bad('收支類型無效');
  const category = text(body.category, existing?.category ?? '其他');
  // 修改時保留原類別即可存檔；要換類別就必須是有效的類別。
  if (category !== existing?.category && !VALID_ACCOUNT_CATEGORIES.includes(category)) bad('收支類別無效');
  return { year_month, item_date: item_date.startsWith(year_month) ? item_date : '', type, category, amount: nonNegative(body.amount, '金額', existing?.amount ?? 0), note: text(body.note, existing?.note) };
}
app.get('/api/accounts', (req, res) => res.json(getAccountItems(req.query)));
app.get('/api/accounts/:id', (req, res) => res.json(accountOr404(req.params.id)));
app.post('/api/accounts', (req, res) => {
  const room = roomOr404(req.body.room_id);
  const values = accountValues(req.body);
  // 房客繳的租金、電費、水費就是「收款」：記到那個月的帳單。
  // 帳單本身已經是一筆收入，若再另記一筆，收入會重複、帳單也還是未繳。
  if (values.type === 'income' && values.amount > 0 && ['租金', '租金 + 電費', '電費', '水費'].includes(values.category)) {
    const bills = recomputeMonth(room.id, values.year_month);
    const bill = bills.find(row => row.tenant_id === Number(req.body.tenant_id)) || bills[0];
    const inBill = { 電費: Number(bill.electricity_fee) > 0, 水費: Number(bill.water_fee) > 0 }[values.category] ?? (bill.occupied || bill.due_amount > 0);
    if (inBill) return res.status(201).json({ recorded_as: 'payment', ...transaction(() => createPayment({ room_id: room.id, year_month: values.year_month, billing_id: bill.id, tenant_id: bill.tenant_id ?? undefined,
      amount: values.amount, payment_date: req.body.payment_date || values.item_date || undefined, method: req.body.method, note: values.note, waive_rest: Boolean(req.body.waive_rest) })) });
  }
  const tenant_id = optionalId(req.body.tenant_id);
  if (tenant_id) tenantOr404(tenant_id);
  const lease_id = optionalId(req.body.lease_id);
  if (lease_id && getRow('leases', lease_id)?.room_id !== room.id) bad('租約與房間不相符');
  res.status(201).json(accountOr404(insertRow('monthly_account_items', { ...values, property_id: room.property_id, room_id: room.id, tenant_id, lease_id, source_type: 'manual' })));
});
app.put('/api/accounts/:id', (req, res) => {
  const item = accountOr404(req.params.id);
  updateRow('monthly_account_items', item.id, accountValues(req.body, item));
  res.json(accountOr404(item.id));
});
app.delete('/api/accounts/:id', (req, res) => {
  deleteRow('monthly_account_items', accountOr404(req.params.id).id);
  res.json({ ok: true });
});

// 工務單
const ORDER_SELECT = `SELECT rr.*, r.name AS room_name, p.name AS property_name FROM repair_records rr ${joinPlace('rr')}`;
// 費用算在做完的那個月；還沒做完就先算在登記的日期。
const ORDER_DAY = "COALESCE(NULLIF(rr.completed_date,''), rr.date)";
// 以前「說明」和「備註」分開寫，讀出來時接成一個備註（跟標題一樣的說明不重複）；狀態以前是用中文存的。
const serializeOrder = ({ description, content, ...row }) => {
  const title = row.title || content || '', old = [description, content].map(value => text(value)).filter(value => value !== text(title));
  return { ...row, title, note: [...new Set([...old, text(row.note)])].filter(Boolean).join('\n'), is_billable: Boolean(row.is_billable),
    status: Object.keys(ORDER_STATUS).find(key => ORDER_STATUS[key] === row.status) || row.status };
};
const orderOr404 = id => serializeOrder(db.prepare(`${ORDER_SELECT} WHERE rr.id=?`).get(id) || notFound('找不到工務單'));
const clearOrderExpense = id => db.prepare("DELETE FROM monthly_account_items WHERE source_type='repair' AND source_id=?").run(id);
function orderValues(body, existing = null) {
  const date = text(body.date, existing?.date) || today(), type = text(body.type, existing?.type ?? 'repair'), status = text(body.status, existing?.status ?? 'pending');
  if (!validDate(date)) bad('日期格式無效');
  if (!Object.hasOwn(ORDER_TYPES, type)) bad('工務單類型無效');
  if (!Object.hasOwn(ORDER_STATUS, status)) bad('工務單狀態無效');
  // 完成日期：沒做完就沒有。沒指定時，剛改成做完的算今天，直接登記做完的算登記日期。
  const completed = status === 'completed' ? body.completed_date || existing?.completed_date || (existing && existing.status !== 'completed' ? today() : date) : null;
  if (completed && !validDate(completed)) bad('完成日期格式無效');
  return { type, date, status, completed_date: completed, title: text(body.title, existing?.title) || ORDER_TYPES[type], description: '', content: '',
    cost: nonNegative(body.cost, '費用', existing?.cost ?? 0), is_billable: Number(body.is_billable ?? existing?.is_billable ?? 1) ? 1 : 0, note: text(body.note, existing?.note) };
}
// 存檔後回傳最新內容，並同步支出項目與空房狀態。
function finishOrder(id) {
  const row = orderOr404(id);
  clearOrderExpense(row.id);
  if (row.is_billable) {
    const lease = getActiveLease(row.room_id) || getLatestLease(row.room_id);
    upsertAccountItem({ year_month: String(row.completed_date || row.date).slice(0, 7), property_id: row.property_id, room_id: row.room_id, tenant_id: row.tenant_id ?? lease?.tenant_id, lease_id: lease?.id, type: 'expense',
      category: { repair: '修繕', cleaning: '清潔費' }[row.type] || '其他', amount: Number(row.cost), note: row.title, source_type: 'repair', source_id: row.id });
  }
  syncRoomAfterOrder(row.room_id);
  return row;
}
// 工務單有變動後，沒有人住的房間依剩下的工作更新狀態：待修繕 → 待打掃 → 空房（交回自動判斷）。
function syncRoomAfterOrder(roomId) {
  // 有人住的房間狀態看租約；手動停用的房間不要因為做完一張單就變回空房。
  if (getActiveLease(roomId) || getRow('rooms', roomId)?.status_override === 'inactive') return;
  updateRow('rooms', roomId, { status_override: orderRoomStatus(roomId) || '' });
}
app.get('/api/work-orders', (req, res) => res.json(listRows(ORDER_SELECT, [
  ['rr.room_id=?', req.query.room_id], ['rr.property_id=?', req.query.property_id], ['rr.type=?', req.query.type], [`${ORDER_DAY} LIKE ?`, req.query.ym && `${req.query.ym}%`],
  ["(rr.status IN ('completed','已完成'))+1=?", { open: 1, completed: 2 }[req.query.status]],
], `${ORDER_DAY} DESC, rr.id DESC`).map(serializeOrder)));
app.get('/api/work-orders/:id', (req, res) => res.json(orderOr404(req.params.id)));
app.post('/api/work-orders', (req, res) => {
  const room = roomOr404(req.body.room_id);
  res.status(201).json(finishOrder(insertRow('repair_records', { property_id: room.property_id, room_id: room.id, tenant_id: getActiveLease(room.id)?.tenant_id ?? null, ...orderValues(req.body) })));
});
app.put('/api/work-orders/:id', (req, res) => {
  const old = orderOr404(req.params.id);
  updateRow('repair_records', old.id, orderValues(req.body, old));
  res.json(finishOrder(old.id));
});
app.delete('/api/work-orders/:id', (req, res) => {
  const { id, room_id } = orderOr404(req.params.id);
  deleteRow('repair_records', id);
  clearOrderExpense(id);
  syncRoomAfterOrder(room_id);
  res.json({ ok: true });
});

// Move-out settlement and deposit return.
const MOVE_OUT_SELECT = `SELECT mo.*, p.name AS property_name, r.name AS room_name, t.name AS tenant_name, l.start_date AS lease_start_date, l.end_date AS lease_end_date
  FROM move_outs mo ${joinPlace('mo')} JOIN tenants t ON t.id=mo.tenant_id JOIN leases l ON l.id=mo.lease_id`;
// 其他收支，用房客的角度：支（charge，房客要付的，例如最後幾天租金）、收（give，房客拿到的，例如補貼）。
function moveOutItems(value) {
  const list = typeof value === 'string' ? (value ? JSON.parse(value) : []) : value || [];
  if (!Array.isArray(list) || list.length > 50) bad('其他收支格式錯誤');
  return list.map(item => {
    const amount = nonNegative(item.amount, `其他收支「${text(item.label)}」的金額`), type = item.type === 'give' ? 'give' : 'charge';
    return { type, label: text(item.label) || (type === 'give' ? '其他收入' : '其他支出'), amount };
  }).filter(item => item.amount > 0);
}
const withItems = row => ({ ...row, items: moveOutItems(row.extra_items), balance_amount: row.balance_amount ?? row.refund_amount });
const moveOutOr404 = id => withItems(db.prepare(`${MOVE_OUT_SELECT} WHERE mo.id=?`).get(id) || notFound('找不到退租紀錄'));
const MOVE_OUT_DEDUCTIONS = { unpaid_rent: '未繳租金', unpaid_electricity: '未繳電費', repair_deduction: '修繕扣款', cleaning_fee: '清潔費', other_deduction: '其他扣款' };
function moveOutValues(body, lease, existing = null) {
  const move_out_date = text(body.move_out_date, existing?.move_out_date ?? today());
  if (!validDate(move_out_date)) bad('退租日期格式無效');
  const reading = body.final_meter_reading === undefined ? existing?.final_meter_reading ?? null : body.final_meter_reading;
  const deposit_amount = nonNegative(body.deposit_amount, '押金', existing?.deposit_amount ?? lease.deposit_amount);
  const deductions = Object.fromEntries(Object.entries(MOVE_OUT_DEDUCTIONS).map(([key, label]) => [key, nonNegative(body[key], label, existing?.[key] ?? 0)]));
  const items = moveOutItems(body.items === undefined ? existing?.extra_items : body.items);
  // 用房客的角度：押金 ＋ 收 − 支。正數是房客實收（可能比押金多），負數是要跟房客收的。
  const balance_amount = round2(items.reduce((left, item) => left + (item.type === 'give' ? item.amount : -item.amount), Object.values(deductions).reduce((left, amount) => left - amount, deposit_amount)));
  return { move_out_date, final_meter_reading: reading === '' || reading === null ? null : nonNegative(reading, '退租電表度數'), reason: text(body.reason, existing?.reason),
    deposit_amount, ...deductions, extra_items: items.length ? JSON.stringify(items) : '', balance_amount, refund_amount: Math.max(0, balance_amount), note: text(body.note, existing?.note) };
}
app.get('/api/move-outs', (req, res) => res.json(listRows(MOVE_OUT_SELECT, [
  ['mo.settlement_status=?', req.query.status], ['mo.move_out_date LIKE ?', req.query.ym && `${req.query.ym}%`],
], 'mo.move_out_date DESC, mo.id DESC').map(withItems)));
app.get('/api/move-outs/:id', (req, res) => res.json(moveOutOr404(req.params.id)));
// 這份租約期間、帳上還沒繳清的帳單（最舊的在前）。
// 搬走那天以前開始的期間才要收租（跟 leaseBillsMonth 同一個規則）。
const startedBefore = (lease, ym, date) => ym === lease.start_date.slice(0, 7) || periodStartOf(lease, ym) < date;
function unpaidBillsOf(lease, date) {
  const rows = () => db.prepare('SELECT id, ym, due_amount, paid_amount, unpaid_amount, tenant_id FROM monthly_billings WHERE room_id=? AND unpaid_amount>0 AND ym>=? AND (tenant_id=? OR tenant_id IS NULL) ORDER BY ym').all(lease.room_id, lease.start_date.slice(0, 7), lease.tenant_id);
  // 升級前的帳單還沒標明是誰的，先重算歸戶，避免算到別人的帳。
  const unclaimed = rows().filter(row => row.tenant_id === null);
  unclaimed.forEach(row => recomputeMonth(lease.room_id, row.ym));
  // 還沒開始的那幾期（先看過下個月的帳就會有）不算欠款。
  return rows().filter(row => row.tenant_id === lease.tenant_id && startedBefore(lease, row.ym, date));
}
// 已經抄了表、但要到下一期才收的電費（例如 12/25 抄的 11–12 月用電，1 月才收）：退租時要一起結清，下一期的租金不收。
function meteredBillsOf(lease, date) {
  return db.prepare('SELECT id, ym, rent, electricity_fee, water_fee, due_amount, paid_amount, unpaid_amount, tenant_id FROM monthly_billings WHERE room_id=? AND tenant_id=? AND charge_electricity=1 AND unpaid_amount>0 ORDER BY ym').all(lease.room_id, lease.tenant_id)
    .filter(bill => !startedBefore(lease, bill.ym, date))
    .map(bill => {
      const metered = (Number(bill.electricity_fee) || 0) + (lease.water_mode === 'meter' ? Number(bill.water_fee) || 0 : 0), paid = Number(bill.paid_amount) || 0;
      return { ...bill, unpaid_amount: round2(Math.min(bill.unpaid_amount, Math.max(0, metered - (paid < bill.rent ? paid : paid - bill.rent)))), meter_only: true };
    }).filter(bill => bill.unpaid_amount > 0);
}
// 退租結算表要先知道的事：押金多少、帳上還欠多少、有沒有填到一半的結算。
app.get('/api/rooms/:id/move-out-preview', (req, res) => {
  const room = decorateRoom(roomOr404(req.params.id));
  const lease = getCurrentLease(room.id) || notFound('這間房間目前沒有租約');
  if (!isOpenLease(lease)) conflict('此租約已結束，不能重複退租');
  const draft = db.prepare(`${MOVE_OUT_SELECT} WHERE mo.lease_id=? AND mo.settlement_status='draft'`).get(lease.id);
  const date = validDate(req.query.date) ? req.query.date : draft?.move_out_date || today();
  const bills = [...unpaidBillsOf(lease, date), ...meteredBillsOf(lease, date)];
  res.json({ date, room_id: room.id, lease_id: lease.id, property_name: room.property_name, room_name: room.name, tenant_name: room.current_tenant_name, start_date: lease.start_date, end_date: lease.end_date,
    deposit_amount: Number(lease.deposit_amount) || 0, unpaid_bills: bills, unpaid_total: round2(bills.reduce((sum, bill) => sum + Number(bill.unpaid_amount), 0)),
    // 最後一次抄表的度數（沒抄過就是合約的起始度數），退租當天的度數減掉它就是最後一期用電。
    meter: { ...resolvePrevReading(room.id, shiftYm(currentYm(), 12), 'electricity', { anyAge: true }), rate: getRow('properties', room.property_id).electricity_rate ?? 5, own_power: Number(room.own_power) === 1 },
    draft: draft ? withItems(draft) : null });
});
// 完成結算：要在同一筆交易裡呼叫。waiveRestOfBills：帳上還沒收的部分這次一併結清，不再列為未繳。
function settleMoveOut(moveOut, waiveRestOfBills = false) {
  if (moveOut.settlement_status === 'settled') conflict('退租結算不可重複完成');
  const needsRepair = moveOut.repair_deduction > 0;
  const { property_id, room_id, tenant_id, lease_id, move_out_date } = moveOut;
  // 從押金扣掉的欠款，記成那幾期帳單的收款（最舊的先沖），帳上才不會一直顯示未繳。要在租約結束前做。
  let left = Number(moveOut.unpaid_rent) || 0, applied = 0;
  const lease = getRow('leases', lease_id);
  const clearBill = bill => {
    const amount = Math.min(left, Number(bill.unpaid_amount));
    if (amount <= 0) return;
    createPayment({ room_id, year_month: bill.ym, billing_id: bill.id, tenant_id, amount, payment_date: move_out_date, method: 'other', note: '退租時從押金扣抵' });
    left = round2(left - amount);
    applied = round2(applied + amount);
  };
  const metered = meteredBillsOf(lease, move_out_date);
  unpaidBillsOf(lease, move_out_date).forEach(clearBill);
  updateRow('move_outs', moveOut.id, { settlement_status: 'settled' });
  updateRow('leases', lease_id, { status: 'ended', ended_date: move_out_date });
  vacateRoom(moveOut, needsRepair ? 'repairing' : 'cleaning');
  // 租約結束後，下一期的帳單就只剩已經抄表的電費。
  for (const { ym } of metered) { const bill = recomputeMonth(room_id, ym).find(row => row.tenant_id === tenant_id); if (bill) clearBill(bill); }
  if (waiveRestOfBills) db.prepare('SELECT * FROM monthly_billings WHERE room_id=? AND tenant_id=? AND ym>=? AND unpaid_amount>0').all(room_id, tenant_id, lease.start_date.slice(0, 7)).forEach(waiveRest);
  // 抵掉的欠款在帳單上已經算過收入，押金簽約時也算過一次，所以押金用掉的這部分要記支出，淨額才不會重複。
  upsertAccountItem({ year_month: move_out_date.slice(0, 7), property_id, room_id, tenant_id, lease_id, type: 'expense', category: '押金抵欠款', amount: applied, note: '押金抵欠繳的房租與費用（收入已記在每月報帳）', source_type: 'move_out', source_id: moveOut.id });
  const balance = Number(moveOut.balance_amount), extras = moveOut.items.map(item => `房客${item.type === 'give' ? '收' : '支'} ${item.label} ${item.amount}`).join('、');
  upsertAccountItem({ year_month: move_out_date.slice(0, 7), property_id, room_id, tenant_id, lease_id, source_type: 'move_out', source_id: moveOut.id, amount: Math.abs(balance),
    ...(balance < 0 ? { type: 'income', category: '退租補收' } : { type: 'expense', category: '退租押金' }), note: `${balance < 0 ? "退租結算，當場跟房客收" : "退租結算，房客實收"}${extras ? `（${extras}）` : ''}` });
  // 退租後一定要打掃：開一張清潔的工務單；有扣修繕費就再開一張維修的。
  const open = new Set(pendingOrders(room_id).map(order => order.type));
  const addOrder = values => insertRow('repair_records', { property_id, room_id, tenant_id: null, ...orderValues({ date: move_out_date, ...values }) });
  if (!open.has('cleaning')) addOrder({ type: 'cleaning', title: '退租後清潔', note: '退租結算時自動建立' });
  if (needsRepair && !open.has('repair')) addOrder({ type: 'repair', title: '退租後修繕', note: moveOut.note || '退租結算時有扣修繕費' });
  syncRoomAfterOrder(room_id);
  return moveOutOr404(moveOut.id);
}
// body.settle 為 true 時，存檔後直接完成結算（畫面上的「完成退租」一次做完）。
app.post('/api/move-outs', (req, res) => {
  const lease = (req.body.lease_id ? getRow('leases', req.body.lease_id) : getCurrentLease(req.body.room_id)) || notFound('找不到租約');
  if (!isOpenLease(lease)) conflict('此租約已結束，不能重複退租');
  const draft = db.prepare("SELECT id FROM move_outs WHERE lease_id=? AND settlement_status='draft'").get(lease.id);
  if (draft) conflict('此租約已有待結算退租紀錄', { move_out_id: draft.id });
  res.status(201).json(transaction(() => {
    const id = insertRow('move_outs', { property_id: lease.property_id, room_id: lease.room_id, tenant_id: lease.tenant_id, lease_id: lease.id, settlement_status: 'draft', ...moveOutValues(req.body, lease) });
    updateRow('rooms', lease.room_id, { status_override: 'move_out_pending' });
    return req.body.settle ? settleMoveOut(moveOutOr404(id), Boolean(req.body.waive_unpaid)) : moveOutOr404(id);
  }));
});
app.put('/api/move-outs/:id', (req, res) => {
  const old = moveOutOr404(req.params.id);
  if (old.settlement_status === 'settled') conflict('退租結算已完成，不可重複修改');
  res.json(transaction(() => {
    updateRow('move_outs', old.id, moveOutValues(req.body, null, old));
    return req.body.settle ? settleMoveOut(moveOutOr404(old.id), Boolean(req.body.waive_unpaid)) : moveOutOr404(old.id);
  }));
});
app.post('/api/move-outs/:id/settle', (req, res) => {
  const moveOut = moveOutOr404(req.params.id);
  res.json(transaction(() => settleMoveOut(moveOut)));
});

// ---------------------------------------------------------------------------
// 2026-12 升級：合約一次存檔、批次房號、快速抄表、通知、備份
// ---------------------------------------------------------------------------
app.put('/api/rooms/:id/contract', (req, res) => {
  const result = transaction(() => saveRoomContract(req.params.id, req.body || {}));
  res.json({ ...result, room: decorateRoom(roomOr404(req.params.id)) });
});

// 一次輸入多個房號：「201,202 301-305」→ 201、202、301…305。已存在的房號會略過。
function expandRoomNames(input) {
  const names = [];
  for (const token of String(input || '').split(/[\s,，、;；]+/).map(x => x.trim()).filter(Boolean)) {
    const range = token.match(/^(\d+)\s*[-~～]\s*(\d+)$/);
    if (range && range[1].length === range[2].length && Number(range[2]) >= Number(range[1]) && Number(range[2]) - Number(range[1]) <= 200) {
      for (let n = Number(range[1]); n <= Number(range[2]); n += 1) names.push(String(n).padStart(range[1].length, '0'));
    } else names.push(token);
  }
  return [...new Set(names)];
}
app.post('/api/properties/:id/rooms/batch', (req, res) => {
  const property = propertyOr404(req.params.id);
  const names = Array.isArray(req.body?.names) ? [...new Set(req.body.names.map(x => text(x)).filter(Boolean))] : expandRoomNames(req.body?.names);
  if (!names.length) bad('請輸入房號');
  if (names.length > 300) bad('一次最多新增 300 間');
  const rent = nonNegative(req.body?.rent, '房租', 0);
  const result = transaction(() => {
    const existing = new Set(db.prepare('SELECT name FROM rooms WHERE property_id=?').all(property.id).map(x => x.name.trim().toLowerCase()));
    const created = [], skipped = [];
    for (const name of names) {
      if (existing.has(name.toLowerCase())) { skipped.push(name); continue; }
      insertRow('rooms', { property_id: property.id, name, rent });
      existing.add(name.toLowerCase());
      created.push(name);
    }
    return { created, skipped };
  });
  res.status(201).json({ property_id: property.id, ...result });
});

// 快速抄表：偶數月底抄表、奇數月收費。ym 一律指「收費月份」。
function meterEntryData(query = {}) {
  const ym = validYm(query.ym) ? query.ym : suggestedBillingYm();
  const skippedRooms = [];
  const rows = listRows('SELECT r.*, p.name AS property_name, p.electricity_rate, p.water_rate FROM rooms r JOIN properties p ON p.id=r.property_id', [['r.property_id=?', query.property_id]], 'p.name, r.name').map(room => {
    const reading = db.prepare('SELECT * FROM electricity_readings WHERE room_id=? AND ym=?').get(room.id, ym) || {};
    const lease = meterLeaseFor(room.id, ym);
    if (Number(room.own_power) === 1) skippedRooms.push(room);
    if (meterSkipped(room, reading) && lease?.water_mode !== 'meter') return null;
    // 沒有租約、只在房間上標記已出租的舊資料也算有人住。
    const legacy = !lease && Number(room.is_rented) === 1 && !getCurrentLease(room.id);
    const tenant = lease ? getRow('tenants', lease.tenant_id) : legacy ? getTenantForRoom(room, null) : null;
    const previous = (value, kind) => (value === null || value === undefined ? resolvePrevReading(room.id, ym, kind) : { value, source: 'saved' });
    const prev = prevInfo(room.id, ym, reading.prev_reading);
    const waterMode = lease?.water_mode || 'none';
    const rate = reading.rate ?? room.electricity_rate ?? 5;
    const curr = reading.curr_reading ?? null;
    return {
      room_id: room.id, room_name: room.name, property_id: room.property_id, property_name: room.property_name,
      water_only: Number(room.own_power) === 1 && curr === null,
      occupied: Boolean(lease) || legacy, tenant_name: tenant?.name || '',
      prev_reading: prev.value, prev_source: prev.source, prev_auto: prev.auto, prev_stale_initial: prev.stale_initial, curr_reading: curr, rate, ...meterCharge(prev.value, curr, rate),
      reading_date: reading.reading_date || '', source: reading.source || '',
      water_mode: waterMode, water_prev_reading: waterMode === 'meter' ? previous(reading.water_prev_reading, 'water').value : null, water_curr_reading: reading.water_curr_reading ?? null,
      water_rate: reading.water_rate ?? room.water_rate ?? 0, water_fee: reading.water_fee ?? null,
    };
  }).filter(Boolean);
  return {
    ym, billing_ym: ym, suggested_ym: suggestedBillingYm(), period_start_ym: shiftYm(ym, -2), period_end_ym: shiftYm(ym, -1),
    is_billing_month: isOddMonth(ym), rows, own_power_rooms: ownPowerRooms(skippedRooms),
    // 只抄水表的房間（電費自己繳台電）不固定收：這一期有抄才算進去，沒抄不算「還沒抄」。
    total_count: rows.filter(x => !x.water_only || x.water_curr_reading != null).length, done_count: rows.filter(x => (x.water_only ? x.water_curr_reading : x.curr_reading) != null).length,
  };
}
app.get('/api/meter-entry', (req, res) => res.json(meterEntryData(req.query)));
app.post('/api/meter-entry', (req, res) => {
  const body = req.body || {};
  const ym = validYm(body.ym) ? body.ym : suggestedBillingYm();
  const entries = Array.isArray(body.entries) ? body.entries : [body];
  if (!entries.length) bad('沒有要儲存的度數');
  const saved = transaction(() => entries.map(entry => {
    const room = roomOr404(entry.room_id);
    const patch = {};
    for (const key of READING_FIELDS) if (entry[key] !== undefined) patch[key] = entry[key];
    if (patch.reading_date === undefined && body.reading_date) patch.reading_date = body.reading_date;
    if (!Object.keys(patch).some(key => key !== 'reading_date')) bad(`${room.name}：請輸入本期度數`);
    const billing = writeReading(room, ym, patch);
    return { room_id: room.id, room_name: room.name, prev_reading: billing.prev_reading, curr_reading: billing.curr_reading, usage: billing.usage,
      rate: billing.rate, electricity_fee: meterCharge(billing.prev_reading, billing.curr_reading, billing.rate).fee,
      charged_in_billing: Boolean(billing.charge_electricity), missing_prev: billing.curr_reading != null && billing.prev_reading == null,
      water_fee: billing.water_metered, due_amount: billing.due_amount };
  }));
  res.json({ ym, saved });
});

// 通知：租約到期（預設 30 天前）、該抄表了、逾期未繳。電腦版鈴鐺、手機首頁、系統匣氣球通知共用。
// 提醒用的兩份清單（哪些房間該抄表、本月誰還沒繳清）也照同樣的原則：平常只更新有變動的房間。
let meterState = { key: '', total: 0, done: new Set() };
let unpaidState = { key: '', rows: new Map(), arrears: new Map() };
// 目前住著的房客累積欠了幾個月房租。只算已經過了繳租日的期數；繳一部分的按比例算，多繳的可以抵。
// 從開始登記的那一期算起（跟收款時自動帶的期數同一個原則），以前的租約現在才補進來不會被當成欠款。
function arrearsOf(roomId) {
  const lease = db.prepare(`${LEASE_PLACE_SELECT} WHERE l.room_id=? AND l.status IN ('active','expiring') AND COALESCE(l.is_archived,0)=0 AND l.start_date<=? ORDER BY l.start_date DESC, l.id DESC LIMIT 1`).get(roomId, today());
  if (!lease) return null;
  const leases = db.prepare("SELECT * FROM leases WHERE room_id=? AND tenant_id=? AND status<>'cancelled' ORDER BY start_date DESC, id DESC").all(roomId, lease.tenant_id);
  const bills = new Map(db.prepare('SELECT ym, due_amount, paid_amount, unpaid_amount, overpaid_amount FROM monthly_billings WHERE room_id=? AND (tenant_id=? OR tenant_id IS NULL) ORDER BY tenant_id IS NOT NULL').all(roomId, lease.tenant_id).map(bill => [bill.ym, bill]));
  const nowYm = currentYm(), day = Number(today().slice(8, 10));
  const createdOn = [today(), ...leases.map(x => String(x.created_at || today()).slice(0, 10))].sort()[0];
  const first = leases[leases.length - 1], createdYm = createdOn.slice(0, 7);
  const entered = createdYm > first.start_date.slice(0, 7) && periodStartOf(first, createdYm) > createdOn ? shiftYm(createdYm, -1) : createdYm;
  const skipped = skippedOfTenant(leases);
  const from = countedFrom([...leases].reverse(), skipped) || [entered, ...[...bills.values()].filter(bill => Number(bill.paid_amount) > 0).map(bill => bill.ym)].sort()[0];
  let months = 0, total = 0;
  const periods = [];
  for (let ym = from < first.start_date.slice(0, 7) ? first.start_date.slice(0, 7) : from; ym <= nowYm; ym = shiftYm(ym, 1)) {
    const current = leases.find(x => leaseBillsMonth(x, ym));
    if (!current || skipped.has(ym) || periodStartOf(current, ym) > today() || (ym === nowYm && day <= Number(current.rent_due_day || defaultRentDueDay()))) continue;
    const rent = Number(current.monthly_rent) || 0;
    const bill = bills.get(ym) || { due_amount: rent, unpaid_amount: rent, overpaid_amount: 0 };
    if (!(bill.due_amount > 0)) continue;
    const owed = Number(bill.unpaid_amount) - Number(bill.overpaid_amount || 0);
    months += owed / bill.due_amount;
    total += owed;
    if (bill.unpaid_amount > 0) periods.push({ ym, ...leasePeriod(current, ym), unpaid: Number(bill.unpaid_amount) });
  }
  return { lease, months: Math.floor(months + 0.001), total: round2(total), periods };
}
function buildNotifications() {
  const date = today();
  const notifyDays = leaseNotifyDays();
  const items = [];
  // 每一則租約提醒都帶上房間、租約與日期，讓畫面點了可以直接開到那一間。
  const leaseItem = (lease, dueDate, item) => ({ room_id: lease.room_id, property_id: lease.property_id, lease_id: lease.id, date: dueDate, days_left: dateDiff(date, dueDate), tenant_name: lease.tenant_name, tenant_phone: lease.tenant_phone || '', ...item });
  // 合約快到期只是告知一次；沒有退租就自動續住，不用處理，到期後也不再提醒。
  const leases = notifyDays ? db.prepare(`${LEASE_PLACE_SELECT} WHERE l.status IN ('active','expiring') AND COALESCE(l.is_archived,0)=0 AND l.end_date>=? AND l.end_date<=? ORDER BY l.end_date, p.name, r.name`).all(date, addDays(date, notifyDays)) : [];
  for (const lease of leases) {
    const days = dateDiff(date, lease.end_date);
    items.push(leaseItem(lease, lease.end_date, { key: `lease-${lease.id}-${lease.end_date}`, type: 'lease_expiring', level: 'info', title: `${lease.property_name} ${lease.room_name} 合約${days === 0 ? '今天到期' : `剩 ${days} 天到期`}`,
      detail: `${lease.tenant_name}｜到期日 ${lease.end_date}｜到期後自動續住，不用處理` }));
  }
  const upcoming = db.prepare(`${LEASE_PLACE_SELECT} WHERE l.status='active' AND COALESCE(l.is_archived,0)=0 AND l.start_date>? AND l.start_date<=? ORDER BY l.start_date`).all(date, addDays(date, 14));
  for (const lease of upcoming) items.push(leaseItem(lease, lease.start_date, { key: `start-${lease.id}`, type: 'lease_starting', level: 'info', title: `${lease.property_name} ${lease.room_name} ${dateDiff(date, lease.start_date)} 天後起租`, detail: `${lease.tenant_name}｜起租日 ${lease.start_date}` }));

  // 抄表提醒：偶數月（預設 25 日起）到隔月收費月，還有房間沒抄就提醒（空房也要抄）。
  const billingYm = suggestedBillingYm(date);
  const remindDay = Math.min(31, Math.max(1, Number(getSetting('meter_remind_day')) || 25));
  const inWindow = isOddMonth(date.slice(0, 7)) || Number(date.slice(8, 10)) >= remindDay;
  const meter = { billing_ym: billingYm, period_start_ym: shiftYm(billingYm, -2), period_end_ym: shiftYm(billingYm, -1), in_window: inWindow, total: 0, done: 0, missing: 0 };
  if (inWindow) {
    const meterKey = `${dataEpoch}|${date}|${billingYm}`;
    if (meterState.key !== meterKey) {
      meterState = { key: meterKey,
        total: db.prepare(`SELECT COUNT(*) AS n FROM rooms r WHERE COALESCE(r.own_power,0)=0
          OR EXISTS (SELECT 1 FROM electricity_readings e WHERE e.room_id=r.id AND e.ym=? AND e.curr_reading IS NOT NULL)`).get(billingYm).n,
        done: new Set(db.prepare('SELECT room_id FROM electricity_readings WHERE ym=? AND curr_reading IS NOT NULL').all(billingYm).map(row => row.room_id)) };
    } else {
      for (const roomId of dirtyRooms) {
        if (db.prepare('SELECT 1 FROM electricity_readings WHERE room_id=? AND ym=? AND curr_reading IS NOT NULL').get(roomId, billingYm)) meterState.done.add(roomId);
        else meterState.done.delete(roomId);
      }
    }
    meter.total = meterState.total;
    meter.done = meterState.done.size;
    meter.missing = meter.total - meter.done;
    if (meter.missing > 0) {
      const months = `${Number(meter.period_start_ym.slice(5))}–${Number(meter.period_end_ym.slice(5))} 月`;
      items.push({ key: `meter-${billingYm}`, type: 'meter_due', level: isOddMonth(date.slice(0, 7)) ? 'danger' : 'warn', title: `該抄電表了：${months}這一期還有 ${meter.missing} 間沒抄`, detail: `已抄 ${meter.done}／${meter.total} 間，電費於 ${Number(billingYm.slice(5))} 月收取`, billing_ym: billingYm, date });
    }
  }

  // 逾期未繳：先把出租中房間的本月帳單算到最新（例如剛建立的租約），再看有沒有欠款。
  const ym = date.slice(0, 7);
  const day = Number(date.slice(8, 10));
  const unpaidKey = `${dataEpoch}|${date}|${ym}`;
  const unpaidSql = `SELECT b.*, r.name AS room_name, p.name AS property_name FROM monthly_billings b ${joinPlace('b')} WHERE b.ym=? AND b.unpaid_amount>0`;
  if (unpaidState.key !== unpaidKey) {
    for (const room of db.prepare('SELECT * FROM rooms').all()) if (billingBasis(room, ym).occupied) recomputeBilling(room.id, ym);
    unpaidState = { key: unpaidKey, rows: new Map() };
    for (const row of db.prepare(unpaidSql).all(ym)) unpaidState.rows.set(row.room_id, [...(unpaidState.rows.get(row.room_id) || []), row]);
    unpaidState.arrears = new Map(db.prepare("SELECT DISTINCT room_id FROM leases WHERE status IN ('active','expiring') AND start_date<=?").all(date).map(({ room_id }) => [room_id, arrearsOf(room_id)]));
  } else {
    for (const roomId of dirtyRooms) {
      unpaidState.arrears.set(roomId, arrearsOf(roomId));
      const rows = db.prepare(`${unpaidSql} AND b.room_id=?`).all(ym, roomId);
      if (rows.length) unpaidState.rows.set(roomId, rows); else unpaidState.rows.delete(roomId);
    }
  }
  dirtyRooms.clear();
  // 累積欠滿兩個月房租：每一位都單獨列出來。
  for (const owed of unpaidState.arrears.values()) {
    if (!owed || owed.months < 2) continue;
    const { lease, months, total, periods } = owed;
    items.unshift(leaseItem(lease, date, { key: `arrears-${lease.id}-${months}`, type: 'arrears', level: 'danger', ym: periods[0].ym, title: `${lease.property_name} ${lease.room_name} 累積 ${months} 個月房租未繳，共 $${Math.round(total).toLocaleString('en-US')}`,
      detail: `${lease.tenant_name}｜${periods.map(x => `${x.period_start.slice(5).replace('-', '/')}–${x.period_end.slice(5).replace('-', '/')} $${Math.round(x.unpaid).toLocaleString('en-US')}`).join('、')}` }));
  }
  const byName = (a, b) => (a.property_name < b.property_name ? -1 : a.property_name > b.property_name ? 1 : a.room_name < b.room_name ? -1 : a.room_name > b.room_name ? 1 : 0);
  const allUnpaid = [...unpaidState.rows.values()].flat();
  const unpaidRows = allUnpaid.filter(row => day > rentDueDayFor(row.room_id, ym, row.tenant_id)).sort(byName);
  // 月底檢查：每月最後一天核對該月所有要收租的房間，全部繳清也會通知。下個月 5 日前還有欠款就繼續提醒。
  const isLastDay = date === monthEnd(ym);
  const checkYm = isLastDay ? ym : day <= 5 ? shiftYm(ym, -1) : null;
  if (checkYm) {
    const owing = (isLastDay ? allUnpaid : db.prepare(unpaidSql).all(checkYm)).sort(byName);
    const billed = db.prepare('SELECT COUNT(DISTINCT room_id) AS n FROM monthly_billings WHERE ym=? AND due_amount>0').get(checkYm).n;
    const owingRooms = new Set(owing.map(row => row.room_id)).size, month = Number(checkYm.slice(5));
    const yen = value => `$${Math.round(value).toLocaleString('en-US')}`;
    if (owingRooms) items.push({ key: `month-check-${checkYm}`, type: 'month_check', level: 'danger', ym: checkYm, date, title: `${month} 月收租檢查：${billed} 間裡有 ${owingRooms} 間沒繳清，共 ${yen(owing.reduce((sum, row) => sum + Number(row.unpaid_amount), 0))}`,
      detail: owing.map(row => `${row.property_name} ${row.room_name} ${Number(row.paid_amount) > 0 ? '還差' : '未繳'} ${yen(row.unpaid_amount)}`).join('、') });
    else if (isLastDay && billed) items.push({ key: `month-check-${checkYm}`, type: 'month_check', level: 'info', ym: checkYm, date, title: `${month} 月收租檢查：${billed} 間全部繳清`, detail: '' });
  }
  // 最後一天已經有完整的檢查結果，不再重複列一次逾期未繳。
  // 合約到期後續住的房客，平常不提醒，累積欠滿兩個月才通知（上面的 arrears）。
  const staying = new Set(db.prepare("SELECT room_id, tenant_id FROM leases WHERE status IN ('active','expiring') AND end_date<?").all(date).map(x => `${x.room_id}|${x.tenant_id}`));
  const remindRows = unpaidRows.filter(row => !staying.has(`${row.room_id}|${row.tenant_id}`));
  if (remindRows.length && !isLastDay) {
    const total = remindRows.reduce((sum, row) => sum + Number(row.unpaid_amount), 0);
    const roomNames = [...new Set(remindRows.map(row => `${row.property_name} ${row.room_name}`))];
    const names = roomNames.slice(0, 6).join('、');
    items.push({ key: `unpaid-${ym}`, type: 'unpaid', level: 'warn', title: `${Number(ym.slice(5))} 月還有 ${roomNames.length} 間未繳清，共 $${Math.round(total).toLocaleString('en-US')}`, detail: names + (roomNames.length > 6 ? ` 等 ${roomNames.length} 間` : ''), ym, date });
  }
  const count = type => items.filter(x => x.type === type).length;
  return { today: date, notify_days: notifyDays, meter, items,
    counts: { total: items.filter(x => x.level !== 'info').length, lease_expiring: count('lease_expiring'), arrears: count('arrears'), meter_due: count('meter_due'), unpaid: new Set(unpaidRows.map(row => row.room_id)).size } };
}
app.get('/api/notifications', (req, res) => res.json(buildNotifications()));

// 資料庫備份：每天自動一份（保留最近 N 份），也可以手動立即備份。
// 備份由平台實作：電腦版把資料庫複製到備份資料夾；雲端版提供下載（另有 Cloudflare 30 天時間點還原）。
app.get('/api/backups', asyncRoute(() => platform.backups.list(getSettingsMap())));
// 選備份資料夾（只有電腦版有；雲端版沒有本機資料夾）。
app.get('/api/backups/folders', (req, res) => { if (!platform.backups.folders) notFound('雲端版沒有本機資料夾'); res.json(platform.backups.folders(String(req.query.path || ''))); });
app.post('/api/backups/folders', (req, res) => { if (!platform.backups.createFolder) notFound('雲端版沒有本機資料夾'); res.status(201).json(platform.backups.createFolder(req.body?.parent, req.body?.name)); });
app.post('/api/backups', asyncRoute(() => platform.backups.run('manual', getSettingsMap()), 201));

// 房東模式：用最少的資料回答兩個問題——房間租出去了嗎？這個月的錢收到了嗎？（只讀取，不提供任何修改）
// 每間房的繳租日只跟租約、設定有關：收款、抄表不會改到它，所以記到下一次「其他修改」為止，不必每次重查租約。
let rentDueDayMemo = { key: '', days: new Map() };
function rentDueDayFor(roomId, ym, tenantId = null) {
  const key = `${dataEpoch}|${ym}`;
  if (rentDueDayMemo.key !== key) rentDueDayMemo = { key, days: new Map() };
  const who = `${roomId}|${tenantId ?? ''}`;
  if (!rentDueDayMemo.days.has(who)) {
    const leases = monthLeases(roomId, ym);
    rentDueDayMemo.days.set(who, Number((leases.find(lease => lease.tenant_id === tenantId) || leases[0])?.rent_due_day || defaultRentDueDay()));
  }
  return rentDueDayMemo.days.get(who);
}
function landlordSummary(ymInput) {
  const nowYm = currentYm();
  const date = today();
  const day = Number(date.slice(8, 10));
  const minYm = db.prepare('SELECT MIN(ym) AS ym FROM monthly_billings').get()?.ym || nowYm;
  let ym = validYm(ymInput) ? ymInput : nowYm;
  if (ym > nowYm) ym = nowYm;
  if (ym < minYm) ym = minYm < nowYm ? minYm : nowYm;
  const isCurrent = ym === nowYm;
  const natural = (a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hant', { numeric: true }) || a.id - b.id;
  const blank = () => ({ room_count: 0, rented_count: 0, vacant_count: 0, due: 0, collected: 0, paid: 0, unpaid: 0, overpaid: 0, billable_rooms: 0, paid_rooms: 0, pending_rooms: 0, overdue_rooms: 0 });
  const finish = sum => {
    for (const key of ['due', 'collected', 'paid', 'unpaid', 'overpaid']) sum[key] = round2(sum[key]);
    sum.occupancy_rate = sum.room_count ? Math.round(sum.rented_count / sum.room_count * 100) : null;
    // 還有欠款時最多顯示 99%，避免四捨五入後看起來像已經收齊。
    sum.collection_rate = sum.due > 0 ? (sum.unpaid > 0 ? Math.min(99, Math.round(sum.collected / sum.due * 100)) : 100) : null;
    return sum;
  };
  const totals = blank();
  const properties = db.prepare('SELECT id, name FROM properties').all().sort(natural).map(p => ({ id: p.id, name: p.name, ...blank(), rooms: [] }));
  const byId = new Map(properties.map(p => [p.id, p]));
  for (const row of db.prepare('SELECT * FROM rooms').all().sort(natural)) {
    const group = byId.get(row.property_id);
    if (!group) continue;
    // 本月的帳跟管理者首頁用同一套算法；過去的月份只讀已經存在的帳，不重算。
    const d = decorateRoom(row, ym, isCurrent);
    const rented = RENTED_STATUSES.includes(d.room_status);
    // 同一個月交接時，兩位房客的帳加在一起看。
    const both = key => round2(Number(d[`billing_${key}`]) + (d.billing_others?.[key] || 0));
    const due = both('due'), unpaid = both('unpaid'), overpaid = both('overpaid'), paid = both('paid');
    let state = rented || !isCurrent ? 'nodue' : 'vacant';
    let overdueDays = null;
    if (due > 0) {
      if (unpaid <= 0) state = 'paid';
      else if (!isCurrent) state = 'overdue';
      else {
        const dueDay = rentDueDayFor(row.id, ym);
        state = day > dueDay ? 'overdue' : 'pending';
        if (day > dueDay) overdueDays = day - dueDay;
      }
    }
    const sameTenant = isCurrent || Boolean(d.lease_start_date && d.lease_start_date.slice(0, 7) <= ym);
    group.rooms.push({ id: row.id, name: row.name, state, rented, status: d.room_status, status_label: d.room_status_label,
      tenant_name: sameTenant ? d.current_tenant_name : '', tenant_phone: sameTenant ? d.current_tenant_phone : '',
      rent: d.lease_monthly_rent ?? null, lease_end: rented ? d.lease_end_date : null, days_left: rented ? d.lease_days_left : null,
      due, paid, unpaid, overpaid, overdue_days: overdueDays });
    for (const sum of [group, totals]) {
      sum.room_count += 1;
      if (rented) sum.rented_count += 1; else sum.vacant_count += 1;
      sum.due += due; sum.unpaid += unpaid; sum.overpaid += overpaid; sum.paid += paid; sum.collected += Math.max(0, due - unpaid);
      if (due > 0) { sum.billable_rooms += 1; sum[`${state}_rooms`] += 1; }
    }
  }
  properties.forEach(finish);
  const earlier = db.prepare('SELECT COALESCE(SUM(unpaid_amount),0) AS total, COUNT(*) AS count FROM monthly_billings WHERE ym<? AND unpaid_amount>0').get(ym);
  const earlierRows = earlier.count ? db.prepare(`SELECT b.room_id, b.ym, b.unpaid_amount AS unpaid, r.name AS room_name, p.name AS property_name
    FROM monthly_billings b JOIN rooms r ON r.id=b.room_id JOIN properties p ON p.id=r.property_id
    WHERE b.ym<? AND b.unpaid_amount>0 ORDER BY b.ym DESC, p.name, r.name LIMIT 30`).all(ym) : [];
  return { ym, today: date, is_current: isCurrent, prev_ym: ym > minYm ? shiftYm(ym, -1) : null, next_ym: ym < nowYm ? shiftYm(ym, 1) : null, current_ym: nowYm,
    notify_days: leaseSoonDays(), totals: finish(totals), properties,
    earlier_unpaid: { total: round2(earlier.total), count: earlier.count, rows: earlierRows } };
}
app.get('/api/landlord-summary', (req, res) => res.json(landlordSummary(req.query.ym)));

// Overview and reports.
app.get('/api/overview', (req, res) => {
  const ym = queryYm(req);
  const rooms = db.prepare('SELECT * FROM rooms').all().map(room => decorateRoom(room, ym, true));
  const sum = (column, from, ...params) => db.prepare(`SELECT COALESCE(SUM(${column}),0) AS total FROM ${from}`).get(...params).total;
  const [due, paid, unpaid, overpaid] = ['due_amount', 'paid_amount', 'unpaid_amount', 'overpaid_amount'].map(column => sum(column, 'monthly_billings WHERE ym=?', ym));
  const [income, expense] = ['income', 'expense'].map(type => sum('amount', 'monthly_account_items WHERE year_month=? AND type=?', ym, type));
  const rented = countByStatus(rooms, RENTED_STATUSES);
  res.json({ ym, odd_month: isOddMonth(ym), property_count: countRows('properties'), room_count: rooms.length,
    rented_count: rented, vacant_count: countByStatus(rooms, VACANT_STATUSES), reserved_count: countByStatus(rooms, ['reserved']),
    repairing_count: countByStatus(rooms, ['repairing']), cleaning_count: countByStatus(rooms, ['cleaning']),
    expiring_lease_count: countRows("leases WHERE status IN ('active','expiring') AND COALESCE(is_archived,0)=0 AND end_date >= ? AND end_date <= ?", today(), addDays(today(), leaseSoonDays())),
    unpaid_room_count: rooms.filter(room => Number(room.billing_unpaid) > 0 || room.billing_others?.unpaid > 0).length,
    pending_move_out_count: countRows("move_outs WHERE settlement_status='draft'"), active_reservation_count: countRows("reservations WHERE status='active'"),
    total_due: due, total_paid: paid, total_unpaid: unpaid, total_overpaid: overpaid,
    total_income: income, total_expense: expense, net_amount: income - expense, repair_cost: sum('cost', `repair_records rr WHERE rr.type='repair' AND ${ORDER_DAY} LIKE ?`, `${ym}%`),
  });
});

// 報表：columns 是欄名，rows 產生每一列。畫面預覽與 CSV 匯出共用。
const place = x => [x.property_name, x.room_name];
const noteText = (x, lang) => (lang === 'en' && x.source_type !== 'manual' ? english().server(x.note) : x.note);   // 系統自動寫的備註才翻
const billingReportRows = (ym, query) => (query.property_id ? [query.property_id] : db.prepare('SELECT id FROM properties ORDER BY id').all().map(x => x.id)).flatMap(id => getBillingRows(ym, id).rows);
const orderCells = x => [x.date, x.completed_date || '', ...place(x), ORDER_TYPES[x.type] || x.type, x.title, x.note, x.cost, ORDER_STATUS[x.status] || x.status, x.is_billable ? '是' : '否'];
const REPORTS = {
  monthly_billing: {
    columns: ['年月', '房源', '房號', '房客姓名', '電話', '社群帳號ID', '月租金', '上期電表', '本期電表', '使用度數', '電費', '水費', '本月調整', '是否收電費', '應繳金額', '實繳金額', '未繳金額', '溢繳金額', '繳費狀態', '繳費日期', '收入合計', '支出合計', '本月淨額', '備註'],
    rows: (ym, query) => billingReportRows(ym, query).map(x => [x.ym, ...place(x), x.tenant_name, x.phone, x.social_id, x.rent, x.prev_reading ?? '', x.curr_reading ?? '', x.usage ?? '', x.electricity_fee ?? '', x.water_fee || 0, x.adjustment || 0, x.charge_electricity ? '是' : '否',
      x.due_amount, x.paid_amount, x.unpaid_amount, x.overpaid_amount, x.payment_status, x.paid_date || '', x.due_amount, 0, x.due_amount, x.note || '']),
  },
  unpaid: {
    columns: ['年月', '房源', '房號', '房客姓名', '應繳金額', '實繳金額', '未繳金額', '狀態'],
    rows: (ym, query) => billingReportRows(ym, query).filter(x => x.unpaid_amount > 0).map(x => [x.ym, ...place(x), x.tenant_name, x.due_amount, x.paid_amount, x.unpaid_amount, x.payment_status]),
  },
  account_items: {
    columns: ['月份', '日期', '房源', '房號', '房客姓名', '類型', '項目', '金額', '備註', '建立時間'],
    rows: (ym, query) => getAccountItems(query).map(x => [x.year_month, x.item_date || '', ...place(x), x.tenant_name, x.type === 'income' ? '收入' : '支出', x.category, x.amount, noteText(x, query.lang), x.created_at]),
  },
  deposits: {
    columns: ['月份', '房源', '房號', '房客', '類型', '金額', '備註', '建立時間'],
    rows: (ym, query) => getAccountItems(query).filter(x => ['簽約押金', '訂金', '退租押金', '押金抵欠款', '退租補收', '代墊退還'].includes(x.category)).map(x => [x.year_month, ...place(x), x.tenant_name, x.category, x.amount, noteText(x, query.lang), x.created_at]),
  },
  leases_expiring: {
    columns: ['房源', '房號', '房客', '開始日', '結束日', '剩餘天數', '月租', '押金', '狀態'],
    rows: (ym, query) => listRows(LEASE_PLACE_SELECT, [["l.status IN ('active','expiring')", true], ['l.end_date >= ?', today()], ['l.end_date <= ?', addDays(today(), 90)], ['l.property_id=?', query.property_id]], 'l.end_date')
      .map(x => [...place(x), x.tenant_name, x.start_date, x.end_date, dateDiff(today(), x.end_date), x.monthly_rent, x.deposit_amount, x.status]),
  },
  move_ins: {
    columns: ['房源', '房號', '房客', '開始日', '結束日', '月租', '押金', '狀態'],
    rows: (ym, query) => listRows(LEASE_PLACE_SELECT, [['l.start_date LIKE ?', `${ym}%`], ['l.property_id=?', query.property_id]], 'l.start_date')
      .map(x => [...place(x), x.tenant_name, x.start_date, x.end_date, x.monthly_rent, x.deposit_amount, x.status]),
  },
  move_outs: {
    columns: ['退租日期', '房源', '房號', '房客', '押金', '未繳租金', '未繳電費', '修繕扣款', '清潔費', '其他扣款', '其他收支', '實退金額', '房客補繳', '結算狀態'],
    rows: (ym, query) => listRows(MOVE_OUT_SELECT, [['mo.move_out_date LIKE ?', `${ym}%`], ['mo.property_id=?', query.property_id]], 'mo.move_out_date DESC').map(withItems)
      .map(x => [x.move_out_date, ...place(x), x.tenant_name, x.deposit_amount, ...Object.keys(MOVE_OUT_DEDUCTIONS).map(key => x[key]), x.items.map(item => `${item.label} ${item.type === 'give' ? '+' : '-'}${item.amount}`).join('、'), x.refund_amount, Math.max(0, -x.balance_amount), x.settlement_status]),
  },
  work_orders: {
    columns: ['日期', '完成日期', '房源', '房號', '類型', '內容', '備註', '費用', '狀態', '記到支出'],
    rows: (ym, query) => listRows(ORDER_SELECT, [[`${ORDER_DAY} LIKE ?`, `${ym}%`], ['rr.property_id=?', query.property_id]], `${ORDER_DAY} DESC, rr.id DESC`).map(serializeOrder).map(orderCells),
  },
  work_orders_open: {
    columns: ['日期', '完成日期', '房源', '房號', '類型', '內容', '備註', '費用', '狀態', '記到支出'],
    rows: (ym, query) => listRows(ORDER_SELECT, [["rr.status NOT IN (?,'已完成')", 'completed'], ['rr.property_id=?', query.property_id]], 'rr.date, rr.id').map(serializeOrder).map(orderCells),
  },
};
function reportData(type, query = {}) {
  if (!Object.hasOwn(REPORTS, type)) bad('報表類型無效');
  const ym = validYm(query.ym || query.year_month) ? (query.ym || query.year_month) : currentYm();
  return { type, ym, columns: REPORTS[type].columns, rows: REPORTS[type].rows(ym, query) };
}
app.get('/api/reports', (req, res) => res.json(reportData(req.query.type || 'monthly_billing', req.query)));

// Network information and persisted settings (existing IP/Tailscale contract retained).
// Bot Token 是密碼等級的資料：存在本機資料庫，API 回應一律遮蔽，只回「已設定」與末四碼。
function publicSettings() {
  const map = getSettingsMap();
  const token = map.telegram_bot_token || '';
  map.telegram_bot_token = '';
  map.telegram_bot_token_set = token ? '1' : '0';
  map.telegram_bot_token_hint = token ? `…${token.slice(-4)}` : '';
  return map;
}
const saveSetting = (key, value) => db.prepare('INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').run(key, String(value), now());
app.get('/api/settings', (req, res) => res.json(publicSettings()));
app.put('/api/settings', (req, res) => {
  const allowed = ['default_electricity_rate', 'electricity_rule', 'default_rent_due_day', 'theme', 'backup_location',
    'lease_notify_days', 'meter_remind_day', 'auto_backup', 'backup_time', 'backup_keep', 'telegram_enabled', 'telegram_chat_id', 'telegram_notify_time', 'telegram_include_names', 'telegram_lang', 'notice_contact'];
  const body = req.body || {};
  if (body.telegram_lang !== undefined && !['zh', 'en'].includes(body.telegram_lang)) bad('訊息語言無效');
  for (const [key, label] of [['telegram_notify_time', '通知'], ['backup_time', '備份']]) if (body[key] !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body[key]))) bad(`${label}時間格式應為 HH:MM`);
  if (body.backup_keep !== undefined && !(Number.isInteger(Number(body.backup_keep)) && Number(body.backup_keep) >= 1 && Number(body.backup_keep) <= 365)) bad('保留份數應為 1～365');
  const backupProblem = text(body.backup_location) ? platform.backups.locationProblem(text(body.backup_location)) : '';
  if (backupProblem) bad(backupProblem);
  for (const key of allowed) if (body[key] !== undefined) saveSetting(key, String(body[key]).trim());
  // Token 只在有輸入新值時才覆寫；要移除請明確傳 telegram_bot_token_clear。
  if (body.telegram_bot_token_clear) saveSetting('telegram_bot_token', '');
  else if (text(body.telegram_bot_token)) saveSetting('telegram_bot_token', text(body.telegram_bot_token));
  res.json(publicSettings());
});

// ---------------------------------------------------------------------------
// Telegram 通知：每天固定時間把「新出現／到了下一個提醒階段」的事項推播到手機。
// ---------------------------------------------------------------------------
const TELEGRAM_API_BASE = (platform.telegramApiBase || 'https://api.telegram.org').replace(/\/+$/, '');
async function telegramCall(method, payload, token = getSettingsMap().telegram_bot_token) {
  if (!token) bad('尚未設定 Telegram Bot Token');
  let response;
  try {
    response = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}), signal: AbortSignal.timeout(12000) });
  } catch (error) {
    // 不把原始錯誤往外丟：裡面可能帶有含 Token 的網址。
    throw new AppError(502, `無法連線到 Telegram（${error.name === 'TimeoutError' ? '連線逾時' : '網路錯誤'}），請稍後再試`);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    const description = String(data.description || '');
    const hint = response.status === 401 || response.status === 404 ? 'Bot Token 不正確'
      : /chat not found/i.test(description) ? '找不到這個 Chat ID，請先在 Telegram 對機器人按「開始」或傳一則訊息'
      : response.status === 403 ? '機器人被封鎖，或尚未跟機器人開始對話'
      : (description || `HTTP ${response.status}`);
    throw new AppError(502, `Telegram 回應錯誤：${hint}`);
  }
  return data.result;
}

// 同一件事的提醒階段：合約快到期只告知一次；累積欠租在滿兩個月、三個月…時各通知一次；
// 抄表每 3 天、未繳每週提醒一次。
function notificationStageKey(item, data) {
  const epochDays = dateDiff('2000-01-01', data.today);
  if (item.type === 'meter_due') return `${item.key}-${Math.floor(epochDays / 3)}`;
  if (item.type === 'unpaid') return `${item.key}-${Math.floor(epochDays / 7)}`;
  return item.key;
}
function telegramDigest(data, items, includeNames, lang) {
  const icons = { arrears: '🔴', lease_expiring: '⏰', lease_starting: '🔑', meter_due: '⚡', unpaid: '💰', month_check: '📋' };
  const en = lang === 'en' ? english() : null, month = Number(data.today.slice(5, 7)), day = Number(data.today.slice(8, 10)), bar = en ? ' | ' : '｜';
  const lines = [en ? `🏠 R.E.N.T reminders, ${EN_MONTHS[month - 1]} ${day}` : `🏠 R.E.N.T 通知 ${month}/${day}`];
  for (const item of items) {
    let detail = en ? en.list(item.detail || '') : item.detail || '';
    if (!includeNames && item.tenant_name) detail = detail.split(bar).filter(part => part !== item.tenant_name).join(bar);
    lines.push(`${icons[item.type] || '•'} ${en ? en.server(item.title) : item.title}${detail ? `\n　${detail}` : ''}`);
  }
  let message = '';
  let shown = 0;
  for (const line of lines) { if ((message + line).length > 3500) break; message += (message ? '\n' : '') + line; shown += 1; }
  if (shown < lines.length) message += en ? `\n…and ${lines.length - shown} more. Open R.E.N.T to see them.` : `\n…還有 ${lines.length - shown} 項，請開啟系統查看`;
  return message;
}
async function pushTelegramNotifications({ onlyNew = true } = {}) {
  const settings = getSettingsMap();
  if (!settings.telegram_bot_token || !text(settings.telegram_chat_id)) bad('請先設定 Telegram Bot Token 與 Chat ID');
  const data = buildNotifications();
  const staged = data.items.map(item => ({ item, stage: notificationStageKey(item, data) }));
  const fresh = onlyNew ? staged.filter(x => !db.prepare("SELECT 1 FROM notification_log WHERE key=? AND channel='telegram'").get(x.stage)) : staged;
  if (!fresh.length) return { sent: false, count: 0, pending_total: data.items.length };
  await telegramCall('sendMessage', { chat_id: text(settings.telegram_chat_id), text: telegramDigest(data, fresh.map(x => x.item), settings.telegram_include_names !== '0', settings.telegram_lang), disable_web_page_preview: true }, settings.telegram_bot_token);
  const log = db.prepare("INSERT INTO notification_log (key,channel,sent_at) VALUES (?, 'telegram', ?) ON CONFLICT(key) DO UPDATE SET sent_at=excluded.sent_at");
  transaction(() => fresh.forEach(x => log.run(x.stage, now())));
  return { sent: true, count: fresh.length, pending_total: data.items.length };
}
let telegramBusy = false;
async function telegramTick() {
  if (telegramBusy) return;
  const settings = getSettingsMap();
  if (settings.telegram_enabled !== '1' || !settings.telegram_bot_token || !text(settings.telegram_chat_id)) return;
  if (settings.telegram_last_run === today() || now().slice(11, 16) < (settings.telegram_notify_time || '09:00')) return;
  telegramBusy = true;
  try {
    await pushTelegramNotifications({ onlyNew: true });
    saveSetting('telegram_last_run', today());
    saveSetting('telegram_last_error', '');
  } catch (error) { saveSetting('telegram_last_error', `${now()} ${error.message}`); }
  finally { telegramBusy = false; }
}
app.post('/api/telegram/test', asyncRoute(async req => {
  const settings = getSettingsMap();
  const chatId = text(req.body?.chat_id) || text(settings.telegram_chat_id);
  if (!chatId) bad('請先輸入 Chat ID');
  const time = settings.telegram_notify_time || '09:00';
  await telegramCall('sendMessage', { chat_id: chatId, text: settings.telegram_lang === 'en' ? `✅ R.E.N.T: Telegram is set up\nReminders about unpaid rent, meter readings and rent checks will be sent here every day at ${time}.`
    : `✅ R.E.N.T：Telegram 通知設定成功\n之後每天 ${time} 會把欠租、抄表、收租檢查等提醒傳到這裡。` }, text(req.body?.token) || settings.telegram_bot_token);
  return { ok: true };
}));
// 找 Chat ID：使用者先在 Telegram 對機器人傳一則訊息，這裡列出最近跟機器人說過話的對象。
app.post('/api/telegram/detect-chat', asyncRoute(async req => {
  const updates = await telegramCall('getUpdates', { limit: 50, timeout: 0 }, text(req.body?.token) || getSettingsMap().telegram_bot_token);
  const chats = new Map();
  for (const update of Array.isArray(updates) ? updates : []) {
    const chat = (update.message || update.edited_message || update.channel_post || update.my_chat_member || {}).chat;
    if (chat && chat.id !== undefined) chats.set(String(chat.id), { id: String(chat.id), type: chat.type || '', name: chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || '' });
  }
  return { chats: [...chats.values()] };
}));
app.post('/api/telegram/send-now', asyncRoute(req => pushTelegramNotifications({ onlyNew: Boolean(req.body?.only_new) })));
app.get('/api/settings/network-info', (req, res) => res.json({ ...platform.networkInfo(req), settings: publicSettings() }));

// CSV exports. CSV is intentionally dependency-free and includes UTF-8 BOM for Excel.
function csvEscape(value) { const s = value === null || value === undefined ? '' : String(value); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
// 英文介面下載的檔案（網址帶 lang=en）：欄名、狀態、類型這些系統的字換成英文，使用者輸入的內容照原樣。
const CSV_WORDS = ['是否收電費', '繳費狀態', '狀態', '類型', '項目', '內容', '結算狀態', '記到支出', '房間狀態'];
function sendCsv(req, res, [filename, englishName], headers, rows) {
  if (req.query.lang === 'en') {
    const en = english(), words = headers.map(head => CSV_WORDS.includes(head));
    rows = rows.map(row => row.map((value, i) => (words[i] ? en.exact(value) : value)));
    headers = headers.map(en.exact);
    filename = englishName;
  }
  const lines = [headers.map(csvEscape).join(',')];
  rows.forEach(row => lines.push(row.map(csvEscape).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.send(`\uFEFF${lines.join('\r\n')}`);
}
const exportReport = (req, res, type, names) => {
  const report = reportData(type, req.query);
  sendCsv(req, res, names.map(name => `${name}_${report.ym}.csv`), report.columns, report.rows);
};
app.get('/api/export/billing', (req, res) => exportReport(req, res, 'monthly_billing', ['每月報帳', 'monthly-bills']));
app.get('/api/export/accounts', (req, res) => exportReport(req, res, 'account_items', ['收支明細', 'income-and-expenses']));
app.get('/api/export/report', (req, res) => { const type = req.query.type || 'monthly_billing'; exportReport(req, res, type, [`報表_${type}`, `report_${type}`]); });
app.get('/api/export/rooms', (req, res) => {
  const rows = listRows(ROOM_SELECT, [], 'p.name,r.name').map(room => decorateRoom(room)).map(x => [x.property_name, x.name, x.rent, x.current_tenant_name, x.phone, x.social_id, x.room_status_label, x.note]);
  sendCsv(req, res, ['房間清單.csv', 'rooms.csv'], ['房源', '房號', '月租金', '房客姓名', '電話', '社群帳號ID', '房間狀態', '備註'], rows);
});
app.get('/api/export/work-orders', (req, res) => {
  sendCsv(req, res, ['工務單.csv', 'work-orders.csv'], REPORTS.work_orders.columns, listRows(ORDER_SELECT, [], `${ORDER_DAY} DESC, rr.id DESC`).map(serializeOrder).map(orderCells));
});

// ---------------------------------------------------------------------------
// 完整備份／還原（JSON）。電腦版與雲端版格式相同，所以也用來把資料從電腦搬到雲端：
// 在電腦版下載備份檔 → 到雲端版的設定頁還原。備份檔含房客個資與 Telegram Token，請妥善保存。
// ---------------------------------------------------------------------------
// 以底線開頭的是平台自己的內部資料表（例如雲端版的登入紀錄），不屬於備份內容。
const dataTables = () => db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY rowid").all().map(x => x.name).filter(name => !/^(sqlite_|_)/.test(name));
function exportAllData() {
  const tables = {};
  for (const name of dataTables()) tables[name] = db.prepare(`SELECT * FROM "${name}"`).all();
  return { app: 'R.E.N.T', format: 1, schema_version: SCHEMA_VERSION, exported_at: now(), platform: platform.kind, tables };
}
function importAllData(backup) {
  if (!backup || backup.app !== 'R.E.N.T' || backup.format !== 1 || !backup.tables || typeof backup.tables !== 'object') bad('這不是 R.E.N.T 的備份檔');
  if (Number(backup.schema_version) > SCHEMA_VERSION) bad('備份檔來自較新版本的系統，請先更新這邊的程式再還原');
  const names = dataTables();
  const summary = {};
  transaction(() => {
    // 整批換資料時，表與表之間的關聯等全部寫完再一起檢查。
    db.exec('PRAGMA defer_foreign_keys = ON');
    for (const name of [...names].reverse()) db.prepare(`DELETE FROM "${name}"`).run();
    for (const name of names) {
      const rows = Array.isArray(backup.tables[name]) ? backup.tables[name] : [];
      const columns = db.pragma(`table_info(${name})`).map(x => x.name);
      const statements = new Map();
      for (const row of rows) {
        if (!row || typeof row !== 'object') bad(`備份檔的 ${name} 資料格式不正確`);
        const used = columns.filter(column => row[column] !== undefined);
        if (!used.length) continue;
        const key = used.join(',');
        if (!statements.has(key)) statements.set(key, db.prepare(`INSERT INTO "${name}" (${used.map(column => `"${column}"`).join(',')}) VALUES (${used.map(() => '?').join(',')})`));
        statements.get(key).run(...used.map(column => row[column]));
      }
      summary[name] = rows.length;
    }
    mergeWorkOrders(db); // 舊備份裡分開的清潔單一起合併成工務單
  });
  return summary;
}
app.get('/api/admin/export', (req, res) => {
  res.setHeader('Content-Disposition', `attachment; filename="rent-backup-${today()}.json"`);
  res.json(exportAllData());
});
app.post('/api/admin/import', asyncRoute(async req => {
  const body = req.body || {};
  if (body.confirm !== 'REPLACE') bad('還原會以備份檔取代目前「所有」資料，請確認後再執行');
  // 還原前先留一份目前資料的備份（電腦版寫到備份資料夾；雲端版有 Cloudflare 的時間點還原）。
  await platform.backups.beforeRestore(getSettingsMap());
  return { ok: true, imported: importAllData(body.backup) };
}));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || '伺服器錯誤', ...(err.data || {}) });
});

return { getSettingsMap, telegramTick, buildNotifications, pushTelegramNotifications, noteRequest, dataEpoch: () => dataEpoch, AppError };
};
