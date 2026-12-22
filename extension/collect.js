// Works KPPP's own page the way a person does: search, open each tender, read the winners, close, next.
// The captcha is left to the person. Labels and column names come from the app (portals/kppp.json).

const APP = 'https://kppleadgenerator.netlify.app'
class Stop extends Error {}
class SessionEnded extends Error {}
class Busy extends Stop {}

async function ask(type, data) {
  const { value, error } = await chrome.runtime.sendMessage({ type, ...data })
  if (error) throw new Stop(error)
  return value
}
const sleep = ms => ask('sleep', { ms })

// What is left to do survives a reload of the page, which is how a new KPPP session is opened.
const KEY = 'leads-run'
const store = {
  load: () => JSON.parse(sessionStorage.getItem(KEY) ?? 'null'),
  save: run => sessionStorage.setItem(KEY, JSON.stringify(run)),
  clear: () => sessionStorage.removeItem(KEY),
}

// ---- The box on the page
const host = document.body.appendChild(document.createElement('div'))
const box = host.attachShadow({ mode: 'closed' })
box.innerHTML = `<style>
  section { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; width: 320px; padding: 14px 16px; border-radius: 6px; background: #fff; color: #241a3d; border: 2px solid #f5b800; font: 15px/1.45 system-ui, sans-serif }
  b { display: block; margin-bottom: 4px } p { margin: 0 0 10px; overflow-wrap: anywhere } a { color: inherit }
  button { font: inherit; font-weight: 600; padding: 7px 14px; border-radius: 5px; border: 1px solid #3d2a78; background: #3d2a78; color: #fff; cursor: pointer; margin-right: 6px }
  button.second { background: none; border: 0; padding: 7px 4px; color: #3d2a78; text-decoration: underline; font-weight: 400 }
  pre { height: 220px; overflow: auto; margin: 0 0 10px; padding: 8px; background: #f2f1f7; font: 12px/1.5 ui-monospace, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere } button:focus-visible { outline: 3px solid #f5b800 } [hidden] { display: none }
</style><section aria-label="Tender award leads"><b>Tender award leads</b><p role="status"></p><pre tabindex="0" aria-label="Log" hidden></pre>
<button id="go">Collect</button><button id="stop" hidden>Stop</button><button id="show" class="second" aria-expanded="false">Show log</button><button id="save" class="second">Save log</button></section>`
const $ = s => box.querySelector(s)

// The log survives a reload of the page, like the run itself.
const LOG = 'leads-log'
const lines = JSON.parse(sessionStorage.getItem(LOG) ?? '[]')
const showLines = () => { $('pre').textContent = lines.join('\n'); $('pre').scrollTop = 1e9 }
function log(text) {
  lines.push(`${new Date().toLocaleTimeString('en-GB')}  ${text}`)
  lines.splice(0, lines.length - 2000)
  sessionStorage.setItem(LOG, JSON.stringify(lines))
  showLines()
}
const show = text => { $('p').textContent = text }
const say = text => { show(text); log(text) }
$('#show').onclick = () => {
  $('pre').hidden = !$('pre').hidden
  $('#show').textContent = $('pre').hidden ? 'Show log' : 'Hide log'
  $('#show').ariaExpanded = String(!$('pre').hidden)
  showLines()
}
const working = yes => { $('#go').hidden = yes; $('#stop').hidden = !yes }

let cfg, products, run, stopping = false, worked = false, resumed = false, problemPage = null
function keepPage() {
  problemPage = document.documentElement.outerHTML
}
// One text file: the log, then the HTML of the page where the last problem was, or of this page.
$('#save').onclick = () => {
  const text = `Extension ${chrome.runtime.getManifest().version}, ${navigator.userAgent}\n${lines.join('\n')}\n\n==== PAGE ${location.href}\n${problemPage ?? document.documentElement.outerHTML}`
  Object.assign(document.createElement('a'), { download: 'kppp-log.txt', href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })) }).click()
}

