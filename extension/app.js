// On the app's own page: passes its "Find details" request to the extension and the answer back.
document.documentElement.dataset.finder = chrome.runtime.getManifest().version
addEventListener('message', async e => {
  if (e.source !== window || e.data?.type !== 'find-details') return
  let answer
  try { answer = await chrome.runtime.sendMessage({ type: 'google', words: String(e.data.words) }) } catch { answer = { error: 'The extension was updated. Refresh this page with F5 and try again.' } }
  postMessage({ type: 'found-details', ...answer }, location.origin)
})
