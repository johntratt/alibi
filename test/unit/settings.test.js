import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, RULES, takeSettings, weakerThan } from '../../lib/settings.js';
import { splitConfig } from '../../lib/sitecfg.js';

const now = { ...structuredClone(DEFAULT_SETTINGS), masterSeed: 'ab'.repeat(16), vpn: { ...DEFAULT_SETTINGS.vpn, type: 'system', seen: true } };

test('every setting has a rule, and what Alibi starts with passes all of them', () => {
  const same = (a, b, path = '') => {
    for (const k of Object.keys(a)) {
      if (k === 'settingsVersion') continue;
      assert.ok(Object.hasOwn(b, k), `${path}${k} has no rule`);
      if (a[k] && typeof a[k] === 'object' && !Array.isArray(a[k]) && !b[k].key) same(a[k], b[k], `${path}${k}.`);
    }
  };
  same(DEFAULT_SETTINGS, RULES);
  const { settingsVersion, masterSeed, ...rest } = structuredClone(DEFAULT_SETTINGS);
  const { settings, refused } = takeSettings(now, rest);
  assert.deepEqual(refused, []);
  assert.deepEqual({ ...settings, vpn: now.vpn }, now);
});

test('a value of the right type isn\'t enough', () => {
  const bad = {
    enabled: 'yes', masterSeed: 'not hex', seed: { rotate: 'sometimes' }, siteSalts: { a: { b: 1 } }, siteRules: { a: 'x', b: { nope: false }, c: { canvas: true } },
    persona: { os: 'beos', languages: 'de"; alert(1)', timezone: 'Mars/Base' }, modules: { canvas: 0, extra: true }, tracking: null,
    vpn: { type: 'zzz', checkMinutes: -5, provider: 'evil.example', manualCountry: 'GREECE', known: ['0.0.0.0/0', '203.0.113.0/24'], zoneChoice: { US: 'x y' } },
    webrtc: { policy: 1, jsMode: 'on' }, excludedSites: ['*', 'a b', 'ok.example', 'https://x/'], home: { ip: 'here', savedAt: 'then' }, connection: { onDrop: 'xyz', auto: 1 },
    toString: 'x', constructor: {},
  };
  const { settings, refused } = takeSettings(now, bad);
  assert.deepEqual(settings, { ...now, siteRules: { b: {}, c: {} }, vpn: { ...now.vpn, known: ['203.0.113.0/24'] }, excludedSites: ['ok.example'] });
  for (const p of ['enabled', 'masterSeed', 'seed.rotate', 'siteSalts.a', 'siteRules.a', 'siteRules.b.nope', 'siteRules.c.canvas', 'persona.os', 'persona.languages', 'persona.timezone',
    'modules.canvas', 'modules.extra', 'tracking', 'vpn.type', 'vpn.checkMinutes', 'vpn.provider', 'vpn.manualCountry', 'vpn.known', 'vpn.zoneChoice.US', 'webrtc.policy', 'webrtc.jsMode',
    'excludedSites', 'home.ip', 'home.savedAt', 'connection.onDrop', 'connection.auto', 'toString', 'constructor']) assert.ok(refused.includes(p), p);
});

test('values people really have get in', () => {
  const good = {
    siteSalts: { 'example.co.uk': '0a1b2c3d4e5f6071', localhost: '', '[::1]': 'ab', 'under_score.example': 'cd' }, siteRules: { '192.0.2.1': { canvas: false } },
    persona: { languages: 'de-DE, de', timezone: 'America/Argentina/Buenos_Aires' }, excludedSites: ['xn--bcher-kva.example'],
    vpn: { known: ['198.51.100.0/24', '2001:db8:0:1::/64'], zoneChoice: { US: 'America/New_York' }, checkMinutes: 60 },
    home: { ip: '198.51.100.9', ip2: '2001:db8::1', countryCode: 'GR', savedAt: 1766300000000 },
  };
  assert.deepEqual(takeSettings(now, good).refused, []);
});

test('whatever a file holds, the page script can be made from it', () => {
  const wild = [null, 1, 'x', '', true, [], {}, { a: 1 }, ['x'], '__proto__', NaN];
  for (const v of wild) for (const w of wild) {
    const { settings } = takeSettings(now, JSON.parse(JSON.stringify({ masterSeed: v, siteSalts: { 'a.example': v, b: w }, siteRules: { 'a.example': v, b: { canvas: w } }, modules: v })));
    const { A } = splitConfig({ masterSeed: settings.masterSeed, siteSalts: settings.siteSalts, siteRules: settings.siteRules, modules: settings.modules });
    for (const s of Object.values(A.sites)) assert.equal(typeof s.salt, 'string');
  }
});

