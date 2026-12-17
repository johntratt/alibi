/**
 * Alibi — ISOLATED-world bridge (FALLBACK MODE ONLY).
 *
 * Used when chrome.userScripts is unavailable ("Allow User Scripts" toggle is off).
 * chrome.storage is asynchronous, so early inline page scripts may run before the
 * MAIN-world core receives its config. The popup shows this as "weak mode".
 *
 * Only values made for this one site are sent (sitecfg.js runs in front of this file), because a
 * page can still listen inside its own frames. On top of that, the core picks a random event name and tells it to this script
 * while both run at document_start, before any page script exists. Only the first request counts,
 * and none is accepted once the page has started to load.
 *
 * In User Scripts mode (frames.js in front) it only serves the frames user scripts can't reach.
 */
(() => {
  const HELLO = 'alibi-bridge-hello';
  const PAIR = 'alibi-bridge-pair';
  let channel = null;

  // "Is this a private window?" Asked once by the core as it starts, never answered to the page.
  const PRIVATE = 'alibi-bridge-private';
  const inPrivate = !!(chrome.extension && chrome.extension.inIncognitoContext);
  const onPrivate = (e) => {
    document.removeEventListener(PRIVATE, onPrivate);
    if (inPrivate) e.preventDefault();
  };
  document.addEventListener(PRIVATE, onPrivate);
  // Its own watcher: it must be gone before the first page script, whatever happens to the pairing.
  const privateWatcher = new MutationObserver(() => {
    document.removeEventListener(PRIVATE, onPrivate);
    privateWatcher.disconnect();
  });
  privateWatcher.observe(document, { childList: true, subtree: true });

  const close = () => {
    document.removeEventListener(PAIR, onPair);
    watcher.disconnect();
  };
  const onPair = (e) => {
    if (channel || typeof e.detail !== 'string') return;
    channel = e.detail;
    e.preventDefault(); // tells the core it was heard
    close();
  };
  // Runs before the parser executes the first page script.
  const watcher = new MutationObserver(close);

  document.addEventListener(PAIR, onPair);
  watcher.observe(document, { childList: true, subtree: true });
  document.dispatchEvent(new CustomEvent(HELLO)); // in case the core ran first

  // The page's security policy, from its response headers: some forbid the way workers are wrapped.
  const policies = chrome.runtime.sendMessage({ type: 'csp' }).then((r) => (r && r.result) || [], () => []);

  chrome.storage.local.get('injectCfg').then(({ injectCfg }) => {
    if (injectCfg) {
      policies.then((list) => {
        if (!list.length) return;
        document.dispatchEvent(new CustomEvent(alibiSiteConfig(injectCfg, inPrivate).token, { detail: `csp|${list.join('\n')}` }));
      });
    }
    if (!injectCfg || !channel) return;
    if (self.alibiOpaqueOnly && (self.origin !== 'null' || /^https?:$/.test(location.protocol))) return;
    // Strings cross the world boundary; objects would arrive as null.
    document.dispatchEvent(new CustomEvent(channel, { detail: JSON.stringify(alibiSiteConfig(injectCfg, inPrivate)) }));
  });
})();
