// A stand-in for KPPP, built from the build plan's description. It is NOT a copy of the real site.
import http from 'node:http'

const row = (n, name, closing) => `<tr><td>${n}</td><td>${name}</td><td>Test Department</td><td>Mysuru</td><td>01-12-2026</td><td>${closing}</td>
  <td><button aria-haspopup="menu" onclick="menu(this,'${n}')">&#8942;</button></td></tr>`

const HTML = (closing, old, limit, notice) => `<!doctype html><title>Mock portal</title><div id=app><a href="#" onclick="gate()">Live Tenders</a></div><script>
const app = document.getElementById('app')
const pages = {
  Goods: [\`${row('T/1', 'Laptops', closing)}${row('T/OLD', 'Old tender', old)}\`, \`${row('T/2', 'Printers', closing)}\`],
  Works: [\`${row('T/BAD', 'No bidders shown', closing)}${row('T/3', 'Road repair', closing)}\`],
  Services: [] }
const win = {
  'T/1': [['Group 1', 'I1', 'Laptop', 'B-10'], ['Group 1', 'I2', 'Dock', 'B-11'], ['Group 2', 'I1', 'Bag', 'B-10']],
  'T/2': [['Group 1', 'P1', 'Printer', 'B-20']], 'T/3': [['Group 1', 'R1', 'Road', 'B-30']], 'T/BAD': [] }
const who = {
  'B-10': ['SURESHA RAMEGOWDA( SURAM ENGINEERS AND CONTRACTORS )', '₹2,98,800'], 'B-11': ['ASHA RAO( ASHA TRADERS )', '₹50,000'],
  'B-20': ['SURESHA RAMEGOWDA(SURAM ENGINEERS AND CONTRACTORS)', '₹10,000'], 'B-30': ['ROADCO', '₹9,99,999'] }
let cat = 'Goods', p = 0, views = 0
const home = app.innerHTML
function gate() { app.innerHTML = '<p>Captcha: Q7RX</p><input placeholder="Enter Captcha"><button onclick="check()">Check</button>' }
function check() { document.querySelector('input').value === 'Q7RX' ? form() : gate() }
function form() { app.innerHTML = '<select name=status><option>Published<option>Awarded</select><select name=category><option>Goods<option>Works<option>Services</select><button onclick="search()">Search</button><div id=out></div>' }
function search() { if (document.querySelector('[name=status]').value !== 'Awarded') return; cat = document.querySelector('[name=category]').value; p = 0; list() }
function list() { const o = document.getElementById('out')
  if (!pages[cat].length) return o.innerHTML = 'No records found'
  o.innerHTML = '<table><thead><tr><th>Tender Number<th>Tender Name<th>Procuring Entity<th>Location<th>Published Date<th>Closing Date<th></tr></thead><tbody>' + pages[cat][p] +
    '</tbody></table><button aria-label="Next page" ' + (p + 1 < pages[cat].length ? '' : 'disabled') + ' onclick="p++;list()">Next</button><div id=menu></div>' }
function menu(b, n) { document.getElementById('menu').innerHTML = '<button onclick="view(\\'' + n + '\\')">View Selected Bidders</button>' }
function view(n) { if (++views > ${limit}) return app.innerHTML = ${notice} ? '<p>Your session has expired. Please login again.</p>' : home
  const keep = app.innerHTML, groups = {}
  for (const w of win[n]) (groups[w[0]] ??= []).push(w)
  app.innerHTML = '<button id=back>Back</button>' + (win[n].length ? '' : '<div class="accordion-item"><button class="accordion-button" aria-expanded="true">Group 1</button></div>') + Object.entries(groups).map(([g, ws]) => '<div class="accordion-item"><button class="accordion-button" aria-expanded="false" onclick="this.setAttribute(\\'aria-expanded\\',true);this.nextSibling.hidden=false">' + g + '</button><div hidden><table><thead><tr><th>Item Code<th>Item Name<th>Quantity<th>Bidder</tr></thead><tbody>' +
    ws.map(w => '<tr><td>' + w[1] + '</td><td>' + w[2] + '</td><td>5</td><td><a href="#" onclick="pop(\\'' + w[3] + '\\');return false">View</a></td></tr>').join('') + '</tbody></table></div></div>').join('') + '<div id=pop></div>'
  document.getElementById('back').onclick = () => { app.innerHTML = keep } }
function pop(b) { document.getElementById('pop').innerHTML = '<div role=dialog><p>Bidder Name: ' + who[b][0] + '</p><p>Bid Number</p><p>' + b + '</p><p>Bid Amount: ' + who[b][1] + '</p><p>Negotiated Amount:</p><button onclick="this.parentNode.remove()">Close</button></div>' }
</script>`

// limit: how many tenders one session may open. notice: whether the portal says so when it ends the session.
export function startMock(port = 0, { limit = 1000, notice = true } = {}) {
  const d = days => new Date(Date.now() + days * 86400000).toLocaleDateString('en-GB').replaceAll('/', '-')
  let status = 200
  const server = http.createServer((_, res) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(HTML(d(-5), d(-200), limit, notice)))
  return new Promise(ok => server.listen(port, '127.0.0.1', () => ok({
    url: `http://127.0.0.1:${server.address().port}/`, refuse: code => { status = code }, close: () => server.close() })))
}
