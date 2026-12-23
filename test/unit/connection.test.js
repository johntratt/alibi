import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectionState, isGuarded, browsesFreely, isHome, isVpn, networkOf, proxyProof, fallsBack, proofOf, exitCheckDue, proxyKey } from '../../lib/connection.js';

const home = { ip: '198.51.100.9', countryCode: 'GR', savedAt: 1 };
const settings = (over = {}) => ({
  enabled: true,
  vpn: { type: 'system' },
  home,
  connection: { homeMatch: 'country', auto: false, onDrop: 'block' },
  ...over,
  ...(over.connection ? { connection: { homeMatch: 'country', auto: false, onDrop: 'block', ...over.connection } } : {}),
});
const vpnExit = { ip: '185.94.192.217', countryCode: 'BG', proof: 'network' };
const homeExit = { ip: '198.51.100.9', countryCode: 'GR' };

test('isHome by country or by IP', () => {
  assert.equal(isHome(homeExit, home), true);
  assert.equal(isHome(vpnExit, home), false);
  assert.equal(isHome({ ip: '203.0.113.1', countryCode: 'GR' }, home, 'country'), true);
  assert.equal(isHome({ ip: '203.0.113.1', countryCode: 'GR' }, home, 'ip'), false, 'VPN server in the home country');
  assert.equal(isHome(homeExit, null), false);
});

test('no home saved or no VPN: nothing changes', () => {
  assert.deepEqual(connectionState(settings({ home: { ip: '', countryCode: '' } }), homeExit), { state: 'unguarded', spoof: true, dropped: false, block: false });
  assert.equal(connectionState(settings({ vpn: { type: 'none' } }), homeExit).dropped, false);
});

test('on the VPN: protect', () => {
  assert.deepEqual(connectionState(settings(), vpnExit), { state: 'vpn', spoof: true, dropped: false, block: false });
});

test('auto mode at home: fully native, never "dropped"', () => {
  const r = connectionState(settings({ connection: { auto: true } }), homeExit);
  assert.deepEqual(r, { state: 'home', spoof: false, dropped: false, block: false });
});

test('VPN dropped: block, pause or only warn', () => {
  assert.deepEqual(connectionState(settings(), homeExit), { state: 'home', spoof: true, dropped: true, block: true });
  assert.deepEqual(connectionState(settings({ connection: { onDrop: 'pause' } }), homeExit), { state: 'home', spoof: false, dropped: true, block: false });
  assert.deepEqual(connectionState(settings({ connection: { onDrop: 'alert' } }), homeExit), { state: 'home', spoof: true, dropped: true, block: false });
});

test('VPN guard off: browse without a VPN, disguised, and still see the VPN', () => {
  const s = settings({ connection: { onDrop: 'browse' } });
  const free = { state: 'novpn', spoof: true, dropped: false, block: false };
  assert.deepEqual(connectionState(s, homeExit), free, 'at home');
  assert.deepEqual(connectionState(s, { ip: '203.0.113.9', countryCode: 'GR' }), free, 'somewhere else');
  assert.deepEqual(connectionState({ ...s, home: null }, homeExit), free, 'nothing saved');
  assert.deepEqual(connectionState({ ...s, vpn: { type: 'system', seen: true } }, { ...homeExit, bare: true, other: { ip: '2001:db8::9', countryCode: 'GR' } }), free, 'two addresses, no VPN');
  assert.equal(connectionState(s, vpnExit).state, 'vpn');
  // the VPN is on and one address goes around it: that is a leak, not a choice
  for (const other of [{ ip: '2001:db8::9', countryCode: 'GR' }, { ip: '2001:db8::9', countryCode: 'US' }]) {
    assert.deepEqual(connectionState(s, { ...vpnExit, other }), { state: 'unproven', spoof: true, dropped: false, block: false, leak: 'ipv6' });
  }
  // not known: never shown as fine, but nothing is blocked
  assert.deepEqual([connectionState(s, null).state, connectionState(s, null).block], ['unknown', false]);
  assert.deepEqual([connectionState(s, { ...vpnExit, stale: true }).state, connectionState(s, { ...vpnExit, stale: true }).block], ['stale', false]);
  assert.equal(isGuarded(s), false);
  assert.equal(browsesFreely(s), true);
  for (const o of [{ enabled: false }, { vpn: { type: 'none' } }, { vpn: { type: 'system', provider: 'manual' } }, { connection: { auto: true, onDrop: 'browse' } }, {}]) assert.equal(browsesFreely(settings(o)), false, JSON.stringify(o));
});

