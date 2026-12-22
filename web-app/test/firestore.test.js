import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { listAwards, listRuns, openDb, saveAward } from '../db.js'
import { approveAndSend } from '../emails.js'
import { cloudIdentity, connect, parseKey } from '../firestore.js'

// A small stand-in for Firestore's REST API, with pages of 2 documents.
async function fakeFirestore(t) {
  const docs = new Map(), fake = { docs, down: false }
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const url = new URL(req.url, 'http://x'), path = decodeURIComponent(url.pathname).slice(1)
    const reply = (status, value) => res.writeHead(status).end(JSON.stringify(value))
    if (fake.down) return reply(429, {})
    if (req.headers.authorization !== 'Bearer t') return reply(401, {})
    if (path.endsWith(':commit')) {
      const { writes } = JSON.parse(body)
      if (writes.some(w => w.currentDocument?.exists && !docs.has(w.update.name))) return reply(404, {})
      for (const w of writes) w.delete ? docs.delete(w.delete) : docs.set(w.update.name, w.update)
      return reply(200, {})
    }
    const all = [...docs.values()].filter(d => d.name.startsWith(`${path}/`)), from = Number(url.searchParams.get('pageToken') ?? 0)
    reply(200, all.length ? { documents: all.slice(from, from + 2), ...(from + 2 < all.length && { nextPageToken: String(from + 2) }) } : {})
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  fake.open = async () => {
    const db = openDb(':memory:')
    return { db, flush: await connect(db, { project_id: 'p' }, { api: `http://127.0.0.1:${server.address().port}`, getToken: async () => 't' }) }
  }
  return fake
}
const award = n => ({ portal: 'KPPP', tender_number: `T${n}`, grp: '', item_code: 'I', bidder_raw: `CO ${n}`, bid_number: 'B' })

test('all data survives a restart, including edits, deletions and block marks', async t => {
  const fake = await fakeFirestore(t), a = await fake.open()
  for (let n = 1; n <= 5; n++) saveAward(a.db, award(n))
  a.db.exec("INSERT INTO settings VALUES ('campaign', 'Spring'); INSERT INTO tenders_done VALUES ('KPPP', 'T1', 'x')")
  a.db.exec("INSERT INTO runs (started, portal, category, status) VALUES ('x', 'KPPP', 'Goods', 'running')")
  await a.flush()
  a.db.exec("UPDATE companies SET status = 'opted_out' WHERE name = 'CO 2'; DELETE FROM awards WHERE tender_number = 'T5'")
  await a.flush()

  const b = await fake.open()
  assert.deepEqual(listAwards(b.db), listAwards(a.db))
  assert.equal(listAwards(b.db).length, 4)
  assert.equal(b.db.prepare("SELECT status FROM companies WHERE name = 'CO 2'").get().status, 'opted_out')
  assert.equal(b.db.prepare('SELECT value FROM settings').get().value, 'Spring')
  assert.equal(b.db.prepare('SELECT count(*) n FROM tenders_done').get().n, 1)
  assert.equal(listRuns(b.db)[0].status, 'interrupted')
  assert.equal(saveAward(b.db, award(1)), false)
})

test('after an update only the new copy saves, so nothing is overwritten', async t => {
  const fake = await fakeFirestore(t), old = await fake.open()
  saveAward(old.db, award(1))
  await old.flush()
  const fresh = await fake.open()
  saveAward(old.db, award(2))
  await assert.rejects(old.flush(), { status: 503, replaced: true })
  saveAward(fresh.db, award(3))
  await fresh.flush()
  assert.deepEqual(listAwards((await fake.open()).db).map(a => a.tender_number).sort(), ['T1', 'T3'])
})

test('changes made while Firestore is down are saved later, and no email leaves unsaved', async t => {
  const fake = await fakeFirestore(t), { db, flush } = await fake.open(), sent = []
  saveAward(db, award(1))
  db.exec("INSERT INTO emails (company_id, campaign, to_email, subject, body) VALUES (1, 'c', 'a@example.com', 's', 'b')")
  fake.down = true
  await assert.rejects(flush(), /daily limit/)
  assert.deepEqual(await approveAndSend(db, { send: async m => { sent.push(m) } }, [1], 'Nag', flush), { sent: 0, failed: 1, skipped: 0 })
  assert.equal(sent.length, 0)
  fake.down = false
  await flush()
  assert.equal(listAwards((await fake.open()).db).length, 1)
})

test('on Google Cloud the token comes from the service identity, and is reused', async t => {
  let asked = 0
  const server = http.createServer((req, res) => { asked++; res.writeHead(req.headers['metadata-flavor'] === 'Google' ? 200 : 403).end('{"access_token":"abc","expires_in":3600}') })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => { server.close(); delete process.env.GCE_METADATA_HOST })
  process.env.GCE_METADATA_HOST = `127.0.0.1:${server.address().port}`
  const token = cloudIdentity()
  assert.deepEqual([await token(), await token(), asked], ['abc', 'abc', 1])
})

test('an incomplete key is refused', () => assert.throws(() => parseKey('{"apiKey":"x"}'), /whole JSON/))
