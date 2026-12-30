// What happens to real requests when the VPN drops, changes or can't be confirmed. The exit lookup
// is answered here (the only thing faked), everything else is the browser's own behaviour.
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { createServer as createTcp } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect, ORIGIN, launch, enableUserScripts } from './fixtures.js';

const PAGE = `${ORIGIN}/test/e2e/page.html`;
const VPN = { ip: '185.94.192.217', loc: 'BG' };
const VPN2 = { ip: '104.200.16.1', loc: 'US' };
const HOTEL = { ip: '203.0.113.5', loc: 'DE' }; // neither home nor a network VPN servers stand in
const HOME = { ip: '198.51.100.9', loc: 'GR' };
const HOME6 = { ip: '2001:db8:1:2::9', loc: 'GR' };

/** Answer the IP echo: `four` is the exit (null: no answer), `six` the IPv6 one. */
const exit = (worker, four, six = null) => worker.evaluate((e) => {
  globalThis.exit = e;
  globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
  globalThis.fetch = async (url, o) => {
    if (!/cdn-cgi\/trace|ipify/.test(url)) return globalThis.realFetch(url, o);
    if (globalThis.exit.wait) await new Promise((r) => { setTimeout(r, globalThis.exit.wait); });
    const ipify = /ipify/.test(url);
    const x = String(url).includes('[') ? globalThis.exit.six : ipify ? globalThis.exit.also : globalThis.exit.four;
    if (!x) throw new TypeError('Failed to fetch');
    globalThis.asked = (globalThis.asked || 0) + 1;
    if (ipify) return Response.json({ ip: x.ip });
    return new Response(`ip=${x.ip}\nloc=${x.loc}\n`);
  };
}, { four, six });
async function onVpn(alibi, more = {}) {
  await exit(alibi.worker, VPN);
  await alibi.set({ deferToBrave: false, home: { ip: HOME.ip, countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block', ...more } });
  await alibi.call({ type: 'refreshGeo' });
  await expect.poll(async () => (await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
}
const GREEN = [22, 163, 74, 255];
const badge = (alibi) => alibi.worker.evaluate(async () => [...await chrome.action.getBadgeBackgroundColor({})]);
const hero = async (context, id) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await expect(popup.locator('#hero-title')).not.toHaveText(/Starting|—/);
  return { popup, title: await popup.locator('#hero-title').textContent(), green: await popup.evaluate(() => document.querySelector('#hero').classList.contains('ok')) };
};
const load = async (context, url = PAGE) => {
  const page = await context.newPage();
  return { page, error: await page.goto(url).then(() => null, (e) => e.message) };
};
const reach = (page) => page.evaluate(() => fetch(`/test/e2e/page.html?${Math.random()}`).then(() => 'through', () => 'blocked'));
const recheck = (alibi) => alibi.call({ type: 'refreshGeo' });

test('VPN drops while a page is open: its next requests don\'t leave the browser', async ({ alibi, context }) => {
  await onVpn(alibi);
  const { page } = await load(context);
  expect(await reach(page)).toBe('through');
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  expect(await reach(page)).toBe('blocked');
  expect((await load(context)).error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  await expect.poll(() => reach(page)).toBe('through');
});

test('VPN can\'t be confirmed: sites wait, and the page loads by itself once it can', async ({ alibi, context }) => {
  await onVpn(alibi);
  await exit(alibi.worker, null);
  await recheck(alibi);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'stale', block: true, dropped: false });
  const { page, error } = await load(context);
  expect(error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
  await expect.poll(() => alibi.session('heldTabs')).toHaveLength(1);
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  await expect.poll(() => page.title(), { timeout: 10_000 }).toBe('Alibi e2e page');
});

for (const moment of ['as soon as the page is noted', 'before the page is noted']) {
  test(`VPN confirmed ${moment}: the page still loads, not the one before it`, async ({ alibi, context }) => {
    await onVpn(alibi);
    await exit(alibi.worker, null);
    await recheck(alibi);
    await exit(alibi.worker, VPN);
    const page = await context.newPage();
    await alibi.worker.evaluate((early) => {
      const s = chrome.storage.session;
      const { set } = s;
      globalThis.lifted = new Promise((done) => {
        s.set = async (o) => {
          if (!o.heldTabs) return set.call(s, o);
          s.set = set;
          if (early) await globalThis.alibi.refreshGeo(); // the block is out before this is written
          await set.call(s, o);
          if (!early) await globalThis.alibi.refreshGeo();
          done();
        };
      });
    }, moment.startsWith('before'));
    const error = await page.goto(PAGE).then(() => null, (e) => e.message);
    expect(error).toMatch(/ERR_BLOCKED_BY_CLIENT|ERR_ABORTED|interrupted/);
    await alibi.worker.evaluate(() => globalThis.lifted);
    await expect.poll(() => page.title(), { timeout: 10_000 }).toBe('Alibi e2e page');
    expect(page.url()).toBe(PAGE);
    expect(await alibi.session('heldTabs')).toBeFalsy();
  });
}

test('many tabs blocked at the same moment: all of them load once the VPN is confirmed', async ({ alibi, context }) => {
  await onVpn(alibi);
  await exit(alibi.worker, null);
  await recheck(alibi);
  const pages = await Promise.all(Array.from({ length: 6 }, () => context.newPage()));
  await Promise.all(pages.map((p) => p.goto(PAGE).catch(() => {})));
  await expect.poll(async () => (await alibi.session('heldTabs') || []).length).toBe(6);
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  for (const p of pages) await expect.poll(() => p.title(), { timeout: 15_000 }).toBe('Alibi e2e page');
});

test('a page somebody else blocks is not loaded again and again', async ({ alibi, context }) => {
  await onVpn(alibi); // the block was lifted a moment ago
  await alibi.worker.evaluate(() => chrome.declarativeNetRequest.updateSessionRules({ addRules: [{ id: 9999, priority: 5000, action: { type: 'block' }, condition: { urlFilter: '/test/e2e/page.html', resourceTypes: ['main_frame'] } }] }));
  let tries = 0;
  const page = await context.newPage();
  page.on('request', (r) => { if (r.isNavigationRequest()) tries++; });
  await page.goto(PAGE).catch(() => {});
  await new Promise((r) => { setTimeout(r, 2000); });
  expect(tries).toBe(1);
  expect(await alibi.session('heldTabs')).toBeFalsy();
});

test('while a changed network is being checked, nothing goes out', async ({ alibi, context }) => {
  await onVpn(alibi);
  const { page } = await load(context);
  await alibi.worker.evaluate((four) => { globalThis.exit = { four, six: null, wait: 1500 }; }, VPN2);
  await alibi.worker.evaluate(() => chrome.proxy.settings.set({ value: { mode: 'direct' }, scope: 'regular' }));
  try {
    await expect.poll(async () => (await alibi.state()).status.connection.state, { intervals: [50] }).toBe('unknown');
    expect(await reach(page)).toBe('blocked');
    await expect.poll(() => reach(page), { timeout: 15_000 }).toBe('through');
    expect((await alibi.state()).geo.ip).toBe(VPN2.ip);
  } finally {
    await alibi.worker.evaluate(() => chrome.proxy.settings.clear({ scope: 'regular' }));
  }
});

test('a VPN extension turns its proxy off: the block is there before anything else is looked up', async ({ alibi }) => {
  // the browser uses the new proxy before the event arrives; with a real VPN extension one request
  // got out in 3 of 8 disconnects while the block waited for storage. Make storage slow to show it doesn't.
  await onVpn(alibi);
  const blocked = () => alibi.worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules().then((l) => l.some((r) => r.id === 3001)));
  expect(await blocked()).toBe(false);
  await alibi.worker.evaluate(() => {
    const s = chrome.storage.session;
    globalThis.realSessionGet = s.get;
    s.get = (...a) => new Promise((r) => { setTimeout(r, 3000); }).then(() => globalThis.realSessionGet.apply(s, a));
  });
  try {
    await alibi.worker.evaluate(() => chrome.proxy.settings.set({ value: { mode: 'direct' }, scope: 'regular' }));
    await expect.poll(blocked, { timeout: 500, intervals: [25] }).toBe(true);
  } finally {
    await alibi.worker.evaluate(() => { chrome.storage.session.get = globalThis.realSessionGet; });
    await alibi.worker.evaluate(() => chrome.proxy.settings.clear({ scope: 'regular' }));
  }
});

test('guarding a VPN keeps the background running; with nothing to guard it may sleep', async ({ alibi }) => {
  // asleep, it first has to start when the VPN extension lets go of the proxy: with a real VPN
  // extension one request got out at home in 9 of 20 disconnects then, and in 0 of 20 while running
  await onVpn(alibi);
  expect((await alibi.state()).status.keptAwake).toBe(true);
  await alibi.set({ vpn: { type: 'none' } });
  await expect.poll(async () => (await alibi.state()).status.keptAwake).toBe(false);
});

test('a background the browser stopped anyway blocks on the first thing it reads after waking', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  await expect.poll(() => ext.evaluate(() => chrome.storage.session.get('guarded').then((r) => r.guarded))).toBe(true);
  const cdp = await context.newCDPSession(ext);
  await cdp.send('ServiceWorker.enable');
  // Its 30-second alarm may not wake it before the proxy changes: awake, it blocks the fast way instead
  // ("block rule in (fast)"), and this test is about the other one.
  await ext.evaluate(() => chrome.alarms.clearAll());
  await cdp.send('ServiceWorker.stopAllWorkers');
  await expect.poll(() => ext.evaluate(() => chrome.runtime.getContexts({ contextTypes: ['BACKGROUND'] }).then((l) => l.length)), { intervals: [25] }).toBe(0);
  // Nothing answers at this proxy. The faked exit lookup went with the stopped background, and the real
  // network would confirm a "VPN" wherever this runs outside the made-up home country, and lift the block.
  await ext.evaluate(() => chrome.proxy.settings.set({ value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 9 } } }, scope: 'regular' }));
  try {
    await expect.poll(() => ext.evaluate(() => chrome.storage.session.get('timeline').then((r) => (r.timeline || []).map(([, w]) => w))), { timeout: 5000 })
      .toContain('block rule in (after waking)');
    expect(await ext.evaluate(() => chrome.declarativeNetRequest.getSessionRules().then((l) => l.some((r) => r.id === 3001)))).toBe(true);
  } finally {
    await ext.evaluate(() => chrome.proxy.settings.clear({ scope: 'regular' }));
  }
});

test('servers switched quickly: the last one wins, never an old answer', async ({ alibi }) => {
  await onVpn(alibi);
  for (const e of [HOME, VPN2, null, VPN, HOME, VPN2]) {
    await exit(alibi.worker, e);
    alibi.call({ type: 'refreshGeo' }).catch(() => {});
  }
  await recheck(alibi);
  await expect.poll(async () => { const s = await alibi.state(); return [s.geo.ip, s.status.connection.state, s.status.connection.block]; }, { timeout: 15_000 }).toEqual([VPN2.ip, 'vpn', false]);
  expect((await alibi.state()).status.errors).toEqual([]);
});

test('IPv6 goes around the VPN: noticed and blocked', async ({ alibi, context }) => {
  await onVpn(alibi);
  await exit(alibi.worker, VPN, HOME6);
  await recheck(alibi);
  expect((await alibi.state()).status.connection).toMatchObject({ dropped: true, block: true, leak: 'ipv6' });
  expect((await load(context)).error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
});

test('live calls and event streams are closed when the VPN drops', async ({ alibi, context }) => {
  await onVpn(alibi);
  const { page } = await load(context);
  await page.evaluate(() => {
    window.pc = new RTCPeerConnection();
    window.es = new EventSource('/test/e2e/page.html');
    window.same = window.RTCPeerConnection === window.webkitRTCPeerConnection;
  });
  expect(await page.evaluate(() => window.same)).toBe(true);
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  await expect.poll(() => page.evaluate(() => [window.pc.signalingState, window.es.readyState])).toEqual(['closed', 2]);
});

for (const [what, before, after] of [
  ['no VPN was chosen yet', { vpn: { type: 'none' } }, { vpn: { type: 'system' } }],
  ['sites weren\'t blocked without the VPN', { connection: { onDrop: 'browse' } }, { connection: { onDrop: 'block' } }],
  ['Alibi followed the VPN on and off', { connection: { auto: true } }, { connection: { auto: false } }],
]) {
  test(`VPN drop: calls and streams of a tab opened while ${what} are closed too, and it can't start new ones`, async ({ alibi, context }) => {
    const relay = createTcp((s) => { relay.asked = (relay.asked || 0) + 1; s.on('error', () => {}); });
    await new Promise((r) => { relay.listen(0, '127.0.0.1', r); });
    try {
      await onVpn(alibi);
      await alibi.set(before);
      const { page } = await load(context);
      const call = () => page.evaluate(async (port) => {
        const pc = new RTCPeerConnection({ iceServers: [{ urls: `turn:127.0.0.1:${port}?transport=tcp`, username: 'u', credential: 'p' }] });
        pc.createDataChannel('x');
        await pc.setLocalDescription(await pc.createOffer());
        return pc;
      }, relay.address().port).then(() => {}, () => {});
      await page.evaluate(() => {
        window.pc = new RTCPeerConnection();
        window.es = new EventSource('/test/e2e/page.html');
      });
      await call();
      await expect.poll(() => relay.asked || 0).toBeGreaterThan(0); // the relay is reached while the VPN is on
      await alibi.set(after);
      await recheck(alibi);
      expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
      await page.evaluate(() => { window.same = true; });
      await exit(alibi.worker, HOME);
      await recheck(alibi);
      expect((await alibi.state()).status.connection).toMatchObject({ dropped: true, block: true });
      await expect.poll(() => page.evaluate(() => [window.pc.signalingState, window.es.readyState])).toEqual(['closed', 2]);
      expect(await page.evaluate(() => window.same)).toBe(true); // the page itself stayed
      relay.asked = 0;
      await call();
      await page.waitForTimeout(1500);
      expect(relay.asked).toBe(0);
    } finally {
      relay.close();
    }
  });
}

test('before Alibi has ever recognised a VPN it says so, and blocks nothing', async ({ alibi, context }) => {
  await exit(alibi.worker, null);
  await alibi.set({ vpn: { type: 'system', provider: 'offline' } });
  await recheck(alibi);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'unguarded', block: false });
  expect((await load(context)).error).toBeNull();
});

