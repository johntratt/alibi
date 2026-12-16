import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTracking, mergeCounters } from '../../lib/tracking.js';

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
