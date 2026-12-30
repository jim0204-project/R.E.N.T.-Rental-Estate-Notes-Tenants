# 架設自己的 R.E.N.T

[English](self-hosting.md) | 繁體中文

完成後你會有自己的網址。資料、密碼和權杖都只在你自己的 Cloudflare 與 GitHub 帳號裡，R.E.N.T 的作者看不到。

需要兩個免費帳號：[Cloudflare](https://dash.cloudflare.com/sign-up) 和 [GitHub](https://github.com/signup)。只要設定一次，用電腦操作比較方便。

## 1. Cloudflare

1. 註冊後，打開驗證信裡的連結。
2. 點選單的 **Workers & Pages**。第一次會請你取一個名稱，它會成為網址的一部分。
3. [用這個連結建立權杖](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&name=RENT)。需要兩個權限：Workers Scripts 編輯、Account Settings 讀取。建立後複製權杖。它等於你網站的鑰匙，不要給任何人。

## 2. GitHub

1. 登入後打開 [R.E.N.T 倉庫](https://github.com/jim0204-project/R.E.N.T.-Rental-Estate-Notes-Tenants)，按 **Fork** → **Create fork**。
2. 在你複製出來的倉庫，打開 **Settings → Secrets and variables → Actions**，新增兩個 repository secret：

   | 名稱 | 內容 |
   | --- | --- |
   | `CLOUDFLARE_API_TOKEN` | 剛才複製的權杖 |
   | `APP_PASSWORD` | 你想用的 R.E.N.T 登入密碼，至少 8 個字 |

   這組密碼是保護房客資料的唯一一道鎖，請用不容易猜到的。
3. 打開 **Actions** 分頁，啟用 workflows。左邊選 **Deploy**，有看到 **Enable workflow** 就按下去。
4. 按 **Run workflow**，幾分鐘後出現綠色勾勾就完成了。

## 3. 開始使用

在 Cloudflare 打開 **Workers & Pages** → **rent**，就能看到你的網址。用手機打開、登入，再加到主畫面。電腦也用同一個網址。

## 更新

有新版時，畫面會跳出通知並列出改了什麼，可以選「更新」「稍後」或「略過這版」。

- 按「更新」後，由你自己的 GitHub Actions 安裝，通常 15 分鐘到 1 小時內完成，資料不受影響。
- 想馬上更新：到你倉庫的 Actions → **Deploy** → **Run workflow**。
- 不按更新，網站就一直維持現在的版本。
- 等很久沒更新，就看最近一次 **Deploy** 的執行結果。GitHub 可能會暫停很久沒動靜的倉庫排程，按 **Enable workflow** 就會恢復。

## 更換登入密碼

在你的倉庫修改 `APP_PASSWORD` 這個 secret，再按一次 **Run workflow**。每台裝置都要重新登入。

想收回權限時，到 Cloudflare 把權杖刪掉即可。
