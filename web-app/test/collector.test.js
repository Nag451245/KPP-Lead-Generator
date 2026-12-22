import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createCollector } from '../collector.js'
import { listAwards, listRuns, openDb as open } from '../db.js'
import { startMock } from './mock-portal.js'

const config = JSON.parse(readFileSync(new URL('../portals/kppp.json', import.meta.url), 'utf8'))
// No product list: these tests read every tender.
const openDb = (file, products = '') => { const db = open(file); db.prepare("INSERT INTO settings VALUES ('products', ?)").run(products); return db }
const until = async (ok, ms = 20000) => { for (const end = Date.now() + ms; !ok();) { if (Date.now() > end) throw new Error('Timed out'); await new Promise(r => setTimeout(r, 50)) } }

// Plays the person: answers each captcha once and returns how many there were.
async function runToEnd(c) {
  let captchas = 0, over = false
  c.start().then(() => { over = true })
  while (!over) {
    await until(() => over || c.state.status === 'captcha', 60000)
    if (over) break
    await c.answer('Q7RX')
    captchas++
    await until(() => over || c.state.status !== 'captcha')
  }
  return captchas
}

describe('collector', { concurrency: 3 }, () => {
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

  // Real KPPP may log a visitor out after a few tenders, with or without saying so.
  for (const notice of [true, false])
    test(`collector carries on after a logout every tender (${notice ? 'with' : 'without'} a message)`, { timeout: 90000 }, async t => {
      const mock = await startMock(0, { limit: 1, notice })
      t.after(mock.close)
      const db = openDb(':memory:')
      const c = createCollector(db, { ...config, url: mock.url, pauseMs: 20, waitMs: 1500 }, { headless: true })
      const captchas = await runToEnd(c)
      assert.equal(c.state.message, 'Finished: 5 found, 5 new awards, 1 skipped, 1 failed.')
      assert.equal(captchas, 4)
      assert.match(listRuns(db).find(r => r.category === 'Goods').notes, /ended the session 1 time/)
    })

  test('collector stops when no session lasts long enough to read a tender', { timeout: 60000 }, async t => {
    const mock = await startMock(0, { limit: 0 })
    t.after(mock.close)
    const c = createCollector(openDb(':memory:'), { ...config, url: mock.url, pauseMs: 20, waitMs: 1500 }, { headless: true })
    await runToEnd(c)
    assert.match(c.state.message, /ended 3 sessions in a row/)
  })

  test('collector opens only tenders for the chosen products', { timeout: 60000 }, async t => {
    const mock = await startMock()
    t.after(mock.close)
    const db = openDb(':memory:', 'laptop, keyboard'), c = createCollector(db, { ...config, url: mock.url, pauseMs: 20 }, { headless: true })
    await runToEnd(c)
    assert.equal(c.state.message, 'Finished: 5 found, 3 new awards, 4 skipped, 0 failed.')
    assert.deepEqual([...new Set(listAwards(db).map(a => a.tender_name))], ['Laptops'])
    db.exec("UPDATE settings SET value = 'printer'")
    await runToEnd(c)
    assert.equal(listAwards(db).length, 4)
  })

  test('a portal that cannot be reached is reported as such', { timeout: 30000 }, async () => {
    const c = createCollector(openDb(':memory:'), { ...config, url: 'http://127.0.0.1:9/', pauseMs: 20 }, { headless: true })
    await c.start()
    assert.match(c.state.message, /does not accept connections from this server/)
  })
})
