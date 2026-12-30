/**
 * For the moment an update takes: the browser throws away the scripts Alibi registered, and the new version has
 * to register them again. A page that begins in between would show the real device. This file is the only one in
 * the manifest, so it runs from the new version's first moment on.
 *
 * ready.js is registered together with the others, whatever Alibi is set to. Where it is missing, the page is
 * stopped before its first script, and opened again once the scripts are back.
 * Not in frames: what a page sent into one can't be asked for again.
 */
(() => {
  if (self.top !== self || !/^https?:$/.test(location.protocol) || document.prerendering) return;
  const MARK = '2f81c4';
  let done = false;
  const look = () => {
    if (done) return;
    done = true;
    watcher.disconnect();
    if (Object.hasOwn(self, 'alibiReady') || letGo()) return; // in this order: a page could tell from its storage that somebody looked
    lock();
    self.stop();
    // Asked until there is an answer: while the browser puts the new version in, a question can get lost.
    const page = crypto.getRandomValues(new Uint32Array(2)).join();
    const ask = () => {
      if (opened) return;
      if (!chrome.runtime?.id) { // the version this file is from is gone: the next one looks after the page
        again(true);
        return;
      }
      chrome.runtime.sendMessage({ type: 'gap', page }).then((r) => { if (r) again(!!r.result); }, () => {});
      setTimeout(ask, 500);
    };
    // The background says so by itself as well.
    Object.defineProperty(self, 'alibiBack', { value: () => again(true) });
    ask();
    setTimeout(again, 20_000, false); // no answer at all: not blank for ever
  };
  /**
   * Did this file load the page again because the scripts don't come back? Then never a second time: the page is as
   * it was before this file existed. The mark is gone before the page's first script.
   */
  function letGo() {
    if (performance.getEntriesByType('navigation')[0]?.type !== 'reload') return false;
    try {
      const mark = sessionStorage.getItem(MARK) !== null;
      sessionStorage.removeItem(MARK);
      return mark;
    } catch {
      return true; // no storage here, so it can't be told
    }
  }
  /** stop() alone lets the script the browser is about to run through. */
  function lock() {
    if (!(document.documentElement instanceof HTMLHtmlElement)) { // a picture as a page, for one: a script that isn't in the document doesn't run
      document.documentElement?.remove();
      return;
    }
    const head = document.head || document.documentElement.insertBefore(document.createElement('head'), document.documentElement.firstChild);
    for (const [k, v, content] of [['http-equiv', 'Content-Security-Policy', "default-src 'none'"], ['name', 'referrer', 'no-referrer']]) {
      const meta = document.createElement('meta');
      meta.setAttribute(k, v);
      meta.content = content;
      head.prepend(meta);
    }
  }
  /**
   * Opened, not reloaded: a reload sends a form again, and that can be a payment. After a form, the page shows
   * what its address gives without one.
   */
  let opened = false;
  function again(ready) {
    if (opened) return;
    opened = true;
    const { href } = location;
    if (!ready) { // the scripts don't come back: `look` lets a reloaded page run
      history.replaceState(history.state, '', href); // makes it a page without a form: a reload from here sends one again and doesn't ask
      try { sessionStorage.setItem(MARK, ''); } catch { /* see letGo */ }
      location.reload();
      return;
    }
    // with a # in it, the browser would only scroll: seem to be elsewhere first. (`/?#x` has no `search` either, but isn't `/`.)
    if (href.includes('#')) history.replaceState(null, '', href.split('#', 1)[0] === `${location.origin}/` ? '/?' : '/');
    location.replace(href);
  }
  // the page's first script can't be before the first thing inside <html>
  const watcher = new MutationObserver(look);
  watcher.observe(document, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', look, { once: true });
})();