// ---- Reading and using the page
const clean = s => (s ?? '').replace(/\s+/g, ' ').trim()
const isVisible = e => !!e && e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0
function xpath(query, from = document) {
  const found = document.evaluate(query, from, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null)
  return Array.from({ length: found.snapshotLength }, (_, i) => found.snapshotItem(i)).filter(isVisible)
}
// KPPP ends every column heading with a no-break space, which XPath does not count as a space.
const heading = text => `*[normalize-space(translate(., '\u00a0', ' '))='${text}']`
const table = name => xpath(`//table[(thead|tbody)/tr[1]/${heading(cfg.tables[name])}]`)[0]
const field = name => xpath(`//text()[translate(normalize-space(.), '*:\u00a0 ', '')='${cfg.fields[name].replaceAll(' ', '')}']/following::*[self::input[not(@type='hidden')] or self::select][1]`)[0]
const regex = selector => { const [, body, flags] = /^text=\/(.*)\/(\w*)$/.exec(selector); return new RegExp(body, flags) }
const headers = t => [...t.rows[0].cells].map(h => clean(h.innerText))
// Tables hold other tables here (a group's items), so only a table's own rows count. A row with fewer cells is a message.
const ownRows = t => [...t.tBodies].flatMap(b => [...b.rows]).filter(r => r.querySelector(':scope > td') && !r.querySelector('table') && r.cells.length === t.rows[0].cells.length)
function pick(t, row, columns) {
  const heads = headers(t).map(h => h.toLowerCase())
  return Object.fromEntries(Object.entries(columns).map(([f, names]) => [f, clean(row.cells[heads.findIndex(h => names.some(n => n.toLowerCase() === h))]?.innerText).replace(/^-+$/, '')]))
}
// The table may have an empty extra column at the end, so the cell is found by its heading.
const icons = (name, row) => xpath(`./td[position() = count(ancestor::table[1]/*/tr[1]/${heading(cfg.icons[name])}/preceding-sibling::*) + 1]//*[self::button or self::a or self::i or self::img or self::svg or self::span]`, row)
const closeAfter = t => xpath("following::*[self::button or self::a or self::input][normalize-space(.)='Close' or @value='Close']", t)[0]

const fire = (e, ...types) => types.forEach(type => e.dispatchEvent(new MouseEvent(type, { bubbles: !/enter/.test(type), cancelable: true, view: window })))
const hover = e => fire(e, 'mouseenter', 'mouseover', 'mousemove')
async function click(e, what) {
  if (!e) throw new Error(`KPPP's page has no ${what}`)
  log(`  click: ${what}`)
  e.scrollIntoView({ block: 'center' })
  hover(e)
  fire(e, 'mousedown', 'mouseup', 'click')
  await settle()
}
function type(input, text) {
  input.value = text
  for (const name of ['input', 'change']) input.dispatchEvent(new Event(name, { bubbles: true }))
}

// Waits politely, then until KPPP has finished answering. Ends the run if KPPP refuses.
async function settle() {
  await sleep(cfg.pauseMs)
  const { dataset } = document.documentElement
  for (const end = Date.now() + cfg.waitMs; Number(dataset.leadsOpen) > 0 && Date.now() < end;) await sleep(200)
  if (stopping) throw new Stop('Stopped.')
  const status = Number(dataset.leadsStatus)
  if (Number(dataset.leadsOpen) > 0) log('  KPPP has not finished answering yet')
  if (status) log(`  KPPP answered with error ${status}`)
  if (status >= 502 && status <= 504) throw new Busy(`KPPP is busy (error ${status}).`)
  if (status === 403 || status === 429 || status >= 500) throw new Stop(`KPPP answered with error ${status}, so the run stopped.`)
  if ((worked && status === 401) || regex(cfg.selectors.sessionEnded).test(document.body.innerText)) throw new SessionEnded('KPPP ended the session.')
}
async function waitFor(find, what, ms = cfg.waitMs) {
  for (const end = Date.now() + ms; ;) {
    const found = find()
    if (found) return found
    if (stopping) throw new Stop('Stopped.')
    if (Date.now() > end) throw new Error(`${what} did not appear`)
    await sleep(300)
  }
}

