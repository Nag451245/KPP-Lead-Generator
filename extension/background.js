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

const jobs = {
  // Timers in a page slow down when its tab is hidden; these do not.
  sleep: m => sleep(m.ms),
  claim: (m, tab) => claim(m.number, tab),
  setup: () => call('kppp'),
  sift: m => call('kppp/sift', { tenders: m.tenders, status: m.status, days: m.days }),
  save: m => call('kppp/save', { category: m.category, tender: m.tender, winners: m.winners }),
  finish: m => call('kppp/finish', m.run),
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  Promise.resolve(jobs[m.type]?.(m, sender.tab?.id)).then(value => reply({ value }), e => reply({ error: e.message }))
  return true
})
