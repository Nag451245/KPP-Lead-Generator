import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { createCollector } from './collector.js'
import { openDb } from './db.js'
import { smtpFromEnv } from './emails.js'
import { importDue, importOpenData } from './open-data.js'

const here = path => new URL(path, import.meta.url)
const dataDir = process.env.DATA_DIR || fileURLToPath(here('./data'))
mkdirSync(dataDir, { recursive: true })
const db = openDb(`${dataDir}/leads.db`)
const config = JSON.parse(readFileSync(here('./portals/kppp.json'), 'utf8'))
if (process.env.PORTAL_URL) config.url = process.env.PORTAL_URL
const port = Number(process.env.PORT || 3000)
const password = process.env.APP_PASSWORD
const importAwards = () => importOpenData(db)

// Other computers can reach the app only once a password is set.
createApp({ db, collector: createCollector(db, config), mailer: smtpFromEnv(), password, importAwards })
  .listen(port, password ? '0.0.0.0' : '127.0.0.1', () => console.log(`Tender award leads: http://localhost:${port}`))

// Once a day, and again within the hour after a failure. The demo (PORTAL_URL) stays offline.
const daily = () => { if (importDue(db)) importAwards().catch(e => console.error('Open data:', e.message)) }
if (!process.env.PORTAL_URL) { daily(); setInterval(daily, 3600000) }
