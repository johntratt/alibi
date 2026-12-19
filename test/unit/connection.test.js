import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectionState, isGuarded, isHome, exitCheckDue, proxyKey } from '../../lib/connection.js';

const home = { ip: '198.51.100.9', countryCode: 'GR', savedAt: 1 };
const settings = (over = {}) => ({
  enabled: true,
  vpn: { type: 'system' },
  home,
  connection: { homeMatch: 'country', auto: false, onDrop: 'block' },
  ...over,
  ...(over.connection ? { connection: { homeMatch: 'country', auto: false, onDrop: 'block', ...over.connection } } : {}),
});
const vpnExit = { ip: '185.94.192.217', countryCode: 'BG' };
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
  assert.equal(connectionState(byIp, { ...geo, other: { ip: '2001:db8:1:3::9', countryCode: 'GR' } }).state, 'vpn');
  assert.equal(connectionState(settings(), { ...vpnExit, other: { ip: '2001:db8::1', countryCode: 'BG' } }).state, 'vpn');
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
