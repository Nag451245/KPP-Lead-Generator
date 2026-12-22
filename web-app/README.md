# Tender award leads: web app

Collects newly awarded bidders from KPPP, keeps each award once, exports Excel, and drafts emails that a person approves.
It runs on one Windows PC and opens in your browser. A future desktop app belongs in its own folder beside this one.

## Start

Needs Node 24 or later, and Edge or Chrome.

```powershell
npm install
npm start
```

Open http://localhost:3000 and select **Collect awards**. A browser window opens on the portal.
When the captcha appears, type it in the web app (or in that window). Everything after that is automatic.

To try it without the portal, run `npm run demo` and open http://localhost:3001. The mock captcha is always `Q7RX`.
Demo data is thrown away. Run the tests with `npm test`.

## First run on the real portal

The app has only been run against a mock portal, because KPPP could not be reached from the PC it was built on.
Expect to adjust `portals/kppp.json`, which holds every page label and position:

- `selectors`: where buttons, fields, tables and pop-ups are
- `resultColumns`, `itemColumns`, `popupLabels`: the portal's wording for each piece of data
- `windowDays`: how far back closing dates are rechecked
- `pauseMs`: the pause after each click

Then compare 30 tenders with the portal by hand, field by field, before relying on the data.
Read the portal's Terms & Conditions first. If they forbid automated collection, stop and ask for a data feed.

## The captcha stays manual

It is the portal's control against unattended bots, so the app does not read, solve or bypass it.
Fully unattended runs need an official feed or written permission from the portal.

## Email sending

Off until these environment variables are set in the window that runs `npm start`:
`SMTP_HOST`, `SMTP_PORT` (587 by default), `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`.
The password is never written to the database, Excel or a file.

Replies saying STOP and bounced messages are not read automatically. Mark them on the Companies page; the block is permanent.
Have a lawyer check the privacy rules before sending to real bidders.

## Data

Everything is in `data/leads.db`. Back up that folder. Excel is rebuilt from it on each download, so editing a workbook changes nothing here.

The app has no login and answers only on this PC. Add a login and HTTPS before putting it on a server.
