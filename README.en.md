<img src="R.E.N.T%20%E5%B0%81%E9%9D%A2%E5%9C%96%20English.png" alt="R.E.N.T, a rental room manager: free to use, and your data stays yours">

# R.E.N.T

**R**ental **E**state, **N**otes & **T**enants

[繁體中文](README.md) | English

**Free to use, with your data kept in your own account.**

Manage rental rooms from your phone or computer: contracts, electricity meters, monthly bills, repairs and reminders.

The interface is available in English and Traditional Chinese (switch it in Settings or on the sign-in page). The printed electricity notice, CSV files and Telegram messages can be in either language too. It follows how rooms are commonly let in Taiwan, such as meter readings every two months.

## Free

- Open source under the [MIT License](LICENSE).
- No charge, no monthly fee and no paid features.
- It runs on the free plans of Cloudflare and GitHub, web address included. There is no server to buy and nothing to keep switched on at home.
- Cloudflare's free allowance is estimated to cover about 2,000 rooms. If a day's allowance runs out, the site pauses until it resets at 00:00 UTC; you are not charged.

## Your data stays with you

- Tenant records, passwords and access tokens stay in your own accounts. The author cannot see or reach them.
- Back up automatically every day to a folder you choose: iCloud, Google Drive, your phone or your computer's disk.
- Backup files can be encrypted with a password, and you can download all your data at any time.
- You decide whether to update. The app lists what changed, and nothing is installed until you agree.

**[Set up your own copy](docs/self-hosting.md)** | [User manual](docs/manual.md)

## What it does

- **Rooms and contracts**: move-in, renewal and move-out, with the deposit, last electricity bill and other items settled for you.
- **Meters**: enter this period's reading and the usage and amount are calculated. Prints an A4 notice for the building in ten styles.
- **Monthly bills**: see who has paid and who is short. Payments can be checked against a transfer screenshot, which is read on your own device.
- **Work orders**: repairs and cleaning, with costs recorded as expenses.
- **Reminders**: unpaid rent, contracts about to end and meters to read, in the app and by Telegram.
- **Reports**: monthly income and expenses, arrears and deposits, with CSV export.
- **Owner view**: a read-only page with occupancy and collection progress.

## A look inside

Click the picture for full size. The screens show demo data.

<p align="center"><a href="R.E.N.T%20%E4%BB%8B%E7%B4%B9%E5%9C%96%20English.png"><img src="R.E.N.T%20%E4%BB%8B%E7%B4%B9%E5%9C%96%20English.png" width="560" alt="R.E.N.T introduction: phone screens, features, the electricity notice, the owner view and why it is free"></a></p>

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
npm run release -- "What changed, in Chinese" --en "What changed, in English"
```

`npm run release` runs every test and checks all files for private data. It also checks that the documents and pictures exist in both languages, and redraws the introduction pictures. Only if everything passes does it raise the version, commit and push. Other people's copies wait until their owners choose to update.

| Folder | Contents |
| --- | --- |
| `core/` | Business rules, API and database schema, shared by both versions |
| `cloud/` | Cloudflare Worker: sign-in, storage in a SQLite Durable Object, updates and backups |
| `server.js`, `db.js` | Local version (Express and better-sqlite3) |
| `public/` | Desktop, phone and owner pages |
| `scripts/` | Installer helpers, background backup, tests and release |

More detail: [user manual](docs/manual.md).

## License

[MIT](LICENSE): you may use, change and share it, including commercially, as long as you keep the license notice. It is provided as is, without warranty.

Text recognition uses [Tesseract.js](https://github.com/naptha/tesseract.js), licensed under [Apache-2.0](public/vendor/tesseract/LICENSE).
