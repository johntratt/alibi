// The link between the extension and the core, and between the cores of one site.
/**
 * What these policies (one per line or comma) refuse, added to what `was` refuses already:
 *   worker  a worker from a blob: URL
 *   load    such a worker loading another blob: script
 *   self    it loading a script of the site itself
 *   types   it loading any script by a plain address (Trusted Types)
 *   names   a Trusted Types policy of ours in there: only the names the site lists are allowed
 */
function cspLimits(text, was) {
  const out = { __proto__: null, worker: was.worker, load: was.load, self: was.self, types: was.types, names: was.names };
  const policy = /[^,\n]+/g;
  for (let p = reExec(policy, text); p; p = reExec(policy, text)) {
    /** The sources of the first of these directives that the policy has, or null. */
    const sources = (names) => {
      for (let i = 0; i < names.length; i++) {
        const m = reExec(new RegExp_('(?:^|;)\\s*' + names[i] + '(?:\\s+([^;]*))?(?:;|$)', 'i'), p[0]);
        if (m) return { __proto__: null, name: names[i], list: m[1] || '' };
      }
      return null;
    };
    const has = (d, re) => !d || !!reExec(re, d.list);
    const worker = sources(['worker-src', 'child-src', 'script-src', 'default-src']);
    const script = sources(['script-src-elem', 'script-src', 'default-src']);
    const blob = /(?:^|\s)blob:(?:\s|$)/i;
    const dynamic = /'strict-dynamic'/i;
    if (!has(worker, blob) && !(worker.name === 'script-src' && has(worker, dynamic))) out.worker = true;
    if (!has(script, blob) && !has(script, dynamic)) out.load = true;
    if (!has(script, /'self'/i) && !has(script, dynamic)) out.self = true;
    if (reExec(/(?:^|;)\s*require-trusted-types-for\s[^;]*'script'/i, p[0])) out.types = true;
    const names = sources(['trusted-types']);
    if (names && !reExec(/(?:^|\s)\*(?:\s|$)/, names.list)) out.names = true;
  }
  return out;
}

// ---------------- stand-ins ----------------
// Frames that are cut off from the page (sandboxed, data:) get their values a moment after their
// first script. Until then they show a plain device that says nothing about the real one.
const newLog = () => ({ __proto__: null, changes: [], hooks: [] });
function standIn(G, { device, clock, blank, held }) {
  const ua = G.navigator.userAgent;
  const gpu = ObjCreate(null);
  const intel = 'ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) Direct3D11 vs_5_0 ps_5_0, D3D11)';
  gpu.vendor = strIndexOf(ua, 'Mac') !== -1 ? 'Google Inc. (Apple)' : 'Google Inc. (Intel)';
  gpu.renderer = strIndexOf(ua, 'Mac') !== -1 ? 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)'
    : strIndexOf(ua, 'Linux') !== -1 ? 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL 4.6)' : intel;
  return {
    __proto__: null,
    site: '', // not known here
    seed: rApply(getRandomValues, cryptoObj, [new Uint32Array(2)]),
    blank,
    modules: { __proto__: null, navigator: device, canvas: device || blank, webgl: device, audio: device, timezone: clock, webrtc: true, workers: true, sharedWorkers: true, detect: true },
    nav: { __proto__: null, hardwareConcurrency: 8, deviceMemory: 8 },
    gpu,
    timezone: clock ? 'UTC' : null,
    tzChecked: true,
    webrtc: { __proto__: null, mode: 'filter', exitIp: 'none' },
    closeOnDrop: true,
    held,
  };
}
/** The page's policy is known now: workers it started before go on, or start again in a way it allows. */
function policyKnown(api) {
  api.told = true;
  const waiting = api.whenTold;
  api.whenTold = [];
  for (let i = 0; i < waiting.length; i++) {
    try {
      waiting[i]();
    } catch (_) { /* the frame is gone */ }
  }
}
/** Sites are blocked, or no longer: calls and other requests no rule sees wait or go on. */
function hold(api, on) {
  api.held = on;
  for (let i = 0; i < api.sockets.length; i++) api.sockets[i].hold(on);
  if (typeof document !== 'undefined') api.holdWorkers();
}
/** The real values are here (null: Alibi is off here). Every hook gets them, also those a page kept. */
function settle(was, G, log, cfg, link) {
  const realms = was.realms;
  was.realms = [];
  arrPush(realms, { __proto__: null, G, log });
  let api = null;
  for (let r = realms.length - 1; r >= 0; r--) { // the frame itself first, then those inside it
    const { changes, hooks } = realms[r].log;
    const kept = []; // what the page put over ours stays
    try {
      for (let i = changes.length - 1; i >= 0; i--) {
        const c = changes[i];
        const now = rGOPD(c.target, c.key);
        if (now && (now.value !== c.after.value || now.get !== c.after.get || now.set !== c.after.set)) arrPush(kept, { __proto__: null, target: c.target, key: c.key, now });
        if (c.before) rDefine(c.target, c.key, c.before);
      }
      for (let i = 0; i < hooks.length; i++) hooks[i].set(null);
      if (cfg) {
        const c = ObjCreate(null);
        c.redo = realms[r].log;
        if (api) c.api = api;
        else {
          c.link = link;
          c.family = was.family;
        }
        api = alibiCore(cfg, realms[r].G, c) || api;
      }
      for (let i = kept.length - 1; i >= 0; i--) rDefine(kept[i].target, kept[i].key, kept[i].now);
    } catch (_) { /* the frame is gone */ }
  }
  if (!cfg) was.off = true; // frames made later stay as they are
  if (!api) return;
  was.next = { __proto__: null, api, cfg };
  // what was started meanwhile: close it with the rest, and let it follow the VPN
  api.sockets = was.sockets;
  api.dropName = was.dropName;
  api.workers = was.workers;
  api.plain += was.plain;
  api.csp = was.csp;
  api.told = was.told;
  api.whenTold = was.whenTold;
  api.deaf += was.deaf;
  api.worklets += was.worklets;
  hold(api, api.held);
  if (api.workers && cfg.timezone) api.tellWorkers({ __proto__: null, timezone: cfg.timezone, exitIp: cfg.webrtc && cfg.webrtc.exitIp });
}