test('a hotel\'s network isn\'t the VPN because it isn\'t home: not green, and sites wait', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  expect(await badge(alibi)).toEqual(GREEN);
  // the browser doesn't let Alibi into private windows until the user allows it: the popup says so
  expect(await alibi.worker.evaluate(() => chrome.extension.isAllowedIncognitoAccess())).toBe(false);
  await expect((await hero(context, extensionId)).popup.locator('#private-open')).toBeVisible();
  const { page } = await load(context);
  await exit(alibi.worker, HOTEL);
  await recheck(alibi);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'unproven', block: true, dropped: false });
  expect(await badge(alibi)).not.toEqual(GREEN);
  expect(await reach(page)).toBe('blocked');
  const h = await hero(context, extensionId);
  expect([h.title, h.green]).toEqual(['No VPN recognised', false]);
  await expect(h.popup.locator('#confirm-vpn')).toBeVisible();
  // only warned: not blocked then, and still not green
  await alibi.set({ connection: { onDrop: 'alert' } });
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'unproven', block: false });
  expect((await hero(context, extensionId)).green).toBe(false);
  expect(await badge(alibi)).not.toEqual(GREEN);
});

test('nothing to set up: green once Alibi recognises the VPN, and from then on a drop is blocked', async ({ alibi, context, extensionId }) => {
  await exit(alibi.worker, { ip: '203.0.113.9', loc: 'GR' });
  await alibi.set({ deferToBrave: false, vpn: { type: 'system', provider: 'offline' } });
  await recheck(alibi);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'unguarded', block: false });
  expect(await badge(alibi)).not.toEqual(GREEN);
  expect((await hero(context, extensionId)).green).toBe(false);
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  await expect.poll(async () => { const s = await alibi.state(); return [s.status.connection.state, s.settings.vpn.seen, s.status.keptAwake]; }).toEqual(['vpn', true, true]);
  await expect.poll(() => badge(alibi)).toEqual(GREEN);
  const { page } = await load(context);
  expect(await reach(page)).toBe('through');
  await exit(alibi.worker, { ip: '203.0.113.9', loc: 'GR' });
  await recheck(alibi);
  // it was this browser's own connection before there was a VPN, so Alibi knows it as that
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'home', dropped: true, block: true });
  expect(await reach(page)).toBe('blocked');
});

test('VPN guard off: browse without a VPN, disguised; the VPN is matched when it comes and when it goes', async ({ alibi, context, extensionId }) => {
  test.setTimeout(90_000);
  await onVpn(alibi);
  const { page } = await load(context);
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  expect(await reach(page)).toBe('blocked');
  // one switch in the popup
  let h = await hero(context, extensionId);
  await h.popup.locator('#guard + span').click();
  await expect(h.popup.locator('#hero-title')).toHaveText('Disguised');
  await expect(h.popup.locator('#hero')).toHaveClass(/\binfo\b/); // fine, and not green: that is for the VPN
  await expect(h.popup.locator('#alert')).toBeHidden();
  // the popup shows the new connection a moment before the last step is written
  await expect.poll(async () => (await alibi.state()).status).toMatchObject({ mode: 'userScripts', keptAwake: false, connection: { state: 'novpn', spoof: true, block: false, dropped: false } });
  expect(await badge(alibi)).not.toEqual(GREEN);
  expect(await reach(page)).toBe('through');
  const rules = await alibi.worker.evaluate(async () => [...await chrome.declarativeNetRequest.getDynamicRules(), ...await chrome.declarativeNetRequest.getSessionRules()].map((r) => r.id));
  for (const id of [3001, 3002, 3004, 3005]) expect(rules).not.toContain(id);
  // the disguise is on: what a page sees is the persona
  const fresh = await context.newPage();
  await fresh.goto(PAGE);
  const { persona } = await alibi.state();
  expect(await fresh.evaluate(() => navigator.hardwareConcurrency)).toBe(persona.nav.hardwareConcurrency);
  // without a VPN each question shows the real address to somebody: not every 15 seconds then
  const asked = () => alibi.worker.evaluate(() => globalThis.asked);
  const before = await asked();
  await fresh.waitForTimeout(20_000);
  expect(await asked()).toBe(before);
  // the VPN comes on, and nobody tells Alibi: matched at the next look, a minute after the last. Then gone again
  await exit(alibi.worker, VPN);
  await alibi.worker.evaluate(async () => { const { geo } = await chrome.storage.local.get('geo'); await chrome.storage.local.set({ geo: { ...geo, checkedAt: Date.now() - 60_000 } }); });
  await expect.poll(async () => { const s = await alibi.state(); return [s.status.connection.state, s.geo.ip]; }, { timeout: 25_000 }).toEqual(['vpn', VPN.ip]);
  await expect.poll(() => badge(alibi)).toEqual(GREEN); // coloured right after the status is written
  h = await hero(context, extensionId);
  expect([h.title, h.green]).toEqual(['Protected', true]);
  await exit(alibi.worker, HOME);
  await expect.poll(async () => { const s = await alibi.state(); return [s.status.connection.state, s.geo.ip]; }, { timeout: 25_000 }).toEqual(['novpn', HOME.ip]);
  expect(await reach(page)).toBe('through');
  // back on: blocked at once
  await h.popup.reload();
  await h.popup.locator('#guard + span').click();
  await expect.poll(() => reach(page)).toBe('blocked');
  // the block goes in first, the status is written right after
  await expect.poll(async () => (await alibi.state()).status.connection).toMatchObject({ state: 'home', dropped: true, block: true });
});

test('"This is my VPN": one click for a server Alibi doesn\'t know, and only for that network', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  await exit(alibi.worker, HOTEL);
  await recheck(alibi);
  const { popup } = await hero(context, extensionId);
  await popup.locator('#confirm-vpn').click();
  await expect(popup.locator('#hero-title')).toHaveText('Protected');
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
  await exit(alibi.worker, { ip: '203.0.114.5', loc: 'DE' });
  await recheck(alibi);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'unproven', block: true });
  // the saved home connection can't be confirmed as the VPN
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  await expect(alibi.call({ type: 'confirmVpn' })).rejects.toThrow(/home connection/);
  expect((await alibi.state()).status.connection.block).toBe(true);
  // and "Forget" takes it back
  await exit(alibi.worker, HOTEL);
  await recheck(alibi);
  expect((await alibi.state()).status.connection.state).toBe('vpn');
  await alibi.call({ type: 'forgetVpns' });
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'unproven', block: true });
});

test('one address service alone can\'t open the sites again', async ({ alibi }) => {
  await onVpn(alibi);
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  // one says VPN, the other still sees home
  await alibi.worker.evaluate(([four, also]) => { globalThis.exit = { four, also }; }, [VPN, HOME]);
  await recheck(alibi);
  expect((await alibi.state()).status.connection.block).toBe(true);
  expect((await alibi.state()).status.connection.state).not.toBe('vpn');
  await alibi.worker.evaluate((four) => { globalThis.exit = { four, also: four }; }, VPN);
  await recheck(alibi);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
});

test('a VPN app that drops without a sign: noticed and blocked within 20 seconds', async ({ alibi, context }) => {
  test.setTimeout(90_000);
  await onVpn(alibi);
  const { page } = await load(context);
  for (const to of [HOME, HOTEL]) {
    await exit(alibi.worker, to); // nobody tells Alibi, and no request fails
    const at = Date.now();
    await expect.poll(() => reach(page), { timeout: 20_000, intervals: [100] }).toBe('blocked');
    console.log(`noticed after ${Date.now() - at} ms`);
    await exit(alibi.worker, VPN);
    await recheck(alibi);
    await expect.poll(() => reach(page)).toBe('through');
  }
  await exit(alibi.worker, VPN2); // another server of the VPN: sites go on
  await expect.poll(async () => (await alibi.state()).geo.ip, { timeout: 25_000 }).toBe(VPN2.ip);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
});

test('a VPN extension whose script falls back to a direct connection: noticed and blocked when its server goes', async () => {
  test.setTimeout(90_000);
  const [profile, other] = [mkdtempSync(path.join(tmpdir(), 'alibi-')), mkdtempSync(path.join(tmpdir(), 'alibi-pac-'))];
  // a site that notes who asks, and a proxy in front of it
  const seen = { proxy: 0, direct: 0 };
  const site = http.createServer((req, res) => {
    if (req.url.startsWith('/ask')) seen[req.headers['x-through-proxy'] ? 'proxy' : 'direct']++;
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    res.end('<!DOCTYPE html><title>site</title>');
  });
  await new Promise((r) => { site.listen(0, '127.0.0.1', r); });
  const sitePort = site.address().port;
  const proxy = http.createServer((req, res) => {
    const u = new URL(req.url);
    http.get({ host: '127.0.0.1', port: sitePort, path: u.pathname + u.search, headers: { 'x-through-proxy': '1' } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }).on('error', () => res.destroy());
  });
  await new Promise((r) => { proxy.listen(0, '127.0.0.1', r); });
  writeFileSync(path.join(other, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'pac', version: '1', permissions: ['proxy'], background: { service_worker: 'b.js' } }));
  const pac = `function FindProxyForURL(url, host) { return /\\.test$/.test(host) ? "PROXY 127.0.0.1:${proxy.address().port}; DIRECT" : "DIRECT"; }`;
  writeFileSync(path.join(other, 'b.js'), `chrome.proxy.settings.set({ scope: 'regular', value: { mode: 'pac_script', pacScript: { data: ${JSON.stringify(pac)} } } });`);
  const repo = path.resolve(import.meta.dirname, '..', '..');
  const context = await launch(profile, ['--host-resolver-rules=MAP *.test 127.0.0.1'], [], `${repo},${other}`);
  try {
    // Alibi's background. Whether the other extension runs shows further down: geo.direct comes from its script
    const isAlibi = (w) => w.evaluate(() => chrome.runtime.getManifest().name !== 'pac').catch(() => false);
    let sw = null;
    await expect.poll(async () => { for (const w of context.serviceWorkers()) if (await isAlibi(w)) sw = w; return !!sw; }, { timeout: 30_000 }).toBe(true);
    await enableUserScripts(context, sw.url().split('/')[2]);
    const call = (m) => sw.evaluate((x) => globalThis.alibi.handle(x), m);
    await exit(sw, VPN);
    await call({ type: 'saveSettings', patch: { deferToBrave: false, home: { ip: HOME.ip, countryCode: 'GR' }, vpn: { type: 'extension', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } } });
    await call({ type: 'refreshGeo' });
    await expect.poll(async () => { const s = await call({ type: 'getState' }); return [s.status.connection.state, s.status.connection.block, s.geo.direct]; }, { timeout: 15_000 }).toEqual(['vpn', false, true]);
    const page = await context.newPage();
    await page.goto(`http://shop.test:${sitePort}/`);
    const ask = () => page.evaluate(() => fetch(`/ask?${Math.random()}`).then(() => 'through', () => 'blocked'));
    expect(await ask()).toBe('through');
    expect(seen).toEqual({ proxy: 1, direct: 0 });
    // the server goes. The setting stays as it was, and the browser quietly goes around it
    proxy.closeAllConnections();
    await new Promise((r) => { proxy.close(r); });
    await exit(sw, HOME);
    const at = Date.now();
    await expect.poll(ask, { timeout: 20_000, intervals: [200] }).toBe('blocked');
    console.log(`blocked after ${Date.now() - at} ms; ${seen.direct} requests went out directly before that`);
    const { direct } = seen;
    for (let i = 0; i < 5; i++) expect(await ask()).toBe('blocked');
    expect(seen.direct).toBe(direct);
  } finally {
    await context.close();
    site.close();
    proxy.close();
    for (const d of [profile, other]) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('browser start: pages wait until Alibi confirmed the VPN', async () => {
  const profile = mkdtempSync(path.join(tmpdir(), 'alibi-'));
  let context;
  try {
    context = await launch(profile);
    let sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await enableUserScripts(context, sw.url().split('/')[2]);
    const call = (m) => sw.evaluate((x) => globalThis.alibi.handle(x), m);
    await expect.poll(async () => (await call({ type: 'sync' }), (await call({ type: 'getState' })).status.mode), { timeout: 15_000 }).toBe('userScripts');
    await onVpn({ worker: sw, call, set: (patch) => call({ type: 'saveSettings', patch }), state: () => call({ type: 'getState' }) });
    await context.close();

    context = await launch(profile); // the lookup isn't answered here: this "home" is not the saved one
    const page = context.pages()[0] || await context.newPage();
    // as early as anything can: before waiting for Alibi's background
    const first = await page.goto(PAGE).then(() => 'loaded', (e) => e.message);
    sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const state = await sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules().then((r) => r.some((x) => x.id === 3002)));
    expect(state).toBe(true);
    if (first === 'loaded') {
      // The browser can request a page before it applies the rules it has saved (tools/netlab.js starts),
      // in Edge even up to 0.2 seconds after it started Alibi's background. Alibi has to take that page
      // away by itself, and the next request must be held back.
      await expect.poll(() => page.evaluate(() => location.href).catch(() => 'on its way'), { timeout: 10_000 }).toMatch(/^chrome-error:/);
      expect(await page.goto(PAGE).then(() => 'loaded', (x) => x.message)).toMatch(/ERR_BLOCKED_BY_CLIENT/);
    } else expect(first).toMatch(/ERR_BLOCKED_BY_CLIENT/);
  } finally {
    if (context) await context.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a background the browser stopped guards again as soon as it starts, whatever woke it', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  await expect.poll(() => ext.evaluate(() => chrome.storage.session.get('guarded').then((r) => r.guarded))).toBe(true);
  const cdp = await context.newCDPSession(ext);
  await cdp.send('ServiceWorker.enable');
  const stopped = Date.now(); // from here on: the test browser may start it again before the message does
  await cdp.send('ServiceWorker.stopAllWorkers');
  await new Promise((r) => { setTimeout(r, 1000); });
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' })); // woken by a message, not by the proxy
  await expect.poll(() => ext.evaluate((t) => chrome.storage.session.get('timeline').then((r) => (r.timeline || []).filter(([x]) => x >= t).map(([, w]) => w)), stopped))
    .toContain('guarding again after starting');
  expect(await ext.evaluate(() => chrome.alarms.get('alibi-watch').then((a) => a && a.periodInMinutes))).toBe(0.5);
});

test('a VPN app that drops without a sign is noticed as fast after the background was stopped as before', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  const { page } = await load(context);
  const cdp = await context.newCDPSession(ext);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await new Promise((r) => { setTimeout(r, 1000); });
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' }));
  await expect.poll(() => context.serviceWorkers().length).toBeGreaterThan(0);
  await exit(context.serviceWorkers().at(-1), HOME, null); // no error, no proxy change: only a look can tell
  const state = () => ext.evaluate(() => chrome.storage.local.get('status').then((r) => r.status.connection));
  await expect.poll(state, { timeout: 20_000 }).toMatchObject({ block: true });
  expect(await reach(page)).toBe('blocked');
});

test('while guarding, an alarm would start a stopped background within 30 s; with nothing to guard, none', async ({ alibi, context, extensionId }) => {
  // Starting it is the browser's part (alarms wake a stopped background). In this test browser
  // other events wake it sooner, so only the alarm itself is checked.
  await onVpn(alibi);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  const watch = () => ext.evaluate(() => chrome.alarms.get('alibi-watch').then((a) => (a ? a.periodInMinutes : null)));
  await expect.poll(watch).toBe(0.5);
  await alibi.set({ vpn: { type: 'none' } });
  await expect.poll(watch).toBe(null);
});

test('an update waits while the VPN is down, and goes in once it is confirmed', async ({ alibi }) => {
  await onVpn(alibi);
  await alibi.worker.evaluate(() => { globalThis.reloads = 0; chrome.runtime.reload = () => { globalThis.reloads++; }; });
  await exit(alibi.worker, HOME); // the VPN drops
  await recheck(alibi);
  await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(true);
  await alibi.worker.evaluate(() => globalThis.alibi.onUpdateAvailable());
  expect(await alibi.worker.evaluate(() => globalThis.reloads)).toBe(0); // the switch between versions would let requests out at home
  await exit(alibi.worker, VPN); // back
  await recheck(alibi);
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads)).toBe(1);
  await alibi.worker.evaluate(() => globalThis.alibi.rebuild('test: another rebuild before the browser unloads Alibi'));
  expect(await alibi.worker.evaluate(() => globalThis.reloads)).toBe(1); // only once
});