test('"Allow" lifts the block but keeps the warning', () => {
  assert.deepEqual(connectionState(settings(), homeExit, true), { state: 'home', spoof: true, dropped: true, block: false });
});

test('not confirmed yet, or can\'t be confirmed: sites wait', () => {
  assert.deepEqual(connectionState(settings(), null), { state: 'unknown', spoof: true, dropped: false, block: true });
  assert.deepEqual(connectionState(settings(), { ...vpnExit, unverified: true }), { state: 'unknown', spoof: true, dropped: false, block: true });
  assert.deepEqual(connectionState(settings(), { ...vpnExit, stale: true }), { state: 'stale', spoof: true, dropped: false, block: true });
  const now = 1e12;
  assert.equal(connectionState(settings(), { ...vpnExit, checkedAt: now - 11 * 60_000 }, false, now).state, 'vpn');
  assert.equal(connectionState(settings(), { ...vpnExit, checkedAt: now - 13 * 60_000 }, false, now).state, 'stale');
});

test('...unless you allowed it, chose another action, use auto mode, or Alibi can\'t know', () => {
  for (const [s, o] of [[settings(), true], [settings({ connection: { onDrop: 'alert' } }), false], [settings({ connection: { auto: true } }), false], [settings({ home: { ip: '', countryCode: '' } }), false]]) {
    assert.equal(connectionState(s, null, o).block, false);
    assert.equal(connectionState(s, { ...vpnExit, stale: true }, o).block, false);
  }
});

test('manual country: no IP to compare, so never "home" or "dropped"', () => {
  const geo = { ip: '', countryCode: 'GR', provider: 'manual' };
  assert.deepEqual(connectionState(settings(), geo), { state: 'manual', spoof: true, dropped: false, block: false });
});

test('a VPN that lets IPv6 past counts as dropped', () => {
  const geo = { ...vpnExit, other: { ip: '2001:db8:1:2:3::9', countryCode: 'GR' } };
  assert.deepEqual(connectionState(settings(), geo), { state: 'home', spoof: true, dropped: true, block: true, leak: 'ipv6' });
  const byIp = settings({ home: { ...home, ip2: '2001:db8:1:2::1' }, connection: { homeMatch: 'ip' } });
  assert.equal(connectionState(byIp, geo).leak, 'ipv6', 'same network, another device part');
  assert.equal(connectionState(byIp, { ...geo, other: { ip: '2001:db8:1:3::9', countryCode: 'GR', proof: 'network' } }).state, 'vpn');
  assert.equal(connectionState(settings(), { ...vpnExit, other: { ip: '2001:db8::1', countryCode: 'BG', proof: 'network' } }).state, 'vpn');
});

test('away from home isn\'t "on the VPN": without a sign of one, sites wait', () => {
  const hotel = { ip: '203.0.113.5', countryCode: 'DE', checkedAt: Date.now() };
  assert.deepEqual(connectionState(settings(), hotel), { state: 'unproven', spoof: true, dropped: false, block: true });
  assert.equal(connectionState(settings(), hotel, true).block, false, '"Allow"');
  assert.equal(connectionState(settings({ connection: { onDrop: 'alert' } }), hotel).state, 'unproven', 'only warn: still not green');
  // in IP mode a new home address is no VPN either
  assert.equal(connectionState(settings({ connection: { homeMatch: 'ip' } }), { ...hotel, countryCode: 'GR' }).block, true);
});

test('the exact home address is home, whatever the country table says this month', () => {
  for (const countryCode of ['TR', 'GR', '']) {
    assert.equal(connectionState(settings(), { ip: home.ip, countryCode, proof: 'network' }).state, 'home');
  }
});

