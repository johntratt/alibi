// The browser's own functions, taken before any script of the page runs: a page that replaces them
// later can neither watch Alibi nor break it.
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
const Float32Array_ = Float32Array;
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
const viewFill = uncurry(Uint8Array.prototype.fill); // any typed array's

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
