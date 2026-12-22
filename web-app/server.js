import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { createCollector } from './collector.js'
import { connect, parseKey } from './firestore.js'
import { openDb } from './db.js'
import { smtpFromEnv } from './emails.js'
import { importDue, importOpenData } from './open-data.js'

const here = path => new URL(path, import.meta.url)
let db, persist, saveError = null
if (process.env.FIREBASE_KEY) {
  db = openDb(':memory:')
  const flush = await connect(db, parseKey(process.env.FIREBASE_KEY))
  persist = () => flush().then(() => { saveError = null }, e => { saveError = e.message; throw e })
  // Collection runs change rows in the background.
  setInterval(() => persist().catch(e => console.error(e.message)), 10000)
  process.on('SIGTERM', () => persist().catch(e => console.error(e.message)).finally(() => process.exit()))
} else {
  if (process.env.RENDER) throw new Error('Set FIREBASE_KEY. Without it, Render would lose all data at every restart.')
  const dataDir = process.env.DATA_DIR || fileURLToPath(here('./data'))
  mkdirSync(dataDir, { recursive: true })
  db = openDb(`${dataDir}/leads.db`)
}
const config = JSON.parse(readFileSync(here('./portals/kppp.json'), 'utf8'))
if (process.env.PORTAL_URL) config.url = process.env.PORTAL_URL
const port = Number(process.env.PORT || 3000)
const password = process.env.APP_PASSWORD
const collector = createCollector(db, config)
const importAwards = async () => {
  // Both at once would not fit in the free plan's memory.
  if (collector.state.status !== 'idle') throw new Error('Wait until the KPPP collection has finished')
  return importOpenData(db)
}

// Other computers can reach the app only once a password is set.
createApp({ db, collector, mailer: smtpFromEnv(), password, importAwards, persist, saveError: () => saveError })
  .listen(port, password ? '0.0.0.0' : '127.0.0.1', () => console.log(`Tender award leads: http://localhost:${port}`))

// Once a day, and again within the hour after a failure. The demo (PORTAL_URL) stays offline.
const daily = () => { if (importDue(db)) importAwards().catch(e => console.error('Open data:', e.message)) }
if (!process.env.PORTAL_URL) { daily(); setInterval(daily, 3600000) }
