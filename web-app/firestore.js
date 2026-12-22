// Keeps every table in Firestore, so the data survives Render's restarts. The app works on an in-memory
// SQLite copy: everything is loaded once at the start, and each changed row is written back.
// Uses Google's REST API with a service-account key (it bypasses the Firestore rules, so keep it secret),
// or on Google Cloud with the identity the service runs as, which needs no key.
import { createSign, randomUUID } from 'node:crypto'
import { recover } from './db.js'

// Companies first: awards and emails refer to them.
const TABLES = ['companies', 'awards', 'tenders_done', 'emails', 'runs', 'settings']
const BATCH = 400

const encode = v => (v === null ? { nullValue: null } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: v })
const decode = v => ('integerValue' in v ? Number(v.integerValue) : v.stringValue ?? null)
const b64 = v => Buffer.from(JSON.stringify(v)).toString('base64url')

export function parseKey(text) {
  let key
  try { key = JSON.parse(text) } catch { /* reported below */ }
  if (!key?.project_id || !key.client_email || !key.private_key) throw new Error('FIREBASE_KEY is not a complete service-account key. Paste the whole JSON file.')
  return key
}

function keepToken(fetchToken) {
  let token, expires = 0
  return async () => {
    if (Date.now() < expires) return token
    const data = await fetchToken()
    token = data.access_token
    expires = Date.now() + (data.expires_in - 300) * 1000
    return token
  }
}

// Google Cloud hands its own services a token at this address.
export const cloudIdentity = () => keepToken(async () => {
  const res = await fetch(`http://${process.env.GCE_METADATA_HOST ?? 'metadata.google.internal'}/computeMetadata/v1/instance/service-accounts/default/token`,
    { headers: { 'metadata-flavor': 'Google' }, signal: AbortSignal.timeout(10000) })
  if (!res.ok) throw new Error(`Google Cloud gave no identity (error ${res.status})`)
  return res.json()
})

const signIn = key => keepToken(async () => {
  const iat = Math.floor(Date.now() / 1000)
  const claim = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 })}`
  const assertion = `${claim}.${createSign('RSA-SHA256').update(claim).sign(key.private_key, 'base64url')}`
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }), signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`Google refused the Firebase key (error ${res.status})`)
  return res.json()
})

// Fills the empty database from Firestore, then returns flush(), which saves every row changed since the last call.
// Row ids are counted here, so only the copy that started last may save. During an update two copies run for a moment:
// the new one removes the old one's mark in one step before it loads, and each save requires the mark to exist.
// shortcut: each start reads every row, and the free plan allows 50,000 reads a day. Past about 5,000 rows, load only recent ones.
export async function connect(db, key, { api = 'https://firestore.googleapis.com/v1', getToken = signIn(key) } = {}) {
  const root = `projects/${key.project_id}/databases/(default)/documents`
  const call = async (path, options) => {
    const res = await fetch(`${api}/${root}${path}`, { ...options, headers: { authorization: `Bearer ${await getToken()}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(30000) })
    if (!res.ok) throw Object.assign(new Error(`Firestore answered with error ${res.status}${res.status === 429 ? ': the free daily limit may be used up' : ''}`), { status: res.status })
    return res.json()
  }

  const mark = `${root}/owner/${randomUUID()}`, { documents: others = [] } = await call('/owner?pageSize=300')
  await call(':commit', { method: 'POST', body: JSON.stringify({ writes: [...others.map(d => ({ delete: d.name })), { update: { name: mark, fields: {} } }] }) })

  for (const table of TABLES) {
    for (let page = ''; page !== undefined;) {
      const { documents = [], nextPageToken } = await call(`/${table}?pageSize=300${page && `&pageToken=${encodeURIComponent(page)}`}`)
      for (const { name, fields } of documents) {
        const cols = Object.keys(fields).filter(c => c !== 'id')
        db.prepare(`INSERT INTO ${table} (rowid, ${cols}) VALUES (?${', ?'.repeat(cols.length)})`)
          .run(Number(name.split('/').pop()), ...cols.map(c => decode(fields[c])))
      }
      page = nextPageToken
    }
  }

  let dirty = new Set()
  db.function('row_changed', (table, id) => { dirty.add(`${table}/${id}`); return null })
  for (const t of TABLES) for (const [event, row] of [['INSERT', 'NEW'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']])
    db.exec(`CREATE TEMP TRIGGER ${t}_${event} AFTER ${event} ON main.${t} BEGIN SELECT row_changed('${t}', ${row}.rowid); END`)
  recover(db)

  async function save() {
    const work = [...dirty]
    dirty = new Set()
    while (work.length) {
      const batch = work.slice(0, BATCH)
      const writes = batch.map(path => {
        const [table, id] = path.split('/'), name = `${root}/${path}`
        const row = db.prepare(`SELECT * FROM ${table} WHERE rowid = ?`).get(Number(id))
        return row ? { update: { name, fields: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, encode(v)])) } } : { delete: name }
      })
      writes.push({ update: { name: mark, fields: {} }, currentDocument: { exists: true } })
      try { await call(':commit', { method: 'POST', body: JSON.stringify({ writes }) }) } catch (e) {
        for (const path of work) dirty.add(path) // tried again at the next flush
        const replaced = [400, 404, 409].includes(e.status)
        throw Object.assign(new Error(replaced ? 'The app is being updated. Try again in a minute.' : `Not saved to Firebase yet. ${e.message}. The app will keep trying.`), { status: 503, replaced })
      }
      work.splice(0, BATCH)
    }
  }
  let last = Promise.resolve()
  return () => (last = last.then(save, save))
}
