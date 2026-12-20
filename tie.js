/**
 * Wakes Alibi's background when the browser stops it while it guards a VPN (memory pressure, a crash).
 *
 * Asleep, it hears of a VPN drop only after it has started again, and a request can get out meanwhile.
 * So a page holds a line to it: the line breaks when the background stops, and opening a new one
 * starts it. Nothing about the page is sent. Runs in the isolated world, which pages can't reach.
 */
(() => {
  if (self.top !== self) return; // one line per tab is enough
  if (Object.hasOwn(self, 'alibiTie')) {
    self.alibiTie();
    return;
  }
  let port = null;
  let guarding = false; // without a VPN to guard, the background may sleep
  function tie() {
    if (port) return;
    const began = Date.now();
    let line;
    try {
      line = port = chrome.runtime.connect({ name: 'alibi-tie' });
    } catch {
      return; // this version of Alibi was replaced: the new one ties the page itself
    }
    line.onMessage.addListener((m) => {
      guarding = m === true;
      if (guarding || port !== line) return;
      port = null;
      line.disconnect(); // nothing to hold it for. The background comes back when it starts guarding (tiePages)
    });
    line.onDisconnect.addListener(() => {
      void chrome.runtime?.lastError;
      if (port !== line) return; // an old line
      port = null;
      if (!guarding) return;
      if (Date.now() - began > 1000) tie();
      else setTimeout(tie, 1000); // it doesn't stay up: no endless loop
    });
  }
  Object.defineProperty(self, 'alibiTie', { value: tie });
  // The browser cuts the line of a page it freezes or keeps in the back/forward cache, and doesn't say
  // so when the page comes back. Pages can fake these events.
  const back = (e) => {
    if (!e.isTrusted || (e.type === 'pageshow' && !e.persisted)) return;
    try { port?.disconnect(); } catch { /* cut already */ }
    port = null;
    tie();
  };
  addEventListener('pageshow', back);
  document.addEventListener('resume', back);
  tie();
})();
