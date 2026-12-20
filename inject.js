/**
 * Alibi — MAIN-world core.
 *
 * Delivered as a chrome.userScripts code string, with a function in front that makes this site's
 * config (pageScript() in lib/sitecfg.js). Frames user scripts can't reach (sandboxed, data:,
 * srcdoc) get it as a registered content script, and their config from the background via bridge.js.
 *
 * Design rules (RESEARCH.md §2):
 *  - Hooks are method-shorthand / accessor functions (no `prototype`, own keys = length,name).
 *  - Every hook calls the native original first, so illegal receivers throw native TypeErrors.
 *  - Function.prototype.toString is hooked once per realm and consults a registry shared by
 *    every realm this instance patches (main window, iframes, workers get their own copy).
 *  - Builtins used at call time are captured up-front so later page monkey-patching can't
 *    observe or break us.
 *  - The config only holds values made for this one site: a page can get at it.
 *  - The extension talks to the core over an object only the two of them hold (bridge.js). Nothing
 *    here reacts to a name or a value a page could learn.
 *    Objects of ours have no prototype, so getters on Object.prototype never see them.
 *  - Error stacks passing through hooks are scrubbed of our sourceURL marker.
 */
(function alibiBoot(BOOT_CFG) {
  'use strict';

  // ======================================================================
  // Captured builtins (this realm). Captured before any page script runs.
  // ======================================================================
  const R = Reflect;
  const rApply = R.apply;
  const rConstruct = R.construct;
  const rGOPD = R.getOwnPropertyDescriptor;
  const rGetProto = R.getPrototypeOf;
  const rSetProto = R.setPrototypeOf;
  const rawDefine = R.defineProperty;
  // prototype-less descriptor: a page's Object.prototype.get/set/value must not leak into it
  const rDefine = (o, k, d) => {
    rSetProto(d, null);
    return rawDefine(o, k, d);
  };
  const ObjCreate = Object.create;
  const ObjKeys = Object.keys;
  const FnBind = Function.prototype.bind;
  const FnCall = Function.prototype.call;
  const uncurry = (f) => rApply(FnBind, FnCall, [f]);
  const OUR_TOSTRING = Function.prototype.toString; // native, captured before any hook
  const cryptoObj = typeof crypto !== 'undefined' ? crypto : null;
  const getRandomValues = cryptoObj && cryptoObj.getRandomValues;

  const wmGet = uncurry(WeakMap.prototype.get);
  const wmSet = uncurry(WeakMap.prototype.set);
  const wmHas = uncurry(WeakMap.prototype.has);
  const wsAdd = uncurry(WeakSet.prototype.add);
  const wsHas = uncurry(WeakSet.prototype.has);
  const mapGet = uncurry(Map.prototype.get);
  const mapSet = uncurry(Map.prototype.set);
  const mapClear = uncurry(Map.prototype.clear);
  const mapSizeGet = uncurry(rGOPD(Map.prototype, 'size').get);
  const strIndexOf = uncurry(String.prototype.indexOf);
  const strSplit = uncurry(String.prototype.split);
  const strSlice = uncurry(String.prototype.slice);
  const strToLower = uncurry(String.prototype.toLowerCase);
  const strPad = uncurry(String.prototype.padStart);
  const strCharCodeAt = uncurry(String.prototype.charCodeAt);
  const strTrim = uncurry(String.prototype.trim);
  const arrJoin = uncurry(Array.prototype.join);
  const arrPush = uncurry(Array.prototype.push);
  const RegExp_ = RegExp;
  const reExec = uncurry(RegExp.prototype.exec);
  const JSONstringify = JSON.stringify;
  const JSONparse = JSON.parse;
  const isArray = Array.isArray;
  const encodeURI_ = encodeURIComponent;
  const decodeURI_ = decodeURIComponent;
  const atob_ = atob;
  const U8 = Uint8Array;
  const TD = TextDecoder;
  const tdDecode = uncurry(TextDecoder.prototype.decode);
  const CE = typeof CustomEvent === 'undefined' ? null : CustomEvent;
  const WeakRef_ = typeof WeakRef === 'undefined' ? null : WeakRef;
  const deref = WeakRef_ && uncurry(WeakRef.prototype.deref);
  // Page and workers talk about closing connections over a channel only they know the name of.
  const later = setTimeout;
  const randomName = () => {
    const r = rApply(getRandomValues, cryptoObj, [new Uint32Array(4)]);
    return 'd' + r[0] + '-' + r[1] + '-' + r[2] + '-' + r[3];
  };
  const BC = typeof BroadcastChannel === 'undefined' ? null : BroadcastChannel;
  const bcPost = BC && BC.prototype.postMessage;
  const bcClose = BC && BC.prototype.close;
  const bcOn = BC && Object.getOwnPropertyDescriptor(BC.prototype, 'onmessage').set;
  const msgData = typeof MessageEvent === 'undefined' ? null : Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data').get;
  const getDetail = CE && uncurry(rGOPD(CE.prototype, 'detail').get);
  const FE = typeof FocusEvent === 'undefined' ? null : FocusEvent;
  const relatedOf = FE && uncurry(rGOPD(FE.prototype, 'relatedTarget').get);
  const evStopNow = typeof Event === 'undefined' ? null : uncurry(Event.prototype.stopImmediatePropagation);
  const docAdd = uncurry(EventTarget.prototype.addEventListener);
  const docRemove = uncurry(EventTarget.prototype.removeEventListener);
  const docDispatch = uncurry(EventTarget.prototype.dispatchEvent);

  /** Deep copy without prototypes (arrays too: their toJSON lookup must not reach the page). */
  function bare(v) {
    if (v === null || typeof v !== 'object') return v;
    let out;
    if (isArray(v)) {
      out = [];
      for (let i = 0; i < v.length; i++) arrPush(out, bare(v[i]));
      rSetProto(out, null);
    } else {
      out = ObjCreate(null);
      const ks = ObjKeys(v);
      for (let i = 0; i < ks.length; i++) out[ks[i]] = bare(v[ks[i]]);
    }
    return out;
  }
  const MathFloor = Math.floor;
  const MathImul = Math.imul;
  const MathAbs = Math.abs;
  const isView = ArrayBuffer.isView;

  const MARK = 'alibi-core';
  const MAX_NOISE_PIXELS = 1 << 20; // skip noise on huge canvases (games, editors)

  // Shared by every Alibi in this site's frames: the texts their hooks show, and the realms
  // (Function.prototype objects) one of them patched already.
  const makeFamily = () => ({ __proto__: null, registries: [], patched: new WeakSet() });

  /** Find the object in o's prototype chain that owns `k` (worker/window globals). */
  function findOwner(o, k) {
    for (let depth = 0; o !== null && o !== undefined && depth < 20; depth++) {
      if (rGOPD(o, k)) return o;
      o = rGetProto(o);
    }
    return null;
  }

  // ======================================================================
  // Hashing
  // ======================================================================
  function hashStr(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= strCharCodeAt(s, i);
      h = MathImul(h, 0x01000193);
    }
    return h >>> 0;
  }
  function mix(a, b) {
    let h = (a ^ MathImul(b | 0, 0x9e3779b1)) >>> 0;
    h ^= h >>> 16;
    h = MathImul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = MathImul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }
  function hex64(seed, str) {
    let out = '';
    let h = mix(seed, hashStr(str));
    for (let i = 0; i < 8; i++) {
      h = mix(h, i + 1);
      out += strPad((h >>> 0).toString(16), 8, '0');
    }
    return out;
  }

  // ======================================================================
  // Stack scrubbing
  // ======================================================================
  // Put in front of a worker's own code, this core has no name of its own there: it's the first
  // OWN_LINES lines of that script.
  const OWN_LINES = (BOOT_CFG && typeof BOOT_CFG !== 'function' && BOOT_CFG.ownLines) || 0;
  const OWN_URL = OWN_LINES ? location.href : '';
  const LINE_RE = /:(\d+):\d+\)?$/;
  const isOurs = (line) => {
    if (strIndexOf(line, MARK) !== -1) return true;
    if (!OWN_LINES || strIndexOf(line, OWN_URL) === -1) return false;
    const m = reExec(LINE_RE, line);
    return !!m && +m[1] <= OWN_LINES;
  };
  // A page can have the browser hand it the stack as objects (Error.prepareStackTrace), where taking
  // lines out of the text doesn't help. These read such an object, whatever the page does to them.
  let siteUrl = null;
  let siteLine = null;
  try {
    const was = rGOPD(Error, 'prepareStackTrace');
    let sites = null;
    rDefine(Error, 'prepareStackTrace', { value: (_, l) => { sites = l; return ''; }, configurable: true, writable: true });
    void new Error('').stack;
    if (was) rDefine(Error, 'prepareStackTrace', was);
    else delete Error.prepareStackTrace;
    const proto = rGetProto(sites[0]);
    siteUrl = uncurry(proto.getScriptNameOrSourceURL);
    siteLine = uncurry(proto.getLineNumber);
  } catch (_) { /* not V8's */ }
  const captureStack = Error.captureStackTrace;
  const isOurSite = (site) => isOurs(`${siteUrl(site)}:${siteLine(site)}:1`);

  /**
   * Take Alibi out of an error's stack. `hook` is the function the page called.
   * An error the browser threw at once has Alibi's frames on top and the page's below: the browser
   * takes the stack again from the page's side, so it is as long and as lazily made as without Alibi.
   * One from page code that ran in between (an argument's toString) only loses Alibi's frames.
   */
  function scrub(e, ErrorC, hook) {
    try {
      if (e === null || typeof e !== 'object') return e;
      const take = (onTop) => {
        if (!onTop || !hook || !ErrorC) return false;
        captureStack(e, hook);
        return true;
      };
      const was = siteUrl && ErrorC && rGOPD(ErrorC, 'prepareStackTrace');
      const own = was && (was.get ? rApply(was.get, ErrorC, []) : was.value);
      if (typeof own === 'function' && (was.configurable || was.writable)) {
        let onTop = false;
        const stand = (err, sites) => {
          const kept = [];
          let top = 0;
          for (let i = 0; i < sites.length; i++) if (!isOurSite(sites[i])) arrPush(kept, sites[i]); else if (!kept.length) top++;
          onTop = top > 0 && top + kept.length === sites.length;
          return onTop && hook ? '' : rApply(own, ErrorC, [err, kept]);
        };
        rDefine(ErrorC, 'prepareStackTrace', was.configurable ? { value: stand, configurable: true, writable: true, enumerable: was.enumerable } : { value: stand });
        try { void e.stack; } finally { rDefine(ErrorC, 'prepareStackTrace', was); }
        take(onTop);
        return e;
      }
      const s = e.stack;
      if (typeof s !== 'string') return e;
      const lines = strSplit(s, '\n');
      const kept = [];
      let frames = 0; // of the page, above the last one of Alibi's
      let onTop = false;
      for (let i = 0; i < lines.length; i++) {
        if (isOurs(lines[i])) onTop = frames === 0;
        else {
          if (strSlice(lines[i], 0, 7) === '    at ') frames++;
          arrPush(kept, lines[i]);
        }
      }
      if (kept.length < lines.length && !take(onTop)) e.stack = arrJoin(kept, '\n');
    } catch (_) { /* ignore */ }
    return e;
  }

  // ======================================================================
  // The core. Patches one realm `G` (window, iframe window, or worker global).
  // ======================================================================
  function alibiCore(cfg, G, ctx) {
    ctx = ctx || ObjCreate(null);
    let FP;
    try {
      FP = G.Function.prototype; // throws for cross-origin windows
    } catch (_) {
      return null;
    }
    const api = ctx.api || makeApi(cfg, ctx.link, ctx.family);
    const ErrorC = G.Error;
    if (!ctx.redo && wsHas(api.family.patched, FP)) return null; // by this one, or by the page above
    wsAdd(api.family.patched, FP);
    if (ctx.link) api.serve(ctx.link, G);

    const registry = api.registry;
    const M = cfg.modules || ObjCreate(null);
    const isWorker = typeof G.document === 'undefined';
    const site = cfg.site;
    const SEED = cfg.seed;

    // ---------- realm-native helpers ----------
    const realmToString = FP.toString;
    const realmJSONparse = G.JSON.parse;
    const toRealm = (v) => rApply(realmJSONparse, G.JSON, [JSONstringify(v)]);
    const realmFreeze = G.Object.freeze;

    function nativeSrc(fn) {
      // A function we already wrapped (hooks can stack): report the original native source.
      const regs = api.family.registries;
      for (let i = 0; i < regs.length; i++) {
        const s = wmGet(regs[i], fn);
        if (s !== undefined) return s;
      }
      return rApply(realmToString, fn, []);
    }
    function finalize(wrapper, orig) {
      wmSet(registry, wrapper, nativeSrc(orig));
      try {
        rDefine(wrapper, 'length', { value: orig.length, writable: false, enumerable: false, configurable: true });
      } catch (_) { /* ignore */ }
      try {
        rSetProto(wrapper, rGetProto(orig)); // re-parent into the target realm's Function.prototype
      } catch (_) { /* ignore */ }
      return wrapper;
    }

    // A frame that waits for its values keeps a log, so that settle() can do all of this again with
    // the real ones: every change to undo, and for every hook a way to give it new insides. A hook
    // the page took meanwhile is then the same function, and answers like all others.
    const log = ctx.log || null;
    const change = (target, key, d) => {
      if (log) arrPush(log.changes, { __proto__: null, target, key, before: rGOPD(target, key), after: d });
      rDefine(target, key, d);
    };
    /** The hook made here the first time, with new insides; null when there is none. */
    const again = (target, key, kind, impl, orig) => {
      if (!ctx.redo) return null;
      for (let i = 0; i < ctx.redo.hooks.length; i++) {
        const h = ctx.redo.hooks[i];
        if (h.used || h.target !== target || h.key !== key || h.kind !== kind) continue;
        h.used = true;
        h.set(impl, orig);
        return h.hook;
      }
      return null;
    };
    const remember = (target, key, kind, hook, set) => {
      if (log) arrPush(log.hooks, { __proto__: null, target, key, kind, hook, set, used: false });
      return hook;
    };

    /** impl(thisArg, argsArray, orig) */
    function hookMethod(target, key, impl) {
      if (!target) return null;
      const d = rGOPD(target, key);
      if (!d || typeof d.value !== 'function') return null;
      const orig = d.value;
      let w = again(target, key, 'call', impl, orig);
      if (!w) {
        let run = impl;
        let base = orig;
        w = {
          [key](...args) {
            try {
              return run(this, args, base);
            } catch (e) {
              throw scrub(e, ErrorC, w);
            }
          },
        }[key];
        finalize(w, orig);
        remember(target, key, 'call', w, (f, o) => {
          run = f || ((self, args, native) => rApply(native, self, args));
          base = o || base;
        });
      }
      change(target, key, { value: w, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable });
      return orig;
    }

    /** get(thisArg, origGet), set(thisArg, value, origSet) */
    function hookAccessor(target, key, get, set) {
      if (!target) return null;
      const d = rGOPD(target, key);
      if (!d || (get && typeof d.get !== 'function') || (set && typeof d.set !== 'function')) return null;
      const nd = { enumerable: d.enumerable, configurable: d.configurable, get: d.get, set: d.set };
      if (get) {
        const og = d.get;
        nd.get = again(target, key, 'get', get, og);
        if (!nd.get) {
          let run = get;
          let base = og;
          nd.get = rGOPD({
            get [key]() {
              try {
                return run(this, base);
              } catch (e) {
                throw scrub(e, ErrorC, nd.get);
              }
            },
          }, key).get;
          finalize(nd.get, og);
          remember(target, key, 'get', nd.get, (f, o) => {
            run = f || ((self, native) => rApply(native, self, []));
            base = o || base;
          });
        }
      }
      if (set) {
        const os = d.set;
        nd.set = again(target, key, 'set', set, os);
        if (!nd.set) {
          let run = set;
          let base = os;
          nd.set = rGOPD({
            set [key](v) {
              try {
                run(this, v, base);
              } catch (e) {
                throw scrub(e, ErrorC, nd.set);
              }
            },
          }, key).set;
          finalize(nd.set, os);
          remember(target, key, 'set', nd.set, (f, o) => {
            run = f || ((self, v, native) => { rApply(native, self, [v]); });
            base = o || base;
          });
        }
      }
      change(target, key, nd);
      return d;
    }

    /** Getter returning `value` after validating the receiver with the native getter. */
    function spoofGetter(target, key, value) {
      return hookAccessor(target, key, (self, og) => {
        rApply(og, self, []);
        return value;
      });
    }

    /** Wrap a constructor with a Proxy (only for ctors that need argument rewriting). */
    function hookCtor(owner, key, traps) {
      if (!owner) return null;
      const d = rGOPD(owner, key);
      if (!d || typeof d.value !== 'function') return null;
      const Orig = d.value;
      let P = again(owner, key, 'new', traps, Orig);
      if (!P) {
        const handler = ObjCreate(null);
        const use = (x) => {
          delete handler.construct;
          delete handler.apply;
          if (x && x.construct) {
            handler.construct = function (t, args, nt) {
              try {
                return x.construct(t, args, nt);
              } catch (e) {
                throw scrub(e, ErrorC, handler.construct);
              }
            };
          }
          if (x && x.apply) {
            handler.apply = function (t, self, args) {
              try {
                return x.apply(t, self, args);
              } catch (e) {
                throw scrub(e, ErrorC, handler.apply);
              }
            };
          }
        };
        use(traps);
        P = new Proxy(Orig, handler);
        wmSet(registry, P, nativeSrc(Orig));
        remember(owner, key, 'new', P, use);
      }
      change(owner, key, { value: P, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable });
      try {
        const pd = rGOPD(Orig.prototype, 'constructor');
        if (pd && pd.value === Orig) change(Orig.prototype, 'constructor', { ...pd, value: P });
      } catch (_) { /* ignore */ }
      return Orig;
    }

    // Captured realm builtins used inside hooks at call time.
    const pThen = G.Promise.prototype.then;
    const then = (p, f) => rApply(pThen, p, [f]);

    // ==================================================================
    // 1. Function.prototype.toString (stealth core) — always first.
    // ==================================================================
    hookMethod(FP, 'toString', (self, args, orig) => {
      if (self !== null && (typeof self === 'function' || typeof self === 'object')) {
        const regs = api.family.registries;
        for (let i = 0; i < regs.length; i++) {
          const s = wmGet(regs[i], self);
          if (s !== undefined) return s;
        }
      }
      return rApply(orig, self, args);
    });

    // ==================================================================
    // 2. Navigator & UA-CH
    // ==================================================================
    const NAVP = (G.Navigator || G.WorkerNavigator || {}).prototype;
    const nav = cfg.nav || {};
    if (M.navigator && NAVP) {
      if (nav.userAgent) spoofGetter(NAVP, 'userAgent', nav.userAgent);
      if (nav.appVersion) spoofGetter(NAVP, 'appVersion', nav.appVersion);
      if (nav.platform) spoofGetter(NAVP, 'platform', nav.platform);
      if (nav.hardwareConcurrency) spoofGetter(NAVP, 'hardwareConcurrency', nav.hardwareConcurrency);
      if (nav.deviceMemory && rGOPD(NAVP, 'deviceMemory')) spoofGetter(NAVP, 'deviceMemory', nav.deviceMemory);
      if (nav.maxTouchPoints !== null && nav.maxTouchPoints !== undefined) spoofGetter(NAVP, 'maxTouchPoints', nav.maxTouchPoints);
      if (rGOPD(NAVP, 'webdriver')) spoofGetter(NAVP, 'webdriver', false);

      if (nav.languages && nav.languages.length) {
        // Native returns the SAME frozen array until a languagechange event.
        let langs = realmFreeze(toRealm(nav.languages));
        hookAccessor(NAVP, 'languages', (self, og) => {
          rApply(og, self, []);
          return langs;
        });
        hookAccessor(NAVP, 'language', (self, og) => {
          rApply(og, self, []);
          return langs[0];
        });
        api.can.languages = true;
        arrPush(api.movers, (to) => { if (to.languages && to.languages.length) langs = realmFreeze(toRealm(to.languages)); });
      }

      const UAD = G.NavigatorUAData && G.NavigatorUAData.prototype;
      const ud = nav.uaData;
      if (UAD && ud) {
        spoofGetter(UAD, 'platform', ud.platform);
        hookMethod(UAD, 'getHighEntropyValues', (self, args, orig) =>
          then(rApply(orig, self, args), (res) => {
            if ('platform' in res) res.platform = ud.platform;
            if ('platformVersion' in res) res.platformVersion = ud.platformVersion;
            if ('architecture' in res) res.architecture = ud.architecture;
            if ('bitness' in res) res.bitness = ud.bitness;
            if ('model' in res) res.model = ud.model;
            if ('wow64' in res) res.wow64 = ud.wow64;
            if ('formFactors' in res) res.formFactors = toRealm(ud.formFactors);
            return res;
          }),
        );
        hookMethod(UAD, 'toJSON', (self, args, orig) => {
          const r = rApply(orig, self, args);
          r.platform = ud.platform;
          return r;
        });
      }
    }

    // ==================================================================
    // 3. Canvas 2D / OffscreenCanvas — deterministic, sparse, content-keyed noise
    // ==================================================================
    // Idempotent: every decision depends only on bits we never modify (the upper 7 bits of RGB
    // and alpha), and the chosen LSB is SET, not flipped. Reading, repainting and reading again
    // (CreepJS / TZP "canvas noise" test) therefore returns identical pixels, like real hardware.
    // Each decision uses only the pixel's absolute position and its own upper bits, never its
    // neighbours, so a 1px read, a sub-rect read and a full read always agree.
    function noisePixels(data, width, x0, y0) {
      const n = data.length;
      if (!width) return;
      for (let i = 0; i < n; i += 4) {
        if (data[i + 3] !== 255) continue; // blank/semi-transparent: premultiplication would not round-trip
        const p = i >> 2;
        const x = x0 + (p % width);
        const y = y0 + ((p / width) | 0);
        let h = mix(SEED ^ 0x5bd1e995, (x * 73856093) ^ (y * 19349663));
        if ((h & 0xff) > 5) continue; // ~2.3% of pixels are candidates; half of those change
        const v = ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) & 0xfefefe;
        h = mix(h, v);
        const c = (h >>> 8) % 3;
        data[i + c] = (data[i + c] & 0xfe) | ((h >>> 12) & 1); // set (not flip) the LSB
      }
    }

    // Same noise for getImageData(…, { pixelFormat: 'rgba-float16' }): values are 0…1 instead of
    // 0…255. Decisions use the 8-bit value, so both formats tell the same story about a pixel.
    function noiseFloatPixels(data, width, x0, y0) {
      const px = [0, 0, 0, 255];
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] !== 1) continue;
        let ok = true;
        for (let c = 0; c < 3; c++) {
          px[c] = MathFloor(data[i + c] * 255 + 0.5);
          if (!(px[c] >= 0 && px[c] <= 255)) ok = false; // outside sRGB: no 8-bit counterpart
        }
        if (!ok) continue;
        const p = i >> 2;
        const r = px[0], g = px[1], b = px[2];
        noisePixels(px, 1, x0 + (p % width), y0 + ((p / width) | 0));
        const c = px[0] !== r ? 0 : px[1] !== g ? 1 : px[2] !== b ? 2 : -1;
        if (c < 0) continue;
        const old = c === 0 ? r : c === 1 ? g : b;
        const v = data[i + c];
        // An 8-bit canvas reads back as exactly n/255; keep the extra precision of a float canvas.
        data[i + c] = MathAbs(v - old / 255) < 0.00025 ? px[c] / 255 : v + (px[c] - old) / 255;
      }
    }

    if (M.canvas) {
      const C2D = G.CanvasRenderingContext2D && G.CanvasRenderingContext2D.prototype;
      const OC = G.OffscreenCanvas;
      const OC2D = G.OffscreenCanvasRenderingContext2D && G.OffscreenCanvasRenderingContext2D.prototype;
      const HCE = G.HTMLCanvasElement && G.HTMLCanvasElement.prototype;

      const ocGetContext = OC && OC.prototype.getContext;
      const oc2dGetImageData = OC2D && OC2D.getImageData;
      const oc2dPut = OC2D && OC2D.putImageData;
      const oc2dDraw = OC2D && OC2D.drawImage;
      const c2dGetImageData = C2D && C2D.getImageData;
      const c2dPut = C2D && C2D.putImageData;
      const c2dDraw = C2D && C2D.drawImage;
      const hceGetContext = HCE && HCE.getContext;
      const hceW = HCE && rGOPD(HCE, 'width').get;
      const hceH = HCE && rGOPD(HCE, 'height').get;
      const ocW = OC && rGOPD(OC.prototype, 'width').get;
      const ocH = OC && rGOPD(OC.prototype, 'height').get;
      const docCreate = G.Document && G.Document.prototype.createElement;
      const doc = G.document;

      // Only "rendered" content gets noise. Solid axis-aligned fills read back exactly on every
      // real GPU, and CreepJS compares drawn fillRect colours with 1px reads, so a canvas that
      // only ever received plain fillRect/putImageData stays exact. Text, curves, images,
      // gradients, shadows and transparency are where real hardware differs: those mark the
      // canvas as noisy. Canvases with a non-2D context (WebGL, bitmaprenderer) always count.
      const noisy = new WeakSet(); // canvases (HTML or Offscreen)
      const twoD = new WeakSet(); // canvases with a 2D context
      const c2dCanvas = C2D && rGOPD(C2D, 'canvas').get;
      const oc2dCanvas = OC2D && rGOPD(OC2D, 'canvas').get;
      const canvasOf = (ctx) => {
        try {
          return rApply(c2dCanvas, ctx, []);
        } catch (_) {
          try {
            return rApply(oc2dCanvas, ctx, []);
          } catch (__) {
            return null;
          }
        }
      };
      const markNoisy = (ctx) => {
        const cv = canvasOf(ctx);
        if (cv) wsAdd(noisy, cv);
      };
      const wantsNoise = (cv) => wsHas(noisy, cv) || !wsHas(twoD, cv);
      const RENDER_OPS = ['fillText', 'strokeText', 'drawImage', 'fill', 'stroke', 'drawFocusIfNeeded'];
      for (const P of [C2D, OC2D]) {
        if (!P) continue;
        for (const k of RENDER_OPS) {
          if (typeof P[k] === 'function') {
            hookMethod(P, k, (self, args, orig) => {
              const r = rApply(orig, self, args);
              markNoisy(self);
              return r;
            });
          }
        }
        const fsGet = rGOPD(P, 'fillStyle').get;
        const ssGet = rGOPD(P, 'strokeStyle').get;
        const gaGet = rGOPD(P, 'globalAlpha').get;
        const sbGet = rGOPD(P, 'shadowBlur').get;
        const trGet = P.getTransform;
        const plain = (self, styleGet) => {
          if (typeof rApply(styleGet, self, []) !== 'string') return false; // gradient / pattern
          if (rApply(gaGet, self, []) !== 1 || rApply(sbGet, self, []) !== 0) return false;
          if (trGet) {
            const m = rApply(trGet, self, []);
            if (m.b !== 0 || m.c !== 0) return false; // rotated/skewed: anti-aliased edges
          }
          return true;
        };
        for (const [k, sg] of [['fillRect', fsGet], ['strokeRect', ssGet]]) {
          hookMethod(P, k, (self, args, orig) => {
            const r = rApply(orig, self, args);
            if (k === 'strokeRect' || !plain(self, sg)) markNoisy(self);
            return r;
          });
        }
      }
      for (const [P, gc] of [[HCE, hceGetContext], [OC && OC.prototype, ocGetContext]]) {
        if (!P || !gc) continue;
        hookMethod(P, 'getContext', (self, args, orig) => {
          const ctx = rApply(orig, self, args);
          if (ctx && ('' + args[0]) === '2d') wsAdd(twoD, self);
          return ctx;
        });
      }

      // Make a noised copy of `src` as an HTMLCanvasElement (sync) or OffscreenCanvas.
      function noisedCopyHTML(src, w, h) {
        const c = rApply(docCreate, doc, ['canvas']);
        c.width = w;
        c.height = h;
        const cx = rApply(hceGetContext, c, ['2d']);
        rApply(c2dDraw, cx, [src, 0, 0]);
        const id = rApply(c2dGetImageData, cx, [0, 0, w, h]);
        noisePixels(id.data, w, 0, 0);
        rApply(c2dPut, cx, [id, 0, 0]);
        return c;
      }
      function noisedCopyOffscreen(src, w, h) {
        const c = new OC(w, h);
        const cx = rApply(ocGetContext, c, ['2d']);
        rApply(oc2dDraw, cx, [src, 0, 0]);
        const id = rApply(oc2dGetImageData, cx, [0, 0, w, h]);
        noisePixels(id.data, w, 0, 0);
        rApply(oc2dPut, cx, [id, 0, 0]);
        return c;
      }

      if (HCE && doc) {
        const exportHook = (self, args, orig) => {
          const w = rApply(hceW, self, []); // validates receiver
          const h = rApply(hceH, self, []);
          if (!w || !h || w * h > MAX_NOISE_PIXELS || !wantsNoise(self)) return rApply(orig, self, args);
          let copy;
          try {
            copy = noisedCopyHTML(self, w, h);
          } catch (_) {
            return rApply(orig, self, args); // tainted canvas etc. -> native error/behaviour
          }
          return rApply(orig, copy, args);
        };
        hookMethod(HCE, 'toDataURL', exportHook);
        hookMethod(HCE, 'toBlob', exportHook);
      }
      if (OC) {
        hookMethod(OC.prototype, 'convertToBlob', (self, args, orig) => {
          const w = rApply(ocW, self, []);
          const h = rApply(ocH, self, []);
          if (!w || !h || w * h > MAX_NOISE_PIXELS || !wantsNoise(self)) return rApply(orig, self, args);
          let copy;
          try {
            copy = noisedCopyOffscreen(self, w, h);
          } catch (_) {
            return rApply(orig, self, args);
          }
          return rApply(orig, copy, args);
        });
      }
      const gidHook = (self, args, orig) => {
        const id = rApply(orig, self, args);
        const cv = canvasOf(self);
        if (cv && wsHas(noisy, cv) && id.width * id.height <= MAX_NOISE_PIXELS) {
          const px = id.data;
          (px.BYTES_PER_ELEMENT === 1 ? noisePixels : noiseFloatPixels)(px, id.width, args[0] | 0, args[1] | 0);
        }
        return id;
      };
      if (C2D) hookMethod(C2D, 'getImageData', gidHook);
      if (OC2D) hookMethod(OC2D, 'getImageData', gidHook);
    }

    // ==================================================================
    // 4. WebGL — vendor/renderer + readPixels noise
    // ==================================================================
    if (M.webgl) {
      const gpu = cfg.gpu;
      for (const name of ['WebGLRenderingContext', 'WebGL2RenderingContext']) {
        const P = G[name] && G[name].prototype;
        if (!P) continue;
        if (gpu) {
          hookMethod(P, 'getParameter', (self, args, orig) => {
            const r = rApply(orig, self, args);
            if (typeof r === 'string') {
              if (args[0] === 0x9245) return gpu.vendor; // UNMASKED_VENDOR_WEBGL
              if (args[0] === 0x9246) return gpu.renderer; // UNMASKED_RENDERER_WEBGL
            }
            return r;
          });
        }
        if (M.canvas) {
          hookMethod(P, 'readPixels', (self, args, orig) => {
            const r = rApply(orig, self, args);
            const px = args[6];
            if (
              px && isView(px) && px.BYTES_PER_ELEMENT === 1 &&
              args[4] === 0x1908 /* RGBA */ && args[5] === 0x1401 /* UNSIGNED_BYTE */ &&
              (args[2] * args[3]) <= MAX_NOISE_PIXELS
            ) {
              noisePixels(px, args[2] | 0, args[0] | 0, args[1] | 0);
            }
            return r;
          });
        }
      }
    }

    // ==================================================================
    // 5. Audio — the last bit of synthesized samples, like the canvas pattern
    // ==================================================================
    // Only sound the audio engine computed itself (an oscillator or a compressor is involved) gets
    // it: those results differ between computers anyway. Sound a page already knows (its own buffers,
    // constants, silence) must come back exactly, or playing it back would expose us. The bit
    // depends on the sample's value, so equal samples stay equal and a second pass changes nothing.
    if (M.audio && G.AudioBuffer) {
      const AB = G.AudioBuffer.prototype;
      const abGetChannelData = AB.getChannelData;
      const abChannels = rGOPD(AB, 'numberOfChannels').get;
      const noised = new WeakSet();
      const rendered = new WeakSet(); // buffers a synthesizing OfflineAudioContext produced
      const synth = new WeakSet(); // contexts with an oscillator or a compressor
      const f32 = new Float32Array(1);
      const u32 = new Uint32Array(f32.buffer);
      const noiseSamples = (d) => {
        for (let i = 0; i < d.length; i++) {
          f32[0] = d[i];
          const bits = u32[0];
          if ((bits & 0xff) === 0 || (bits & 0x7f800000) === 0x7f800000) continue; // round values, silence, infinity
          const h = mix(SEED ^ 0x27d4eb2f, (bits & 0x7ffffffe) | 0); // without the sign: waves stay symmetric
          u32[0] = (bits & ~1) | ((h >>> 9) & 1);
          d[i] = f32[0];
        }
      };
      const BAC = G.BaseAudioContext && G.BaseAudioContext.prototype;
      for (const name of ['Oscillator', 'DynamicsCompressor']) {
        if (BAC) {
          hookMethod(BAC, 'create' + name, (self, args, orig) => {
            const node = rApply(orig, self, args);
            wsAdd(synth, self);
            return node;
          });
        }
        hookCtor(G, name + 'Node', {
          construct: (t, args, nt) => {
            const node = rConstruct(t, args, nt);
            wsAdd(synth, args[0]);
            return node;
          },
        });
      }
      const markRendered = (ctxt, b) => {
        if (b && typeof b === 'object' && wsHas(synth, ctxt)) wsAdd(rendered, b);
        return b;
      };
      const evTarget = rGOPD(G.Event.prototype, 'target').get;
      const OACE = G.OfflineAudioCompletionEvent && G.OfflineAudioCompletionEvent.prototype;
      if (OACE) {
        hookAccessor(OACE, 'renderedBuffer', (self, og) => {
          const b = rApply(og, self, []);
          const target = rApply(evTarget, self, []);
          return target ? markRendered(target, b) : b;
        });
      }
      const OAC = G.OfflineAudioContext && G.OfflineAudioContext.prototype;
      if (OAC) {
        hookMethod(OAC, 'startRendering', (self, args, orig) => {
          const p = rApply(orig, self, args);
          return p && typeof p.then === 'function' ? then(p, (b) => markRendered(self, b)) : p;
        });
      }
      function ensureNoised(buf) {
        if (!wsHas(rendered, buf) || wsHas(noised, buf)) return;
        wsAdd(noised, buf);
        const ch = rApply(abChannels, buf, []);
        for (let c = 0; c < ch; c++) noiseSamples(rApply(abGetChannelData, buf, [c]));
      }
      hookMethod(AB, 'getChannelData', (self, args, orig) => {
        const r = rApply(orig, self, args); // validates receiver + channel index
        ensureNoised(self);
        return r;
      });
      hookMethod(AB, 'copyFromChannel', (self, args, orig) => {
        rApply(abChannels, self, []);
        ensureNoised(self);
        return rApply(orig, self, args);
      });
      const AN = G.AnalyserNode && G.AnalyserNode.prototype;
      const nodeContext = G.AudioNode && rGOPD(G.AudioNode.prototype, 'context').get;
      if (AN && nodeContext) {
        for (const k of ['getFloatFrequencyData', 'getFloatTimeDomainData']) {
          hookMethod(AN, k, (self, args, orig) => {
            const r = rApply(orig, self, args);
            const out = args[0];
            if (out && isView(out) && wsHas(synth, rApply(nodeContext, self, []))) noiseSamples(out);
            return r;
          });
        }
      }
    }

    // ==================================================================
    // 6. DOMRect — sub-pixel, value-keyed offsets (same geometry => same offset)
    // ==================================================================
    if (M.rects && G.DOMRect) {
      const DR = G.DOMRect.prototype;
      const setX = rGOPD(DR, 'x').set;
      const setY = rGOPD(DR, 'y').set;
      const setW = rGOPD(DR, 'width').set;
      const setH = rGOPD(DR, 'height').set;
      const getX = rGOPD(G.DOMRectReadOnly.prototype, 'x').get;
      const getY = rGOPD(G.DOMRectReadOnly.prototype, 'y').get;
      const getW = rGOPD(G.DOMRectReadOnly.prototype, 'width').get;
      const getH = rGOPD(G.DOMRectReadOnly.prototype, 'height').get;
      const off = (v, salt) => {
        if (!v) return v;
        const h = mix(SEED ^ salt, (v * 1000) | 0);
        return v + ((h % 2001) - 1000) * 1e-6; // ±0.001px
      };
      function noiseRect(r) {
        rApply(setX, r, [off(rApply(getX, r, []), 0x11)]);
        rApply(setY, r, [off(rApply(getY, r, []), 0x22)]);
        rApply(setW, r, [off(rApply(getW, r, []), 0x33)]);
        rApply(setH, r, [off(rApply(getH, r, []), 0x44)]);
        return r;
      }
      const one = (self, args, orig) => noiseRect(rApply(orig, self, args));
      const list = (self, args, orig) => {
        const l = rApply(orig, self, args);
        for (let i = 0; i < l.length; i++) noiseRect(l[i]);
        return l;
      };
      for (const P of [G.Element && G.Element.prototype, G.Range && G.Range.prototype]) {
        if (!P) continue;
        hookMethod(P, 'getBoundingClientRect', one);
        hookMethod(P, 'getClientRects', list);
      }
    }

    // ==================================================================
    // 7. Screen (opt-in) + matchMedia device queries
    // ==================================================================
    const S = cfg.screen;
    if (M.screen && S && G.Screen && !isWorker) {
      let fits = true;
      if (!S.real) try {
        // A maximized window on Windows overhangs the screen by a few pixels (e.g. 1922 on 1920).
        fits = G.outerWidth <= S.width + 64 && G.outerHeight <= S.height + 64;
      } catch (_) { /* ignore */ }
      // Brave answers screen.* from an internal handler that bypasses Screen.prototype (the
      // native getter even rejects window.screen as receiver). Hooks can't win there, and
      // instance-level overrides are flagged by lie detectors, so leave screen to the browser.
      if (fits) {
        try {
          rApply(rGOPD(G.Screen.prototype, 'width').get, G.screen, []);
        } catch (_) {
          fits = false;
        }
      }
      if (fits) {
        const SP = G.Screen.prototype;
        spoofGetter(SP, 'width', S.width);
        spoofGetter(SP, 'height', S.height);
        spoofGetter(SP, 'availWidth', S.availWidth);
        spoofGetter(SP, 'availHeight', S.availHeight);
        if (rGOPD(SP, 'availLeft')) spoofGetter(SP, 'availLeft', S.availLeft);
        if (rGOPD(SP, 'availTop')) spoofGetter(SP, 'availTop', S.availTop);
        spoofGetter(SP, 'colorDepth', S.colorDepth);
        spoofGetter(SP, 'pixelDepth', S.colorDepth);
        spoofGetter(findOwner(G, 'devicePixelRatio'), 'devicePixelRatio', S.dpr);

        const MQL = G.MediaQueryList && G.MediaQueryList.prototype;
        const originalQuery = new WeakMap();
        const TRUE_Q = '(min-width: 0px)';
        const FALSE_Q = '(max-width: 0.001px)';
        const DEV_RE = /\(\s*(min-|max-)?(-webkit-)?(min-|max-)?(device-width|device-height|device-pixel-ratio|resolution|device-aspect-ratio)\s*:\s*([^)]+)\)/gi;
        const cmp = (pref, a, b) => (pref === 'min-' ? a >= b - 1e-6 : pref === 'max-' ? a <= b + 1e-6 : MathAbs(a - b) < 1e-6);
        function evalFeature(pref, feat, raw) {
          raw = strToLower(raw.trim());
          if (feat === 'device-width') return cmp(pref, S.width, parseFloat(raw));
          if (feat === 'device-height') return cmp(pref, S.height, parseFloat(raw));
          if (feat === 'device-pixel-ratio') return cmp(pref, S.dpr, parseFloat(raw));
          if (feat === 'resolution') {
            const v = parseFloat(raw);
            const dppx = raw.endsWith('dpi') ? v / 96 : raw.endsWith('dpcm') ? v / 37.7952756 : v;
            return cmp(pref, S.dpr, dppx);
          }
          if (feat === 'device-aspect-ratio') {
            const m = reExec(/^(\d+)\s*\/\s*(\d+)$/, raw);
            return m ? cmp(pref, S.width / S.height, +m[1] / +m[2]) : false;
          }
          return false;
        }
        if (MQL) {
          hookMethod(findOwner(G, 'matchMedia'), 'matchMedia', (self, args, orig) => {
            const q = '' + args[0];
            let changed = false;
            const rewritten = q.replace(DEV_RE, (all, p1, wk, p2, feat, val) => {
              changed = true;
              return evalFeature(p1 || p2 || '', strToLower(feat), val) ? TRUE_Q : FALSE_Q;
            });
            const mql = rApply(orig, self, changed ? [rewritten] : args);
            if (changed) wmSet(originalQuery, mql, q);
            return mql;
          });
          hookAccessor(MQL, 'media', (self, og) => {
            const r = rApply(og, self, []);
            const q = wmGet(originalQuery, self);
            return q === undefined ? r : q;
          });
        }
      }
    }

    // ==================================================================
    // 8. Timezone (Date, Intl, Temporal) — only if it differs from the real zone
    // ==================================================================
    const NDTF = G.Intl && G.Intl.DateTimeFormat; // original, captured before Intl hooks
    let T = M.timezone ? cfg.timezone : null;
    // The background already drops T when it equals the real zone. Only fall back to asking the
    // page's Intl when that info is missing: another extension (e.g. a VPN's "time warp") may
    // already have made Intl report T while Date still runs on the real zone.
    if (T && NDTF && !cfg.tzChecked) {
      try {
        if (new NDTF().resolvedOptions().timeZone === T) T = null;
      } catch (_) { /* ignore */ }
    }
    const fieldsIn = (zone) => new NDTF('en-US', {
      timeZone: zone, hourCycle: 'h23', era: 'short',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    let F = null;
    if (T) {
      try {
        F = fieldsIn(T);
      } catch (_) {
        T = null; // invalid zone
      }
    }
    // Report the zone by the name this browser itself uses (Chrome says America/Buenos_Aires for
    // America/Argentina/Buenos_Aires, in Intl and Temporal alike), so every API gives the same name.
    if (F) {
      try {
        const own = F.resolvedOptions().timeZone;
        if (typeof own === 'string' && own) T = own;
      } catch (_) { /* keep T */ }
    }

    // Locale override (from VPN country or user setting)
    let L = M.intl && cfg.locale ? cfg.locale : null;
    if (L) {
      api.can.locale = true;
      arrPush(api.movers, (to) => { if (to.locale) L = to.locale; });
    }
    if (T) api.can.timezone = true;
    else {
      try {
        api.can.nativeZone = new NDTF().resolvedOptions().timeZone;
      } catch (_) { /* no Intl */ }
    }

    function hasOwnInChain(o, k) {
      for (let x = o, depth = 0; x !== null && x !== undefined && depth < 50; x = rGetProto(x), depth++) {
        const d = rGOPD(x, k);
        if (d) return !('value' in d) || d.value !== undefined;
      }
      return false;
    }
    function withTz(opts) {
      if (!T) return opts;
      if (opts === undefined) return { timeZone: T };
      if (opts === null || (typeof opts !== 'object' && typeof opts !== 'function')) return opts;
      if (hasOwnInChain(opts, 'timeZone')) return opts;
      return ObjCreate(opts, { timeZone: { value: T, enumerable: true, writable: true, configurable: true } });
    }

    if (T) {
      const ND = G.Date;
      const DP = ND.prototype;
      const dGetTime = DP.getTime;
      const dSetTime = DP.setTime;
      const dGetTZO = DP.getTimezoneOffset;
      const dUTC = ND.UTC;
      const dParse = ND.parse;
      const dNow = ND.now;
      const U = {};
      for (const k of ['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds']) {
        U['get' + k] = DP['getUTC' + k];
        if (k !== 'Day') U['set' + k] = DP['setUTC' + k];
      }
      const fFormatToParts = NDTF.prototype.formatToParts;
      const fResolved = NDTF.prototype.resolvedOptions;
      const getTime = (d) => rApply(dGetTime, d, []);
      const tmp = new ND(0);
      const cache = new Map();

      function offsetAt(t) {
        // minutes, local - UTC (positive east)
        if (t !== t) return NaN;
        const key = MathFloor(t / 60000);
        const hit = mapGet(cache, key);
        if (hit !== undefined) return hit;
        let v;
        try {
          const parts = rApply(fFormatToParts, F, [t]);
          let y = 0, mo = 1, d = 1, h = 0, mi = 0, s = 0, bc = false;
          for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            switch (p.type) {
              case 'year': y = +p.value; break;
              case 'month': mo = +p.value; break;
              case 'day': d = +p.value; break;
              case 'hour': h = +p.value % 24; break;
              case 'minute': mi = +p.value; break;
              case 'second': s = +p.value; break;
              case 'era': bc = p.value[0] === 'B'; break;
              default:
            }
          }
          if (bc) y = 1 - y;
          rApply(dSetTime, tmp, [0]);
          rApply(U.setFullYear, tmp, [y, mo - 1, d]);
          rApply(U.setHours, tmp, [h, mi, s, 0]);
          const wall = getTime(tmp);
          const tSec = t - (((t % 1000) + 1000) % 1000);
          v = (wall - tSec) / 60000;
        } catch (_) {
          v = 0;
        }
        if (mapSizeGet(cache) > 4096) mapClear(cache);
        mapSet(cache, key, v);
        return v;
      }
      const toWall = (t) => t + offsetAt(t) * 60000;
      function fromWall(w) {
        if (w !== w) return NaN;
        const o1 = offsetAt(w);
        let t = w - o1 * 60000;
        const o2 = offsetAt(t);
        if (o2 !== o1) {
          const t2 = w - o2 * 60000;
          if (offsetAt(t2) === o2) t = t2;
        }
        return t;
      }
      function wallField(self, utcGetter) {
        const t = getTime(self); // validates receiver
        if (t !== t) return NaN;
        rApply(dSetTime, tmp, [toWall(t)]);
        return rApply(utcGetter, tmp, []);
      }

      // getters
      for (const k of ['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds']) {
        const ug = U['get' + k];
        hookMethod(DP, 'get' + k, (self) => wallField(self, ug));
      }
      if (DP.getYear) hookMethod(DP, 'getYear', (self) => {
        const y = wallField(self, U.getFullYear);
        return y !== y ? NaN : y - 1900;
      });
      hookMethod(DP, 'getTimezoneOffset', (self) => {
        const t = getTime(self);
        if (t !== t) return NaN;
        const r = -offsetAt(t);
        return r === 0 ? 0 : r;
      });

      // setters
      function makeSetter(us, nanToZero) {
        return (self, args) => {
          const t = getTime(self);
          const w = t !== t ? (nanToZero ? 0 : NaN) : toWall(t);
          const d = new ND(w);
          rApply(us, d, args); // performs ToNumber on args like the native setter
          const nw = getTime(d);
          return rApply(dSetTime, self, [nw !== nw ? NaN : fromWall(nw)]);
        };
      }
      for (const k of ['FullYear', 'Month', 'Date', 'Hours', 'Minutes', 'Seconds', 'Milliseconds']) {
        hookMethod(DP, 'set' + k, makeSetter(U['set' + k], k === 'FullYear'));
      }
      if (DP.setYear) hookMethod(DP, 'setYear', (self, args) => {
        let y = +args[0];
        if (y === y && y >= 0 && y <= 99) y += 1900;
        return makeSetter(U.setFullYear, true)(self, [y]);
      });

      // string forms
      const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const p2 = (n) => strPad('' + n, 2, '0');
      let nameFmt = null;
      try {
        nameFmt = new NDTF(undefined, { timeZone: T, timeZoneName: 'long' });
      } catch (_) { /* ignore */ }
      const nameCache = new Map();
      function tzName(t, off) {
        const hit = mapGet(nameCache, off);
        if (hit !== undefined) return hit;
        let name = '';
        try {
          const parts = rApply(fFormatToParts, nameFmt, [t]);
          for (let i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') name = parts[i].value;
        } catch (_) { /* ignore */ }
        mapSet(nameCache, off, name);
        return name;
      }
      // The VPN moved: the clock of an open page follows, as it does when a computer's timezone changes.
      arrPush(api.movers, (to) => {
        if (!to.timezone) return;
        const f = fieldsIn(to.timezone); // throws before anything changed if the zone is unknown here
        nameFmt = new NDTF(undefined, { timeZone: to.timezone, timeZoneName: 'long' });
        F = f;
        T = rApply(fResolved, f, []).timeZone || to.timezone;
        mapClear(cache);
        mapClear(nameCache);
      });
      function pieces(t) {
        const off = offsetAt(t);
        rApply(dSetTime, tmp, [t + off * 60000]);
        const y = rApply(U.getFullYear, tmp, []);
        const ys = (y < 0 ? '-' : '') + strPad('' + MathAbs(y), 4, '0');
        const ao = MathFloor(MathAbs(off));
        const gmt = 'GMT' + (off >= 0 ? '+' : '-') + p2(MathFloor(ao / 60)) + p2(ao % 60);
        return {
          date: WD[rApply(U.getDay, tmp, [])] + ' ' + MO[rApply(U.getMonth, tmp, [])] + ' ' + p2(rApply(U.getDate, tmp, [])) + ' ' + ys,
          time: p2(rApply(U.getHours, tmp, [])) + ':' + p2(rApply(U.getMinutes, tmp, [])) + ':' + p2(rApply(U.getSeconds, tmp, [])) +
            ' ' + gmt + ' (' + tzName(t, off) + ')',
        };
      }
      const toStr = (t) => {
        if (t !== t) return 'Invalid Date';
        const p = pieces(t);
        return p.date + ' ' + p.time;
      };
      hookMethod(DP, 'toString', (self) => toStr(getTime(self)));
      hookMethod(DP, 'toDateString', (self) => {
        const t = getTime(self);
        return t !== t ? 'Invalid Date' : pieces(t).date;
      });
      hookMethod(DP, 'toTimeString', (self) => {
        const t = getTime(self);
        return t !== t ? 'Invalid Date' : pieces(t).time;
      });

      // parsing local-time strings
      // Does the string name its own zone? A zone word or "Z", or a signed offset: but a sign only
      // means an offset after a time, and a word only counts after a number ("2024-1-15" is a local date, not UTC-15).
      const ZONE_RE = /\d(?:.*\b)?(?:Z|GMT|UTC|UT|[ECMP][SD]T)(?![a-z])|\d:\d[\d:.]*\s*(?:[AP]M)?\s*[+-]\s*\d/i;
      const PAREN_RE = /\([^()]*\)/g; // the parser skips comments
      const reReplace = uncurry(RegExp.prototype[Symbol.replace]);
      const DATE_ONLY_ISO = /^[+-]?\d{4,6}(?:-\d\d(?:-\d\d)?)?$/;
      const ISO_LOCAL = /^[+-]?\d{4,6}-\d\d-\d\dT/;
      function parseLocal(str) {
        const tn = rApply(dParse, ND, [str]);
        if (tn !== tn) return NaN;
        const s = reReplace(PAREN_RE, str, ' ');
        if (reExec(ZONE_RE, s) || reExec(DATE_ONLY_ISO, str)) return tn;
        // Read the wall-clock fields by parsing the same string as UTC. Don't derive them
        // from the native offset: some V8 builds parse historical dates with LMT but report
        // a different getTimezoneOffset() for the same instant (seen in Brave 158).
        const asUtc = rApply(dParse, ND, [reExec(ISO_LOCAL, s) ? s + 'Z' : s + ' GMT']);
        if (asUtc === asUtc && MathAbs(asUtc - tn) <= 36 * 3600000) return fromWall(asUtc);
        const realOff = rApply(dGetTZO, new ND(tn), []);
        return fromWall(tn - realOff * 60000);
      }
      hookMethod(ND, 'parse', (self, args) => parseLocal('' + args[0]));
      /** What `new Date(object)` works with: a Date's own time, else the object as a primitive. */
      const TO_PRIM = Symbol.toPrimitive;
      const isPrim = (v) => v === null || (typeof v !== 'object' && typeof v !== 'function');
      function datePrimitive(o) {
        try {
          return getTime(o);
        } catch (_) { /* not a Date */ }
        const exotic = o[TO_PRIM];
        if (exotic !== undefined && exotic !== null) {
          const v = rApply(exotic, o, ['default']);
          if (isPrim(v)) return v;
        } else {
          for (let i = 0; i < 2; i++) {
            const f = i ? o.toString : o.valueOf;
            if (typeof f !== 'function') continue;
            const v = rApply(f, o, []);
            if (isPrim(v)) return v;
          }
        }
        throw new G.TypeError('Cannot convert object to primitive value');
      }

      // document.lastModified is written in local time ("01/31/2026 13:05:09")
      if (!isWorker && G.Document) {
        hookAccessor(G.Document.prototype, 'lastModified', (self, og) => {
          const r = rApply(og, self, []);
          const t = rApply(dParse, ND, [r]);
          if (t !== t) return r;
          rApply(dSetTime, tmp, [toWall(t)]);
          return p2(rApply(U.getMonth, tmp, []) + 1) + '/' + p2(rApply(U.getDate, tmp, [])) + '/' + strPad('' + rApply(U.getFullYear, tmp, []), 4, '0') +
            ' ' + p2(rApply(U.getHours, tmp, [])) + ':' + p2(rApply(U.getMinutes, tmp, [])) + ':' + p2(rApply(U.getSeconds, tmp, []));
        });
      }

      hookCtor(G, 'Date', {
        construct(t, args, nt) {
          let a = args;
          if (args.length >= 2) {
            const w = rApply(dUTC, ND, args);
            a = [w !== w ? NaN : fromWall(w)];
          } else if (args.length === 1) {
            const v = args[0] !== null && (typeof args[0] === 'object' || typeof args[0] === 'function')
              ? datePrimitive(args[0]) : args[0];
            a = [typeof v === 'string' ? parseLocal(v) : v];
          }
          return rConstruct(t, a, nt);
        },
        apply() {
          return toStr(rApply(dNow, ND, []));
        },
      });

      // Temporal.Now (if shipped)
      const TN = G.Temporal && G.Temporal.Now;
      if (TN) {
        hookMethod(TN, 'timeZoneId', (self, args, orig) => {
          rApply(orig, self, args);
          return T;
        });
        for (const k of ['zonedDateTimeISO', 'plainDateTimeISO', 'plainDateISO', 'plainTimeISO']) {
          hookMethod(TN, k, (self, args, orig) => rApply(orig, self, [args[0] === undefined ? T : args[0]]));
        }
      }
    }

    // Date.prototype.toLocale* and Intl constructors (timezone and/or locale defaults)
    if (T || L) {
      const DP = G.Date.prototype;
      for (const k of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
        hookMethod(DP, k, (self, args, orig) => {
          const loc = args[0] === undefined && L ? L : args[0];
          return rApply(orig, self, [loc, withTz(args[1])]);
        });
      }
      const I = G.Intl;
      const names = ['DateTimeFormat', 'NumberFormat', 'Collator', 'PluralRules', 'RelativeTimeFormat', 'ListFormat', 'Segmenter', 'DurationFormat', 'DisplayNames'];
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        const useTz = !!T && name === 'DateTimeFormat';
        if (typeof I[name] !== 'function' || (!L && !useTz)) continue;
        const mapArgs = (args) => {
          const a = [args[0], args[1]];
          if (L && a[0] === undefined) a[0] = L;
          if (useTz) a[1] = withTz(a[1]);
          return a;
        };
        hookCtor(I, name, {
          construct: (t, args, nt) => rConstruct(t, mapArgs(args), nt),
          apply: (t, self, args) => rApply(t, self, mapArgs(args)),
        });
      }
      // Temporal objects format like Intl: default locale, and Instant also the default timezone
      // (ZonedDateTime carries its own zone and throws on a timeZone option; Plain* ignore it).
      const TP = G.Temporal;
      if (TP) {
        for (const k of ['Instant', 'ZonedDateTime', 'PlainDateTime', 'PlainDate', 'PlainTime', 'PlainYearMonth', 'PlainMonthDay', 'Duration']) {
          const P = TP[k] && TP[k].prototype;
          const zoneArg = k === 'Instant' && !!T;
          if (!P || typeof P.toLocaleString !== 'function' || (!L && !zoneArg)) continue;
          hookMethod(P, 'toLocaleString', (self, args, orig) =>
            rApply(orig, self, [args[0] === undefined && L ? L : args[0], zoneArg ? withTz(args[1]) : args[1]]));
        }
      }
      if (L) {
        hookMethod(G.Number.prototype, 'toLocaleString', (self, args, orig) =>
          rApply(orig, self, [args[0] === undefined ? L : args[0], args[1]]));
        if (G.BigInt) {
          hookMethod(G.BigInt.prototype, 'toLocaleString', (self, args, orig) =>
            rApply(orig, self, [args[0] === undefined ? L : args[0], args[1]]));
        }
        hookMethod(G.String.prototype, 'localeCompare', (self, args, orig) =>
          rApply(orig, self, [args[0], args[1] === undefined ? L : args[1], args[2]]));
      }
    }

    // ==================================================================
    // 9. Geolocation (VPN-coherent coordinates or block)
    // ==================================================================
    const geo = cfg.geo || {};
    if (M.geolocation && G.Geolocation && geo.mode && geo.mode !== 'real') {
      if (geo.mode === 'vpn' && typeof geo.lat === 'number' && typeof geo.lon === 'number') {
        const GC = G.GeolocationCoordinates && G.GeolocationCoordinates.prototype;
        const jitter = (salt) => ((mix(SEED, salt) % 2001) - 1000) / 1000 * 0.02; // ±0.02°
        let lat = geo.lat + jitter(1);
        let lon = geo.lon + jitter(2);
        if (GC) {
          if (api.can.spot === undefined) api.can.spot = true;
          arrPush(api.movers, (to) => {
            if (!to.geo || typeof to.geo.lat !== 'number' || typeof to.geo.lon !== 'number') return;
            lat = to.geo.lat + jitter(1);
            lon = to.geo.lon + jitter(2);
          });
          hookAccessor(GC, 'latitude', (self, og) => {
            rApply(og, self, []);
            return lat;
          });
          hookAccessor(GC, 'longitude', (self, og) => {
            rApply(og, self, []);
            return lon;
          });
          hookAccessor(GC, 'accuracy', (self, og) => {
            const r = rApply(og, self, []);
            return r < 2000 ? 2000 + (mix(SEED, 3) % 3000) : r;
          });
          for (const k of ['altitude', 'altitudeAccuracy', 'heading', 'speed']) spoofGetter(GC, k, null);
          hookMethod(GC, 'toJSON', (self, args, orig) => {
            const r = rApply(orig, self, args);
            r.latitude = lat;
            r.longitude = lon;
            r.accuracy = self.accuracy;
            r.altitude = r.altitudeAccuracy = r.heading = r.speed = null;
            return r;
          });
        }
      } else if (geo.mode === 'vpn') {
        api.can.spot = false; // no place known when the page started
      } else if (geo.mode === 'block') {
        const GP = G.Geolocation.prototype;
        const isProto = G.Object.prototype.isPrototypeOf;
        const st = G.setTimeout;
        const denied = () => toRealm({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
        let ids = 0;
        hookMethod(GP, 'getCurrentPosition', (self, args, orig) => {
          if (!rApply(isProto, GP, [self])) return rApply(orig, self, args);
          const err = args[1];
          if (typeof err === 'function') rApply(st, G, [() => err(denied()), 0]);
          return undefined;
        });
        hookMethod(GP, 'watchPosition', (self, args, orig) => {
          if (!rApply(isProto, GP, [self])) return rApply(orig, self, args);
          const err = args[1];
          if (typeof err === 'function') rApply(st, G, [() => err(denied()), 0]);
          return ++ids;
        });
      }
    }

    // ==================================================================
    // 10. WebRTC — VPN-aware candidate / SDP / stats filtering
    // ==================================================================
    const W = cfg.webrtc || {};
    if (M.webrtc && W.mode && W.mode !== 'off' && G.RTCPeerConnection) {
      const PC = G.RTCPeerConnection;
      const PCP = PC.prototype;
      let exitIp = W.exitIp ? strToLower(W.exitIp) : null;
      arrPush(api.movers, (to) => { exitIp = to.exitIp ? strToLower(to.exitIp) : null; });
      const relayOnly = W.mode === 'relay';
      const etAdd = G.EventTarget.prototype.addEventListener;
      const evStop = G.Event.prototype.stopImmediatePropagation;
      const RSD = G.RTCSessionDescription;
      const CAND_RE = /candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (\S+)/i;

      function allowed(addr, typ) {
        addr = strToLower(addr);
        typ = strToLower(typ);
        if (relayOnly) return typ === 'relay';
        if (typ === 'relay') return true;
        if (typ === 'host') return strSlice(addr, -6) === '.local';
        // srflx / prflx: must be the VPN exit (or unknown -> allow, network policy handles it)
        return !exitIp || addr === exitIp;
      }
      function candAllowed(c) {
        if (!c) return true;
        const m = reExec(CAND_RE, c);
        return !m || allowed(m[1], m[2]);
      }
      function filterSdp(sdp) {
        if (typeof sdp !== 'string' || strIndexOf(sdp, 'a=candidate') === -1 && strIndexOf(sdp, 'c=IN') === -1) return sdp;
        const lines = strSplit(sdp, '\r\n');
        const keep = [];
        const ok = new Map();
        for (let i = 0; i < lines.length; i++) {
          const ln = lines[i];
          if (strSlice(ln, 0, 12) === 'a=candidate:') {
            const m = reExec(CAND_RE, ln);
            if (m && !allowed(m[1], m[2])) continue;
            if (m) mapSet(ok, strToLower(m[1]), true);
          }
          arrPush(keep, ln);
        }
        for (let i = 0; i < keep.length; i++) {
          const m = reExec(/^(c=IN IP([46]) |a=rtcp:\d+ IN IP([46]) )(\S+)$/, keep[i]);
          if (m) {
            const a = strToLower(m[4]);
            if (a !== '0.0.0.0' && a !== '::' && !mapGet(ok, a) && a !== exitIp) {
              keep[i] = m[1] + ((m[2] || m[3]) === '6' ? '::' : '0.0.0.0');
            }
          }
        }
        return arrJoin(keep, '\r\n');
      }
      function guard(ev) {
        const c = ev.candidate;
        if (c && !candAllowed(c.candidate)) rApply(evStop, ev, []);
      }

      hookCtor(G, 'RTCPeerConnection', {
        construct(t, args, nt) {
          let a = args;
          if (relayOnly) {
            const conf = args[0] && typeof args[0] === 'object' ? args[0] : {};
            a = [ObjCreate(conf, { iceTransportPolicy: { value: 'relay', enumerable: true } }), args[1]];
          }
          const pc = rConstruct(t, a, nt);
          // First-registered listener: stops blocked candidates before page listeners
          // and the onicecandidate handler run (no page code runs inside our frames).
          rApply(etAdd, pc, ['icecandidate', guard]);
          return pc;
        },
      });
      if (G.webkitRTCPeerConnection === PC) change(G, 'webkitRTCPeerConnection', { ...rGOPD(G, 'webkitRTCPeerConnection'), value: G.RTCPeerConnection });

      for (const k of ['localDescription', 'currentLocalDescription', 'pendingLocalDescription']) {
        hookAccessor(PCP, k, (self, og) => {
          const d = rApply(og, self, []);
          if (!d || !d.sdp) return d;
          const f = filterSdp(d.sdp);
          return f === d.sdp ? d : new RSD({ type: d.type, sdp: f });
        });
      }
      for (const k of ['createOffer', 'createAnswer']) {
        hookMethod(PCP, k, (self, args, orig) => {
          const r = rApply(orig, self, args);
          if (args.length && typeof args[0] === 'function') return r; // legacy callback form
          return then(r, (d) => {
            if (!d || !d.sdp) return d;
            const f = filterSdp(d.sdp);
            return f === d.sdp ? d : new RSD({ type: d.type, sdp: f });
          });
        });
      }
      // Statistics: the browser hands out a new copy of an entry on every read, so each way of
      // reading cleans what it returns. Blank ('') is what Chrome itself shows for a hidden address.
      const SRP = G.RTCStatsReport && G.RTCStatsReport.prototype;
      const blank = (s, k, typ) => {
        if (rGOPD(s, k) && s[k] && !allowed(s[k], typ)) s[k] = '';
      };
      const cleanStat = (s) => {
        if (s && s.type === 'local-candidate') {
          const typ = s.candidateType || 'host';
          blank(s, 'address', typ);
          blank(s, 'ip', typ);
          blank(s, 'relatedAddress', 'host');
        }
        return s;
      };
      if (SRP) {
        hookMethod(SRP, 'get', (self, args, orig) => cleanStat(rApply(orig, self, args)));
        hookMethod(SRP, 'forEach', (self, args, orig) => {
          const cb = args[0];
          if (typeof cb !== 'function') return rApply(orig, self, args);
          return rApply(orig, self, [function (v, k, m) { rApply(cb, this, [cleanStat(v), k, m]); }, args[1]]);
        });
        // keys(), values(), entries(): their shared iterator has no name to patch until one exists.
        let iterDone = false;
        const viaIterator = (self, args, orig) => {
          const it = rApply(orig, self, args);
          if (!iterDone) {
            iterDone = true;
            hookMethod(rGetProto(it), 'next', (iter, a, next) => {
              const r = rApply(next, iter, a);
              cleanStat(r && isArray(r.value) ? r.value[1] : r && r.value);
              return r;
            });
          }
          return it;
        };
        const same = SRP[Symbol.iterator] === SRP.entries;
        hookMethod(SRP, 'keys', viaIterator);
        hookMethod(SRP, 'values', viaIterator);
        hookMethod(SRP, 'entries', viaIterator);
        if (same) {
          const d = rGOPD(SRP, Symbol.iterator);
          d.value = SRP.entries;
          change(SRP, Symbol.iterator, d);
        }
      }

      // The ICE transport lists the same candidates that the events and the SDP leave out.
      const ITP = G.RTCIceTransport && G.RTCIceTransport.prototype;
      const ICP = G.RTCIceCandidate && G.RTCIceCandidate.prototype;
      if (ITP && ICP) {
        const candText = rGOPD(ICP, 'candidate').get;
        hookMethod(ITP, 'getLocalCandidates', (self, args, orig) => {
          const list = rApply(orig, self, args);
          let n = 0;
          for (let i = 0; i < list.length; i++) if (candAllowed(rApply(candText, list[i], []))) list[n++] = list[i];
          list.length = n;
          return list;
        });
        hookMethod(ITP, 'getSelectedCandidatePair', (self, args, orig) => {
          const pair = rApply(orig, self, args);
          return pair && pair.local && !candAllowed(rApply(candText, pair.local, [])) ? null : pair;
        });
      }

      // Failed servers are reported with part of the local address (192.168.1.x). Chrome's own
      // masked form is 0.0.0.x.
      const IEP = G.RTCPeerConnectionIceErrorEvent && G.RTCPeerConnectionIceErrorEvent.prototype;
      if (IEP) {
        const errAddress = rGOPD(IEP, 'address');
        const hide = (a) => (strIndexOf(a, ':') === -1 ? '0.0.0.x' : '[0:0:0:x:x:x:x:x]');
        hookAccessor(IEP, 'address', (self, og) => {
          const a = rApply(og, self, []);
          return a ? hide(a) : a;
        });
        hookAccessor(IEP, 'hostCandidate', (self, og) => {
          const h = rApply(og, self, []);
          const a = rApply(errAddress.get, self, []);
          return h && a && strIndexOf(h, a) === 0 ? hide(a) + strSlice(h, a.length) : h;
        });
      }
    }

    // ==================================================================
    // 11. Media devices — stable per-site ids, OS-coherent labels
    // ==================================================================
    const MD = cfg.media || {};
    if (M.media && G.MediaDeviceInfo && G.MediaDevices) {
      const MDI = G.MediaDeviceInfo.prototype;
      const mGetId = rGOPD(MDI, 'deviceId').get;
      const mGetKind = rGOPD(MDI, 'kind').get;
      const mGetLabel = rGOPD(MDI, 'label').get;
      const mEnumerate = G.MediaDevices.prototype.enumerateDevices;
      let origin = '';
      try {
        origin = G.location.origin;
      } catch (_) { /* ignore */ }
      const realToFake = new Map();
      const fakeToReal = new Map();
      function fakeId(real, kind) {
        if (!real || real === 'default' || real === 'communications') return real;
        let f = mapGet(realToFake, real);
        if (f === undefined) {
          f = hex64(SEED, kind + '|' + origin + '|' + real);
          mapSet(realToFake, real, f);
          mapSet(fakeToReal, f, real);
        }
        return f;
      }
      const LABELS = {
        windows: { audioinput: 'Microphone (Realtek(R) Audio)', audiooutput: 'Speakers (Realtek(R) Audio)', videoinput: 'Integrated Camera' },
        macos: { audioinput: 'MacBook Pro Microphone', audiooutput: 'MacBook Pro Speakers', videoinput: 'FaceTime HD Camera' },
        linux: { audioinput: 'Built-in Audio Analog Stereo', audiooutput: 'Built-in Audio Analog Stereo', videoinput: 'Integrated Camera: Integrated C' },
      };
      function fakeLabel(self) {
        const real = rApply(mGetLabel, self, []);
        if (!real || MD.labels !== 'generic') return real;
        const kind = rApply(mGetKind, self, []);
        const base = (LABELS[MD.os] || LABELS.windows)[kind] || real;
        const id = rApply(mGetId, self, []);
        return id === 'default' ? 'Default - ' + base : id === 'communications' ? 'Communications - ' + base : base;
      }
      hookAccessor(MDI, 'deviceId', (self, og) => fakeId(rApply(og, self, []), rApply(mGetKind, self, [])));
      hookAccessor(MDI, 'groupId', (self, og) => {
        const g = rApply(og, self, []);
        return g ? hex64(SEED ^ 0x9e37, 'group|' + origin + '|' + g) : g;
      });
      hookAccessor(MDI, 'label', (self) => fakeLabel(self));
      hookMethod(MDI, 'toJSON', (self, args, orig) => {
        const r = rApply(orig, self, args);
        r.deviceId = self.deviceId;
        r.groupId = self.groupId;
        r.label = self.label;
        return r;
      });
      // Cross-OS: "communications" devices exist only on Windows.
      if (MD.labels === 'generic' && MD.os !== 'windows') {
        hookMethod(G.MediaDevices.prototype, 'enumerateDevices', (self, args, orig) =>
          then(rApply(orig, self, args), (list) =>
            rApply(G.Array.prototype.filter, list, [(d) => rApply(mGetId, d, []) !== 'communications'])));
      }

      // Map spoofed ids back to real ones in constraints, and real->spoofed in track info.
      function unmapConstraint(v) {
        if (typeof v === 'string') return mapGet(fakeToReal, v) || v;
        if (v && typeof v === 'object') {
          if (G.Array.isArray(v)) return rApply(G.Array.prototype.map, v, [unmapConstraint]);
          const o = {};
          const ks = ObjKeys(v);
          for (let i = 0; i < ks.length; i++) o[ks[i]] = unmapConstraint(v[ks[i]]);
          return toRealm(o);
        }
        return v;
      }
      function unmapMedia(c) {
        if (!c || typeof c !== 'object') return c;
        const out = {};
        const ks = ObjKeys(c);
        for (let i = 0; i < ks.length; i++) {
          const k = ks[i];
          const v = c[k];
          if (v && typeof v === 'object' && (k === 'audio' || k === 'video')) {
            const tv = {};
            const tks = ObjKeys(v);
            for (let j = 0; j < tks.length; j++) {
              const tk = tks[j];
              tv[tk] = tk === 'deviceId' ? unmapConstraint(v[tk]) : v[tk];
            }
            out[k] = tv;
          } else out[k] = v;
        }
        return toRealm(out);
      }
      // A page may use an id it saved on an earlier visit, before this page has listed any
      // device: list them first (natively, unseen) so the id can be mapped back.
      const isOurs = (v) => typeof v === 'string' && v.length === 64 && mapGet(fakeToReal, v) === undefined;
      const unknownId = (v) => {
        if (isOurs(v)) return true;
        if (!v || typeof v !== 'object') return false;
        const ks = ObjKeys(v);
        for (let i = 0; i < ks.length; i++) if (unknownId(v[ks[i]])) return true;
        return false;
      };
      const learnIds = (next) => {
        const go = () => next();
        return rApply(pThen, rApply(mEnumerate, G.navigator.mediaDevices, []), [(list) => {
          for (let i = 0; i < list.length; i++) fakeId(rApply(mGetId, list[i], []), rApply(mGetKind, list[i], []));
          return next();
        }, go]);
      };
      const deviceIds = (c) => {
        if (!c || typeof c !== 'object') return null;
        return [c.deviceId, c.audio && c.audio.deviceId, c.video && c.video.deviceId];
      };
      /** Run orig with ids mapped back by `map`, listing the devices first if one is unknown. */
      const withRealIds = (self, args, orig, map, ids) => {
        const run = () => {
          let a = args;
          try {
            a = [map(args[0])];
          } catch (_) { /* keep original */ }
          return rApply(orig, self, args.length ? a : args);
        };
        let learn = false;
        try {
          learn = !!G.navigator.mediaDevices && unknownId(ids(args[0]));
        } catch (_) { /* odd input: let the native method judge it */ }
        return learn ? learnIds(run) : run();
      };
      hookMethod(G.MediaDevices.prototype, 'getUserMedia', (self, args, orig) =>
        withRealIds(self, args, orig, unmapMedia, deviceIds));
      // choosing a speaker
      const plainId = (v) => [typeof v === 'string' ? v : null];
      const unmapId = (v) => (typeof v === 'string' ? unmapConstraint(v) : v);
      for (const P of [G.HTMLMediaElement && G.HTMLMediaElement.prototype, G.AudioContext && G.AudioContext.prototype]) {
        if (P) hookMethod(P, 'setSinkId', (self, args, orig) => withRealIds(self, args, orig, unmapId, plainId));
      }
      const unmapTop = (c) => {
        if (!c || typeof c !== 'object' || c.deviceId === undefined) return c;
        const out = {};
        const ks = ObjKeys(c);
        for (let i = 0; i < ks.length; i++) out[ks[i]] = ks[i] === 'deviceId' ? unmapConstraint(c.deviceId) : c[ks[i]];
        return toRealm(out);
      };
      hookMethod(G.MediaDevices.prototype, 'selectAudioOutput', (self, args, orig) =>
        withRealIds(self, args, orig, unmapTop, deviceIds));
      const MST = G.MediaStreamTrack && G.MediaStreamTrack.prototype;
      if (MST) {
        hookMethod(MST, 'applyConstraints', (self, args, orig) => withRealIds(self, args, orig, unmapTop, deviceIds));
        const mstKind = rGOPD(MST, 'kind').get;
        const fix = (self, r) => {
          // same kind as in the device list, so a device has one id everywhere
          if (r && typeof r.deviceId === 'string') r.deviceId = fakeId(r.deviceId, rApply(mstKind, self, []) + 'input');
          if (r && typeof r.groupId === 'string') r.groupId = hex64(SEED ^ 0x9e37, 'group|' + origin + '|' + r.groupId);
          return r;
        };
        hookMethod(MST, 'getSettings', (self, args, orig) => fix(self, rApply(orig, self, args)));
        hookMethod(MST, 'getCapabilities', (self, args, orig) => fix(self, rApply(orig, self, args)));
      }
    }

    // ==================================================================
    // 15. Fonts — only a stock install's fonts (plus the page's web fonts) can be found
    // ==================================================================
    // Covers canvas text (the font setter), FontFace local() sources and queryLocalFonts().
    // Text measured in the page layout still uses real fonts: hiding them there would change how
    // every page looks.
    const FC = cfg.fonts;
    if (M.fonts && FC && FC.allow) {
      const allowSet = ObjCreate(null);
      for (let i = 0; i < FC.allow.length; i++) allowSet[FC.allow[i]] = 1;
      const prefixes = FC.prefixes || [];
      const hide = FC.hide || []; // installed fonts a stock system doesn't have
      const hideSet = ObjCreate(null);
      for (let i = 0; i < hide.length; i++) hideSet[strToLower(hide[i])] = 1;
      const GENERIC = ObjCreate(null);
      for (const g of ['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif',
        'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong', '-apple-system', 'blinkmacsystemfont', 'inherit', 'initial']) GENERIC[g] = 1;
      // "Segoe UI Semibold", "Sitka Text": a stock family plus style words
      const STYLE = ObjCreate(null);
      for (const w of ['thin', 'hairline', 'extralight', 'ultralight', 'light', 'semilight', 'regular', 'normal', 'book', 'medium',
        'semibold', 'demibold', 'demi', 'bold', 'extrabold', 'ultrabold', 'heavy', 'black', 'italic', 'oblique', 'narrow',
        'condensed', 'semicondensed', 'extended', 'small', 'text', 'subheading', 'heading', 'display', 'banner', 'variable',
        'caption', 'mono', 'ui']) STYLE[w] = 1;
      const MISSING = '"alibi-missing-font"';
      const FFS = G.FontFaceSet && G.FontFaceSet.prototype;
      const ffsForEach = FFS && FFS.forEach;
      const familyGet = G.FontFace && rGOPD(G.FontFace.prototype, 'family');
      const fontSet = isWorker ? G.fonts : G.document && G.document.fonts;
      const blanks = new WeakSet(); // Alibi's own entries in document.fonts, see below
      const unquote = (s) => {
        s = strTrim(s);
        const c = strSlice(s, 0, 1);
        return (c === '"' || c === "'") && strSlice(s, -1) === c ? strSlice(s, 1, -1) : s;
      };
      const webFont = (name) => {
        if (!fontSet || !ffsForEach || !familyGet) return false;
        let hit = false;
        try {
          rApply(ffsForEach, fontSet, [(ff) => {
            if (!hit && !wsHas(blanks, ff) && strToLower(unquote(rApply(familyGet.get, ff, []))) === name) hit = true;
          }]);
        } catch (_) { /* ignore */ }
        return hit;
      };
      const fontAllowed = (raw) => {
        const name = strToLower(unquote(raw));
        if (!name || GENERIC[name] || allowSet[name]) return true;
        if (hideSet[name]) return webFont(name); // "Arial Narrow" is an added font, not a style of Arial
        for (let i = 0; i < prefixes.length; i++) if (strSlice(name, 0, prefixes[i].length) === prefixes[i]) return true;
        const parts = strSplit(name, ' ');
        while (parts.length > 1 && STYLE[parts[parts.length - 1]]) {
          parts.length--;
          if (allowSet[arrJoin(parts, ' ')]) return true;
        }
        return webFont(name);
      };
      // Families of a canonical canvas font string ("italic bold 12px Foo, serif"), commas outside quotes.
      const SIZE_RE = /^(.*?\d*\.?\d+px(?:\s*\/\s*\S+)?\s+)(.+)$/;
      const maskFont = (canon) => {
        const m = reExec(SIZE_RE, canon);
        if (!m) return null;
        const fams = [];
        let cur = '';
        let q = '';
        const list = m[2];
        for (let i = 0; i < list.length; i++) {
          const ch = list[i];
          if (q) {
            if (ch === q) q = '';
          } else if (ch === '"' || ch === "'") q = ch;
          else if (ch === ',') {
            arrPush(fams, cur);
            cur = '';
            continue;
          }
          cur += ch;
        }
        arrPush(fams, cur);
        let changed = false;
        for (let i = 0; i < fams.length; i++) {
          if (!fontAllowed(fams[i])) {
            fams[i] = MISSING;
            changed = true;
          }
        }
        return changed ? m[1] + arrJoin(fams, ', ') : null;
      };

      // Canvas: draw and measure with the masked font, but report the font the page set.
      const shown = new WeakMap(); // ctx -> { maskedCanon: requestedCanon }
      for (const name of ['CanvasRenderingContext2D', 'OffscreenCanvasRenderingContext2D']) {
        const P = G[name] && G[name].prototype;
        const d = P && rGOPD(P, 'font');
        if (!d || !d.get || !d.set) continue;
        hookAccessor(P, 'font', (self, og) => {
          const cur = rApply(og, self, []);
          const map = wmGet(shown, self);
          return map && map[cur] !== undefined ? map[cur] : cur;
        }, (self, v, os) => {
          rApply(os, self, [v]);
          const canon = rApply(d.get, self, []);
          const masked = maskFont(canon);
          if (masked === null) return;
          rApply(os, self, [masked]);
          const now = rApply(d.get, self, []);
          let map = wmGet(shown, self);
          if (!map) {
            map = ObjCreate(null);
            wmSet(shown, self, map);
          }
          map[now] = canon;
        });
      }

      // Text in the page layout: an installed font is out of reach, but a web font with the same name
      // goes first. One that covers no character leaves the text to the next font in the list, exactly
      // like a font that isn't installed. The page doesn't see these entries in document.fonts.
      if (!isWorker && hide.length && fontSet && FFS && G.FontFace) {
        const FF = G.FontFace;
        const ffsAdd = FFS.add;
        const mine = [];
        for (let i = 0; i < hide.length; i++) {
          try {
            const ff = new FF(hide[i], 'url(data:font/woff2,x)', { unicodeRange: 'U+10FFFD' });
            rApply(ffsAdd, fontSet, [ff]);
            wsAdd(blanks, ff);
            arrPush(mine, ff);
          } catch (_) { /* a name CSS can't write */ }
        }
        hookAccessor(FFS, 'size', (self, og) => {
          const n = rApply(og, self, []);
          return self === fontSet ? n - mine.length : n;
        });
        hookMethod(FFS, 'forEach', (self, args, orig) => {
          const cb = args[0];
          if (typeof cb !== 'function') return rApply(orig, self, args);
          return rApply(orig, self, [function (v, k, s) { if (!wsHas(blanks, v)) rApply(cb, this, [v, k, s]); }, args[1]]);
        });
        hookMethod(FFS, 'clear', (self, args, orig) => {
          const r = rApply(orig, self, args);
          if (self === fontSet) for (let i = 0; i < mine.length; i++) rApply(ffsAdd, fontSet, [mine[i]]);
          return r;
        });
        hookMethod(rGetProto(rApply(FFS.values, fontSet, [])), 'next', (iter, args, next) => {
          for (;;) {
            const r = rApply(next, iter, args);
            if (!r || r.done || !wsHas(blanks, isArray(r.value) ? r.value[0] : r.value)) return r;
          }
        });
      }

      // FontFace('X', 'local("Some Installed Font")') resolves only for stock fonts.
      if (G.FontFace) {
        const LOCAL_RE = /local\(\s*(["']?)([^"')]*)\1\s*\)/g;
        const maskSrc = (src) => {
          if (typeof src !== 'string') return src;
          let out = '';
          let last = 0;
          LOCAL_RE.lastIndex = 0;
          let m;
          while ((m = reExec(LOCAL_RE, src))) {
            const ok = fontAllowed(m[2]) || fontAllowed(arrJoin(strSplit(m[2], '-'), ' '));
            out += strSlice(src, last, m.index) + (ok ? m[0] : `local(${MISSING})`);
            last = m.index + m[0].length;
          }
          return last ? out + strSlice(src, last) : src;
        };
        hookCtor(G, 'FontFace', {
          construct: (t, args, nt) => rConstruct(t, [args[0], maskSrc(args[1]), args[2]], nt),
        });
      }

      // queryLocalFonts(): drop what a stock install wouldn't list.
      const qlfOwner = G.queryLocalFonts && findOwner(G, 'queryLocalFonts');
      const pThen = G.Promise.prototype.then;
      if (qlfOwner) {
        hookMethod(qlfOwner, 'queryLocalFonts', (self, args, orig) => rApply(pThen, rApply(orig, self, args), [(list) => {
          const out = [];
          for (let i = 0; i < list.length; i++) if (fontAllowed(list[i].family)) arrPush(out, list[i]);
          return out;
        }]));
      }
    }

    // ==================================================================
    // 12. Same-origin frame propagation (synchronous)
    // ==================================================================
    function patchWindow(w) {
      if (!w || w === G) return;
      try {
        const c = ObjCreate(null);
        c.api = api;
        if (api.next) { // the stand-ins are gone: what this frame would do now
          c.api = api.next.api;
          alibiCore(api.next.cfg, w, c);
          return;
        }
        if (log) c.log = newLog();
        if (alibiCore(cfg, w, c) && log) arrPush(api.realms, { __proto__: null, G: w, log: c.log });
      } catch (_) { /* cross-origin or detached */ }
    }
    function patchFrames() {
      let n;
      try {
        n = G.length;
      } catch (_) {
        return;
      }
      for (let i = 0; i < n; i++) {
        let w;
        try {
          w = G[i];
        } catch (_) {
          continue;
        }
        patchWindow(w);
      }
    }
    if (!isWorker) {
      const after = (self, args, orig) => {
        const r = rApply(orig, self, args);
        patchFrames();
        return r;
      };
      const NP = G.Node && G.Node.prototype;
      const EP = G.Element && G.Element.prototype;
      const DocP = G.Document && G.Document.prototype;
      if (NP) for (const k of ['appendChild', 'insertBefore', 'replaceChild']) hookMethod(NP, k, after);
      if (EP) {
        for (const k of ['append', 'prepend', 'after', 'before', 'replaceWith', 'replaceChildren',
          'insertAdjacentElement', 'insertAdjacentHTML', 'setHTMLUnsafe', 'moveBefore']) hookMethod(EP, k, after);
        for (const k of ['innerHTML', 'outerHTML']) {
          hookAccessor(EP, k, null, (self, v, os) => {
            rApply(os, self, [v]);
            patchFrames();
          });
        }
      }
      if (DocP) {
        for (const k of ['append', 'prepend', 'replaceChildren', 'moveBefore', 'execCommand']) hookMethod(DocP, k, after);
        for (const k of ['open', 'write', 'writeln']) hookMethod(DocP, k, after);
      }
      const RangeP = G.Range && G.Range.prototype;
      if (RangeP) for (const k of ['insertNode', 'surroundContents']) hookMethod(RangeP, k, after);
      const FragP = G.DocumentFragment && G.DocumentFragment.prototype;
      if (FragP) for (const k of ['append', 'prepend', 'replaceChildren', 'moveBefore']) hookMethod(FragP, k, after);
      const ShadowP = G.ShadowRoot && G.ShadowRoot.prototype;
      if (ShadowP) {
        hookMethod(ShadowP, 'setHTMLUnsafe', after);
        hookAccessor(ShadowP, 'innerHTML', null, (self, v, os) => {
          rApply(os, self, [v]);
          patchFrames();
        });
      }
      // <object>/<embed> load their page later: patch before the page's own load handlers run
      docAdd(G.document, 'load', patchFrames, true);
      for (const C of [G.HTMLIFrameElement, G.HTMLFrameElement, G.HTMLObjectElement]) {
        if (!C) continue;
        hookAccessor(C.prototype, 'contentWindow', (self, og) => {
          const w = rApply(og, self, []);
          patchWindow(w);
          return w;
        });
        hookAccessor(C.prototype, 'contentDocument', (self, og) => {
          const d = rApply(og, self, []);
          if (d) patchWindow(d.defaultView);
          return d;
        });
      }
      hookMethod(findOwner(G, 'open'), 'open', (self, args, orig) => {
        const w = rApply(orig, self, args);
        patchWindow(w);
        return w;
      });
    }

    // ==================================================================
    // 13. Workers — bootstrap blob carrying this core + config
    // ==================================================================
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
    const workerBase = () => ctx.workerUrl || (G.location && G.location.href);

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
      return rApply(createURL, URLC, [new BlobC([src], { type: 'text/javascript' })]);
    }
    /** `limits`: what the page's security policy refuses inside a blob: worker (see cspLimits). */
    function wrapWorkerUrl(urlArg, opts, keep, limits) {
      const abs = new URLC('' + urlArg, workerBase()).href;
      const isModule = !!(opts && typeof opts === 'object' && opts.type === 'module');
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
          ? rApply(createURL, URLC, [new BlobC([head, known], { type: 'text/javascript' })])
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
        const x = new URLC('' + u, workerBase());
        return x.protocol === 'data:' || x.protocol === 'blob:' || x.origin === G.location.origin;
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
      const abs = new URLC('' + url, workerBase()).href;
      if (strSlice(abs, 0, 5) === 'data:') return false; // wrapped as data:, under the page's own permission
      if (limits.worker) return true;
      if (strSlice(abs, 0, 5) === 'blob:') return false;
      // a script from the site itself has to be loaded by the wrapper
      if (limits.types) return true;
      if (!limits.load) return false;
      return limits.self || !!(opts && typeof opts === 'object' && opts.type === 'module');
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
        for (const k of ['createHTML', 'createScript', 'createScriptURL']) { // in the order the browser reads them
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
    function workerTrap(t, args, nt) {
      let wrapped;
      const why = (stage, e) => {
        try {
          api.diag.worker = stage + ': ' + (e && e.name ? e.name + ': ' + e.message : '' + e);
        } catch (_) { /* ignore */ }
      };
      // No URL, or another origin's script: natively an error, which a blob: URL would hide.
      if (!args.length || !sameOriginUrl(args[0])) return rConstruct(t, args, nt);
      const limits = limitsHere();
      if (mustBePlain(args[0], args[1], limits)) {
        why('starting the worker', 'forbidden by this page\'s security policy');
        api.plain++;
        return rConstruct(t, args, nt);
      }
      try {
        wrapped = wrapWorkerUrl(args[0], args[1], false, limits);
      } catch (e) {
        why('preparing the worker', e);
        wrapped = null;
      }
      if (wrapped) {
        try {
          const w = rConstruct(t, [trustedUrl(wrapped), args[1]], nt);
          api.workers++;
          watchStart(w, !!(args[1] && typeof args[1] === 'object' && args[1].type === 'module'));
          return w;
        } catch (e) {
          /* CSP worker-src blocked blob: -> fall back to the unpatched worker */
          why('starting the worker', e);
        }
      }
      api.plain++;
      return rConstruct(t, args, nt);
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
        construct: (t, args, nt) => {
          if (!args.length || !sameOriginUrl(args[0])) return rConstruct(t, args, nt);
          const limits = limitsHere();
          if (mustBePlain(args[0], args[1], limits)) {
            api.plain++;
            return rConstruct(t, args, nt);
          }
          let url;
          try {
            const type = args[1] && typeof args[1] === 'object' && args[1].type === 'module' ? 'module ' : 'classic ';
            const key = type + new URLC('' + args[0], workerBase()).href;
            url = sharedUrls[key] || (sharedUrls[key] = wrapWorkerUrl(args[0], args[1], true, limits));
            if (url) {
              api.workers++;
              return rConstruct(t, [trustedUrl(url), args[1]], nt);
            }
          } catch (_) { /* can't be wrapped here: the page gets its plain worker */ }
          api.plain++;
          return rConstruct(t, args, nt);
        },
      });
    }

    // Shield off (by hand, or by a kind of site under "Broken?"): the page gets its own workers. Only
    // count them, so that the page can be loaded again when the VPN drops.
    for (const name of ['Worker', 'SharedWorker']) {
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
    for (const [name, isOpen, label] of [
      ['WebSocket', (s, state) => state('readyState') < 2, (s, state) => new URLC(state('url')).host],
      ['EventSource', (s, state) => state('readyState') < 2, (s, state) => new URLC(state('url')).host],
      ['RTCPeerConnection', (s, state) => state('signalingState') !== 'closed', () => 'call'],
      ['WebTransport', null, (s, state, args) => new URLC('' + args[0], workerBase()).host],
    ]) {
      if (!cfg.closeOnDrop || !WeakRef_ || typeof G[name] !== 'function') continue;
      const P = G[name].prototype;
      const alias = name === 'RTCPeerConnection' && G.webkitRTCPeerConnection === G[name];
      const isCall = name === 'RTCPeerConnection';
      const closeIt = P.close;
      const setConf = P.setConfiguration;
      const getConf = P.getConfiguration;
      const getters = ObjCreate(null);
      for (const k of ['readyState', 'url', 'signalingState']) if (rGOPD(P, k)) getters[k] = rGOPD(P, k).get;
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
      const swcIsProto = G.Object.prototype.isPrototypeOf;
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
        if (!args.length || !rApply(swcIsProto, SWC, [self])) return scrubRejection(rApply(orig, self, args));
        let script;
        let scope;
        try {
          script = new URLC('' + args[0], G.location.href).href;
          const opt = args[1];
          scope = opt && opt.scope !== undefined ? new URLC('' + opt.scope, G.location.href).href : new URLC('./', script).href;
        } catch (_) {
          return scrubRejection(rApply(orig, self, args)); // invalid URL: native TypeError, nothing registers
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
        for (const k of ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash']) {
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

    // ==================================================================
    // 14. Fingerprinting detector — counts what the page reads and what it got back
    // ==================================================================
    // Pure pass-through wrappers stacked on top of the modules above (so the "returned" value is
    // what Alibi answered). Nothing leaves the page: the extension asks for the counters when it
    // wants to show them.
    if (M.detect !== false && !isWorker) {
      const counters = api.counters;
      const MAX_KEYS = 200;
      const MAX_ROOM = 24_000; // characters of names and values in all: the page chooses some of them
      const numToString = uncurry(Number.prototype.toString);
      const short = (v) => {
        const t = typeof v;
        if (t === 'string') return strSlice(v, 0, 90);
        if (t === 'number' || t === 'boolean' || v === null || v === undefined) return '' + v;
        if (isView(v)) return 'array';
        return 'object';
      };
      const note = (cat, label, val) => {
        if (api.paused) return; // Alibi's own check is reading
        const key = short(label);
        let c = counters[cat];
        if (!c) {
          c = ObjCreate(null);
          c.n = 0;
          c.k = 0;
          c.keys = ObjCreate(null);
          c.ret = ObjCreate(null);
          counters[cat] = c;
        }
        c.n++;
        if (c.keys[key] === undefined) {
          const got = val === undefined ? '' : short(val);
          const size = key.length + got.length;
          if (c.k >= MAX_KEYS || api.noted + size > MAX_ROOM) return;
          api.noted += size;
          c.k++;
          c.keys[key] = 0;
          if (val !== undefined) c.ret[key] = got;
        }
        c.keys[key]++;
      };
      const passMethod = (P, k, cat, label, valueOf) => {
        if (P && rGOPD(P, k) && typeof rGOPD(P, k).value === 'function') {
          hookMethod(P, k, (self, args, orig) => {
            const r = rApply(orig, self, args);
            note(cat, label ? label(self, args, r) : k, valueOf ? valueOf(self, args, r) : undefined);
            return r;
          });
        }
      };
      const passGetter = (P, k, cat) => {
        const d = P && rGOPD(P, k);
        if (d && typeof d.get === 'function') {
          hookAccessor(P, k, (self, og) => {
            const r = rApply(og, self, []);
            note(cat, k, r);
            return r;
          });
        }
      };
      const canvasNote = M.canvas ? 'per-site pattern' : 'browser pixels';
      const CP = (n) => G[n] && G[n].prototype;
      for (const [P, ks] of [
        [CP('HTMLCanvasElement'), ['toDataURL', 'toBlob']],
        [CP('CanvasRenderingContext2D'), ['getImageData']],
        [CP('OffscreenCanvas'), ['convertToBlob']],
        [CP('OffscreenCanvasRenderingContext2D'), ['getImageData']],
      ]) {
        for (const k of ks) passMethod(P, k, 'canvas', null, () => canvasNote);
      }
      for (const name of ['WebGLRenderingContext', 'WebGL2RenderingContext']) {
        const P = CP(name);
        passMethod(P, 'getParameter', 'webgl', (self, args) => {
          const p = args[0] >>> 0;
          return p === 0x9245 ? 'UNMASKED_VENDOR' : p === 0x9246 ? 'UNMASKED_RENDERER' : '0x' + numToString(p, 16);
        }, (self, args, r) => ((args[0] >>> 0) === 0x9246 || (args[0] >>> 0) === 0x9245 ? r : undefined));
        passMethod(P, 'getSupportedExtensions', 'webgl');
        passMethod(P, 'getShaderPrecisionFormat', 'webgl');
      }
      passMethod(CP('OfflineAudioContext'), 'startRendering', 'audio', null, () => (M.audio ? 'per-site noise' : 'real audio'));
      passMethod(CP('BaseAudioContext'), 'createDynamicsCompressor', 'audio');
      passMethod(CP('BaseAudioContext'), 'createOscillator', 'audio');
      const fontGet = CP('CanvasRenderingContext2D') && rGOPD(CP('CanvasRenderingContext2D'), 'font');
      passMethod(CP('CanvasRenderingContext2D'), 'measureText', 'fonts', (self) => 'measure ' + rApply(fontGet.get, self, []));
      passMethod(CP('FontFaceSet'), 'check', 'fonts', (self, args) => 'check ' + short(args[0]));
      if (G.queryLocalFonts) passMethod(findOwner(G, 'queryLocalFonts'), 'queryLocalFonts', 'fonts');
      if (NAVP) {
        for (const k of ['userAgent', 'appVersion', 'platform', 'language', 'languages', 'hardwareConcurrency', 'deviceMemory',
          'plugins', 'mimeTypes', 'maxTouchPoints', 'vendor', 'webdriver', 'doNotTrack', 'cookieEnabled', 'connection',
          'pdfViewerEnabled', 'userAgentData', 'mediaDevices', 'keyboard', 'gpu']) passGetter(NAVP, k, 'navigator');
      }
      const SCP = CP('Screen');
      if (SCP) for (const k of ['width', 'height', 'availWidth', 'availHeight', 'availLeft', 'availTop', 'colorDepth', 'pixelDepth', 'orientation']) passGetter(SCP, k, 'screen');
      passGetter(findOwner(G, 'devicePixelRatio'), 'devicePixelRatio', 'screen');
    }

    return api;
  }

  /**
   * What these policies (one per line or comma) refuse, added to what `was` refuses already:
   *   worker  a worker from a blob: URL
   *   load    such a worker loading another blob: script
   *   self    it loading a script of the site itself
   *   types   it loading any script by a plain address (Trusted Types)
   */
  function cspLimits(text, was) {
    const out = { __proto__: null, worker: was.worker, load: was.load, self: was.self, types: was.types };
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
    }
    return out;
  }

  // ---------------- stand-ins ----------------
  // Frames that are cut off from the page (sandboxed, data:) get their values a moment after their
  // first script. Until then they show a plain device that says nothing about the real one.
  const newLog = () => ({ __proto__: null, changes: [], hooks: [] });
  function standIn(G, device, clock) {
    const ua = G.navigator.userAgent;
    const gpu = ObjCreate(null);
    const intel = 'ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) Direct3D11 vs_5_0 ps_5_0, D3D11)';
    gpu.vendor = strIndexOf(ua, 'Mac') !== -1 ? 'Google Inc. (Apple)' : 'Google Inc. (Intel)';
    gpu.renderer = strIndexOf(ua, 'Mac') !== -1 ? 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)'
      : strIndexOf(ua, 'Linux') !== -1 ? 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL 4.6)' : intel;
    return {
      __proto__: null,
      site: '', // not known here
      seed: rApply(getRandomValues, cryptoObj, [new Uint32Array(1)])[0],
      modules: { __proto__: null, navigator: device, canvas: device, webgl: device, audio: device, timezone: clock, webrtc: true, workers: true, sharedWorkers: true, detect: true },
      nav: { __proto__: null, hardwareConcurrency: 8, deviceMemory: 8 },
      gpu,
      timezone: clock ? 'UTC' : null,
      tzChecked: true,
      webrtc: { __proto__: null, mode: 'filter', exitIp: 'none' },
      closeOnDrop: true,
    };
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
    if (!api) return;
    was.next = { __proto__: null, api, cfg };
    // what was started meanwhile: close it with the rest, and let it follow the VPN
    api.sockets = was.sockets;
    api.blobs = was.blobs;
    api.dropName = was.dropName;
    api.workers = was.workers;
    api.plain += was.plain;
    api.deaf += was.deaf;
    for (let i = 0; i < api.sockets.length; i++) api.sockets[i].hold(api.held);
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
    arrPush(family.registries, registry);
    const api = {
      __proto__: null,
      family,
      registry,
      // Fingerprinting-detector counters (module 14), shared by this instance's realms.
      counters: ObjCreate(null),
      noted: 0, // characters kept in them
      // blob: URL -> the Blob the page made it from, so workers can be wrapped without reading
      // the blob back (some sites' connect-src forbids fetching blob: URLs).
      blobs: ObjCreate(null),
      // Why something couldn't be covered (read by the site check).
      diag: ObjCreate(null),
      // what the page's policy refuses (told by bridge.js, or by the page that made this worker)
      csp: cfg.csp || { __proto__: null, worker: false, load: false, self: false, types: false },
      workers: 0, // started so far: they keep their clock, so the page must too
      plain: 0, // workers that had to start without Alibi: they see the real device
      dead: 0, // workers the browser refused to start with Alibi in them
      realms: [], // frames inside a frame that still waits for its values
      next: null, // what took over from the stand-ins
      tellWorkers,
      movers: [], // change timezone and language in place, see 'move'
      paused: false, // the counter ignores Alibi's own site check
      sockets: [], // open WebSockets, see closeOnDrop
      dropName: cfg.dropName || (getRandomValues ? randomName() : ''),
      dropChannel: null,
      held: !!cfg.held, // sites are blocked: new calls must not contact anybody
      lateHosts: [], // what workers closed: they answer a moment later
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
            // started workers itself that nobody can tell: the page has to know
            if (api.plain + api.deaf + api.loose) rApply(bcPost, api.dropChannel, ['unreached']);
          }
          else if (typeof d === 'string' && strSlice(d, 0, 1) === 'm') move(JSONparse(strSlice(d, 1)));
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
        docAdd(link.line, 'covers', (e) => {
          let w = null;
          try {
            w = rApply(rGOPD(G.HTMLIFrameElement.prototype, 'contentWindow').get, relatedOf(e), []);
            if (w && wsHas(family.patched, w.Function.prototype)) docDispatch(link.line, new CE('covered'));
          } catch (_) { /* another kind of frame */ }
        });
      },
    };
    function answer(ask, data, G) {
      switch (ask) {
        case 'state': return bare({ ok: true, by: 'own', site: cfg.site, plain: api.plain, dead: api.dead, deaf: api.deaf + api.loose });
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
          return true;
        case 'pause': case 'resume':
          api.paused = ask === 'pause';
          return true;
        case 'hold':
          api.held = !!data;
          for (let i = 0; i < api.sockets.length; i++) api.sockets[i].hold(api.held);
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
      let ok = !api.deaf;
      for (let i = 0; i < api.movers.length; i++) {
        try {
          api.movers[i](to);
        } catch (_) {
          ok = false; // a zone this browser doesn't know: keep the old one
        }
      }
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
      for (let i = 0; i < family.registries.length; i++) if (wmHas(family.registries[i], W)) out.workerHooked = true;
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

  // ======================================================================
  // Boot
  // ======================================================================
  const G = self;
  const start = (raw, link) => {
    const cfg = bare(raw);
    // the test pages pass a plain config
    if (cfg.site === undefined) cfg.site = G.location.hostname;
    if (cfg.seed === undefined) cfg.seed = hashStr(cfg.site);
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
    };
    docAdd(document, 'load', on);
    docDispatch(document, new FE('load')); // no related node: that's the question
    docRemove(document, 'load', on);
    return link;
  };
  if (typeof BOOT_CFG === 'function') {
    const begin = (link) => start(BOOT_CFG(link.isPrivate), link);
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
      evStopNow(e);
      wait(late);
    };
    docAdd(document, 'load', onReady);
  }
  function wait(link) {
    let started = false;
    let waiting = null; // the stand-ins
    docAdd(link.line, 'ask', (e) => {
      const d = getDetail(e);
      if (started || strSlice(d, 0, 7) !== 'config|') return;
      started = true;
      evStopNow(e); // this question is answered; the core listens from now on
      const raw = JSONparse(strSlice(d, 7));
      if (waiting) settle(waiting.api, G, waiting.log, bare(raw), link);
      else if (raw) start(raw, link);
    });
    // A frame of the same site has its values from the page above by the time this returns.
    docDispatch(link.line, new CE('want'));
    if (started || !opaque || web || (!link.device && !link.clock)) return;
    const c = ObjCreate(null);
    c.log = newLog();
    const api = alibiCore(standIn(G, link.device, link.clock), G, c);
    if (api) waiting = { __proto__: null, api, log: c.log };
  }
})(typeof __ALIBI_CFG__ === 'undefined' ? null : __ALIBI_CFG__);
//# sourceURL=alibi-core.js
