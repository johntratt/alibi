/**
 * Cuts the full settings down to what one site may have.
 *
 * The identity seed has to be in the script that runs in front of each page (it can't wait for an
 * answer). But a page can get into its own frames before that script does, and replace every
 * method and constructor there. So the functions below that go to pages follow one rule: until the
 * seed is hashed, nothing a page can replace is used. No method calls, no iteration, no globals
 * except the unforgeable `window` and `location`, no property that might be missing (a getter on
 * Object.prototype would see the object). test/e2e/race.spec.js attacks exactly this.
 *
 * Everything that isn't needed stays out: no real timezone, and other sites only as hashes.
 */
import { PSL } from './psl.js';
import { siteOfHost } from './site.js';

// ---------------- constants, computed here, in the extension ----------------
const SHA_K = (() => {
  const primes = [];
  for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
  return primes.map((p) => { const x = Math.cbrt(p); return ((x - Math.floor(x)) * 4294967296) >>> 0; });
})();
const CODES = { __proto__: null }; // printable ASCII, instead of charCodeAt
for (let c = 32; c < 127; c++) CODES[String.fromCharCode(c)] = c;

// ---------------- these go to pages as source text ----------------
/** SHA-256 of an ASCII string as eight 32-bit numbers. */
export function sha256(K, CODE, text) {
  const n = text.length;
  const blocks = ((n + 8) >> 6) + 1;
  let h0 = 0x6a09e667; let h1 = 0xbb67ae85; let h2 = 0x3c6ef372; let h3 = 0xa54ff53a;
  let h4 = 0x510e527f; let h5 = 0x9b05688c; let h6 = 0x1f83d9ab; let h7 = 0x5be0cd19;
  for (let o = 0; o < blocks; o++) {
    const w = { __proto__: null };
    for (let i = 0; i < 16; i++) {
      let word = 0;
      for (let k = 0; k < 4; k++) {
        const p = o * 64 + i * 4 + k;
        word = (word << 8) | (p < n ? CODE[text[p]] || 63 : p === n ? 0x80 : 0);
      }
      w[i] = word;
    }
    if (o === blocks - 1) w[15] = n * 8;
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15];
      const b = w[i - 2];
      w[i] = (w[i - 16] + (((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)) + w[i - 7] +
        (((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10))) | 0;
    }
    let a = h0; let b = h1; let c = h2; let d = h3; let e = h4; let f = h5; let g = h6; let h = h7;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }
  return [h0 >>> 0, h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0, h5 >>> 0, h6 >>> 0, h7 >>> 0];
}

/** Under which key a site's own rules are stored, so the list doesn't say which sites you know. */
export function siteKey(K, CODE, seed, site) {
  const h = sha256(K, CODE, 'name|' + seed + '|' + site);
  return 's' + h[0] + '-' + h[1] + '-' + h[2];
}

/** The top-level site, also from inside a cross-origin frame. */
export function siteHere(P) {
  let host = '';
  let last = '';
  try {
    host = window.top.location.hostname;
    // A blob: address has no host, but says whose it is. Not window.top.origin: a page can put another one there.
    if (!host) last = window.top.location.origin;
  } catch (_) { /* another site */ }
  if (!host) {
    if (last === '' || last === 'null') {
      // copies own entries only: what a page adds to the prototype doesn't count
      const list = { __proto__: null, ...location.ancestorOrigins };
      last = '';
      for (let i = 0; list[i] !== undefined; i++) last = list[i];
    }
    let i = 0;
    while (i < last.length && !(last[i] === '/' && last[i - 1] === '/')) i++;
    for (i++; i < last.length; i++) {
      if (last[i] === ':' && (host[0] !== '[' || host[host.length - 1] === ']')) break; // the port
      host += last[i];
    }
  }
  return host ? siteOfHost(P, host) : 'unknown';
}

