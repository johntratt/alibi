// Workers — bootstrap blob carrying this core + config
function coverWorkers(K) {
  const { cfg, G, ctx, api, reader, ErrorC, M, isWorker, site, change, hookMethod, spoofGetter, hookCtor, pThen } = K;
  const BlobC = G.Blob;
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
  function dataUrlText(url) {
    const hash = strIndexOf(url, '#');
    if (hash !== -1) url = strSlice(url, 0, hash);
    const comma = strIndexOf(url, ',');
    if (comma === -1) return null;
    const body = decodeURI_(strSlice(url, comma + 1));
    if (!reExec(/;\s*base64\s*$/i, strSlice(url, 0, comma))) return body;
    const bin = atob_(body);
    const bytes = new U8(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = strCharCodeAt(bin, i);
    return tdDecode(new TD(), bytes);
  }
  function makeBlobUrl(src) {
    return rApply(createURL, URLC, [new BlobC(each([src]), { __proto__: null, type: 'text/javascript' })]);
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
    const inFront = () => { // our core as the first lines of the worker's own script
      child.ownLines = strSplit(call(), '\n').length - 1;
      return call();
    };
    if (strSlice(abs, 0, 5) === 'data:') {
      // Own opaque origin: it can't import our blob, so put the core in front of its source.
      const src = dataUrlText(abs);
      api.deaf++;
      return src === null ? null : 'data:text/javascript;charset=utf-8,' + encodeURI_(inFront() + src);
    }
    let bootUrl = null;
    const load = () => JSONstringify(bootUrl = makeBlobUrl(call() + '//# sourceURL=' + MARK + '.js'));
    let mainUrl;
    if (strSlice(abs, 0, 5) === 'blob:') {
      // Loading our core from the worker is a script load of its own, which the page's policy can
      // refuse (Trusted Types, script-src without blob:), and the worker dies. So it goes in front
      // of the worker's own code. A module runs its imports first, so there only where it must.
      const head = isModule && !limits.load ? 'import ' + load() + ';\n' : inFront();
      // Page may revoke right after new Worker(): use the Blob it was made from if we saw it,
      // else read it back synchronously.
      const known = api.blobs[abs];
      mainUrl = known
        ? rApply(createURL, URLC, [new BlobC(each([head, known]), { __proto__: null, type: 'text/javascript' })])
        : makeBlobUrl(head + readBlobSync(abs));
    } else {
      const own = JSONstringify(abs);
      mainUrl = makeBlobUrl(isModule
        ? 'import ' + load() + ';\nimport ' + own + ';'
        : limits.load ? inFront() + 'importScripts(' + own + ');' : 'importScripts(' + load() + ',' + own + ');');
    }
    if (!keep) rApply(sto, G, [() => {
      try {
        if (bootUrl) rApply(revokeURL, URLC, [bootUrl]);
        rApply(revokeURL, URLC, [mainUrl]);
      } catch (_) { /* ignore */ }
    }, 30000]);
    return mainUrl;
  }
  function sameOriginUrl(u) {
    try {
      const scheme = urlPart('protocol', u, workerBase());
      return scheme === 'data:' || scheme === 'blob:' || urlPart('origin', u, workerBase()) === home;
    } catch (_) {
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
  /** A wrapper the browser refused after all leaves a dead worker. Say so instead of "protected". */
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
      why('preparing the worker', e);
      wrapped = null;
    }
    if (wrapped) {
      try {
        const w = rConstruct(t, [trustedUrl(wrapped), args[1]], nt);
        api.workers++;
        watchStart(w, moduleType(args[1]));
        return w;
      } catch (e) {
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
        if (args[0] && rApply(isBlob, BlobP, [args[0]])) api.blobs[url] = args[0];
      } catch (_) { /* ignore */ }
      return url;
    });
    hookMethod(URLC, 'revokeObjectURL', (self, args, orig) => {
      try {
        delete api.blobs['' + args[0]];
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
            return rConstruct(t, [trustedUrl(url), args[1]], nt);
          }
        } catch (_) { /* can't be wrapped here: the page gets its plain worker */ }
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
        api.loose++;
        return w;
      },
    });
  }

  /** Relay only and no relay: a call with these settings opens, and contacts nobody. */
  const mute = (conf) => ObjCreate(conf, {
    iceTransportPolicy: { value: 'relay', enumerable: true }, iceServers: { value: [], enumerable: true },
  });
  // Live connections the page opened, so they can be closed the moment the VPN drops.
  // [name, is it still open, what to call it]
  for (const [name, isOpen, label] of each([
    ['WebSocket', (s, state) => state('readyState') < 2, (s, state) => urlPart('host', state('url'))],
    ['EventSource', (s, state) => state('readyState') < 2, (s, state) => urlPart('host', state('url'))],
    ['RTCPeerConnection', (s, state) => state('signalingState') !== 'closed', () => 'call'],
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
          wanted = args[0] && typeof args[0] === 'object' ? args[0] : {};
          args = [mute(wanted), args[1]];
        }
        const made = rConstruct(t, args, nt);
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
    const scrubRejection = (p) => rApply(pThen, p, [undefined, (e) => { throw scrub(e, ErrorC); }]);
    // One installed before Alibi would keep seeing the real device: remove it. The page itself loads
    // without it from the next visit on; its cookies and other storage stay.
    let swc = null;
    try {
      swc = G.navigator.serviceWorker;
    } catch (_) { /* a sandboxed frame may not even ask */ }
    const SWR = G.ServiceWorkerRegistration && G.ServiceWorkerRegistration.prototype;
    if (swc && SWR) {
      const unregister = SWR.unregister;
      rApply(pThen, rApply(SWC.getRegistrations, swc, []), [(list) => {
        for (let i = 0; i < list.length; i++) rApply(unregister, list[i], []);
        if (list.length) api.diag.swRemoved = list.length;
      }, () => {}]);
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

  if (isWorker) api.hear();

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
    const abs = (u) => {
      try {
        return new URLC('' + u, real.href).href;
      } catch (_) {
        return u;
      }
    };
    hookMethod(findOwner(G, 'importScripts'), 'importScripts', (self, args, orig) => {
      const a = [];
      for (let i = 0; i < args.length; i++) arrPush(a, abs(args[i]));
      return rApply(orig, self, a);
    });
    hookMethod(findOwner(G, 'fetch'), 'fetch', (self, args, orig) => {
      const a = [args[0], args[1]];
      if (typeof a[0] === 'string') a[0] = abs(a[0]);
      return rApply(orig, self, args.length > 1 ? a : [a[0]]);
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
