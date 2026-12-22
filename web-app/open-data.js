// Daily awards from the open dataset blr-tenders-bids (ODbL, https://github.com/Vonter/blr-tenders-bids).
// It needs no captcha or session, but covers Bengaluru government bodies only and has no bid amounts.
import { zstdDecompressSync } from 'node:zlib'
import { parquetMetadata, parquetReadObjects } from 'hyparquet'
import { NO_BID, now, saveAward } from './db.js'

export const DATASET = 'https://tender-sir.data.vonter.in/tenders/tenders.parquet'
const LOG = 'Open data'
const COLUMNS = ['source', 'tenderNumber', 'title', 'department', 'location', 'category', 'publishedDate', 'closingDate', 'awardedDate', 'biddersJson']
const CHUNK = 10000
const compressors = { ZSTD: bytes => new Uint8Array(zstdDecompressSync(bytes)) }
const day = s => (s ?? '').slice(0, 10).split('-').reverse().join('-')

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) })
  if (!res.ok) throw new Error(`The open dataset answered with error ${res.status}`)
  return res.arrayBuffer()
}

async function* awardedRows(file, days) {
  const oldest = Date.now() - days * 86400000
  const total = Number(parquetMetadata(file).num_rows)
  // Small chunks keep memory low enough for a 512 MB server.
  for (let rowStart = 0; rowStart < total; rowStart += CHUNK)
    for (const r of await parquetReadObjects({ file, columns: COLUMNS, compressors, rowStart, rowEnd: Math.min(rowStart + CHUNK, total) }))
      if (r.source === 'kppp' && Date.parse(r.awardedDate) >= oldest) yield r
}

export function saveRow(db, r) {
  const winners = JSON.parse(r.biddersJson || '[]')
  // Tenders already held, from here or in full from the portal, are left alone.
  if (!winners.length || db.prepare("SELECT 1 FROM awards WHERE portal = 'KPPP' AND tender_number = ?").get(r.tenderNumber)) return 0
  return winners.filter((bidder_raw, i) => saveAward(db, {
    portal: 'KPPP', tender_number: r.tenderNumber, tender_name: r.title, entity: r.department, location: r.location,
    category: r.category.charAt(0) + r.category.slice(1).toLowerCase(), published: day(r.publishedDate), closing: day(r.closingDate),
    item_code: i ? `Whole tender (winner ${i + 1})` : 'Whole tender', bidder_raw, bid_number: NO_BID,
  })).length
}

let busy = false
export async function importOpenData(db, { url = DATASET, days = 90 } = {}) {
  if (busy) throw new Error('The latest awards are already being fetched')
  busy = true
  const { lastInsertRowid: id } = db.prepare("INSERT INTO runs (started, portal, category, status) VALUES (?, 'KPPP', ?, 'running')").run(now(), LOG)
  const c = { found: 0, added: 0, skipped: 0, failed: 0 }
  const save = (status, notes = '') => db.prepare('UPDATE runs SET found=?, added=?, skipped=?, failed=?, status=?, notes=? WHERE id=?')
    .run(c.found, c.added, c.skipped, c.failed, status, notes, id)
  try {
    const notes = []
    for await (const r of awardedRows(await download(url), days)) {
      c.found++
      try { const n = saveRow(db, r); c.added += n; if (!n) c.skipped++ } catch (e) { c.failed++; notes.push(`${r.tenderNumber}: ${e.message}`) }
    }
    if (!c.found) notes.push('Found zero awards. The dataset may have changed or stopped updating.')
    save('finished', notes.join('\n'))
    return c
  } catch (e) {
    save('failed', e.message)
    throw e
  } finally { busy = false }
}

export const importDue = db => !db.prepare("SELECT 1 FROM runs WHERE category = ? AND status = 'finished' AND started > ?")
  .get(LOG, new Date(Date.now() - 20 * 3600000).toISOString())
