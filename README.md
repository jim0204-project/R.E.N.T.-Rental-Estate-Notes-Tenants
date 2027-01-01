<img src="R.E.N.T%20%E5%B0%81%E9%9D%A2%E5%9C%96.png" alt="R.E.N.T 套房管理系統：免費使用，資料自己存">

# R.E.N.T 套房管理系統

**R**ental **E**state, **N**otes & **T**enants

繁體中文 | [English](README.en.md)

**免費使用，資料存在你自己的帳號裡。**

用手機或電腦管理出租套房：合約、電費抄表、每月對帳、維修和提醒。

## 免費

- 開放原始碼，採用 [MIT 授權](LICENSE)。
- 不收費、沒有月費，也沒有要另外付錢才能用的功能。
- 用 Cloudflare 和 GitHub 的免費方案就能運作，附網址，不用買主機，家裡的電腦也不用開著。
- Cloudflare 的免費額度估計可以用到約 2,000 間房（[怎麼算的](docs/manual.zh-TW.md#免費額度可以用到幾間房)）。超過當天額度只會暫停到隔天早上 8 點，不會自動收費。

## 資料自己存

- 房客資料、登入密碼和權杖都在你自己的帳號裡，作者看不到，也拿不到。
- 每天可以自動備份到你選的資料夾：iCloud、Google 雲端硬碟、手機或電腦硬碟。
- 備份檔可以設密碼加密，也能隨時下載全部資料，想搬走就搬走。
- 要不要更新由你決定。有新版時畫面會列出改了什麼，不按更新就不會動。

**[開始架設自己的一份](docs/self-hosting.zh-TW.md)** ｜ [使用手冊](docs/manual.zh-TW.md)

## 可以做什麼

- **房間與合約**：入住、續約、退租，押金、最後一期電費和其他款項自動結算。
- **電費抄表**：輸入本期度數，用電和金額馬上算好；可以印出整棟的 A4 公告單，有 10 種樣式。
- **每月對帳**：誰繳了、誰沒繳清一目了然；可以用轉帳截圖核對金額，照片只在你自己的裝置上辨識。
- **工務單**：維修、清潔，費用自動記成支出。
- **提醒**：欠租、合約快到期、該抄表了，畫面上提醒，也可以用 Telegram 通知。
- **報表**：每月收支、欠費、押金，可匯出 CSV。
- **房東模式**：只看出租狀況與收款進度，不能修改。
- **中文／英文**：介面在設定頁切換，每台裝置各自記住；公告單、匯出的 CSV、Telegram 訊息也都能用英文。

## 介紹圖

點圖可以看原尺寸；畫面是示範資料。

<p align="center"><a href="R.E.N.T%20%E4%BB%8B%E7%B4%B9%E5%9C%96.png"><img src="R.E.N.T%20%E4%BB%8B%E7%B4%B9%E5%9C%96.png" width="560" alt="R.E.N.T 套房管理系統介紹圖：手機畫面、功能、電費公告單、房東模式與免費的原因"></a></p>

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
npm run release -- "這版改了什麼" --en "What changed"
```

`npm run release` 會跑完全部測試，並檢查每個檔案有沒有個資、說明和圖片是不是中英文都有，再重做介紹圖。全部通過才會提高版本號、提交並推送。別人的網站要等他自己按更新才會換版。

| 資料夾 | 內容 |
| --- | --- |
| `core/` | 商業邏輯、API 與資料表，兩個版本共用 |
| `cloud/` | Cloudflare Worker：登入、資料庫（SQLite Durable Object）、更新與備份 |
| `server.js`、`db.js` | 本機版（Express ＋ better-sqlite3） |
| `public/` | 電腦、手機與房東模式的畫面 |
| `scripts/` | 安裝輔助、背景備份、測試與發布 |

## 授權

[MIT 授權](LICENSE)：可以自由使用、修改、散布，商業用途也可以，只要保留授權聲明。軟體依現況提供，不附任何保證。

照片文字辨識使用 [Tesseract.js](https://github.com/naptha/tesseract.js)，採用 [Apache-2.0](public/vendor/tesseract/LICENSE) 授權。