// ---- The steps
async function form() {
  if (table('bidders')) await click(closeAfter(table('bidders')), 'Close button')
  if (table('groups')) await click(closeAfter(table('groups')), 'Close button')
  await waitFor(() => field('status'), 'The search form')
}
async function choose(name, option) {
  const select = await waitFor(() => field(name), `The ${cfg.fields[name]} list`)
  if (clean(select.selectedOptions?.[0]?.text) === option) return
  const at = [...select.options ?? []].findIndex(o => clean(o.text) === option)
  if (at < 0) throw new Error(`"${option}" is not in the ${cfg.fields[name]} list`)
  log(`  choose: ${cfg.fields[name]} = ${option}`)
  select.selectedIndex = at
  for (const e of ['input', 'change']) select.dispatchEvent(new Event(e, { bubbles: true }))
  await settle()
}
async function search(category, { name = '', number = '' }) {
  await form()
  await choose('category', category)
  await choose('status', cfg.status)
  if (!field('tenderName')) await click([...document.querySelectorAll(cfg.selectors.advancedSearch)].find(isVisible), 'arrow that opens Advanced Search')
  // KPPP keeps the page number for the next search, so go back to the first page before it.
  const first = table('results') && pager('1')
  if (first) await click(first, 'page 1')
  log(`  type: Tender Number "${number}", Tender Name "${name}"`)
  type(field('tenderNumber'), number)
  type(await waitFor(() => field('tenderName'), 'The Tender Name box'), name)
  await click(xpath(cfg.selectors.search.replace('xpath=', ''))[0], 'Search button')
  // Zero results must be KPPP's answer, never a table that could not be read.
  await waitFor(() => results().length || (table('results') && regex(cfg.selectors.noResults).test(table('results').innerText)), 'A results table that can be read')
}
const results = () => { const t = table('results'); return t ? ownRows(t).map(row => ({ row, tender: pick(t, row, cfg.resultColumns) })) : [] }
// The arrow is drawn by the page's styling, so it has no text of its own.
const arrow = () => xpath("following::li[contains(@class, 'pagination-next')]", table('results'))[0]
const pager = text => xpath(`(.//*[self::a or self::button or self::li[not(.//a or .//button)]] | following::*[self::a or self::button or self::li[not(.//a or .//button)]])[normalize-space(.)='${text}' or normalize-space(.)='page ${text}']`, table('results'))[0]

// Each product's tenders are read before the next product is searched, so results reach the app early.
async function work() {
  while (run.searches.length) {
    if (!run.searches[0].done) await findTenders(run.searches[0])
    await readTenders(run.searches[0].word)
    run.searches.shift()
    store.save(run)
  }
}

async function findTenders(job) {
  const { category, word } = job
  say(`Searching KPPP for "${word || 'everything'}". ${run.added} new awards saved so far, ${run.searches.length - 1} more products after this.`)
  await search(category, { name: word })
  for (let number = 2, previous = ''; ; number++) {
    const tenders = results().map(r => r.tender)
    if (tenders.some(t => !t.tender_number)) throw new Error('Cannot read the tender numbers')
    const page = tenders.map(t => t.tender_number).join('|')
    if (!tenders.length || page === previous) break
    previous = page
    const { read, stop } = await ask('sift', { tenders })
    const unseen = tenders.filter(t => !run.seen.includes(t.tender_number)).map(t => t.tender_number)
    const wanted = read.filter(t => unseen.includes(t.tender_number))
    run.seen.push(...unseen)
    run.found += unseen.length
    run.skipped += unseen.length - wanted.length
    run.tenders.push(...wanted.map(t => ({ ...t, category })))
    store.save(run)
    say(`${word}: page ${number - 1} has ${tenders.length} tenders, ${wanted.length} to open (${run.tenders.length} in total).`)
    if (stop) { log('  the rest of the list is too old'); break }
    const next = pager(number) ?? arrow()?.querySelector('a')
    if (!next || next.closest('[disabled], [aria-disabled=true], .disabled')) {
      if (!arrow() && number === 2 && tenders.length >= 20) run.notes.push(`"${word}": no page numbers were found, so only the first page was checked.`)
      break
    }
    await click(next, `page ${number}`)
  }
  worked = job.done = true
  run.idle = run.busy = 0
  run.total = run.tenders.length
  store.save(run)
}

async function openBidders(row) {
  const named = scope => [...scope.querySelectorAll(cfg.selectors.viewBidders)]
  if (named(row)[0]) return click(named(row)[0], 'View Selected Bidders')
  const dots = icons('results', row).at(-1)
  if (!dots) throw new Error('No Actions icons for this tender')
  await click(dots, 'last Actions icon')
  const opened = named(row)[0] ?? named(document).find(isVisible)
  if (opened) return click(opened, 'View Selected Bidders')
  // The icon has no readable name: point at each one until its tooltip appears.
  for (const icon of icons('results', row)) {
    hover(icon)
    await sleep(500)
    if (/View Selected Bidder/i.test(document.body.innerText)) return click(icon, 'View Selected Bidders, found by its tooltip')
    fire(icon, 'mouseout', 'mouseleave')
  }
  throw new Error('No "View Selected Bidders" icon for this tender')
}

