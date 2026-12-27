import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBackup, readBackup } from '../../lib/backup.js';
import { DEFAULT_SETTINGS } from '../../lib/settings.js';
import { presetRule, matchPreset, renewRules, PRESETS } from '../../lib/presets.js';
import { SUSPECTS } from '../../lib/siterules.js';

const current = {
  settingsVersion: 4, masterSeed: '11'.repeat(16), enabled: true,
  modules: { canvas: true, webgl: true }, excludedSites: ['a.example'], siteRules: {}, siteSalts: {},
  home: { ip: '198.51.100.9', countryCode: 'GR', savedAt: 1 }, seed: { rotate: 'never' },
};

test('export leaves out the token, and the identity unless asked', () => {
  const b = makeBackup(current);
  assert.equal(b.kind, 'alibi-settings');
  assert.equal('token' in b.settings, false);
  assert.equal('masterSeed' in b.settings, false);
  assert.equal('home' in b.settings, false);
  assert.equal(makeBackup(current, { includeIdentity: true }).settings.masterSeed, '11'.repeat(16));
});

test('the networks confirmed as a VPN are only exported with the identity, and leave the settings as they were', () => {
  const s = { ...current, vpn: { type: 'system', seen: true, known: ['203.0.113.0/24'] } };
  assert.deepEqual(makeBackup(s).settings.vpn, { type: 'system', seen: true });
  assert.deepEqual(makeBackup(s, { includeIdentity: true }).settings.vpn, s.vpn);
  assert.deepEqual(s.vpn.known, ['203.0.113.0/24']);
});

test('import round trip keeps this install\'s token and identity', () => {
  const other = { ...current, token: 'other', masterSeed: '22'.repeat(16), modules: { canvas: false, webgl: true },
    excludedSites: ['b.example'], siteRules: { 'c.example': { webgl: false } } };
  const { settings, identity } = readBackup(JSON.stringify(makeBackup(other)), current);
  assert.equal('token' in settings, false);
  assert.equal(settings.masterSeed, '11'.repeat(16));
  assert.equal(identity, false);
  assert.equal(settings.modules.canvas, false);
  assert.deepEqual(settings.excludedSites, ['b.example']);
  assert.deepEqual(settings.siteRules, { 'c.example': { webgl: false } });
  const withId = readBackup(JSON.stringify(makeBackup(other, { includeIdentity: true })), current);
  assert.equal(withId.settings.masterSeed, '22'.repeat(16));
});

test('import ignores unknown keys and wrong types, rejects other files', () => {
  const text = JSON.stringify({ kind: 'alibi-settings', settings: { enabled: 'yes', evil: 1, modules: { canvas: false, extra: true } } });
  const { settings, skipped } = readBackup(text, current);
  assert.equal(settings.enabled, true);
  assert.equal('evil' in settings, false);
  assert.equal(settings.modules.canvas, false);
  assert.deepEqual(skipped.sort(), ['enabled', 'evil', 'modules.extra']);
  assert.throws(() => readBackup('{"a":1}', current), /not an Alibi settings file/);
  assert.throws(() => readBackup('nope', current), /not valid JSON/);
});

test('presets only use real shields and are recognized again', () => {
  const known = new Set(SUSPECTS.map((s) => s[0]));
  for (const [id, p] of Object.entries(PRESETS)) {
    for (const k of p.off) assert.ok(known.has(k), `${id}: ${k}`);
    assert.equal(matchPreset(presetRule(id)), id);
  }
  assert.equal(matchPreset({ canvas: false }), 'custom');
  assert.equal(matchPreset({}), '');
});

test('no preset leaves workers uncovered, and rules from the old ones are brought up to date', () => {
  for (const id of Object.keys(PRESETS)) for (const k of ['workers', 'sharedWorkers', 'timezone']) assert.ok(!(k in presetRule(id)), `${id}: ${k}`);
  const old = (id) => ({ ...presetRule(id), workers: false, sharedWorkers: false });
  const byHand = { 'x.example': { workers: false }, 'y.example': { ...old('maps'), fonts: false }, 'z.example': presetRule('calls') };
  assert.deepEqual(renewRules({ 'a.example': old('bank'), 'b.example': old('maps'), 'c.example': old('webapp'), ...byHand }),
    { 'a.example': presetRule('bank'), 'b.example': presetRule('maps'), 'c.example': presetRule('webapp'), ...byHand });
  const file = (settingsVersion) => JSON.stringify({ kind: 'alibi-settings', settings: { settingsVersion, siteRules: { 'a.example': old('bank') } } });
  const now = { ...current, siteRules: {}, modules: DEFAULT_SETTINGS.modules };
  assert.deepEqual(readBackup(file(6), now).settings.siteRules, { 'a.example': presetRule('bank') });
  assert.deepEqual(readBackup(file(7), now).settings.siteRules, { 'a.example': old('bank') }); // chosen by hand since
});

test('a backup from before 1.5.0 does not turn the new shields off', () => {
  const now = { modules: { audio: true, sharedWorkers: true, serviceWorkers: true, canvas: true } };
  const off = { audio: false, sharedWorkers: false, serviceWorkers: false, canvas: false };
  const file = (settingsVersion) => JSON.stringify({ kind: 'alibi-settings', settings: { settingsVersion, modules: off } });
  assert.deepEqual(readBackup(file(4), now).settings.modules, { ...now.modules, canvas: false });
  assert.deepEqual(readBackup(file(5), now).settings.modules, off);
});

test('names every object has are not settings', () => {
  const file = `{"kind":"alibi-settings","settings":{"toString":"x","constructor":{"name":"y"},"hasOwnProperty":1,"__proto__":{"enabled":false}}}`;
  const { settings, skipped } = readBackup(file, current);
  assert.deepEqual(skipped.sort(), ['__proto__', 'constructor', 'hasOwnProperty', 'toString']);
  assert.equal(settings.enabled, current.enabled);
  assert.equal(Object.getPrototypeOf(settings), Object.prototype);
});

test('a file with empty groups or an unusable identity can\'t break the settings', () => {
  const current = { settingsVersion: 6, masterSeed: 'ab'.repeat(16), vpn: { type: 'system' }, modules: { canvas: true } };
  const file = (settings) => JSON.stringify({ kind: 'alibi-settings', settings });
  const r = readBackup(file({ vpn: null, modules: { canvas: null }, masterSeed: 'é' }), current);
  assert.deepEqual(r.settings, current);
  assert.deepEqual(r.skipped.sort(), ['masterSeed', 'modules.canvas', 'vpn']);
  assert.equal(r.identity, false);
});
