// KPPP adapter: open a session, search awarded tenders by name, read one tender's winners.
// Built from screenshots of the real site (December 2026). Wording is in kppp.json.

const clean = s => (s ?? '').replace(/\s+/g, ' ').trim()

// Maps { field: [header names] } onto a table row: { field: cell text }. KPPP shows an empty value as ---
function pick(headers, cells, columns) {
  const find = names => headers.findIndex(h => names.some(n => h.toLowerCase() === n.toLowerCase()))
  return Object.fromEntries(Object.entries(columns).map(([f, names]) => [f, clean(cells[find(names)]).replace(/^-+$/, '')]))
}

// Tables hold other tables here (a group's items), so only a table's own rows count.
const readTable = async (table, columns) => {
  const { headers, rows } = await table.evaluate(t => ({
    headers: [...t.rows[0].cells].map(h => h.innerText.replace(/\s+/g, ' ').trim()),
    rows: [...t.tBodies].flatMap(b => [...b.rows]).filter(r => r.querySelector(':scope > td') && !r.querySelector('table')).map(r => [...r.cells].map(c => c.innerText)),
  }))
  // A row with fewer cells is a message such as "No records found".
  return rows.map(cells => cells.length === headers.length ? pick(headers, cells, columns) : null)
}
const ownRows = table => table.locator('xpath=./tbody/tr[td][not(.//table)]')

