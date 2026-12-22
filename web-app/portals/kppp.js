// KPPP adapter: open a session, list awarded tenders, read one tender's winners.
// Everything that depends on the page's wording or layout is in kppp.json.

const clean = s => (s ?? '').replace(/\s+/g, ' ').trim()

// Maps { field: [header names] } onto a table row: { field: cell text }
function pick(headers, cells, columns) {
  const find = names => {
    for (const n of names) {
      const i = headers.findIndex(h => h.toLowerCase() === n.toLowerCase())
      if (i >= 0) return i
    }
    return headers.findIndex(h => names.some(n => h.toLowerCase().startsWith(n.toLowerCase())))
  }
  return Object.fromEntries(Object.entries(columns).map(([f, names]) => [f, clean(cells[find(names)])]))
}

const readTable = table => table.evaluate(t => ({
  headers: [...t.querySelectorAll('thead th, tr:first-child th')].map(h => h.innerText.replace(/\s+/g, ' ').trim()),
  rows: [...t.querySelectorAll('tbody tr')].filter(r => r.querySelector('td')).map(r => [...r.children].map(c => c.innerText)),
}))

// Reads "Label: value" pairs, with the value on the same line or the next one. Button text is never a value.
export function readLabels(text, labels, buttons = []) {
  const all = [...Object.values(labels).flat(), ...buttons.map(clean)].map(l => l.toLowerCase())
  const lines = text.split(/[\n\t]+/).map(clean).filter(Boolean)
  const isLabel = s => all.includes(s.toLowerCase().replace(/\s*:.*$/, ''))
  const out = {}
  for (const [field, names] of Object.entries(labels)) {
    for (const name of names) {
      const i = lines.findIndex(l => l.toLowerCase().replace(/\s*:.*$/, '') === name.toLowerCase())
      if (i < 0) continue
      const same = lines[i].includes(':') ? clean(lines[i].slice(lines[i].indexOf(':') + 1)) : ''
      const next = lines[i + 1]
      out[field] = same || (next && !isLabel(next) ? next.replace(/^:\s*/, '') : '')
      break
    }
  }
  return out
}

