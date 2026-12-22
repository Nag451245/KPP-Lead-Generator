import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createApp } from '../app.js'
import { createCollector } from '../collector.js'
import { listAwards, listRuns, money, openDb, parseDate, saveAward, splitBidder } from '../db.js'
import { approveAndSend, createDrafts } from '../emails.js'
import { workbook } from '../excel.js'
import { startMock } from './mock-portal.js'

const config = JSON.parse(readFileSync(new URL('../portals/kppp.json', import.meta.url), 'utf8'))
const award = { portal: 'KPPP', tender_number: 'T1', tender_name: 'Laptops', grp: 'G1', item_code: 'I1', bidder_raw: 'ASHA RAO( ASHA TRADERS )', bid_number: 'B1', bid_amount: '₹2,98,800' }
const until = async (ok, ms = 20000) => { for (const end = Date.now() + ms; !ok();) { if (Date.now() > end) throw new Error('Timed out'); await new Promise(r => setTimeout(r, 50)) } }

test('parsing', () => {
  assert.deepEqual(splitBidder('SURESHA RAMEGOWDA( SURAM ENGINEERS AND CONTRACTORS )'), { person: 'SURESHA RAMEGOWDA', company: 'SURAM ENGINEERS AND CONTRACTORS' })
  assert.deepEqual(splitBidder('ROADCO'), { person: 'ROADCO', company: 'ROADCO' })
  assert.equal(money('₹2,98,800'), 298800)
  assert.equal(money('Rs. 1,000.50'), 1000.5)
  assert.equal(money(''), null)
  assert.equal(parseDate('22-12-2026 17:00').getMonth(), 11)
  assert.equal(parseDate('05-Jan-2027').getDate(), 5)
  assert.equal(parseDate('soon'), null)
})

test('an award is stored once, and broken records are refused', async () => {
  const db = openDb(':memory:')
  assert.equal(saveAward(db, award), true)
  assert.equal(saveAward(db, award), false)
  assert.equal(saveAward(db, { ...award, item_code: 'I2' }), true)
  assert.throws(() => saveAward(db, { ...award, bid_number: '' }), /no bid number/)
  const file = await workbook(db)
  assert.equal(file.subarray(0, 2).toString(), 'PK')
})

test('collector: captcha pause, all items, second run adds nothing, refusal stops the run', { timeout: 60000 }, async t => {
  const mock = await startMock()
  t.after(mock.close)
  const db = openDb(':memory:')
  const c = createCollector(db, { ...config, url: mock.url, pauseMs: 20 }, { headless: true })
  const run = async () => {
    const finished = c.start()
    await until(() => c.state.status === 'captcha' || c.state.status === 'idle')
    if (c.state.status === 'captcha') {
      assert.equal((await c.screenshot()).subarray(1, 4).toString(), 'PNG')
      await c.answer('WRONG')
      assert.equal(c.state.status, 'captcha')
      await c.answer('Q7RX')
    }
    await finished
    return c.state.message
  }
  assert.equal(await run(), 'Finished: 5 found, 5 new awards, 1 skipped, 1 failed.')
  const laptop = listAwards(db).find(a => a.item_name === 'Laptop')
  assert.deepEqual([laptop.category, laptop.entity, laptop.quantity, laptop.bidder, laptop.bid_amount, laptop.negotiated_amount],
    ['Goods', 'Test Department', '5', 'SURESHA RAMEGOWDA', '₹2,98,800', ''])
  assert.equal(db.prepare('SELECT count(*) n FROM companies').get().n, 3)
  assert.match(listRuns(db).find(r => r.category === 'Works').notes, /T\/BAD/)
  assert.match(listRuns(db).find(r => r.category === 'Services').notes, /zero tenders/)

  assert.equal(await run(), 'Finished: 5 found, 0 new awards, 4 skipped, 1 failed.')
  assert.equal(listAwards(db).length, 5)

  mock.refuse(403)
  assert.match(await run(), /error 403/)
  assert.equal(listRuns(db)[0].status, 'failed')
})

test('emails: one per company, only after approval, never to an opted-out address', async () => {
  const db = openDb(':memory:'), sent = []
  const mailer = { send: async m => { sent.push(m) } }
  saveAward(db, award)
  saveAward(db, { ...award, tender_number: 'T2' })
  saveAward(db, { ...award, bid_number: 'B2', bidder_raw: 'OTHER CO' })
  assert.throws(() => createDrafts(db), /Settings/)
  for (const k of ['campaign', 'customer_company', 'offer', 'sender_name', 'sender_phone', 'sender_address']) db.prepare('INSERT INTO settings VALUES (?, ?)').run(k, k)
  db.exec("UPDATE companies SET email = 'a@example.com' WHERE id = 1")
  const other = db.prepare("SELECT id FROM companies WHERE name = 'OTHER CO'").get().id
  db.prepare("UPDATE companies SET email = 'b@example.com' WHERE id = ?").run(other)
  assert.equal(createDrafts(db), 2)
  assert.equal(createDrafts(db), 0)
  assert.equal(sent.length, 0)
  db.prepare("UPDATE companies SET status = 'opted_out' WHERE id = ?").run(other)
  const ids = db.prepare('SELECT id FROM emails').all().map(r => r.id)
  await assert.rejects(approveAndSend(db, mailer, ids, ' '), /approving/)
  assert.deepEqual(await approveAndSend(db, mailer, ids, 'Nag'), { sent: 1, failed: 0, skipped: 1 })
  assert.deepEqual(await approveAndSend(db, mailer, ids, 'Nag'), { sent: 0, failed: 0, skipped: 2 })
  assert.deepEqual(sent.map(m => m.to), ['a@example.com'])
})

test('server refuses other hosts and non-JSON posts, and protects blocked companies', async t => {
  const db = openDb(':memory:')
  saveAward(db, award)
  const server = createApp({ db, collector: { state: { status: 'idle' } }, mailer: null })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  const post = body => fetch(`${base}/api/${body.path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await fetch(`${base}/api/run`, { method: 'POST', body: 'x' })).status, 415)
  const { get } = await import('node:http')
  assert.equal(await new Promise(r => get(base, { headers: { host: 'evil.example' } }, res => { res.resume(); r(res.statusCode) })), 403)
  assert.equal((await post({ path: 'company', id: 1, email: 'a@example.com' })).status, 400)
  assert.equal((await post({ path: 'company', id: 1, email: 'a@example.com', email_source: 'site' })).status, 200)
  assert.equal((await post({ path: 'block', id: 1, status: 'opted_out' })).status, 200)
  assert.equal((await post({ path: 'company', id: 1, email: 'c@example.com', email_source: 'site' })).status, 400)
})