function makeApi(cfg, link, known) {
  let family = known || null;
  if (!family && link && link.owner) { // another Alibi of this site is here already
    const box = ObjCreate(null);
    box.family = null;
    docDispatch(link.owner, new CE('join', { __proto__: null, detail: box }));
    family = box.family;
  }
  if (!family) family = makeFamily();
  const registry = new WeakMap();
  family.registries.add(registry);
  const api = {
    __proto__: null,
    family,
    registry,
    // Fingerprinting-detector counters (module 14), shared by this instance's realms.
    counters: ObjCreate(null),
    noted: 0, // characters kept in them
    // Why something couldn't be covered (read by the site check).
    diag: ObjCreate(null),
    // what the page's policy refuses (told by bridge.js, or by the page that made this worker)
    csp: cfg.csp || { __proto__: null, worker: false, load: false, self: false, types: false, names: false },
    told: typeof document === 'undefined', // bridge.js has said so. The page's first scripts can be faster.
    whenTold: [], // what waits for it, see `waitForPolicy` in core/workers.js
    workers: 0, // started so far: they keep their clock, so the page must too
    plain: 0, // workers that had to start without Alibi: they see the real device
    dead: 0, // workers the browser refused to start with Alibi in them
    /**
     * This window opened a connection or started a worker. bridge.js in an empty window has to know: when
     * the page it belongs to is gone, nobody can close them, and at a drop only a reload helps.
     */
    live(G) {
      wsAdd(family.live, G);
      const tellLive = wmGet(family.lines, G);
      if (tellLive) tellLive();
    },
    patch: null, // covers a window, see frames.js
    realms: [], // frames inside a frame that still waits for its values
    next: null, // what took over from the stand-ins
    tellWorkers,
    holdWorkers,
    // What changes timezone and language in place, see 'move'. It goes with its realm: `follow` has it per
    // realm (its Function.prototype), `movers` only knows which realms there are.
    follow: new WeakMap(),
    movers: weakList(),
    paused: false, // the counter ignores Alibi's own site check
    sockets: [], // open WebSockets, see closeOnDrop
    stopLoads: null, // in a worker: end what it is still loading
    dropName: cfg.dropName || (getRandomValues ? randomName() : ''),
    dropChannel: null,
    held: !!cfg.held || !!(link && link.held), // sites are blocked: new calls must not contact anybody
    lateHosts: [], // what workers closed: they answer a moment later
    worklets: 0, // sound worklets keep their clock too, and have no channel at all
    deaf: 0, // data: workers: no channel reaches them, so the page can't move without them
    loose: 0, // workers started while their shield is off: they can't be told about a VPN drop
    can: ObjCreate(null), // what 'move' is able to change here
    /** In a worker: do what the page passes on (close connections, follow the VPN's clock). */
    hear() {
      if (api.dropChannel || !BC || !api.dropName) return;
      api.dropChannel = new BC(api.dropName);
      rApply(bcOn, api.dropChannel, [(e) => {
        const d = rApply(msgData, e, []);
        if (d === 'drop') {
          rApply(bcPost, api.dropChannel, [JSONstringify(closeSockets())]);
          if (api.stopLoads) api.stopLoads();
          // started workers itself that nobody can tell: the page has to know
          if (api.plain + api.deaf + api.loose) rApply(bcPost, api.dropChannel, ['unreached']);
        }
        else if (d === 'hold' || d === 'go') hold(api, d === 'hold');
        else if (d === 'held') { // said again, for a worker that was just starting and missed it
          if (!api.held) closeSockets();
          hold(api, true);
        } else if (typeof d === 'string' && strSlice(d, 0, 1) === 'm') move(JSONparse(strSlice(d, 1)));
      }]);
    },
    /** Answer the extension over the line it handed us, and other frames of this site over `kin`. */
    serve(link, G) {
      if (link.kin) {
        docAdd(link.kin, 'join', (e) => {
          const box = getDetail(e);
          if (box !== null && typeof box === 'object') box.family = family;
        });
      }
      if (!link.line) return;
      docAdd(link.line, 'ask', (e) => {
        const d = getDetail(e);
        const i = strIndexOf(d, '|');
        const ask = strSlice(d, 0, i);
        const data = i + 1 < d.length ? JSONparse(strSlice(d, i + 1)) : null;
        docDispatch(link.line, new CE('answer', { __proto__: null, detail: JSONstringify(answer(ask, data, G)) }));
      });
      const inside = rGOPD(G.HTMLIFrameElement.prototype, 'contentWindow').get;
      const viewOf = rGOPD(G.Document.prototype, 'defaultView').get;
      const docOf = rGOPD(G.Node.prototype, 'ownerDocument').get;
      const windowOf = (node) => { // a frame element, or the line of an empty window
        try {
          return rApply(inside, node, []);
        } catch (_) {
          return rApply(viewOf, rApply(docOf, node, []), []);
        }
      };
      const tell = (e, first) => {
        try {
          const w = windowOf(relatedOf(e));
          if (w && first) first(w);
          if (w && wsHas(family.patched, w.Function.prototype)) docDispatch(link.line, new CE('covered'));
        } catch (_) { /* another kind of frame */ }
      };
      docAdd(link.line, 'covers', (e) => tell(e, null));
      // An empty window or frame that began a new document: nothing in this page told us, bridge.js there did.
      docAdd(link.line, 'adopt', (e) => tell(e, (w) => {
        api.patch(w);
        const line = relatedOf(e);
        const tellLive = () => docDispatch(line, new CE('live')); // not the line itself: the family isn't out of a page's reach
        wmSet(family.lines, w, tellLive);
        if (wsHas(family.live, w)) tellLive();
      }));
    },
  };
  function answer(ask, data, G) {
    switch (ask) {
      case 'state': return bare({ __proto__: null, ok: true, by: 'own', site: cfg.site, plain: api.plain, dead: api.dead, deaf: api.deaf + api.loose });
      case 'move': return move(data);
      case 'config': { // for a frame of this page that has no values of its own yet
        const own = ObjCreate(null);
        for (const k in cfg) own[k] = cfg[k];
        own.held = api.held;
        own.csp = api.csp; // it has this page's policy
        return own;
      }
      case 'csp':
        api.csp = cspLimits(data, api.csp);
        policyKnown(api);
        return true;
      case 'pause': case 'resume':
        api.paused = ask === 'pause';
        return true;
      case 'hold':
        hold(api, !!data);
        return true;
      case 'drop': return dropAll();
      case 'dropped': return droppedLate();
      case 'counters': return api.counters;
      case 'diag': return diag(G);
      default: return null;
    }
  }
  function closeSockets() {
    const hosts = [];
    for (let i = 0; i < api.sockets.length; i++) {
      if (api.sockets[i].open()) arrPush(hosts, api.sockets[i].close());
    }
    api.sockets = [];
    return bare(hosts);
  }
  function dropAll() {
    if (api.workers && BC && api.dropName) {
      const ch = api.dropChannel || (api.dropChannel = new BC(api.dropName));
      rApply(bcOn, ch, [(e) => {
        const d = rApply(msgData, e, []);
        if (d === 'unreached') api.loose++;
        if (typeof d !== 'string' || strSlice(d, 0, 1) !== '[') return;
        const list = JSONparse(d);
        for (let i = 0; i < list.length; i++) arrPush(api.lateHosts, list[i]);
      }]);
      rApply(bcPost, ch, ['drop']);
    }
    return closeSockets();
  }
  function droppedLate() {
    const hosts = bare(api.lateHosts);
    api.lateHosts = [];
    if (api.dropChannel) rApply(bcClose, api.dropChannel, []);
    api.dropChannel = null;
    return hosts;
  }
  /** Follow the VPN without a reload. True when this page now says exactly what a reloaded one would. */
  function move(to) {
    let ok = !api.deaf && !api.worklets;
    api.movers.find((realm) => {
      const own = wmGet(api.follow, realm);
      for (let i = 0; i < own.length; i++) {
        try {
          own[i](to);
        } catch (_) {
          ok = false; // a zone this browser doesn't know: keep the old one
        }
      }
    });
    const can = api.can;
    if (!can.timezone && to.timezone !== can.nativeZone) ok = false;
    if (!can.locale !== !to.locale || !can.languages !== !to.languages) ok = false;
    const g = to.geo || ObjCreate(null);
    const was = cfg.geo || ObjCreate(null);
    if ((g.mode || 'real') !== (was.mode || 'real') || (g.mode === 'vpn' && can.spot === false)) ok = false;
    // frames and workers the page makes from now on start in the new place
    if (can.timezone && to.timezone) cfg.timezone = to.timezone;
    if (can.locale && to.locale) cfg.locale = to.locale;
    if (can.languages && to.languages) cfg.nav.languages = to.languages;
    if (cfg.webrtc) cfg.webrtc.exitIp = to.exitIp;
    if (g.mode === was.mode) cfg.geo = g;
    if (api.workers) tellWorkers(to);
    return ok;
  }
  /** No blocking rule sees the WebSockets of a shared worker: it has to refuse them itself. */
  function holdWorkers() {
    if (!api.workers || !BC || !api.dropName) return;
    const ch = new BC(api.dropName);
    rApply(bcPost, ch, [api.held ? 'hold' : 'go']);
    const again = () => rApply(bcPost, ch, [api.held ? 'held' : 'go']);
    for (const ms of each([50, 200, 500, 1500])) later(again, ms);
    later(() => rApply(bcClose, ch, []), 3000);
  }
  function tellWorkers(to) {
    if (BC && api.dropName) {
      const ch = new BC(api.dropName);
      const tell = () => rApply(bcPost, ch, ['m' + JSONstringify(to)]);
      tell();
      later(tell, 500); // a worker that was just starting
      later(() => {
        tell();
        rApply(bcClose, ch, []);
      }, 3000);
    }
  }
  /** Why workers might not be covered (shown by the site check). */
  function diag(G) {
    const W = G.Worker;
    const out = ObjCreate(null);
    out.alibi = true;
    out.workerHooked = false;
    if (family.registries.find((texts) => wmHas(texts, W) || undefined)) out.workerHooked = true;
    out.workerSrc = null;
    try {
      if (!out.workerHooked) out.workerSrc = strSlice(rApply(OUR_TOSTRING, W, []), 0, 100);
    } catch (_) { /* not a function */ }
    out.workerFallback = api.diag.worker || null;
    out.swBlocked = api.diag.swBlocked || 0;
    out.swRemoved = api.diag.swRemoved || 0;
    return out;
  }
  return api;
}
