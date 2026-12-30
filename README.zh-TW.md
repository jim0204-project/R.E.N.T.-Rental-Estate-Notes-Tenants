<img src="public/icon-192.png" alt="R.E.N.T 圖示" width="96">

# R.E.N.T 套房管理系統

**R**ental **E**state, **N**otes & **T**enants

[English](README.md) | 繁體中文

用手機或電腦管理出租套房：合約、電費抄表、每月對帳、維修和提醒。系統放在你自己的免費 Cloudflare 帳號，不用月費，家裡的電腦也不用開著。

## 可以做什麼

- **房間與合約**：入住、續約、退租，押金、最後一期電費和其他款項自動結算。
- **電費抄表**：輸入本期度數，用電和金額馬上算好；可以印出整棟的 A4 公告單，有 10 種樣式。
- **每月對帳**：誰繳了、誰沒繳清一目了然；可以用轉帳截圖核對金額，照片只在你自己的裝置上辨識。
- **工務單**：維修、清潔，費用自動記成支出。
- **提醒**：欠租、合約快到期、該抄表了，畫面上提醒，也可以用 Telegram 通知。
- **報表**：每月收支、欠費、押金，可匯出 CSV。
- **房東模式**：只看出租狀況與收款進度，不能修改。

## 使用自己的一份

每個人用自己的免費 Cloudflare 帳號架設一份。資料、密碼和權杖都只在你自己的帳號和裝置裡，作者看不到。

這裡發布新版時，你的畫面會跳出通知並列出改了什麼，要不要更新由你決定。

**[架設自己的一份](docs/self-hosting.zh-TW.md)**

操作方式請看[使用手冊](docs/manual.zh-TW.md)。

## 自動備份

| 使用的地方 | 備份方式 |
| --- | --- |
| iPhone、iPad | 用內建的「捷徑」App 每天自動存到你選的資料夾，例如 iCloud 雲碟。步驟在 App 的備份頁。 |
| 電腦的 Chrome 或 Edge | 選一次資料夾（本機硬碟、iCloud 雲碟或 Google 雲端硬碟），開著時每天存一份。 |
| Android 的 Chrome | 同上，選手機裡的資料夾。 |
| Windows 背景備份 | 選用。在電腦安裝 R.E.N.T，再點兩下 `雲端備份設定.cmd`，不用開網頁也會備份。 |

備份檔含房客個資。可以設定備份密碼，之後的備份檔都會加密（AES-256-GCM）；預設不加密。忘記密碼就無法還原。

## Windows 本機版

不用 Cloudflare 也可以只裝在一台 Windows 電腦上：在這個頁面下載 ZIP，解壓縮後點兩下 `install-rent.cmd`。需要 [Node.js 22](https://nodejs.org/)，沒有的話安裝時會問你要不要裝。

本機版沒有登入密碼，能連到這台電腦 7878 port 的裝置都能操作。要更新時再點兩下 `install-rent.cmd`，它會列出改了什麼並先問過你。

## 開發

```
npm install
npm start                # 本機版，http://localhost:7878
npm run cloud:dev        # 在這台電腦模擬雲端版；先在 .dev.vars 寫 APP_PASSWORD=...
npm run lint
npm test                 # 測試本機版
npm run test:cloud       # 同一套測試跑在雲端版
npm run release -- "這版改了什麼"
```

`npm run release` 會跑完全部測試，並檢查每個檔案有沒有個資。全部通過才會提高版本號、提交並推送。別人的網站要等他自己按更新才會換版。

| 資料夾 | 內容 |
| --- | --- |
| `core/` | 商業邏輯、API 與資料表，兩個版本共用 |
| `cloud/` | Cloudflare Worker：登入、資料庫（SQLite Durable Object）、更新與備份 |
| `server.js`、`db.js` | 本機版（Express ＋ better-sqlite3） |
| `public/` | 電腦、手機與房東模式的畫面 |
| `scripts/` | 安裝輔助、背景備份、測試與發布 |

照片文字辨識使用 [Tesseract.js](https://github.com/naptha/tesseract.js)（Apache-2.0）。
