// The browser's own functions, taken before any script of the page runs: a page that replaces them
// later can neither watch Alibi nor break it.
// From here on these names mean the browser's own, also when a page puts something else there. Whatever
// Alibi uses after its start has to be taken in this file (bypass.spec.js replaces every global).
const { Proxy, Map, WeakMap, WeakSet, Uint32Array, Float32Array, Symbol, parseFloat } = globalThis;
const R = Reflect;
const rApply = R.apply;
const rConstruct = R.construct;
const rGOPD = R.getOwnPropertyDescriptor;
const rGetProto = R.getPrototypeOf;
const rSetProto = R.setPrototypeOf;
const rawDefine = R.defineProperty;
const rGet = R.get;
// prototype-less descriptor: a page's Object.prototype.get/set/value must not leak into it
const rDefine = (o, k, d) => {
  rSetProto(d, null);
  return rawDefine(o, k, d);
};
const FontFace_ = globalThis.FontFace;
const fontLoad = FontFace_ && FontFace_.prototype.load;
const fontStatus = FontFace_ && rGOPD(FontFace_.prototype, 'status').get;
const ObjCreate = Object.create;
const Object_ = Object;
const ObjKeys = Object.keys;
const FnBind = Function.prototype.bind;
const FnCall = Function.prototype.call;
const FnApply = Function.prototype.apply;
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
const bindTo = uncurry(FnBind);
const arrJoin = uncurry(Array.prototype.join);
const arrIndexOf = uncurry(Array.prototype.indexOf);
const arrFilter = uncurry(Array.prototype.filter);
// push() itself would run a setter that a page put on Array.prototype[0]
const arrPush = (list, value) => { rawDefine(list, list.length, { __proto__: null, value, writable: true, enumerable: true, configurable: true }); };
const ITERATOR = Symbol.iterator;
/**
 * A list to loop over, or to hand to the browser. `for (x of [..])` and `[a, b] = [..]` ask
 * Array.prototype for the way to do it, and a page can replace that before a new frame is covered.
 * Lists inside the list are given out the same way.
 */
const each = (list) => ({
  __proto__: null,
  [ITERATOR]() {
    let i = 0;
    return {
      __proto__: null,
      next() {
        const done = i >= list.length;
        const value = done ? undefined : list[i++];
        return { __proto__: null, done, value: isArray(value) ? each(value) : value };
      },
    };
  },
});
const RegExp_ = RegExp;
const parseHex = parseInt;
const fromCodePoint = String.fromCodePoint;
const reExec = uncurry(RegExp.prototype.exec);
/** The page let us run out of stack. What it asked for must fail then, not go on without Alibi. */
// A regular expression that finds no room says so with a SyntaxError.
const stackErrors = (G) => [G.RangeError.prototype, G.SyntaxError.prototype];
const ownStackErrors = stackErrors(globalThis);
const outOfStack = (e, kinds = ownStackErrors) => e !== null && typeof e === 'object' && (rGetProto(e) === kinds[0] || rGetProto(e) === kinds[1]);
const JSONstringify = JSON.stringify;
const JSONparse = JSON.parse;
const isArray = Array.isArray;
const encodeURI_ = encodeURIComponent;
const atob_ = typeof atob === 'undefined' ? null : atob; // this and some others: not in a worklet
const U8 = Uint8Array;
const u8Slice = uncurry(U8.prototype.slice);
const TD = typeof TextDecoder === 'undefined' ? null : TextDecoder;
const tdDecode = TD && uncurry(TD.prototype.decode);
const CE = typeof CustomEvent === 'undefined' ? null : CustomEvent;
const WeakRef_ = typeof WeakRef === 'undefined' ? null : WeakRef;
const deref = WeakRef_ && uncurry(WeakRef.prototype.deref);
// Page and workers talk about closing connections over a channel only they know the name of.
const later = typeof setTimeout === 'undefined' ? null : setTimeout;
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
const ET = typeof EventTarget === 'undefined' ? null : EventTarget.prototype;
const docAdd = ET && uncurry(ET.addEventListener);
const docRemove = ET && uncurry(ET.removeEventListener);
const docDispatch = ET && uncurry(ET.dispatchEvent);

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
const bufferSize = rGOPD(ArrayBuffer.prototype, 'byteLength').get;
const isBuffer = (b) => {
  try {
    rApply(bufferSize, b, []);
    return true;
  } catch (_) {
    return false;
  }
};
const viewFill = uncurry(Uint8Array.prototype.fill); // any typed array's
// A page can give its own array another `length`, or replace the getter: ask the browser's.
const TypedP = rGetProto(Uint8Array.prototype);
const viewLen = uncurry(rGOPD(TypedP, 'length').get);
const viewKind = uncurry(rGOPD(TypedP, Symbol.toStringTag).get); // 'Uint8Array', undefined for no typed array
/** Bytes in one entry. By its kind: a page can put another BYTES_PER_ELEMENT, or no prototype at all, on its array. */
const viewUnit = (view) => {
  const kind = viewKind(view);
  return strIndexOf(kind, '64') !== -1 ? 8 : strIndexOf(kind, '32') !== -1 ? 4 : strIndexOf(kind, '16') !== -1 ? 2 : 1;
};

