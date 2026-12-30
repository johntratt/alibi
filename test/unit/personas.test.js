import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPersona, fakesDevice, gpuArchOf, gpuSpeedOf, nearCards, localeForCountry } from '../../lib/personas.js';
import { userScriptsSwitch } from '../../lib/realfacts.js';
import { ZONES } from '../../lib/zones-data.js';
import { OS_DEFS, GPUS } from '../../lib/devices-data.js';

test('country locales are valid tags Chrome can format with', () => {
  let n = 0;
  for (const cc of Object.keys(ZONES)) {
    const loc = localeForCountry(cc);
    if (!loc) continue;
    n++;
    assert.deepEqual(Intl.getCanonicalLocales(loc), [loc], `${cc}: ${loc} is not canonical`);
    assert.ok(Intl.DateTimeFormat.supportedLocalesOf([loc]).length, `${cc}: ${loc} not supported`);
    assert.equal(new Intl.Locale(loc).maximize().region, cc, `${cc}: ${loc} names another country`);
  }
  assert.ok(n >= 140, `only ${n} countries have a locale`);
});

const realPc = (os, renderer, over = {}) => ({ os, ua: 'Mozilla/5.0 (X) Chrome/160.0.0.0', hardwareConcurrency: 16, deviceMemory: 16, gpu: { vendor: 'Google Inc.', renderer }, ...over });
const build = (real, seed, persona = {}) => buildPersona({
  real, geo: null,
  settings: { masterSeed: seed, modules: { webgl: true }, vpn: { type: 'none' }, persona: { os: 'auto', tier: 'auto', salt: '', languages: '', timezone: '', ...persona } },
});
const PCS = {
  windows: realPc('windows', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 (0x00002507) Direct3D11 vs_5_0 ps_5_0, D3D11)'),
  macos: realPc('macos', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', { hardwareConcurrency: 8 }),
  linux: realPc('linux', 'ANGLE (AMD, AMD Radeon RX 6600 (radeonsi, navi23, LLVM 15.0.7, DRM 3.49, 6.1.0), OpenGL 4.6)'),
};
for (const [os, real] of Object.entries(PCS)) {
  test(`${os}: the made-up device is a close relative of the real one, never a better one`, () => {
    const gpus = new Set();
    for (let i = 0; i < 60; i++) {
      const p = build(real, `seed${i}`);
      assert.equal(p.os, os);
      assert.equal(p.crossOs, false);
      assert.ok(p.nav.hardwareConcurrency <= real.hardwareConcurrency && p.nav.hardwareConcurrency >= real.hardwareConcurrency / 2);
      assert.ok(p.nav.deviceMemory <= real.deviceMemory);
      assert.equal(p.nav.userAgent, null); // the real user agent stays
      if (p.gpu) {
        assert.equal(gpuArchOf(p.gpu), gpuArchOf(real.gpu), p.gpu.renderer);
        gpus.add(p.gpu.renderer);
      }
    }
    assert.ok(gpus.size >= 1);
  });
}

test('fakesDevice: only when a worker Alibi can\'t reach would say something else', () => {
  assert.equal(fakesDevice(build(PCS.windows, 'a')), true);
  assert.equal(fakesDevice(null), false);
  const brave = { braveDeferral: true, timezone: null, locale: null, nav: { hardwareConcurrency: 8 } };
  assert.equal(fakesDevice(brave), false);
  assert.equal(fakesDevice({ ...brave, timezone: 'Asia/Tokyo' }), true);
});

test('the name of the user scripts switch follows the Chrome version', () => {
  assert.match(userScriptsSwitch('Chrome/137.0.0.0'), /Developer mode/);
  assert.match(userScriptsSwitch('Chrome/138.0.0.0'), /Allow User Scripts/);
});

test('device data: every line has the form the code expects', () => {
  for (const [os, d] of Object.entries(OS_DEFS)) {
    for (const k of ['platformVersions', 'screens', 'cores', 'memory']) for (const [v, weight] of d[k]) assert.ok(v && weight > 0, `${os}.${k}`);
    for (const [[w, h, dpr, bar]] of d.screens) assert.ok(w >= 1024 && h >= 700 && dpr >= 1 && bar >= 0 && bar < 100, `${os}: ${w}x${h}`);
    for (const [n] of d.cores) assert.ok(Number.isInteger(n) && n >= 2 && n <= 64, `${os}: ${n} cores`);
  }
  for (const [vendor, systems] of Object.entries(GPUS)) for (const [os, rows] of Object.entries(systems)) {
    assert.ok(OS_DEFS[os], `${vendor}: ${os}`);
    assert.equal(new Set(rows.map((r) => r.join())).size, rows.length, `${vendor}.${os} has a line twice`);
    for (const r of rows) {
      assert.equal(r.length, os === 'windows' ? 4 : 3, r.join());
      if (os === 'windows') assert.match(r[2], /^[0-9A-F]{4}$/);
      assert.match(r.at(-1), /^[a-z]+(-[a-z0-9]+)?$/);
      const renderer = os === 'windows' ? `ANGLE (${r[0]}, ${r[1]} (0x0000${r[2]}) Direct3D11 vs_5_0 ps_5_0, D3D11)` : r[1];
      assert.equal(gpuArchOf({ vendor: '', renderer }), r.at(-1), renderer); // a real card like this is recognised as that kind
    }
  }
});

test('no device that was never sold: many threads with 4 GB, a Mac chip with cores it never had', () => {
  const sold = { M1: [8], 'M1 Pro': [8, 10], M2: [8], 'M2 Pro': [10, 12], M3: [8], 'M3 Pro': [11, 12] };
  for (const tier of ['auto', 'low', 'high']) {
    for (let i = 0; i < 300; i++) {
      const pc = build({ ...PCS.windows, hardwareConcurrency: 24, deviceMemory: 8 }, `s${i}`, { tier });
      assert.ok(pc.nav.hardwareConcurrency < 12 || pc.nav.deviceMemory >= 8, `${pc.nav.hardwareConcurrency} threads, ${pc.nav.deviceMemory} GB`);
      const mac = build(PCS.windows, `s${i}`, { tier, os: 'macos' });
      const chip = /Apple (M\d(?: Pro)?),/.exec(mac.gpu.renderer)[1];
      assert.ok(mac.nav.deviceMemory >= 8, `${chip} with ${mac.nav.deviceMemory} GB`);
      assert.ok(sold[chip].includes(mac.nav.hardwareConcurrency), `${chip} with ${mac.nav.hardwareConcurrency} cores`);
    }
  }
});

test('on a Mac itself: no chip with a number of cores it never had', () => {
  const sold = { M1: [8], 'M1 Pro': [8, 10], M2: [8], 'M2 Pro': [10, 12], M3: [8], 'M3 Pro': [11, 12] };
  let changed = 0;
  for (const [chip, cores] of [['M1', 8], ['M2', 8], ['M2 Pro', 12], ['M3', 8], ['M3 Pro', 11], ['M1 Max', 10], ['M4', 10]]) {
    const real = realPc('macos', `ANGLE (Apple, ANGLE Metal Renderer: Apple ${chip}, Unspecified Version)`, { hardwareConcurrency: cores });
    for (let i = 0; i < 100; i++) {
      const p = build(real, `m${i}`);
      assert.ok(build({ ...real, deviceMemory: 8 }, `m${i}`).nav.deviceMemory >= 8);
      const said = /Apple (M\d(?: Pro| Max)?),/.exec(p.gpu.renderer)[1];
      assert.equal(!!p.gpu.real, said === chip); // the popup says when it is the real one
      const n = p.nav.hardwareConcurrency;
      if (said !== chip) changed++;
      assert.ok(said === chip ? n === cores : sold[said].includes(n) && n <= cores, `real ${chip}/${cores}: ${said}/${n}`);
    }
  }
  assert.ok(changed > 0);
});

test('a made-up system: no 12 threads with 4 GB', () => {
  for (const os of ['windows', 'linux', 'macos']) for (let i = 0; i < 300; i++) {
    const p = build(PCS.macos, `x${i}`, { os, tier: i % 2 ? 'high' : 'auto' });
    assert.ok(p.nav.hardwareConcurrency < 12 || p.nav.deviceMemory >= 8, `${os} ${p.nav.hardwareConcurrency}/${p.nav.deviceMemory}`);
  }
});

test('chosen languages reach pages the way a browser writes them, each once', () => {
  assert.deepEqual(build(PCS.windows, 'a', { languages: 'EN-us, de-de,de-DE' }).nav.languages, ['en-US', 'de-DE']);
});

test('the made-up graphics card draws about as fast as the real one, and there always is one', () => {
  const text = ([vendor, name, id]) => `ANGLE (${vendor}, ${name} (0x0000${id}) Direct3D11 vs_5_0 ps_5_0, D3D11)`;
  const windows = Object.values(GPUS).flatMap((v) => v.windows || []);
  for (const row of windows) {
    const real = realPc('windows', text(row));
    const seen = new Set();
    for (let i = 0; i < 40; i++) seen.add(build(real, i.toString(16).padStart(32, '0')).gpu.renderer);
    assert.ok(!seen.has(text(row)), `${row[1]}: the real card`);
    for (const r of seen) {
      const times = gpuSpeedOf(r) / gpuSpeedOf(text(row));
      // The laptop chip 1681 has no close relative whose name we know for sure: the nearest one is taken.
      if (gpuSpeedOf(r) && row[2] !== '1681') assert.ok(times < 1.9 && times > 0.5, `${row[1]} as ${r}: ${times.toFixed(2)} times as fast`);
    }
  }
  assert.equal(gpuSpeedOf(text(['NVIDIA', 'NVIDIA GeForce RTX 3060 Ti', '2489'])), 130); // not the 3060's
  assert.equal(gpuSpeedOf(text(['NVIDIA', 'NVIDIA GeForce RTX 3060 Laptop GPU', '2520'])), 75);
  const pool = [{ r: text(['NVIDIA', 'NVIDIA GeForce RTX 3050', '2507']) }, { r: text(['NVIDIA', 'NVIDIA GeForce RTX 3080', '2206']) }];
  assert.deepEqual(nearCards(pool, { renderer: 'a card nobody knows' }), pool);
  assert.equal(nearCards(pool, { renderer: 'NVIDIA GeForce RTX 3090' }).length, 1);
});
