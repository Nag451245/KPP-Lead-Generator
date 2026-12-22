# Tender award leads: web app

Finds companies that recently won Karnataka government tenders, keeps each award once, exports Excel, and drafts emails that a person approves.
A future desktop app belongs in its own folder beside this one.

## Where the awards come from

| | Get latest awards | Collect from KPPP |
|---|---|---|
| Source | Open dataset [blr-tenders-bids](https://github.com/Vonter/blr-tenders-bids) | The KPPP portal, read in a browser on the server |
| Captcha | None | A person types it in the web page |
| Runs | Daily by itself, or with the button | With the button |
| Covers | Bengaluru government bodies | All of Karnataka |
| Bid amounts, items, bid numbers | No | Yes |

When KPPP details arrive for a tender that came from the open dataset, they replace the short version.
The dataset is under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/): credit it, and if you publish a database built from it, share that under the same licence.
It is one volunteer's project and could stop at any time. A run that finds nothing says so under History.

## Put it online with Render

1. In Render, select **New > Blueprint** and choose this repository. Render reads `render.yaml`.
2. Check the price it shows before you confirm. It uses a paid plan, because free services lose their files on every restart.
3. After the deploy, open the service's **Environment** page and copy `APP_PASSWORD`.
4. Open the service's address. Enter any user name and that password.

First check there: select **Collect from KPPP**. If History shows a connection error, the portal does not answer Render's servers.

## Run it on a PC

Needs Node 24 or later, and Edge or Chrome.

```powershell
npm install
npm start
```

Open http://localhost:3000. Without `APP_PASSWORD` the app answers only on that PC.

`npm run demo` (http://localhost:3001) uses a mock portal and throwaway data; its captcha is always `Q7RX`. `npm test` runs the tests.

## API

Same address and password as the web page (HTTP Basic). Send POST bodies as JSON; use `{}` when there is nothing to send.

| Request | Does |
|---|---|
| `POST /api/import` | Fetches the open dataset; answers `{found, added, skipped, failed}` |
| `POST /api/run`, `POST /api/stop` | Starts or stops a KPPP collection |
| `GET /api/state` | Progress; `status` is `captcha` when one is waiting |
| `GET /api/captcha.png`, `POST /api/captcha` `{"text":"..."}` | Shows the captcha to a person, and passes on their answer |
| `GET /api/awards?q=road&limit=100` | Awards, newest first (500 unless `limit` is given) |
| `GET /api/companies`, `GET /api/runs` | Companies and run history |
| `GET /awards.xlsx` | The Excel workbook |

```powershell
curl.exe -u nag:PASSWORD "https://YOUR-APP.onrender.com/api/awards?limit=100"
```

## When KPPP ends the session

Each tender is saved as soon as it is read. If the portal logs the app out, it opens a new session, asks a person for the new captcha,
searches again and continues with the tenders not yet read. Finished tenders are never read twice, even after a restart.
If three sessions in a row end before one tender can be read, the run stops.

## First run on the real portal

The KPPP reader has only been run against a mock portal, because KPPP could not be reached from the PC it was built on.
Expect to adjust `portals/kppp.json`, which holds every page label and position:

- `selectors`: where buttons, fields, tables and pop-ups are, and the wording of the "session expired" message
- `resultColumns`, `itemColumns`, `popupLabels`: the portal's wording for each piece of data
- `windowDays`: how far back closing dates are rechecked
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

Everything is in `leads.db`, in `DATA_DIR` (`/data` on Render, `data/` on a PC). Excel is rebuilt from it on each download, so editing a workbook changes nothing here.
