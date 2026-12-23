// Loads the real extension in a browser, against the mock portal and a password-protected app on another host.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createApp } from '../app.js'
import { listAwards, listCompanies, listRuns, openDb, saveAward } from '../db.js'
import { startMock } from './mock-portal.js'

const folder = fileURLToPath(new URL('../../extension', import.meta.url))

async function setUp(t, mockOptions, products) {
  const mock = await startMock(0, { slow: true, ...mockOptions })
  const portal = mock.url.replace('127.0.0.1', 'localhost')
  const db = openDb(':memory:')
  db.prepare("INSERT INTO settings VALUES ('products', ?)").run(products)
  const server = createApp({ db, collector: { state: { status: 'idle' } }, password: 'secret', portal: { url: portal, pauseMs: 100, busyWaitMs: 500, waitMs: 4000, windowDays: 90 } })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const app = `http://127.0.0.1:${server.address().port}`
  // The same extension, pointed at the test servers.
  const copy = join(mkdtempSync(join(tmpdir(), 'leads-ext-')), 'extension')
  cpSync(folder, copy, { recursive: true })
  for (const f of readdirSync(copy)) writeFileSync(join(copy, f), readFileSync(join(copy, f), 'utf8')
    .replaceAll('https://www.google.com/*', 'http://localhost/*').replaceAll('https://www.google.com/', portal)
    .replaceAll('https://kppp.karnataka.gov.in/*', 'http://localhost/*').replaceAll('https://kppleadgenerator.netlify.app/*', 'http://127.0.0.1/*').replaceAll('https://kppleadgenerator.netlify.app', app).replace('value="365"', 'value="90"'))
  const browser = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'leads-profile-')), {
    ...process.platform === 'win32' ? { channel: 'msedge' } : {}, headless: false, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--headless=new', `--disable-extensions-except=${copy}`, `--load-extension=${copy}`] })
  t.after(async () => { await browser.close(); server.close(); mock.close() })
  const page = await browser.newPage()
  const logIn = async () => { await page.goto(app); await page.fill('#password', 'secret'); await page.click('#loginButton'); await page.waitForSelector('nav:not([hidden])') }
  return { db, page, portal, logIn }
}
// The box is closed to the page, so tests press its button by position and read results from the database.
const press = async page => {
  await page.waitForTimeout(1500)
  const { width, height } = page.viewportSize()
  await page.mouse.click(width - 290, height - 40)
}
async function untilFinished(db, page) {
  let captchas = 0
  for (const end = Date.now() + 100000; !listRuns(db).length;) {
    if (Date.now() > end) throw new Error('The extension did not finish')
    if (await page.locator('#code').isVisible().catch(() => false)) {
      await page.fill('#code', 'Q7RX').then(() => page.click('[value=Check]')).then(() => { captchas++ }, () => {})
    }
    await page.waitForTimeout(200)
  }
  return captchas
}

