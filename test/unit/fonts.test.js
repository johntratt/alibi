import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FONT_BASELINES, fontConfig } from '../../lib/fonts.js';

test('font baselines: lowercase names, sensible coverage', () => {
  for (const [os, b] of Object.entries(FONT_BASELINES)) {
    for (const n of b.names) assert.equal(n, n.toLowerCase().trim(), `${os}: ${n}`);
    assert.ok(b.names.length > 40, os);
  }
  // fonts every site expects to exist on each OS
  for (const f of ['arial', 'times new roman', 'segoe ui', 'calibri', 'consolas']) assert.ok(FONT_BASELINES.windows.names.includes(f), f);
  for (const f of ['helvetica', 'helvetica neue', 'menlo', 'arial']) assert.ok(FONT_BASELINES.macos.names.includes(f), f);
  for (const f of ['dejavu sans', 'liberation sans']) assert.ok(FONT_BASELINES.linux.names.includes(f), f);
});

test('fontConfig picks the persona OS, Windows when unknown, no duplicates', () => {
  assert.ok(fontConfig('macos').allow.includes('helvetica'));
  assert.ok(fontConfig('nope').allow.includes('segoe ui'));
  assert.deepEqual(fontConfig('linux').prefixes, ['noto ']);
  const a = fontConfig('macos').allow;
  assert.equal(new Set(a).size, a.length);
});
