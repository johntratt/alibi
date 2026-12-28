import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { siteOf } from '../../lib/site.js';
import { sha256, configFor, pageScript, literal } from '../../lib/sitecfg.js';

const SEED = '0123456789abcdef0123456789abcdef';
const ALL = {
  v: 1, masterSeed: SEED, rotate: null, tzChecked: true,
  siteSalts: { 'b.example': 'aa11' }, siteRules: { 'a.example': { canvas: false }, 'bank.example': { webgl: false } },
  modules: { canvas: true, webgl: true }, nav: {}, gpu: null, screen: null, timezone: 'Asia/Tokyo', locale: null, webrtc: {}, geo: {}, media: {}, fonts: null, closeOnDrop: false,
};
test('where the browser says its real language, dates and numbers are in that one too', () => {
  const all = { ...ALL, modules: { navigator: true, intl: true }, siteRules: { 'bank.example': { navigator: false } }, locale: 'bg-BG' };
  assert.equal(configFor(all, 'a.example').modules.intl, true);
  assert.equal(configFor(all, 'bank.example').modules.intl, false);
  assert.equal(cut(all, 'bank.example').modules.intl, false);
});
const plain = (v) => JSON.parse(JSON.stringify(v));
/** Run the real page script in an empty realm; the core is replaced by one that shows its config. */
function inPage(all, location, isPrivate = false, before = '') {
  const ctx = vm.createContext({ crypto: webcrypto });
  vm.runInContext(`${before}; var location = ${JSON.stringify(location)}; var window = { top: { location } };`, ctx);
  if (location.hostname === undefined) vm.runInContext('window.top = { get location() { throw new Error("cross-origin"); } };', ctx);
  return vm.runInContext(pageScript(all, `globalThis.out = __ALIBI_CFG__(${isPrivate});`) + '; JSON.stringify(out)', ctx);
}
const cut = (all, host, isPrivate) => JSON.parse(inPage(all, { hostname: host }, isPrivate));