export function kppp(page, cfg, { settle, checkpoint, note }) {
  const s = cfg.selectors
  const visible = l => l.filter({ visible: true })
  const loc = name => visible(page.locator(s[name]))
  const click = async target => { await target.click(); await settle() }
  // KPPP ends every column heading with a no-break space, which XPath does not count as a space.
  const heading = text => `*[normalize-space(translate(., '\u00a0', ' '))='${text}']`
  const table = name => visible(page.locator(`xpath=//table[(thead|tbody)/tr[1]/${heading(cfg.tables[name])}]`)).first()
  // The box that follows a label. The site's own field names are not known, but its labels are.
  const field = name => visible(page.locator(`xpath=//text()[translate(normalize-space(.), '*:\u00a0 ', '')='${cfg.fields[name].replaceAll(' ', '')}']/following::*[self::input[not(@type='hidden')] or self::select or self::mat-select or self::ng-select][1]`)).first()
  // The three dots, the arrow or the bidder icon. The table may have an empty extra column, so the cell is found by its heading.
  const icons = (name, row) => visible(row.locator(`xpath=./td[position() = count(ancestor::table[1]/*/tr[1]/${heading(cfg.icons[name])}/preceding-sibling::*) + 1]`).locator('button, a, i, img, svg, mat-icon, span'))
  // The pop-up and the page below it each have a Close button, so take the first one after the table.
  const closeAfter = t => visible(t.locator("xpath=following::*[self::button or self::a or self::input][normalize-space(.)='Close' or @value='Close']")).first()

  // The page numbers sit under the results: « 1 2 3 4 5 ». The arrows are drawn by styling and have no text.
  const arrow = () => visible(table('results').locator("xpath=following::li[contains(@class, 'pagination-next')]")).first()
  const pager = text => visible(table('results').locator(`xpath=(.//*[self::a or self::button or self::li[not(.//a or .//button)]] | following::*[self::a or self::button or self::li[not(.//a or .//button)]])[normalize-space(.)='${text}' or normalize-space(.)='page ${text}']`)).first()

  async function choose(name, option) {
    const el = field(name)
    if (await el.evaluate(e => e.tagName === 'SELECT')) {
      if (await el.evaluate(e => e.selectedOptions[0]?.text.trim()) === option) return
      await el.selectOption({ label: option })
    } else {
      await el.click()
      await page.locator(s.dropdownOption).filter({ hasText: new RegExp(`^\\s*${option}\\s*$`, 'i') }).first().click()
    }
    await settle()
  }

  // Goes back to the search form from wherever we are.
  async function form() {
    if (await table('bidders').isVisible()) await click(closeAfter(table('bidders')))
    if (await table('groups').isVisible()) await click(closeAfter(table('groups')))
    await visible(field('status').or(page.locator(s.captchaInput))).first().waitFor({ timeout: cfg.waitMs })
    await checkpoint()
    await field('status').waitFor({ timeout: cfg.waitMs })
  }

  async function search(category, { name = '', number = '' }) {
    await form()
    await choose('category', category)
    await choose('status', cfg.status)
    if (!(await field('tenderName').isVisible())) await click(loc('advancedSearch').first())
    // KPPP keeps the page number for the next search, so go back to the first page before it.
    if (await table('results').isVisible() && await pager('1').count()) await click(pager('1'))
    await field('tenderNumber').fill(number)
    await field('tenderName').fill(name)
    await click(loc('search').first())
    await checkpoint()
    // Neither a table nor a message counts as no results; the run says so when it found nothing at all.
    await visible(table('results').or(page.locator(s.noResults))).first().waitFor({ timeout: cfg.waitMs }).catch(() => {})
  }
  const readResults = async () => (await table('results').isVisible()) ? readTable(table('results'), cfg.resultColumns) : []

  async function openBidders(row) {
    const dots = icons('results', row).last(), inRow = visible(row.locator(s.viewBidders))
    if (await inRow.count()) return click(inRow.first())
    await dots.hover()
    if (!(await loc('viewBidders').count())) await click(dots)
    if (await loc('viewBidders').count()) return click(loc('viewBidders').first())
    // The icon has no readable name: point at each one until its tooltip appears.
    for (let i = 0; i < await icons('results', row).count(); i++) {
      await icons('results', row).nth(i).hover()
      await page.waitForTimeout(500)
      if (await loc('tooltip').count()) return click(icons('results', row).nth(i))
    }
    throw new Error('No "View Selected Bidders" icon for this tender')
  }

  return {
    form,
    sessionEnded: () => loc('sessionEnded').first().isVisible(),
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
          : `${cfg.id} does not answer this server. Use the app on a computer where KPPP opens (${/net::\w+/.exec(e.message)?.[0] ?? 'no answer'}).`)
      }
      await settle()
      const ready = visible(page.locator(s.captchaInput).or(field('status')))
      await visible(ready.or(page.locator(s.liveTenders))).first().waitFor({ timeout: cfg.waitMs })
      if (!(await ready.count())) await click(loc('liveTenders').first())
      await form()
    },

    // Yields each page of awarded tenders whose name contains the text.
    async *list(category, name) {
      await search(category, { name })
      for (let previous = '', number = 2; ; number++) {
        const tenders = (await readResults()).filter(Boolean)
        if (tenders.some(t => !t.tender_number)) throw new Error('Cannot read tender numbers. The portal page may have changed.')
        const signature = tenders.map(t => t.tender_number).join('|')
        if (!tenders.length || signature === previous) return
        previous = signature
        yield tenders
        const next = await pager(number).count() ? pager(number) : arrow().locator('a')
        if (!(await next.count())) {
          if (!(await arrow().count()) && number === 2 && tenders.length >= 20) note(`"${name}": no page numbers were found, so only the first ${tenders.length} tenders were checked.`)
          return
        }
        if (await next.evaluate(e => !!e.closest('[disabled], [aria-disabled=true], .disabled'))) return
        await click(next)
        await checkpoint()
      }
    },

    // Searches by number instead of going back to the list, because the site may forget the list.
    async winners(category, tender, onWinner) {
      await search(category, { number: tender.tender_number })
      const at = (await readResults()).findIndex(t => t?.tender_number === tender.tender_number)
      if (at < 0) throw new Error('A search for its number did not find it')
      await openBidders(ownRows(table('results')).nth(at))
      await checkpoint()
      await ownRows(table('groups')).or(ownRows(table('bidders'))).first().waitFor({ timeout: cfg.waitMs })
      // Winners must never be saved under another tender.
      const shown = clean(await page.locator('body').innerText()), at0 = shown.indexOf(tender.tender_number)
      if (at0 < 0 || /[\w/-]/.test(shown[at0 + tender.tender_number.length] ?? '')) throw new Error('The portal opened a different tender')
      let count = 0
      const keep = async item => {
        for (const winner of (await readTable(table('bidders'), cfg.bidderColumns)).filter(Boolean)) {
          onWinner({ ...tender, ...item, ...winner })
          count++
        }
      }
      // A lump sum tender has one winner for everything and no list of items.
      const lumpSum = !(await table('groups').isVisible())
      if (lumpSum) await keep({ item_name: tender.tender_name })
      const groups = lumpSum ? [] : await readTable(table('groups'), cfg.groupColumns)
      for (let g = 0; g < groups.length; g++) {
        if (!groups[g]) continue
        const open = () => icons('groups', ownRows(table('groups')).nth(g)).last()
        if (!(await table('items').isVisible())) await click(open())
        await ownRows(table('items')).first().waitFor({ timeout: cfg.waitMs }).catch(() => { throw new Error('No bidders found, because a group shows no items') })
        const items = await readTable(table('items'), cfg.itemColumns)
        for (let i = 0; i < items.length; i++) {
          if (!items[i]) continue
          await click(icons('items', ownRows(table('items')).nth(i)).last())
          await ownRows(table('bidders')).first().waitFor({ timeout: cfg.waitMs })
          await keep({ ...items[i], ...groups[g] })
          await click(closeAfter(table('bidders')))
          await table('bidders').waitFor({ state: 'hidden', timeout: cfg.waitMs })
        }
        // Closed again, so the next group's items are the only ones on screen.
        if (g < groups.length - 1) {
          await click(open())
          await table('items').waitFor({ state: 'hidden', timeout: cfg.waitMs })
        }
      }
      if (!count) throw new Error('No bidders found on the Selected Bidders page')
    },
  }
}
