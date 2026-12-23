# Tender award leads: web app

Finds companies that recently won Karnataka government tenders, keeps each award once, exports Excel, and drafts emails that a person approves.
A future desktop app belongs in its own folder beside this one.

## Where the awards come from

They come from the KPPP portal, for all of Karnataka: the Chrome extension in `extension/` reads them in a person's own browser, and a copy of the app on a PC can read them itself. A person types the captcha.
Once a day, awards of Bengaluru bodies are added from the open dataset [blr-tenders-bids](https://github.com/Vonter/blr-tenders-bids), without bid amounts. It is under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/): credit it, and if you publish a database built from it, share that under the same licence.
Only tenders and items named like the products under Settings are kept.
KPPP does not publish contact details. Under Leads, **Find details** makes the Chrome extension look the company up on Google, in that person's browser one company per click, with up to three searches: general, then directories and social pages, then with the bidder's own name. The app picks out the website, phone, email and address. It saves them when Google's business panel has the same name and an address in Karnataka, and otherwise leaves them for a person to check.
Or find the company's website with the links there. Paste its address, and the app reads the email and phone number from it for a person to check and save.

**Products.** Under Settings, list the words you look for, such as `desktop, laptop, keyboard`. KPPP is searched for each word in the tender name (Advanced Search), under Goods, and email drafts go only to their winners.
A tender with a general name, such as "Office items", is missed even if it includes laptops.

**Dashboard** shows whom to contact today (follow-ups that are due, then the biggest wins), where every lead stands, and what is bought by whom.
**Leads** lists every winning company with what it needs next: find a contact, get in touch, or follow up. Sending an email marks it as Contacted; Closed companies get no more drafts.

## Put it online: Firebase and Render, both free

**Firebase (the database)**
1. Open the project in the Firebase console and create a Firestore database, if there is none.
2. On its **Rules** tab, use `allow read, write: if false;`. The app does not need the rules opened.
3. Go to **Project settings > Service accounts > Generate new private key**. A JSON file downloads.
   It gives full access to the data: never commit it, send it or paste it in a chat.

**Render (the app)**
1. Select **New > Blueprint** and choose this repository. Render reads `render.yaml`.
2. When it asks for `FIREBASE_KEY`, paste everything in the JSON file.
3. After the deploy, open the service's **Environment** page and copy `APP_PASSWORD`.
4. Open the service's address. Log in with that password.

First check there: select **Collect from KPPP**. If History shows a connection error, the portal does not answer Render's servers.

**Google Cloud Run in Mumbai (instead of Render, so that KPPP opens)**
1. In the Google Cloud console, link a billing account to the Firebase project. This needs a payment card. Set a budget alert too; it warns, but does not stop the spending.
2. Open Cloud Shell and run:
   ```bash
   git clone https://github.com/Nag451245/KPP-Lead-Generator.git && cd KPP-Lead-Generator && bash deploy.sh
   ```
   This makes a test copy that keeps nothing. Open the link it prints and select **Collect from KPPP**. The test copy has no password, so do not enter real contact details in it. A captcha means KPPP opens from there.
3. If it does, suspend the Render service, then run `bash deploy.sh live`, open the link it prints and choose a password. Two running copies would damage the data.
4. Put the new address in `netlify.toml`.

After a code change, run `git pull && bash deploy.sh`. The live copy keeps its password. If you forget it, delete the `password` entry in the `settings` collection in Firestore, then run `bash deploy.sh live` and open the new link. No Firebase key is needed, because the service has its own Google identity.

**Netlify (optional: a second address for the page)**
1. In Netlify, select **Add new site > Import an existing project** and choose this repository.
2. Leave every setting as it is, because `netlify.toml` holds them, and deploy. No variables or keys belong there.

Netlify serves the page and passes data requests on to Render. If the Render address changes, change it in `netlify.toml`.

**Where KPPP opens.** Checked on 22 December 2026: one of 40 servers around the world connected, in India. Render, AWS in the US and Google Cloud Run in Mumbai did not. It does open on an ordinary PC in India.
So the Chrome extension in `extension/` collects inside the KPPP page of a person's own browser and sends the winners to the live app, using that browser's login.
To add it: download and extract the repository, open `chrome://extensions`, switch on Developer mode, select **Load unpacked** and choose the `extension` folder. Log in to the app in the same Chrome, open KPPP's tender search, select **Collect** and type the captcha.
Before collecting, choose the tender status (Awarded, Evaluation Completed or both) and how far back the bids closed: a month, 6 months or a year. Tenders already read are skipped, and one kept as Evaluation Completed becomes Awarded once KPPP lists it so. Email drafts wait for the award.
KPPP shows no award date, so the app sorts and filters by the day the bids closed.
It opens only the items that match My products, or every item when a tender has none named like them.
It gets labels, column names and pauses from `portals/kppp.json` through `GET /api/kppp`, so most corrections need only a push. Changes to the extension itself need a new download.
A PC with Node 24 can also run the whole app with `Start on my computer.bat`; that data stays on the PC.

**Limits of the free plans**
- Render stops the app after 15 minutes without a visitor, and the next visit takes about a minute.
- Keep the page open during a KPPP collection, or Render may stop it. Finished tenders are kept.
- Render's free plan has 512 MB of memory, which may be too little for reading KPPP in a browser.
- Render's free plan blocks email ports 25, 465 and 587. Use a mail provider that offers port 2525.
- Firestore allows 50,000 reads and 20,000 writes a day. Each start reads every stored row once.
- Run one copy at a time. The copy that started last is the only one that can save; an older one refuses, so a collection carries on with the new copy after a deploy. `/healthz` tells whether one is running.

## Run it on a PC

Needs Node 24 or later, and Edge or Chrome.

```powershell
npm install
npm start
```

Open http://localhost:3000. Without `APP_PASSWORD` the app answers only on that PC.

`npm run demo` (http://localhost:3001) uses a mock portal and throwaway data; its captcha is always `Q7RX`. `npm test` runs the tests.

## API

Same address and password as the web page. Send the password as HTTP Basic, with any user name. Send POST bodies as JSON; use `{}` when there is nothing to send.

| Request | Does |
|---|---|
| `POST /api/run`, `POST /api/stop` | Starts or stops a KPPP collection |
| `GET /api/state` | Progress; `status` is `captcha` when one is waiting |
| `GET /api/captcha.png`, `POST /api/captcha` `{"text":"..."}` | Shows the captcha to a person, and passes on their answer |
| `GET /api/awards?q=road&limit=100` | Awards, newest first (500 unless `limit` is given). Also `from` and `to` (`YYYY-MM-DD`), `entity`, `category`, and `products=mine` for your products only |
| `GET /api/companies`, `GET /api/runs` | Companies and run history |
| `POST /api/stage` `{"id":1,"stage":"contacted"}` | Moves a lead: `contacted`, `interested`, `closed` or `null` for new |
| `GET /awards.xlsx` | The Excel workbook; the same filters narrow its Awards sheet |

```powershell
curl.exe -u nag:PASSWORD "https://YOUR-APP.onrender.com/api/awards?limit=100"
```

## When KPPP ends the session

Each tender is saved as soon as it is read. If the portal logs the app out, it opens a new session, asks a person for the new captcha,
searches again and continues with the tenders not yet read. Finished tenders are never read twice, even after a restart.
If three sessions in a row end before anything can be read, the run stops.

## First run on the real portal

The KPPP reader was built from screenshots and tested on a mock portal, because KPPP could not be reached from the PC it was built on.
If something does not match, **History** offers the KPPP page where it happened as a download. Use it to correct `portals/kppp.json`:

- `fields`, `tables`: the label next to each box, and a column that identifies each table
- `selectors`: buttons and icons, and the wording of the "session expired" message
- `resultColumns`, `groupColumns`, `itemColumns`, `bidderColumns`: the portal's column names
- `categories`: `Goods` only; `Works` and `Services` can be added
- `windowDays`: how far back closing dates are read, 365 days
- `sessions`: how many tenders are read at once. Each session needs its own captcha; the first is enough, the others only make it faster.
  They are asked for once `extraSessionsFrom` tenders are waiting
- `pauseMs`: the pause after each click

Then compare 30 tenders with the portal by hand, field by field, before relying on the data.
Read the portal's Terms & Conditions first. If they forbid automated collection, stop and ask for a data feed.

## The captcha stays manual

It is the portal's control against unattended bots, so the app does not read, solve or bypass it.
Fully unattended KPPP runs need an official feed or written permission from the portal.

## Email sending

Off until these environment variables are set (on Render: the service's **Environment** page):
`SMTP_HOST`, `SMTP_PORT` (587 by default), `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`.
The password is never written to the database, Excel or a file.

Replies saying STOP and bounced messages are not read automatically. Mark them on the Companies page; the block is permanent.
Have a lawyer check the privacy rules before sending to real bidders.

## Data

With `FIREBASE_KEY` set, everything is kept in Firestore and changes are saved within 10 seconds. Without it (on a PC), everything is in `data/leads.db`.
Do not edit rows in the Firebase console while the app is running: it reads them only at the start.
Excel is rebuilt on each download, so editing a workbook changes nothing here.
