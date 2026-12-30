// How the core starts: with its config, or waiting for one.
function boot() {
  const G = globalThis; // a worklet has no `self`
  const start = (raw, link) => {
    const cfg = bare(raw);
    // the test pages pass a plain config
    if (cfg.site === undefined) cfg.site = G.location.hostname;
    if (cfg.seed === undefined) cfg.seed = hashStr(cfg.site);
    if (typeof cfg.seed === 'number') cfg.seed = [cfg.seed, 0];
    const c = ObjCreate(null);
    c.link = link;
    if (typeof document === 'undefined') c.workerUrl = cfg.workerUrl;
    return alibiCore(cfg, G, c);
  };
  /** Ask bridge.js for the private line. If it's already running, its answer is there at once. */
  const connect = () => {
    const link = ObjCreate(null);
    link.line = null;
    link.kin = null;
    link.owner = null;
    link.isPrivate = false;
    link.device = false;
    link.clock = false;
    link.blank = false;
    link.place = false;
    link.held = false; // sites are blocked right now
    link.off = false; // Alibi is turned off for the site in the address bar
    if (typeof document === 'undefined' || !FE) return link;
    const on = (e) => {
      const node = relatedOf(e);
      if (!node) return; // our own question
      evStopNow(e);
      link.line = node;
      docAdd(node, 'kin', (x) => { link.kin = relatedOf(x); });
      docAdd(node, 'owner', (x) => { link.owner = relatedOf(x); });
      docAdd(node, 'private', () => { link.isPrivate = true; });
      docAdd(node, 'device', () => { link.device = true; });
      docAdd(node, 'clock', () => { link.clock = true; });
      docAdd(node, 'blank', () => { link.blank = true; });
      docAdd(node, 'place', () => { link.place = true; });
      docAdd(node, 'held', () => { link.held = true; });
      docAdd(node, 'off', () => { link.off = true; });
    };
    docAdd(document, 'load', on);
    docDispatch(document, new FE('load')); // no related node: that's the question
    docRemove(document, 'load', on);
    return link;
  };
  const off = BOOT_CFG === 'off'; // nothing is covered here: bridge.js only hears why
  if (off || typeof BOOT_CFG === 'function') {
    const begin = (link) => {
      if (!off) return start(BOOT_CFG(link.isPrivate), link);
      if (link.line) docDispatch(link.line, new FE('off'));
    };
    const link = connect();
    if (link.line || !FE || document.documentElement?.firstChild) return begin(link);
    // Now and then the browser runs this script before bridge.js. Without the line Alibi couldn't follow
    // the VPN here, nor know that this is a private window. So wait for it, but no longer than until the
    // first thing inside <html>, which comes before the page's first script.
    let begun = false;
    let watcher = null;
    const go = () => {
      if (begun) return;
      begun = true;
      docRemove(document, 'load', onReady);
      watcher.disconnect();
      begin(connect());
    };
    const onReady = (e) => {
      if (relatedOf(e) !== document) return;
      evStopNow(e);
      go();
    };
    docAdd(document, 'load', onReady);
    watcher = new G.MutationObserver(go);
    watcher.observe(document, { __proto__: null, childList: true, subtree: true });
    return;
  }
  if (BOOT_CFG) {
    start(BOOT_CFG, typeof document === 'undefined' ? null : connect());
    return;
  }
  // Started by the browser in every frame, but only meant for those user scripts can't reach.
  const web = /^https?:$/.test(G.location?.protocol);
  const opaque = G.origin === 'null';
  if (typeof document === 'undefined' || (!opaque && (web || G.location.href.slice(0, 11) === 'about:blank'))) return;
  const link = connect();
  if (link.line) wait(link);
  else { // bridge.js is late
    const onReady = (e) => {
      if (relatedOf(e) !== document) return;
      const late = connect();
      if (!late.line) return;
      docRemove(document, 'load', onReady);
      if (!web) evStopNow(e); // the user script may be waiting for the same: see lendLine
      wait(late);
    };
    docAdd(document, 'load', onReady);
  }
  function wait(link) {
    if (link.off) return;
    let started = false;
    let waiting = null; // the stand-ins
    let law = null; // the page's security policy, told before the values
    /**
     * A sandboxed frame with an address of the web: the browser runs the user script there too, and either can be first. The
     * user script covers the frame before the page's first script, so it gets the line. Alone, it would never hear of a drop.
     */
    const lendLine = (e) => {
      if (relatedOf(e)) return;
      evStopNow(e);
      close();
      started = true;
      docDispatch(document, new FE('load', { __proto__: null, relatedTarget: link.line }));
      if (link.kin) docDispatch(link.line, new FE('kin', { __proto__: null, relatedTarget: link.kin }));
      if (link.owner) docDispatch(link.line, new FE('owner', { __proto__: null, relatedTarget: link.owner }));
      if (link.isPrivate) docDispatch(link.line, new CE('private'));
      if (link.held) docDispatch(link.line, new CE('held'));
    };
    const watcher = web && new G.MutationObserver(() => close()); // the page's first script is next
    const close = () => {
      docRemove(document, 'load', lendLine);
      watcher.disconnect();
    };
    if (web && !document.documentElement?.firstChild) {
      docAdd(document, 'load', lendLine);
      watcher.observe(document, { __proto__: null, childList: true, subtree: true });
    }
    docAdd(link.line, 'ask', (e) => {
      const d = getDetail(e);
      if (!started && strSlice(d, 0, 5) === 'hold|') { // the VPN dropped or came back while this waits
        link.held = strSlice(d, 5) === 'true';
        if (waiting) hold(waiting.api, link.held);
        return;
      }
      if (!started && strSlice(d, 0, 4) === 'csp|') { // it is said only once, and workers wait for it
        if (waiting) policyIs(waiting.api.law, JSONparse(strSlice(d, 4)));
        else law = d;
        return;
      }
      if (started || strSlice(d, 0, 7) !== 'config|') return;
      started = true;
      evStopNow(e); // this question is answered; the core listens from now on
      const raw = JSONparse(strSlice(d, 7));
      if (waiting) settle(waiting.api, G, waiting.log, bare(raw), link);
      else if (raw) {
        start(raw, link);
        if (law) docDispatch(link.line, new CE('ask', { __proto__: null, detail: law }));
      }
    });
    // A frame of the same site has its values from the page above by the time this returns.
    docDispatch(link.line, new CE('want'));
    // Not so a window without an opener on a blob: address, like a link to a page the site made: nobody is above it.
    if (started || web || (!link.device && !link.clock && !link.blank && !link.place)) return;
    const c = ObjCreate(null);
    c.log = newLog(G);
    const api = alibiCore(standIn(G, link), G, c);
    if (api) waiting = { __proto__: null, api, log: c.log };
  }
}
