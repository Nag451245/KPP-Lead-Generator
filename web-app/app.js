import http from 'node:http'
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { findContacts, fromGoogle } from './contacts.js'
import { getSettings, listAwards, listCompanies, listEmails, listRuns, now, productPattern, productWords, saveTender, siftTenders } from './db.js'
import { REQUIRED, approveAndSend, createDrafts, isEmail } from './emails.js'
import { workbook } from './excel.js'

const PAGE = new URL('./public/index.html', import.meta.url)
const KPPP = JSON.parse(readFileSync(new URL('./portals/kppp.json', import.meta.url), 'utf8'))
// shortcut: the screen shows the newest 500 awards, add paging when searching is not enough. Excel has them all.
const SCREEN_LIMIT = 500

const SESSION_DAYS = 30
const hash = s => createHash('sha256').update(s).digest()
const same = (a, b) => timingSafeEqual(hash(a), hash(b))
// A password chosen on the page is stored only as a salted scrypt hash.
const scramble = (password, salt = randomBytes(16).toString('hex')) => `${salt}:${scryptSync(password, salt, 32).toString('hex')}`
const MIN_PASSWORD = 10
// The login cookie is its end time plus a signature made with the password, so changing the password logs everyone out.
const sign = (end, password) => `${end}.${createHmac('sha256', password).update(String(end)).digest('hex')}`
function hasSession(cookies, password) {
  const value = /(?:^|;\s*)session=([^;]*)/.exec(cookies ?? '')?.[1] ?? '', end = value.split('.')[0]
  return Number(end) > Date.now() && same(value, sign(end, password))
}
// Programs may send the password with each request instead (HTTP Basic, any user name).
const basicPassword = header => Buffer.from(header.replace(/^Basic /i, ''), 'base64').toString().replace(/^[^:]*:/, '')
const filters = url => Object.fromEntries(['q', 'from', 'to', 'entity', 'category', 'products', 'status'].map(k => [k, url.searchParams.get(k) ?? '']))

async function readJson(req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 100_000) throw new Error('Request too large')
  }
  return JSON.parse(body || '{}')
}

