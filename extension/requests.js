// Counts the page's own unfinished requests, so the collector can wait for KPPP to answer. It changes nothing.
(() => {
  let open = 0
  const show = () => { document.documentElement.dataset.leadsOpen = open }
  const ended = status => { open--; show(); if (status >= 400) document.documentElement.dataset.leadsStatus = status }
  const send = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.send = function (...args) {
    open++; show()
    this.addEventListener('loadend', () => ended(this.status), { once: true })
    return send.apply(this, args)
  }
  const { fetch } = window
  window.fetch = async (...args) => {
    open++; show()
    let status = 0
    try { const r = await fetch(...args); status = r.status; return r } finally { ended(status) }
  }
})()
