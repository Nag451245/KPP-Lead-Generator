import test from 'node:test'
import http from 'node:http'
import assert from 'node:assert/strict'
import { createApp } from '../app.js'
import { findContacts, fromGoogle, readContacts } from '../contacts.js'
import { NO_BID, isProduct, keepProducts, listAwards, listCompanies, money, openDb, parseDate, saveAward, siftTenders, splitBidder } from '../db.js'
import { approveAndSend, createDrafts } from '../emails.js'
import { workbook } from '../excel.js'
import { saveRow } from '../open-data.js'

const award = { portal: 'KPPP', tender_number: 'T1', tender_name: 'Laptops', grp: 'G1', item_code: 'I1', bidder_raw: 'ASHA RAO( ASHA TRADERS )', bid_number: 'B1', bid_amount: '₹2,98,800' }

test('parsing', () => {
  assert.deepEqual(splitBidder('SURESHA RAMEGOWDA( SURAM ENGINEERS AND CONTRACTORS )'), { person: 'SURESHA RAMEGOWDA', company: 'SURAM ENGINEERS AND CONTRACTORS' })
  assert.deepEqual(splitBidder('ROADCO'), { person: 'ROADCO', company: 'ROADCO' })
  assert.deepEqual(splitBidder('K REDDY (1)( LNR (INDIA) LTD )'), { person: 'K REDDY', company: 'LNR (INDIA) LTD' })
  assert.deepEqual(splitBidder('S KEMPARAJU (2)'), { person: 'S KEMPARAJU', company: 'S KEMPARAJU' })
  assert.equal(money('₹2,98,800'), 298800)
  assert.equal(money('Rs. 1,000.50'), 1000.5)
  assert.equal(money(''), null)
  assert.equal(parseDate('22-12-2026 17:00').getMonth(), 11)
  assert.equal(parseDate('05-Jan-2027').getDate(), 5)
  assert.equal(parseDate('soon'), null)
})