test('with no VPN to guard, an update goes in at once', async ({ alibi }) => {
  await alibi.worker.evaluate(() => { globalThis.reloads = 0; chrome.runtime.reload = () => { globalThis.reloads++; }; });
  await alibi.worker.evaluate(() => globalThis.alibi.onUpdateAvailable());
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads)).toBe(1);
  await alibi.worker.evaluate(() => globalThis.alibi.rebuild('test: another rebuild before the browser unloads Alibi'));
  expect(await alibi.worker.evaluate(() => globalThis.reloads)).toBe(1); // only once
});

test('the background is one file: right after an update it starts without fetching 15 modules', async ({ alibi }) => {
  // As 15 modules, the first start after an update took 155-218 ms, and a page request got out at
  // home in 10 of 10 disconnects that woke it then. As one file: 21-31 ms (tools/bundle.js).
  // On the old build both fail: the browser ran background.js, which imports the modules.
  expect(alibi.worker.url()).toContain(`/background-${await alibi.worker.evaluate(() => chrome.runtime.getManifest().version)}.bundle.js`);
  const source = await alibi.worker.evaluate(async () => (await fetch(chrome.runtime.getURL(chrome.runtime.getManifest().background.service_worker))).text());
  expect(source).not.toMatch(/^\s*import\b/m);
  expect(source).toContain("mark('background started')");
});

test('an update that arrives while the VPN is confirmed goes in at once', async ({ alibi }) => {
  await onVpn(alibi);
  await alibi.worker.evaluate(() => { globalThis.reloads = 0; chrome.runtime.reload = () => { globalThis.reloads++; }; });
  await alibi.worker.evaluate(() => globalThis.alibi.onUpdateAvailable());
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads)).toBe(1);
  // Session rules outlive the reload: the new version must start blocked, not with the allow-rule
  // of a confirmed VPN, in case the VPN drops right then.
  const session = await alibi.worker.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules()).map((r) => r.id));
  expect(session).toContain(3001);
  expect(session).not.toContain(3003);
});

test('the VPN dropping again while an update waits keeps it waiting; it goes in after the next confirmation', async ({ alibi }) => {
  await onVpn(alibi);
  await alibi.worker.evaluate(() => { globalThis.reloads = 0; chrome.runtime.reload = () => { globalThis.reloads++; }; });
  await exit(alibi.worker, HOME); // the VPN drops
  await recheck(alibi);
  await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(true);
  await alibi.worker.evaluate(() => globalThis.alibi.onUpdateAvailable());
  await exit(alibi.worker, null); // still down: no answer at all
  await recheck(alibi);
  await alibi.worker.evaluate(() => globalThis.alibi.rebuild('test'));
  await exit(alibi.worker, HOME); // and down again
  await recheck(alibi);
  await alibi.worker.evaluate(() => globalThis.alibi.rebuild('test'));
  expect(await alibi.worker.evaluate(() => globalThis.reloads)).toBe(0);
  expect((await alibi.state()).status.connection.block).toBe(true); // still blocking while it waits
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads)).toBe(1);
});

test('while guarding, the new version after an update starts blocked: the start-up guard outlives the reload', async ({ alibi }) => {
  // The browser keeps dynamic rules across a reload. The guard blocks everything (below the
  // session allow-rule that only exists while the VPN is confirmed), so the new version holds
  // pages until it has confirmed the VPN itself.
  await onVpn(alibi);
  const rules = await alibi.worker.evaluate(async () => ({
    dynamic: (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => [r.id, r.action.type, r.priority]),
    session: (await chrome.declarativeNetRequest.getSessionRules()).map((r) => [r.id, r.action.type, r.priority]),
  }));
  expect(rules.dynamic).toContainEqual([3002, 'block', 900]);
  expect(rules.session).toContainEqual([3003, 'allow', 950]);
});

// ---- an update must never go in without the block in place ----

/** In the background: count reloads (noting the session rules at each), and make the block that an
 * update sets first fail ('reject'), do nothing ('nothing') or wait ms ('slow-once'). Only calls made
 * from the update code are touched: the ordinary blocking when the VPN drops keeps working. */
const rig = (worker, how, ms = 0) => worker.evaluate(([how, ms]) => {
  globalThis.reloads = globalThis.reloads || [];
  chrome.runtime.reload = () => { const at = globalThis.reloads.push({ rules: null }) - 1; chrome.declarativeNetRequest.getSessionRules().then((l) => { globalThis.reloads[at].rules = l.map((r) => r.id); }); };
  const dnr = chrome.declarativeNetRequest;
  globalThis.realSession = globalThis.realSession || dnr.updateSessionRules.bind(dnr);
  globalThis.swaps = globalThis.swaps || 0;
  dnr.updateSessionRules = (o) => {
    if (!/updateWhenSafe/.test(new Error().stack)) return globalThis.realSession(o);
    globalThis.swaps++;
    if (how === 'reject') return Promise.reject(new Error('test: refused'));
    if (how === 'nothing') return Promise.resolve();
    if (how === 'slow-once' && globalThis.swaps === 1) return new Promise((r) => { setTimeout(r, ms); }).then(() => globalThis.realSession(o));
    return globalThis.realSession(o);
  };
  // the clock, so the backoff can be skipped: Date.now() + skew
  globalThis.realNow = globalThis.realNow || Date.now;
  globalThis.skew = globalThis.skew || 0;
  Date.now = () => globalThis.realNow() + globalThis.skew;
}, [how, ms]);
const unrig = (worker) => worker.evaluate(() => { chrome.declarativeNetRequest.updateSessionRules = globalThis.realSession; });
const later = (worker, minutes) => worker.evaluate((m) => { globalThis.skew += m * 60_000; }, minutes);
const marks = (worker) => worker.evaluate(() => chrome.storage.session.get('timeline').then((r) => (r.timeline || []).map(([, w]) => w)));
const snap = (worker) => worker.evaluate(async () => ({
  reloads: globalThis.reloads.length,
  swaps: globalThis.swaps,
  update: (await chrome.storage.session.get('update')).update,
  alarm: await chrome.alarms.get('alibi-update-retry'),
  session: (await chrome.declarativeNetRequest.getSessionRules()).map((r) => r.id),
  dynamic: (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id),
  errors: ((await chrome.storage.local.get('status')).status || {}).errors || [],
}));
/** Everything that makes Alibi rebuild, several times over: none of it may start an attempt early. */
const stir = async (alibi) => {
  for (let i = 0; i < 4; i++) {
    await alibi.worker.evaluate(() => globalThis.alibi.rebuild('test: stir'));
    await recheck(alibi);
    await alibi.call({ type: 'saveSettings', patch: {} });
  }
  await new Promise((r) => { setTimeout(r, 500); });
};
const update = (worker, version = '9.9.9') => worker.evaluate((v) => globalThis.alibi.onUpdateAvailable({ version: v }), version);

test('a failed block before an update: no reload, the protection stays as it was, one timer, and nothing else starts an attempt', async ({ alibi }) => {
  await onVpn(alibi);
  await rig(alibi.worker, 'reject');
  await update(alibi.worker);
  await expect.poll(() => marks(alibi.worker)).toContain('update postponed: the block could not be set first (attempt 1, next in 1 min)');
  let s = await snap(alibi.worker);
  expect(s.reloads).toBe(0);
  expect(s.swaps).toBe(1);
  expect(s.session).toEqual([3003]); // as before: the VPN is confirmed, pages go through it
  expect(s.dynamic).toContain(3002); // the start-up guard is untouched
  expect(s.update).toMatchObject({ ready: true, attempts: 1, gaveUp: false });
  expect(Math.round((s.alarm.scheduledTime - s.update.nextAt) / 1000)).toBe(0);
  expect(s.errors.join(' ')).toContain('update postponed');
  await stir(alibi); // rebuilds, exit checks, settings saves before the minute is up
  await update(alibi.worker); // and the browser announcing it again
  s = await snap(alibi.worker);
  expect([s.swaps, s.reloads]).toEqual([1, 0]);
  expect(await alibi.worker.evaluate(() => chrome.alarms.getAll().then((a) => a.filter((x) => x.name === 'alibi-update-retry').length))).toBe(1);
});

test('repeated failures back off 1, 2, 4, 8 minutes and stop after 5 attempts; protection holds throughout', async ({ alibi }) => {
  await onVpn(alibi);
  await rig(alibi.worker, 'reject');
  await update(alibi.worker);
  for (const [n, wait] of [[1, 1], [2, 2], [3, 4], [4, 8]]) {
    await expect.poll(async () => (await snap(alibi.worker)).swaps).toBe(n);
    const s = await snap(alibi.worker);
    expect(s.update.attempts).toBe(n);
    expect(Math.round((s.update.nextAt - await alibi.worker.evaluate(() => Date.now())) / 60_000)).toBe(wait);
    expect(s.session).toEqual([3003]);
    expect(s.dynamic).toContain(3002);
    await later(alibi.worker, wait - 0.2); // not quite yet: nothing happens
    await stir(alibi);
    expect((await snap(alibi.worker)).swaps).toBe(n);
    await later(alibi.worker, 0.3);
    await alibi.worker.evaluate(() => globalThis.alibi.rebuild('update: time to try again')); // what the alarm does
  }
  await expect.poll(async () => (await snap(alibi.worker)).update.gaveUp).toBe(true);
  let s = await snap(alibi.worker);
  expect([s.swaps, s.reloads, s.update.attempts]).toEqual([5, 0, 5]);
  expect(s.alarm).toBeUndefined();
  expect(s.errors.join(' ')).toContain('Tried 5 times; it installs when the browser restarts');
  // nothing restarts it: time, rebuilds, the same update announced again
  await later(alibi.worker, 120);
  await stir(alibi);
  await update(alibi.worker);
  s = await snap(alibi.worker);
  expect([s.swaps, s.reloads]).toEqual([5, 0]);
  expect(s.session).toEqual([3003]);
  // a newer version is a new update: it gets its own attempts
  await unrig(alibi.worker);
  await update(alibi.worker, '9.9.10');
  await expect.poll(async () => (await snap(alibi.worker)).reloads).toBe(1);
});

test('after a failure, the next attempt that can set the block installs the update, blocked', async ({ alibi }) => {
  await onVpn(alibi);
  await rig(alibi.worker, 'reject');
  await update(alibi.worker);
  await expect.poll(async () => (await snap(alibi.worker)).swaps).toBe(1);
  await unrig(alibi.worker);
  await later(alibi.worker, 1.1);
  await alibi.worker.evaluate(() => globalThis.alibi.rebuild('update: time to try again'));
  await expect.poll(async () => (await snap(alibi.worker)).reloads).toBe(1);
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads[0].rules)).toEqual([3004, 3001]);
  const s = await snap(alibi.worker);
  expect(s.update).toMatchObject({ ready: true, problem: null, attempts: 2 }); // waiting until the browser really did it
  await stir(alibi);
  expect((await snap(alibi.worker)).reloads).toBe(1);
});

test('the VPN dropping while an update waits to try again: blocked at once, no attempt while down, installs after it is back', async ({ alibi }) => {
  await onVpn(alibi);
  await rig(alibi.worker, 'reject');
  await update(alibi.worker);
  await expect.poll(async () => (await snap(alibi.worker)).swaps).toBe(1);
  await exit(alibi.worker, HOME); // the VPN drops
  await recheck(alibi);
  await expect.poll(async () => (await snap(alibi.worker)).session).toEqual([3004, 3001]); // ordinary blocking works
  await unrig(alibi.worker);
  await later(alibi.worker, 5);
  await stir(alibi);
  let s = await snap(alibi.worker);
  expect([s.swaps, s.reloads]).toEqual([1, 0]); // the time has come, but the VPN is down
  expect(s.session).toEqual([3004, 3001]);
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  await expect.poll(async () => (await snap(alibi.worker)).reloads).toBe(1);
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads[0].rules)).toEqual([3004, 3001]);
});

test('an update is not installed when the block, read back, isn\'t there', async ({ alibi }) => {
  await onVpn(alibi);
  await rig(alibi.worker, 'nothing'); // the call "succeeds" but changes nothing
  await update(alibi.worker);
  await expect.poll(async () => (await snap(alibi.worker)).errors.join(' ')).toContain("the block isn't in");
  await stir(alibi);
  const s = await snap(alibi.worker);
  expect([s.swaps, s.reloads]).toEqual([1, 0]);
  expect(s.session).toEqual([3003]);
});

test('a slow block: the update waits for it, and goes in only once it is in', async ({ alibi }) => {
  await onVpn(alibi);
  await rig(alibi.worker, 'slow-once', 1500);
  await update(alibi.worker);
  await new Promise((r) => { setTimeout(r, 700); });
  expect((await snap(alibi.worker)).reloads).toBe(0); // still setting the block
  await stir(alibi); // no second attempt beside the first
  await expect.poll(async () => (await snap(alibi.worker)).reloads, { timeout: 10_000 }).toBe(1);
  expect((await snap(alibi.worker)).swaps).toBe(1);
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads[0].rules)).toEqual([3004, 3001]);
});

