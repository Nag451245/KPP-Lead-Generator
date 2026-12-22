import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createCollector } from '../collector.js'
import { listAwards, listCompanies, listRuns, openDb as open } from '../db.js'
import { startMock } from './mock-portal.js'

const config = JSON.parse(readFileSync(new URL('../portals/kppp.json', import.meta.url), 'utf8'))
const openDb = (file, products = 'laptop, printer') => { const db = open(file); db.prepare("INSERT INTO settings VALUES ('products', ?)").run(products); return db }
const until = async (ok, ms = 20000) => { for (const end = Date.now() + ms; !ok();) { if (Date.now() > end) throw new Error('Timed out'); await new Promise(r => setTimeout(r, 50)) } }

// Plays the person: answers each captcha once and returns how many there were. most: how many they are willing to type.
async function runToEnd(c, most = Infinity) {
  let captchas = 0, over = false
  c.start().then(() => { over = true })
  while (!over) {
    await until(() => over || c.state.status === 'captcha', 60000)
    if (over) break
    if (captchas === most) { await until(() => over, 60000); break }
    const { captcha } = c.state
    await c.answer('Q7RX')
    captchas++
    await until(() => over || c.state.captcha !== captcha)
  }
  return captchas
}
async function setUp(t, { mock: options, products, ...changes } = {}) {
  const mock = await startMock(0, options)
  t.after(mock.close)
  const db = openDb(':memory:', products)
  return { mock, db, c: createCollector(db, { ...config, url: mock.url, pauseMs: 20, windowDays: 90, ...changes }, { headless: true }) }
}

describe('collector', { concurrency: 3 }, () => {
  test('one captcha, every winner of the matching tenders, and a second run adds nothing', { timeout: 60000 }, async t => {
    const { mock, db, c } = await setUp(t)
    const over = c.start()
    await until(() => c.state.status === 'captcha')
    assert.equal((await c.screenshot()).subarray(1, 4).toString(), 'PNG')
    await c.answer('WRONG')
    assert.equal(c.state.status, 'captcha')
    await c.answer('Q7RX')
    await over
    // Closed over 90 days ago: the bags and both old laptops.
    assert.equal(c.state.message, 'Finished: 6 found, 6 new awards, 3 skipped, 0 failed.')
    const a = listAwards(db).find(a => a.tender_number === 'RDPR/1' && a.item_code === 'LP-1001' && a.grp === 'Default' && a.bid_number === 'B1')
    assert.deepEqual([a.category, a.entity, a.item_name, a.quantity, a.bidder, a.company, a.bid_amount, a.negotiated_amount, a.est_value],
      ['Goods', 'Rural Development and Panchayat Raj Department', 'LAPTOPS', '2', 'SURESHA RAMEGOWDA', 'SURAM ENGINEERS AND CONTRACTORS', '298800.00', '', 212672])
    assert.equal(listCompanies(db).length, 3)

    assert.equal(await runToEnd(c), 1)
    assert.equal(c.state.message, 'Finished: 6 found, 0 new awards, 6 skipped, 0 failed.')

    mock.refuse(403)
    await c.start()
    assert.match(c.state.message, /error 403/)
    assert.equal(listRuns(db)[0].status, 'failed')
  })

  test('icons that show their name only in a tooltip, and a product list changed later', { timeout: 60000 }, async t => {
    const { db, c } = await setUp(t, { mock: { named: false }, products: 'desktop' })
    await runToEnd(c)
    assert.deepEqual([...new Set(listAwards(db).map(a => a.tender_number))], ['RDPR/1'])
    db.exec("UPDATE settings SET value = 'printer' WHERE key = 'products'")
    await runToEnd(c)
    assert.equal(new Set(listAwards(db).map(a => a.tender_number)).size, 3)
  })

  test('a tender without bidders is reported, its page is kept, and nothing else stops', { timeout: 60000 }, async t => {
    const { db, c } = await setUp(t, { products: 'monitoring', waitMs: 3000 })
    await runToEnd(c)
    assert.equal(c.state.message, 'Finished: 2 found, 1 new awards, 0 skipped, 1 failed.')
    assert.match(listRuns(db)[0].notes, /BNU\/BAD: No bidders/)
    assert.ok(c.state.problem)
    assert.match(c.problemPage(), /View Selected Bidders for this Tender/)
  })

  test('finding nothing is reported', { timeout: 60000 }, async t => {
    const { db, c } = await setUp(t, { products: 'keyboard' })
    await runToEnd(c)
    assert.match(listRuns(db)[0].notes, /zero tenders/)
  })

  // Seven result pages, with only two page numbers on screen at a time.
  for (const [most, name] of [[3, 'three tenders at a time'], [1, 'one at a time when the extra captchas are ignored']])
    test(`every page of results is read, ${name}`, { timeout: 90000 }, async t => {
      const { db, c } = await setUp(t, { mock: { many: 20 }, products: 'scanner' })
      let open = 0
      const watch = setInterval(() => { open = Math.max(open, Number(/(\d) open now/.exec(c.state.message)?.[1] ?? 0)) }, 20)
      assert.equal(await runToEnd(c, most), most)
      clearInterval(watch)
      assert.equal(c.state.message, 'Finished: 20 found, 20 new awards, 0 skipped, 0 failed.')
      assert.equal(new Set(listAwards(db).map(a => a.tender_number)).size, 20)
      assert.equal(open, most)
    })

  test('three sessions that are each logged out after two tenders still read everything once', { timeout: 90000 }, async t => {
    const { db, c } = await setUp(t, { mock: { many: 12, limit: 2 }, products: 'scanner', waitMs: 4000 })
    await runToEnd(c)
    assert.equal(c.state.message, 'Finished: 12 found, 12 new awards, 0 skipped, 0 failed.')
    assert.equal(listAwards(db).length, 12)
  })

  // Real KPPP may log a visitor out after a few tenders, with or without saying so.
  for (const notice of [true, false])
    test(`carries on after a logout every tender (${notice ? 'with' : 'without'} a message)`, { timeout: 90000 }, async t => {
      const { db, c } = await setUp(t, { mock: { limit: 1, notice }, waitMs: 2500 })
      assert.equal(await runToEnd(c), 3)
      assert.equal(c.state.message, 'Finished: 6 found, 6 new awards, 3 skipped, 0 failed.')
      assert.match(listRuns(db)[0].notes, /ended the session 2 time/)
    })

  test('stops when no session lasts long enough to read a tender', { timeout: 60000 }, async t => {
    const { c } = await setUp(t, { mock: { limit: 0 }, waitMs: 1500 })
    await runToEnd(c)
    assert.match(c.state.message, /ended 3 sessions in a row/)
  })

  test('a portal that cannot be reached is reported as such', { timeout: 30000 }, async t => {
    const { c } = await setUp(t, { url: 'http://127.0.0.1:9/' })
    await c.start()
    assert.match(c.state.message, /does not accept connections from this server/)
  })
})
