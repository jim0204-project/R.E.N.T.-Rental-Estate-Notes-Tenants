# R.E.N.T user manual

English | [繁體中文](manual.zh-TW.md)

To set up a copy, see [Set up your own copy of R.E.N.T](self-hosting.md).

## Everyday use (computer)

Everything about letting rooms is on two pages:

- **Rooms**: one row per room, grouped by property.
  - **Vacant room** → **Move in**. The tenant and the contract are filled in on one form.
    - If you took the first month's rent at signing, tick **First month's rent received**. For example, a contract signed on 12/25 and starting on 1/1 covers 1/1–1/31, so it is recorded as a payment on the January bill, received on 12/25. If you were not paid then, leave it unticked and come back later by clicking the tenant's name. Untick it to undo a mistake.
  - **Occupied room** → **Move out**. The last meter reading is filled in for you. Enter the reading on the move-out day to get the last electricity bill, then add unpaid rent, repair costs and cleaning. You can add as many other items as you need, such as rent for the last few days or an allowance for the tenant. Each item is from the tenant's side: money the tenant receives (the deposit, anything you agreed to give) or money the tenant pays (unpaid rent, electricity, cleaning). The form lists every item and the total. A positive total is paid to the tenant and may be more than the deposit; a negative total is collected from the tenant on the spot. **Complete move-out** ends the contract, records the amounts taken from the deposit as payments, and opens a cleaning order, plus a repair order if you deducted repair costs.
  - **Any room** → **Work orders**. Repairs, cleaning, inspections and other jobs share one form; choose the type inside. The button shows how many are still open. You can log a job first and leave the cost empty. When it is finished, press **Done** and fill in the cost, completion date and notes; you can still edit them later. The cost counts as an expense in the month the job was completed. A vacant room's status follows along: to repair, to clean, ready to let.
  - Click a tenant's name to edit the contract or the tenant. Click a room number for details, and to edit or delete the room.
  - **You don't need to renew a contract that ends.** Until you record a move-out, the tenant is still living there and rent is billed every month. Use **Renew** in the room details only to change the rent or deposit.
  - For a new building, use **+ Add property**, then **+ Add rooms** on its row. You can enter a range such as `201-205`.
- **Payments and reductions**:
  - When money comes in, press **+ Payment** on the **Monthly bill** row, or **Add income or expense** on the home page and choose rent. Both do the same thing and are recorded on that room's bill for that month.
  - The next unpaid period is chosen for you and the amount is checked. For example, if the contract starts on 6/15 and 6/15–7/14 was paid at signing, the next payment is for 7/15–8/14. To enter an older payment, change the period and the payment date.
  - To correct a payment, click the number of payments on the monthly bill, or **Edit** in the room's payment list. The amount, date and period can all be changed.
  - If you agree to accept less, tick the option to accept the lower amount when recording the payment, press **Waive the rest** beside the unpaid amount, or enter a figure such as `-2000` under **Adjustment**. Only that month changes; the contract rent stays the same.
  - If one tenant leaves and another arrives in the same month, each has a separate bill with separate payments, arrears and electricity. Electricity for the period belongs to whoever lived there on the day the meter was read.
- **Notes**: room notes and tenant notes are separate. A note mark appears beside the room number or tenant's name; click the number or name to read it.
- **Move-in defaults**: the deposit is two months' rent, the end date is one year minus a day after the start, and rent is due on the 25th. You can change all of them.
- **Month-end check**: on the last day of each month, every room that owes rent is checked and the unpaid ones are listed. You are also told when everything is paid. Anything still unpaid keeps being reported until the 5th of the next month. With Telegram set up, the result is sent to your phone.
- **Tenants**: the full list, current and past. Click a name to see the rooms and contract periods. Tenants become past tenants when they move out.