test('the VPN dropping while the block for an update is being set: not installed while down, blocked once it is back', async ({ alibi }) => {
  await onVpn(alibi);
  await rig(alibi.worker, 'slow-once', 2000);
  await update(alibi.worker);
  await exit(alibi.worker, HOME); // the VPN drops meanwhile
  await recheck(alibi);
  await new Promise((r) => { setTimeout(r, 2500); }); // the slow block is in by now
  let s = await snap(alibi.worker);
  expect([s.swaps, s.reloads]).toEqual([1, 0]); // the browser's gap would let requests out at home
  expect(s.session).toEqual([3004, 3001]);
  expect(s.update).toMatchObject({ ready: true, gaveUp: false, problem: null }); // postponed, not failed
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  await expect.poll(async () => (await snap(alibi.worker)).reloads, { timeout: 10_000 }).toBe(1);
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads[0].rules)).toEqual([3004, 3001]);
});

test('a background the browser stopped and started again keeps the attempts and the backoff', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  await rig(alibi.worker, 'reject');
  await update(alibi.worker);
  await expect.poll(async () => (await snap(alibi.worker)).swaps).toBe(1);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  const cdp = await context.newCDPSession(ext);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await new Promise((r) => { setTimeout(r, 1000); });
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' })); // starts it again
  const sw = await expect.poll(() => context.serviceWorkers().length).toBeGreaterThan(0).then(() => context.serviceWorkers().at(-1));
  await sw.evaluate(() => { globalThis.reloads = []; chrome.runtime.reload = () => globalThis.reloads.push(1); });
  for (let i = 0; i < 3; i++) await sw.evaluate(() => globalThis.alibi.rebuild('test: after the restart'));
  await new Promise((r) => { setTimeout(r, 500); });
  // the new background works (no rig), but the minute isn't up: it must not try now
  expect(await sw.evaluate(() => globalThis.reloads.length)).toBe(0);
  const u = await ext.evaluate(() => chrome.storage.session.get('update').then((r) => r.update));
  expect(u).toMatchObject({ ready: true, attempts: 1, gaveUp: false });
  expect(await ext.evaluate(() => chrome.alarms.get('alibi-update-retry').then((a) => !!a))).toBe(true);
});

test('browser restart: no update state or retry timer carries over, and the start-up guard holds', async () => {
  const profile = mkdtempSync(path.join(tmpdir(), 'alibi-'));
  let context;
  try {
    context = await launch(profile);
    let sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await enableUserScripts(context, sw.url().split('/')[2]);
    const call = (m) => sw.evaluate((x) => globalThis.alibi.handle(x), m);
    await expect.poll(async () => (await call({ type: 'sync' }), (await call({ type: 'getState' })).status.mode), { timeout: 15_000 }).toBe('userScripts');
    await onVpn({ worker: sw, call, set: (patch) => call({ type: 'saveSettings', patch }), state: () => call({ type: 'getState' }) });
    await rig(sw, 'reject');
    await update(sw);
    await expect.poll(async () => (await snap(sw)).swaps).toBe(1);
    expect((await snap(sw)).alarm).toBeTruthy();
    await context.close();

    context = await launch(profile);
    sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    expect(await sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules().then((r) => r.some((x) => x.id === 3002)))).toBe(true);
    expect(await sw.evaluate(() => chrome.storage.session.get('update').then((r) => r.update || null))).toBeNull();
    await expect.poll(() => sw.evaluate(() => chrome.alarms.get('alibi-update-retry').then((a) => !!a))).toBe(false);
  } finally {
    if (context) await context.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('VPN drop: a page\'s service worker can\'t send either, on its own or for the page', async ({ alibi, context }) => {

  const hits = [];
  const server = createServer((q, r) => { hits.push(q.url); r.setHeader('access-control-allow-origin', '*'); r.end('x'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const to = (what) => `http://127.0.0.1:${server.address().port}/${what}?via-sw=1&t=${Date.now()}`;
  try {
    await onVpn(alibi);
    await alibi.call({ type: 'setSiteRule', site: 'localhost', module: 'serviceWorkers', on: false });
    const page = await context.newPage();
    await page.goto(PAGE);
    expect(await page.evaluate(() => navigator.serviceWorker.register('/test/e2e/sw-fetch.js').then(() => navigator.serviceWorker.ready).then(() => 'ready', (e) => e.message))).toBe('ready');
    await page.reload(); // now controlled by it
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    const ask = (u) => page.evaluate((x) => new Promise((resolve) => {
      navigator.serviceWorker.onmessage = (e) => resolve(e.data);
      navigator.serviceWorker.controller.postMessage(x);
      setTimeout(() => resolve('timeout'), 5000);
    }), u);
    const passOn = (u) => page.evaluate((x) => fetch(x, { mode: 'no-cors' }).then(() => 'sent', (e) => `failed: ${e.message}`), u);
    // control, VPN up: both reach the server
    expect(await ask(to('own-up'))).toMatch(/^sent/);
    expect(await passOn(to('passed-up'))).toBe('sent');
    await expect.poll(() => hits.length).toBe(2);
    await exit(alibi.worker, HOME); // the VPN drops
    await recheck(alibi);
    await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(true);
    expect(await ask(to('own-down'))).toMatch(/^failed/);
    expect(await passOn(to('passed-down'))).toMatch(/^failed/);
    await new Promise((r) => { setTimeout(r, 500); });
    expect(hits.filter((h) => /down/.test(h))).toEqual([]);
  } finally {
    server.close();
  }
});

test('a rebuild between the check of the block and the update can\'t take the block away again', async ({ alibi }) => {
  await onVpn(alibi);
  await rig(alibi.worker, 'ok');
  await alibi.worker.evaluate(() => {
    const dnr = chrome.declarativeNetRequest;
    const real = dnr.getSessionRules.bind(dnr);
    let once = true;
    dnr.getSessionRules = async () => {
      const fromUpdate = /updateWhenSafe/.test(new Error().stack);
      const rules = await real();
      if (fromUpdate && once) { once = false; await globalThis.alibi.rebuild('test: the VPN is confirmed'); }
      return rules;
    };
  });
  await update(alibi.worker);
  await expect.poll(async () => (await snap(alibi.worker)).reloads).toBe(1);
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads[0].rules)).toEqual([3004, 3001]);
});

// ---- an older answer must never lift a newer block ----
const ruleIds = (worker) => worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules().then((l) => l.map((r) => r.id)));
const proxyOff = (worker) => worker.evaluate(() => chrome.proxy.settings.set({ value: { mode: 'direct' }, scope: 'regular' }));
const proxyBack = (worker) => worker.evaluate(() => chrome.proxy.settings.clear({ scope: 'regular' }));

test('a rebuild that still believes in the VPN can\'t lift the block of a proxy change', async ({ alibi }) => {
  await onVpn(alibi);
  await alibi.worker.evaluate(() => { // the proxy change is slow to be looked at
    const s = chrome.storage.session;
    const real = s.get.bind(s);
    s.get = (k) => (Array.isArray(k) && k.includes('proxyKey') ? new Promise((r) => { setTimeout(r, 2000); }).then(() => real(k)) : real(k));
  });
  try {
    await proxyOff(alibi.worker);
    await expect.poll(() => ruleIds(alibi.worker), { intervals: [25] }).toEqual([3004, 3001]);
    await alibi.worker.evaluate(() => globalThis.alibi.rebuild('test: from before the change'));
    expect(await ruleIds(alibi.worker)).toEqual([3004, 3001]);
    await expect.poll(() => ruleIds(alibi.worker), { timeout: 15_000 }).toEqual([3003]); // confirmed again: lifted as usual
  } finally { await proxyBack(alibi.worker); }
});

test('a proxy change is noted in one go with the doubt about the old exit: stopped in between, nothing would check again', async ({ alibi }) => {
  await onVpn(alibi);
  await alibi.worker.evaluate(() => {
    const s = chrome.storage.session;
    const real = s.set.bind(s);
    globalThis.noted = [];
    s.set = (o) => { if (o.proxyKey) globalThis.noted.push(o); return real(o); };
  });
  try {
    await proxyOff(alibi.worker);
    await expect.poll(() => alibi.worker.evaluate(() => globalThis.noted.length)).toBeGreaterThan(0);
    expect((await alibi.worker.evaluate(() => globalThis.noted))[0].exitConfirmed).toBe(false);
  } finally { await proxyBack(alibi.worker); }
});

test('an exit check that was saving its answer when the proxy changed doesn\'t confirm the VPN', async ({ alibi }) => {
  await onVpn(alibi);
  await alibi.worker.evaluate(() => {
    const l = chrome.storage.local;
    const real = l.set.bind(l);
    globalThis.saving = false;
    l.set = (o) => {
      if (!o.geo || globalThis.saving) return real(o);
      globalThis.saving = true;
      return new Promise((r) => { setTimeout(r, 1000); }).then(() => real(o));
    };
    globalThis.alibi.refreshGeo();
  });
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.saving)).toBe(true);
  await exit(alibi.worker, HOME);
  try {
    await proxyOff(alibi.worker);
    await expect.poll(() => ruleIds(alibi.worker), { intervals: [25] }).toEqual([3004, 3001]);
    const lifted = await alibi.worker.evaluate(async () => {
      for (const end = Date.now() + 2500; Date.now() < end;) {
        if (!(await chrome.declarativeNetRequest.getSessionRules()).some((r) => r.id === 3001)) return true;
        await new Promise((r) => { setTimeout(r, 5); });
      }
      return false;
    });
    expect(lifted).toBe(false);
  } finally { await proxyBack(alibi.worker); }
});

test('the network changing again during a check: the check is repeated, its old answer doesn\'t count', async ({ alibi }) => {
  await onVpn(alibi);
  await alibi.worker.evaluate(([vpn, home]) => {
    let four = vpn;
    const real = globalThis.realFetch;
    globalThis.fetch = async (url, o) => {
      if (!/cdn-cgi\/trace|ipify/.test(url)) return real(url, o);
      if (!String(url).includes('[')) return new Response(`ip=${four.ip}\nloc=${four.loc}\n`);
      if (!globalThis.again) { // the VPN has answered; now it drops, while the IPv6 half is still out
        globalThis.again = true;
        four = home;
        globalThis.alibi.doubtNow('net::ERR_NETWORK_CHANGED');
        await new Promise((r) => { setTimeout(r, 300); });
      }
      throw new TypeError('Failed to fetch');
    };
    globalThis.alibi.doubtNow('net::ERR_NETWORK_CHANGED');
  }, [VPN, HOME]);
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.again)).toBe(true);
  await expect.poll(async () => { const s = await alibi.state(); return [s.geo.ip, s.status.connection.state, s.status.connection.block]; }, { timeout: 6000 }).toEqual([HOME.ip, 'home', true]);
});

test('popup: no green "Protected" while the VPN isn\'t confirmed, also when nothing is blocked', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi, { onDrop: 'alert' });
  const popup = await context.newPage();
  const hero = async () => {
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#hero-title')).not.toHaveText('Starting');
    return popup.evaluate(() => [document.querySelector('#hero-title').textContent, document.querySelector('#hero').classList.contains('ok')]);
  };
  expect(await hero()).toEqual(['Protected', true]);
  await exit(alibi.worker, null);
  await recheck(alibi);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'stale', block: false });
  expect(await hero()).toEqual(['VPN not confirmed', false]);
  await exit(alibi.worker, HOTEL);
  await alibi.set({ home: { ip: '', ip2: '', countryCode: '' }, vpn: { seen: false } });
  await recheck(alibi);
  expect((await alibi.state()).status.connection.state).toBe('unguarded');
  expect(await hero()).toEqual(['No VPN recognised', false]);
});

test('popup: timezone and location are only green while the VPN is confirmed', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi, { onDrop: 'alert' });
  const popup = await context.newPage();
  const facts = async () => {
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#hero-title')).not.toHaveText(/Starting|…/);
    return popup.evaluate(() => {
      const tone = (id) => ['ok', 'warn'].find((c) => document.querySelector(id).classList.contains(c)) || 'none';
      return { tz: tone('#fact-tz'), tzText: document.querySelector('#fact-tz').textContent, geo: tone('#fact-geo'), geoText: document.querySelector('#fact-geo').textContent };
    });
  };
  expect(await facts()).toMatchObject({ tz: 'ok', geo: 'ok', geoText: 'Near your VPN' });

  await exit(alibi.worker, null);
  await recheck(alibi);
  expect((await alibi.state()).status.connection.state).toBe('stale');
  expect(await facts()).toMatchObject({ tz: 'warn', geo: 'warn', geoText: 'Near your last VPN' });

  await exit(alibi.worker, HOME);
  await recheck(alibi);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'home', dropped: true, spoof: true });
  const dropped = await facts();
  expect(dropped).toMatchObject({ geo: 'warn', geoText: 'Near your home' });
  expect(dropped.tz).not.toBe('ok');
  expect(dropped.tzText).not.toMatch(/Matches/);

  await alibi.set({ connection: { onDrop: 'pause' } }); // Alibi is off then: sites get the real values
  expect((await alibi.state()).status.connection).toMatchObject({ dropped: true, spoof: false });
  expect(await facts()).toMatchObject({ tz: 'none', tzText: expect.stringContaining('(real)'), geo: 'none', geoText: 'Real' });

  await exit(alibi.worker, VPN);
  await recheck(alibi);
  expect(await facts()).toMatchObject({ tz: 'ok', geo: 'ok', geoText: 'Near your VPN' });

  // blocked, pages keep the VPN's place until it is back
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  await alibi.set({ connection: { onDrop: 'block' } });
  await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(true);
  expect(await facts()).toMatchObject({ geo: 'warn', geoText: 'Near your last VPN' });
});

/**
 * A rebuild has read the last exit; then a new answer is saved; then the rebuild reads whether the
 * exit is confirmed. Returns whether the block was lifted at any moment (every rule change is seen).
 */
const answerDuringRebuild = async (alibi) => {
  await alibi.worker.evaluate(async () => {
    const s = chrome.storage.session;
    const d = chrome.declarativeNetRequest;
    const [get, update] = [s.get.bind(s), d.updateSessionRules.bind(d)];
    globalThis.lifted = 0;
    globalThis.liftedAtAll = 0; // on a busy computer a check of Alibi's own can confirm the VPN before the rest here begins
    d.updateSessionRules = (o) => { if ((o.addRules || []).some((r) => r.id === 3003)) { globalThis.lifted++; globalThis.liftedAtAll++; } return update(o); };
    await s.set({ exitConfirmed: false });
    await globalThis.alibi.rebuild('test: being checked');
    globalThis.lifted = 0;
    let held;
    const reading = new Promise((r) => { held = r; });
    let go;
    s.get = (k) => {
      if (!Array.isArray(k) || !k.includes('exitConfirmed')) return get(k);
      s.get = get; // only this one waits
      held();
      return new Promise((r) => { go = r; }).then(() => get(k));
    };
    const old = globalThis.alibi.rebuild('test: has read the exit from before');
    await reading;
    const answer = globalThis.alibi.refreshGeo();
    while (!(await get('exitConfirmed')).exitConfirmed) await new Promise((r) => { setTimeout(r, 5); });
    await new Promise((r) => { setTimeout(r, 100); });
    go();
    await Promise.all([old, answer]);
  });
  return alibi.worker.evaluate(() => globalThis.lifted);
};

