/**
 * Alibi — ISOLATED-world bridge: the only way to talk to the core in a page.
 *
 * Events on a document can be heard by the page. So the two talk over `line`, a text node that is in
 * no document: whoever wasn't given the object can't reach it, whatever names or values they know.
 * The core gets it while both start, before the page's first script, in one event that the browser
 * delivers at once. Every page load has its own.
 *
 * Frames of one site share a family, so each knows what the others already patched. `kin` is a
 * second node for that. It also reaches what they share: which windows are covered and which canvases have the pattern.
 *
 * A page can get into its own same-origin frame before any extension script and take that frame's
 * line. It then controls the Alibi of that one frame, never of the page above it.
 */
(() => {
  if (Object.hasOwn(self, 'alibi')) return;
  const line = document.createTextNode('');
  const kin = document.createTextNode('');
  const inPrivate = !!(chrome.extension && chrome.extension.inIncognitoContext);

  /**
   * Alibi in another window of this site. Own properties only: a page can make `window.alibi` mean
   * one of its elements, even in this world.
   */
  const alibiOf = (w) => {
    try {
      return w && w !== self && Object.hasOwn(w, 'alibi') ? w.alibi : null;
    } catch {
      return null; // another site
    }
  };
  function findOwner() {
    const seen = new Set();
    const look = (w) => {
      if (!w || seen.has(w)) return null;
      seen.add(w);
      const a = alibiOf(w);
      if (a) return a;
      for (let i = 0; i < w.length; i++) {
        const b = look(w[i]);
        if (b) return b;
      }
      return null;
    };
    for (let w = self; w !== w.parent;) {
      w = w.parent;
      const a = alibiOf(w);
      if (a) return a;
    }
    return alibiOf(self.opener) || look(self.top);
  }
  const owner = findOwner();

  /** Ask the core. The answer is there at once; undefined when no core is listening. */
  function raw(question, data) {
    let out;
    const on = (e) => { if (typeof e.detail === 'string') out = JSON.parse(e.detail); };
    line.addEventListener('answer', on, { once: true });
    line.dispatchEvent(new CustomEvent('ask', { detail: `${question}|${data === undefined ? '' : JSON.stringify(data)}` }));
    line.removeEventListener('answer', on);
    return out;
  }
  /**
   * 'covers': is the window inside this frame element, or of the bridge with this line, patched by our core? 'adopt': patch it.
   * Without a core here, ask the page this window belongs to.
   */
  function about(question, node) {
    let yes = false;
    const on = () => { yes = true; };
    line.addEventListener('covered', on, { once: true });
    line.dispatchEvent(new FocusEvent(question, { relatedTarget: node }));
    line.removeEventListener('covered', on);
    return yes || !!(owner && owner.about(question, node));
  }
  /** Not with a timer: the browser slows those down in tabs nobody sees. */
  function stopSoon() {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); self.stop(); };
    port2.postMessage(0);
  }
  // For an empty window. The page it belongs to can go away; what it covered stays covered.
  let covered = false;
  let off = false; // Alibi is turned off for the site in the address bar: the core says so and does nothing
  line.addEventListener('off', () => { off = true; });
  let live = false; // it has connections or workers, see `live` in core/api.js
  const alibi = Object.freeze({
    kin,
    about,
    ask(question, data) {
      if (question === 'off') return off || (blank && !!owner && owner.ask('off'));
      const out = raw(question, data);
      if (question === 'drop') stopSoon(); // downloads and streams that are still running; after answering
      if (out !== undefined) return out;
      // No core of its own: an empty frame, or one the page above patched first.
      if (!owner) return null;
      if (question === 'config') return owner.ask(question); // for a frame inside this one
      if (question === 'state' && self.parent === self) return { ok: covered || owner.about('covers', line), by: 'opener', deaf: live && !owner.about('covers', line) ? 1 : 0 };
      if (question === 'state') {
        const by = self.frameElement && alibiOf(self.parent);
        return by && by.about('covers', self.frameElement) ? { ok: true, by: 'parent' } : owner.ask('state') ? { ok: false } : null;
      }
      if (self.parent === self) return owner.ask(question, data); // a window the opener patched
      return question === 'move' ? alibi.ask('state').ok : null; // the page above answers for both
    },
  });
  Object.defineProperty(self, 'alibi', { value: alibi });

  // ---------------- hand over ----------------
  const opaque = self.origin === 'null';
  const blank = location.href.startsWith('about:blank') && !opaque;
  const web = /^https?:$/.test(location.protocol);
  // An empty window gets no core of its own, and the page it belongs to could ask in its place. That
  // page's core covers it. Mostly it has already; not when the window was sent to an empty page again.
  if (blank) {
    line.addEventListener('live', () => { live = true; });
    if (owner) covered = owner.about('adopt', line);
    return;
  }
  const onHello = (e) => {
    if (e.relatedTarget) return; // ours, below
    e.stopImmediatePropagation();
    close();
    const give = (type, node) => line.dispatchEvent(new FocusEvent(type, { relatedTarget: node }));
    document.dispatchEvent(new FocusEvent('load', { relatedTarget: line }));
    give('kin', kin);
    if (owner) give('owner', owner.kin);
    if (!web && owner && owner.ask('off')) line.dispatchEvent(new Event('off')); // a frame or window of a page without Alibi
    if (inPrivate) line.dispatchEvent(new Event('private'));
    // what has to be hidden from the first script on (the files in veil/)
    if (Object.hasOwn(self, 'alibiVeilDevice')) line.dispatchEvent(new Event('device'));
    if (Object.hasOwn(self, 'alibiVeilClock')) line.dispatchEvent(new Event('clock'));
    if (Object.hasOwn(self, 'alibiVeilBlank')) line.dispatchEvent(new Event('blank'));
    if (Object.hasOwn(self, 'alibiVeilPlace')) line.dispatchEvent(new Event('place'));
    if (Object.hasOwn(self, 'alibiVeilHeld')) line.dispatchEvent(new Event('held'));
  };
  const watcher = new MutationObserver(() => close()); // the page's first script is next
  const close = () => {
    document.removeEventListener('load', onHello);
    watcher.disconnect();
  };
  // Events called "load" stay on the document; any other name would pass the window too.
  document.addEventListener('load', onHello);
  watcher.observe(document, { childList: true, subtree: true });
  // A core that started first is waiting for this, and says hello again.
  document.dispatchEvent(new FocusEvent('load', { relatedTarget: document }));

  // ---------------- what only the background knows ----------------
  const message = (type) => chrome.runtime.sendMessage({ type }).then((r) => (r && r.result) || null, () => null);
  // The page's security policy, from its response headers: some forbid the way workers are wrapped.
  // And whether sites are blocked, in case that changed while this page began.
  message('begin').then((r) => {
    alibi.ask('csp', r ? r.csp.join('\n') : ''); // also when there is none: workers started before this wait for it
    if (!r) return;
    if (r.held !== Object.hasOwn(self, 'alibiVeilHeld')) alibi.ask('hold', r.held);
  });
  // User scripts can't reach sandboxed, data:, blob: and srcdoc frames. The core there asks for its
  // config. A frame of the same site gets the page's, at once. For the others the background works out
  // this site's values, and nothing else comes near the frame; until then the core uses stand-ins.
  if (!opaque && web) return;
  const fromAfar = () => chrome.runtime.sendMessage({ type: 'frameConfig' }).then((r) => { if (r && r.ok) raw('config', r.result); }, () => {});
  if (opaque) fromAfar();
  else {
    line.addEventListener('want', () => {
      let cfg = null;
      try { cfg = owner && owner.ask('config'); } catch { /* gone */ }
      if (cfg) raw('config', cfg);
      else fromAfar();
    }, { once: true });
  }
})();
