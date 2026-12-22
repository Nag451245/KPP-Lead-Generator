import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { createCollector } from './collector.js'
import { openDb } from './db.js'
import { smtpFromEnv } from './emails.js'

const here = path => new URL(path, import.meta.url)
const dataDir = process.env.DATA_DIR || fileURLToPath(here('./data'))
mkdirSync(dataDir, { recursive: true })
const db = openDb(`${dataDir}/leads.db`)
const config = JSON.parse(readFileSync(here('./portals/kppp.json'), 'utf8'))
if (process.env.PORTAL_URL) config.url = process.env.PORTAL_URL
const port = Number(process.env.PORT || 3000)

createApp({ db, collector: createCollector(db, config), mailer: smtpFromEnv() })
  .listen(port, '127.0.0.1', () => console.log(`Tender award leads: http://localhost:${port}`))