test('less protection is said in words; the same or more says nothing', () => {
  const next = (patch) => takeSettings(now, patch).settings;
  assert.deepEqual(weakerThan(now, now), []);
  assert.deepEqual(weakerThan({ ...now, enabled: false, modules: { ...now.modules, canvas: false } }, now), []);
  for (const [patch, words] of [
    [{ enabled: false }, /turned off/], [{ modules: { canvas: false } }, /Canvas/], [{ connection: { onDrop: 'browse' } }, /no longer blocked/], [{ connection: { onDrop: 'pause' } }, /no longer blocked/],
    [{ connection: { auto: true } }, /pauses/], [{ vpn: { type: 'none' } }, /no longer followed/], [{ vpn: { seen: false } }, /no longer checks/], [{ vpn: { provider: 'manual' } }, /no longer checks/],
    [{ vpn: { known: ['203.0.113.0/24'] } }, /203\.0\.113\.0\/24/], [{ webrtc: { jsMode: 'off' } }, /real address/], [{ webrtc: { policy: 'leave' } }, /real address/], [{ vpn: { geolocation: 'real' } }, /location/],
    [{ vpn: { syncTimezone: false } }, /clock/], [{ vpn: { provider: 'ipwhois' } }, /online/], [{ excludedSites: ['bank.example'] }, /bank\.example/], [{ siteRules: { 'bank.example': { canvas: false } } }, /bank\.example/],
  ]) {
    const said = weakerThan(now, next(patch));
    assert.equal(said.length, 1, JSON.stringify([patch, said]));
    assert.match(said[0], words);
  }
  assert.match(weakerThan(next({ canvasMode: 'blank' }), now).join(), /pictures/);
  // found in the review of 2.3.0: these three said nothing
  const ext = next({ vpn: { type: 'extension' } });
  assert.match(weakerThan(ext, now).join(), /Video calls/);
  assert.deepEqual(weakerThan(now, ext), []);
  assert.match(weakerThan(now, next({ vpn: { checkMinutes: 1440 } })).join(), /every 1440 minutes instead of every 5/);
  assert.deepEqual(weakerThan(now, next({ vpn: { checkMinutes: 1 } })), []);
  assert.match(weakerThan(now, next({ masterSeed: 'cd'.repeat(16) })).join(), /identity is replaced/);
  const home = { ...now, home: { ip: '198.51.100.9', ip2: '', countryCode: 'GR', savedAt: 1 } };
  assert.match(weakerThan(home, { ...home, home: now.home }).join(), /home connection/);
});

// One entry for every setting: a change that protects less and how it's said, or why there is none.
// A new setting fails here until somebody has thought about it.
test('every setting that can protect less says so when a file does that', () => {
  const same = 'no less protection';
  const site = { 'a.example': 'x1' };
  const table = {
    enabled: [true, false], masterSeed: ['ab'.repeat(16), 'cd'.repeat(16)], 'seed.rotate': ['startup', 'never'], siteSalts: [site, {}],
    siteRules: [{}, { 'a.example': { canvas: false } }], 'persona.os': ['macos', 'auto'], 'persona.tier': same, 'persona.salt': ['x1', ''], 'persona.languages': ['de', ''], 'persona.timezone': ['', 'Europe/Paris'],
    'tracking.badge': same, 'vpn.type': ['system', 'none'], 'vpn.syncTimezone': [true, false], 'vpn.syncLanguage': [true, false], 'vpn.geolocation': ['block', 'vpn'], 'vpn.checkMinutes': [5, 60],
    'vpn.provider': ['offline', 'ipwhois'], 'vpn.manualCountry': ['NL', ''], 'vpn.onlineFallback': [false, true], 'vpn.seen': [true, false], 'vpn.known': [[], ['203.0.113.0/24']],
    'vpn.zoneChoice': [{ US: 'America/New_York' }, { US: 'America/Denver' }], canvasMode: ['blank', 'pattern'], 'webrtc.policy': ['auto', 'leave'], 'webrtc.jsMode': ['relay', 'filter'],
    deferToBrave: [false, true], excludedSites: [[], ['a.example']], 'autoCheck.mode': same, 'home.ip': ['198.51.100.9', ''], 'home.ip2': ['2001:db8::1', ''], 'home.countryCode': ['GR', ''], 'home.savedAt': same,
    'connection.homeMatch': ['country', 'ip'], 'connection.auto': [false, true], 'connection.onDrop': ['browse', 'pause'], 'connection.onExitChange': ['all', 'mark'],
  };
  for (const k of Object.keys(DEFAULT_SETTINGS.modules)) table[`modules.${k}`] = k === 'detect' ? same /* it only counts */ : [true, false];
  const paths = (rules, at = '') => Object.entries(rules).flatMap(([k, r]) => (typeof r === 'function' || r.list || r.key ? [at + k] : paths(r, `${at}${k}.`)));
  assert.deepEqual(paths(RULES).sort(), Object.keys(table).sort());
  const put = (s, path, v) => {
    const out = structuredClone(s);
    const keys = path.split('.');
    const last = keys.pop();
    keys.reduce((o, k) => o[k], out)[last] = v;
    if (path === 'vpn.manualCountry') out.vpn.provider = 'manual';
    if (/home/.test(path)) for (const [k, d] of Object.entries({ ip: '198.51.100.9', countryCode: 'GR' })) if (k !== last) out.home[k] = d;
    return out;
  };
  for (const [path, change] of Object.entries(table)) {
    if (change === same) continue;
    const [before, after] = change.map((v) => put(now, path, v));
    assert.equal(weakerThan(before, after).length, 1, `${path}: ${JSON.stringify(weakerThan(before, after))}`);
    assert.deepEqual(weakerThan(before, before), [], path);
  }
  // following the VPN comes before what was chosen, so it's what counts when a file stops that
  const own = (o) => { const s = structuredClone(now); Object.assign(s.vpn, o.vpn); Object.assign(s.persona, o.persona); return s; };
  assert.deepEqual(weakerThan(own({ vpn: { syncTimezone: true }, persona: { timezone: 'Asia/Tokyo' } }), own({ vpn: { syncTimezone: false }, persona: { timezone: 'Asia/Tokyo' } })), ['The clock no longer follows the VPN']);
  assert.deepEqual(weakerThan(own({ vpn: { syncLanguage: true } }), own({ vpn: { syncLanguage: false }, persona: { languages: 'el-GR,el' } })), ['Your languages no longer follow the VPN']);
  // the other direction of two of them protects less as well
  assert.equal(weakerThan(put(now, 'vpn.zoneChoice', { US: 'America/New_York' }), put(now, 'vpn.zoneChoice', {})).length, 1);
  assert.equal(weakerThan(put(now, 'vpn.provider', 'manual'), put(now, 'vpn.provider', 'offline')).length, 1);
});

