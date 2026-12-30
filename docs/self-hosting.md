# Set up your own copy of R.E.N.T

English | [繁體中文](self-hosting.zh-TW.md)

You will get your own web address. Your data, password and token stay in your own Cloudflare and GitHub accounts; the author of R.E.N.T cannot see them.

You need two free accounts, [Cloudflare](https://dash.cloudflare.com/sign-up) and [GitHub](https://github.com/signup). Setup is done once and is easier on a computer.

## 1. Cloudflare

1. Sign up and open the link in the verification email.
2. Open **Workers & Pages** in the menu. The first time, you are asked for a name, which becomes part of your address.
3. [Create a token with this link](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&name=RENT). It needs two permissions: Workers Scripts edit and Account Settings read. Copy the token. It is the key to your site, so don't share it with anyone.

## 2. GitHub

1. Sign in, open the [R.E.N.T repository](https://github.com/jim0204-project/R.E.N.T.-Rental-Estate-Notes-Tenants), then choose **Fork** and **Create fork**.
2. In your fork, open **Settings → Secrets and variables → Actions** and add two repository secrets:

   | Name | Value |
   | --- | --- |
   | `CLOUDFLARE_API_TOKEN` | the token you copied |
   | `APP_PASSWORD` | the password you want for signing in to R.E.N.T, at least 8 characters |

   This password is the only lock on your tenants' data, so choose one that is hard to guess.
3. Open the **Actions** tab and enable workflows. Choose **Deploy** on the left, and press **Enable workflow** if it is shown.
4. Press **Run workflow**. A green check mark appears after a few minutes.

## 3. Start using it

In Cloudflare, open **Workers & Pages** and then **rent** to find your address. Open it on your phone, sign in, and add it to the home screen. The same address works on a computer.

## Updates

When a new version is published, the app shows what changed. Choose **更新** (Update), **稍後** (Later) or **略過這版** (Skip this version).

- After you choose to update, your own GitHub Actions installs it, usually within 15 to 60 minutes. Your data is not touched.
- To update right away, open **Deploy** in your fork's Actions tab and press **Run workflow**.
- If you never choose to update, your site stays on its current version.
- If an update doesn't arrive, look at the latest **Deploy** run. GitHub can pause schedules in quiet repositories; **Enable workflow** turns them back on.

## Change the password

Edit the `APP_PASSWORD` secret in your fork, then press **Run workflow**. Every device has to sign in again.

To withdraw access, delete the token in Cloudflare.