async function readWinners(tender) {
  const number = tender.tender_number
  await search(tender.category, { number })
  const found = results().find(r => r.tender.tender_number === number)
  if (!found) throw new Error('A search for its number did not find it')
  await openBidders(found.row)
  const rows = name => table(name) ? ownRows(table(name)) : []
  await waitFor(() => rows('groups').length || rows('bidders').length, 'The Selected Bidders page')
  // Winners must never be saved under another tender.
  const shown = clean(document.body.innerText), at = shown.indexOf(number)
  if (at < 0 || /[\w/-]/.test(shown[at + number.length] ?? '')) throw new Error('KPPP opened a different tender')
  // A lump sum tender has one winner for everything and no list of items.
  if (!table('groups')) return rows('bidders').map(r => ({ item_name: tender.tender_name, ...pick(table('bidders'), r, cfg.bidderColumns) }))
  const winners = [], groupRows = () => rows('groups')
  // Only the person's own products are opened. When no item is named like one, all of them are.
  for (const all of [false, true]) {
    if (winners.length) break
    if (all) log('  no item is named like your products, so all items are read')
    for (let g = 0; g < groupRows().length; g++) {
      const group = pick(table('groups'), groupRows()[g], cfg.groupColumns)
      if (!table('items')) await click(icons('groups', groupRows()[g]).at(-1), 'arrow for the group')
      await waitFor(() => rows('items').length, 'The list of items')
      for (let i = 0; i < ownRows(table('items')).length; i++) {
        const row = ownRows(table('items'))[i], item = pick(table('items'), row, cfg.itemColumns)
        if (!all && !products.test(row.innerText)) { log(`  skip item ${i + 1}: ${item.item_name}`); continue }
        const { dataset } = document.documentElement
        delete dataset.leadsStatus
        // After a break the same icon asks KPPP again, so the items already read are kept.
        for (let done = false; !done;) {
          try { await click(icons('items', ownRows(table('items'))[i]).at(-1), `bidder icon for item ${i + 1}`); if (Number(dataset.leadsOpen) > 0) throw new Busy('KPPP is answering slowly.'); done = true } catch (e) { if (!(e instanceof Busy)) throw e; await takeBreak(e) }
        }
        run.busy = 0
        // Until KPPP answers, the pop-up shows the previous item's winner.
        if (Number(dataset.leadsStatus) >= 400) throw new Error('KPPP did not send the bidders of an item')
        await waitFor(() => rows('bidders').length, 'The bidder pop-up')
        const bidders = table('bidders')
        winners.push(...ownRows(bidders).map(r => ({ ...item, ...group, ...pick(bidders, r, cfg.bidderColumns) })))
        await click(closeAfter(bidders), 'Close button')
        await waitFor(() => !table('bidders'), 'The page behind the pop-up')
      }
      // Closed again, so the next group's items are the only ones on screen.
      if (g < groupRows().length - 1 || (!all && !winners.length)) {
        await click(icons('groups', groupRows()[g]).at(-1), 'arrow for the group')
        await waitFor(() => !table('items'), 'The closed group')
      }
    }
  }
  if (!winners.length) throw new Error('No bidders found on the Selected Bidders page')
  return winners
}

const lostSession = async e => e instanceof SessionEnded || ((worked || resumed) && !(await form().then(() => true, e => { if (e instanceof Stop) throw e; return false })))

async function readTenders(word) {
  while (run.tenders.length) {
    const [tender] = run.tenders, number = tender.tender_number
    say(`${word}: reading ${number}, ${run.total - run.tenders.length + 1} of ${run.total}. ${run.added} new awards so far. Keep this tab open.`)
    if (!(await ask('claim', { number }))) log(`  ${number}: another tab is reading it`)
    else {
      try {
        const { category, ...rest } = tender
        const winners = await readWinners(tender)
        const { added } = await ask('save', { category, tender: rest, winners })
        run.added += added
        log(`  ${number}: ${winners.length} winners read, ${added} new. Sent to the app.`)
        worked = true
        run.idle = run.busy = 0
        run.fresh = false
      } catch (e) {
        if (e instanceof Stop) throw e
        keepPage()
        log(`  ${number} FAILED: ${e.message}`)
        // A session that has read something may simply have run out. A tender that ends two fresh ones is left out.
        const lost = await lostSession(e)
        if (lost && !(run.fresh && run.lostOn === number)) {
          if (run.fresh) run.lostOn = number
          throw new SessionEnded(e.message)
        }
        run.failed++
        run.notes.push(`${number}: ${e.message}`)
        if (lost) { run.tenders.shift(); throw new SessionEnded(e.message) }
      }
    }
    run.tenders.shift()
    store.save(run)
  }
}