test('nobody has to set anything up: from the first recognised VPN on, one is expected', () => {
  const s = (vpn) => settings({ home: null, vpn: { type: 'system', ...vpn } });
  const isp = { ip: '203.0.113.5', countryCode: 'GR' };
  assert.deepEqual(connectionState(s({}), isp), { state: 'unguarded', spoof: true, dropped: false, block: false });
  assert.equal(connectionState(s({}), null).block, false);
  assert.equal(connectionState(s({}), vpnExit).state, 'vpn');
  assert.equal(isGuarded(s({})), false);
  assert.equal(isGuarded(s({ seen: true })), true);
  assert.deepEqual(connectionState(s({ seen: true }), isp), { state: 'unproven', spoof: true, dropped: false, block: true });
  assert.deepEqual(connectionState(s({ seen: true }), { ...isp, bare: true }), { state: 'home', spoof: true, dropped: true, block: true });
  for (const geo of [null, { ...vpnExit, unverified: true }, { ...vpnExit, stale: true }]) assert.equal(connectionState(s({ seen: true }), geo).block, true);
});

test('a VPN for one address family only', () => {
  const s = settings({ home: null, vpn: { type: 'system', seen: true } });
  const six = { ip: '2001:db8:9::1', countryCode: 'GR' };
  assert.deepEqual(connectionState(s, { ...vpnExit, other: six }), { state: 'unproven', spoof: true, dropped: false, block: true, leak: 'ipv6' });
  assert.equal(connectionState(s, { ...six, other: vpnExit }).leak, 'ipv6');
  assert.equal(connectionState(s, { ...vpnExit, other: { ...six, proof: 'network' } }).state, 'vpn');
});

test('servers the user confirmed: that network, and no other', () => {
  const s = settings({ vpn: { type: 'system', known: [networkOf('203.0.113.5'), networkOf('2001:db8:1:2::9')] } });
  assert.equal(networkOf('203.0.113.5'), '203.0.113.0/24');
  for (const [ip, yes] of [['203.0.113.200', true], ['203.0.114.5', false], ['2001:db8:1:2:aaaa::1', true], ['2001:db8:1:3::9', false], ['', false]]) assert.equal(isVpn({ ip }, s), yes, ip);
  assert.equal(connectionState(s, { ip: '203.0.113.7', countryCode: 'DE' }).state, 'vpn');
});

test('what a proxy setting proves', () => {
  const by = 'controlled_by_other_extensions';
  const fixed = (rules, levelOfControl = by) => ({ levelOfControl, value: { mode: 'fixed_servers', rules } });
  const pac = (data) => ({ levelOfControl: by, value: { mode: 'pac_script', pacScript: { data } } });
  assert.equal(proxyProof(fixed({ singleProxy: { host: 'de-1.vpn.example', port: 443 } })), 'yes');
  assert.equal(proxyProof(fixed({ singleProxy: { host: 'de-1.vpn.example', port: 443 } }, 'controlled_by_this_extension')), '');
  assert.equal(proxyProof(fixed({ proxyForHttp: { host: 'de-1.vpn.example' } })), '', 'https goes out directly');
  for (const host of ['127.0.0.1', 'localhost', '[::1]', '192.168.1.5', '10.0.0.2', 'proxy', '172.20.1.1']) assert.equal(proxyProof(fixed({ singleProxy: { host } })), '', `${host}: a program here, or a box at home`);
  assert.equal(proxyProof({ levelOfControl: by, value: { mode: 'direct' } }), '');
  assert.equal(proxyProof({ levelOfControl: by, value: { mode: 'system' } }), '');
  assert.equal(proxyProof(null), '');
  const script = (s) => `function FindProxyForURL(url, host) { if (isPlainHostName(host)) return "DIRECT"; return "${s}"; }`;
  assert.equal(proxyProof(pac(script('HTTPS de-1.vpn.example:443'))), 'maybe');
  assert.equal(proxyProof(pac(script('HTTPS de-1.vpn.example:443; DIRECT'))), '', 'the browser may go around it');
  assert.equal(fallsBack(pac(script('HTTPS de-1.vpn.example:443; DIRECT'))), true);
  assert.equal(fallsBack(pac(script('HTTPS de-1.vpn.example:443'))), false);
  assert.equal(proxyProof(pac('function FindProxyForURL() { return "DIRECT"; }')), '');
});

