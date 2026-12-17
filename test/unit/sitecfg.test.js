import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { siteOf } from '../../lib/site.js';
import { siteToken } from '../../lib/sitetoken.js';

const src = readFileSync(new URL('../../sitecfg.js', import.meta.url), 'utf8');
function cut(all, hostname, isPrivate = false) {
  const w = { top: { location: { hostname } } };
  const ctx = vm.createContext({ window: w, location: { hostname }, TextEncoder, URL, crypto });
  vm.runInContext(src, ctx);
  return JSON.parse(JSON.stringify(ctx.alibiSiteConfig(all, isPrivate)));
}
const ALL = {
  v: 1, token: 'install-token', masterSeed: 'install-seed', rotate: null, realTimezone: 'Europe/Athens',
  siteSalts: { 'b.example': 'säl7' }, siteRules: { 'a.example': { canvas: false }, 'bank.example': { webgl: false } },
  modules: { canvas: true, webgl: true }, nav: {}, timezone: 'Asia/Tokyo',
};

test('a site gets nothing that belongs to the install or to another site', () => {
  const c = cut(ALL, 'www.a.example');
  const text = JSON.stringify(c);
  for (const s of ['install-token', 'install-seed', 'Athens', 'bank.example', 'b.example', 'säl7']) assert.ok(!text.includes(s), s);
  assert.equal(c.site, 'a.example');
  assert.deepEqual(c.modules, { canvas: false, webgl: true });
  assert.equal(c.tzChecked, true);
});

test('the extension computes the same token as the page, different on every site', async () => {
  for (const h of ['www.a.example', 'b.example', 'x.github.io', 'shop.example.co.uk', '127.0.0.1', 'a'.repeat(60) + '.example']) {
    assert.equal(cut(ALL, h).token, await siteToken(ALL, siteOf(h)), h);
    assert.equal(cut(ALL, h).site, siteOf(h));
  }
  assert.notEqual(cut(ALL, 'a.example').token, cut(ALL, 'c.example').token);
  assert.notEqual(cut(ALL, 'a.example').seed, cut(ALL, 'c.example').seed);
});

test('seed: stable per site, new with a site salt, new on every load when asked', () => {
  assert.equal(cut(ALL, 'a.example').seed, cut(ALL, 'a.example').seed);
  assert.notEqual(cut(ALL, 'a.example').seed, cut({ ...ALL, siteSalts: { 'a.example': 'x' } }, 'a.example').seed);
  const load = { ...ALL, rotate: 'load' };
  assert.notEqual(cut(load, 'a.example').seed, cut(load, 'a.example').seed);
});

test('private windows: another seed and device, same clock and rules, nothing about the normal one', () => {
  const all = { ...ALL, nav: { hardwareConcurrency: 8 }, private: { masterSeed: 'private-seed', nav: { hardwareConcurrency: 6 }, gpu: null, screen: null } };
  const normal = cut(all, 'a.example');
  const priv = cut(all, 'a.example', true);
  assert.notEqual(priv.seed, normal.seed);
  assert.equal(priv.nav.hardwareConcurrency, 6);
  assert.equal(priv.timezone, normal.timezone);
  assert.deepEqual(priv.modules, normal.modules);
  for (const c of [normal, priv]) assert.ok(!('private' in c) && !JSON.stringify(c).includes('private-seed'));
});

test('the page side and the extension split hosts into sites the same way', () => {
  for (const h of ['www.example.com', 'a.b.example.co.uk', 'user.github.io', 'x.user.github.io', '192.168.1.1', 'localhost', 'shop.example.com.au', 'a.pages.dev']) {
    assert.equal(cut(ALL, h).site, siteOf(h), h);
  }
  assert.equal(siteOf('www.example.co.uk'), 'example.co.uk');
  assert.equal(siteOf('www.user.github.io'), 'user.github.io');
});
