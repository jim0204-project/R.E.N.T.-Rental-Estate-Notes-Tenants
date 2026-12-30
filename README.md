<img src="public/icon-192.png" alt="R.E.N.T icon" width="96">

# R.E.N.T

**R**ental **E**state, **N**otes & **T**enants

English | [繁體中文](README.zh-TW.md)

Manage rental rooms from your phone or computer: contracts, electricity meters, monthly bills, repairs and reminders. It runs on your own free Cloudflare account, so there is no monthly fee and nothing to keep switched on at home.

The app's interface is in Traditional Chinese and follows how rooms are commonly let in Taiwan, such as meter readings every two months.

## What it does

- **Rooms and contracts**: move-in, renewal and move-out, with the deposit, last electricity bill and other items settled for you.
- **Meters**: enter this period's reading and the usage and amount are calculated. Prints an A4 notice for the building in ten styles.
- **Monthly bills**: see who has paid and who is short. Payments can be checked against a transfer screenshot, which is read on your own device.
- **Work orders**: repairs and cleaning, with costs recorded as expenses.
- **Reminders**: unpaid rent, contracts about to end and meters to read, in the app and by Telegram.
- **Reports**: monthly income and expenses, arrears and deposits, with CSV export.
- **Owner view**: a read-only page with occupancy and collection progress.

## Use your own copy

Everyone runs their own copy on a free Cloudflare account. Data, passwords and access tokens stay in your accounts and on your devices; the author cannot see them.

When a new version is published here, your app shows what changed and lets you choose whether to update.

**[Set up your own copy](docs/self-hosting.md)**

## Automatic backup

| Where you use it | How it backs up |
| --- | --- |
| iPhone, iPad | A daily automation in Apple's Shortcuts app saves a backup to the folder you choose, such as iCloud Drive. The steps are on the app's backup page. |
| Chrome or Edge on a computer | Choose a folder once, on your disk or in iCloud Drive or Google Drive. A backup is saved each day while the app is open. |
| Chrome on Android | The same, with a folder on the phone. |
| Windows, in the background | Optional. Install R.E.N.T on the computer, then open `雲端備份設定.cmd`. Backups are made without opening the app. |

Backup files contain tenants' personal details. You can set a backup password, which encrypts every new backup file (AES-256-GCM). It is off by default, and a forgotten password cannot be recovered.

## Local version for Windows

R.E.N.T can also run on one Windows computer without Cloudflare. Download the ZIP from this page, extract it and open `install-rent.cmd`. It needs [Node.js 22](https://nodejs.org/) and offers to install it.

The local version has no sign-in: any device that can reach the computer on port 7878 can use it. To update, open `install-rent.cmd` again; it lists what changed and asks first.

## Development

```
npm install
npm start                # local version, http://localhost:7878
npm run cloud:dev        # cloud version on this computer; put APP_PASSWORD=... in .dev.vars
npm run lint
npm test                 # local version
npm run test:cloud       # the same tests against the cloud version
npm run release -- "What changed"
```

`npm run release` runs every test and checks all files for private data. Only if everything passes does it raise the version, commit and push. Other people's copies wait until their owners choose to update.

| Folder | Contents |
| --- | --- |
| `core/` | Business rules, API and database schema, shared by both versions |
| `cloud/` | Cloudflare Worker: sign-in, storage in a SQLite Durable Object, updates and backups |
| `server.js`, `db.js` | Local version (Express and better-sqlite3) |
| `public/` | Desktop, phone and owner pages |
| `scripts/` | Installer helpers, background backup, tests and release |

More detail, in Chinese: [user manual](docs/manual.zh-TW.md).

Text recognition uses [Tesseract.js](https://github.com/naptha/tesseract.js) (Apache-2.0).