test('SHA-256: the same as the browser\'s, for every length around the block borders', async () => {
  const K = [];
  const CODE = {};
  // take the constants the page gets, so a wrong one shows up here
  const src = pageScript(ALL, '');
  K.push(...JSON.parse(/const K = (\[.*?\])/.exec(src)[1]));
  for (let c = 32; c < 127; c++) CODE[String.fromCharCode(c)] = c;
  for (let n = 0; n < 200; n++) {
    const text = Array.from({ length: n }, (_, i) => String.fromCharCode(32 + ((i * 31 + n * 7) % 95))).join('');
    const want = new DataView(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    assert.deepEqual(sha256(K, CODE, text), Array.from({ length: 8 }, (_, i) => want.getUint32(i * 4)), `length ${n}`);
  }
});

test('a site gets nothing that belongs to the install or to another site', () => {
  const text = inPage(ALL, { hostname: 'www.a.example' });
  for (const s of [SEED, 'bank.example', 'b.example', 'aa11']) assert.ok(!text.includes(s), s);
  const c = JSON.parse(text);
  assert.equal(c.site, 'a.example');
  assert.deepEqual(c.modules, { canvas: false, webgl: true });
  assert.equal(c.tzChecked, true);
});

test('a site Alibi is turned off for gets no values at all, also inside its frames; the same site inside another one does', () => {
  const all = { ...ALL, excludedSites: ['off.example'] };
  const core = 'globalThis.out = typeof __ALIBI_CFG__ === "function" ? __ALIBI_CFG__(false).site : __ALIBI_CFG__;';
  const run = (location) => {
    const ctx = vm.createContext({ crypto: webcrypto });
    vm.runInContext(`var location = ${JSON.stringify(location)}; var window = { top: { location } };`, ctx);
    if (location.hostname === undefined) vm.runInContext('window.top = { get location() { throw new Error("cross-origin"); } };', ctx);
    return vm.runInContext(pageScript(all, core) + '; out', ctx);
  };
  assert.equal(run({ hostname: 'www.off.example' }), 'off');
  assert.equal(run({ ancestorOrigins: { 0: 'https://x.example', 1: 'https://off.example' } }), 'off');
  assert.equal(run({ ancestorOrigins: { 0: 'https://off.example', 1: 'https://x.example' } }), 'x.example');
  assert.equal(run({ ancestorOrigins: {} }), 'unknown');
  assert.ok(!pageScript(all, '').includes('off.example'));
});

test('the script for pages names no other site and no real timezone', () => {
  const script = pageScript(ALL, '');
  for (const s of ['bank.example', 'b.example', 'a.example', 'realTimezone', 'token']) assert.ok(!script.includes(s), s);
});

test('seed: stable per site, new with a site salt, new on every load when asked', () => {
  assert.deepEqual(cut(ALL, 'a.example').seed, cut(ALL, 'a.example').seed);
  assert.notDeepEqual(cut(ALL, 'a.example').seed, cut(ALL, 'c.example').seed);
  assert.notDeepEqual(cut(ALL, 'a.example').seed, cut({ ...ALL, siteSalts: { 'a.example': 'ff' } }, 'a.example').seed);
  const load = { ...ALL, rotate: 'load' };
  assert.notDeepEqual(cut(load, 'a.example').seed, cut(load, 'a.example').seed);
});

test('private windows: another seed and device, same clock and rules, nothing about the normal one', () => {
  const all = { ...ALL, nav: { hardwareConcurrency: 8 }, private: { masterSeed: 'fedcba9876543210', nav: { hardwareConcurrency: 6 }, gpu: null, screen: null } };
  const normal = cut(all, 'a.example');
  const priv = cut(all, 'a.example', true);
  assert.notDeepEqual(priv.seed, normal.seed);
  assert.equal(priv.nav.hardwareConcurrency, 6);
  assert.equal(priv.timezone, normal.timezone);
  assert.deepEqual(priv.modules, normal.modules);
  for (const c of [normal, priv]) assert.ok(!('private' in c) && !JSON.stringify(c).includes('fedcba'));
});

test('the background works out the same values as the page', () => {
  for (const h of ['www.a.example', 'b.example', 'x.github.io', 'shop.example.co.uk', '127.0.0.1', '[::1]', 'localhost']) {
    assert.deepEqual(plain(configFor(ALL, siteOf(h))), cut(ALL, h), h);
  }
});

test('in another site\'s frame: the site in the address bar decides', () => {
  const frame = (...ancestorOrigins) => JSON.parse(inPage(ALL, { ancestorOrigins })).site;
  assert.equal(frame('https://x.example', 'https://www.example.co.uk:8443'), 'example.co.uk');
  assert.equal(frame('http://192.168.1.1:81'), '192.168.1.1');
  assert.equal(frame('http://[::1]:81'), '[::1]');
  assert.equal(frame('null'), 'unknown');
});

test('every method replaced before the script runs: same answer, and none of them sees the seed', () => {
  const trap = `var seen = []; var str = String, stringify = JSON.stringify;
    var note = function (v) { try { seen[seen.length] = typeof v === 'object' ? stringify(v) : str(v); } catch (e) {} };
    for (const C of [Object, Array, String, Number, Function, RegExp, Map, Set, Math, JSON, Reflect, Uint32Array, DataView, TextEncoder = class { encode() {} }]) for (const o of [C, C.prototype]) {
      if (!o) continue;
      for (const k of Object.getOwnPropertyNames(o)) {
        const d = Object.getOwnPropertyDescriptor(o, k);
        if (k === 'constructor' || typeof d.value !== 'function' || !d.configurable || o === Function.prototype) continue;
        if (o === JSON || (o === Object && /getOwnProperty|defineProperty/.test(k))) continue;
        const f = d.value;
        Object.defineProperty(o, k, { ...d, value: function (...a) { note(this); for (let i = 0; i < a.length; i++) note(a[i]); return undefined; } });
      }
    }`;
  const ctx = vm.createContext({});
  vm.runInContext(`${trap}; var location = { hostname: 'www.a.example' }; var window = { top: { location } };
    for (const k of ['private', 'masterSeed', 'sites', 'seed', 'zz', 'salt', 'off']) Object.defineProperty(Object.prototype, k, { get() { note(this); }, configurable: true });`, ctx);
  const out = vm.runInContext(pageScript(ALL, 'globalThis.out = __ALIBI_CFG__(false);') + '; stringify(out)', ctx);
  assert.deepEqual(JSON.parse(out).seed, cut(ALL, 'a.example').seed);
  assert.ok(!vm.runInContext('seen.join === undefined ? "" : stringify(seen)', ctx).includes(SEED));
});

test('source text keeps values exactly and gives objects no prototype', () => {
  const v = { a: [1, null, 'x"y'], b: { c: false } };
  const back = vm.runInNewContext(`(${literal(v)})`);
  assert.deepEqual(plain(back), v);
  assert.equal(Object.getPrototypeOf(back.b), null);
});

test('white pictures: only when chosen, and not on a site where Drawing is off', () => {
  assert.equal(cut(ALL, 'c.example').blank, false);
  assert.equal(cut({ ...ALL, blank: true }, 'c.example').blank, true);
  assert.equal(cut({ ...ALL, blank: true }, 'a.example').blank, false);
});

test('the key of a site has 64 bits, and the hash made with it is HalfSipHash-2-4', () => {
  const { seed } = cut(ALL, 'a.example');
  assert.equal(seed.length, 2);
  for (const n of seed) assert.ok(Number.isInteger(n) && n >= 0 && n < 2 ** 32);
  const src = readFileSync(new URL('../../core/hash.js', import.meta.url), 'utf8');
  const { keyedHash } = new Function('strCharCodeAt', 'MathImul', 'strPad', `${src}; return { keyedHash };`)();
  // worked out with the reference algorithm (key 00..07; message 00..0b)
  const word = (o) => (o | ((o + 1) << 8) | ((o + 2) << 16) | ((o + 3) << 24)) >>> 0;
  assert.equal(keyedHash([word(0), word(4)])(word(0), word(4), word(8)), 797438039);
  // one bit of the key changes about half of what comes out
  const a = keyedHash([1, 2]);
  const b = keyedHash([1, 3]);
  let bits = 0;
  for (let i = 0; i < 1000; i++) for (let x = a(i, 0, 0) ^ b(i, 0, 0); x; x &= x - 1) bits++;
  assert.ok(bits > 15_500 && bits < 16_500, `${bits} of 32000`);
});