describe('extension', { concurrency: 3 }, () => {
test('extension: one captcha, every winner, sent to the app', { timeout: 120000 }, async t => {
  const { db, page, portal, logIn } = await setUp(t, {}, 'laptop, printer')
  await logIn()
  await page.goto(portal)
  await press(page)
  assert.equal(await untilFinished(db, page), 1)
  const log = await page.evaluate(() => sessionStorage.getItem('leads-log'))
  assert.match(log, /laptop: page 1 has 3 tenders/)
  assert.match(log, /RDPR\/1: \d winners read, \d new\. Sent to the app/)
  const [run] = listRuns(db)
  assert.deepEqual([run.status, run.found, run.added, run.skipped, run.failed, run.notes], ['finished', 7, 6, 3, 0, ''])
  assert.equal(run.category, 'Chrome extension: Awarded and Evaluation Completed, last 90 days')
  assert.deepEqual(listAwards(db, { status: 'Evaluation Completed' }).map(a => a.tender_number), ['EC/1'])
  const a = listAwards(db).find(a => a.tender_number === 'RDPR/1' && a.item_code === 'LP-1001' && a.bid_number === 'B2')
  // The pop-up first shows the previous item's winner; that one must not be saved for this item.
  assert.deepEqual(listAwards(db).filter(a => a.grp === 'Second').map(a => a.bid_number), ['B1'])
  // The table in the laptop tender is skipped; a tender without any product name is read whole.
  assert.equal(listAwards(db).some(a => a.item_code === 'NMT023'), false)
  assert.equal(listAwards(db).find(a => a.tender_number === 'BNU/2').item_name, 'As per annexure')
  const lump = listAwards(db).find(a => a.tender_number === 'BNU/3')
  assert.deepEqual([lump.item_name, lump.company, lump.bid_amount], ['Printers and monitoring of roads', 'ROADCO', '7.00'])
  assert.deepEqual([a.item_name, a.company, a.bidder, a.bid_amount, a.est_value, a.grp, a.category], ['LAPTOPS', 'ASHA TRADERS', 'ASHA RAO', '50000.00', 212672, 'Default', 'Goods'])
})

test('extension: carries on after silent logouts, over several pages, with unnamed icons', { timeout: 120000 }, async t => {
  const { db, page, portal, logIn } = await setUp(t, { many: 10, limit: 4, notice: false, named: false }, 'scanner')
  await logIn()
  await page.goto(portal)
  await press(page)
  assert.equal(await untilFinished(db, page), 3)
  const [run] = listRuns(db)
  assert.deepEqual([run.status, run.found, run.added, run.failed, run.notes], ['finished', 10, 10, 0, ''])
  assert.equal(new Set(listAwards(db).map(a => a.tender_number)).size, 10)
})

// Requests: 1 laptop search, 2 its tender, 3 printer search, 4 and 5 its tenders. Two breaks in a row, then one while reading.
test('extension: waits and carries on when KPPP is busy', { timeout: 120000 }, async t => {
  const { db, page, portal, logIn } = await setUp(t, { busy: [3, 4, 6], popBusy: [1, 3], popSlow: [5] }, 'laptop, printer')
  await logIn()
  await page.goto(portal)
  await press(page)
  assert.equal(await untilFinished(db, page), 1)
  const [run] = listRuns(db)
  assert.deepEqual([run.status, run.found, run.added, run.failed, run.notes], ['finished', 7, 6, 0, ''])
  // A busy pop-up repeats only that item, not the whole tender.
  const log = JSON.parse(await page.evaluate(() => sessionStorage.getItem('leads-log')))
  assert.equal(log.filter(l => l.includes('Tender Number "RDPR/1"')).length, 1)
  assert.equal(log.filter(l => l.includes('error 503). Break')).length, 5)
  assert.equal(log.filter(l => l.includes('slowly. Break')).length, 1)
})

// Searches as above. The second product shows the first one's result again, which has its name too; then a tender gets the wrong results four times, and the next one too.
test('extension: never trusts the results of another search', { timeout: 120000 }, async t => {
  const { db, page, portal, logIn } = await setUp(t, { stale: [3, 5, 6, 7, 8, 9, 10, 11, 12] }, 'laptop, printer')
  await logIn()
  await page.goto(portal)
  await press(page)
  await untilFinished(db, page)
  const [run] = listRuns(db)
  assert.equal(run.status, 'stopped')
  assert.equal(run.failed, 1)
  assert.match(run.notes, /BNU\/2: KPPP kept showing.*\n.*wrong results, so the run stopped/)
  assert.deepEqual([...new Set(listAwards(db).map(a => a.tender_number))], ['RDPR/1'])
})

test('extension: what was read before KPPP refuses is already in the app', { timeout: 120000 }, async t => {
  const { db, page, portal, logIn } = await setUp(t, { busy: [3, 4, 5, 6, 7, 8] }, 'laptop, printer')
  await logIn()
  await page.goto(portal)
  await press(page)
  await untilFinished(db, page)
  assert.equal(listRuns(db)[0].status, 'stopped')
  assert.match(listRuns(db)[0].notes, /stayed busy/)
  assert.deepEqual([...new Set(listAwards(db).map(a => a.tender_number))], ['RDPR/1'])
})

test('extension: fills in and saves a company from Google', { timeout: 60000 }, async t => {
  const { db, page, logIn } = await setUp(t, {}, 'laptop')
  saveAward(db, { portal: 'KPPP', tender_number: 'T1', tender_name: 'Laptops', item_code: 'I1', bidder_raw: 'ASHA RAO( ASHA TRADERS )', bid_number: 'B1' })
  await logIn()
  await page.getByRole('button', { name: 'Leads', exact: true }).click()
  await page.getByRole('button', { name: 'Find details' }).click()
  await page.getByText('Found and saved for ASHA TRADERS').waitFor({ timeout: 30000 })
  const [c] = listCompanies(db)
  assert.deepEqual([c.website, c.phone, c.email, c.address], ['https://www.ashatraders.invalid', '094480 66656', 'mail@ashatraders.invalid', '26, Vidya Nagar, Hubballi, Karnataka 580031'])
  // Nothing about this one, then no results at all, then a shop beside the map. That could be another shop, so it is not saved.
  saveAward(db, { portal: 'KPPP', tender_number: 'T2', tender_name: 'Laptops', item_code: 'I1', bidder_raw: 'RAVI( KEMPA COPIERS. )', bid_number: 'B2' })
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  await page.getByRole('button', { name: 'Leads', exact: true }).click()
  await page.locator('.list button', { hasText: 'KEMPA' }).click()
  await page.getByRole('button', { name: 'Find details' }).click()
  await page.getByText('Found: phone.').waitFor({ timeout: 40000 })
  assert.equal(await page.getByLabel('Phone').inputValue(), '098450 12345')
  assert.equal(listCompanies(db).find(c => c.name.startsWith('KEMPA')).phone, null)
  assert.equal(page.context().pages().some(p => p.url().includes('/search')), false)
})

test('extension: without a login nothing starts', { timeout: 60000 }, async t => {
  const { db, page, portal } = await setUp(t, {}, 'laptop')
  await page.goto(portal)
  await press(page)
  await page.waitForTimeout(3000)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('leads-run')), null)
  assert.equal(listRuns(db).length, 0)
})
})
