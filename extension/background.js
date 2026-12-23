// Talks to the app, using the login of this Chrome. The KPPP page itself never sees the app or its data.
const APP = 'https://kppleadgenerator.netlify.app'
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function call(path, body) {
  // The app's free server sleeps when unused and needs about a minute to wake.
  for (const end = Date.now() + 150000; ;) {
    let r, data
    try {
      r = await fetch(`${APP}/api/${path}`, { credentials: 'include', signal: AbortSignal.timeout(40000), ...body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } })
      data = await r.json()
    } catch { data = null }
    if (data && r.ok) return data
    if (data && r.status === 401) throw new Error(`Log in to your app first, in this Chrome: ${APP}`)
    if (data && r.status < 500) throw new Error(data.error)
    if (Date.now() > end) throw new Error('Your app did not answer. Try again in a few minutes.')
    await sleep(3000)
  }
}

// Two KPPP tabs may collect at once; each tender goes to the tab that asks first.
let claims = Promise.resolve()
const claim = (number, tab) => claims = claims.then(async () => {
  const { taken = {} } = await chrome.storage.session.get('taken')
  const by = taken[number]
  if (by && by.tab !== tab && Date.now() - by.at < 1800000) return false
  await chrome.storage.session.set({ taken: { ...taken, [number]: { tab, at: Date.now() } } })
  return true
})

// What a person would see of a Google search. The app works out which parts are the company's.
function readGoogle() {
  const text = (e, max) => (e?.innerText ?? '').slice(0, max)
  const panel = document.querySelector('#rhs')
  const website = [...panel?.querySelectorAll('a[href]') ?? []].find(a => /^website$/i.test(a.innerText.trim()))?.href
  const results = [...document.querySelectorAll('a h3')].slice(0, 15).map(h => {
    // The largest part of the page that holds this result only.
    let e = h.closest('a')
    while (e.parentElement && e.parentElement.querySelectorAll('a h3').length === 1) e = e.parentElement
    return text(e, 1500)
  })
  // The whole text also has the shops Google lists beside its map.
  // An honest "nothing found" is an answer too, unlike a page that asks the person something.
  const nothing = location.pathname === '/search' && /did not match any documents|no results found/i.test(document.body.innerText)
  return { nothing, panel: text(panel, 4000), website, results, text: text(document.querySelector('#center_col') ?? document.body, 15000) }
}
// One search in a tab of its own, only when the person asks for it. If Google wants something first, the tab stays open for them.
async function google(words) {
  const { id } = await chrome.tabs.create({ url: `https://www.google.com/search?hl=en&q=${encodeURIComponent(words)}`, active: false })
  let page
  try {
    for (const end = Date.now() + 25000; (await chrome.tabs.get(id)).status !== 'complete' && Date.now() < end;) await sleep(300)
    await sleep(1500)
    page = (await chrome.scripting.executeScript({ target: { tabId: id }, func: readGoogle }))[0].result
  } catch { /* A page the extension may not read, such as Google's consent page, or a closed tab. */ }
  if (page?.nothing || page?.panel || page?.results.length) {
    await chrome.tabs.remove(id).catch(() => {})
    return page
  }
  await chrome.tabs.update(id, { active: true }).catch(() => {})
  throw new Error('Google showed no results. If it asks you something in the new tab, answer it there. Then select Find details again.')
}

const jobs = {
  // Timers in a page slow down when its tab is hidden; these do not.
  sleep: m => sleep(m.ms),
  claim: (m, tab) => claim(m.number, tab),
  google: m => google(m.words),
  setup: () => call('kppp'),
  sift: m => call('kppp/sift', { tenders: m.tenders, status: m.status, days: m.days }),
  save: m => call('kppp/save', { category: m.category, tender: m.tender, winners: m.winners }),
  finish: m => call('kppp/finish', m.run),
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  Promise.resolve(jobs[m.type]?.(m, sender.tab?.id)).then(value => reply({ value }), e => reply({ error: e.message }))
  return true
})