test('a file says when its settings together show the real device, also when none of them does alone', () => {
  const set = (o) => { const s = structuredClone(DEFAULT_SETTINGS); for (const [k, v] of Object.entries(o)) Object.assign(s[k], v); return s; };
  const home = { ip: '198.51.100.9', ip2: '', countryCode: 'GR' };
  const real = /real device|pauses/;
  assert.match(weakerThan(set({}), set({ vpn: { type: 'system' }, connection: { auto: true }, home })).join(), real);
  assert.match(weakerThan(set({ connection: { onDrop: 'pause' } }), set({ vpn: { type: 'system' }, connection: { onDrop: 'pause' }, home })).join(), real);
  assert.match(weakerThan(set({ vpn: { type: 'system' }, connection: { onDrop: 'pause' } }), set({ vpn: { type: 'system' }, connection: { onDrop: 'pause' }, home })).join(), real);
  // another warning doesn't hide it
  const said = weakerThan(set({}), set({ vpn: { type: 'system', known: ['203.0.113.0/24'] }, connection: { auto: true }, home }));
  assert.match(said.join(), real);
  assert.match(said.join(), /203\.0\.113\.0/);
  // only an exit with two addresses, one of them at home, or a VPN network the file leaves out makes the difference
  const pause = (o) => set({ vpn: { type: 'system', ...o.vpn }, connection: { onDrop: 'pause', homeMatch: 'ip', ...o.connection }, home });
  assert.match(weakerThan(pause({ connection: { auto: true } }), pause({ connection: { auto: false } })).join(), real);
  assert.match(weakerThan(pause({ vpn: { known: ['192.0.2.0/24'] } }), pause({ vpn: { known: [] } })).join(), real);
  // turning the VPN guard on with a home connection protects more
  assert.deepEqual(weakerThan(set({}), set({ vpn: { type: 'system' }, home })), []);
});

test('a file that ends the blocking says so, also next to another line', () => {
  const guarded = { ...now, vpn: { ...now.vpn, type: 'system', seen: false }, home: { ...now.home, ip: '198.51.100.9', countryCode: 'GR', savedAt: 1 } };
  const said = weakerThan(guarded, { ...guarded, home: structuredClone(DEFAULT_SETTINGS.home) }).join();
  assert.match(said, /home connection/);
  assert.match(said, /no longer blocked/);
});

test('a site the browser can\'t take in a rule is refused', () => {
  const { settings, refused } = takeSettings(now, { excludedSites: ['m\u00fcnchen.de', 'www.a.example', 'xn--mnchen-3ya.de'] });
  assert.deepEqual(settings.excludedSites, ['xn--mnchen-3ya.de']);
  assert.deepEqual(refused, ['excludedSites']);
});