test('a rebuild that read the exit before a new answer came in can\'t take the new answer as proof of the old exit', async ({ alibi }) => {
  await onVpn(alibi);
  await exit(alibi.worker, HOME);
  expect(await answerDuringRebuild(alibi)).toBe(0); // at home: never lifted, not for a moment
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'home', dropped: true, block: true });
  expect(await ruleIds(alibi.worker)).toEqual([3004, 3001]);
});

for (const [what, four, six] of [['the same exit', VPN, null], ['another exit', VPN2, null], ['the same exit, now with IPv6', VPN, { ip: '2a03:b0c0::7', loc: 'BG' }]]) {
  test(`a confirmation that comes in during a rebuild still lifts the block afterwards (${what})`, async ({ alibi }) => {
    await onVpn(alibi);
    await exit(alibi.worker, four, six);
    await answerDuringRebuild(alibi);
    expect(await alibi.worker.evaluate(() => globalThis.liftedAtAll)).toBeGreaterThan(0);
    expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
    expect(await ruleIds(alibi.worker)).toEqual([3003]);
  });
}

/**
 * Stop Alibi's background like the browser does. `soon`: was it running again within 300 ms? `line`: did
 * an open page start it? This test browser also wakes it by itself after 0.5 to 1.7 s, so the state
 * after a while says nothing.
 */
async function stopAndWatch(context, ext) {
  const cdp = await context.newCDPSession(ext);
  let status;
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => { for (const v of versions) if (v.scriptURL.startsWith('chrome-extension://')) status = v.runningStatus; });
  await cdp.send('ServiceWorker.enable');
  const t = await ext.evaluate(() => Date.now());
  await cdp.send('ServiceWorker.stopAllWorkers');
  await expect.poll(() => status).toMatch(/stopp|start/);
  await new Promise((r) => { setTimeout(r, 300); });
  // Asked to start again within that time. How long the browser then takes to start it depends on how busy the computer is.
  let soon = status === 'starting' || status === 'running';
  // It has to come up by itself, before anything here wakes it.
  for (let i = 0; soon && status !== 'running' && i < 100; i++) await new Promise((done) => { setTimeout(done, 50); });
  soon = soon && status === 'running';
  await cdp.detach();
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' }));
  await new Promise((r) => { setTimeout(r, 1200); }); // a page that tries again later would show up too
  const after = await ext.evaluate((x) => chrome.storage.session.get('timeline').then((r) => (r.timeline || []).filter(([at]) => at >= x).map(([, w]) => w)), t);
  return { soon, line: after.includes('an open page holds a line'), guards: after.includes('guarding again after starting') };
}

test('the browser stops the background while it guards: an open page starts it again at once', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  await load(context);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  await new Promise((r) => { setTimeout(r, 1200); });
  for (let i = 0; i < 3; i++) expect(await stopAndWatch(context, ext)).toEqual({ soon: true, line: true, guards: true }); // every time
});

test('a page opened before guarding was turned on wakes the background too; with nothing to guard, none does', async ({ alibi, context, extensionId }) => {
  await alibi.set({ vpn: { type: 'none' } });
  await load(context);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  expect(await stopAndWatch(context, ext)).toMatchObject({ line: false, guards: false }); // it can still start for an event of the browser's
  await ext.evaluate((h) => chrome.runtime.sendMessage({ type: 'saveSettings', patch: { home: { ip: h, countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } } }), HOME.ip);
  await expect.poll(() => ext.evaluate(() => chrome.storage.session.get('guarded').then((r) => r.guarded))).toBe(true);
  await new Promise((r) => { setTimeout(r, 1200); });
  expect(await stopAndWatch(context, ext)).toEqual({ soon: true, line: true, guards: true });
});

test('a page that comes back from the back/forward cache wakes the background too', async () => {
  // the browser cuts the line of a cached page without telling the page (and of a frozen one, but
  // Playwright's pages never freeze: that was checked with the browser alone)
  const web = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!DOCTYPE html><title>x</title>'); });
  await new Promise((r) => { web.listen(0, '127.0.0.1', r); });
  const at = `http://localhost:${web.address().port}`; // the usual test server forbids caching
  const profile = mkdtempSync(path.join(tmpdir(), 'alibi-'));
  let context;
  try {
    context = await launch(profile, [], ['--disable-back-forward-cache']);
    const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extensionId = sw.url().split('/')[2];
    await enableUserScripts(context, extensionId);
    const ext = await context.newPage();
    await ext.goto(`chrome-extension://${extensionId}/backup.html`);
    await exit(sw, VPN);
    await ext.evaluate((h) => chrome.runtime.sendMessage({ type: 'saveSettings', patch: { home: { ip: h, countryCode: 'NZ' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } } }), HOME.ip);
    await expect.poll(() => ext.evaluate(() => chrome.storage.session.get('guarded').then((r) => r.guarded))).toBe(true);
    await sw.evaluate(() => globalThis.alibi.handle({ type: 'refreshGeo' }));
    const page = await context.newPage();
    await expect.poll(() => page.goto(`${at}/one`).then(() => true, () => false), { timeout: 20_000 }).toBe(true);
    await page.evaluate(() => { window.before = true; });
    await page.goto(`${at}/two`);
    await page.evaluate(() => history.back()).catch(() => {});
    await expect.poll(() => page.evaluate(() => [location.pathname, window.before]).catch(() => null)).toEqual(['/one', true]); // the same page, from the cache
    await new Promise((r) => { setTimeout(r, 1200); });
    expect(await stopAndWatch(context, ext)).toEqual({ soon: true, line: true, guards: true });
  } finally {
    await context?.close();
    web.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a page can\'t start the background by faking its return from the cache or from being frozen', async ({ alibi, context, extensionId }) => {
  await alibi.set({ vpn: { type: 'none' } });
  const { page } = await load(context);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  expect(await stopAndWatch(context, ext)).toMatchObject({ line: false });
  const t = await ext.evaluate(() => Date.now());
  await page.evaluate(() => { dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); document.dispatchEvent(new Event('resume')); });
  await new Promise((r) => { setTimeout(r, 1500); });
  expect(await ext.evaluate((x) => chrome.storage.session.get('timeline').then((r) => (r.timeline || []).filter(([a, w]) => a >= x && w === 'an open page holds a line')), t)).toEqual([]);
});

test('the browser ignores the restart for an update: it isn\'t forgotten, the popup says so, and it is tried again', async ({ alibi }) => {
  test.setTimeout(60_000);
  await onVpn(alibi);
  await rig(alibi.worker, null);
  await unrig(alibi.worker);
  await update(alibi.worker);
  await expect.poll(async () => (await snap(alibi.worker)).reloads).toBe(1);
  await expect.poll(async () => (await snap(alibi.worker)).errors.join(' '), { timeout: 20_000 }).toContain('the browser did not restart Alibi');
  let s = await snap(alibi.worker);
  expect(s.reloads).toBe(1);
  expect(s.session).toEqual([3003]); // sites aren't left blocked for an update that didn't happen
  expect(s.alarm).toBeTruthy();
  await later(alibi.worker, 1.1);
  await alibi.worker.evaluate(() => globalThis.alibi.rebuild('update: time to try again'));
  await expect.poll(async () => (await snap(alibi.worker)).reloads).toBe(2);
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads[1].rules)).toEqual([3004, 3001]);
  s = await snap(alibi.worker);
  expect(s.update.attempts).toBe(2);
});

/** A server that counts what arrives on each of its WebSockets, and one endless download. */
async function listener() {
  const got = {};
  const web = http.createServer((q, r) => {
    if (!q.url.startsWith('/endless')) return r.writeHead(200, { 'content-type': 'text/html' }).end('<title>x</title>');
    r.writeHead(200);
    // Much at a time: with any extension that watches requests, Chrome sometimes reads on for 5 seconds after a download was stopped, if little comes.
    const more = setInterval(() => { r.write('x'.repeat(q.url.includes('slowly') ? 100 : 4000)); got[q.url] = (got[q.url] || 0) + 1; }, 50);
    r.on('close', () => clearInterval(more));
  });
  web.on('upgrade', (q, s) => {
    s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`);
    got[q.url] = 0;
    s.on('data', () => { got[q.url]++; });
    s.on('error', () => {});
  });
  await new Promise((r) => { web.listen(0, '127.0.0.1', r); });
  const during = async (ms) => { const was = { ...got }; await new Promise((r) => { setTimeout(r, ms); }); return Object.fromEntries(Object.keys(got).map((k) => [k, got[k] - (was[k] || 0)])); };
  return { port: web.address().port, got, during, close: () => { web.closeAllConnections(); web.close(); } };
}
const SENDS = {
  socket: '(u) => { const s = new WebSocket(u); s.onopen = () => setInterval(() => s.readyState === 1 && s.send("x"), 100); self.kept = s; }',
  stream: 'async (u) => { const s = new WebSocketStream(u); self.kept = s; const w = (await s.opened).writable.getWriter(); for (;;) { await w.write("x"); await new Promise((r) => setTimeout(r, 100)); } }',
};

test('VPN drop: a WebSocketStream is closed too, and downloads into a cache or in an empty window stop', async ({ alibi, context }) => {
  await onVpn(alibi);
  const s = await listener();
  try {
    const page = await context.newPage();
    await page.goto(`http://localhost:${s.port}/`);
    const streams = await page.evaluate(() => 'WebSocketStream' in window);
    const at = (name) => `ws://localhost:${s.port}/${name}`;
    await page.evaluate(([f, u]) => { eval(f)(u); }, [SENDS.socket, at('socket')]);
    if (streams) {
      await page.evaluate(([f, u]) => { eval(f)(u); }, [SENDS.stream, at('stream')]);
      await page.evaluate(([f, u]) => { window.w1 = new Worker(URL.createObjectURL(new Blob([`(${f})(${JSON.stringify(u)}).catch(() => {})`]))); }, [SENDS.stream, at('stream-in-worker')]);
    }
    await page.evaluate((b) => { window.w2 = new Worker(URL.createObjectURL(new Blob([`caches.open('x').then((c) => c.add('${b}/endless')).catch(() => {})`]))); }, `http://localhost:${s.port}`);
    // the browser tells extensions no address for such a window
    await page.evaluate((u) => { window.open('about:blank').fetch(u); const w = window.open('about:blank'); w.fetch(u); w.opener = null; window.open('about:blank').fetch(u + '-slowly'); }, `http://localhost:${s.port}/endless-in-a-window`);
    await expect.poll(() => Object.keys(s.got).length).toBe(streams ? 6 : 4);
    expect(Object.values(await s.during(1000)).every((n) => n > 2)).toBe(true); // the test itself works
    await exit(alibi.worker, HOME);
    await recheck(alibi);
    await s.during(500);
    expect(Object.entries(await s.during(1500)).filter(([u, n]) => n && !u.endsWith('slowly'))).toEqual([]);
    await expect.poll(async () => (await s.during(500))['/endless-in-a-window-slowly'], { timeout: 6000 }).toBe(0);
  } finally {
    s.close();
  }
});

test('VPN drop, and the browser refuses the block at first: what a page opens until it is in is closed too', async ({ alibi, context }) => {
  await onVpn(alibi);
  const s = await listener();
  try {
    const page = await context.newPage();
    await page.goto(`http://localhost:${s.port}/`);
    await page.evaluate((u) => { // a page that connects again by itself
      let n = 0;
      let w = null;
      setInterval(() => {
        if (w && w.readyState === 1) w.send('x');
        else if (!w || w.readyState > 1) w = new WebSocket(`${u}/socket${++n}`); // closing is enough: this server doesn't answer that
      }, 100);
    }, `ws://localhost:${s.port}`);
    await expect.poll(async () => (await s.during(500))['/socket1']).toBeGreaterThan(2);
    await alibi.worker.evaluate(() => {
      const d = chrome.declarativeNetRequest;
      globalThis.realSession = d.updateSessionRules.bind(d);
      d.updateSessionRules = async () => { throw new Error('refused'); };
    });
    await exit(alibi.worker, HOME);
    await recheck(alibi);
    await expect.poll(async () => Object.values(await s.during(500)).some((n) => n > 2)).toBe(true); // it did connect again
    await alibi.worker.evaluate(() => { chrome.declarativeNetRequest.updateSessionRules = globalThis.realSession; });
    await recheck(alibi);
    await s.during(500);
    expect(Object.entries(await s.during(1500)).filter(([, n]) => n)).toEqual([]);
  } finally {
    s.close();
  }
});

test('the browser stops the background in the middle of a drop: the open connections are closed all the same', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const s = await listener();
  try {
    const page = await context.newPage();
    await page.goto(`http://localhost:${s.port}/`);
    await page.evaluate(([f, u]) => { eval(f)(u); }, [SENDS.socket, `ws://localhost:${s.port}/socket`]);
    const ext = await context.newPage();
    await ext.goto(`chrome-extension://${extensionId}/backup.html`);
    await expect.poll(async () => (await s.during(500))['/socket']).toBeGreaterThan(2);
    await exit(alibi.worker, HOME);
    // it gets no further than to asking for the open tabs
    await alibi.worker.evaluate(() => { chrome.tabs.query = () => new Promise(() => {}); globalThis.alibi.refreshGeo({ force: true }).catch(() => {}); });
    await expect.poll(() => ext.evaluate(() => chrome.storage.local.get('status').then((r) => r.status.connection.block))).toBe(true);
    expect((await s.during(500))['/socket']).toBeGreaterThan(2);
    const cdp = await context.newCDPSession(ext);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' }));
    await expect.poll(async () => (await s.during(500))['/socket'], { timeout: 10_000 }).toBe(0);
    await expect.poll(() => ext.evaluate(() => chrome.storage.session.get('rebuilding').then((r) => r.rebuilding))).toBe(undefined);
  } finally {
    s.close();
  }
});