test('the signs together', () => {
  assert.equal(proofOf({}), '');
  assert.equal(proofOf({ network: true }), 'network');
  assert.equal(proofOf({ warp: true }), 'warp');
  assert.equal(proofOf({ proxy: 'yes' }), 'proxy');
  assert.equal(proofOf({ proxy: 'yes', bare: true }), '', 'a proxy is set, and the address is still the one without it');
  assert.equal(proofOf({ proxy: 'maybe' }), '', 'nothing to compare with');
  assert.equal(proofOf({ proxy: 'maybe', bareKnown: true }), 'proxy');
});

test('the startup guard exists only when a drop would block', () => {
  assert.equal(isGuarded(settings()), true);
  for (const o of [{ enabled: false }, { vpn: { type: 'none' } }, { home: null }, { connection: { auto: true } }, { connection: { onDrop: 'pause' } }, { vpn: { type: 'system', provider: 'manual' } }]) assert.equal(isGuarded(settings(o)), false);
});

test('exitCheckDue: only when following a VPN and the answer is old', () => {
  const s = { enabled: true, vpn: { type: 'commercial', provider: 'offline' } };
  const now = 1_000_000;
  assert.equal(exitCheckDue(s, { checkedAt: now - 5_000 }, now), false);
  assert.equal(exitCheckDue(s, { checkedAt: now - 25_000 }, now), true);
  assert.equal(exitCheckDue(s, null, now), true);
  assert.equal(exitCheckDue(s, { checkedAt: now, stale: true }, now), true);
  assert.equal(exitCheckDue({ ...s, enabled: false }, null, now), false);
  assert.equal(exitCheckDue({ ...s, vpn: { type: 'none' } }, null, now), false);
  assert.equal(exitCheckDue({ ...s, vpn: { type: 'commercial', provider: 'manual' } }, null, now), false);
});

test('proxyKey: same setting, same key; another server, another key', () => {
  const pac = (data) => ({ levelOfControl: 'controlled_by_other_extensions', value: { mode: 'pac_script', pacScript: { data } } });
  assert.equal(proxyKey(pac('return "HTTPS de.example:443"')), proxyKey(pac('return "HTTPS de.example:443"')));
  assert.notEqual(proxyKey(pac('return "HTTPS de.example:443"')), proxyKey(pac('return "HTTPS tr.example:443"')));
  const fixed = (host) => ({ value: { mode: 'fixed_servers', rules: { singleProxy: { host, port: 443 } } } });
  assert.notEqual(proxyKey(fixed('a.example')), proxyKey(fixed('b.example')));
  assert.notEqual(proxyKey({ value: { mode: 'system' } }), proxyKey(pac('x')));
  assert.equal(proxyKey(undefined), '');
});

test('a country that isn\'t known can\'t make the home connection pass for a VPN', () => {
  const noCountry = { ip: '198.51.100.9', ip2: '2001:db8:1:2::9', countryCode: '' };
  assert.equal(isHome({ ip: '198.51.100.9', countryCode: 'GR' }, noCountry), true, 'home saved without a country');
  assert.equal(isHome({ ip: '2001:db8:1:2::77', countryCode: '' }, { ...noCountry, countryCode: 'GR' }), true, 'IPv6 exit without a country');
  assert.equal(isHome({ ip: '185.94.192.217', countryCode: '' }, { ...noCountry, countryCode: 'GR' }), false);
});

test('IPv4 written as IPv6 is no network of its own, and is still home', () => {
  assert.equal(networkOf('::ffff:203.0.113.7'), '203.0.113.0/24');
  assert.notEqual(networkOf('::ffff:203.0.113.7'), networkOf('::ffff:198.51.100.9'));
  assert.equal(networkOf('::ffff:cb00:7107'), '203.0.113.0/24');
  assert.equal(networkOf('2001:db8:0:1:ffff::7'), '2001:db8:0:1::/64');
  assert.equal(isHome({ ip: '::ffff:198.51.100.9' }, { ip: '198.51.100.9' }, 'ip'), true);
  assert.equal(isHome({ ip: '::ffff:203.0.113.7' }, { ip: '::ffff:198.51.100.9' }, 'ip'), false);
});
