// Workers — bootstrap blob carrying this core + config
function coverWorkers(K) {
  const { cfg, G, ctx, api, reader, ErrorC, M, isWorker, site, change, hookMethod, hookAccessor, spoofGetter, hookCtor, then, FP } = K;
  const BlobC = G.Blob;
  const { blobs, wrapped } = api.family;
  const noHash = (url) => {
    const hash = strIndexOf(url, '#');
    return hash === -1 ? url : strSlice(url, 0, hash);
  };
  // errors of the browser's functions in here are this window's
  const kinds = stackErrors(G);
  const full = (e) => outOfStack(e) || outOfStack(e, kinds);
  const createURL = G.URL && G.URL.createObjectURL;
  const revokeURL = G.URL && G.URL.revokeObjectURL;
  const URLC = G.URL;
  const sto = G.setTimeout;
  const XHR = G.XMLHttpRequest;
  const xOpen = XHR && XHR.prototype.open;
  const xSend = XHR && XHR.prototype.send;
  const xText = XHR && rGOPD(XHR.prototype, 'responseText').get;
  // Source of the WHOLE boot IIFE (helpers included), read with the captured native toString.
  const bootSrc = rApply(OUR_TOSTRING, alibiBoot, []);
  const docQueryAll = G.Document && G.Document.prototype.querySelectorAll;
  const getAttr = G.Element && G.Element.prototype.getAttribute;
  const ErrorEventP = G.ErrorEvent && G.ErrorEvent.prototype;
  const evFile = ErrorEventP && rGOPD(ErrorEventP, 'filename').get;
  const evLine = ErrorEventP && rGOPD(ErrorEventP, 'lineno').get;
  const evMessage = ErrorEventP && rGOPD(ErrorEventP, 'message').get;
  // What an address is relative to: in an empty frame that is the page around it, and a page can set a <base>.
  const baseOf = G.Node && rGOPD(G.Node.prototype, 'baseURI');
  const workerBase = () => ctx.workerUrl || (baseOf && G.document ? rApply(baseOf.get, G.document, []) : G.location && G.location.href);
  const home = G.origin; // now: a page can put something else there. An empty frame has its page's.
  // The parts of an address, read with the browser's own getters: a page can replace those.
  const part = ObjCreate(null);
  if (URLC) for (const k of each(['href', 'protocol', 'origin', 'host'])) part[k] = rGOPD(URLC.prototype, k).get;
  const urlPart = (k, u, base) => rApply(part[k], new URLC(u, base), []);
  const TSU = G.TrustedScriptURL && G.TrustedScriptURL.prototype.toString;
  /**
   * What the page gave as the address of a worker, read once: as text, and as what to give the browser.
   * An object can answer differently each time it's asked.
   */
  function readUrl(given) {
    if (TSU && given !== null && typeof given === 'object') {
      try {
        return { __proto__: null, text: rApply(TSU, given, []), pass: given }; // approved by the page's policy: only the object is
      } catch (_) { /* another object */ }
    }
    const text = '' + given;
    return { __proto__: null, text, pass: text };
  }
  /** The same for the options: `type` decides how the worker is wrapped. */
  function readOptions(given) {
    if (given === null || (typeof given !== 'object' && typeof given !== 'function')) return given;
    const type = given.type;
    return ObjCreate(given, { type: { __proto__: null, value: type === undefined ? type : '' + type, enumerable: true } });
  }
  const moduleType = (opts) => !!opts && typeof opts === 'object' && opts.type === 'module';

  function readBlobSync(url) {
    const x = new XHR();
    rApply(xOpen, x, ['GET', url, false]);
    rApply(xSend, x, []);
    return rApply(xText, x, []);
  }
  /** Like the browser: a % that starts no code stays, and any bytes will do. The rest of an address is plain ASCII. */
  function percentBytes(text) {
    const hex = (i) => {
      const c = strCharCodeAt(text, i);
      return c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
    };
    const out = new U8(text.length);
    let n = 0;
    for (let i = 0; i < text.length; i++) {
      const c = strCharCodeAt(text, i);
      if (c === 37 && i + 2 < text.length && hex(i + 1) >= 0 && hex(i + 2) >= 0) {
        out[n++] = hex(i + 1) * 16 + hex(i + 2);
        i += 2;
      } else out[n++] = c;
    }
    return u8Slice(out, 0, n);
  }
  function dataUrlText(url) {
    const hash = strIndexOf(url, '#');
    if (hash !== -1) url = strSlice(url, 0, hash);
    const comma = strIndexOf(url, ',');
    if (comma === -1) return null;
    let bytes = percentBytes(strSlice(url, comma + 1));
    if (reExec(/;\s*base64\s*$/i, strSlice(url, 0, comma))) {
      const bin = atob_(tdDecode(new TD(), bytes));
      bytes = new U8(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = strCharCodeAt(bin, i);
    }
    return tdDecode(new TD(), bytes);
  }
  /** A first line with #! is only allowed at the very start: as a comment it can be anywhere. */
  const noHashBang = (src) => (strSlice(src, 0, 2) === '#!' ? '//' + strSlice(src, 2) : src);
  function makeBlobUrl(src) {
    return rApply(createURL, URLC, [new BlobC(each([src]), { __proto__: null, type: 'text/javascript' })]);
  }
  /**
   * Does this script begin with "use strict"? Spaces and comments are skipped one by one: in a single
   * pattern, a script with 30 comments would take minutes.
   */
  function isStrict(src) {
    let at = strSlice(src, 0, 2) === '#!' ? (strIndexOf(src, '\n') + 1 || src.length) : 0;
    let newLine = false;
    const skip = () => {
      newLine = false;
      for (;;) {
        for (; at < src.length && reExec(/\s/, src[at]); at++) if (src[at] === '\n' || src[at] === '\r') newLine = true; // U+FEFF counts as a space
        const two = strSlice(src, at, at + 2);
        if (two !== '//' && two !== '/*') return true;
        const end = strIndexOf(src, two === '//' ? '\n' : '*/', at + 2);
        if (end === -1) return false;
        if (two === '/*' && strIndexOf(strSlice(src, at, end), '\n') !== -1) newLine = true;
        at = end + (two === '//' ? 0 : 2);
      }
    };
    while (skip()) {
      const m = reExec(/^(?:'[^'\\\r\n]*'|"[^"\\\r\n]*")/, strSlice(src, at, at + 200)); // other words can come before it
      if (!m) return false;
      const strict = strSlice(m[0], 1, -1) === 'use strict';
      at += m[0].length;
      skip();
      // a statement of its own: "use strict".length is none
      const next = strSlice(src, at, at + 12);
      if (next !== '' && next[0] !== ';' && next[0] !== '}' &&
        !(newLine && reExec(/^(?:[\w$'"@#{~\\]|!(?!=)|\+\+|--)/, next) && !reExec(/^(?:in|instanceof)(?![\w$])/, next))) return false;
      if (strict) return true;
      if (next[0] === ';') at++;
    }
    return false;
  }
  /** `limits`: what the page's security policy refuses inside a blob: worker (see cspLimits). */
  function wrapWorkerUrl(url, opts, keep, limits) {
    const abs = urlPart('href', url, workerBase());
    const isModule = moduleType(opts);
    const child = ObjCreate(null);
    for (const k in cfg) child[k] = cfg[k];
    child.site = site;
    child.workerUrl = abs;
    child.dropName = api.dropName;
    child.csp = limits; // a blob: worker has the policy of the page that made it
    const call = () => '(' + bootSrc + ')(' + JSONstringify(child) + ');\n';
    /** Our core as the first lines of the worker's own script. `src`, where it's known: "use strict" only counts at the very start. */
    const inFront = (src) => {
      const strict = src && isStrict(src) ? '"use strict";\n' : '';
      child.ownLines = strSplit(strict + call(), '\n').length - 1;
      return strict + call();
    };
    if (strSlice(abs, 0, 5) === 'data:') {
      // Own opaque origin: it can't import our blob, so put the core in front of its source.
      const src = dataUrlText(abs);
      api.deaf++;
      if (src === null) return null;
      const ours = 'data:text/javascript;charset=utf-8,' + encodeURI_(inFront(src) + noHashBang(src));
      wrapped.set(ours, child.ownLines, abs);
      return ours;
    }
    let bootUrl = null;
    const load = () => JSONstringify(bootUrl = makeBlobUrl(call() + '//# sourceURL=' + MARK + '.js'));
    let mainUrl;
    let lines = 0; // of ours, in front of the page's
    if (strSlice(abs, 0, 5) === 'blob:') {
      // Loading our core from the worker is a script load of its own, which the page's policy can
      // refuse (Trusted Types, script-src without blob:), and the worker dies. So it goes in front
      // of the worker's own code. A module runs its imports first, so there only where it must.
      // Page may revoke right after new Worker(): use the Blob it was made from if we saw it,
      // else read it back synchronously.
      const known = blobs.get(noHash(abs));
      const src = known ? '' : readBlobSync(abs);
      const head = isModule && !limits.load ? 'import ' + load() + ';\n' : inFront(src);
      lines = strSplit(head, '\n').length - 1;
      mainUrl = known
        ? rApply(createURL, URLC, [new BlobC(each([head, known]), { __proto__: null, type: 'text/javascript' })])
        : makeBlobUrl(head + noHashBang(src));
    } else {
      const own = JSONstringify(abs);
      mainUrl = makeBlobUrl(isModule
        ? 'import ' + load() + ';\nimport ' + own + ';'
        : limits.load ? inFront() + 'importScripts(' + own + ');' : loadBoth(load(), own));
    }
    if (lines) wrapped.set(mainUrl, lines, abs);
    if (!keep) rApply(sto, G, [() => {
      try {
        if (bootUrl) rApply(revokeURL, URLC, [bootUrl]);
        rApply(revokeURL, URLC, [mainUrl]);
      } catch (_) { /* ignore */ }
    }, 30000]);
    return mainUrl;
  }
  /**
   * Loads our core, then the worker's own file. Both failing look the same from the page, so a file the server
   * didn't give (the browser noted an answer from 400 on, or none) is thrown again from the second line, in the
   * browser's words: see watchStart. Nothing is caught: errors of the file itself keep their place.
   */
  function loadBoth(boot, own) {
    return '{let s=1;try{importScripts(' + boot + ',' + own + ');s=2}finally{if(s===1){try{s=performance.getEntriesByName(' + own + ')[0].responseStatus}catch(_){}if(s===0||s>399)\n' +
      'throw new DOMException("Failed to execute \'importScripts\' on \'WorkerGlobalScope\': The script at \'"+' + own + '+"\' failed to load.","NetworkError")}}}';
  }
  function sameOriginUrl(u) {
    try {
      const scheme = urlPart('protocol', u, workerBase());
      return scheme === 'data:' || scheme === 'blob:' || urlPart('origin', u, workerBase()) === home;
    } catch (e) {
      if (full(e)) throw e;
      return false;
    }
  }
  /**
   * What this page's security policy refuses. The browser only says so after the worker was made,
   * too late to start the page's own one instead.
   */
  function limitsHere() {
    const all = api.csp;
    if (isWorker) return all;
    const metas = rApply(docQueryAll, G.document, ['meta[http-equiv][content]']);
    let found = all;
    for (let i = 0; i < metas.length; i++) {
      if (reExec(/^\s*content-security-policy\s*$/i, rApply(getAttr, metas[i], ['http-equiv']))) {
        found = cspLimits(rApply(getAttr, metas[i], ['content']), found);
      }
    }
    return found;
  }
  /** Can this worker only start without Alibi? */
  function mustBePlain(url, opts, limits) {
    const abs = urlPart('href', url, workerBase());
    if (strSlice(abs, 0, 5) === 'data:') return false; // wrapped as data:, under the page's own permission
    if (limits.worker) return true;
    if (strSlice(abs, 0, 5) === 'blob:') return false;
    // a script from the site itself has to be loaded by the wrapper
    if (limits.types) return true;
    if (!limits.load) return false;
    return limits.self || moduleType(opts);
  }
  /**
   * A wrapper the browser refused after all leaves a dead worker. Say so instead of "protected". A module that
   * doesn't start says nothing about why: it may be its own file.
   */
  function watchStart(w, isModule) {
    let alive = false;
    const on = (e) => {
      if (alive) return;
      alive = true;
      const ours = isModule ? !evFile || !(e instanceof G.ErrorEvent) : evFile && e instanceof G.ErrorEvent &&
        strSlice(rApply(evFile, e, []), 0, 5) === 'blob:' && rApply(evLine, e, []) === 1 && reExec(/importScripts/, rApply(evMessage, e, []));
      if (ours) {
        api.dead++;
        api.diag.worker = 'the browser refused to load Alibi into it';
      }
    };
    docAdd(w, 'error', on);
    docAdd(w, 'message', () => { alive = true; }, { __proto__: null, once: true });
  }
  // An error in a worker from a blob: names our address, and its line counts ours in front.
  if (isWorker && ctx.workerUrl && cfg.ownLines) wrapped.set(G.location.href, cfg.ownLines, ctx.workerUrl);
  if (ErrorEventP) {
    const ours = (e) => wrapped.get(rApply(evFile, e, []));
    hookAccessor(ErrorEventP, 'lineno', (self, og) => {
      const line = rApply(og, self, []);
      const w = ours(self);
      return w && line > w.lines ? line - w.lines : line;
    });
    hookAccessor(ErrorEventP, 'filename', (self, og) => {
      const file = rApply(og, self, []);
      const w = wrapped.get(file);
      return w ? w.url : file;
    });
  }
  // The worker's own onerror gets file and line as arguments, straight from the browser.
  if (isWorker && ctx.workerUrl && cfg.ownLines) {
    const byPage = new WeakMap(); // the page's function -> ours, and back
    const byUs = new WeakMap();
    hookAccessor(findOwner(G, 'onerror'), 'onerror', (self, og) => {
      const f = rApply(og, self, []);
      return (f && wmGet(byUs, f)) || f;
    }, (self, f, os) => {
      if (typeof f !== 'function') return rApply(os, self, [f]);
      let ours = wmGet(byPage, f);
      if (!ours) {
        ours = function (message, file, line, column, error) {
          const w = wrapped.get(file);
          return rApply(f, this, w ? [message, w.url, line > w.lines ? line - w.lines : line, column, error] : [message, file, line, column, error]);
        };
        wmSet(byPage, f, ours);
        wmSet(byUs, ours, f);
      }
      return rApply(os, self, [ours]);
    });
  }
  // Trusted Types: such a page only starts workers from addresses one of its own policies approved.
  // Ours gets its approval from the same policy, without the page's function being asked. A policy
  // of our own would be refused wherever the page names the ones it allows, and reported.
  let approve = null;
  let approving = null;
  function trustedUrl(url) {
    if (!approve) return url;
    approving = url;
    try {
      return approve(url);
    } catch (_) {
      return url;
    } finally {
      approving = null;
    }
  }
  const TTF = M.workers && G.TrustedTypePolicyFactory && G.TrustedTypePolicyFactory.prototype;
  if (TTF && G.TrustedTypePolicy) {
    const makeUrl = G.TrustedTypePolicy.prototype.createScriptURL;
    hookMethod(TTF, 'createPolicy', (self, args, orig) => {
      const given = args[1];
      if (!given || typeof given !== 'object') return rApply(orig, self, args);
      const rules = ObjCreate(null);
      for (const k of each(['createHTML', 'createScript', 'createScriptURL'])) { // in the order the browser reads them
        const v = given[k];
        if (v !== undefined) rules[k] = v;
      }
      const fn = rules.createScriptURL;
      if (typeof fn !== 'function') return rApply(orig, self, [args[0], rules]);
      rules.createScriptURL = function (...a) {
        return approving !== null && a[0] === approving ? approving : rApply(fn, this, a);
      };
      const policy = rApply(orig, self, [args[0], rules]);
      if (!approve) approve = (url) => rApply(makeUrl, policy, [url]);
      return policy;
    });
  }
  /** Another origin's script is an error. Should the browser start one all the same, it has no Alibi. */
  function startPlain(t, args, nt) {
    const w = rConstruct(t, args, nt);
    api.live(G);
    api.plain++;
    return w;
  }
  function workerTrap(t, given, nt) {
    let wrapped;
    const why = (stage, e) => {
      try {
        api.diag.worker = stage + ': ' + (e && e.name ? e.name + ': ' + e.message : '' + e);
      } catch (_) { /* ignore */ }
    };
    // No URL, or another origin's script: natively an error, which a blob: URL would hide.
    if (!given.length) return rConstruct(t, given, nt);
    const url = readUrl(given[0]);
    const args = [url.pass, readOptions(given[1])];
    if (!sameOriginUrl(url.text)) return startPlain(t, args, nt);
    const limits = limitsHere();
    if (mustBePlain(url.text, args[1], limits)) {
      why('starting the worker', 'forbidden by this page\'s security policy');
      return startPlain(t, args, nt);
    }
    try {
      wrapped = wrapWorkerUrl(url.text, args[1], false, limits);
    } catch (e) {
      if (full(e)) throw e;
      why('preparing the worker', e);
      wrapped = null;
    }
    if (wrapped) {
      try {
        const w = rConstruct(t, [trustedUrl(wrapped), args[1]], nt);
        api.workers++;
        api.live(G);
        watchStart(w, moduleType(args[1]));
        return w;
      } catch (e) {
        if (full(e)) throw e;
        /* CSP worker-src blocked blob: -> fall back to the unpatched worker */
        why('starting the worker', e);
      }
    }
    return startPlain(t, args, nt);
  }
  if (M.workers && G.Worker && BlobC && createURL) {
    hookCtor(G, 'Worker', { construct: workerTrap });
    // remember which Blob each blob: URL came from (see wrapWorkerUrl)
    const isBlob = G.Object.prototype.isPrototypeOf;
    const BlobP = BlobC.prototype;
    hookMethod(URLC, 'createObjectURL', (self, args, orig) => {
      const url = rApply(orig, self, args);
      try {
        if (args[0] && rApply(isBlob, BlobP, [args[0]])) blobs.set(FP, url, args[0]);
      } catch (_) { /* ignore */ }
      return url;
    });
    hookMethod(URLC, 'revokeObjectURL', (self, args, orig) => {
      try {
        blobs.drop(noHash('' + args[0]));
      } catch (_) { /* ignore */ }
      return rApply(orig, self, args);
    });
  }
  if (M.sharedWorkers && G.SharedWorker && BlobC && createURL) {
    // A shared worker is found again by its URL, so the same script must get the same wrapped URL
    // each time. That works within a page; other tabs get a worker of their own.
    const sharedUrls = ObjCreate(null);
    hookCtor(G, 'SharedWorker', {
      construct: (t, given, nt) => {
        if (!given.length) return rConstruct(t, given, nt);
        const read = readUrl(given[0]);
        const args = [read.pass, readOptions(given[1])];
        if (!sameOriginUrl(read.text)) return startPlain(t, args, nt);
        const limits = limitsHere();
        if (mustBePlain(read.text, args[1], limits)) return startPlain(t, args, nt);
        let url;
        try {
          const type = moduleType(args[1]) ? 'module ' : 'classic ';
          const key = type + urlPart('href', read.text, workerBase());
          url = sharedUrls[key] || (sharedUrls[key] = wrapWorkerUrl(read.text, args[1], true, limits));
          if (url) {
            api.workers++;
            api.live(G);
            return rConstruct(t, [trustedUrl(url), args[1]], nt);
          }
        } catch (e) { // can't be wrapped here: the page gets its plain worker
          if (full(e)) throw e;
        }
        return startPlain(t, args, nt);
      },
    });
  }

  // Shield off (by hand, or by a kind of site under "Broken?"): the page gets its own workers. Only
  // count them, so that the page can be loaded again when the VPN drops.
  for (const name of each(['Worker', 'SharedWorker'])) {
    if (!cfg.closeOnDrop || typeof G[name] !== 'function' || (name === 'Worker' ? M.workers : M.sharedWorkers)) continue;
    hookCtor(G, name, {
      construct: (t, args, nt) => {
        const w = rConstruct(t, args, nt);
        api.live(G);
        api.loose++;
        return w;
      },
    });
  }

  /** Relay only and no relay: a call with these settings opens, and contacts nobody. */
  const mute = (conf) => ObjCreate(conf, {
    iceTransportPolicy: { __proto__: null, value: 'relay', enumerable: true }, iceServers: { __proto__: null, value: [], enumerable: true },
  });
  // Live connections the page opened, so they can be closed the moment the VPN drops.
  // [name, is it still open, what to call it]
  for (const [name, isOpen, label] of each([
    ['WebSocket', (s, state) => state('readyState') < 2, (s, state) => urlPart('host', state('url'))],
    ['EventSource', (s, state) => state('readyState') < 2, (s, state) => urlPart('host', state('url'))],
    ['RTCPeerConnection', (s, state) => state('signalingState') !== 'closed', () => 'call'],
    ['WebSocketStream', null, (s, state) => urlPart('host', state('url'))],
    ['WebTransport', null, (s, state, args) => urlPart('host', '' + args[0], workerBase())],
  ])) {
    if (!cfg.closeOnDrop || !WeakRef_ || typeof G[name] !== 'function') continue;
    const P = G[name].prototype;
    const alias = name === 'RTCPeerConnection' && G.webkitRTCPeerConnection === G[name];
    const isCall = name === 'RTCPeerConnection';
    const closeIt = P.close;
    const setConf = P.setConfiguration;
    const getConf = P.getConfiguration;
    const getters = ObjCreate(null);
    for (const k of each(['readyState', 'url', 'signalingState'])) if (rGOPD(P, k)) getters[k] = rGOPD(P, k).get;
    hookCtor(G, name, {
      construct: (t, given, nt) => {
        let args = given;
        let wanted = null; // the page's own settings, while the call is muted
        if (api.held && isCall) { // blocking rules don't reach calls
          wanted = args[0] && typeof args[0] === 'object' ? args[0] : ObjCreate(null);
          args = [mute(wanted), args[1]];
        }
        const made = rConstruct(t, args, nt);
        api.live(G);
        const old = api.sockets;
        const live = [];
        for (let i = 0; i < old.length; i++) if (old[i].open()) arrPush(live, old[i]);
        const ref = new WeakRef_(made);
        const host = label(made, (k) => rApply(getters[k], made, []), args);
        let closed = false;
        arrPush(live, {
          __proto__: null,
          open: () => {
            const s = deref(ref);
            return !!s && !closed && (!isOpen || isOpen(s, (k) => rApply(getters[k], s, [])));
          },
          close: () => {
            const s = deref(ref);
            closed = true;
            if (s) rApply(closeIt, s, []);
            return host;
          },
          /** Also for a call from before: an ICE restart would contact its servers again. */
          hold: (on) => {
            const s = deref(ref);
            if (!isCall || !s || closed) return;
            try {
              if (on && !wanted) {
                wanted = rApply(getConf, s, []);
                rApply(setConf, s, [mute(wanted)]);
              } else if (!on && wanted) {
                const back = wanted;
                wanted = null;
                rApply(setConf, s, [back]);
              }
            } catch (_) { /* closed meanwhile */ }
          },
        });
        api.sockets = live;
        return made;
      },
    });
    if (alias) change(G, 'webkitRTCPeerConnection', { ...rGOPD(G, 'webkitRTCPeerConnection'), value: G[name] });
    if (isCall) {
      hookMethod(P, 'setConfiguration', (self, args, orig) => {
        if (!api.held || !args[0] || typeof args[0] !== 'object') return rApply(orig, self, args);
        return rApply(orig, self, [mute(args[0])]);
      });
    }
  }

  // Service workers can't be patched from an extension, so their scope always shows the real
  // values. So refuse new registrations with the same error Chrome gives when site storage
  // is blocked. Breaks offline/push features of web apps; "Broken?" turns it off for one site.
  const SWC = G.ServiceWorkerContainer && G.ServiceWorkerContainer.prototype;
  if (M.serviceWorkers && SWC && !isWorker) {
    const controller = reader('ServiceWorkerContainer', 'controller');
    /** Also one of another frame: the functions of this one work on it. */
    const isContainer = (x) => {
      try {
        controller(x);
        return true;
      } catch (_) {
        return false;
      }
    };
    const PromiseC = G.Promise;
    const promiseReject = PromiseC.reject;
    // Native rejections created from inside our hook carry our frame in their stack: scrub it.
    const scrubRejection = (p) => then(p, undefined, (e) => { throw scrub(e, ErrorC); });
    // One installed before Alibi would keep seeing the real device: remove it. The page itself loads
    // without it from the next visit on; its cookies and other storage stay.
    let swc = null;
    try {
      swc = G.navigator.serviceWorker;
    } catch (_) { /* a sandboxed frame may not even ask */ }
    const SWR = G.ServiceWorkerRegistration && G.ServiceWorkerRegistration.prototype;
    if (swc && SWR) {
      const unregister = SWR.unregister;
      then(rApply(SWC.getRegistrations, swc, []), (list) => {
        for (let i = 0; i < list.length; i++) rApply(unregister, list[i], []);
        if (list.length) api.diag.swRemoved = list.length;
      }, () => {});
    }
    hookMethod(SWC, 'register', (self, args, orig) => {
      if (!args.length || !isContainer(self)) return scrubRejection(rApply(orig, self, args));
      let script;
      let scope;
      const url = readUrl(args[0]);
      args[0] = url.pass;
      try {
        script = urlPart('href', url.text, workerBase());
      } catch (_) {
        return scrubRejection(rApply(orig, self, args)); // invalid URL: native TypeError, nothing registers
      }
      try {
        const opt = args[1];
        scope = opt && opt.scope !== undefined ? urlPart('href', '' + opt.scope, workerBase()) : urlPart('href', './', script);
      } catch (_) {
        scope = script; // only for the message: it's refused either way
      }
      api.diag.swBlocked = (api.diag.swBlocked || 0) + 1;
      const err = new G.DOMException(
        `Failed to register a ServiceWorker for scope ('${scope}') with script ('${script}'): ` +
          'The user denied permission to use Service Worker.',
        'SecurityError',
      );
      return rApply(promiseReject, PromiseC, [scrub(err, ErrorC)]);
    });
  }

  const requestPart = ObjCreate(null);
  for (const k of each(['signal', 'referrer', 'referrerPolicy'])) requestPart[k] = reader('Request', k);
  /**
   * The options of a fetch, with `change(name, value)` for its signal and sender. null when they are no
   * options (the browser's own error). Each is read once, when the browser asks.
   */
  function fetchOptions(input, init, change) {
    const none = init === undefined || init === null;
    if (!none && typeof init !== 'object' && typeof init !== 'function') return null;
    const own = ObjCreate(null); // of a Request: options of any kind put the sender back to its default
    if (input !== null && typeof input === 'object') {
      try {
        for (const k of each(['signal', 'referrer', 'referrerPolicy'])) own[k] = requestPart[k](input);
      } catch (_) { /* an address */ }
    }
    return new Proxy(ObjCreate(null), {
      __proto__: null,
      get(_, k) {
        const v = none ? undefined : rGet(init, k);
        if (k === 'signal') return change(k, v === undefined ? own.signal : v);
        if (k === 'referrer' || k === 'referrerPolicy') return change(k, none ? own[k] : v);
        return v;
      },
    });
  }

  /** What the browser answers where it promises something: a promise that fails. */
  const PromiseAll = G.Promise;
  const rejecting = PromiseAll.reject;
  const refused = (e) => rApply(rejecting, PromiseAll, [scrub(e, ErrorC)]);

  if (isWorker && cfg.closeOnDrop) stopLoads();
  if (isWorker) api.hear();

  /**
   * What this worker is still loading, so that it can be stopped when the VPN drops. In a page the
   * extension does that (self.stop() in bridge.js), but that leaves the page's workers alone.
   */
  function stopLoads() {
    const ACC = G.AbortController;
    const any = G.AbortSignal && G.AbortSignal.any;
    const signalOf = reader('AbortController', 'signal');
    const isSignal = reader('AbortSignal', 'aborted');
    if (!ACC || !any || !signalOf || !isSignal || !WeakRef_) return;
    const abort = ACC.prototype.abort;
    let stop = new ACC();
    let open = []; // XMLHttpRequests
    hookMethod(findOwner(G, 'fetch'), 'fetch', (self, args, orig) => {
      if (!args.length) return rApply(orig, self, args);
      const ours = signalOf(stop);
      const options = fetchOptions(args[0], args[1], (k, s) => {
        if (k !== 'signal') return s;
        if (s === undefined || s === null) return ours;
        try {
          isSignal(s);
        } catch (_) {
          return s; // the browser's own error
        }
        return rApply(any, G.AbortSignal, [each([s, ours])]);
      });
      return rApply(orig, self, options ? [args[0], options] : args);
    });
    // What goes straight into a cache is a load too: as a request that can be stopped.
    const RequestC = G.Request;
    const CacheP = G.Cache && G.Cache.prototype;
    const stoppable = (u) => {
      const ours = signalOf(stop);
      let was = null;
      try {
        was = requestPart.signal(u);
      } catch (_) { /* an address */ }
      return new RequestC(u, { __proto__: null, signal: was ? rApply(any, G.AbortSignal, [each([was, ours])]) : ours });
    };
    hookMethod(CacheP, 'add', (self, args, orig) => {
      if (!args.length) return rApply(orig, self, args);
      try {
        args[0] = stoppable(args[0]);
      } catch (e) {
        return refused(e);
      }
      return rApply(orig, self, args);
    });
    hookMethod(CacheP, 'addAll', (self, args, orig) => {
      if (args[0] === null || typeof args[0] !== 'object') return rApply(orig, self, args); // the browser's own error
      const list = [];
      try {
        for (const u of args[0]) arrPush(list, stoppable(u));
      } catch (e) {
        return refused(e);
      }
      return rApply(orig, self, [each(list)]);
    });
    const xAbort = XHR && XHR.prototype.abort;
    const xState = reader('XMLHttpRequest', 'readyState');
    if (XHR) {
      hookMethod(XHR.prototype, 'send', (self, args, orig) => {
        const r = rApply(orig, self, args);
        const still = [];
        for (let i = 0; i < open.length; i++) {
          const x = deref(open[i]);
          if (x && x !== self && xState(x) !== 4) arrPush(still, open[i]);
        }
        if (xState(self) !== 4) arrPush(still, new WeakRef_(self));
        open = still;
        return r;
      });
    }
    api.stopLoads = () => {
      const now = stop;
      const xs = open;
      stop = new ACC();
      open = [];
      rApply(abort, now, []);
      for (let i = 0; i < xs.length; i++) {
        const x = deref(xs[i]);
        if (x) rApply(xAbort, x, []);
      }
    };
  }

  // Inside a wrapped worker: make location / relative URLs behave as in the original script.
  if (isWorker && ctx.workerUrl) {
    const real = new URLC(ctx.workerUrl);
    const WL = G.WorkerLocation && G.WorkerLocation.prototype;
    if (WL) {
      for (const k of each(['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'])) {
        spoofGetter(WL, k, real[k]);
      }
      hookMethod(WL, 'toString', (self, args, orig) => {
        rApply(orig, self, args);
        return real.href;
      });
    }
    const abs = (given) => {
      const u = '' + given;
      try {
        return urlPart('href', u, real.href);
      } catch (_) {
        return u;
      }
    };
    const isRequest = reader('Request', 'url');
    /** An address in any form, made complete; a Request has a complete one. */
    const absOrRequest = (u) => {
      if (isRequest && u !== null && typeof u === 'object') {
        try {
          isRequest(u);
          return u;
        } catch (_) { /* a URL, or an object with a text */ }
      }
      return abs(u);
    };
    hookMethod(findOwner(G, 'importScripts'), 'importScripts', (self, args, orig) => {
      const a = [];
      for (let i = 0; i < args.length; i++) {
        const u = readUrl(args[i]);
        const full = abs(u.text);
        // approved by the page's policy: a relative one needs its approval again, made complete
        arrPush(a, u.pass === u.text ? full : full === u.text ? u.pass : trustedUrl(full));
      }
      return rApply(orig, self, a);
    });
    // everything else that takes an address: what it is relative to is the blob, for the browser
    for (const name of each(['EventSource', 'WebSocket', 'WebSocketStream'])) {
      hookCtor(G, name, {
        construct: (t, args, nt) => {
          if (args.length) args[0] = abs(args[0]);
          return rConstruct(t, args, nt);
        },
      });
    }
    const first = (self, args, orig) => {
      if (args.length) args[0] = absOrRequest(args[0]);
      return rApply(orig, self, args);
    };
    // The browser takes the wrapper for the sender, and names no sender for a blob. Say who it is, like without Alibi.
    const web = strSlice(real.protocol, 0, 4) === 'http';
    const sender = (r) => {
      if (!web || r === '') return r;
      if (r === undefined || r === 'about:client') return real.href;
      const full = abs(r);
      try {
        return urlPart('origin', full) === home ? full : real.href; // another site: the browser puts itself there
      } catch (_) {
        return r; // the browser's own error
      }
    };
    hookCtor(G, 'Request', {
      construct: (t, args, nt) => {
        if (args.length) args[0] = absOrRequest(args[0]);
        const init = args[1];
        if (init !== null && (typeof init === 'object' || typeof init === 'function')) {
          args[1] = new Proxy(ObjCreate(null), { __proto__: null, get: (_, k) => {
            const v = rGet(init, k);
            return k === 'referrer' && v !== undefined ? sender('' + v) : v;
          } });
        }
        return rConstruct(t, args, nt);
      },
    });
    hookMethod(findOwner(G, 'fetch'), 'fetch', (self, args, orig) => {
      if (!args.length) return rApply(orig, self, args);
      args[0] = absOrRequest(args[0]);
      const options = fetchOptions(args[0], args[1], (k, v) => (k === 'referrer' ? sender(v === undefined ? v : '' + v) : v));
      return rApply(orig, self, options ? [args[0], options] : args);
    });
    hookMethod(G.Response, 'redirect', first);
    const CacheP = G.Cache && G.Cache.prototype;
    for (const k of each(['add', 'match', 'put', 'delete'])) hookMethod(CacheP, k, first);
    hookMethod(G.CacheStorage && G.CacheStorage.prototype, 'match', first);
    for (const k of each(['matchAll', 'keys'])) { // here the address may be left out
      hookMethod(CacheP, k, (self, args, orig) => (args[0] === undefined ? rApply(orig, self, args) : first(self, args, orig)));
    }
    hookMethod(CacheP, 'addAll', (self, args, orig) => {
      if (args[0] === null || typeof args[0] !== 'object') return rApply(orig, self, args); // the browser's own error
      const list = [];
      try {
        for (const u of args[0]) arrPush(list, absOrRequest(u)); // once, the way the browser does it
      } catch (e) {
        return refused(e);
      }
      return rApply(orig, self, [each(list)]);
    });
    if (XHR) {
      hookMethod(XHR.prototype, 'open', (self, args, orig) => {
        const a = [];
        for (let i = 0; i < args.length; i++) arrPush(a, i === 1 ? abs(args[i]) : args[i]);
        return rApply(orig, self, a);
      });
    }
  }
}