test('sites wait too when Alibi\'s own pages open them; its own pages still open', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const s = await listener();
  const seen = [];
  const web = http.createServer((q, r) => { seen.push(q.url); r.writeHead(200, { 'content-type': 'text/html' }).end('<title>x</title>'); });
  await new Promise((r) => { web.listen(0, '127.0.0.1', r); });
  const at = `http://localhost:${web.address().port}`;
  try {
    const ext = await context.newPage();
    await ext.goto(`chrome-extension://${extensionId}/backup.html`);
    const early = await ext.evaluate((u) => chrome.tabs.create({ url: `${u}/before` }).then((t) => t.id), at);
    await expect.poll(() => seen.includes('/before')).toBe(true);
    await exit(alibi.worker, HOME);
    await recheck(alibi);
    seen.length = 0;
    await ext.evaluate((u) => { const a = document.createElement('a'); a.href = `${u}/link`; a.target = '_blank'; a.rel = 'noopener'; document.body.append(a); a.click(); return chrome.tabs.create({ url: `${u}/tab` }); }, at);
    await ext.evaluate((id) => chrome.tabs.reload(id), early);
    await s.during(1500);
    expect(seen).toEqual([]);
    await ext.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(ext.locator('#hero-title')).not.toHaveText(/Starting|—/);
    expect(await alibi.worker.evaluate((u) => globalThis.realFetch(`${u}/alibi`, { mode: 'no-cors' }).then(() => 'through', () => 'blocked'), at)).toBe('through'); // the exit lookup
    await exit(alibi.worker, VPN);
    await recheck(alibi);
    await expect.poll(() => ['/link', '/tab', '/before'].every((x) => seen.includes(x)), { timeout: 10_000 }).toBe(true); // they come by themselves
  } finally {
    web.closeAllConnections();
    web.close();
    s.close();
  }
});

test('VPN drop: a window a site wrote into keeps its content when its page is gone, unless it has connections of its own', async ({ alibi, context }) => {
  await onVpn(alibi);
  const s = await listener();
  try {
    const windows = {};
    for (const name of ['closed', 'moved on', 'connected before', 'connected after']) {
      const { page } = await load(context);
      const [w] = await Promise.all([context.waitForEvent('page'), page.evaluate(([n, u]) => {
        const p = window.open('about:blank');
        p.document.write(`<h1>${n}</h1>`);
        p.document.close();
        if (n === 'connected before') p.setTimeout(`self.s = new WebSocket('${u}/before'); s.onopen = () => setInterval(() => s.send('x'), 100)`);
      }, [name, `ws://localhost:${s.port}`])]);
      windows[name] = w;
      if (name === 'connected before') await expect.poll(() => s.got['/before'] > 2).toBe(true);
      await page.waitForTimeout(300);
      if (name === 'moved on') await page.goto(`${PAGE}?next`); else await page.close();
    }
    await windows['connected after'].evaluate((u) => { self.s = new WebSocket(`${u}/after`); self.s.onopen = () => setInterval(() => self.s.send('x'), 100); }, `ws://localhost:${s.port}`);
    await expect.poll(() => s.got['/after'] > 2).toBe(true);
    await exit(alibi.worker, HOME);
    await recheck(alibi);
    await s.during(1000);
    const left = {};
    for (const [k, w] of Object.entries(windows)) left[k] = await w.evaluate(() => document.body.innerText.trim());
    expect(left).toEqual({ closed: 'closed', 'moved on': 'moved on', 'connected before': '', 'connected after': '' });
    expect(Object.values(await s.during(1000))).toEqual([0, 0]);
  } finally {
    s.close();
  }
});

test('the browser stops the background while it asks for the exit, or while it brings tabs to a new one: both are finished', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const { page } = await load(context);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  const cdp = await context.newCDPSession(ext);
  await cdp.send('ServiceWorker.enable');
  // as it is when the background stops after the exit was saved, before the tabs were told
  await ext.evaluate(async () => {
    const geo = { ...(await chrome.storage.local.get('geo')).geo, timezone: 'Europe/Amsterdam', countryCode: 'NL' };
    const exitConfirmed = JSON.stringify([geo.ip, geo.countryCode, !!geo.stale, geo.other && geo.other.ip, geo.proof, geo.other && geo.other.proof].map((x) => x ?? null));
    await chrome.storage.local.set({ geo });
    await chrome.storage.session.set({ tabsToMove: true, rebuilding: true, exitConfirmed });
  });
  await cdp.send('ServiceWorker.stopAllWorkers');
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' }));
  await expect.poll(() => page.evaluate(() => new Intl.DateTimeFormat().resolvedOptions().timeZone), { timeout: 10_000 }).toBe('Europe/Amsterdam');
  await expect.poll(() => ext.evaluate(() => chrome.storage.session.get(['tabsToMove', 'rebuilding']))).toEqual({});
  // not confirmed, and nobody asking
  await ext.evaluate(() => chrome.storage.session.set({ exitConfirmed: false }));
  await cdp.send('ServiceWorker.stopAllWorkers');
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' }));
  await expect.poll(() => ext.evaluate(() => chrome.storage.session.get('timeline').then((r) => r.timeline.slice(-8).some(([, w]) => /^exit lookup (answered|failed)/.test(w)))), { timeout: 15_000 }).toBe(true);
});

// ---------------- found in the sixth review of 2.3.1 ----------------
test('pages that waited for the VPN, and pages that stayed open, never tell the timezone of home', async ({ alibi, context }) => {
  await onVpn(alibi);
  const told = [];
  const server = createServer((q, r) => {
    const u = new URL(q.url, 'http://x');
    if (u.pathname === '/tell') told.push(u.searchParams.get('z'));
    r.writeHead(200, { 'content-type': 'text/html' });
    r.end(u.pathname === '/tell' ? '' : `<!doctype html><title>x</title><script>const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone; const seen = new Set();
      const look = () => { if (!seen.has(zone())) { seen.add(zone()); fetch('/tell?z=' + zone() + '&' + '${u.pathname}'); } }; look(); setInterval(look, 30);</script>`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const url = `http://localhost:${server.address().port}`;
  try {
    const { page: stays } = await load(context, `${url}/stays`);
    const { page: reloaded } = await load(context, `${url}/reloaded`);
    await expect.poll(() => told.length).toBe(2);
    await exit(alibi.worker, HOME);
    await recheck(alibi);
    await reloaded.reload().catch(() => {});
    expect((await load(context, `${url}/new`)).error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
    await stays.waitForTimeout(500);
    expect(await stays.evaluate(() => [...seen])).toEqual(['Europe/Sofia']); // eslint-disable-line no-undef
    told.length = 0;
    await exit(alibi.worker, VPN);
    await recheck(alibi);
    await expect.poll(() => told.length, { timeout: 15_000 }).toBe(2); // both pages that waited
    await stays.waitForTimeout(500);
    expect(told).toEqual(['Europe/Sofia', 'Europe/Sofia']);
    // sites allowed without the VPN: now the open pages do go home, like the address
    await exit(alibi.worker, HOME);
    await recheck(alibi);
    await alibi.call({ type: 'allowWithoutVpn' });
    await expect.poll(() => stays.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), { timeout: 10_000 }).toBe('Europe/Athens');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('the background stopped while it tells the pages to hold: the next time does it all, and nothing stays held', async ({ alibi, context }) => {
  await onVpn(alibi);
  await load(context);
  await alibi.worker.evaluate(() => { // what comes after the first step fails
    const query = chrome.tabs.query.bind(chrome.tabs);
    globalThis.broken = true;
    chrome.tabs.query = async (q) => { if (globalThis.broken) throw new Error('stopped'); return query(q); };
  });
  await exit(alibi.worker, HOME);
  await recheck(alibi).catch(() => {});
  await expect.poll(() => alibi.session('holding')).toBe(true);
  await alibi.worker.evaluate(() => { globalThis.broken = false; });
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(false);
  await expect.poll(() => alibi.session('holding')).toBe(false);
  expect(await alibi.worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).some((x) => x.id === 'alibi-held'))).toBe(false);
});

// ---------------- found in the seventh review of 2.3.1 ----------------
/** The next rebuild waits at its request headers (after the start, before the block is lifted) until `go` runs in the background. */
const pauseRebuild = (alibi) => alibi.worker.evaluate(() => {
  const d = chrome.declarativeNetRequest;
  const real = d.updateDynamicRules.bind(d);
  globalThis.paused = false;
  d.updateDynamicRules = async (o) => {
    if ((o.removeRuleIds || []).includes(1001) || (o.addRules || []).some((r) => r.id === 1001)) {
      d.updateDynamicRules = real;
      globalThis.paused = true;
      await new Promise((r) => { globalThis.go = r; });
    }
    return real(o);
  };
});
const paused = (alibi) => expect.poll(() => alibi.worker.evaluate(() => globalThis.paused)).toBe(true);
const go = (alibi) => alibi.worker.evaluate(() => globalThis.go());
const zoneOf = (page) => page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

test('the VPN is gone again before the block is lifted: it stays, and the page that waits reaches nobody', async ({ alibi, context }) => {
  await onVpn(alibi);
  const asked = [];
  const server = createServer((q, r) => { asked.push(q.url); r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!doctype html>x'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    await exit(alibi.worker, HOME);
    await recheck(alibi);
    expect((await load(context, `http://localhost:${server.address().port}/waits`)).error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
    await expect.poll(() => alibi.session('heldTabs')).toHaveLength(1);
    await pauseRebuild(alibi);
    await exit(alibi.worker, VPN);
    const back = recheck(alibi);
    await paused(alibi);
    await exit(alibi.worker, HOME);
    const gone = recheck(alibi);
    await expect.poll(() => alibi.worker.evaluate(() => chrome.storage.local.get('geo').then((r) => r.geo.ip))).toBe(HOME.ip);
    await go(alibi);
    await Promise.all([back, gone]);
    await new Promise((r) => { setTimeout(r, 1500); });
    expect(asked).toEqual([]);
    await exit(alibi.worker, VPN); // and it isn't forgotten
    await recheck(alibi);
    await expect.poll(() => asked.filter((u) => u === '/waits').length, { timeout: 10_000 }).toBe(1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('another server while Alibi is still busy with the last one: open tabs get the new place', async ({ alibi, context }) => {
  await onVpn(alibi);
  const { page } = await load(context);
  expect(await zoneOf(page)).toBe('Europe/Sofia');
  for (const [to, zone] of [[{ ip: '45.83.223.10', loc: 'SE' }, 'Europe/Stockholm'], [VPN, 'Europe/Sofia']]) {
    await pauseRebuild(alibi);
    const busy = alibi.call({ type: 'saveSettings', patch: { tracking: { badge: to === VPN } } });
    await paused(alibi);
    await exit(alibi.worker, to);
    const moved = recheck(alibi);
    await expect.poll(() => alibi.worker.evaluate(() => chrome.storage.local.get('geo').then((r) => r.geo.ip))).toBe(to.ip);
    await go(alibi);
    await Promise.all([busy, moved]);
    await expect.poll(() => zoneOf(page)).toBe(zone);
    await page.waitForTimeout(500);
    expect(await zoneOf(page)).toBe(zone);
  }
});

for (const auto of [false, true]) {
  test(`the exit changes and changes back while a slow tab is still being told: a page from in between is moved too (${auto ? 'auto mode' : 'blocking'})`, async ({ alibi, context }) => {
    await onVpn(alibi, { auto });
    const { page: slow } = await load(context, `${PAGE}?slow`);
    const other = auto ? HOME : { ip: '45.83.223.10', loc: 'SE' };
    const check = () => alibi.worker.evaluate(() => { globalThis.alibi.refreshGeo(); });
    const at = (ip) => expect.poll(() => alibi.worker.evaluate(() => chrome.storage.local.get('status').then((r) => r.status.reason))).toMatch(new RegExp(`-> ${ip.replaceAll('.', '\\.')}$`));
    await exit(alibi.worker, other);
    await recheck(alibi);
    await expect.poll(() => alibi.session('tabsAt')).toContain(other.ip);
    const { page: early } = await load(context, `${PAGE}?early`);
    // from here on telling the tabs takes until the test lets it go
    await alibi.worker.evaluate(() => {
      const wait = new Promise((r) => { globalThis.goOn = r; });
      const set = chrome.storage.session.set.bind(chrome.storage.session);
      chrome.storage.session.set = async (o) => {
        if (o.tabGen) { globalThis.telling = true; await wait; }
        return set(o);
      };
      globalThis.undo = () => { chrome.storage.session.set = set; };
    });
    await exit(alibi.worker, VPN);
    await check();
    await expect.poll(() => alibi.worker.evaluate(() => globalThis.telling)).toBe(true);
    await exit(alibi.worker, other);
    await check();
    await at(other.ip);
    // This page has to begin after the VPN's values are gone, and they go a moment after the status says so.
    let page;
    await expect.poll(async () => {
      if (page) await page.close();
      ({ page } = await load(context, `${PAGE}?between`));
      return zoneOf(page);
    }, { timeout: 15_000 }).not.toBe('Europe/Sofia');
    await exit(alibi.worker, VPN);
    await check();
    await at(VPN.ip);
    await alibi.worker.evaluate(() => { globalThis.undo(); globalThis.goOn(); });
    const old = (p) => alibi.worker.evaluate(async (q) => {
      const t = (await chrome.tabs.query({})).find((x) => (x.url || '').endsWith(q));
      return chrome.action.getBadgeText({ tabId: t.id });
    }, new URL(p.url()).search);
    // moved, or marked where a page can't be (it began without Alibi, in auto mode)
    for (const p of [slow, early, page]) {
      await expect.poll(async () => await zoneOf(p).catch(() => '') === 'Europe/Sofia' || await old(p) === 'OLD', { timeout: 10_000 }).toBe(true);
    }
    await expect.poll(() => alibi.session('tabsAt')).toContain(VPN.ip);
    expect(await alibi.session('tabsToMove')).toBeFalsy();
  });
}

for (const how of ['Alibi was off', 'the address passed for home']) {
  test(`a page opened while ${how}: it doesn't keep the real timezone unnoticed once Alibi covers sites there`, async ({ alibi, context }) => {
    await onVpn(alibi, { auto: true });
    const { page: before } = await load(context, `${PAGE}?before`);
    if (how === 'Alibi was off') await alibi.set({ enabled: false });
    else {
      await alibi.set({ home: { ip: VPN.ip, countryCode: 'BG' } });
      await recheck(alibi);
    }
    const { page } = await load(context, `${PAGE}?bare`);
    expect(await zoneOf(page)).not.toBe('Europe/Sofia');
    if (how === 'Alibi was off') await alibi.set({ enabled: true });
    else {
      await alibi.set({ home: { ip: HOME.ip, countryCode: 'GR' } });
      await recheck(alibi);
    }
    const look = (q) => alibi.worker.evaluate(async (x) => {
      const t = (await chrome.tabs.query({})).find((y) => (y.url || '').endsWith(x));
      return chrome.action.getBadgeText({ tabId: t.id });
    }, q);
    await expect.poll(() => look('?bare')).toBe('OLD');
    await expect.poll(() => zoneOf(before)).toBe('Europe/Sofia');
    expect(await look('?before')).not.toBe('OLD');
    await expect.poll(() => alibi.session('bareTabs')).toBeFalsy();
    await page.reload();
    expect(await zoneOf(page)).toBe('Europe/Sofia');
    await expect.poll(() => look('?bare')).not.toBe('OLD');
    // and only once: nothing is loaded again when nothing changed
    await page.evaluate(() => { window.same = true; });
    await recheck(alibi);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.same)).toBe(true);
    expect(await look('?bare')).not.toBe('OLD');
  });
}

test('Alibi off and on again: a site it is turned off for isn\'t loaded again or marked', async ({ alibi, context }) => {
  await onVpn(alibi, { onExitChange: 'reload' });
  await alibi.set({ excludedSites: ['localhost'] });
  const { page } = await load(context);
  await page.evaluate(() => { window.same = true; });
  await load(context, 'about:blank'); // the first one is in the background now
  await alibi.set({ enabled: false });
  await alibi.set({ enabled: true });
  await expect.poll(() => alibi.session('bareTabs')).toBeFalsy();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.same)).toBe(true);
});

test('the browser stops the background before a page from while Alibi was off is marked: it is marked all the same', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  await alibi.set({ enabled: false });
  await load(context, `${PAGE}?bare`);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  const cdp = await context.newCDPSession(ext);
  await cdp.send('ServiceWorker.enable');
  await alibi.worker.evaluate(() => { chrome.tabs.query = () => new Promise(() => {}); }); // it gets no further than this
  await ext.evaluate(() => { chrome.runtime.sendMessage({ type: 'saveSettings', patch: { enabled: true } }).catch(() => {}); });
  await expect.poll(() => ext.evaluate(() => chrome.storage.local.get('status').then((r) => r.status.mode))).toBe('userScripts');
  await expect.poll(() => ext.evaluate(() => chrome.storage.session.get(['rebuilding', 'bareTabs']))).toEqual({ bareTabs: true });
  await cdp.send('ServiceWorker.stopAllWorkers');
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' }));
  await expect.poll(() => ext.evaluate(async () => {
    const t = (await chrome.tabs.query({})).find((x) => (x.url || '').endsWith('?bare'));
    return chrome.action.getBadgeText({ tabId: t.id });
  }), { timeout: 10_000 }).toBe('OLD');
});

test('the VPN is gone again just before a rebuild lifts the block, and that rebuild takes long: it stays in', async ({ alibi, context }) => {
  await onVpn(alibi);
  const { page } = await load(context);
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  await pauseRebuild(alibi);
  await exit(alibi.worker, VPN);
  const back = recheck(alibi);
  await paused(alibi);
  // it has looked for the last time and is about to lift when the network changes
  await alibi.worker.evaluate(() => {
    const d = chrome.declarativeNetRequest;
    const update = d.updateSessionRules.bind(d);
    globalThis.lifts = 0;
    d.updateSessionRules = (o) => { if ((o.addRules || []).some((r) => r.id === 3003)) globalThis.lifts++; return update(o); };
    const rules = d.getSessionRules.bind(d);
    d.getSessionRules = async () => {
      const r = await rules();
      if (globalThis.gone || !globalThis.paused) return r;
      globalThis.gone = true;
      globalThis.exit = { four: null, six: null, wait: 1500 };
      globalThis.alibi.doubtNow('test');
      await new Promise((done) => { setTimeout(done, 300); });
      return r;
    };
  });
  await go(alibi);
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.gone)).toBe(true);
  await page.waitForTimeout(1000);
  expect(await alibi.worker.evaluate(() => globalThis.lifts)).toBe(0);
  expect(await reach(page)).toBe('blocked');
  await back;
});

test('at home in auto mode, a check that fails for a moment loads no page again', async ({ alibi, context }) => {
  await onVpn(alibi, { auto: true, onExitChange: 'reload' });
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  const { page } = await load(context);
  await load(context, 'about:blank'); // the first one is in the background now: that kind is loaded again when something changed
  await expect.poll(() => alibi.session('tabsAt')).toContain(HOME.ip);
  await page.evaluate(() => { window.same = true; });
  await exit(alibi.worker, null);
  await recheck(alibi);
  expect((await alibi.state()).status.connection.state).toBe('stale');
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  await page.waitForTimeout(700);
  expect(await page.evaluate(() => window.same)).toBe(true);
});

test('the first answer says home: sites are blocked at once, not when the other kind of address has answered', async ({ alibi, context }) => {
  await onVpn(alibi);
  const { page } = await load(context);
  await page.evaluate(() => { window.pc = new RTCPeerConnection(); });
  await exit(alibi.worker, HOME);
  await alibi.worker.evaluate(() => {
    const f = globalThis.fetch;
    globalThis.fetch = (u, o) => (String(u).includes('[') ? new Promise((_, no) => { // packets that vanish
      const end = () => no(new TypeError('Failed to fetch'));
      (globalThis.sixth ||= []).push(end);
      if (o && o.signal) o.signal.addEventListener('abort', end); // Alibi gives up by itself in the end
    }) : f(u, o));
    globalThis.checking = globalThis.alibi.refreshGeo();
  });
  await expect.poll(() => reach(page), { timeout: 2000 }).toBe('blocked');
  await expect.poll(() => page.evaluate(() => window.pc.signalingState), { timeout: 2000 }).toBe('closed');
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'home', block: true });
  await alibi.worker.evaluate(async () => { for (const end of globalThis.sixth) end(); await globalThis.checking; });
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'home', block: true });
});

