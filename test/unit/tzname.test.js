import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserTzName, sameTz } from '../../lib/tzname.js';

test('sameTz: old and new names of a zone are the same zone', () => {
  assert.equal(sameTz('America/Argentina/Buenos_Aires', 'America/Buenos_Aires'), true);
  assert.equal(sameTz('Asia/Kolkata', 'Asia/Calcutta'), true);
  assert.equal(sameTz('Europe/Kyiv', 'Europe/Kiev'), true);
  assert.equal(sameTz('Europe/Athens', 'Europe/Sofia'), false); // same offsets, different zones
  assert.equal(sameTz('', 'Europe/Athens'), false);
});

test('browserTzName: valid zones get the engine\'s own name, unknown ones are kept', () => {
  assert.equal(browserTzName('America/Buenos_Aires'), browserTzName('America/Argentina/Buenos_Aires'));
  assert.equal(browserTzName('Not/AZone'), 'Not/AZone');
  assert.equal(browserTzName(null), null);
});