// KPPP asked for a break: wait 1, 2, 4 and then 8 minutes, and click more slowly afterwards.
async function takeBreak(e) {
  if (++run.busy > 4) throw new Stop(`${e.message} It stayed busy after four breaks. Try again later.`)
  store.save(run)
  cfg.pauseMs = Math.min(cfg.pauseMs * 1.5, Math.max(cfg.pauseMs, 10000))
  log(`${e.message} Break ${run.busy}.`)
  for (const end = Date.now() + cfg.busyWaitMs * 2 ** (run.busy - 1); Date.now() < end;) {
    if (stopping) throw new Stop('Stopped.')
    show(`${e.message} Trying again in ${Math.ceil((end - Date.now()) / 1000)} seconds. ${run.added} new awards so far.`)
    await sleep(1000)
  }
  delete document.documentElement.dataset.leadsStatus
}

async function finish(status, message) {
  store.clear()
  working(false)
  // Anything left can be continued from the same page.
  $('#go').textContent = run.searches.length ? 'Continue' : 'Collect'
  const { found, added, skipped, failed, notes } = run
  if (status !== 'finished') notes.push(message)
  else if (!found) { keepPage(); notes.push('Found zero tenders. KPPP\'s page may have changed.') }
  say(status === 'finished' ? `Finished: ${found} found, ${added} new awards, ${skipped} skipped, ${failed} failed.${notes.length ? ` ${notes[0]}` : ''}` : message)
  await ask('finish', { run: { status, found, added, skipped, failed, notes: notes.join('\n') } }).catch(() => {})
}

async function collect() {
  working(true)
  stopping = worked = false
  problemPage = null
  try {
    say('Connecting to your app. This can take a minute.')
    const setup = await ask('setup')
    cfg = setup.config
    products = new RegExp(setup.pattern, 'i')
    // Continuing counts from zero, because History already has the first part.
    if (run && !resumed) Object.assign(run, { notes: [], found: 0, added: 0, skipped: 0, failed: 0, idle: 0, busy: 0 })
    run ??= { searches: cfg.categories.flatMap(category => (setup.words.length ? setup.words : ['']).map(word => ({ category, word }))), tenders: [], seen: [], notes: [], found: 0, added: 0, skipped: 0, failed: 0, idle: 0, busy: 0 }
    run.fresh = true
    store.save(run)
    if (location.hash !== new URL(cfg.url).hash && !field('status')) location.hash = new URL(cfg.url).hash
    if (!field('status')) say('Type the captcha on this page and select Check. Collecting then starts by itself.')
    await waitFor(() => field('status'), 'The search form', 3600000)
    delete document.documentElement.dataset.leadsStatus
    for (let over = false; !over;) {
      try { await work(); over = true } catch (e) { if (!(e instanceof Busy)) throw e; await takeBreak(e) }
    }
    await finish('finished')
  } catch (e) {
    if (stopping || e instanceof Stop) return run ? finish('stopped', e.message) : (working(false), say(e.message))
    if (!(e instanceof SessionEnded)) keepPage()
    let lost = false
    try { lost = await lostSession(e) } catch (e) { return finish('stopped', e.message) }
    if (!lost) return finish('failed', `The run failed: ${e.message}. Select "Save log" and send the file.`)
    if (++run.idle === 3) return finish('failed', 'KPPP ended 3 sessions in a row before anything could be read, so the run stopped.')
    // A fresh page asks for a new captcha. The run continues from the store.
    store.save(run)
    say('KPPP ended the session. Opening a new one.')
    location.hash = new URL(cfg.url).hash
    location.reload()
  }
}
$('#go').onclick = () => { if (!run?.searches.length) run = null; resumed = false; collect() }
$('#stop').onclick = () => { stopping = true; say('Stopping.') }
show('Finds the winners of awarded tenders for your products and sends them to your app.')
run = store.load()
if (run) { resumed = true; collect() }