test('an older answer that says home comes in after a newer one that says VPN: sites wait until Alibi has looked again', async ({ alibi, context }) => {
  await onVpn(alibi);
  const { page } = await load(context);
  await alibi.worker.evaluate((home) => {
    const f = globalThis.fetch;
    let first = true;
    globalThis.fetch = async (u, o) => {
      if (/cdn-cgi/.test(u) && !String(u).includes('[') && first) {
        first = false;
        await new Promise((r) => { globalThis.answer = r; });
        return new Response(`ip=${home.ip}\nloc=${home.loc}\n`);
      }
      return f(u, o);
    };
    globalThis.older = globalThis.alibi.refreshGeo();
  }, HOME);
  await expect.poll(() => alibi.worker.evaluate(() => typeof globalThis.answer)).toBe('function');
  await alibi.worker.evaluate(() => globalThis.alibi.refreshGeo()); // asked later, answered first: VPN
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
  await exit(alibi.worker, HOME); // and by now it's gone
  await alibi.worker.evaluate(async () => { globalThis.answer(); await globalThis.older; });
  await expect.poll(() => reach(page), { timeout: 2000 }).toBe('blocked');
  await expect.poll(async () => (await alibi.state()).status.connection).toMatchObject({ state: 'home', block: true });
});

test('VPN drop: a tab too busy to answer doesn\'t hold up the others: a page Alibi can\'t tell is taken away as soon as without it', async ({ alibi, context }) => {
  await onVpn(alibi);
  const { page: busy } = await load(context, `${PAGE}?busy`);
  const { page } = await load(context, `${PAGE}?deaf`);
  await page.evaluate(() => { window.w = new Worker('data:text/javascript,setInterval(() => {}, 1e3)'); }); // can't be told anything: the page has to go
  await busy.evaluate(() => { setTimeout(() => { for (const end = Date.now() + 12_000; Date.now() < end;); }, 50); });
  await page.waitForTimeout(200);
  await exit(alibi.worker, HOME);
  const done = recheck(alibi);
  const tellTime = await alibi.worker.evaluate(async () => {
    const at = (w) => chrome.storage.session.get('timeline').then(({ timeline = [] }) => (timeline.findLast(([, x]) => x === w) || [0])[0]);
    for (const end = Date.now() + 10_000; Date.now() < end;) {
      const [from, to] = [await at('closing connections'), await at('page Alibi couldn\'t tell reloaded')];
      if (from && to >= from) return to - from;
      await new Promise((r) => { setTimeout(r, 30); });
    }
    return null;
  });
  expect(tellTime).toBeLessThan(1500); // it was over 3 seconds: twice the time the busy one gets
  await done;
});

test('the VPN drops while Alibi is stuck in the middle of something else: sites are blocked all the same', async ({ alibi, context }) => {
  await onVpn(alibi);
  const { page } = await load(context);
  await pauseRebuild(alibi);
  const stuck = alibi.call({ type: 'saveSettings', patch: { tracking: { badge: false } } });
  await paused(alibi);
  await exit(alibi.worker, HOME);
  const gone = recheck(alibi);
  await expect.poll(() => reach(page), { timeout: 2000 }).toBe('blocked');
  // and the VPN is back before that is over: nothing stays blocked
  await exit(alibi.worker, VPN);
  const back = alibi.worker.evaluate(async () => { await globalThis.alibi.refreshGeo(); });
  await expect.poll(() => alibi.worker.evaluate(() => chrome.storage.local.get('geo').then((r) => r.geo.ip))).toBe(VPN.ip);
  expect(await reach(page)).toBe('blocked'); // not before everything fits
  await go(alibi);
  await Promise.all([stuck, gone, back]);
  await expect.poll(() => reach(page)).toBe('through');
  expect(await alibi.worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules().then((all) => all.map((r) => r.id)))).toEqual([3003]);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
});

test('after Allow, Alibi still looks whether the VPN is back', async ({ alibi, context }) => {
  await onVpn(alibi);
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  await alibi.call({ type: 'allowWithoutVpn' });
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'home', block: false });
  const { page } = await load(context);
  expect(await zoneOf(page)).not.toBe('Europe/Sofia');
  await exit(alibi.worker, VPN);
  // the timer's next round, a minute after the last answer
  await alibi.worker.evaluate(async () => {
    const { geo } = await chrome.storage.local.get('geo');
    const { exitConfirmed } = await chrome.storage.session.get('exitConfirmed');
    await chrome.storage.local.set({ geo: { ...geo, checkedAt: Date.now() - 61_000 } });
    await chrome.storage.session.set({ exitConfirmed });
  });
  await expect.poll(async () => (await alibi.state()).status.connection, { timeout: 20_000 }).toMatchObject({ state: 'vpn', block: false });
  // The page is brought to the VPN's timezone. Where it began without a made-up one (the computer's own is the same as at home), it can't be: it says so.
  const badgeOf = () => alibi.worker.evaluate(async () => {
    const t = (await chrome.tabs.query({})).find((x) => (x.url || '').includes('page.html'));
    return chrome.action.getBadgeText({ tabId: t.id });
  });
  await expect.poll(async () => `${await zoneOf(page) === 'Europe/Sofia' ? 'moved' : 'left behind'}, ${await badgeOf()}`).toMatch(/^(moved, BG|left behind, OLD)$/);
});

test('Allow ends when the VPN is confirmed again, also on the same server: the next drop is blocked before anything is looked up', async ({ alibi, context }) => {
  await onVpn(alibi);
  await exit(alibi.worker, null);
  await recheck(alibi);
  await alibi.call({ type: 'allowWithoutVpn' });
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'stale', block: false });
  expect((await load(context)).error).toBe(null);
  await recheck(alibi); // still no answer: Allow holds
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'stale', block: false });
  const drops = async () => {
    await exit(alibi.worker, VPN);
    await recheck(alibi);
    expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
    await exit(alibi.worker, null);
    await alibi.worker.evaluate(() => globalThis.alibi.doubtNow('net::ERR_NETWORK_CHANGED'));
    await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(true);
    expect((await load(context)).error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
  };
  await drops();
  // pressed in a popup that didn't know yet
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  await alibi.call({ type: 'allowWithoutVpn' });
  await drops();
});

test('a check that began before the home connection was saved doesn\'t take back what saving it allowed', async ({ alibi, context }) => {
  // at home on an address in a server network, like at GitHub: until it's saved as home, that passes for a VPN
  await exit(alibi.worker, VPN);
  await alibi.worker.evaluate(() => {
    const answer = globalThis.fetch;
    let first = true;
    const open = new Promise((r) => { globalThis.letGo = r; });
    globalThis.fetch = async (url, o) => {
      if (first && /cdn-cgi\/trace/.test(url) && !String(url).includes('[')) { first = false; globalThis.held = true; await open; globalThis.held = false; }
      return answer(url, o);
    };
  });
  await alibi.set({ vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } });
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.held)).toBe(true);
  await alibi.call({ type: 'saveHome' });
  const now = async () => [await alibi.session('dropOverride'), (await alibi.state()).status.connection];
  expect(await now()).toMatchObject([true, { state: 'home', block: false }]);
  await alibi.worker.evaluate(() => globalThis.letGo());
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.held)).toBe(false);
  await new Promise((r) => { setTimeout(r, 2500); });
  expect(await now()).toMatchObject([true, { state: 'home', block: false }]);
  expect((await load(context)).error).toBe(null);
  // the block itself is untouched: without Allow it's there
  await alibi.worker.evaluate(async () => { await chrome.storage.session.remove('dropOverride'); await globalThis.alibi.rebuild('drop'); });
  expect((await load(context)).error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
});

