import { DatabaseSync } from 'node:sqlite'

const PRODUCTS = 'desktop, laptop, computer, keyboard, key board, mouse, printer, scanner, monitor, projector, toner, cartridge, electronics, IT equipment'

// Does the text mention one of the comma-separated products, as a whole word, one or many? No products means everything counts.
const patterns = new Map()
export const productWords = products => products.split(',').map(p => p.trim()).filter(Boolean)
export function productPattern(products) {
  if (!patterns.has(products)) {
    const words = productWords(products).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    patterns.set(products, words.length ? new RegExp(`(?<![a-z0-9])(${words.join('|')})(s|es)?(?![a-z0-9])`, 'i') : /^/)
  }
  return patterns.get(products)
}
export const isProduct = (text, products) => productPattern(products).test(text ?? '')

export function openDb(file) {
  const db = new DatabaseSync(file)
  db.function('is_product', (text, products) => Number(isProduct(text, products)))
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, contact TEXT,
      email TEXT, email_source TEXT, verified_on TEXT, phone TEXT, website TEXT, address TEXT, stage TEXT, notes TEXT, follow_up TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','opted_out','bounced')));
    CREATE TABLE IF NOT EXISTS awards (
      id INTEGER PRIMARY KEY, first_seen TEXT NOT NULL, portal TEXT NOT NULL, tender_number TEXT NOT NULL,
      tender_name TEXT, category TEXT, entity TEXT, location TEXT, published TEXT, closing TEXT,
      grp TEXT NOT NULL, item_code TEXT NOT NULL, item_name TEXT, quantity TEXT,
      bidder_raw TEXT NOT NULL, bidder TEXT, company_id INTEGER NOT NULL REFERENCES companies(id),
      bid_number TEXT NOT NULL, bid_amount TEXT, negotiated_amount TEXT,
      awarded TEXT, est_value INTEGER, status TEXT,
      UNIQUE (portal, tender_number, grp, item_code, bid_number));
    CREATE TABLE IF NOT EXISTS tenders_done (
      portal TEXT NOT NULL, tender_number TEXT NOT NULL, done_on TEXT NOT NULL,
      PRIMARY KEY (portal, tender_number));
    CREATE TABLE IF NOT EXISTS emails (
      id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), campaign TEXT NOT NULL,
      tender_number TEXT, to_email TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft', approved_by TEXT, sent_on TEXT, result TEXT,
      UNIQUE (company_id, campaign));
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY, started TEXT NOT NULL, portal TEXT NOT NULL, category TEXT NOT NULL,
      found INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0,
      skipped INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `)
  // Databases made before these columns existed.
  for (const [table, cols] of [['awards', ['awarded TEXT', 'est_value INTEGER', 'status TEXT']], ['companies', ['phone TEXT', 'website TEXT', 'address TEXT', 'stage TEXT', 'notes TEXT', 'follow_up TEXT']]]) {
    const have = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)
    for (const c of cols) if (!have.includes(c.split(' ')[0])) db.exec(`ALTER TABLE ${table} ADD COLUMN ${c}`)
  }
  recover(db)
  return db
}

// Marks work that was cut off when the app last closed.
export function recover(db) {
  db.exec(`UPDATE runs SET status = 'interrupted', notes = trim(notes || char(10) || 'The app restarted during this run, possibly because the server ran out of memory. Start it again to continue.') WHERE status = 'running';
           UPDATE emails SET status = 'unknown', result = 'App closed while sending. Check the sent folder.' WHERE status = 'sending'`)
}

// Removes what older versions kept besides the products: other Bengaluru tenders, other items of KPPP tenders, and
// companies left without awards unless someone worked on them. Runs once, so a later change of the product list deletes nothing.
export function keepProducts(db) {
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'only_products'").get()) return
  const { products } = getSettings(db)
  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM awards WHERE bid_number = ? AND NOT is_product(tender_name, ?)').run(NO_BID, products)
    db.prepare(`DELETE FROM awards WHERE bid_number <> ? AND NOT is_product(${ITEM}, ?) AND (portal, tender_number) IN
      (SELECT portal, tender_number FROM awards WHERE bid_number <> ? AND is_product(${ITEM}, ?))`).run(NO_BID, products, NO_BID, products)
    db.exec(`DELETE FROM companies WHERE status = 'active' AND coalesce(email, phone, website, address) IS NULL
      AND id NOT IN (SELECT company_id FROM awards) AND id NOT IN (SELECT company_id FROM emails);
      INSERT INTO settings VALUES ('only_products', 'done'); COMMIT`)
  } catch (e) { db.exec('ROLLBACK'); throw e }
}
const ITEM = "item_code || ' ' || coalesce(item_name, '')"

export const now = () => new Date().toISOString()
// Marks awards that came from the open dataset, which has winners but no bid numbers or amounts.
export const NO_BID = 'Not in open data'
const tidy = s => (s ?? '').replace(/\s+/g, ' ').trim()

// "SURESHA RAMEGOWDA( SURAM ENGINEERS )" or "K REDDY (1)( LNR VENTURES )" -> person and company
export function splitBidder(raw, company) {
  const text = tidy(raw)
  // KPPP often repeats the whole bidder name as the company name.
  if (tidy(company) === text) company = ''
  const m = text.match(/^([^(]+?)\s*(?:\(\d+\)\s*)?\((.+)\)$/)
  if (tidy(company)) return { person: tidy(m ? m[1] : text), company: tidy(company) }
  // "S KEMPARAJU (2)" has a number, not a company: use the person's name.
  if (m && /^[\d\s]+$/.test(m[2])) return { person: tidy(m[1]), company: tidy(m[1]) }
  return m ? { person: tidy(m[1]), company: tidy(m[2]) } : { person: text, company: text }
}

// "₹2,98,800.00" -> 298800
export function money(text) {
  const n = (text ?? '').replace(/^\D+/, '').replace(/[,\s]/g, '')
  return /^\d+(\.\d+)?/.test(n) ? parseFloat(n) : null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
// Indian order: day, month, year. Returns null when unreadable.
export function parseDate(text) {
  const m = (text ?? '').match(/(\d{1,2})[-/. ](\d{1,2}|[a-z]{3,9})[-/., ]+(\d{4})/i)
  if (!m) return null
  const month = /^\d/.test(m[2]) ? m[2] - 1 : MONTHS.indexOf(m[2].slice(0, 3).toLowerCase())
  return month >= 0 && month < 12 ? new Date(+m[3], month, +m[1]) : null
}

// Returns true when the award is new. Throws when a key field is missing.
export function saveAward(db, a) {
  for (const f of ['portal', 'tender_number', 'bidder_raw', 'bid_number'])
    if (!tidy(a[f])) throw new Error(`Award has no ${f.replace('_', ' ')}`)
  if (!tidy(a.item_code) && !tidy(a.item_name)) throw new Error('Award has no item code or name')
  const { person, company } = splitBidder(a.bidder_raw, a.company)
  const key = company.toUpperCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim() || company
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('INSERT INTO companies (key, name, contact) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING').run(key, company, person)
    const { id } = db.prepare('SELECT id FROM companies WHERE key = ?').get(key)
    // The portal's bidder pages show no award date or estimate, so keep what is already known about the tender.
    const known = db.prepare('SELECT awarded, est_value FROM awards WHERE portal = ? AND tender_number = ? LIMIT 1').get(a.portal, tidy(a.tender_number))
    // Full details read from the portal replace the open dataset's short version.
    if (a.bid_number !== NO_BID) db.prepare('DELETE FROM awards WHERE portal = ? AND tender_number = ? AND bid_number = ?').run(a.portal, tidy(a.tender_number), NO_BID)
    const { changes } = db.prepare(`INSERT INTO awards (first_seen, portal, tender_number, tender_name, category, entity, location,
        published, closing, grp, item_code, item_name, quantity, bidder_raw, bidder, company_id, bid_number, bid_amount, negotiated_amount, awarded, est_value, status)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (portal, tender_number, grp, item_code, bid_number) DO NOTHING`)
      .run(now(), a.portal, tidy(a.tender_number), tidy(a.tender_name), a.category ?? '', tidy(a.entity), tidy(a.location),
        tidy(a.published), tidy(a.closing), tidy(a.grp), tidy(a.item_code) || tidy(a.item_name), tidy(a.item_name), tidy(a.quantity),
        a.bidder_raw, person, id, tidy(a.bid_number), tidy(a.bid_amount), tidy(a.negotiated_amount),
        a.awarded ?? known?.awarded ?? null, a.est_value ?? known?.est_value ?? null, a.status ?? 'Awarded')
    db.exec('COMMIT')
    return changes === 1
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

// Of one page of the portal's results, the tenders worth opening. stop: the rest of the list is too old to look at.
// A tender kept earlier as Evaluation Completed becomes Awarded when it shows up in KPPP's list of awarded ones.
// shortcut: its winners are not read again, do that if KPPP turns out to change them between the two.
export function siftTenders(db, { id, windowDays }, tenders, status) {
  if (status === 'Awarded') for (const t of tenders) db.prepare("UPDATE awards SET status = 'Awarded' WHERE portal = ? AND tender_number = ? AND status <> 'Awarded'").run(id, t.tender_number)
  const oldest = new Date(Date.now() - windowDays * 86400000)
  // shortcut: results come newest published first and tenders are taken to stay open for 90 days at most, raise it if long ones are missed.
  const tooOld = new Date(oldest - 90 * 86400000)
  const { products } = getSettings(db)
  const done = db.prepare('SELECT 1 FROM tenders_done WHERE portal = ? AND tender_number = ?')
  return {
    // Skipped tenders are not marked as done, so changing the product list later picks them up.
    read: tenders.filter(t => isProduct(t.tender_name, products) && !(parseDate(t.closing) < oldest && parseDate(t.closing)) && !done.get(id, t.tender_number)),
    stop: tenders.every(t => parseDate(t.published) && parseDate(t.published) < tooOld),
  }
}

// Saves one tender's winners and marks it as read. Returns how many awards are new.
export function saveTender(db, { id }, category, tender, winners) {
  if (!winners.length) throw new Error('No bidders found for this tender')
  const est_value = Math.round(money(tender.est_value)) || null
  // Only the items named like a product. When there are none, such as "As per annexure", all of them.
  const { products } = getSettings(db), mine = winners.filter(w => isProduct(`${w.item_code} ${w.item_name}`, products))
  const added = (mine.length ? mine : winners).filter(w => saveAward(db, { ...tender, ...w, est_value, portal: id, category })).length
  db.prepare('INSERT OR IGNORE INTO tenders_done VALUES (?,?,?)').run(id, tender.tender_number, now())
  return added
}

// award_date is a YYYY-MM-DD day. The portal shows no award date, so the day the bids closed (DD-MM-YYYY there) stands in, or else the day we first saw it.
const AWARD_DATE = `coalesce(a.awarded, CASE WHEN a.closing GLOB '[0-9][0-9]-[0-9][0-9]-[0-9][0-9][0-9][0-9]*'
  THEN substr(a.closing, 7, 4) || '-' || substr(a.closing, 4, 2) || '-' || substr(a.closing, 1, 2) END, substr(a.first_seen, 1, 10))`
const STATUS = "coalesce(a.status, 'Awarded')"
const NAMES = "a.tender_name || ' ' || a.item_name"
export const listAwards = (db, { q = '', from = '', to = '', entity = '', category = '', products = '', status = '' } = {}, limit = -1) => db.prepare(`
  SELECT a.*, ${AWARD_DATE} AS award_date, ${STATUS} AS status, c.name AS company, c.email, c.phone FROM awards a JOIN companies c ON c.id = a.company_id
  WHERE instr(lower(a.tender_number || ' ' || a.tender_name || ' ' || a.entity || ' ' || a.location || ' ' || c.name || ' ' || a.bidder || ' ' || a.item_name), lower(:q)) > 0
    AND (:from = '' OR ${AWARD_DATE} >= :from) AND (:to = '' OR ${AWARD_DATE} <= :to)
    AND (:entity = '' OR a.entity = :entity) AND (:category = '' OR a.category = :category)
    AND (:status = '' OR ${STATUS} = :status)
    AND (:products = '' OR is_product(${NAMES}, :words))
  ORDER BY award_date DESC, a.id DESC LIMIT :limit`).all({ q, from, to, entity, category, products, status, limit, words: getSettings(db).products })

export const listCompanies = db => db.prepare(`
  SELECT c.*, (SELECT count(*) FROM awards a WHERE a.company_id = c.id) AS awards_won,
    (SELECT count(*) FROM awards a WHERE a.company_id = c.id AND is_product(${NAMES}, ?)) AS product_awards
  FROM companies c ORDER BY c.email IS NOT NULL, c.id DESC`).all(getSettings(db).products)

export const listEmails = db => db.prepare(`
  SELECT e.*, c.name AS company, c.status AS company_status FROM emails e JOIN companies c ON c.id = e.company_id ORDER BY e.id DESC`).all()

export const listRuns = db => db.prepare('SELECT * FROM runs ORDER BY id DESC').all()

export const getSettings = db =>
  ({ products: PRODUCTS, ...Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key <> 'password'").all().map(r => [r.key, r.value])) })
