import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveModules, candidates, setRule, sitesWithout, SUSPECTS } from '../../lib/siterules.js';

const mods = { canvas: true, webgl: true, audio: false, serviceWorkers: false, navigator: true, timezone: true };

test('a rule only turns things off for its own site', () => {
  const rules = { 'maps.example': { webgl: false, audio: true } };
  assert.equal(effectiveModules(mods, rules, 'maps.example').webgl, false);
  assert.equal(effectiveModules(mods, rules, 'maps.example').audio, false, 'true in a rule never turns a shield on');
  assert.equal(effectiveModules(mods, rules, 'other.example').webgl, true);
});

test('suspects: most likely first, skipping what is already off', () => {
  assert.deepEqual(candidates(mods, {}, 'a.example'), ['canvas', 'webgl', 'timezone', 'navigator']);
  assert.deepEqual(candidates(mods, { 'a.example': { canvas: false } }, 'a.example'), ['webgl', 'timezone', 'navigator']);
  assert.equal(new Set(SUSPECTS.map((s) => s[0])).size, SUSPECTS.length);
});

test('setRule adds and removes, dropping empty sites', () => {
  let r = setRule({}, 'a.example', 'canvas', false);
  r = setRule(r, 'a.example', 'webgl', false);
  assert.deepEqual(r, { 'a.example': { canvas: false, webgl: false } });
  r = setRule(r, 'a.example', 'canvas', true);
  r = setRule(r, 'a.example', 'webgl', true);
  assert.deepEqual(r, {});
  assert.deepEqual(sitesWithout({ a: { navigator: false }, b: { canvas: false } }, 'navigator'), ['a']);
});