test('resetting while sites are blocked: says that they open, and does nothing until that is wanted', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  const s = await listener();
  try {
    const { error } = await load(context, `http://localhost:${s.port}/`);
    expect(error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
    const before = (await alibi.state()).settings;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/backup.html`);
    await page.click('#reset');
    await expect(page.locator('#reset-list li').first()).toHaveText(/^Sites are blocked right now\. They open at once/);
    await page.click('#reset-no');
    await expect(page.locator('#reset-ask')).toBeHidden();
    for (const accept of [undefined, true, []]) expect((await alibi.call({ type: 'resetSettings', accept })).ask).toBe(true);
    expect((await alibi.state()).settings).toEqual(before);
    expect((await load(context)).error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
    await page.click('#reset');
    await page.click('#reset-yes');
    await expect(page.locator('#msg')).toContainText('Settings reset');
    expect((await alibi.state()).settings.vpn.type).toBe('none');
    expect((await alibi.state()).settings.masterSeed).toBe(before.masterSeed);
  } finally { s.close(); }
});

test('the browser stops the background before a blocked page is written down: it still loads once the VPN is back', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  const cdp = await context.newCDPSession(ext);
  await cdp.send('ServiceWorker.enable');
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  const { page, error } = await load(context, `${PAGE}?forgotten`);
  expect(error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
  await expect.poll(() => alibi.session('heldTabs')).toHaveLength(1);
  await alibi.worker.evaluate(() => chrome.storage.session.remove('heldTabs')); // as if it had been stopped before that
  await cdp.send('ServiceWorker.stopAllWorkers');
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' }));
  await expect.poll(() => ext.evaluate(() => chrome.storage.session.get('heldTabs').then((r) => (r.heldTabs || []).length))).toBe(1);
  await expect.poll(() => context.serviceWorkers().length).toBeGreaterThan(0);
  const worker = context.serviceWorkers().at(-1);
  await exit(worker, VPN);
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'refreshGeo' }));
  await expect.poll(() => page.evaluate(() => location.search).catch(() => ''), { timeout: 10_000 }).toBe('?forgotten');
});

test('the block is still in while Alibi takes sites for open: the next check of the VPN takes it out', async ({ alibi, context }) => {
  // how it got there once: the VPN extension changed the proxy again while a busy tab was still being told that the VPN is back
  await onVpn(alibi);
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  const block = await alibi.worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  expect(block.map((r) => r.id)).toContain(3001);
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  await alibi.worker.evaluate((addRules) => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [3003], addRules }), block);
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
  const ids = () => alibi.worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules().then((all) => all.map((r) => r.id)));
  expect(await ids()).toContain(3001);
  await alibi.worker.evaluate(async () => { await globalThis.alibi.refreshGeo(); }); // the check Alibi makes by itself: the button rebuilds everything anyway
  expect(await ids()).toEqual([3003]);
  expect((await load(context)).error).toBe(null);
});

test('the browser stops the background right after the block was lifted: the page that waited still loads', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  const cdp = await context.newCDPSession(ext);
  await cdp.send('ServiceWorker.enable');
  await exit(alibi.worker, HOME);
  await recheck(alibi);
  const { page, error } = await load(context, `${PAGE}?waited`);
  expect(error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
  await expect.poll(() => alibi.session('heldTabs')).toHaveLength(1);
  await alibi.worker.evaluate(() => { chrome.tabs.get = () => new Promise(() => {}); }); // it gets no further than this
  await exit(alibi.worker, VPN);
  await recheck(alibi);
  await expect.poll(() => ext.evaluate(() => chrome.declarativeNetRequest.getSessionRules().then((r) => r.map((x) => x.id)))).toContain(3003);
  await cdp.send('ServiceWorker.stopAllWorkers');
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' }));
  await expect.poll(() => page.evaluate(() => location.search).catch(() => ''), { timeout: 10_000 }).toBe('?waited');
  await expect.poll(() => ext.evaluate(() => chrome.storage.session.get('heldTabs'))).toEqual({});
});

test('VPN drop: a page that answers a form is taken away too where Alibi is off, and the form isn\'t sent again', async () => {
  // as people have it: Playwright turns off the browser's question whether to send a form again
  const context = await launch('', [], ['--disable-prompt-on-repost']);
  const got = [];
  const open = new Map();
  const server = createServer((q, r) => {
    if (q.url === '/favicon.ico') return void r.end();
    got.push(`${q.method} ${q.url}`);
    r.writeHead(200, { 'content-type': 'text/html' });
    r.end(q.url === '/form' ? '<form method=post action=/pay><button>pay</button></form>'
      : `<title>${q.method}</title><h1>paid</h1><script>window.w = new WebSocket('ws://' + location.host + '/live?${q.method}');</script>`);
  });
  server.on('upgrade', (q, socket) => {
    const accept = createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    open.set(q.url, true);
    socket.on('error', () => {});
    socket.on('close', () => open.set(q.url, false));
    socket.on('end', () => socket.destroy());
    socket.on('data', (d) => { if ((d[0] & 15) === 8) socket.destroy(); }); // the browser says goodbye
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const site = `http://localhost:${server.address().port}`;
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await enableUserScripts(context, worker.url().split('/')[2]);
    const call = (m) => worker.evaluate((x) => globalThis.alibi.handle(x), m);
    await exit(worker, VPN);
    await call({ type: 'saveSettings', patch: { excludedSites: ['localhost'], deferToBrave: false, home: { ip: HOME.ip, countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } } });
    await call({ type: 'refreshGeo' });
    const blocked = async () => (await call({ type: 'getState' })).status.connection.block;
    await expect.poll(blocked).toBe(false);
    await (await context.newPage()).goto(`${site}/plain`);
    const page = await context.newPage();
    await page.goto(`${site}/form`);
    await page.locator('button').click();
    await expect.poll(() => [open.get('/live?GET'), open.get('/live?POST')]).toEqual([true, true]);
    await page.evaluate(() => { location.hash = 'inbox'; });
    await exit(worker, HOME);
    await call({ type: 'refreshGeo' });
    await expect.poll(blocked).toBe(true);
    await expect.poll(() => [open.get('/live?GET'), open.get('/live?POST')], { timeout: 10_000 }).toEqual([false, false]);
    await exit(worker, VPN);
    await call({ type: 'refreshGeo' });
    await expect.poll(() => got.at(-1), { timeout: 15_000 }).toMatch(/^GET \/(pay|plain)$/); // both come back
    await expect.poll(() => got.includes('GET /pay'), { timeout: 10_000 }).toBe(true);
    expect(got.filter((x) => x.startsWith('POST')).length).toBe(1);
    await expect.poll(() => page.url()).toBe(`${site}/pay#inbox`);
  } finally {
    await context.close();
    server.closeAllConnections();
    server.close();
  }
});

test('VPN drop: WebSockets of sandboxed frames are closed too, whichever of Alibi\'s scripts came first', async ({ alibi, context }) => {
  const sock = '<script>window.w = new WebSocket(`ws://${location.host}${location.pathname}`);</script>';
  const live = new Set();
  const server = createServer((q, r) => {
    r.writeHead(200, { 'content-type': 'text/html', ...(q.url.startsWith('/box') ? { 'content-security-policy': 'sandbox allow-scripts' } : {}) });
    r.end(`<!doctype html><title>x</title>${q.url.startsWith('/top') ? `<iframe sandbox="allow-scripts" src="/in${q.url.slice(4)}"></iframe>` : sock}`);
  });
  server.on('upgrade', (q, s) => {
    s.write(`HTTP/1.1 101 x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`);
    live.add(q.url);
    s.on('error', () => {});
    s.on('close', () => live.delete(q.url));
    s.on('data', (d) => { if ((d[0] & 15) === 8) s.destroy(); });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    await onVpn(alibi);
    for (let i = 0; i < 4; i++) for (const k of ['top', 'box']) await (await context.newPage()).goto(`http://localhost:${server.address().port}/${k}${i}`);
    await expect.poll(() => live.size).toBe(8);
    await exit(alibi.worker, HOTEL);
    await alibi.call({ type: 'refreshGeo' });
    await expect.poll(() => [...live], { timeout: 6000 }).toEqual([]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('VPN drop: a page hears that its event stream ended, and can connect again', async ({ alibi, context }) => {
  let n = 0;
  const server = createServer((q, r) => {
    r.writeHead(200, { 'content-type': q.url === '/stream' ? 'text/event-stream' : 'text/html' });
    if (q.url !== '/stream') return r.end('<!doctype html><title>x</title>');
    n++;
    return r.write('data: 1\n\n');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    await onVpn(alibi);
    const page = await context.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    await page.evaluate(() => {
      window.got = 0;
      const go = () => { const s = new EventSource('/stream'); s.onmessage = () => { window.got++; }; s.onerror = () => { if (s.readyState === 2) setTimeout(go, 500); }; };
      go();
    });
    await expect.poll(() => page.evaluate(() => window.got)).toBe(1);
    await exit(alibi.worker, HOTEL);
    await alibi.call({ type: 'refreshGeo' });
    await page.waitForTimeout(2000);
    expect(n).toBe(1); // blocked
    await exit(alibi.worker, VPN);
    await alibi.call({ type: 'refreshGeo' });
    await expect.poll(() => page.evaluate(() => window.got), { timeout: 10_000 }).toBe(2);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('VPN drop: a page with a frame that hasn\'t loaded yet stays, with the text typed there', async ({ alibi, context }) => {
  const frames = {
    lazy: '<div style="height:9000px"></div><iframe loading=lazy src=http://127.0.0.1:PORT/f></iframe>', script: '<iframe src="javascript:void(0)"></iframe>',
    file: '<iframe src=/dl></iframe>',
    // no script can run in these, so nothing there sees the real device
    noscript: '<iframe sandbox srcdoc="<p>hi"></iframe><iframe sandbox src=/f></iframe>', policy: '<iframe src=/csp></iframe>',
  };
  const server = createServer((q, r) => {
    const k = q.url.slice(1);
    r.writeHead(200, k === 'dl' ? { 'content-disposition': 'attachment; filename=a.txt' } : { 'content-type': 'text/html', ...(k === 'csp' && { 'content-security-policy': 'sandbox' }) });
    r.end(`<!doctype html><title>${k}</title><textarea></textarea>${(frames[k] || '').replace('PORT', server.address().port)}`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    await onVpn(alibi);
    const pages = {};
    for (const k of Object.keys(frames)) {
      pages[k] = await context.newPage();
      await pages[k].goto(`http://localhost:${server.address().port}/${k}`, { waitUntil: 'commit' });
      await pages[k].locator('textarea').fill('half a letter');
    }
    await pages.file.waitForTimeout(1500);
    await exit(alibi.worker, HOTEL);
    await alibi.call({ type: 'refreshGeo' });
    await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(true);
    await pages.file.waitForTimeout(3000);
    for (const k of Object.keys(frames)) expect([k, await pages[k].locator('textarea').inputValue({ timeout: 2000 }).catch(() => 'gone')]).toEqual([k, 'half a letter']);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('browser start: the answer to a form, blocked until the VPN is confirmed, opens without sending the form again', async () => {
  const got = [];
  const server = createServer((q, r) => {
    if (q.url !== '/favicon.ico') got.push(`${q.method} ${q.url}`);
    r.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    r.end(`<h1>${q.method}</h1><form method=post action=/pay><button>pay</button></form>`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const profile = mkdtempSync(path.join(tmpdir(), 'alibi-form-'));
  let context;
  const begin = async (more) => {
    context = await launch(profile, more);
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await exit(worker, VPN);
    return worker;
  };
  try {
    const worker = await begin([]);
    await enableUserScripts(context, worker.url().split('/')[2]);
    const call = (m) => worker.evaluate((x) => globalThis.alibi.handle(x), m);
    await call({ type: 'saveSettings', patch: { deferToBrave: false, home: { ip: HOME.ip, countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } } });
    await call({ type: 'refreshGeo' });
    await expect.poll(async () => (await call({ type: 'getState' })).status.connection.block).toBe(false);
    const page = await context.newPage();
    await page.goto(`http://localhost:${server.address().port}/form`);
    await page.locator('button').click();
    await page.waitForURL('**/pay');
    const other = await context.newPage(); // an ordinary tab keeps where it could go Forward to
    for (const x of ['one', 'two']) await other.goto(`http://localhost:${server.address().port}/${x}`);
    await other.goBack();
    await page.waitForTimeout(1500);
    const kept = await worker.evaluate(async () => (await chrome.storage.local.get('formPages')).formPages);
    expect(kept.list.length).toBeGreaterThan(0);
    expect(JSON.stringify(kept)).not.toMatch(/localhost|pay/); // no address
    await context.close();
    got.length = 0;
    const again = await begin(['--restore-last-session']);
    await again.evaluate(() => globalThis.alibi.handle({ type: 'refreshGeo' }));
    await expect.poll(() => got.filter((x) => x === 'GET /pay').length, { timeout: 15_000 }).toBe(1);
    await new Promise((r) => { setTimeout(r, 2000); });
    expect(got.filter((x) => x.startsWith('POST'))).toEqual([]);
    const back = context.pages().find((p) => p.url().endsWith('/one'));
    await back.goForward();
    expect(back.url()).toMatch(/\/two$/);
  } finally {
    await context.close();
    server.closeAllConnections();
    server.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});

test('a form sent while sites are blocked right after an update arrives, once, as soon as the VPN is confirmed', async ({ alibi, context }) => {
  const got = [];
  const server = createServer((q, r) => {
    let sent = '';
    q.on('data', (d) => { sent += d; }).on('end', () => {
      if (q.url === '/pay') got.push(`${q.method} ${sent}`);
      r.writeHead(200, { 'content-type': 'text/html' });
      r.end(`<h1>${q.method}</h1><form method=post action=/pay><input name=a><button>pay</button></form>`);
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    await onVpn(alibi);
    const page = await context.newPage();
    await page.goto(`http://localhost:${server.address().port}/form`);
    await page.locator('input').fill('my order');
    await exit(alibi.worker, HOTEL);
    await alibi.call({ type: 'refreshGeo' });
    await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(true);
    // what an update in a running browser leaves: nothing was let through yet
    await alibi.worker.evaluate(async () => { await chrome.storage.session.remove('firstLift'); await chrome.storage.session.set({ began: 'update' }); });
    await page.locator('button').click({ noWaitAfter: true });
    await expect.poll(() => alibi.worker.evaluate(async () => (await chrome.storage.session.get('heldTabs')).heldTabs?.length)).toBe(1);
    expect(got).toEqual([]);
    await exit(alibi.worker, VPN);
    await alibi.call({ type: 'refreshGeo' });
    await expect.poll(() => got, { timeout: 10_000 }).toEqual(['POST a=my+order']);
    await page.waitForTimeout(1500);
    expect(got).toEqual(['POST a=my+order']);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a frame counts as covered without Alibi only if no script can run there, and no page can reach into it', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const server = createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!doctype html><title>x</title><p>x'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const protection = async (html) => {
      const page = await context.newPage();
      await page.goto(`http://localhost:${server.address().port}/`);
      // Alibi's scripts away, so the frames that come now have none
      await alibi.worker.evaluate(async () => { await Promise.all([chrome.scripting.unregisterContentScripts(), chrome.userScripts.unregister()]); });
      await page.evaluate((h) => { document.body.innerHTML = h; }, html);
      await page.waitForTimeout(700);
      const p = await alibi.worker.evaluate(async (u) => globalThis.alibi.tabProtection((await chrome.tabs.query({})).filter((t) => t.url === u).at(-1).id), page.url());
      await alibi.call({ type: 'sync' });
      await page.close();
      return p.frames - p.covered;
    };
    expect(await protection('<iframe sandbox src=/a></iframe>')).toBe(0);
    expect(await protection('<iframe sandbox="allow-scripts" src=/a></iframe>')).toBe(1);
    expect(await protection('<iframe sandbox="allow-same-origin" src=/a></iframe>')).toBe(1);
    expect(await protection('<iframe src=/a></iframe>')).toBe(1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