**Adding a tenant who has lived there for a long time.** Always enter the meter reading from the move-in day as the starting reading. If the tenant moved in more than one period (two months) ago and there is no reading for the previous period, the starting reading is not used as the previous reading, because that electricity has probably been paid already. The meter page shows **Enter previous**; type the last reading that was already billed. If the tenant moved in during this period, the starting reading is used automatically, and if the meter was read before you added the contract, the bill is worked out when you save. For rent, tick **Earlier rent was already received; skip it** on the contract form and choose the first period to count. Earlier periods are neither unpaid nor recorded as income. If you have already been paid for the current period, choose the current period, save, and then record the payment with its real date. Choose the next period only if you don't need an income record. You can also skip a single period: on a computer, tick it in the billing list of the room details; on a phone, tick it under **Details** on that bill. Untick it to count it again.

**Past tenants can still be edited**: on a phone, open **Tenants (including past)** at the top of **Rooms**; on a computer, press **Edit** on the **Tenants** page.

The phone works the same way: tap a room number under **Rooms**, and move-out and work orders are at the top. Results of past move-outs are under **Move-outs** (on a phone, inside **More**).

## Two views: manager and owner

The **Manager | Owner** switch is at the top right of every page, and also under **More** on a phone.

- **Manager**: everything, including contracts, meters, bills, payments, payment checks, reports and settings.
- **Owner** (`/landlord`): shows two things and cannot change any data.
  - **Occupancy**: how many rooms are let, which ones are not, and contracts ending within 30 days.
  - **Collection**: received and due this month with a percentage, unpaid rooms with amounts and days overdue, progress by property, and arrears from earlier months.
  - **All rooms** shows one tile per room: paid, to pay, overdue, nothing due or vacant. Tap a room for the tenant, phone number, contract end date and this month's bill.
  - You can go back to earlier months. The page refreshes every 5 minutes while it is open, so new payments appear by themselves.
- Each device remembers the view it used last, so an owner's phone can always open in the owner view.
- **To pay** means the due day has not passed. **Overdue** means it has passed and the bill is not fully paid, the same rule as in the manager view.
- In the owner view, received plus unpaid equals due. Overpayments are listed separately.
- The view is a way of showing things, not a permission. Anyone who can open the site can switch back to the manager view.

## English and Chinese interface

- On a computer, open **Settings → Preferences**. On a phone, open **More → Settings**. You can also switch at the bottom of the sign-in page. Each device remembers its own choice; the default is Chinese.
- Only the app's own text changes. Names, notes and anything else you typed stay as they are. 
- **CSV files** use the interface language of the device you export from.
- **Electricity notice**: choose the language on the notice page. Each property remembers its own; until you choose, it follows the interface. Column names and text you typed are printed as they are.
- **Telegram**: choose **Message language** in the Telegram settings.

## Main rules

- **Contract**: each room has a signing date, start date, end date, rent, deposit, starting electricity reading, water method and an **emergency contact** (name, phone, relationship).
- **Rent**: each period starts on the contract's start day. Rooms are billed monthly during the contract. Vacant rooms and months outside a contract are not billed. If a contract ends without a move-out, it continues and is billed every month until the tenant leaves.
- **Electricity**: meters are read at the end of even months and billed in odd months. The charge is (current reading − previous reading) × price, 5 dollars per kWh by default and set for each property.
  The previous reading is filled in from the last period. For a new tenant's first period it is the contract's starting reading, unless the contract was added more than one period late.
  Previous readings that were filled in automatically are locked (🔒, and Tab and Enter skip them), so they aren't overwritten by accident. Click the lock or the number to read why, and confirm to change it. Readings you typed yourself are not locked.
  Tick boxes respond only when you click the box itself, not the text beside it, on both computer and phone.
