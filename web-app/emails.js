import nodemailer from 'nodemailer'
import { getSettings, now } from './db.js'

export const MAX_BATCH = 20
export const REQUIRED = ['campaign', 'customer_company', 'offer', 'sender_name', 'sender_phone', 'sender_address']
export const isEmail = s => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(s)

// The password is read from the environment only, so it never reaches the database or Excel.
export function smtpFromEnv(env = process.env) {
  if (!env.SMTP_HOST || !env.MAIL_FROM) return null
  const port = Number(env.SMTP_PORT || 587)
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST, port, secure: port === 465, requireTLS: port !== 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  })
  return { send: m => transport.sendMail({ from: env.MAIL_FROM, ...m }) }
}

const blocked = (db, email) =>
  db.prepare("SELECT 1 FROM companies WHERE lower(email) = lower(?) AND status <> 'active'").get(email)

export function createDrafts(db) {
  const s = getSettings(db)
  const missing = REQUIRED.filter(k => !s[k])
  if (missing.length) throw new Error(`Fill these in under Settings first: ${missing.join(', ').replaceAll('_', ' ')}`)
  // The email congratulates on an award, so a tender that is only evaluated does not count yet.
  const due = db.prepare(`
    SELECT c.*, a.tender_number, a.tender_name, a.entity, a.portal FROM companies c
    JOIN awards a ON a.id = (SELECT max(id) FROM awards WHERE company_id = c.id AND coalesce(status, 'Awarded') = 'Awarded' AND is_product(tender_name || ' ' || item_name, ?))
    WHERE c.status = 'active' AND c.email IS NOT NULL AND c.stage IS NOT 'closed'
      AND NOT EXISTS (SELECT 1 FROM emails e WHERE e.campaign = ? AND (e.company_id = c.id OR lower(e.to_email) = lower(c.email)))`).all(s.products, s.campaign)
  const seen = new Set()
  for (const c of due) {
    const address = c.email.toLowerCase()
    if (seen.has(address) || blocked(db, address)) continue
    seen.add(address)
    const tender = c.tender_name || c.tender_number
    db.prepare('INSERT INTO emails (company_id, campaign, tender_number, to_email, subject, body) VALUES (?,?,?,?,?,?)').run(
      c.id, s.campaign, c.tender_number, c.email, `${tender}: support for your award`,
      `Dear ${c.contact || c.name},

Congratulations on being selected for ${tender} (${c.tender_number})${c.entity ? ` with ${c.entity}` : ''}. We saw the award on the ${c.portal} portal.

${s.customer_company} helps suppliers with ${s.offer}. If that would be useful for this order, reply and I will send details.

${s.sender_name}
${s.customer_company}
${s.sender_phone}
${s.sender_address}

To stop these emails, reply STOP.`)
  }
  return seen.size
}

export async function approveAndSend(db, mailer, ids, approvedBy, persist = async () => {}) {
  if (!mailer) throw new Error('Email sending is not set up. See "Email sending" in the README.')
  if (!approvedBy?.trim()) throw new Error('Enter who is approving')
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BATCH) throw new Error(`Select 1 to ${MAX_BATCH} emails`)
  const result = { sent: 0, failed: 0, skipped: 0 }
  for (const id of ids) {
    const e = db.prepare('SELECT e.*, c.status AS company_status FROM emails e JOIN companies c ON c.id = e.company_id WHERE e.id = ?').get(id)
    if (!e || e.company_status !== 'active' || blocked(db, e.to_email)) { result.skipped++; continue }
    // Claiming the row first stops a double click from sending twice.
    const claim = db.prepare("UPDATE emails SET status = 'sending', approved_by = ? WHERE id = ? AND status IN ('draft','failed')").run(approvedBy.trim(), id)
    if (!claim.changes) { result.skipped++; continue }
    const finish = (status, text) => db.prepare('UPDATE emails SET status = ?, sent_on = ?, result = ? WHERE id = ?').run(status, now(), text, id)
    try {
      // The claim must be stored before sending, so a restart cannot send the email again.
      await persist()
      await mailer.send({ to: e.to_email, subject: e.subject, text: e.body })
      finish('sent', 'Accepted by mail server')
      db.prepare("UPDATE companies SET stage = 'contacted' WHERE id = ? AND stage IS NULL").run(e.company_id)
      result.sent++
    } catch (err) {
      finish('failed', err.message)
      result.failed++
    }
  }
  return result
}
