import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blankFont } from '../../tools/blank-font.js';
import { FONT_BASELINES, addedFonts, fontConfig } from '../../lib/fonts.js';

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

test('added fonts: never one the system brings along', () => {
  for (const os of ['windows', 'macos', 'linux']) {
    const stock = new Set(fontConfig(os).allow);
    const added = addedFonts(os);
    assert.ok(added.length > 10);
    for (const f of added) assert.ok(!stock.has(f.toLowerCase()), `${os}: ${f}`);
  }
  assert.ok(!addedFonts('windows').includes('Calibri'));
});

test('the empty font in core/fonts.js is the one tools/blank-font.js makes', () => {
  const [, text] = /const BLANK = '([^']+)'/.exec(readFileSync(new URL('../../core/fonts.js', import.meta.url), 'utf8'));
  assert.equal(text, blankFont().toString('base64'));
});
