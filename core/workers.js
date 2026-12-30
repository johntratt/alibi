// Workers — bootstrap blob carrying this core + config
function coverWorkers(K) {
  const { cfg, G, ctx, api, reader, tidied, ErrorC, M, isWorker, site, change, hookMethod, hookAccessor, spoofGetter, hookCtor, then, FP } = K;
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
  if (URLC) for (const k of each(['href', 'protocol', 'origin', 'host', 'port', 'hash'])) part[k] = rGOPD(URLC.prototype, k).get;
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
    return ObjCreate(given, { type: { __proto__: null, value: type === undefined || typeof type === 'symbol' ? type : '' + type, enumerable: true } });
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
  /**
   * `limits`: what the page's security policy refuses inside a blob: worker (see cspLimits). `known`: the same, without
   * what is only assumed.
   */
  function wrapWorkerUrl(url, opts, keep, limits, known = limits) {
    const abs = urlPart('href', url, workerBase());
    const isModule = moduleType(opts);
    const child = ObjCreate(null);
    for (const k in cfg) child[k] = cfg[k];
    child.site = site;
    child.workerUrl = abs;
    child.dropName = api.dropName;
    if (child.fonts) child.fonts = wmHas(fontNames, api) ? wmGet(fontNames, api).forWorkers : null; // never all the hidden names: a page can read this text
    child.csp = known; // a blob: worker has the policy of the page that made it
    child.held = api.held;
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
        : limits.load ? '{const i=importScripts;' + inFront() + loadBoth('', own, trust(limits)) + '}' : loadBoth(load(), own, trust(limits)));
    }
    if (!lines && !isModule && limits.load) lines = child.ownLines;
    if (lines || isModule) wrapped.set(mainUrl, lines, abs); // a module that throws a text or an object names the wrapper
    if (!keep) rApply(sto, G, [() => {
      try {
        if (bootUrl) rApply(revokeURL, URLC, [bootUrl]);
        rApply(revokeURL, URLC, [mainUrl]);
      } catch (_) { /* ignore */ }
    }, 30000]);
    return mainUrl;
  }
  /**
   * Loads our core (`boot`; none when it's in front already, then `i` is there too), then the worker's own file. Both failing look the same from the page, so a file the server
   * didn't give (the browser noted an answer from 400 on, or none) is thrown again from the second line, in the
   * browser's words: see watchStart. Nothing is caught: errors of the file itself keep their place.
   * importScripts wants a type that says script, and a worker's own file doesn't need one: such a file never ran, so
   * it's loaded once more, as a blob, and by the browser's function: errors passing through ours would lose their place. What the server says must not be taken for a script stays refused.
   */
  function loadBoth(boot, own, trusted) {
    return 'x:' + trusted + (boot && 'const i=importScripts;') + 'let s=1;try{i(' + (boot && 't(' + boot + '),') + 't(' + own + '));s=2}finally{if(s===1){try{s=performance.getEntriesByName(' + own + ')[0].responseStatus}catch(_){}' +
      'if(s>199&&s<300){let b;try{const x=new XMLHttpRequest();x.open("GET",' + own + ',false);x.responseType="arraybuffer";x.send();const m=(x.getResponseHeader("content-type")||"").split(",").pop();' +
      'if(x.status===s&&new URL(x.responseURL).origin===self.origin&&!/^\\s*(?:text|application)\\/(?:x-)?(?:java|ecma|j|live)script/i.test(m))' +
      'if(x.getResponseHeader("x-content-type-options")||/^\\s*(?:(?:image|audio|video)\\/|text\\/csv)/i.test(m))s=0;else ' +
      'b=URL.createObjectURL(new Blob([x.response,"\\n//# sourceURL="+' + own + ']))}catch(_){}if(b){i(t(b));break x}}' +
      'if(s===0||s>399)\n' +
      'throw new DOMException("Failed to execute \'importScripts\' on \'WorkerGlobalScope\': The script at \'"+' + own + '+"\' failed to load.","NetworkError")}}}';
  }
  /**
   * Opens a block with `t`, which makes an address one that Trusted Types let through. A page that lists the names it
   * allows wouldn't let us: those workers start without Alibi, see mustBePlain.
   */
  function trust(limits) {
    if (!limits.types) return '{const t=(u)=>u;';
    return '{let t=(u)=>u;try{const p=trustedTypes.createPolicy(' + JSONstringify(randomName()) + ',{createScriptURL:(u)=>u});t=(u)=>p.createScriptURL(u)}catch(_){}';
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
  /** Who was told this window's security policy: a page above can cover it, see `ownPolicy`. */
  const rules = () => wmGet(api.family.policies, FP) || api.law;
  /**
   * What this page's security policy refuses. The browser only says so after the worker was made,
   * too late to start the page's own one instead.
   */
  function limitsHere() {
    const all = rules().csp;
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
  const defaultPolicy = reader('TrustedTypePolicyFactory', 'defaultPolicy');
  const approved = (url) => url.pass !== url.text || !!(defaultPolicy && defaultPolicy(G.trustedTypes));
  /** Can this worker only start without Alibi? */
  function mustBePlain(url, opts, limits) {
    if (limits.types && !approved(url)) return true; // an error, in the browser's own words
    const abs = urlPart('href', url.text, workerBase());
    if (strSlice(abs, 0, 5) === 'data:') return false; // wrapped as data:, under the page's own permission
    if (limits.worker) return true;
    if (strSlice(abs, 0, 5) === 'blob:') return false;
    // a script from the site itself has to be loaded by the wrapper
    if (limits.types && limits.names && !moduleType(opts)) return true; // an import needs no approval
    if (!limits.load) return false;
    return limits.self || moduleType(opts);
  }
  /** Thrown by loadBoth: from its second line, in the browser's words. The first line has the browser's own errors. */
  function fileMissing(e, given) {
    return !!evFile && e instanceof G.ErrorEvent && strSlice(rApply(evFile, e, []), 0, 5) === 'blob:' && rApply(evLine, e, []) === ((wrapped.get(rApply(evFile, e, [])) || {}).lines || 0) + 2 &&
      strIndexOf(rApply(evMessage, e, []), "The script at '" + urlPart('href', given, workerBase()) + "' failed to load.") !== -1;
  }
  /** Makes the browser's error event the plain one it gives for a file it can't load. A new one would say isTrusted: false. */
  function makePlain(e) {
    wsAdd(plain, e);
    rSetProto(e, EventC.prototype);
    return e;
  }
  /**
   * An error of a worker whose file is `from`, said as if the browser had loaded it, not Alibi. True: the file isn't there.
   */
  function tidy(e, from) {
    if (wsHas(plain, e)) return true;
    if (!evFile || !(e instanceof G.ErrorEvent)) return false;
    const file = rApply(evFile, e, []);
    const raw = rApply(evMessage, e, []);
    const way = "Uncaught SyntaxError: Failed to execute 'importScripts' on 'WorkerGlobalScope': ";
    const missing = fileMissing(e, from);
    if (file === `${MARK}.js`) wmSet(cameFrom, e, from);
    else if (missing) makePlain(e);
    else if (file === from && strIndexOf(raw, way) === 0) wmSet(said, e, 'Uncaught SyntaxError: ' + strSlice(raw, way.length));
    return missing;
  }
  /**
   * A wrapper the browser refused after all leaves a dead worker. Say so instead of "protected". A module that
   * doesn't start says nothing about why: it may be its own file.
   * A file that isn't there gives a page no details, only that something went wrong: see loadBoth.
   */
  function watchStart(w, isModule, given) {
    let alive = false;
    const from = urlPart('href', given, workerBase());
    const on = (e) => {
      const missing = tidy(e, from);
      if (alive) return;
      alive = true;
      if (missing) return;
      const ours = isModule ? !evFile || !(e instanceof G.ErrorEvent) : evFile && e instanceof G.ErrorEvent &&
        strSlice(rApply(evFile, e, []), 0, 5) === 'blob:' && rApply(evLine, e, []) === 1 && reExec(/importScripts/, rApply(evMessage, e, []));
      if (ours) {
        api.dead++;
        api.diag.worker = 'the browser refused to load Alibi into it';
      }
    };
    docAdd(w, 'error', on, true); // before the page's own
    docAdd(w, 'message', () => { alive = true; }, { __proto__: null, once: true });
  }
  // An error in a worker from a blob: names our address, and its line counts ours in front.
  if (isWorker && ctx.workerUrl && cfg.ownLines) wrapped.set(G.location.href, cfg.ownLines, ctx.workerUrl);
  // An error that came through a covered function was thrown again there, so the browser names Alibi's file.
  const plain = new WeakSet(); // see makePlain
  const said = new WeakMap(); // an event -> its message without the way Alibi loaded the file
  let now = null; // the message `onerror` has to get instead
  const cameFrom = new WeakMap(); // the event of a worker's error -> the worker's file. Such an event has no stack
  /** Where an error happened, as it would say without Alibi: [file, line, column]. */
  function realPlace(file, line, column, error, from) {
    let w = wrapped.get(file);
    if (w && line <= w.lines && !isWorker) return [w.url, 1, 1]; // in Alibi's part
    if (file !== `${MARK}.js` && !(w && line <= w.lines && isWorker && error)) return w ? [w.url, line > w.lines ? line - w.lines : line, column] : [file, line, column];
    const at = placeOf(error);
    if (!at) return [from || workerBase(), 1, 1]; // the line stays unknown
    w = wrapped.get(at[0]);
    return w ? [w.url, at[1] > w.lines ? at[1] - w.lines : at[1], at[2]] : at;
  }
  const targetOf = G.Event && rGOPD(G.Event.prototype, 'target').get;
  if (ErrorEventP) {
    const evColumn = rGOPD(ErrorEventP, 'colno').get;
    const evError = rGOPD(ErrorEventP, 'error').get;
    hookAccessor(ErrorEventP, 'message', (self, og) => {
      const m = rApply(og, wsHas(plain, self) ? ErrorEventP : self, []);
      const other = wmGet(said, self);
      return other === undefined ? m : other;
    });
    hookAccessor(ErrorEventP, 'error', (self, og) => rApply(og, wsHas(plain, self) ? ErrorEventP : self, []));
    const placeIn = (e) => {
      const file = rApply(evFile, e, []);
      // one a page made itself says what the page wrote
      if (file === `${MARK}.js` && !e.isTrusted) return [file, rApply(evLine, e, []), rApply(evColumn, e, [])];
      return realPlace(file, rApply(evLine, e, []), rApply(evColumn, e, []), rApply(evError, e, []), wmGet(cameFrom, e));
    };
    hookAccessor(ErrorEventP, 'filename', (self, og) => { rApply(og, wsHas(plain, self) ? ErrorEventP : self, []); return placeIn(self)[0]; });
    hookAccessor(ErrorEventP, 'lineno', (self, og) => { rApply(og, wsHas(plain, self) ? ErrorEventP : self, []); return placeIn(self)[1]; });
    hookAccessor(ErrorEventP, 'colno', (self, og) => { rApply(og, wsHas(plain, self) ? ErrorEventP : self, []); return placeIn(self)[2]; });
    // onerror gets the same as arguments, straight from the browser. Only for an error that needs it, the page's
    // function is replaced with one that has the right ones in front: wrapped always, Alibi would be in every stack made there.
    const owner = !(isWorker && ctx.workerUrl && cfg.ownLines) && findOwner(G, 'onerror');
    const d = owner && rGOPD(owner, 'onerror');
    const setOn = d && d.get && d.set;
    {
      let theirs = null;
      let stand = null;
      const restore = () => {
        if (stand && rApply(d.get, G, []) === stand) rApply(d.set, G, [theirs]);
        stand = theirs = null;
      };
      if (setOn) hookAccessor(owner, 'onerror', (self, og) => {
        const f = rApply(og, self, []);
        return stand && f === stand ? theirs : f;
      });
      if (setOn) for (const name of each(['HTMLBodyElement', 'HTMLFrameSetElement'])) hookAccessor(G[name] && G[name].prototype, 'onerror', (self, og) => {
        const f = rApply(og, self, []);
        return stand && f === stand ? theirs : f;
      });
      const heard = (e) => {
        if (setOn) restore();
        now = null;
        if (rApply(targetOf, e, []) !== G) return;
        // A worker's error is the page's next, the same event. Of a missing file, a page hears nothing without Alibi.
        if (wsHas(plain, e)) {
          evStopNow(e);
          rApply(cancel, e, []);
          return;
        }
        if (!(e instanceof G.ErrorEvent) || !e.isTrusted) return;
        const other = wmGet(said, e);
        if (other !== undefined) now = other;
        if (!setOn) return;
        const at = placeIn(e);
        if (other === undefined && rApply(evFile, e, []) === at[0] && rApply(evLine, e, []) === at[1] && rApply(evColumn, e, []) === at[2]) return;
        const f = rApply(d.get, G, []);
        if (typeof f !== 'function') return;
        theirs = f;
        stand = bindTo(FnApply, f, G, [other === undefined ? rApply(evMessage, e, []) : other, at[0], at[1], at[2], rApply(evError, e, [])]);
        rApply(d.set, G, [stand]);
        rApply(sto, G, [restore, 0]);
      };
      K.hear = () => docAdd(G, 'error', heard, true);
      K.hear();
    }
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
          if (now !== null) message = now;
          const at = realPlace(file, line, column, error);
          return rApply(f, this, [message, at[0], at[1], at[2], error]);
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
  /** A worker of Alibi's own check, which ends with it. */
  const isCheck = (args) => {
    if (!api.check || !args[1] || typeof args[1] !== 'object') return false;
    const given = rGetProto(args[1]); // see readOptions
    const name = rGOPD(args[1], 'name') || (given && rGOPD(given, 'name'));
    return !!name && name.value === api.check;
  };
  /** Another origin's script is an error. Should the browser start one all the same, it has no Alibi. */
  function startPlain(t, args, nt) {
    const w = rConstruct(t, args, nt);
    api.live(G);
    if (!isCheck(args)) api.plain++;
    return w;
  }
  // ---- a page faster than its policy ----
  // bridge.js asks the background for the policy, and a page can start workers before the answer is here.
  const WorkerP = G.Worker && G.Worker.prototype;
  const Observer = G.ReportingObserver;
  const observe = Observer && Observer.prototype.observe;
  const takeRecords = Observer && Observer.prototype.takeRecords;
  const unobserve = Observer && Observer.prototype.disconnect;
  const endWorker = WorkerP && WorkerP.terminate;
  const postTo = WorkerP && WorkerP.postMessage;
  const cloneAll = G.structuredClone;
  const listOf = G.Array.from;
  const { unsure } = api.family;
  const modeOf = reader('CSPViolationReportBody', 'disposition');
  /** A policy that only reports refuses nothing. */
  function refusedIn(records) {
    for (let i = 0; i < records.length; i++) if (!modeOf || modeOf(records[i].body) !== 'report') return true;
    return false;
  }
  /** Starts a worker with `make`. Refused by the policy: null. Only a Worker says so at once, and in Brave nothing does. */
  function startUnlessRefused(make) {
    if (!Observer) return make();
    const o = new Observer(() => {}, { __proto__: null, types: each(['csp-violation']) });
    rApply(observe, o, []);
    let w;
    let refused;
    try {
      w = make();
    } finally {
      refused = refusedIn(rApply(takeRecords, o, []));
      rApply(unobserve, o, []);
    }
    if (!refused) return w;
    rApply(endWorker, w, []);
    return null;
  }
  /** Does the policy refuse workers from blob: addresses? A shared one only says so too late: ask with an empty one. */
  let refusesBlobs = null;
  let refusesFor = null;
  function askWithWorker(t) {
    if (refusesFor !== rules()) refusesBlobs = null; // the window has another document now
    refusesFor = rules();
    if (refusesBlobs !== null || !t) return !!refusesBlobs;
    const url = makeBlobUrl('');
    try {
      const w = startUnlessRefused(() => new t(trustedUrl(url)));
      refusesBlobs = !w;
      if (w) rApply(endWorker, w, []);
    } catch (e) {
      if (full(e)) throw e;
    }
    rApply(revokeURL, URLC, [url]);
    return !!refusesBlobs;
  }
  const PlainWorker = G.Worker; // before the hook below
  /**
   * What to assume of a policy that isn't known yet: a page that approves addresses has Trusted Types.
   */
  function assume(limits, url, load) {
    const out = ObjCreate(null);
    for (const k in limits) out[k] = limits[k];
    if (approved(url)) out.types = true;
    if (load) out.load = true;
    return out;
  }
  /** Can a worker wrapped for what was `assumed` not have started? Then nothing of its own script ran either. */
  function neverStarted(url, opts, limits, assumed) {
    const abs = urlPart('href', url, workerBase());
    if (strSlice(abs, 0, 5) === 'data:') return false;
    if (limits.worker) return true;
    if (strSlice(abs, 0, 5) === 'blob:') return limits.load && moduleType(opts);
    if (moduleType(opts)) return limits.load;
    return (limits.load && !assumed.load) || (limits.types && (!assumed.types || limits.names));
  }
  /**
   * The page has this worker, and it may turn out that the policy refused it. So keep what the page sends until the
   * policy is known. Then it goes to the worker, or to one started again in its place, whose answers come out of this one.
   */
  function waitForPolicy(w, url, opts, assumed, again, shared, misfit) {
    const s = { __proto__: null, known: false, dead: false, ended: false, to: null, passing: false, sent: [], errors: [] };
    wmSet(unsure, w, s);
    const gone = (e) => !moduleType(opts) && fileMissing(e, url);
    const settled = (dead) => {
      if (s.known) return;
      s.known = true;
      docRemove(w, 'message', onMessage, true);
      s.dead = dead;
      const { sent, errors } = s;
      s.sent = s.errors = null;
      if (s.ended) return;
      if (dead) {
        if (!shared) rApply(endWorker, w, []);
        s.to = again();
        passOn(s.to, w, s);
      } else {
        if (!shared) watchStart(w, moduleType(opts), url);
        for (let i = 0; i < errors.length; i++) docDispatch(w, copyError(errors[i]));
      }
      if (shared) joinPorts(shared, rApply(portOf, s.to || w, []));
      for (let i = 0; i < sent.length; i++) rApply(postTo, s.to || w, [sent[i].data, each(sent[i].list)]);
    };
    const onError = (e) => {
      if (s.passing) return; // from the one in its place
      if (!s.known && gone(e)) settled(false); // Alibi's loader said so: it runs
      if (s.known && !s.dead) { // its own
        if (!moduleType(opts)) tidy(e, urlPart('href', url, workerBase()));
        return;
      }
      evStopNow(e); // a refused one can still say so after it's known
      if (!s.known) arrPush(s.errors, e);
    };
    const onMessage = () => settled(false); // it runs
    docAdd(w, 'error', onError, true);
    docAdd(w, 'message', onMessage, true);
    const decide = () => settled(neverStarted(url, opts, limitsHere(), assumed) || !!(misfit && misfit()));
    arrPush(rules().whenTold, decide);
    rApply(sto, G, [decide, 2000]); // no answer: Alibi was replaced meanwhile
  }
  /**
   * The same for a shared worker, where nothing says at once that it didn't start: the page talks to a port of
   * ours, which is joined to the worker's once it's known which one that is.
   */
  const inBrave = !!(G.navigator && G.navigator.brave);
  const Channel = G.MessageChannel;
  const PortP = G.MessagePort && G.MessagePort.prototype;
  const portSend = PortP && PortP.postMessage;
  const portStart = PortP && PortP.start;
  const channelEnds = Channel && each([rGOPD(Channel.prototype, 'port1').get, rGOPD(Channel.prototype, 'port2').get]);
  const portOf = G.SharedWorker && rGOPD(G.SharedWorker.prototype, 'port').get;
  const { ports } = api.family;
  function waitWithPort(w, url, opts, assumed, again, misfit) {
    const channel = new Channel();
    const ends = [];
    for (const end of channelEnds) arrPush(ends, rApply(end, channel, []));
    wmSet(ports, w, ends[0]);
    waitForPolicy(w, url, opts, assumed, again, ends[1], misfit);
  }
  function joinPorts(a, b) {
    const pass = (from, to) => {
      docAdd(from, 'message', (e) => {
        try {
          rApply(portSend, to, [rApply(msgData, e, []), each(rApply(portsOf, e, []))]);
        } catch (_) { /* something that can only be handed over once, like a stream */ }
      });
      rApply(portStart, from, []);
    };
    pass(a, b);
    pass(b, a);
  }
  const errorParts = ErrorEventP ? each(['message', 'filename', 'lineno', 'colno', 'error']) : [];
  const errorGet = ObjCreate(null);
  for (const k of errorParts) errorGet[k] = rGOPD(ErrorEventP, k).get;
  const EventC = G.Event;
  const ErrorEventC = G.ErrorEvent;
  const MessageEventC = G.MessageEvent;
  const portsOf = MessageEventC && rGOPD(MessageEventC.prototype, 'ports').get;
  const cancelled = EventC && rGOPD(EventC.prototype, 'defaultPrevented').get;
  const cancel = EventC && EventC.prototype.preventDefault;
  function copyError(e) { // its own words, see tidy
    const init = ObjCreate(null);
    init.cancelable = true;
    let whole = true;
    try {
      for (const k of errorParts) init[k] = rApply(errorGet[k], e, []);
      if (init.filename === `${MARK}.js`) {
        const at = realPlace(init.filename, init.lineno, init.colno, init.error);
        init.filename = at[0];
        init.lineno = at[1];
        init.colno = at[2];
      }
    } catch (_) {
      whole = false; // a plain event: the file couldn't be loaded
    }
    return whole ? new ErrorEventC('error', init) : new EventC('error', init);
  }
  /** What `from` says, `w` says. `s`: see waitForPolicy. */
  function passOn(from, w, s) {
    docAdd(from, 'message', (e) => {
      docDispatch(w, new MessageEventC('message', { __proto__: null, data: rApply(msgData, e, []), ports: each(rApply(portsOf, e, [])) }));
    });
    docAdd(from, 'messageerror', () => { docDispatch(w, new MessageEventC('messageerror')); });
    docAdd(from, 'error', (e) => {
      const copy = copyError(e);
      s.passing = true;
      docDispatch(w, copy);
      s.passing = false;
      if (rApply(cancelled, copy, [])) rApply(cancel, e, []);
    });
  }
  if (M.workers && WorkerP && cloneAll && !isWorker) {
    hookMethod(WorkerP, 'postMessage', (self, args, orig) => {
      const s = wmGet(unsure, self);
      if (!s) return rApply(orig, self, args);
      if (s.to) return rApply(orig, s.to, args);
      if (s.known || s.ended || !args.length) return rApply(orig, self, args);
      let box;
      try {
        const how = args[1];
        const given = how === null || how === undefined ? how : how[ITERATOR] ? how : how.transfer;
        const list = given ? listOf(given) : [];
        // the list goes along, to have what came out of it
        box = cloneAll({ __proto__: null, data: args[0], list }, { __proto__: null, transfer: each(list) });
      } catch (e) {
        if (full(e)) throw e;
        return rApply(orig, self, args); // can't be sent: the browser says it in its own words
      }
      arrPush(s.sent, box);
    });
    hookMethod(WorkerP, 'terminate', (self, args, orig) => {
      const s = wmGet(unsure, self);
      if (s) {
        s.ended = true;
        if (s.to) rApply(orig, s.to, []);
      }
      return rApply(orig, self, args);
    });
  }
  function workerTrap(t, given, nt) {
    let wrapped;
    const why = (stage, e) => {
      try {
        api.diag.worker = stage + ': ' + (e && e.name ? e.name + ': ' + e.message : '' + e);
      } catch (_) { /* ignore */ }
    };
    // No URL, or another origin's script: natively an error, which a blob: URL would hide.
    if (!given.length || typeof given[0] === 'symbol') return rConstruct(t, given, nt);
    const url = readUrl(given[0]);
    const args = [url.pass, readOptions(given[1])];
    if (!sameOriginUrl(url.text)) return startPlain(t, args, nt);
    let limits = limitsHere();
    if (mustBePlain(url, args[1], limits)) {
      why('starting the worker', 'forbidden by this page\'s security policy');
      return startPlain(t, args, nt);
    }
    const known = limits;
    if (!rules().told) limits = assume(limits, url, false);
    try {
      wrapped = wrapWorkerUrl(url.text, args[1], false, limits, known);
    } catch (e) {
      if (full(e)) throw e;
      why('preparing the worker', e);
      wrapped = null;
    }
    if (wrapped) {
      try {
        const w = startUnlessRefused(() => rConstruct(t, [trustedUrl(wrapped), args[1]], nt));
        if (!w) {
          why('starting the worker', 'forbidden by this page\'s security policy');
          return startPlain(t, args, nt);
        }
        api.workers++;
        api.live(G);
        if (rules().told) watchStart(w, moduleType(args[1]), url.text);
        else waitForPolicy(w, url.text, args[1], limits, () => workerTrap(t, args, t));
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
    // each time. The page around same-site frames keeps the list for them too: its addresses last as long as
    // any of its frames. Other tabs get a worker of their own.
    const sharedUrls = ObjCreate(null);
    const covers = (a, b) => { // was it wrapped for a policy at least as strict?
      for (const k in b) if (b[k] && !a[k]) return false;
      return true;
    };
    /** The policy a document has, as text, without its nonces: those are new in every answer, and a worker has no use for one. Null: not known yet. */
    const policyOf = (by, metas) => {
      if (!by.told) return null;
      const parts = strSplit(by.policy + metas, "'nonce-");
      for (let i = 1; i < parts.length; i++) parts[i] = 'nonce' + strSlice(parts[i], strIndexOf(parts[i], "'"));
      return arrJoin(parts, "'");
    };
    const metasHere = () => {
      const metas = rApply(docQueryAll, G.document, ['meta[http-equiv][content]']);
      let all = '';
      for (let i = 0; i < metas.length; i++) {
        if (reExec(/^\s*content-security-policy\s*$/i, rApply(getAttr, metas[i], ['http-equiv']))) all += '\n' + rApply(getAttr, metas[i], ['content']);
      }
      return all;
    };
    /** A shared worker keeps the policy of the document that started it first. Only one with the same may have it too. */
    const fits = (made, by, metas) => made.by === by || (policyOf(made.by, made.metas) !== null && policyOf(made.by, made.metas) === policyOf(by, metas));
    /**
     * The wrapped address for `key`, made here for the document `by` stands for. One that doesn't know its policy yet
     * takes what is there, and waits (below).
     */
    const sharedUrl = (by, metas, key, abs, opts, assumed, limits) => {
      const list = sharedUrls[key] || (sharedUrls[key] = []);
      for (let i = 0; i < list.length; i++) if (fits(list[i], by, metas)) return list[i];
      if (!by.told && list.length) return list[0];
      const url = wrapWorkerUrl(abs, opts, true, assumed, limits);
      if (!url) return null;
      const made = { __proto__: null, url, by, metas, limits: assumed };
      arrPush(list, made);
      return made;
    };
    const top = G.top; // the browser lets no page replace it
    const parentOf = rGOPD(G, 'parent') && rGOPD(G, 'parent').get;
    if (top === G) wmSet(api.family.shared, G, { // no more than its frames need: a page can reach the family
      __proto__: null,
      home,
      state: () => (api.off ? 'off' : api.held ? 'held' : ''),
      url: sharedUrl,
      count: (from) => { if (from !== api) api.workers++; },
    });
    const apart = rGOPD(G, 'credentialless') && rGOPD(G, 'credentialless').get; // such a frame has a storage of its own
    /** The list of the page around this frame. Not across another site's frame: the browser keeps those workers apart. */
    const pageList = () => {
      if (top === G || !parentOf || (apart && rApply(apart, G, []))) return null;
      const list = wmGet(api.family.shared, top);
      if (!list || list.home !== home || list.state() !== (api.held ? 'held' : '')) return null;
      for (let w = G, i = 0; w !== top; i++) {
        w = rApply(parentOf, w, []);
        if (i > 50 || rGetProto(w) === null) return null;
      }
      return list;
    };
    const sharedTrap = (t, given, nt) => {
      if (!given.length || typeof given[0] === 'symbol') return rConstruct(t, given, nt);
      const read = readUrl(given[0]);
      const args = [read.pass, readOptions(given[1])];
      if (!sameOriginUrl(read.text)) return startPlain(t, args, nt);
      const limits = limitsHere();
      if (mustBePlain(read, args[1], limits)) return startPlain(t, args, nt);
      const by = rules();
      const metas = metasHere();
      const early = !by.told;
      const data = early && urlPart('protocol', read.text, workerBase()) === 'data:'; // under the page's own permission
      if (early && !data && !inBrave && askWithWorker(PlainWorker)) return startPlain(t, args, nt);
      // until the policy is known: a wrapper that needs no other script of ours
      let assumed = early ? assume(limits, read, limits.load || !moduleType(args[1])) : limits;
      let made = null;
      try {
        const type = moduleType(args[1]) ? 'module ' : 'classic ';
        // One started while sites are blocked has to know it from its first line. It's another one than before then.
        const key = (api.held ? 'held ' : '') + type + urlPart('href', read.text, workerBase());
        const abs = urlPart('href', read.text, workerBase());
        if (strSlice(abs, 0, 5) !== 'data:') {
          try {
            const list = pageList();
            made = list && list.url(by, metas, key, abs, args[1], assumed, limits);
            // it listens to that page's channel: from now on the page tells it when the VPN drops or moves, also without this frame
            if (made) list.count(api);
          } catch (_) {
            made = null; // this frame's own then
          }
        }
        if (!made) made = sharedUrl(by, metas, key, read.text, args[1], assumed, limits);
        if (made) {
          const unfit = early && !covers(made.limits, assumed); // made for a page whose policy was known
          const foreign = early && made.by !== by; // the policy may turn out to be another one
          if (unfit) assumed = made.limits;
          api.workers++;
          api.live(G);
          const w = rConstruct(t, [trustedUrl(made.url), args[1]], nt);
          if (!moduleType(args[1])) docAdd(w, 'error', (e) => { tidy(e, abs); }, true); // before the page's own
          if (early && (inBrave || unfit || foreign || (!data && (assumed.types || moduleType(args[1]))))) waitWithPort(w, read.text, args[1], assumed, () => sharedTrap(t, args, t), foreign && (() => !fits(made, by, metas)));
          return w;
        }
      } catch (e) { // can't be wrapped here: the page gets its plain worker
        if (full(e)) throw e;
      }
      return startPlain(t, args, nt);
    };
    hookCtor(G, 'SharedWorker', { construct: sharedTrap });
    hookAccessor(G.SharedWorker.prototype, 'port', (self, og) => {
      const own = rApply(og, self, []);
      return wmGet(ports, self) || own;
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
        if (!isCheck(args)) api.loose++;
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
  // A shared worker belongs to no tab, and the browser asks no rule about its WebSockets: while sites are blocked, one
  // that can't reach anybody fails in its place, like a blocked one. No name can have a part of 64 letters, so nobody is asked for it.
  const NOBODY = 'x'.repeat(64) + '.invalid';
  const inShared = !!G.SharedWorkerGlobalScope;
  const instead = new WeakMap(); // such a stand-in -> the address the page gave
  function toNobody(address) {
    const part = (k) => urlPart(k, address, ctx.workerUrl || undefined);
    let scheme;
    try {
      scheme = part('protocol');
    } catch (e) {
      if (full(e)) throw e;
      return null; // no address: the browser's own error
    }
    const port = part('port');
    if (scheme === 'http:') scheme = 'ws:';
    if (scheme === 'https:') scheme = 'wss:';
    return { __proto__: null, url: scheme + '//' + NOBODY + (port ? ':' + port : '') + '/' + part('hash'), says: scheme + strSlice(part('href'), part('protocol').length) };
  }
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
        if (inShared && api.held && given.length && (name === 'WebSocket' || name === 'WebSocketStream')) {
          const address = '' + given[0];
          const to = toNobody(address);
          const failing = rConstruct(t, to ? [to.url, given[1]] : [address, given[1]], nt);
          if (to) wmSet(instead, failing, to.says);
          return failing;
        }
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
            // The browser says nothing when a page closes one itself. A page that hears of it can connect again later.
            if (s && name === 'EventSource') rApply(sto, G, [() => docDispatch(s, new EventC('error')), 0]);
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
    if (inShared && getters.url) {
      hookAccessor(P, 'url', (self, og) => {
        const own = rApply(og, self, []);
        return wmGet(instead, self) || own;
      });
    }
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
      if (!args.length) return tidied(rApply(orig, self, args));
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
      return tidied(rApply(orig, self, options ? [args[0], options] : args));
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
      if (!args.length) return tidied(rApply(orig, self, args));
      try {
        args[0] = stoppable(args[0]);
      } catch (e) {
        return refused(e);
      }
      return tidied(rApply(orig, self, args));
    });
    hookMethod(CacheP, 'addAll', (self, args, orig) => {
      if (args[0] === null || typeof args[0] !== 'object') return tidied(rApply(orig, self, args)); // the browser's own error
      const list = [];
      try {
        for (const u of args[0]) arrPush(list, stoppable(u));
      } catch (e) {
        return refused(e);
      }
      return tidied(rApply(orig, self, [each(list)]));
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
    const redirect = G.Response && G.Response.redirect;
    const first = (self, args, orig) => {
      if (args.length) args[0] = absOrRequest(args[0]);
      const r = rApply(orig, self, args);
      return orig === redirect ? r : tidied(r);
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
      if (!args.length) return tidied(rApply(orig, self, args));
      args[0] = absOrRequest(args[0]);
      const options = fetchOptions(args[0], args[1], (k, v) => (k === 'referrer' ? sender(v === undefined ? v : '' + v) : v));
      return tidied(rApply(orig, self, options ? [args[0], options] : args));
    });
    hookMethod(G.Response, 'redirect', first);
    const CacheP = G.Cache && G.Cache.prototype;
    for (const k of each(['add', 'match', 'put', 'delete'])) hookMethod(CacheP, k, first);
    hookMethod(G.CacheStorage && G.CacheStorage.prototype, 'match', first);
    for (const k of each(['matchAll', 'keys'])) { // here the address may be left out
      hookMethod(CacheP, k, (self, args, orig) => (args[0] === undefined ? tidied(rApply(orig, self, args)) : first(self, args, orig)));
    }
    hookMethod(CacheP, 'addAll', (self, args, orig) => {
      if (args[0] === null || typeof args[0] !== 'object') return tidied(rApply(orig, self, args)); // the browser's own error
      const list = [];
      try {
        for (const u of args[0]) arrPush(list, absOrRequest(u)); // once, the way the browser does it
      } catch (e) {
        return refused(e);
      }
      return tidied(rApply(orig, self, [each(list)]));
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
