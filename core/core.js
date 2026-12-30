/**
 * Alibi's page core. tools/bundle.js makes inject.js from the files in core/.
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
// Covers one realm `G` (a window, a frame's window, or a worker): the tools for that, then every part in order.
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
  if (!ctx.redo && wsHas(api.family.patched, FP)) { // by this one, or by the page above
    if (ctx.link) {
      api.lend(ctx.link);
      api.ownPolicy(ctx.link, FP);
    }
    const refont = wmGet(api.family.refont, FP);
    if (refont) refont();
    const rewatch = wmGet(api.family.rewatch, FP);
    if (rewatch) rewatch();
    return null;
  }
  wsAdd(api.family.patched, FP);
  if (ctx.link) api.serve(ctx.link, G);

  const registry = api.registry;
  const M = cfg.modules || ObjCreate(null);
  const isWorker = typeof G.document === 'undefined';
  const site = cfg.site;
  const keyed = keyedHash(cfg.seed);

  // ---------- realm-native helpers ----------
  const realmToString = FP.toString;
  const realmJSONparse = G.JSON.parse;
  const toRealm = (v) => rApply(realmJSONparse, G.JSON, [JSONstringify(v)]);
  const realmFreeze = G.Object.freeze;

  function nativeSrc(fn) {
    // A function we already wrapped (hooks can stack): report the original native source.
    const s = api.family.registries.find((texts) => wmGet(texts, fn));
    return s !== undefined ? s : rApply(realmToString, fn, []);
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
  const remember = (target, key, kind, hook, set, first, orig) => {
    if (log) arrPush(log.hooks, { __proto__: null, target, key, kind, hook, set, standIn: first, orig, used: false });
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
          // an argument that isn't there is undefined, whatever a page put on Array.prototype
          rSetProto(args, null);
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
      }, impl, orig);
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
        }, get, og);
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
        }, set, os);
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
        // own properties: a page can put an `apply` on Object.prototype, which would get the original
        if (x && rGOPD(x, 'construct')) {
          handler.construct = function (t, args, nt) {
            rSetProto(args, null);
            try {
              return x.construct(t, args, nt);
            } catch (e) {
              throw scrub(e, ErrorC, handler.construct);
            }
          };
        }
        if (x && rGOPD(x, 'apply')) {
          handler.apply = function (t, self, args) {
            rSetProto(args, null);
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
      remember(owner, key, 'new', P, use, traps, Orig);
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
  /**
   * Goes on with what the browser promised. then() asks the promise for its `constructor`, and a page can
   * answer that on Promise.prototype: it would hold the promise before us, with everything still in it.
   */
  const then = (p, done, failed) => {
    rDefine(p, 'constructor', { value: undefined, configurable: true });
    return rApply(pThen, p, [done, failed || cleaned]);
  };
  const cleaned = (e) => { throw scrub(e, ErrorC); };
  /** The browser's own promise, but what it fails with doesn't name Alibi. Something that isn't a promise stays. */
  const tidied = (p) => {
    try {
      return then(p);
    } catch (_) {
      return p;
    }
  };
  /** Reads `key` of an object of class `name` with the browser's own getter, which a page can't replace. */
  const reader = (name, key) => {
    const d = G[name] && rGOPD(G[name].prototype, key);
    return d && d.get ? (o) => rApply(d.get, o, []) : null;
  };

  /** `follow` changes the timezone or language of this realm in place, see 'move' in api.js. */
  const onMove = (follow) => {
    let own = wmGet(api.follow, FP);
    if (!own) {
      wmSet(api.follow, FP, own = []);
      api.movers.add(FP);
    }
    arrPush(own, follow);
  };

  const NAVP = (G.Navigator || G.WorkerNavigator || ObjCreate(null)).prototype;

  // What the parts get. No prototype: a getter a page put on Object.prototype must not see it.
  const K = { __proto__: null, FP, api, reader, hookMethod, cfg, G, M, toRealm, realmFreeze, hookAccessor, spoofGetter, then, tidied, keyed, ctx, hookCtor, onMove, isWorker, change, log, ErrorC, site, NAVP, hear: null };
  // The order counts: the function texts first, and the counter last, so that it sees what the page got.
  coverToString(K);
  coverNavigator(K);
  pixelNoise(K);
  coverCanvas(K);
  coverWebgl(K);
  blankPictures(K);
  coverAudio(K);
  coverRects(K);
  coverScreen(K);
  coverClock(K);
  coverGeolocation(K);
  coverWebrtc(K);
  coverMedia(K);
  coverFonts(K);
  coverFrames(K);
  coverWorkers(K);
  if (!isWorker) coverRequests(K);
  coverWorklets(K);
  countReads(K);
  return api;
}
