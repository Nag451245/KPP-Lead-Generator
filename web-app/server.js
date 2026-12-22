import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { createCollector } from './collector.js'
import { cloudIdentity, connect, parseKey } from './firestore.js'
import { keepProducts, openDb } from './db.js'
import { smtpFromEnv } from './emails.js'
import { importDue, importOpenData } from './open-data.js'

const here = path => new URL(path, import.meta.url)
let db, persist, restart, saveError = null, open = false
const { FIREBASE_KEY, FIRESTORE_PROJECT } = process.env
if (FIREBASE_KEY || FIRESTORE_PROJECT) {
  db = openDb(':memory:')
  const flush = await (FIREBASE_KEY ? connect(db, parseKey(FIREBASE_KEY)) : connect(db, { project_id: FIRESTORE_PROJECT }, { getToken: cloudIdentity() }))
  persist = () => flush().then(() => { saveError = null }, e => {
    saveError = e.message
    // Still here long after a newer copy started: that one must have failed, so restart and take over.
    if (e.replaced) restart ??= setTimeout(() => process.exit(1), 900000)
    throw e
  })
  // Collection runs change rows in the background.
  setInterval(() => persist().catch(e => console.error(e.message)), 10000)
  process.on('SIGTERM', () => persist().catch(e => console.error(e.message)).finally(() => process.exit()))
} else {
  if (process.env.RENDER) throw new Error('Set FIREBASE_KEY. Without it, Render would lose all data at every restart.')
  // Cloud Run without a database is the test copy made by deploy.sh. It holds no real data, so it needs no password.
  if (process.env.K_SERVICE) { open = true; saveError = 'Test copy: anyone can open it, and nothing here is kept.' }
  const dataDir = process.env.DATA_DIR || fileURLToPath(here('./data'))
  mkdirSync(dataDir, { recursive: true })
  db = openDb(`${dataDir}/leads.db`)
}
keepProducts(db)
const config = JSON.parse(readFileSync(here('./portals/kppp.json'), 'utf8'))
if (process.env.PORTAL_URL) config.url = process.env.PORTAL_URL
const port = Number(process.env.PORT || 3000)
const { APP_PASSWORD: password, SETUP_CODE: setupCode } = open ? {} : process.env
const collector = createCollector(db, config)

// Other computers can reach the app only with a password, or a setup code for choosing one on the page.
createApp({ db, collector, mailer: smtpFromEnv(), password, setupCode, open, persist, saveError: () => saveError })
  .listen(port, open || password || setupCode ? '0.0.0.0' : '127.0.0.1', () => console.log(`Tender award leads: http://localhost:${port}`))

// Once a day, and again within the hour after a failure. The demo (PORTAL_URL) stays offline.
// Not while the server reads KPPP: both at once would not fit in the free plan's memory.
const daily = () => { if (collector.state.status === 'idle' && importDue(db)) importOpenData(db).catch(e => console.error('Open data:', e.message)) }
if (!process.env.PORTAL_URL) { daily(); setInterval(daily, 3600000) }
