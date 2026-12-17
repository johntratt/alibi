/**
 * "This site is fingerprinting you": turns the counters inject.js keeps (module 14) into a short
 * list of techniques the site used, with what Alibi answered.
 */
import { shortGpu } from './personas.js';

/**
 * Runs in the page's ISOLATED world (chrome.scripting.executeScript, every frame): asks the core
 * over an event whose name is this site's token (lib/sitetoken.js). The page can't see the event
 * or the answer. Must stay self-contained.
 */
export function readCounters(token) {
  let out = null;
  const reply = `r${crypto.getRandomValues(new Uint32Array(4)).join('-')}`;
  const on = (e) => { out = e.detail; };
  document.addEventListener(reply, on);
  document.dispatchEvent(new CustomEvent(token, { detail: `counters|${reply}` }));
  document.removeEventListener(reply, on);
  return typeof out === 'string' ? JSON.parse(out) : null;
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
  canvas: 'Hidden drawing test',
  webgl: 'Graphics card',
  audio: 'Hidden sound test',
  fonts: 'Installed fonts',
  navigator: 'Browser and computer',
  screen: 'Screen',
};

/**
 * @returns {{ techniques: {id,label,count,distinct,detail,returned:[string,string][],got}[], count: number }}
 *   count = number of techniques that look like fingerprinting rather than normal use.
 */
export function classifyTracking(counters) {
  const techniques = [];
  const c = (id) => counters[id] || { n: 0, keys: {}, ret: {} };
  const distinct = (id) => Object.keys(c(id).keys).length;
  const add = (id, hit, detail) => {
    if (!hit) return;
    const v = c(id);
    techniques.push({ id, label: LABELS[id], count: v.n, distinct: distinct(id), detail, returned: Object.entries(v.ret).slice(0, 6), got: v.ret });
  };
  const keys = (id) => c(id).keys;

  // Reading a canvas back is what canvas fingerprinting is (drawing alone isn't).
  add('canvas', c('canvas').n > 0, `${c('canvas').n} read${c('canvas').n === 1 ? '' : 's'} of drawn pixels`);
  // A real WebGL app asks for a few parameters; fingerprinters sweep many, or the unmasked GPU name.
  const gl = keys('webgl');
  const unmasked = gl.UNMASKED_RENDERER || gl.UNMASKED_VENDOR;
  add('webgl', distinct('webgl') >= 8 || unmasked,
    `${distinct('webgl')} value${distinct('webgl') === 1 ? '' : 's'} read${unmasked ? ', including the graphics card name' : ''}`);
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

/**
 * One technique in plain words: what the site did, what it was told, and whether that is true.
 * @param t    an entry of classifyTracking().techniques
 * @param ctx  { real: facts about the real browser, brave: Brave handles the hardware, fonts, screen: shield on }
 * @returns {{ kind: 'changed'|'brave'|'real', text: string, answers: {label,value,changed}[] }}
 */
export function explainTracking(t, ctx) {
  const real = ctx.real || {};
  const got = t.got || {};
  const answers = [];
  const answer = (label, value, truth, unit = '') => {
    if (value === undefined || value === 'undefined') return;
    answers.push({ label, value: value + unit, changed: truth !== undefined && truth !== null && String(value) !== String(truth) });
  };
  const result = (text, kind) => ({ kind: kind || (answers.some((a) => a.changed) ? 'changed' : 'real'), text, answers });

  if (t.id === 'canvas') {
    const what = 'The site drew a hidden picture. Every computer draws it a little differently, so it works like a fingerprint.';
    if (Object.values(got).includes('per-site pattern')) return result(`${what} Alibi changed the picture, so yours looks different on every site.`, 'changed');
    return ctx.brave ? result(`${what} Brave changes the picture for you.`, 'brave') : result(`${what} It got your real one.`, 'real');
  }
  if (t.id === 'webgl') {
    if (got.UNMASKED_RENDERER) answer('Graphics card', shortGpu(got.UNMASKED_RENDERER), real.gpu && shortGpu(real.gpu.renderer));
    if (!answers.length) return result('The site asked what your graphics card can do, but not for its name.', 'real');
    return result(answers[0].changed ? 'The site asked for your graphics card and got a made-up one.'
      : 'The site asked for your graphics card and got the real one.');
  }
  if (t.id === 'audio') {
    const what = 'The site played a silent sound to measure your computer.';
    if (Object.values(got).includes('per-site noise')) return result(`${what} Alibi changed the result.`, 'changed');
    return ctx.brave ? result(`${what} Brave changes the result for you.`, 'brave')
      : result(`${what} It got the real result, which many computers share. Changing it is easy to notice.`, 'real');
  }
  if (t.id === 'fonts') {
    const what = 'The site tested which fonts you have. Unusual ones make you stand out.';
    if (ctx.fonts) return result(`${what} Alibi hides the ones you installed yourself.`, 'changed');
    return ctx.brave ? result(`${what} Brave hides the ones you installed yourself.`, 'brave') : result(`${what} It can see all of yours.`, 'real');
  }
  if (t.id === 'navigator') {
    answer('Processor threads', got.hardwareConcurrency, real.hardwareConcurrency);
    answer('Memory', got.deviceMemory, real.deviceMemory, ' GB');
    answer('Language', got.language, real.languages && real.languages[0]);
    return result('The site asked about your browser and computer. Alibi keeps ordinary values real, because odd ones make you stand out.');
  }
  // A real size may differ from the stored one (second monitor), so only the shield makes it made up.
  const scr = (ctx.screen && real.screen) || {};
  if (got.width && got.height) answer('Size', `${got.width} × ${got.height}`, scr.width && `${scr.width} × ${scr.height}`);
  else if (got.availWidth && got.availHeight) answer('Usable size', `${got.availWidth} × ${got.availHeight}`, scr.availWidth && `${scr.availWidth} × ${scr.availHeight}`);
  const changed = answers.some((a) => a.changed);
  return result(changed ? 'The site asked about your screen and got made-up values.'
    : 'The site asked about your screen. Sites need this to fit the page, and a made-up size is easy to catch.');
}
