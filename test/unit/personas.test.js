import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPersona, fakesDevice, gpuArchOf, localeForCountry } from '../../lib/personas.js';
import { userScriptsSwitch } from '../../lib/realfacts.js';
import { ZONES } from '../../lib/zones-data.js';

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