test('products match whole words, one or many', () => {
  const products = 'desktop, mouse, UPS, IT equipment'
  for (const yes of ['Supply of Desktops', 'keyboard/MOUSE', 'supply of it equipment', '10kVA UPS']) assert.ok(isProduct(yes, products), yes)
  for (const no of ['Mousetraps', 'Setting up groups', 'Road repair', null]) assert.ok(!isProduct(no, products), String(no))
  assert.ok(isProduct('Road repair', ' , '))
  assert.ok(isProduct('C++ (basic)', 'C++ (basic)'))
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

test('open data: every winner once, then replaced by full portal details', () => {
  const db = openDb(':memory:')
  const row = { tenderNumber: 'T1', title: 'Road', department: 'BMTC', category: 'WORKS', publishedDate: '2026-07-18T08:40:47+05:30', closingDate: null, awardedDate: '2026-12-04T06:19:34+05:30', estimatedValue: 1693636.77, biddersJson: '["ASHA RAO( ASHA TRADERS )","ROADCO"]' }
  assert.equal(saveRow(db, row), 2)
  assert.equal(saveRow(db, row), 0)
  assert.deepEqual([listAwards(db)[0].category, listAwards(db)[0].published, listAwards(db)[0].bid_number], ['Works', '18-07-2026', NO_BID])
  assert.equal(saveAward(db, award), true)
  assert.deepEqual(listAwards(db).map(a => [a.bid_number, a.award_date, a.est_value]), [['B1', '2026-12-04', 1693637]])
  assert.equal(listAwards(db, { from: '2026-12-04', to: '2026-12-04' }).length, 1)
  assert.equal(listAwards(db, { from: '2026-12-05' }).length, 0)
  assert.equal(listAwards(db, { entity: 'BMTC' }).length, 0)
  assert.equal(saveRow(db, row), 0)
})

test('evaluated tenders become awarded, and dates come from the day the bids closed', () => {
  const db = openDb(':memory:'), sift = status => siftTenders(db, { id: 'KPPP', windowDays: 30 }, [{ tender_number: 'T1', tender_name: 'Laptops', closing: '05-01-2026 10:00:00' }], status)
  saveAward(db, { ...award, status: 'Evaluation Completed', closing: '05-01-2026 10:00:00' })
  db.exec("UPDATE companies SET email = 'a@example.com'")
  for (const k of ['campaign', 'customer_company', 'offer', 'sender_name', 'sender_phone', 'sender_address']) db.prepare('INSERT INTO settings VALUES (?, ?)').run(k, k)
  sift('Evaluation Completed')
  assert.deepEqual(listAwards(db, { status: 'Evaluation Completed' }).map(a => a.award_date), ['2026-01-05'])
  assert.equal(createDrafts(db), 0)
  sift('Awarded')
  sift('Evaluation Completed')
  assert.equal(listAwards(db, { status: 'Awarded', from: '2026-01-05', to: '2026-01-05' }).length, 1)
  assert.equal(createDrafts(db), 1)
})

test('one clean-up keeps only the products, and companies someone worked on', () => {
  const db = openDb(':memory:'), old = { ...award, tender_name: 'Road', item_code: 'Whole tender', bid_number: NO_BID }
  const save = (tender_number, name, more) => saveAward(db, { ...award, ...more, tender_number, bidder_raw: name })
  save('T1', 'LAPTOP CO', { item_name: 'LAPTOPS' }); save('T1', 'TABLE CO', { item_code: 'I2', item_name: 'Table' })
  save('T2', 'ANNEXURE CO', { item_name: 'As per annexure' })
  for (const name of ['ROADCO', 'CALLED CO', 'BLOCKED CO', 'MAILED CO']) save(name, name, old)
  save('T3', 'BLR LAPTOP CO', { ...old, tender_name: 'Supply of laptops' })
  db.exec(`UPDATE companies SET phone = '080 1234567' WHERE name = 'CALLED CO'; UPDATE companies SET status = 'opted_out' WHERE name = 'BLOCKED CO';
    INSERT INTO emails (company_id, campaign, to_email, subject, body) SELECT id, 'c', 'm@example.com', 's', 'b' FROM companies WHERE name = 'MAILED CO'`)
  keepProducts(db)
  assert.deepEqual(listAwards(db).map(a => a.company).sort(), ['ANNEXURE CO', 'BLR LAPTOP CO', 'LAPTOP CO'])
  assert.deepEqual(listCompanies(db).map(c => c.name).sort(), ['ANNEXURE CO', 'BLOCKED CO', 'BLR LAPTOP CO', 'CALLED CO', 'LAPTOP CO', 'MAILED CO'])
  db.prepare("INSERT INTO settings VALUES ('products', 'scanner')").run()
  keepProducts(db)
  assert.equal(listAwards(db).length, 3)
})

test('contacts are read from a company website, and never from inside the server', async () => {
  const pages = { 'https://a.in/': '<a href="/contact-us">Contact</a> logo@2x.png <script>"x@y.com"</script> 2026-12-22', 'https://a.in/contact-us': 'Call 080 23456789 or <a href="mailto:info@a.in?subject=x">write</a>' }
  const get = async url => ({ url, html: pages[url.href] })
  assert.deepEqual(await findContacts('a.in', get), { email: 'info@a.in', phone: '080 23456789', source: 'https://a.in/contact-us' })
  assert.deepEqual(readContacts('<a href="tel:+919845012345">x</a> sales&#64;b.co.in'), { email: 'sales@b.co.in', phone: '+919845012345' })
  assert.deepEqual(readContacts('GST 29ABCDE1234F1Z5, 298800.00, tender 20261234567'), { email: null, phone: null })
  for (const p of ['09845012345', '080 2345 6789', '+91 80 4123 4567', '0821-2345678', '08041234567', '+91-98450-12345']) assert.equal(readContacts(`Call ${p}.`).phone, p)
  for (const url of ['http://127.0.0.1:1/', 'http://localhost:1/', 'http://169.254.169.254/', 'http://[::1]/', 'http://2130706433/', 'http://[::ffff:127.0.0.1]/', 'file:///etc/passwd', 'ftp://a.in/']) await assert.rejects(findContacts(url), /not public|not look right|ENOTFOUND/, url)
})

test('Google results: only this company, and saved unseen only when the panel is clearly its own', async () => {
  const get = async url => { if (url.hostname !== 'www.somindra.in') throw new Error('no'); return { url, html: 'mail@somindra.in' } }
  const panel = 'SOMINDRA MARKETING\n4.7\nAddress: 26, Vidya Nagar, Hubballi, Karnataka 580031\nPhone: 094480 66656\nHours: Open'
  const own = 'CONTACT US\nSomindra Marketing\nhttps://www.somindra.in › contact_us\nTel : 0836-2370009'
  assert.deepEqual(await fromGoogle('SOMINDRA MARKETING', { panel, website: 'https://www.google.com/goto?url=x', results: [own] }, get),
    { website: 'https://www.somindra.in', address: '26, Vidya Nagar, Hubballi, Karnataka 580031', phone: '094480 66656', email: 'mail@somindra.in', source: 'Google, https://www.somindra.in/', sure: true })
  // Another company's panel and website are left alone. A listing that names this one is only a suggestion.
  const other = await fromGoogle('SIDDAGANGA COMPUTERS', { panel, website: 'https://x.in', results: ['Siddaganga Mutt\nhttps://siddagangamath.org\n080 23456789', 'Siddaganga Computers\nhttps://www.facebook.com › sc\n98450 12345'] }, get)
  assert.deepEqual(other, { website: null, address: null, phone: '98450 12345', email: null, source: 'www.facebook.com', sure: false })
  assert.equal((await fromGoogle('SOMINDRA MARKETING', { panel: panel.replace('Karnataka', 'Kerala') }, get)).sure, false)
  const shops = 'Places\nAS Innovations\n4.5(10) · Computer shop\nMysuru, Karnataka · 098450 12345\nOpen'
  assert.deepEqual(await fromGoogle('A S INNOVATIONS', { text: shops }, get), { website: null, address: null, phone: '098450 12345', email: null, source: 'Google Maps', sure: false })
  assert.equal((await fromGoogle('S INNOVATIONS', { text: shops }, get)).phone, null)
  assert.deepEqual(await fromGoogle('NOBODY', {}, get), { website: null, address: null, phone: null, email: null, source: null, sure: false })
})

test('with a password set, everything except the health check needs it', async t => {
  const server = createApp({ db: openDb(':memory:'), collector: { state: { status: 'idle' } }, password: 'pa:ss' })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const status = async (path, pass) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`,
    { headers: pass ? { authorization: `Basic ${btoa(`nag:${pass}`)}` } : {} })).status
  assert.equal(await status('/healthz'), 200)
  assert.equal(await status('/'), 200)
  for (const path of ['/api/awards', '/awards.xlsx']) {
    assert.equal(await status(path), 401)
    assert.equal(await status(path, 'wrong'), 401)
    assert.equal(await status(path, 'pa:ss'), 200)
  }
  assert.equal(await status('/api/awards?limit=0', 'pa:ss'), 400)

  const base = `http://127.0.0.1:${server.address().port}`
  const login = password => fetch(`${base}/api/login`, { method: 'POST', headers: { 'x-forwarded-proto': 'https' }, body: JSON.stringify({ password }) })
  const using = async cookie => (await fetch(`${base}/api/awards`, { headers: { cookie } })).status
  assert.equal((await login('wrong')).status, 401)
  const set = (await login('pa:ss')).headers.get('set-cookie'), session = set.split(';')[0]
  assert.match(set, /HttpOnly; SameSite=Strict; Max-Age=2592000; Secure/)
  assert.equal(await using(session), 200)
  assert.equal(await using(session.replace(/=\d/, '=9')), 401)
  assert.equal(await using('session='), 401)
})

test('the password is chosen once, with the setup code, and only its hash is kept', async t => {
  const db = openDb(':memory:')
  const server = createApp({ db, collector: { state: { status: 'idle' } }, setupCode: 'abc123' })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  const post = (path, body) => fetch(`${base}/api/${path}`, { method: 'POST', body: JSON.stringify(body) })
  const read = cookie => fetch(`${base}/api/settings`, { headers: { cookie } })
  const password = 'long enough'
  const locked = await read('session=9999999999999.x')
  assert.deepEqual([locked.status, (await locked.json()).setup], [401, true])
  assert.equal((await post('login', { password: '' })).status, 401)
  assert.equal((await post('setup', { password })).status, 403)
  assert.equal((await post('setup', { code: 'wrong', password })).status, 403)
  assert.equal((await post('setup', { code: 'abc123', password: 'short' })).status, 400)
  const done = await post('setup', { code: 'abc123', password })
  assert.equal(done.status, 200)
  assert.equal((await post('setup', { code: 'abc123', password: 'someone else' })).status, 409)
  assert.equal((await post('login', { password: 'someone else' })).status, 401)
  assert.equal((await post('login', { password })).status, 200)
  const settings = await read(done.headers.get('set-cookie').split(';')[0])
  assert.equal(settings.status, 200)
  assert.ok(!('password' in await settings.json()))
  assert.ok(!db.prepare("SELECT value FROM settings WHERE key = 'password'").get().value.includes(password))
})

test('only the open test copy answers other hosts without a password', async t => {
  for (const [open, status] of [[true, 200], [false, 403]]) {
    const server = createApp({ db: openDb(':memory:'), collector: { state: { status: 'idle' } }, open })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    t.after(() => server.close())
    const got = await new Promise(r => http.get({ port: server.address().port, host: '127.0.0.1', path: '/api/awards', headers: { host: 'x.run.app' } }, res => { res.resume(); r(res.statusCode) }))
    assert.equal(got, status)
  }
})

test('emails: one per company, only after approval, never to an opted-out address', async () => {
  const db = openDb(':memory:'), sent = []
  const mailer = { send: async m => { sent.push(m) } }
  saveAward(db, award)
  saveAward(db, { ...award, tender_number: 'T2' })
  saveAward(db, { ...award, bid_number: 'B2', bidder_raw: 'OTHER CO' })
  saveAward(db, { ...award, tender_number: 'T3', tender_name: 'Road', bidder_raw: 'ROAD CO' })
  db.exec("UPDATE companies SET email = 'road@example.com' WHERE name = 'ROAD CO'")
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
  assert.equal(listCompanies(db).find(c => c.id === 1).stage, 'contacted')
  db.exec("UPDATE companies SET stage = 'closed' WHERE id = 1; UPDATE settings SET value = 'next' WHERE key = 'campaign'")
  assert.equal(createDrafts(db), 0)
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
  assert.equal((await post({ path: 'company', id: 1, phone: '080 1234567' })).status, 400)
  assert.equal((await post({ path: 'company', id: 1, phone: 'call me', email_source: 'site' })).status, 400)
  assert.equal((await post({ path: 'company', id: 1, phone: '+91 80 1234567', address: 'Hubballi', email_source: 'site' })).status, 200)
  assert.deepEqual([listCompanies(db)[0].email, listCompanies(db)[0].phone, listCompanies(db)[0].address], [null, '+91 80 1234567', 'Hubballi'])
  assert.equal((await post({ path: 'stage', id: 1, stage: 'won' })).status, 400)
  assert.equal((await post({ path: 'stage', id: 1, stage: 'interested' })).status, 200)
  assert.equal((await post({ path: 'company', id: 1, phone: '080 1234567', email_source: 'site', notes: 'Call Monday', follow_up: '2026-12-28' })).status, 200)
  assert.equal((await post({ path: 'company', id: 1, follow_up: 'soon' })).status, 400)
  assert.deepEqual([listCompanies(db)[0].stage, listCompanies(db)[0].notes, listCompanies(db)[0].follow_up], ['interested', 'Call Monday', '2026-12-28'])
  assert.equal((await post({ path: 'block', id: 1, status: 'opted_out' })).status, 200)
  assert.equal((await post({ path: 'company', id: 1, email: 'c@example.com', email_source: 'site' })).status, 400)
})
