/**
 * "This site is fingerprinting you": turns the counters inject.js keeps (module 14) into a short
 * list of techniques the site used, with what Alibi answered.
 */

/**
 * Runs in the page's MAIN world (chrome.scripting.executeScript, every frame). Alibi's toString
 * hook hands its internal API only to a caller that knows the secret token, so pages can't read
 * this. Must stay self-contained.
 */
export function readCounters(token) {
  try {
    // `this` = token first: page wrappers around toString (e.g. error-reporting scripts) pass it through
    let api;
    try {
      api = Function.prototype.toString.call(token, token);
    } catch (_) {
      api = Function.prototype.toString.call(undefined, token);
    }
    if (!api || api.__alibi !== token || !api.counters) return null;
    return JSON.parse(JSON.stringify(api.counters));
  } catch (_) {
    return null;
  }
}

/** Add the counters of several frames together. */
export function mergeCounters(list) {
  const out = {};
  for (const c of list) {
    if (!c) continue;
    for (const [cat, v] of Object.entries(c)) {
      const o = out[cat] || (out[cat] = { n: 0, keys: {}, ret: {} });
      o.n += v.n || 0;
      for (const [k, n] of Object.entries(v.keys || {})) o.keys[k] = (o.keys[k] || 0) + n;
      for (const [k, r] of Object.entries(v.ret || {})) if (!(k in o.ret)) o.ret[k] = r;
    }
  }
  return out;
}

const LABELS = {
  canvas: 'Canvas image read',
  webgl: 'WebGL graphics details',
  audio: 'Audio fingerprint',
  fonts: 'Font probing',
  navigator: 'Browser and device details',
  screen: 'Screen details',
};

/**
 * @returns {{ techniques: {id,label,count,distinct,detail,returned:[string,string][]}[], count: number }}
 *   count = number of techniques that look like fingerprinting rather than normal use.
 */
export function classifyTracking(counters) {
  const techniques = [];
  const c = (id) => counters[id] || { n: 0, keys: {}, ret: {} };
  const distinct = (id) => Object.keys(c(id).keys).length;
  const add = (id, hit, detail) => {
    if (!hit) return;
    const v = c(id);
    techniques.push({ id, label: LABELS[id], count: v.n, distinct: distinct(id), detail, returned: Object.entries(v.ret).slice(0, 6) });
  };
  const keys = (id) => c(id).keys;

  // Reading a canvas back is what canvas fingerprinting is (drawing alone isn't).
  add('canvas', c('canvas').n > 0, `${c('canvas').n} read${c('canvas').n === 1 ? '' : 's'} of drawn pixels`);
  // A real WebGL app asks for a few parameters; fingerprinters sweep many, or the unmasked GPU name.
  const gl = keys('webgl');
  const unmasked = gl.UNMASKED_RENDERER || gl.UNMASKED_VENDOR;
  add('webgl', distinct('webgl') >= 8 || unmasked,
    `${distinct('webgl')} different values${unmasked ? ', including your GPU name' : ''}`);
  // Rendering audio offline with no one listening is only done to fingerprint.
  add('audio', (keys('audio').startRendering || 0) > 0, 'rendered sound offline to measure it');
  // Measuring the same text in many fonts = asking which fonts are installed.
  const fontKeys = Object.keys(keys('fonts'));
  const fontsProbed = fontKeys.filter((k) => k.startsWith('measure ') || k.startsWith('check ')).length;
  add('fonts', fontsProbed >= 10 || 'queryLocalFonts' in keys('fonts'), `${fontsProbed} fonts tested`);
  add('navigator', distinct('navigator') >= 8, `${distinct('navigator')} properties read`);
  add('screen', distinct('screen') >= 5, `${distinct('screen')} properties read`);
  return { techniques, count: techniques.length };
}
