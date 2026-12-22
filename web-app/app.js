import http from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getSettings, listAwards, listCompanies, listEmails, listRuns, now } from './db.js'
import { REQUIRED, approveAndSend, createDrafts, isEmail } from './emails.js'
import { workbook } from './excel.js'

const PAGE = new URL('./public/index.html', import.meta.url)
// shortcut: the screen shows the newest 500 awards, add paging when searching is not enough. Excel has them all.
const SCREEN_LIMIT = 500

const hash = s => createHash('sha256').update(s).digest()
// HTTP Basic login. Any user name works; only the password is checked.
const loggedIn = (header, password) => timingSafeEqual(
  hash(Buffer.from((header ?? '').replace(/^Basic /i, ''), 'base64').toString().replace(/^[^:]*:/, '')), hash(password))

async function readJson(req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 100_000) throw new Error('Request too large')
  }
  return JSON.parse(body || '{}')
}

export function createApp({ db, collector, mailer, password, importAwards, persist = async () => {}, saveError = () => null }) {
  const activeCompany = id => {
    const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(id)
    if (!c) throw new Error('Company not found')
    if (c.status !== 'active') throw new Error('This company is blocked for good and cannot be changed')
    return c
  }

  const get = {
    '/api/state': () => ({ ...collector.state, canSend: !!mailer, saveError: saveError() }),
    '/api/awards': url => {
      const limit = Number(url.searchParams.get('limit') ?? SCREEN_LIMIT)
      if (!Number.isInteger(limit) || limit < 1) throw new Error('limit must be a whole number above 0')
      return listAwards(db, url.searchParams.get('q') ?? '', limit)
    },
    '/api/companies': () => listCompanies(db),
    '/api/emails': () => listEmails(db),
    '/api/runs': () => listRuns(db),
    '/api/settings': () => getSettings(db),
  }

  const post = {
    '/api/run': () => { collector.start() },
    '/api/import': () => importAwards(),
    '/api/stop': () => collector.stop(),
    '/api/captcha': b => collector.answer(b.text),
    '/api/company': b => {
      const c = activeCompany(b.id)
      const email = (b.email ?? '').trim(), source = (b.email_source ?? '').trim()
      if (email && !isEmail(email)) throw new Error('That email address does not look right')
      if (email && !source) throw new Error('Enter where the email address came from')
      db.prepare('UPDATE companies SET email = ?, email_source = ?, verified_on = ? WHERE id = ?')
        .run(email || null, email ? source : null, email ? now().slice(0, 10) : null, c.id)
      // A draft must never go to an address that was since corrected or removed.
      db.prepare("DELETE FROM emails WHERE company_id = ? AND status IN ('draft','failed') AND to_email IS NOT ?").run(c.id, email || null)
    },
    '/api/block': b => {
      if (!['opted_out', 'bounced'].includes(b.status)) throw new Error('Unknown status')
      db.prepare('UPDATE companies SET status = ? WHERE id = ?').run(b.status, activeCompany(b.id).id)
    },
    '/api/drafts': () => ({ created: createDrafts(db) }),
    '/api/approve': b => approveAndSend(db, mailer, b.ids, b.approvedBy, persist),
    '/api/reject': b => { db.prepare("UPDATE emails SET status = 'rejected' WHERE id = ? AND status IN ('draft','failed')").run(b.id) },
    '/api/settings': b => {
      for (const k of REQUIRED)
        db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(k, String(b[k] ?? '').trim())
    },
  }

  return http.createServer(async (req, res) => {
    const send = (status, type, body, headers = {}) =>
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', ...headers }).end(body)
    const json = (status, value) => send(status, 'application/json', JSON.stringify(value ?? {}))
    try {
      if (req.url === '/healthz') return json(200, { ok: true })
      // Without a password the app answers this PC only: other host names and cross-site forms are refused.
      if (password) {
        if (!loggedIn(req.headers.authorization, password)) return send(401, 'application/json', '{"error":"Log in first"}', { 'www-authenticate': 'Basic realm="Tender award leads", charset="UTF-8"' })
      } else if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) return json(403, { error: 'Open this app on the PC it runs on' })
      const url = new URL(req.url, 'http://localhost')
      if (req.method === 'GET') {
        if (url.pathname === '/') return send(200, 'text/html; charset=utf-8', readFileSync(PAGE))
        if (url.pathname === '/api/captcha.png') {
          const image = await collector.screenshot()
          return image ? send(200, 'image/png', image) : json(404, { error: 'No captcha is waiting' })
        }
        if (url.pathname === '/awards.xlsx') return send(200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          await workbook(db), { 'content-disposition': `attachment; filename="tender-awards-${new Date().toLocaleDateString('en-CA')}.xlsx"` })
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
      json(400, { error: e.message.split('\n')[0] })
    }
  })
}