/** What the core gets on `site`. A: shared values, S: identity seed, V: the private windows' identity. */
export function siteConfig(K, CODE, A, S, V, site, isPrivate, load) {
  const own = A.sites[siteKey(K, CODE, S, site)];
  const salt = own ? own.salt : ''; // "New identity here"
  const who = isPrivate && V !== null ? V : A;
  const modules = { __proto__: null, ...A.modules };
  if (own) for (let i = 0; i < own.off.length; i++) modules[own.off[i]] = false;
  if (modules.navigator === false) modules.intl = false; // navigator says the real language there: dates and numbers too
  const h = sha256(K, CODE, 'seed|' + (isPrivate && V !== null ? V.seed : S) + '|' + site + '|' + salt + '|' + load);
  return {
    __proto__: null,
    v: 1,
    site,
    seed: [h[0], h[1]], // the 64-bit key of everything made up for this site
    modules,
    blank: A.blank === true && modules.canvas === true,
    nav: who.nav,
    gpu: who.gpu,
    screen: who.screen,
    timezone: A.timezone,
    tzChecked: A.tzChecked,
    locale: A.locale,
    webrtc: A.webrtc,
    geo: A.geo,
    media: A.media,
    fonts: A.fonts,
    closeOnDrop: A.closeOnDrop,
  };
}

/** Rotation "every page load". A page may know or choose this: the site is hashed along with it. */
export function loadSalt() {
  const r = crypto.getRandomValues(new Uint32Array(4));
  return '' + r[0] + '.' + r[1] + '.' + r[2] + '.' + r[3];
}

// ---------------- extension side ----------------
const ASCII = (s) => /^[ -~]*$/.test(s);

/** Settings as made by makeInjectConfig() in background.js -> the parts above. */
export function splitConfig(cfg) {
  const { masterSeed, private: priv, siteSalts = {}, siteRules = {}, excludedSites = [], ...shared } = cfg;
  if (!ASCII(masterSeed)) throw new Error('the identity seed has to be plain text');
  const sites = {};
  for (const site of new Set([...Object.keys(siteSalts), ...Object.keys(siteRules)])) {
    const off = Object.entries(siteRules[site] || {}).filter(([, v]) => v === false).map(([k]) => k);
    const salt = siteSalts[site] || '';
    if (off.length || salt) sites[siteKey(SHA_K, CODES, masterSeed, site)] = { salt, off };
  }
  for (const site of excludedSites) sites[siteKey(SHA_K, CODES, masterSeed, site)] = { salt: '', off: [], out: true };
  return {
    A: { ...shared, sites },
    S: masterSeed,
    V: priv ? { seed: priv.masterSeed, nav: priv.nav, gpu: priv.gpu, screen: priv.screen } : null,
  };
}

/** One site's values, for frames the extension answers itself. */
export function configFor(cfg, site, isPrivate = false) {
  const { A, S, V } = splitConfig(cfg);
  return siteConfig(SHA_K, CODES, literalCopy(A), S, V && literalCopy(V), site, isPrivate, A.rotate === 'load' ? loadSalt() : '');
}

/** The same value without prototypes, like literal() makes in the page. */
function literalCopy(v) {
  if (Array.isArray(v)) return v.map(literalCopy);
  if (v === null || typeof v !== 'object') return v;
  return Object.assign(Object.create(null), Object.fromEntries(Object.entries(v).map(([k, x]) => [k, literalCopy(x)])));
}

/** Source text for a value whose objects have no prototype. */
export function literal(v) {
  if (Array.isArray(v)) return `[${v.map(literal).join(',')}]`;
  if (v === null || typeof v !== 'object') return v === undefined ? 'undefined' : JSON.stringify(v);
  return `{__proto__:null,${Object.entries(v).map(([k, x]) => `${k === '__proto__' ? '["__proto__"]' : JSON.stringify(k)}:${literal(x)}`).join(',')}}`;
}

/**
 * The script for every page: `core` (inject.js) with a function in front that makes this site's
 * config, or 'off' in place of it where the site in the address bar is one Alibi is turned off for. Strict
 * from the first line, so no stack trace or `arguments` hands a page our functions.
 */
export function pageScript(cfg, core) {
  const { A, S, V } = splitConfig(cfg);
  return `'use strict';
(function () {
const __ALIBI_CFG__ = (function () {
const K = ${literal(SHA_K)}, CODE = ${literal(CODES)}, P = ${literal(PSL)};
const A = ${literal(A)}, S = ${literal(S)}, V = ${literal(V)};
${[sha256, siteKey, siteOfHost, siteHere, siteConfig, loadSalt].join('\n')}
const here = A.sites[siteKey(K, CODE, S, siteHere(P))];
if (here && here.out) return 'off';
return function (isPrivate) { return siteConfig(K, CODE, A, S, V, siteHere(P), isPrivate, A.rotate === 'load' ? loadSalt() : ''); };
})();
${core}
})();`;
}
