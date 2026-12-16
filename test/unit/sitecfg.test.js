import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { siteOf } from '../../lib/site.js';
import { siteToken } from '../../lib/sitetoken.js';

const src = readFileSync(new URL('../../sitecfg.js', import.meta.url), 'utf8');
function cut(all, hostname) {
  const w = { top: { location: { hostname } } };
  const ctx = vm.createContext({ window: w, location: { hostname }, TextEncoder, URL, crypto });
  vm.runInContext(src, ctx);
  return JSON.parse(JSON.stringify(ctx.alibiSiteConfig(all)));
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
