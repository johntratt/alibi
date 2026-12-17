import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTracking, explainTracking, mergeCounters } from '../../lib/tracking.js';

const cat = (keys, ret = {}) => ({ n: Object.values(keys).reduce((a, b) => a + b, 0), keys, ret });

test('a quiet site is not fingerprinting', () => {
  const r = classifyTracking({ navigator: cat({ userAgent: 1, language: 1 }), webgl: cat({ '0x1f02': 1 }) });
  assert.equal(r.count, 0);
});

test('typical fingerprinting script', () => {
  const nav = {};
  for (const k of ['userAgent', 'platform', 'language', 'languages', 'hardwareConcurrency', 'deviceMemory', 'plugins', 'vendor', 'webdriver']) nav[k] = 1;
  const r = classifyTracking({
    canvas: cat({ toDataURL: 2 }, { toDataURL: 'per-site pattern' }),
    webgl: cat({ UNMASKED_RENDERER: 1 }, { UNMASKED_RENDERER: 'ANGLE (NVIDIA ...)' }),
    audio: cat({ startRendering: 1, createOscillator: 1 }),
    navigator: cat(nav, { hardwareConcurrency: '8' }),
    screen: cat({ width: 1, height: 1, availWidth: 1, availHeight: 1, colorDepth: 1 }),
  });
  assert.deepEqual(r.techniques.map((t) => t.id), ['canvas', 'webgl', 'audio', 'navigator', 'screen']);
  assert.equal(r.count, 5);
  assert.deepEqual(r.techniques[1].returned, [['UNMASKED_RENDERER', 'ANGLE (NVIDIA ...)']]);
  assert.match(r.techniques[1].detail, /graphics card name/);
});

test('font probing needs many fonts', () => {
  const few = {};
  for (let i = 0; i < 4; i++) few[`measure 16px F${i}`] = 1;
  assert.equal(classifyTracking({ fonts: cat(few) }).count, 0);
  const many = {};
  for (let i = 0; i < 30; i++) many[`measure 72px F${i}, monospace`] = 1;
  assert.equal(classifyTracking({ fonts: cat(many) }).techniques[0].id, 'fonts');
});

test('frames are added together', () => {
  const m = mergeCounters([{ canvas: cat({ toDataURL: 1 }, { toDataURL: 'a' }) }, null, { canvas: cat({ toDataURL: 2, getImageData: 1 }, { toDataURL: 'b' }) }]);
  assert.equal(m.canvas.n, 4);
  assert.equal(m.canvas.keys.toDataURL, 3);
  assert.equal(m.canvas.ret.toDataURL, 'a');
});

const REAL = { gpu: { renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 (0x00002507) Direct3D11 vs_5_0 ps_5_0, D3D11)' }, hardwareConcurrency: 20, deviceMemory: 32, languages: ['en-US'], screen: { width: 1920, height: 1080 } };
const explain = (counters, ctx = { real: REAL }) => Object.fromEntries(classifyTracking(counters).techniques.map((t) => [t.id, explainTracking(t, ctx)]));

test('plain words: made-up and real values are told apart', () => {
  const nav = {};
  for (const k of ['userAgent', 'platform', 'language', 'languages', 'hardwareConcurrency', 'deviceMemory', 'plugins', 'vendor']) nav[k] = 1;
  const x = explain({
    webgl: cat({ UNMASKED_RENDERER: 1 }, { UNMASKED_RENDERER: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 (0x00002484) Direct3D11 vs_5_0 ps_5_0, D3D11)' }),
    navigator: cat(nav, { hardwareConcurrency: '16', deviceMemory: '32' }),
    screen: cat({ width: 1, height: 1, availWidth: 1, availHeight: 1, colorDepth: 1 }, { width: '1920', height: '1080' }),
  });
  assert.equal(x.webgl.kind, 'changed');
  assert.deepEqual(x.webgl.answers, [{ label: 'Graphics card', value: 'NVIDIA GeForce RTX 3070', changed: true }]);
  assert.deepEqual(x.navigator.answers.map((a) => [a.value, a.changed]), [['16', true], ['32 GB', false]]);
  assert.equal(x.screen.kind, 'real');
  assert.deepEqual(x.screen.answers, [{ label: 'Size', value: '1920 × 1080', changed: false }]);
});

test('plain words: another monitor is not a made-up screen', () => {
  const counters = { screen: cat({ width: 1, height: 1, availWidth: 1, availHeight: 1, colorDepth: 1 }, { width: '2560', height: '1440' }) };
  assert.equal(explain(counters).screen.kind, 'real');
  assert.equal(explain(counters, { real: REAL, screen: true }).screen.kind, 'changed');
});

test('plain words: never says "disguised" when nothing was changed', () => {
  const off = { canvas: cat({ toDataURL: 1 }, { toDataURL: 'browser pixels' }), audio: cat({ startRendering: 1 }, { startRendering: 'real audio' }),
    webgl: cat({ UNMASKED_RENDERER: 1 }, { UNMASKED_RENDERER: REAL.gpu.renderer }) };
  assert.deepEqual(Object.values(explain(off)).map((x) => x.kind), ['real', 'real', 'real']);
  assert.equal(explain(off, { real: REAL, brave: true }).canvas.kind, 'brave');
  const on = { canvas: cat({ toDataURL: 1 }, { toDataURL: 'per-site pattern' }) };
  assert.equal(explain(on).canvas.kind, 'changed');
});