const MARK = 'alibi-core';
const MANY_PIXELS = 1 << 20; // from here on only every eighth row gets the pattern: games and video, many times a second
const MAX_NOISE_PIXELS = 1 << 26; // more than that isn't copied to be saved (a quarter of a gigabyte)

/** A list whose entries go when nothing else needs them. Its functions belong to the frame that made it. */
function weakList() {
  const refs = [];
  return {
    __proto__: null,
    add(o) {
      let n = 0;
      for (let i = 0; i < refs.length; i++) if (deref(refs[i]) !== undefined) refs[n++] = refs[i];
      refs.length = n;
      arrPush(refs, new WeakRef_(o));
    },
    /** The first answer of `ask` that isn't undefined. */
    find(ask) {
      for (let i = 0; i < refs.length; i++) {
        const o = deref(refs[i]);
        const r = o === undefined ? undefined : ask(o);
        if (r !== undefined) return r;
      }
      return undefined;
    },
  };
}
/** Our own URL of a worker -> the page's, and how many lines of ours come first. */
function wrapList() {
  const all = ObjCreate(null);
  // The address of a data: worker has all of Alibi in it: its length and its end tell them apart as well.
  const nameOf = (url) => (typeof url === 'string' && strSlice(url, 0, 5) === 'data:' ? url.length + strSlice(url, -2000) : url);
  return {
    __proto__: null,
    get: (url) => all[nameOf(url)],
    set(ours, lines, url) { all[nameOf(ours)] = { __proto__: null, lines, url }; },
  };
}
/**
 * blob: URL -> the Blob the page made it from, so workers can be wrapped without reading the blob back
 * (some sites' connect-src forbids fetching blob: URLs). Kept per realm: the browser ends a frame's URLs with it.
 */
function blobList() {
  const realms = weakList();
  const own = new WeakMap();
  const holder = (url) => realms.find((realm) => {
    const urls = wmGet(own, realm);
    return urls[url] ? urls : undefined;
  });
  return {
    __proto__: null,
    get(url) {
      const urls = holder(url);
      return urls && urls[url];
    },
    set(realm, url, blob) {
      let urls = wmGet(own, realm);
      if (!urls) {
        wmSet(own, realm, urls = ObjCreate(null));
        realms.add(realm);
      }
      urls[url] = blob;
    },
    drop(url) {
      const urls = holder(url);
      if (urls) delete urls[url];
    },
  };
}
// Shared by every Alibi in this site's frames: the texts their hooks show, and the realms
// (Function.prototype objects) one of them patched already.
// Also what a canvas or a sound was made with: a page can use the methods of one frame on the objects
// of another, so all of them have to know.
// An object keeps the whole frame it was made in alive, whatever is in it. So nothing here holds on to
// something a frame made: removed frames would stay in memory until the page is closed.
const makeFamily = () => ({
  __proto__: null, patched: new WeakSet(),
  registries: weakList(),
  noisy: new WeakSet(), twoD: new WeakSet(), // canvases, see canvas.js
  formats: new WeakMap(), // a window's 2D context prototype -> its own getContextAttributes, see formatOf
  asked: new WeakSet(), // the prototypes whose function was used once
  blanks: new WeakSet(), // Alibi's own entries in any document.fonts, see fonts.js
  shownFonts: new WeakMap(), // a 2D context -> { font as drawn: font the page set }
  missingFonts: { __proto__: null, names: ObjCreate(null), count: 0 }, // a hidden name -> its stand-in, the same in every window: see shownFonts
  synth: new WeakSet(), rendered: new WeakSet(), noised: new WeakSet(), // sounds, see audio.js
  worklets: new WeakMap(), // see worklets.js
  blobs: blobList(),
  unsure: new WeakMap(), // workers started before the page's policy was known, see waitForPolicy in workers.js
  ports: new WeakMap(), // the ports of shared ones
  wrapped: wrapList(),
  rewatch: new WeakMap(), // the same -> watches the document it has now for frames
  refont: new WeakMap(), // a window's Function.prototype -> puts the stand-in fonts into the document it has now
  blankSets: new WeakMap(), // a FontFaceSet -> how many stand-ins are in it
  policies: new WeakMap(), // a window's Function.prototype -> the api that was told its security policy, when a page above covers it
  shared: new WeakMap(), // a page (its window) -> its list of shared workers, also for its frames. See workers.js
  live: new WeakSet(), lines: new WeakMap(), // windows with open connections or workers; how to tell bridge.js there. See api.js
});

/** Find the object in o's prototype chain that owns `k` (worker/window globals). */
function findOwner(o, k) {
  for (let depth = 0; o !== null && o !== undefined && depth < 20; depth++) {
    if (rGOPD(o, k)) return o;
    o = rGetProto(o);
  }
  return null;
}