export function kppp(page, cfg, { settle, checkpoint }) {
  const s = cfg.selectors
  const loc = name => page.locator(s[name]).filter({ visible: true })
  const click = async target => { await target.click(); await settle() }

  async function choose(field, option) {
    const el = loc(field).first()
    if (await el.evaluate(e => e.tagName === 'SELECT')) await el.selectOption({ label: option })
    else {
      await el.click()
      await page.locator(s.dropdownOption).filter({ hasText: new RegExp(`^\\s*${option}\\s*$`, 'i') }).first().click()
    }
    await settle()
  }

  async function readRows() {
    const table = loc('resultsTable').first()
    const { headers, rows } = await readTable(table)
    return rows.map(cells => pick(headers, cells, cfg.resultColumns))
  }

  return {
    sessionEnded: () => loc('sessionEnded').first().isVisible(),
    onList: () => loc('resultsTable').first().isVisible(),
    captchaVisible: () => loc('captchaInput').first().isVisible(),

    async answerCaptcha(text) {
      await loc('captchaInput').first().fill(text)
      await click(loc('captchaSubmit').first())
    },

    // Always a fresh session: old cookies would bring the ended one back.
    async open() {
      await page.context().clearCookies()
      // The address ends in #/..., so going there again would not reload it without leaving first.
      await page.goto('about:blank')
      try { await page.goto(cfg.url, { waitUntil: 'domcontentloaded', timeout: 60000 }) } catch (e) {
        // A plain request needs no browser, so it tells a refused connection from a server too slow to show the page.
        const answers = await fetch(cfg.url, { signal: AbortSignal.timeout(20000) }).then(() => true, () => false)
        throw new Error(answers ? `${cfg.id} answers, but its page did not load in 60 seconds. This server is probably too slow or low on memory.`
          : `${cfg.id} does not accept connections from this server (${/net::\w+/.exec(e.message)?.[0] ?? 'no answer'}).`)
      }
      await settle()
      const search = loc('captchaInput').or(loc('statusField'))
      await search.or(loc('liveTenders')).first().waitFor({ timeout: cfg.waitMs })
      if (!(await search.count())) await click(loc('liveTenders').first())
      await search.first().waitFor({ timeout: cfg.waitMs })
      await checkpoint()
      await loc('statusField').first().waitFor({ timeout: cfg.waitMs })
    },

    // Yields each page of tenders. The caller may open a tender before asking for the next page.
    async *list(category) {
      await choose('statusField', cfg.status)
      await choose('categoryField', category)
      await click(loc('search').first())
      await checkpoint()
      await loc('resultsTable').or(loc('noResults')).first().waitFor({ timeout: cfg.waitMs })
      let previous = ''
      while (await loc('resultsTable').count()) {
        const tenders = await readRows()
        if (tenders.some(t => !t.tender_number)) throw new Error('Cannot read tender numbers. The portal page may have changed.')
        const signature = tenders.map(t => t.tender_number).join('|')
        if (!tenders.length || signature === previous) return
        previous = signature
        yield tenders
        const next = loc('nextPage').first()
        if (!(await next.count()) || !(await next.isEnabled()) || (await next.getAttribute('aria-disabled')) === 'true') return
        await click(next)
        await checkpoint()
      }
    },

    async winners(tender, onWinner) {
      const table = loc('resultsTable').first()
      const row = table.locator('tbody tr').filter({ hasText: tender.tender_number }).first()
      if (!(await row.count())) throw new Error('Tender is no longer on this results page')
      await click(row.locator(s.rowMenu).first())
      const before = page.url()
      await click(loc('viewBidders').first())
      await checkpoint()
      let listGone = false
      try {
        await loc('groupPanel').first().waitFor({ timeout: cfg.waitMs })
        let count = 0
        for (let g = 0; g < await loc('groupPanel').count(); g++) {
          const panel = loc('groupPanel').nth(g)
          const header = panel.locator(s.groupHeader).first()
          if ((await header.getAttribute('aria-expanded')) !== 'true') await click(header)
          const grp = clean(await header.innerText())
          const tables = panel.locator('table').filter({ visible: true })
          for (let t = 0; t < await tables.count(); t++) {
            const { headers, rows } = await readTable(tables.nth(t))
            const trs = tables.nth(t).locator('tbody tr').filter({ has: page.locator('td') })
            for (let r = 0; r < rows.length; r++) {
              const item = pick(headers, rows[r], cfg.itemColumns)
              const links = trs.nth(r).locator(s.bidderLink)
              const n = await links.count()
              if (!n) throw new Error(`No bidder link for item ${item.item_code || item.item_name || r + 1}`)
              for (let i = 0; i < n; i++) {
                await click(links.nth(i))
                const popup = loc('popup').last()
                await popup.waitFor({ timeout: cfg.waitMs })
                const winner = readLabels(await popup.innerText(), cfg.popupLabels, await popup.locator('button').allInnerTexts())
                await click(popup.locator(s.popupClose).first())
                await popup.waitFor({ state: 'hidden', timeout: cfg.waitMs })
                onWinner({ ...tender, ...item, grp, ...winner })
                count++
              }
            }
          }
        }
        if (!count) throw new Error('No bidders found on the Selected Bidders page')
      } catch (e) {
        listGone = await loc('sessionEnded').count() > 0
        throw e
      } finally {
        // Always return to the results list so the next tender can be read, unless the session is over.
        if (!listGone) {
          if (await loc('popup').count()) await page.keyboard.press('Escape')
          if (await loc('back').count()) await click(loc('back').first())
          else if (page.url() !== before) { await page.goBack(); await settle() }
          await loc('resultsTable').first().waitFor({ timeout: cfg.waitMs })
        }
      }
    },
  }
}
