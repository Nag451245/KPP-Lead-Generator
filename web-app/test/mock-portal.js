// A stand-in for KPPP that follows screenshots of the real site (December 2026): same labels, columns, icons and steps.
// Tables, page numbers and pop-ups follow KPPP's published page templates (web archive, November 2024).
import http from 'node:http'

const client = ({ closing, old, published, ancient, limit, notice, named, many, slow }) => {
  const app = document.getElementById('app'), $ = s => document.querySelector(s)
  const dept = 'Rural Development and Panchayat Raj Department'
  const T = (n, name, cat, close = closing, pub = published, est = '---') => ({ n, name, cat, close, pub, est })
  const tenders = [T('RDPR/1', 'DESKTOP LAPTOP PRINTER', 'Goods', closing, published, '212672.18'), T('RDPR/1/CALL-2', 'Laptop bags', 'Goods', old), T('BNU/2', 'Supply of Printers', 'Goods'),
    T('BNU/3', 'Printers and monitoring of roads', 'Goods'), T('BNU/BAD', 'Monitoring service', 'Goods'), T('X/OLD', 'Old laptops', 'Goods', ancient, ancient), T('X/OLDER', 'Older laptops', 'Goods', ancient, ancient), T('W/1', 'Road repair', 'Works'), { ...T('EC/1', 'Laptop stands', 'Goods'), status: 'Evaluation Completed' }]
  for (let i = 1; i <= many; i++) tenders.push(T(`M/${i}`, 'Many scanners', 'Goods'))
  const bids = { 'RDPR/1': { Default: [['NMT023', 'Table', ['B1']], ['LP-1001', 'LAPTOPS', ['B1', 'B2']]], Second: [['LP-1001', 'LAPTOPS', ['B1']]] },
    'BNU/2': { Default: [['P1', 'As per annexure', ['B3']]] }, 'BNU/3': 'B4', 'BNU/BAD': { Default: [] }, 'W/1': { Default: [['R1', 'Road', ['B5']]] }, 'EC/1': { Default: [['LS', 'Laptop stand', ['B3']]] } }
  for (let i = 1; i <= many; i++) bids[`M/${i}`] = { Default: [['S1', 'Scanner', ['B1']]] }
  const S = 'SURESHA RAMEGOWDA( SURAM ENGINEERS AND CONTRACTORS )'
  const who = { B1: [S, '298800.00'], B2: ['ASHA RAO( ASHA TRADERS )', '50000.00'], B3: [S, '10000.00'], B4: ['ROADCO', '7.00'], B5: ['ROADCO', '9.00'] }
  let found = [], p = 0, views = 0, current, shown = ''
  const menu = '<nav><a>Home</a><a>Dashboard</a><button>Login</button></nav>'
  const icon = (title, call) => `<a onclick="${call}" ${named ? `title="${title}"` : `onmouseover="tip.textContent='${title}'"`}><i class=ic></i></a>`
  // Headings end with a no-break space. Tables with details have an empty column at the end.
  const table = (heads, rows, extra = '') => `<table><thead><tr>${heads.map(h => `<th><div> ${h}<span>&nbsp;</span></div></th>`).join('')}${extra && '<th></th>'}</tr></thead><tbody>${rows}</tbody></table>`
  const row = (cells, extra = '') => `<tr>${cells.map(c => `<td>${c}</td>`).join('')}${extra && '<td></td>'}</tr>`
  const bidTable = b => table(['S No', 'Bidder Name', 'Company Name', 'Bid Number', 'Bid Amount', 'Bid Amount (in Words)', 'Negotiation Amount', 'Negotiation Amount (in words)'],
    b.split(',').filter(Boolean).map((x, i) => row([i + 1, who[x][0], who[x][0], x, who[x][1], 'Words Only.', '---', '---'])).join(''))
  const turner = (i, text) => `<a onclick="turn(${i})"><span class=sr>page </span><span>${text}</span></a>`
  Object.assign(window, {
    home() { app.innerHTML = menu + '<div class=card onclick="gate()"><h5>Live Tenders</h5><b>5562</b></div>' },
    gate() { app.innerHTML = menu + '<h2>Search Tenders</h2><p>Security Check*</p><p>Please Enter Captcha:</p><canvas width=280 height=64></canvas><br><input type=text id=code><input type=button value=Check onclick="check()">' },
    check() { $('#code').value === 'Q7RX' ? searchForm() : gate() },
    searchForm() { p = 0; app.innerHTML = menu + `<h2>Live Tenders</h2><button>Search Tenders</button><button>Search PQ Tenders</button><fieldset><legend>Search Tenders</legend>
      <div><label>Tender Number <i class=ic title="Any part"></i></label><input id=num placeholder="Enter Tender Number"></div>
      <div><label>Category<span>*</span></label><select id=cat><option>Goods</option><option>Works</option><option>Services</option></select></div>
      <div><label>Status<span>*</span></label><select id=status><option>-- Select --</option><option>Published</option><option>Evaluation Completed</option><option>Awarded</option></select></div></fieldset>
      <p>Advanced Search</p><i class=ic id=showAdvancedSearch title="Show Advanced Search" onclick="adv.hidden = false; this.remove()"></i><div id=adv hidden><label>Tender Name <i class=ic></i></label><input id=nam><label>Sub-Category</label><input></div>
      <button>Close</button><button>Clear</button><button onclick="find()"><span>Search</span></button><div id=out></div>` },
    // slow: the site answers later, while the old results are still on screen.
    find() { slow ? fetch('/slow').then(r => { if (r.status === 200) window.filter() }) : window.filter() },
    filter() { const has = (a, b) => a.toLowerCase().includes(b.toLowerCase())
      found = tenders.filter(t => (t.status ?? 'Awarded') === $('#status').value && t.cat === $('#cat').value && has(t.name, $('#nam').value) && has(t.n, $('#num').value)); list() },
    list() { const at = found.slice(p * 3, p * 3 + 3)
      $('#out').innerHTML = '<a>Goods</a><a>Works</a>' + table(['S.No', 'Procuring Entity', 'Location', 'Tender Number', 'Tender Name', 'Type', 'Estimated Value', 'NIT Published Date', 'Last Date &amp; Time<br>for Bid Closure', 'Actions'],
        at.map((t, i) => row([i + 1, dept, 'Yelahanka', t.n, t.name, 'Open', t.est, t.pub + ' 19:08:27', t.close + ' 10:21:05', icon('View Tender', '') + icon('Download', '') +
          `<span hidden>${icon('View Selected Bidders for this Tender', `view('${t.n}')`)}${icon('Corrigendum', '')}</span><a onclick="this.previousSibling.hidden = false">&#8942;</a>`])).join('') || '<tr><td colspan=10>No records found</td></tr>') +
        // Like KPPP: the page number survives a new search, the current page is no link and far pages show as dots.
        `<ul class=ngx-pagination>${Array.from({ length: Math.ceil(found.length / 3) }, (_, i) => i === p ? `<li class=current><span class=sr>You're on page </span><span>${i + 1}</span></li>` : `<li>${turner(i, i ? '...' : 1)}</li>`).join('')}
          ${(p + 1) * 3 < found.length ? `<li class=pagination-next>${turner(p + 1, '')}</li>` : '<li class="pagination-next disabled"></li>'}</ul>` },
    turn(i) { if (i * 3 < found.length) { p = i; list() } },
    view(n) { if (++views > limit) return notice ? app.innerHTML = '<p>Your session has expired. Please login again.</p>' : home()
      const lump = typeof bids[n] === 'string'
      current = lump ? [] : Object.entries(bids[n])
      app.innerHTML = menu + `<h3>View Selected Bidders for this Tender</h3><p>Tender Number:</p><b>${n}</b>` + (lump ? bidTable(bids[n]) : table(['S.No', 'Group Name', 'Group is Mandatory', 'All Items are Mandatory', 'No of Items', 'View Items'],
        current.map(([g, items], i) => row([i + 1, g, 'Yes', 'Yes', items.length, `<i class=ic onclick="this.closest('tr').nextSibling.hidden ^= 1"></i>`], 'x') + `<tr hidden><td colspan=7>` +
          table(['S.No', 'Item Code', 'Name', 'Specification', 'Unit', 'Quantity', 'Estimate Price', 'View Selected Bidder'], items.map(([code, name, b], k) => row([k + 1, code, name, 'As per annexure', '1 EACH', 2, 1, icon('Show Selected Bidder', `pop('${b}')`)], 'x')).join(''), 'x') + '</td></tr>').join(''), 'x')) +
        '<div id=pop></div><button onclick="back()">Close</button>' },
    // Like KPPP: closing a tender brings the last results back.
    back() { searchForm(); list() },
    // slow: the pop-up opens with the previous item's winner, like KPPP's.
    pop(b) { const draw = b => { $('#pop').innerHTML = '<div class=modal><i class=ic></i><h4>Details of Selected Bid</h4>' + (b && bidTable(b)) + '<button onclick="this.parentNode.remove()">Close</button></div>' }
      draw(slow ? shown : b)
      if (slow) fetch('/pop').then(r => { if (r.ok) draw(shown = b) }) },
  })
  gate()
}

// limit: how many tenders one session may open. notice: whether the portal says so when it ends the session.
// named: whether icons carry their name, or only show it in a tooltip.
// busy, popBusy: which searches and which bidder pop-ups are answered with error 503. popSlow: which pop-ups take 6.5 seconds.
// stale: which searches leave the previous results on screen, without an error.
// many: extra tenders, for paging and reading several at once.
export function startMock(port = 0, { limit = 1000, notice = true, named = true, many = 0, slow = false, busy = [], stale = [], popBusy = [], popSlow = [] } = {}) {
  const d = days => new Date(Date.now() + days * 86400000).toLocaleDateString('en-GB').replaceAll('/', '-')
  const html = `<!doctype html><title>Mock portal</title><style>.sr{position:absolute;width:1px;overflow:hidden;clip:rect(0,0,0,0)}.pagination-next a::after{content:'»'}.ic{display:inline-block;width:16px;height:16px;background:#7526b0}[hidden]{display:none!important}.modal{position:fixed;inset:40px;background:#fff}</style><div id=app></div><div id=tip></div>
    <script>(${client})(${JSON.stringify({ closing: d(-5), old: d(-100), published: d(-15), ancient: d(-400), limit, notice, named, many, slow })})</script>`
  // A Google search as people see it, with links hidden behind Google's own address.
  const google = `<div id=rso><div><a href="/goto?url=x"><h3>CONTACT US</h3>Asha Traders<br>https://www.ashatraders.invalid › contact</a><p>Tel : 0836-2370009 Email : mail@ashatraders.invalid</p></div><div><a href="/goto?url=y"><h3>Other</h3>https://other.invalid</a></div></div>
    <div id=rhs><h2>ASHA TRADERS</h2><p>4.7 stars</p><a href="https://www.google.com/goto?url=z">Website</a><div><b>Address:</b> 26, Vidya Nagar, Hubballi, Karnataka 580031</div><div><b>Phone:</b> 094480 66656</div></div>`
  const shops = '<div id=center_col><div>Places</div><div>Kempa Copiers</div><div>Copier shop</div><div>Mysuru, Karnataka · 098450 12345</div><a><h3>Other</h3></a></div>'
  let status = 200, asked = 0, popped = 0
  const server = http.createServer((req, res, number = req.url === '/pop' && ++popped) => req.url.startsWith('/search') ? res.writeHead(200, { 'content-type': 'text/html' }).end(!req.url.includes('KEMPA') ? google : req.url.includes('site') ? '<p>Your search did not match any documents.</p>' : req.url.includes('mobile') ? shops : google) : number ? setTimeout(() => res.writeHead(popBusy.includes(number) ? 503 : 200).end(), popSlow.includes(number) ? 6500 : 600) : req.url === '/slow' ? setTimeout(() => res.writeHead(busy.includes(++asked) ? 503 : stale.includes(asked) ? 202 : 200).end(), 600) : res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(html))
  return new Promise(ok => server.listen(port, '127.0.0.1', () => ok({
    url: `http://127.0.0.1:${server.address().port}/`, refuse: code => { status = code }, close: () => server.close() })))
}