export function createApp({ db, collector, mailer, password, setupCode, open = false, portal, persist = async () => {}, saveError = () => null }) {
  const kppp = { ...KPPP, ...portal }
  // Wrong passwords are answered one at a time, half a second apart, which makes guessing hopeless.
  let guesses = Promise.resolve()
  const locked = !!(password || setupCode)
  const chosen = () => db.prepare("SELECT value FROM settings WHERE key = 'password'").get()?.value
  const secret = () => password || chosen()
  const right = given => password ? same(given, password) : !!chosen() && same(scramble(given, chosen().split(':')[0]), chosen())
  const checked = async ok => {
    if (ok) return true
    await (guesses = guesses.then(() => new Promise(r => setTimeout(r, 500))))
    return false
  }
  const rightPassword = given => checked(right(given))
  const activeCompany = id => {
    const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(id)
    if (!c) throw new Error('Company not found')
    if (c.status !== 'active') throw new Error('This company is blocked for good and cannot be changed')
    return c
  }

  // The extension's last sign of life. Its longest break is 8 minutes.
  let heard = 0
  const collecting = () => Date.now() - heard < 600000

  const get = {
    '/api/state': () => ({ ...collector.state, collecting: collecting(), awards: db.prepare('SELECT count(*) n FROM awards').get().n, canSend: !!mailer, saveError: saveError(), login: locked }),
    '/api/awards': url => {
      const limit = Number(url.searchParams.get('limit') ?? SCREEN_LIMIT)
      if (!Number.isInteger(limit) || limit < 1) throw new Error('limit must be a whole number above 0')
      return listAwards(db, filters(url), limit)
    },
    '/api/companies': () => listCompanies(db),
    '/api/emails': () => listEmails(db),
    '/api/runs': () => listRuns(db),
    '/api/settings': () => getSettings(db),
    // For the browser extension. It takes the portal's wording from here, so a correction needs no new extension.
    '/api/kppp': () => ({ config: kppp, words: productWords(getSettings(db).products), pattern: productPattern(getSettings(db).products).source }),
  }

  const knownStatus = s => { if (s != null && !kppp.statuses.includes(s)) throw new Error('Unknown tender status') }
  const post = {
    '/api/run': () => { collector.start() },
    '/api/stop': () => collector.stop(),
    '/api/contacts': b => b.google ? fromGoogle(String(b.name ?? ''), b.google) : findContacts(String(b.website ?? '').trim()),
    '/api/captcha': b => collector.answer(b.text),
    '/api/company': b => {
      const c = activeCompany(b.id)
      const [email, source, phone, website, address] = ['email', 'email_source', 'phone', 'website', 'address'].map(k => String(b[k] ?? '').trim() || null)
      const any = email || phone || website || address
      if (email && !isEmail(email)) throw new Error('That email address does not look right')
      if (phone && !/^[+\d][\d\s()/,+-]{6,60}$/.test(phone)) throw new Error('That phone number does not look right')
      if (any && !source) throw new Error('Enter where the contact details came from')
      db.prepare('UPDATE companies SET email = ?, phone = ?, website = ?, address = ?, email_source = ?, verified_on = ? WHERE id = ?')
        .run(email, phone, website, address, any ? source : null, any ? now().slice(0, 10) : null, c.id)
      const day = b.follow_up || null
      if (day && !/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error('That follow-up date does not look right')
      if ('follow_up' in b) db.prepare('UPDATE companies SET follow_up = ? WHERE id = ?').run(day, c.id)
      if ('notes' in b) db.prepare('UPDATE companies SET notes = ? WHERE id = ?').run(String(b.notes ?? '').trim() || null, c.id)
      // A draft must never go to an address that was since corrected or removed.
      db.prepare("DELETE FROM emails WHERE company_id = ? AND status IN ('draft','failed') AND to_email IS NOT ?").run(c.id, email)
    },
    '/api/stage': b => {
      if (![null, 'contacted', 'interested', 'closed'].includes(b.stage)) throw new Error('Unknown stage')
      db.prepare('UPDATE companies SET stage = ? WHERE id = ?').run(b.stage, activeCompany(b.id).id)
    },
    '/api/block': b => {
      if (!['opted_out', 'bounced'].includes(b.status)) throw new Error('Unknown status')
      db.prepare('UPDATE companies SET status = ? WHERE id = ?').run(b.status, activeCompany(b.id).id)
    },
    '/api/kppp/sift': b => {
      knownStatus(b.status)
      const windowDays = b.days ?? kppp.windowDays
      if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 730) throw new Error('Choose 1 to 730 days')
      heard = Date.now()
      return siftTenders(db, { ...kppp, windowDays }, b.tenders, b.status)
    },
    '/api/kppp/save': b => {
      if (!kppp.categories.includes(b.category)) throw new Error('Unknown category')
      knownStatus(b.tender?.status)
      heard = Date.now()
      return { added: saveTender(db, kppp, b.category, b.tender, b.winners) }
    },
    '/api/kppp/finish': b => {
      if (!['finished', 'stopped', 'failed'].includes(b.status)) throw new Error('Unknown status')
      heard = 0
      const n = k => Math.max(0, Math.trunc(Number(b[k])) || 0)
      db.prepare('INSERT INTO runs (started, portal, category, found, added, skipped, failed, status, notes) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(now(), kppp.id, b.statuses ? `Chrome extension: ${kppp.statuses.filter(s => b.statuses.includes(s)).join(' and ')}, last ${n('days')} days` : 'Chrome extension', n('found'), n('added'), n('skipped'), n('failed'), b.status, String(b.notes ?? '').slice(0, 5000))
    },
    '/api/drafts': () => ({ created: createDrafts(db) }),
    '/api/approve': b => approveAndSend(db, mailer, b.ids, b.approvedBy, persist),
    '/api/reject': b => { db.prepare("UPDATE emails SET status = 'rejected' WHERE id = ? AND status IN ('draft','failed')").run(b.id) },
    '/api/settings': b => {
      for (const k of ['products', ...REQUIRED].filter(k => k in b))
        db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(k, String(b[k] ?? '').trim())
    },
  }

  return http.createServer(async (req, res) => {
    const send = (status, type, body, headers = {}) =>
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', ...headers }).end(body)
    const json = (status, value) => send(status, 'application/json', JSON.stringify(value ?? {}))
    try {
      if (req.url === '/healthz') return json(200, { ok: true, collecting: collecting() })
      const url = new URL(req.url, 'http://localhost')
      // The page itself holds no data, so it may be read by anyone. Everything else needs the login.
      if (req.method === 'GET' && url.pathname === '/' && locked) return send(200, 'text/html; charset=utf-8', readFileSync(PAGE))
      // Without a password the app answers this PC only, unless it is the open test copy: other host names and cross-site forms are refused.
      if (locked) {
        const cookie = (value, seconds) => ({ 'set-cookie': `session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${req.headers['x-forwarded-proto']?.startsWith('https') ? '; Secure' : ''}` })
        const logIn = () => send(200, 'application/json', '{}', cookie(sign(Date.now() + SESSION_DAYS * 86400000, secret()), SESSION_DAYS * 86400))
        // The code comes in the link that deploy.sh prints, and works only until a password exists.
        if (req.method === 'POST' && url.pathname === '/api/setup') {
          const b = await readJson(req), wanted = String(b.password ?? '')
          if (!(await checked(!!setupCode && same(String(b.code ?? ''), setupCode)))) return json(403, { error: 'This setup link is not valid. Use the newest one from deploy.sh.' })
          if (secret()) return json(409, { error: 'A password was already chosen. Log in with it.' })
          if (wanted.length < MIN_PASSWORD) return json(400, { error: `Use at least ${MIN_PASSWORD} characters` })
          db.prepare("INSERT INTO settings VALUES ('password', ?)").run(scramble(wanted))
          await persist()
          return logIn()
        }
        if (req.method === 'POST' && url.pathname === '/api/login') {
          if (!secret()) return json(401, { error: 'No password has been chosen yet. Open the setup link that deploy.sh printed.' })
          if (!(await rightPassword(String((await readJson(req)).password ?? '')))) return json(401, { error: 'That password is not right' })
          return logIn()
        }
        if (req.method === 'POST' && url.pathname === '/api/logout') return send(200, 'application/json', '{}', cookie('', 0))
        const basic = req.headers.authorization
        if (!(secret() && hasSession(req.headers.cookie, secret())) && !(basic && await rightPassword(basicPassword(basic)))) return json(401, { error: 'Log in first', setup: !secret() })
      } else if (!open && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) return json(403, { error: 'Open this app on the PC it runs on' })
      if (req.method === 'GET') {
        if (url.pathname === '/') return send(200, 'text/html; charset=utf-8', readFileSync(PAGE))
        if (url.pathname === '/api/captcha.png') {
          const image = await collector.screenshot()
          return image ? send(200, 'image/png', image) : json(404, { error: 'No captcha is waiting' })
        }
        // Sent as a download, so nothing in the portal's page can run inside this app.
        if (url.pathname === '/api/problem.html') {
          const html = collector.problemPage()
          return html ? send(200, 'application/octet-stream', html, { 'content-disposition': 'attachment; filename="kppp-page.html"' }) : json(404, { error: 'No page was kept' })
        }
        if (url.pathname === '/awards.xlsx') return send(200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          await workbook(db, filters(url)), { 'content-disposition': `attachment; filename="tender-awards-${new Date().toLocaleDateString('en-CA')}.xlsx"` })
        if (get[url.pathname]) return json(200, get[url.pathname](url))
      }
      if (req.method === 'POST' && post[url.pathname]) {
        if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Send JSON' })
        const result = await post[url.pathname](await readJson(req))
        await persist()
        return json(200, result)
      }
      json(404, { error: 'Not found' })
    } catch (e) {
      json(e.status ?? 400, { error: e.message.split('\n')[0] })
    }
  })
}