- **Water**: not charged by default. It can be a **Fixed amount**, billed monthly with the rent, or **By water meter**, which uses a starting reading and the property's price per unit and is billed with electricity.
- **Reading meters**: enter the current reading on the monthly bill page, in **Quick meter entry**, or under **Meters** on a phone.
- **Light and dark**: on a computer and in the owner view, switch at the top right. On a phone, it is at the top of **More**: same as phone, light or dark. Each device remembers its own choice.
- **Electricity notice**: **Print notice** on the computer's meter page, or the notice button under **Meters** on a phone, makes an A4 notice for the period with the room, previous and current readings, usage, amount and notes. Current readings have a yellow background. It always fits one sheet: many rooms are made smaller or split into columns, few rooms are made larger, and your message fills the space left. The title and message can have their own size, colour and pictures, such as a LINE QR code, and you can format just the selected part of the message. Each property keeps its own settings; the contact line is shared. Print it, save it as PDF, or save it as a picture (on a phone, straight to your photos). There are ten styles, the first being the original. **Table contents** lets you choose what each column shows (room, readings, price, electricity, water, due date, tick box and more) and rename it, and choose what each row shows: a room, the total, a blank line, your own text or nothing. You can copy the style and columns to every property.
- **Water meters**: choose **By water meter** in the contract. The price per unit is shared by the whole property and is set with **Edit property** on the **Rooms** page (on a phone, ✎ beside the property name). Enter readings under **Water meters** on the computer's meter page, or under **Meters** on a phone. Water is charged only in periods with a reading. A period without one is not charged, and the next reading continues from the last, so you can read water meters at any interval. A room that pays Taipower directly and only has its water meter read is not counted as waiting for a reading.
- **Rooms that pay Taipower directly, such as shops**: the electricity setting in the contract or room form has two choices. **Sub-meter** means you read the meter and charge the tenant. **Taipower bill** means the tenant pays the power company. With a Taipower bill you can still enter a starting reading and log the reading on each bill under **Taipower readings** (at the bottom of **Meters** on a phone; above the list on the computer's meter page, or in the room details). Several periods can be entered at once. These readings are a record only. They don't appear in income, reports or the notice, and the room is not counted as waiting for a reading.
  Vacant rooms are listed with the others and should be read too. Only the reading is kept, nothing is charged, and it becomes the next tenant's previous reading.
- **Reminders**: rent unpaid for two months in total, rent unpaid after the due day during a contract, and meters to read from the 25th of even months. A contract about to end is mentioned once, 30 days ahead (you can change this; 0 turns it off).
  Tenants who stay on after their contract ends are reported only when two months are unpaid, though the month-end check still lists them.
  Reminders appear in the bell and home page on a computer, on the phone's home page, as tray messages in the local version, and daily by Telegram if set up.
- **Check a payment**: on the monthly bill page, and on the phone's home and bills pages. Choose a transfer screenshot (from your photos or a folder; on a computer you can also drag it in or paste with Ctrl+V), or paste the text of a transfer message. The amount is found for you. Choose the room and month to see whether it is paid exactly, short or over, and record the payment from there.
  Pictures are read only in your own browser, with the open-source Tesseract in `public/vendor/tesseract/`. They are not uploaded or stored.
  Please check the result. You can correct the amount, and other numbers found in the text are listed for you to pick.
- **Backup (local version)**: under **Settings → Backup**, set the daily time (03:00 by default; a missed backup is made at the next start), the folder and how many to keep, or press **Back up now**.
  You can also download a full backup file (JSON) and restore from one. Use these to move data between the local and cloud versions.

## Telegram

Under **Settings → Telegram**: create a bot with @BotFather and copy its token → paste it in → press **Start** in the chat with your bot → **Find Chat ID** → **Save** → **Send a test message**.
The token is kept only in your own database and is never shown again by the app or its API. Messages can be in English or Chinese.

## Backup and restore (cloud version)

- **Automatic backup to a folder**: on a computer, under **Settings**; on a phone, under **More → Backup**. On computers and Android, use Chrome or Edge and choose a folder once. A backup is saved each day while the app is open, and the latest 30 are kept. After restarting the browser you may be asked to allow it again. On iPhone, follow the steps on the page to set it up once in the Shortcuts app.
- **Backup password**: off by default. Once set, every new backup file is encrypted (downloads, folder, Shortcuts and background backups), and you need that password to restore it. A file cannot be opened if its password is forgotten.
- **Background backup on a computer (optional)**: install R.E.N.T on a Windows computer, open `雲端備份設定.cmd` and enter your cloud password once. After that, the time, folder, number of files and **Back up now** are all controlled from the cloud site. The computer must be on and signed in. A missed backup is made later, and repeated failures show a message. The password is encrypted with your Windows account, so only that computer can read it. Enter it again if you change the cloud password.
- **Restore**: choose a backup file. It replaces all current data. Separately, Cloudflare can restore the database to any point in the last 30 days.
- **Moving data**: full backup files from the local and cloud versions can be restored in either one. The Telegram token moves with them.

## Signing in (cloud version)

There is one password. It is kept in Cloudflare's encrypted settings (`APP_PASSWORD`), not in the code or the database. A device stays signed in for 30 days. Five wrong passwords in a row lock sign-in for 15 minutes.

## Using the local version from a phone

Open `start.vbs` to start it in the background; a house icon appears in the system tray. On the computer, open `http://localhost:7878`. On a phone on the same Wi-Fi, open `http://<computer's IP>:7878/m`.
Away from home, you can use Tailscale: run `tailscale serve --bg --https=7878 http://127.0.0.1:7878` and put the address in `tailscaleUrl` in `config.json`. The settings page lists every address.

## How many rooms the free plan can handle

Cloudflare's free plan allows 5 million database rows read, 100,000 rows written and 100,000 requests a day. The count resets at 00:00 UTC, and the site pauses until then if it runs out.
`npm run cloud:usage 500` creates made-up data for 500 rooms in a simulator on your computer and measures how many rows each screen uses. Results, which grow in proportion to the number of rooms:

| Action | Rows read |
| --- | --- |
| Record a payment or a meter reading | About 50–70 (6 or 22 written), however many rooms there are |
| Reopen the bills page (50 rooms in a property) | About 950, however many rooms there are in total |
| Reopen the home page, room list or reminders | About 4.3, 3 or 0 per room |
| Reopen the owner view | About 3 per room, plus unpaid bills from earlier months |
| Reopen the home page and reminders after changing a contract, room or setting | About 31 per room (everything is recalculated) |
| Reopen any list when nothing has changed | 0 |

Estimate for the busiest kind of day, when every let room is entered one by one, with a look at the home page after every 10 entries and 10 contract changes:

| Rooms | 53 | 500 | 1,000 | 2,000 |
| --- | --- | --- | --- | --- |
| Share of the daily read allowance | About 2% | About 17% | About 38% | About 92% |

So **the free plan should cover about 2,000 rooms**. An ordinary day, with payments for a tenth of the rooms, uses less than half of this. The write allowance covers about 4,900 rooms on a meter-reading day, so it is not the limit.
Above 2,000 rooms, read the meters over two days or move to the paid Workers plan (5 US dollars a month, with a much larger allowance). The room list also shows every room at once, so phones become noticeably slow above about 2,000 rooms until paging is added. These figures are measured in a local simulator and then estimated; you can check your real usage in the Cloudflare dashboard.

## What is recalculated, and when

The room list, home page and reminders need the status and bill of every room. Recalculating everything each time is simple but uses up the allowance when there are many rooms; always reusing old results is cheap but may be out of date. The app does this:

- **Payments and meter readings**, the most frequent actions: only that room is recalculated. The screen updates at once.
- **Other changes** (contracts, rooms, properties, move-outs, settings, imports) and **the first visit each day**: everything is recalculated.
- **Nothing has changed**: reopening a screen returns the last result.
- **Recalculate everything** in the settings forces a full recalculation if the numbers look out of date. You normally don't need it.

Automated tests add, change and delete payments, enter and clear readings and change the rent, and check each time that recalculating one room gives exactly the same result as recalculating everything.

## Notes

- If the local version won't start after a major Node.js upgrade, run `npm rebuild better-sqlite3`.
- The local version has no password. Any device that can reach port 7878 on the computer can use it.
- Backup files and `apartment.db` contain tenants' personal details and the Telegram token. Don't put them anywhere public.
