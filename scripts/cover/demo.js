// 做介紹圖用的示範系統：全新的暫存資料庫＋假資料，不會碰到真正的資料。由 make.js 啟動。
// 用法：node demo.js zh|en <埠號> <暫存資料夾>
const path = require('path');
const [lang, port, dir] = process.argv.slice(2), root = path.join(__dirname, '..', '..'), base = `http://127.0.0.1:${port}`;
require('./clock');
Object.assign(process.env, { APARTMENT_DB_PATH: path.join(dir, `demo-${lang}.db`), PORT: port, RENT_CLOUD_BACKUP_DIR: path.join(dir, 'backup'), TELEGRAM_API_BASE: 'http://127.0.0.1:9' });
process.chdir(root);
require(path.join(root, 'server.js'));

const ENGLISH = ['Alex Wang', 'Mei Chen', 'Leo Lin', 'Tina Chang', 'Ken Lee', 'Amy Huang', 'Eric Wu', 'Joy Liu', 'Carol Tsai', 'Ryan Yang', 'Sue Chou', 'Jack Hsu', 'Cindy Cheng', 'Ming Hsieh', 'Grace Hung'];
const call = async (url, method = 'GET', body) => {
  const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${url}: ${JSON.stringify(data)}`);
  return data;
};
async function seed() {
  for (let i = 0; i < 40; i += 1) { try { await call('/api/health'); break; } catch { await new Promise(r => setTimeout(r, 250)); } }
  const houses = [
    { name: '幸福大樓', english: 'Maple House', englishNote: '1. Please pay with the rent by Jan 10\n2. Send a screenshot after the transfer\n3. Garbage truck: Mon, Wed, Fri at 7 pm', rooms: '201-206 301-306', note: '1. 電費請於 1/10 前連同房租一起繳\n2. 匯款後請截圖傳給管理員\n3. 垃圾車：每週一、三、五晚上 7 點',
      tenants: [['201', '王小明', 7500], ['202', '陳美玲', 8000], ['203', '林志豪', 7500], ['204', '張雅婷', 8500], ['205', '李建宏', 7500], ['206', '黃淑芬', 9000], ['301', '吳宗翰', 7800], ['302', '劉怡君', 8200], ['303', '蔡佳蓉', 7800], ['305', '楊承恩', 8800], ['306', '周思妤', 9200]] },
    { name: '陽光套房', english: 'Sunny Court', englishNote: 'Rent is due by the 5th. Thank you.', rooms: '101-106', note: '房租每月 5 日前繳清，謝謝配合',
      tenants: [['101', '許家豪', 6500], ['102', '鄭心怡', 6800], ['103', '謝明哲', 6500], ['105', '洪詩涵', 7000]] },
  ];
  let n = 0;
  for (const house of houses) {
    const property = await call('/api/properties', 'POST', { name: lang === 'en' ? house.english : house.name, electricity_rate: 5, notice_text: lang === 'en' ? house.englishNote : house.note });
    // 公告單的標題固定是中文；欄名可以自己改，英文版示範改成英文的樣子。
    if (lang === 'en') await call(`/api/properties/${property.id}`, 'PUT', { notice_style: { cols: [['room', 'Room'], ['prev', 'Previous'], ['curr', 'Current'], ['usage', 'Used'], ['fee', 'Amount'], ['note', 'Note']].map(([k, h]) => ({ k, h })) } });
    await call(`/api/properties/${property.id}/rooms/batch`, 'POST', { names: house.rooms });
    const rooms = (await call('/api/rooms')).filter(room => room.property_id === property.id);
    for (const [name, tenant, rent] of house.tenants) {
      const room = rooms.find(r => r.name === name), month = 2 + (n % 8);
      n += 1;
      await call(`/api/rooms/${room.id}/contract`, 'PUT', { tenant_name: lang === 'en' ? ENGLISH[n - 1] : tenant, phone: `09${String(10000000 + n * 7654321).slice(0, 8)}`, start_date: `2026-${String(month).padStart(2, '0')}-01`,
        end_date: n === 3 ? '2027-01-15' : `2027-${String(month).padStart(2, '0')}-${month === 2 ? 28 : 30}`, monthly_rent: rent, deposit_amount: rent * 2, rent_due_day: 5 });
    }
    // 11–12 月用電（1 月收費）：陽光套房留兩間還沒抄，首頁才看得到提醒。
    for (const [i, room] of rooms.entries()) {
      if (house.name === '陽光套房' && i >= 4) continue;
      const prev = 3200 + i * 517 + n * 3, used = 96 + ((i * 37 + n * 11) % 190);
      await call('/api/electricity-readings', 'POST', { room_id: room.id, ym: '2027-01', prev_reading: prev, curr_reading: prev + used, reading_date: '2026-12-28' });
    }
    // 12 月房租：大部分繳了，一間繳一半，兩間還沒繳。
    const bills = (await call(`/api/billing?ym=2026-12&property_id=${property.id}`)).rows.filter(row => row.due_amount > 0);
    for (const [i, bill] of bills.entries()) {
      const amount = i % 5 === 3 ? 0 : i % 7 === 5 ? 4000 : bill.due_amount;
      if (amount) await call(`/api/billing/${bill.id}/payments`, 'POST', { amount, payment_date: `2026-12-0${1 + (i % 5)}`, method: i % 2 ? 'cash' : 'transfer' });
    }
    if (house.name === '幸福大樓') {
      const id = name => rooms.find(r => r.name === name).id;
      await call('/api/work-orders', 'POST', { room_id: id('203'), type: 'repair', title: '冷氣不冷', note: '已約師傅週三上午' });
      await call('/api/work-orders', 'POST', { room_id: id('304'), type: 'cleaning', title: '退租後清潔' });
      await call('/api/work-orders', 'POST', { room_id: id('302'), type: 'repair', title: '換熱水器', cost: 6500, status: 'completed', date: '2026-12-12', note: '水電行' });
      await call('/api/accounts', 'POST', { room_id: id('201'), type: 'expense', category: '清潔費', amount: 1200, year_month: '2026-12', note: '公共區域清潔' });
    }
  }
  await call('/api/settings', 'PUT', { notice_contact: lang === 'en' ? 'Manager: Mr. Chen　LINE: rent-demo' : '管理員 陳先生　LINE：rent-demo' });
  console.log('ready');
}
seed().catch(error => { console.error('seed failed', error.message); process.exit(1); });
