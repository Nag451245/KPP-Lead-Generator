import { chromium } from 'playwright-core'
import { kppp } from './portals/kppp.js'
import { getSettings, isProduct, money, now, parseDate, productWords, saveAward } from './db.js'

class Stop extends Error {}
class SessionEnded extends Error {}
const MAX_IDLE_SESSIONS = 3
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function launch(headless) {
  // On Render only the bundled Chromium exists; on a Windows PC, use the installed browser.
  if (process.platform === 'linux') return chromium.launch({ headless: true })
  for (const channel of ['msedge', 'chrome']) {
    try { return await chromium.launch({ channel, headless }) } catch (e) { if (channel === 'chrome') throw e }
  }
}

export function createCollector(db, cfg, { headless = false } = {}) {
  const state = { status: 'idle', message: 'Ready to run.' }
  let page, adapter, stopping, blockedBy, pending, unauthorised, worked

  const set = (status, message) => Object.assign(state, { status, message })

  // Waits politely, then until the portal has finished answering. Ends the run if the portal refuses us.
  async function settle() {
    await sleep(cfg.pauseMs)
    for (const end = Date.now() + 30000; pending.size && Date.now() < end;) await sleep(100)
    if (blockedBy) throw new Stop(`The portal answered with error ${blockedBy}, so the run stopped.`)
    if (stopping) throw new Stop('Stopped by the operator.')
    if (unauthorised || await adapter.sessionEnded()) throw new SessionEnded('The portal ended the session.')
  }

  // Pauses for a person whenever a captcha is on screen.
  async function checkpoint() {
    if (!(await adapter.captchaVisible())) return
    const before = { ...state }
    set('captcha', 'Type the captcha to continue.')
    const end = Date.now() + cfg.captchaMinutes * 60000
    for (let clear = 0; clear < 2;) {
      if (stopping) throw new Stop('Stopped by the operator.')
      if (blockedBy) throw new Stop(`The portal answered with error ${blockedBy}, so the run stopped.`)
      if (Date.now() > end) throw new Stop('Missed: nobody typed the captcha in time.')
      await sleep(300)
      clear = (await adapter.captchaVisible()) ? 0 : clear + 1
    }
    set(before.status, before.message)
  }

  function log(category) {
    const { lastInsertRowid: id } = db.prepare("INSERT INTO runs (started, portal, category, status) VALUES (?,?,?,'running')").run(now(), cfg.id, category)
    const c = { found: 0, added: 0, skipped: 0, failed: 0, steps: 0, sessions: 0, notes: [] }
    return Object.assign(c, {
      save: (status = 'running') => db.prepare('UPDATE runs SET found=?, added=?, skipped=?, failed=?, status=?, notes=? WHERE id=?')
        .run(c.found, c.added, c.skipped, c.failed, status, c.notes.join('\n'), id),
    })
  }

  // The page as it was when something went wrong. It shows what the portal really looks like, which is needed to correct kppp.json.
  let problemPage = null
  async function keepPage() {
    if (/^http/.test(page?.url())) problemPage = await page.content().catch(() => problemPage)
    state.problem = !!problemPage
  }

  // Once searching has worked, being unable to get back to the search form also means the session is gone.
  async function lostSession(e, c) {
    if (e instanceof SessionEnded) return true
    if (e instanceof Stop || !(worked || c.sessions)) return false
    return adapter.form().then(() => false, e => { if (e instanceof Stop) throw e; return true })
  }

  // The portal may log us out at any time. Each finished tender is already saved, so open a new session
  // (a person types its captcha) and carry on with the searches and tenders that are left.
  async function collect(category, c) {
    const words = productWords(getSettings(db).products)
    const left = { words: words.length ? words : [''], tenders: [], seen: new Set(), lostOn: new Set() }
    for (let idle = 0, lost = false; ;) {
      const before = c.steps
      try {
        if (lost) { unauthorised = worked = false; await adapter.open() }
        await findTenders(category, c, left)
        await readTenders(category, c, left)
        break
      } catch (e) {
        await keepPage()
        if (!(await lostSession(e, c))) throw e
        lost = true
        c.sessions++
        idle = c.steps > before ? 0 : idle + 1
        if (idle === MAX_IDLE_SESSIONS) throw new Stop(`The portal ended ${idle} sessions in a row before anything could be read, so the run stopped.`)
        set('running', `${category}: the portal ended the session. Opening a new one.`)
      }
    }
    if (c.sessions) c.notes.push(`The portal ended the session ${c.sessions} time(s). Collection continued each time.`)
    if (!c.found) { await keepPage(); c.notes.push('Found zero tenders. Check the portal by hand: its page may have changed.') }
  }

  async function findTenders(category, c, left) {
    const oldest = new Date(Date.now() - cfg.windowDays * 86400000)
    // shortcut: results come newest published first and tenders are taken to stay open for 90 days at most, raise it if long ones are missed.
    const tooOld = new Date(oldest - 90 * 86400000)
    const { products } = getSettings(db)
    const done = db.prepare('SELECT 1 FROM tenders_done WHERE portal = ? AND tender_number = ?')
    while (left.words.length) {
      const [word] = left.words
      set('running', word ? `${category}: searching for "${word}"` : `${category}: searching`)
      for await (const tenders of adapter.list(category, word)) {
        for (const tender of tenders.filter(t => !left.seen.has(t.tender_number))) {
          left.seen.add(tender.tender_number)
          c.found++
          const closing = parseDate(tender.closing)
          // Skipped tenders are not marked as done, so changing the product list later picks them up.
          if (!isProduct(tender.tender_name, products) || (closing && closing < oldest) || done.get(cfg.id, tender.tender_number)) c.skipped++
          else left.tenders.push(tender)
        }
        c.save()
        if (tenders.every(t => parseDate(t.published) && parseDate(t.published) < tooOld)) break
      }
      worked = true
      c.steps++
      left.words.shift()
    }
  }

  async function readTenders(category, c, left) {
    for (const total = left.tenders.length; left.tenders.length; left.tenders.shift(), c.save()) {
      const [tender] = left.tenders
      set('running', `${category}: reading ${tender.tender_number}, ${left.tenders.length} of ${total} left`)
      try {
        const est_value = Math.round(money(tender.est_value)) || null
        await adapter.winners(category, tender, w => { if (saveAward(db, { ...w, est_value, portal: cfg.id, category })) c.added++ })
        db.prepare('INSERT OR IGNORE INTO tenders_done VALUES (?,?,?)').run(cfg.id, tender.tender_number, now())
        c.steps++
      } catch (e) {
        if (e instanceof Stop) throw e
        await keepPage()
        // A tender gets one more try in a new session. If it ends that one too, leave it and move on.
        const lost = await lostSession(e, c)
        if (lost && !left.lostOn.has(tender.tender_number)) { left.lostOn.add(tender.tender_number); throw new SessionEnded(e.message) }
        c.failed++
        c.notes.push(`${tender.tender_number}: ${e.message.split('\n')[0]}`)
        if (lost) { left.tenders.shift(); c.save(); throw new SessionEnded(e.message) }
      }
    }
  }

  async function run() {
    let browser, c
    const note = text => { if (c && !c.notes.includes(text)) c.notes.push(text) }
    try {
      browser = await launch(headless)
      page = await browser.newPage()
      page.setDefaultTimeout(cfg.waitMs)
      const host = new URL(cfg.url).host
      const ours = r => new URL(r.url()).host === host && ['document', 'xhr', 'fetch'].includes(r.resourceType())
      page.on('request', r => ours(r) && pending.add(r))
      page.on('requestfinished', r => pending.delete(r))
      page.on('requestfailed', r => pending.delete(r))
      page.on('response', r => { if (ours(r.request()) && (r.status() === 403 || r.status() === 429 || r.status() >= 500)) blockedBy = r.status()
        // Before the first results a 401 can be normal for a visitor who is not signed in.
        if (worked && ours(r.request()) && r.status() === 401) unauthorised = true })
      adapter = kppp(page, cfg, { settle, checkpoint, note })
      c = log('Opening')
      await adapter.open()
      db.prepare("DELETE FROM runs WHERE category = 'Opening' AND status = 'running'").run()
      c = null
      const total = { found: 0, added: 0, skipped: 0, failed: 0 }
      for (const category of cfg.categories) {
        set('running', `Searching ${category}`)
        c = log(category)
        await collect(category, c)
        c.save('finished')
        for (const k in total) total[k] += c[k]
        c = null
      }
      set('idle', `Finished: ${total.found} found, ${total.added} new awards, ${total.skipped} skipped, ${total.failed} failed.`)
    } catch (e) {
      if (!stopping) await keepPage()
      const text = e.message.split('\n')[0]
      const message = stopping ? 'Stopped by the operator.' : e instanceof Stop ? text : `The run failed: ${text}`
      c?.notes.push(message)
      c?.save(stopping ? 'stopped' : message.startsWith('Missed') ? 'missed' : 'failed')
      set('idle', message)
    } finally {
      page = null
      await browser?.close().catch(() => {})
    }
  }

  return {
    state,
    problemPage: () => problemPage,
    start() {
      if (state.status !== 'idle') throw new Error('A run is already in progress')
      stopping = unauthorised = worked = false; blockedBy = null; pending = new Set()
      set('starting', 'Opening KPPP. This can take 2 minutes.')
      return run()
    },
    stop() { if (state.status !== 'idle') { stopping = true; state.message = 'Stopping.' } },
    screenshot: () => (state.status === 'captcha' && page ? page.screenshot() : null),
    async answer(text) {
      if (state.status !== 'captcha') throw new Error('No captcha is waiting')
      if (!text?.trim()) throw new Error('Type the captcha first')
      await adapter.answerCaptcha(text.trim())
    },
  }
}
