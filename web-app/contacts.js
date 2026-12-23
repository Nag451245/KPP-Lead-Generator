// Reads the email address and phone number a company shows on its own website.
import { lookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'

const MAX_PAGE = 1_000_000, PAGE_MS = 6000
const inside = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]]) inside.addSubnet(net, bits, 'ipv4')
// Only IPv4 is used, so an IPv6 form of an inside address cannot slip through.
export const isPublic = ip => isIP(ip) === 4 && !inside.check(ip, 'ipv4')

// Checked at the moment of connecting, so a website cannot point the app at the server's own network.
const publicOnly = (host, options, done) => lookup(host, { family: 4 }, (e, ip) => {
  if (!e && !isPublic(ip)) e = new Error('That website address is not public')
  if (e) return done(e)
  options.all ? done(null, [{ address: ip, family: 4 }]) : done(null, ip, 4)
})

function page(url, hops = 4) {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (!/^https?:$/.test(url.protocol) || (isIP(host) && !isPublic(host))) throw new Error('That website address is not public')
    const req = (url.protocol === 'https:' ? https : http).get(url, { lookup: publicOnly, signal: AbortSignal.timeout(PAGE_MS), headers: { 'user-agent': 'Mozilla/5.0', accept: 'text/html' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.destroy()
        return hops ? resolve(page(new URL(res.headers.location, url), hops - 1)) : reject(new Error('The website keeps redirecting'))
      }
      if (res.statusCode !== 200) { res.destroy(); return reject(new Error(`The website answered with error ${res.statusCode}`)) }
      let html = ''
      res.setEncoding('utf8')
      res.on('data', d => { html += d; if (html.length > MAX_PAGE) { res.destroy(); resolve({ url, html }) } })
      res.on('end', () => resolve({ url, html })).on('error', reject)
    })
    req.on('error', reject)
  })
}

const EMAIL = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi
const NOT_EMAIL = /\.(png|jpe?g|gif|svg|webp|css|js)$|@(.*\.)?(example|domain|email|sentry|wixpress|yourdomain)\./i
// Indian mobile and landline numbers. A landline has 10 digits after +91 or 0, split in many ways.
const PHONE = /(?<!\d\.?)(?:(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}|(?:\+91[\s-]?|0)(?=(?:[\s-]?\d){10}(?!\d))[1-8]\d{1,3}[\s-]?\d{2,4}[\s-]?\d{4})(?!\.?\d)/

export function readContacts(html) {
  html = html.replace(/&#0*64;|&commat;/gi, '@')
  const text = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^<>]+>/g, ' ')
  const link = kind => [...html.matchAll(new RegExp(`href\\s*=\\s*["']${kind}:([^"'?]+)`, 'gi'))].map(m => { try { return decodeURIComponent(m[1]).trim() } catch { return '' } })
  // Links made for writing or calling come first, because other text may only look like one.
  const email = [...link('mailto'), ...text.match(EMAIL) ?? []].find(e => e.match(EMAIL)?.[0] === e && !NOT_EMAIL.test(e))
  const phone = link('tel').find(p => p.replace(/\D/g, '').length >= 8) ?? PHONE.exec(text)?.[0]
  return { email: email ?? null, phone: phone ?? null }
}

const squash = s => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '')
// Words many companies share, so they do not show whose website it is.
const COMMON = /^(shree|private|limited|india|indian|karnataka|bangalore|bengaluru|computers?|computing|systems?|solutions?|services?|technolog(y|ies)|infotech|infosys|electronics?|electricals?|enterprises?|marketing|trad(ers?|ing)|agenc(y|ies)|associates|corporation|company|engineers?|engineering|contractors?|suppliers?|office|automation|digital|institute|information|copiers?|stationer[sy]|industries|international|global|world|group)$/i
function isOwnSite(name, host) {
  const label = squash(host.replace(/^www\./, '').split('.')[0]), whole = squash(name)
  return (label.length > 3 && (whole.startsWith(label) || label.startsWith(whole))) ||
    name.split(/[^\p{L}\p{M}\p{N}]+/u).some(w => w.length > 4 && !COMMON.test(w) && label.includes(w.toLowerCase()))
}

// Works out a company's details from the visible text of a Google search for it: the business panel on the right, then its own
// website, then what results from other sites (Facebook, LinkedIn, IndiaMART) and the shops beside Google's map show. sure: the panel is about this name, in Karnataka.
export async function fromGoogle(name, { panel, website, results, text }, get) {
  const named = text => squash(text).includes(squash(name))
  panel = String(panel ?? '')
  const about = panel.split('\n').some(line => squash(line) === squash(name))
  const line = label => about ? new RegExp(`^\\s*${label}\\s*:\\s*(\\S.*)$`, 'mi').exec(panel)?.[1].trim() ?? null : null
  const address = line('Address'), phone = /^[+\d][\d\s()-]{6,}/.exec(line('Phone') ?? '')?.[0].trim() ?? null
  const blocks = (Array.isArray(results) ? results : []).map(String).filter(named).map(text => ({ text, host: /https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/i.exec(text)?.[1].toLowerCase() })).filter(b => b.host)
  // Google may hide the panel's link behind its own address. The results show theirs as text.
  const linked = about && URL.canParse(website) && !/(^|\.)google\.[a-z.]+$/.test(new URL(website).hostname) ? website : null
  const own = blocks.filter(b => isOwnSite(name, b.host)), site = linked ?? (own[0] ? `https://${own[0].host}` : null)
  const found = { website: site, address, phone, email: null, source: about ? 'Google' : null, sure: about && /karnataka/i.test(address ?? '') }
  const add = (c, source) => {
    if ((c.email && !found.email) || (c.phone && !found.phone)) found.source = [found.source, source].filter(Boolean).join(', ')
    found.email ??= c.email; found.phone ??= c.phone
  }
  if (site) await findContacts(site, get).then(c => add(c, c.source), () => {})
  for (const b of own) add(readContacts(b.text), b.host)
  // Other sites may mean another company of this name, so a person has to look at those.
  if (!found.email && !found.phone) for (const b of blocks) { add(readContacts(b.text), b.host); found.sure = false }
  // A shop in that list is its name on one line, then a few lines about it.
  const lines = String(text ?? '').split('\n').map(l => l.trim()).filter(Boolean)
  if (!found.email && !found.phone) lines.forEach((l, i) => { if (squash(l) === squash(name)) { add(readContacts(lines.slice(i + 1, i + 6).join('\n')), 'Google Maps'); found.sure = false } })
  if (site) found.source ??= site
  return found
}

// Looks on the given page and, while something is missing, on up to two contact pages of the same site.
export async function findContacts(website, get = page) {
  let start
  try { start = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`) } catch { throw new Error('That website address does not look right') }
  const first = await get(start), found = { email: null, phone: null, source: null }
  const read = ({ url, html }) => {
    const c = readContacts(html)
    if ((c.email && !found.email) || (c.phone && !found.phone)) found.source ??= url.href
    found.email ??= c.email; found.phone ??= c.phone
  }
  read(first)
  const links = [...first.html.matchAll(/href\s*=\s*["']([^"'#]*contact[^"'#]*)["']/gi)].map(m => { try { return new URL(m[1], first.url).href } catch { return '' } })
  for (const href of [...new Set(links)].filter(h => h.startsWith(`${first.url.origin}/`)).slice(0, 2)) {
    if (found.email && found.phone) break
    await get(new URL(href)).then(read, () => {})
  }
  return found
}
