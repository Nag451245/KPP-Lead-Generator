import { chromium } from 'playwright-core'
import { kppp } from './portals/kppp.js'
import { getSettings, isProduct, money, now, parseDate, productWords, saveAward } from './db.js'

class Stop extends Error {}
class SessionEnded extends Error {}
class NotNeeded extends Stop {}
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
  // A session is one browser window on the portal, with its own cookies and its own captcha.
  let sessions = [], waiting = [], base = { ...state }, stopping, blockedBy, queue, asked = 0

  // A person can be asked for one captcha while other sessions go on reading.
  function show() {
    const [first] = waiting
    Object.assign(state, base, { captcha: first?.asked ?? null })
    if (first) Object.assign(state, { status: 'captcha', message: sessions.some(s => s.busy) ? `${base.message} Type one more captcha to go faster, or ignore it.` : 'Type the captcha to continue.' })
  }
  const set = (status, message) => { base = { status, message }; show() }

  function checkRun() {
    if (stopping) throw new Stop('Stopped by the operator.')
    if (blockedBy) throw new Stop(`The portal answered with error ${blockedBy}, so the run stopped.`)
  }

  async function newSession(browser, note) {
    const page = await (await browser.newContext()).newPage()
    page.setDefaultTimeout(cfg.waitMs)
    const s = { page, busy: false, worked: false, reopened: false, unauthorised: false, fresh: true, steps: 0 }, pending = new Set()
    const host = new URL(cfg.url).host
    const ours = r => new URL(r.url()).host === host && ['document', 'xhr', 'fetch'].includes(r.resourceType())
    page.on('request', r => ours(r) && pending.add(r))
    page.on('requestfinished', r => pending.delete(r))
    page.on('requestfailed', r => pending.delete(r))
    page.on('response', r => {
      if (!ours(r.request())) return
      if (r.status() === 403 || r.status() === 429 || r.status() >= 500) blockedBy = r.status()
      // Before the first results a 401 can be normal for a visitor who is not signed in.
      if (s.worked && r.status() === 401) s.unauthorised = true
    })

    // Waits politely, then until the portal has finished answering. Ends the run if the portal refuses us.
    async function settle() {
      await sleep(cfg.pauseMs)
      for (const end = Date.now() + 30000; pending.size && Date.now() < end;) await sleep(100)
      checkRun()
      if (s.unauthorised || await s.adapter.sessionEnded()) throw new SessionEnded('The portal ended the session.')
    }

    // Pauses this session for a person whenever a captcha is on screen.
    async function checkpoint() {
      if (!(await s.adapter.captchaVisible())) return
      s.asked = ++asked
      waiting.push(s)
      show()
      try {
        const end = Date.now() + cfg.captchaMinutes * 60000
        for (let clear = 0; clear < 2;) {
          checkRun()
          if (queue && !s.busy && !queue.length) throw new NotNeeded('Every tender has been taken by another session.')
          if (Date.now() > end) throw new Stop('Missed: nobody typed the captcha in time.')
          await sleep(300)
          clear = (await s.adapter.captchaVisible()) ? 0 : clear + 1
        }
      } finally {
        waiting = waiting.filter(w => w !== s)
        show()
      }
    }

    s.adapter = kppp(page, cfg, { settle, checkpoint, note })
    sessions.push(s)
    return s
  }

  function log(category) {
    const { lastInsertRowid: id } = db.prepare("INSERT INTO runs (started, portal, category, status) VALUES (?,?,?,'running')").run(now(), cfg.id, category)
    const c = { found: 0, added: 0, skipped: 0, failed: 0, sessions: 0, notes: [] }
    return Object.assign(c, {
      save: (status = 'running') => db.prepare('UPDATE runs SET found=?, added=?, skipped=?, failed=?, status=?, notes=? WHERE id=?')
        .run(c.found, c.added, c.skipped, c.failed, status, c.notes.join('\n'), id),
    })
  }

  // The page as it was when something went wrong. It shows what the portal really looks like, which is needed to correct kppp.json.
  let problemPage = null
  async function keepPage({ page }) {
    if (/^http/.test(page.url())) problemPage = await page.content().catch(() => problemPage)
    base.problem = state.problem = !!problemPage
  }

  // Once a session has worked, being unable to get back to the search form also means it is gone.
  async function lostSession(s, e) {
    if (e instanceof SessionEnded) return true
    if (e instanceof Stop || !(s.worked || s.reopened)) return false
    return s.adapter.form().then(() => false, e => { if (e instanceof Stop) throw e; return true })
  }

  // The portal may log a session out at any time. Each finished tender is already saved, so open the session again
  // (a person types its captcha) and carry on with the job.
  async function persevere(s, c, job) {
    for (let idle = 0, lost = false; ;) {
      const before = s.steps
      try {
        if (lost) { s.unauthorised = s.worked = false; s.fresh = true; await s.adapter.open() }
        return await job()
      } catch (e) {
        if (e instanceof Stop) throw e
        await keepPage(s)
        if (!(await lostSession(s, e))) throw e
        lost = s.reopened = true
        c.sessions++
        idle = s.steps > before ? 0 : idle + 1
        if (idle === MAX_IDLE_SESSIONS) throw new Stop(`The portal ended ${idle} sessions in a row before anything could be read, so the run stopped.`)
      }
    }
  }

  async function collect(category, c, browser, note) {
    const words = productWords(getSettings(db).products)
    const left = { words: words.length ? words : [''], tenders: [], seen: new Set(), lostOn: new Set() }
    const [main] = sessions
    queue = null
    await persevere(main, c, () => findTenders(category, c, left, main))
    queue = left.tenders
    left.total = queue.length
    // More sessions mean more captchas for a person, so ask only when there is enough to read.
    const count = queue.length >= cfg.extraSessionsFrom ? cfg.sessions : 1
    const errors = await Promise.all(Array.from({ length: count }, async (_, i) => {
      try {
        let s = sessions[i]
        if (!s) {
          s = await newSession(browser, note)
          await s.adapter.open()
          s.worked = true
        }
        await persevere(s, c, () => readTenders(category, c, left, s))
      } catch (e) { return e }
    }))
    // One session giving up does no harm while the others finish the list.
    checkRun()
    if (queue.length) throw errors.find(e => e && !(e instanceof NotNeeded))
    if (c.sessions) c.notes.push(`The portal ended the session ${c.sessions} time(s). Collection continued each time.`)
    if (!c.found) { await keepPage(main); c.notes.push('Found zero tenders. Check the portal by hand: its page may have changed.') }
  }

  async function findTenders(category, c, left, s) {
    const oldest = new Date(Date.now() - cfg.windowDays * 86400000)
    // shortcut: results come newest published first and tenders are taken to stay open for 90 days at most, raise it if long ones are missed.
    const tooOld = new Date(oldest - 90 * 86400000)
    const { products } = getSettings(db)
    const done = db.prepare('SELECT 1 FROM tenders_done WHERE portal = ? AND tender_number = ?')
    while (left.words.length) {
      const [word] = left.words
      let page = 0
      for await (const tenders of s.adapter.list(category, word)) {
        set('running', `${category}: searching${word && ` for "${word}"`}, page ${++page}. ${left.tenders.length} tenders to read so far.`)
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
      s.worked = true
      s.steps++
      left.words.shift()
    }
  }

  // Several sessions may run this at once; each takes the next tender from the same list.
  async function readTenders(category, c, left, s) {
    while (left.tenders.length) {
      const tender = left.tenders.shift(), giveBack = e => { left.tenders.unshift(tender); throw e }
      s.busy = true
      const busy = sessions.filter(s => s.busy).length
      set('running', `${category}: ${left.total - left.tenders.length - busy} of ${left.total} tenders read, ${busy} open now.`)
      try {
        const est_value = Math.round(money(tender.est_value)) || null
        await s.adapter.winners(category, tender, w => { if (saveAward(db, { ...w, est_value, portal: cfg.id, category })) c.added++ })
        db.prepare('INSERT OR IGNORE INTO tenders_done VALUES (?,?,?)').run(cfg.id, tender.tender_number, now())
        s.worked = true
        s.fresh = false
        s.steps++
      } catch (e) {
        if (e instanceof Stop) giveBack(e)
        await keepPage(s)
        const lost = await lostSession(s, e).catch(giveBack)
        // A session that has read something may simply have run out. A tender that ends two fresh ones is left out.
        if (lost && !(s.fresh && left.lostOn.has(tender.tender_number))) {
          if (s.fresh) left.lostOn.add(tender.tender_number)
          giveBack(new SessionEnded(e.message))
        }
        c.failed++
        c.notes.push(`${tender.tender_number}: ${e.message.split('\n')[0]}`)
        if (lost && left.tenders.length) throw new SessionEnded(e.message)
      } finally {
        s.busy = false
        c.save()
      }
    }
  }

  async function run() {
    let browser, c
    const note = text => { if (c && !c.notes.includes(text)) c.notes.push(text) }
    try {
      browser = await launch(headless)
      const main = await newSession(browser, note)
      c = log('Opening')
      await main.adapter.open()
      db.prepare("DELETE FROM runs WHERE category = 'Opening' AND status = 'running'").run()
      c = null
      const total = { found: 0, added: 0, skipped: 0, failed: 0 }
      for (const category of cfg.categories) {
        set('running', `${category}: searching`)
        c = log(category)
        await collect(category, c, browser, note)
        c.save('finished')
        for (const k in total) total[k] += c[k]
        c = null
      }
      set('idle', `Finished: ${total.found} found, ${total.added} new awards, ${total.skipped} skipped, ${total.failed} failed.`)
    } catch (e) {
      if (!stopping && sessions[0]) await keepPage(sessions[0])
      const text = e.message.split('\n')[0]
      const message = stopping ? 'Stopped by the operator.' : e instanceof Stop ? text : `The run failed: ${text}`
      c?.notes.push(message)
      c?.save(stopping ? 'stopped' : message.startsWith('Missed') ? 'missed' : 'failed')
      set('idle', message)
    } finally {
      sessions = []
      await browser?.close().catch(() => {})
    }
  }

  return {
    state,
    problemPage: () => problemPage,
    start() {
      if (state.status !== 'idle') throw new Error('A run is already in progress')
      stopping = false; blockedBy = queue = null; waiting = []
      set('starting', 'Opening KPPP. This can take 2 minutes.')
      return run()
    },
    stop() { if (state.status !== 'idle') { stopping = true; set(base.status, 'Stopping.') } },
    screenshot: () => waiting[0]?.page.screenshot() ?? null,
    async answer(text) {
      if (!waiting.length) throw new Error('No captcha is waiting')
      if (!text?.trim()) throw new Error('Type the captcha first')
      await waiting[0].adapter.answerCaptcha(text.trim())
    },
  }
}
