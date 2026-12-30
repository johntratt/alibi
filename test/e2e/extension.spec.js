// CreepJS-style checks against the real extension: injection timing, lies, iframe/worker
// coherence, and the background features (consistency check, offline exit lookup).
import { test, expect, ORIGIN } from './fixtures.js';
import { auditProbe, tzOffset } from '../../lib/audit.js';

const PAGE = `${ORIGIN}/test/e2e/page.html`;
const JAN = Date.UTC(2026, 0, 15, 12);
const realTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const TZ = realTz === 'America/New_York' ? 'Asia/Tokyo' : 'America/New_York';
const LANGS = 'de-DE, de, en-US, en';

async function spoofTimezone(alibi) {
  await alibi.set({ vpn: { type: 'none' }, persona: { timezone: TZ, languages: LANGS }, modules: { intl: true } });
}

test('injects in User Scripts mode', async ({ alibi }) => {
  const { status } = await alibi.state();
  expect(status.mode).toBe('userScripts');
  expect(status.errors).toEqual([]);
});

test('no early-load leak: the first page script already sees the persona', async ({ alibi, context }) => {
  await spoofTimezone(alibi);
  const page = await context.newPage();
  await page.goto(PAGE);
  const early = await page.evaluate(() => window.__early__);
  expect(early.tz).toBe(TZ);
  expect(early.offset).toBe(tzOffset(TZ, JAN));
  expect(early.langs).toBe('de-DE,de,en-US,en');
});

test('page, iframe and worker agree (consistency probe)', async ({ alibi, context }) => {
  await spoofTimezone(alibi);
  const page = await context.newPage();
  await page.goto(PAGE);
  const p = await page.evaluate(auditProbe);
  for (const realm of [p.page, p.iframe, p.worker]) {
    expect(realm.intlTz).toBe(TZ);
    expect(realm.jan).toBe(tzOffset(TZ, p.jan));
    expect(realm.jul).toBe(tzOffset(TZ, p.jul));
    expect(realm.langs).toEqual(['de-DE', 'de', 'en-US', 'en']);
  }
  expect(p.webrtc.addrs.every((a) => a.endsWith('.local'))).toBe(true);
});

test('hooked functions pass CreepJS lie tests', async ({ alibi, context }) => {
  await spoofTimezone(alibi);
  const page = await context.newPage();
  await page.goto(PAGE);
  const fails = await page.evaluate(() => {
    const out = [];
    const f = document.createElement('iframe');
    document.body.append(f);
    const pToString = f.contentWindow.Function.prototype.toString;
    const g = (o, k) => Object.getOwnPropertyDescriptor(o, k).get;
    const fns = {
      'Function.prototype.toString': Function.prototype.toString,
      'Date.prototype.getTimezoneOffset': Date.prototype.getTimezoneOffset,
      'Intl.DateTimeFormat': Intl.DateTimeFormat,
      'Navigator.languages': g(Navigator.prototype, 'languages'),
      'HTMLCanvasElement.toDataURL': HTMLCanvasElement.prototype.toDataURL,
    };
    for (const [name, fn] of Object.entries(fns)) {
      const src = pToString.call(fn);
      if (!/\{\s*\[native code\]\s*\}$/.test(src)) out.push(`${name}: toString ${src.slice(0, 40)}`);
      if (Function.prototype.toString.call(fn) !== src) out.push(`${name}: toString differs across realms`);
      if (name !== 'Intl.DateTimeFormat' && 'prototype' in fn) out.push(`${name}: has prototype`);
      try {
        Object.create(fn).toString();
        out.push(`${name}: Object.create toString did not throw`);
      } catch (e) {
        if (String(e.stack).includes('alibi')) out.push(`${name}: stack mentions alibi`);
      }
    }
    try {
      Date.prototype.getTimezoneOffset.call({});
    } catch (e) {
      if (!(e instanceof TypeError)) out.push('getTimezoneOffset: wrong error type');
      if (String(e.stack).includes('alibi')) out.push('getTimezoneOffset: stack mentions alibi');
    }
    return out;
  });
  expect(fails).toEqual([]);
});

test('turning a site off leaves it fully native', async ({ alibi, context }) => {
  await spoofTimezone(alibi);
  await alibi.call({ type: 'toggleSite', site: 'localhost' });
  const page = await context.newPage();
  await page.goto(PAGE);
  expect((await page.evaluate(() => window.__early__)).tz).toBe(realTz);
});

test('automatic check stores a result for each site', async ({ alibi, context }) => {
  await spoofTimezone(alibi);
  await alibi.set({ autoCheck: { mode: 'always' } });
  const page = await context.newPage();
  await page.goto(PAGE);
  await expect.poll(async () => ((await alibi.session('checks')) || {}).localhost, { timeout: 10_000 }).toBeTruthy();
  const r = (await alibi.session('checks')).localhost;
  const date = r.rows.find((x) => x.id === 'date');
  expect(date.status).toBe('ok');
  expect(r.rows.find((x) => x.id === 'worker').status).toBe('ok');
  // the result is shown on the toolbar icon for that tab, not as a system notification
  const badge = await alibi.worker.evaluate(async (url) => {
    const [t] = await chrome.tabs.query({ url });
    return { text: await chrome.action.getBadgeText({ tabId: t.id }), title: await chrome.action.getTitle({ tabId: t.id }) };
  }, PAGE);
  expect(badge.text).toBe('✓');
  expect(badge.title).toMatch(/localhost: 100\/100/);
});

test('offline exit lookup (network)', async ({ alibi }) => {
  test.skip(!!process.env.ALIBI_OFFLINE, 'needs network');
  await alibi.set({ vpn: { type: 'system' } });
  const r = await alibi.call({ type: 'refreshGeo' });
  expect(r.error).toBeUndefined();
  expect(r.geo.provider).toBe('offline');
  expect(r.geo.countryCode).toMatch(/^[A-Z]{2}$/);
  expect(() => new Intl.DateTimeFormat('en', { timeZone: r.geo.timezone })).not.toThrow();
});

// Canvas hash as a page reads it, plus the same drawing in a same-origin iframe and a worker.
async function canvasHashes(page) {
  return page.evaluate(async () => {
    const draw = (doc) => {
      const c = doc.createElement('canvas');
      c.width = 220;
      c.height = 40;
      const x = c.getContext('2d');
      x.font = '18px Arial';
      x.fillStyle = '#f60';
      x.fillText('Alibi rotation 😃', 4, 26);
      return c.toDataURL();
    };
    const f = document.createElement('iframe');
    document.body.append(f);
    const src = `const c=new OffscreenCanvas(220,40);const x=c.getContext('2d');x.font='18px Arial';x.fillStyle='#f60';
      x.fillText('Alibi rotation 😃',4,26);c.convertToBlob().then(b=>b.arrayBuffer()).then(a=>postMessage(new Uint8Array(a).join()))`;
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    const worker = await new Promise((r) => { w.onmessage = (e) => r(e.data); });
    return { page: draw(document), iframe: draw(f.contentDocument), worker };
  });
}

test('rotation: stable by default, new canvas on every load with "every page load"', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, modules: { canvas: true }, seed: { rotate: 'never' } });
  const page = await context.newPage();
  await page.goto(PAGE);
  const a = await canvasHashes(page);
  await page.reload();
  const b = await canvasHashes(page);
  expect(a.page).toBe(a.iframe);
  expect(b.page).toBe(a.page);
  expect(b.worker).toBe(a.worker);

  await alibi.set({ seed: { rotate: 'load' } });
  await page.reload();
  const c = await canvasHashes(page);
  await page.reload();
  const d = await canvasHashes(page);
  expect(c.page).toBe(c.iframe); // one load is internally consistent
  expect(c.page).not.toBe(d.page); // but each load is new
  expect(c.worker).not.toBe(d.worker);
});

test('rotation schedule sets an alarm, and per-site salt changes only that site', async ({ alibi, context }) => {
  await alibi.set({ seed: { rotate: 'hour' } });
  await expect.poll(() => alibi.worker.evaluate(() => chrome.alarms.get('alibi-rotate').then((a) => a && a.periodInMinutes))).toBe(60);
  await alibi.set({ seed: { rotate: 'never' } });
  await expect.poll(() => alibi.worker.evaluate(() => chrome.alarms.get('alibi-rotate').then((a) => !!a))).toBe(false);

  await alibi.set({ deferToBrave: false, modules: { canvas: true } });
  const page = await context.newPage();
  await page.goto(PAGE);
  const before = await canvasHashes(page);
  await alibi.set({ siteSalts: { localhost: 'fresh' } });
  await page.reload();
  const after = await canvasHashes(page);
  expect(after.page).not.toBe(before.page);
  await alibi.set({ siteSalts: { localhost: '' } });
  await page.reload();
  expect((await canvasHashes(page)).page).toBe(before.page);
});

// "Home" = the connection the tests run on. Needs network for the IP echo.
async function saveCurrentAsHome(alibi, connection) {
  await alibi.set({ vpn: { type: 'system' }, persona: { timezone: TZ }, connection });
  await alibi.call({ type: 'saveHome' });
  await alibi.worker.evaluate(() => chrome.storage.session.remove('dropOverride'));
  return alibi.call({ type: 'refreshGeo' });
}

test('auto on/off: at home Alibi stays fully native', async ({ alibi, context }) => {
  test.skip(!!process.env.ALIBI_OFFLINE, 'needs network');
  await saveCurrentAsHome(alibi, { auto: true });
  const { status } = await alibi.state();
  expect(status.mode).toBe('home');
  const page = await context.newPage();
  await page.goto(PAGE);
  expect((await page.evaluate(() => window.__early__)).tz).toBe(realTz);
});

test('VPN drop: sites are blocked until "Allow", the badge says DROP', async ({ alibi, context }) => {
  test.skip(!!process.env.ALIBI_OFFLINE, 'needs network');
  await saveCurrentAsHome(alibi, { auto: false, onDrop: 'block' });
  const { status } = await alibi.state();
  expect(status.connection.dropped).toBe(true);
  expect(await alibi.worker.evaluate(() => chrome.action.getBadgeText({}))).toBe('DROP');
  const page = await context.newPage();
  const err = await page.goto(PAGE).then(() => null, (e) => e.message);
  expect(err).toMatch(/ERR_BLOCKED_BY_CLIENT/);

  await alibi.call({ type: 'allowWithoutVpn' });
  const again = await context.newPage();
  await again.goto(PAGE);
  expect(await again.evaluate(() => document.title)).toBe('Alibi e2e page');
});

test('exit change marks tabs that still run the old persona', async ({ alibi, context }) => {
  await alibi.set({ persona: { timezone: '' }, modules: { timezone: false } });
  const page = await context.newPage();
  await page.goto(PAGE); // loaded with its real clock, so it can't follow without a reload
  await alibi.set({ modules: { timezone: true } });
  await spoofTimezone(alibi);
  // simulate the exit moving: bump the generation and re-sync like refreshGeo does
  const badge = await alibi.worker.evaluate(async (url) => {
    const { gen = 0 } = await chrome.storage.session.get('gen');
    await chrome.storage.session.set({ gen: gen + 1 });
    const [t] = await chrome.tabs.query({ url });
    await globalThis.alibi.resyncTabs(await globalThis.alibi.getSettings());
    return chrome.action.getBadgeText({ tabId: t.id });
  }, PAGE);
  expect(badge).toBe('OLD');
  await page.reload();
  await expect.poll(() => alibi.worker.evaluate(async (url) => {
    const [t] = await chrome.tabs.query({ url });
    return chrome.action.getBadgeText({ tabId: t.id });
  }, PAGE)).not.toBe('OLD');
});

test('tracker counter: badge shows the techniques a site used, popup data says what it got', async ({ alibi, context }) => {
  await alibi.set({ modules: { detect: true }, tracking: { badge: true }, autoCheck: { mode: 'off' } });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/test/e2e/fingerprinter.html`);
  await expect(page).toHaveTitle('fingerprinted');
  const url = `${ORIGIN}/test/e2e/fingerprinter.html`;
  await expect.poll(() => alibi.worker.evaluate(async (u) => {
    const [t] = await chrome.tabs.query({ url: u });
    return chrome.action.getBadgeText({ tabId: t.id });
  }, url), { timeout: 15_000 }).toBe('5'); // canvas, webgl, audio, navigator, screen
  const counters = await alibi.worker.evaluate(async (u) => {
    const [t] = await chrome.tabs.query({ url: u });
    return (await globalThis.alibi.askFrames(t.id, 'counters'))[0];
  }, url);
  expect(counters.webgl.ret.UNMASKED_RENDERER).toBeTruthy();
  expect(Number(counters.navigator.ret.hardwareConcurrency)).toBeGreaterThan(0);
  // asking toString does nothing special
  expect(await page.evaluate(() => { try { return typeof Function.prototype.toString.call(undefined, 'guess'); } catch (e) { return e.constructor.name; } })).toBe('TypeError');
});

test('site broken? a shield turned off for one site stays on everywhere else', async ({ alibi, context }) => {
  await spoofTimezone(alibi);
  await alibi.call({ type: 'setSiteRule', site: 'localhost', module: 'timezone', on: false });
  const page = await context.newPage();
  await page.goto(PAGE);
  expect((await page.evaluate(() => window.__early__)).tz).toBe(realTz);
  // the same page on another host (127.0.0.1) is still spoofed
  await page.goto(PAGE.replace('localhost', '127.0.0.1'));
  expect((await page.evaluate(() => window.__early__)).tz).toBe(TZ);
  // "Reset this site" brings the shield back
  await alibi.call({ type: 'clearSiteRules', site: 'localhost' });
  await page.goto(PAGE);
  expect((await page.evaluate(() => window.__early__)).tz).toBe(TZ);
});

test('presets, backup page: export, import into a changed setup, reset', async ({ alibi, context, extensionId }) => {
  await alibi.call({ type: 'setSiteRules', site: 'maps.example', rule: { webgl: false, canvas: false } });
  await alibi.set({ modules: { rects: true }, excludedSites: ['off.example'] });
  const before = (await alibi.state()).settings;

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/backup.html`);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  const file = await download.path();
  const text = (await import('node:fs')).readFileSync(file, 'utf8');
  expect(text).not.toContain(before.masterSeed);

  // reset, then import the file back
  await page.click('#reset');
  await expect(page.locator('#reset-list li')).toHaveText(['Shields turned off: Element sizes']);
  await page.click('#reset-yes');
  await expect(page.locator('#msg')).toContainText('reset');
  let s = (await alibi.state()).settings;
  expect(s.siteRules).toEqual({});
  expect(s.modules.rects).toBe(false);
  expect(s.masterSeed).toBe(before.masterSeed); // identity survives a reset
  await page.click('#reset'); // nothing to lose any more: two clicks are enough
  await expect(page.locator('#reset')).toHaveText('Click again to reset');
  await page.click('#reset');
  await expect(page.locator('#reset')).toHaveText('Reset settings');

  await page.setInputFiles('#file', file);
  await expect(page.locator('#weaker li')).toHaveText(['Alibi is off on: off.example', 'Fewer shields on: maps.example']); // your own file, but it does lower them
  await page.click('#weaker-yes');
  await expect(page.locator('#msg')).toContainText('Imported');
  s = (await alibi.state()).settings;
  expect(s.siteRules).toEqual({ 'maps.example': { webgl: false, canvas: false } });
  expect(s.modules.rects).toBe(true);
  expect(s.excludedSites).toContain('off.example');

  // a website can't send these messages
  const web = await context.newPage();
  await web.goto(PAGE);
  expect(await web.evaluate(() => typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage)).toBe(true);
});

test('a settings file made to harm: what means nothing stays out, and what lowers the protection asks first', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/backup.html`);
  const give = async (settings) => {
    await page.evaluate(() => { document.getElementById('msg').textContent = ''; });
    await page.setInputFiles('#file', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ kind: 'alibi-settings', settings: { settingsVersion: 6, ...settings } })) });
    await expect(page.locator('#msg')).not.toHaveText('');
  };
  const stored = async () => (await alibi.state()).settings;
  const before = await stored();

  // each of these got in before, and each switched something off without a word
  await give({ siteSalts: { localhost: { a: 1 } }, connection: { onDrop: 'xyz' }, vpn: { checkMinutes: -5, type: 'zzz', known: ['everything'] }, siteRules: { localhost: 'abc' } });
  await expect(page.locator('#msg')).toContainText('Ignored: siteSalts.localhost, connection.onDrop, vpn.checkMinutes, vpn.type, vpn.known, siteRules.localhost');
  expect(await stored()).toEqual(before);
  const web = await context.newPage();
  await web.goto(PAGE);
  expect(await web.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('Asia/Tokyo');

  // possible values, but less protection: nothing changes until the user has seen what would
  const harm = { enabled: false, connection: { onDrop: 'browse' }, vpn: { known: ['203.0.113.0/24'] }, excludedSites: ['bank.example'] };
  await give(harm);
  await expect(page.locator('#weaker li')).toHaveText(['Alibi is turned off', 'Sites are no longer blocked without the VPN', 'Networks that count as your VPN: 203.0.113.0/24', 'Alibi is off on: bank.example']);
  expect(await stored()).toEqual(before);
  await page.click('#weaker-no');
  await expect(page.locator('#weaker')).toBeHidden();
  expect(await stored()).toEqual(before);
  // the background asks, not the page: a page that says nothing, or yes to something else, changes nothing
  const text = JSON.stringify({ kind: 'alibi-settings', settings: harm });
  for (const accept of [undefined, true, ['Alibi is turned off']]) expect((await alibi.call({ type: 'restoreSettings', text, accept })).ask).toBe(true);
  await expect(alibi.call({ type: 'restoreSettings', settings: harm })).rejects.toThrow(/not an Alibi settings file/);
  await expect(alibi.set({ connection: { onDrop: 'xyz' } })).rejects.toThrow(/connection\.onDrop/);
  await expect(alibi.call({ type: 'setSiteRules', site: 'localhost', rule: { nope: false } })).rejects.toThrow(/siteRules\.localhost\.nope/);
  expect(await stored()).toEqual(before);
  await give(harm);
  await page.click('#weaker-yes');
  await expect(page.locator('#msg')).toContainText('Imported');
  expect(await stored()).toMatchObject(harm);
});

test('settings an older version let in are put right at the next start', async ({ alibi }) => {
  const s = (await alibi.state()).settings;
  await alibi.worker.evaluate(async (settings) => { await chrome.storage.local.set({ settings }); },
    { ...s, siteSalts: { localhost: { a: 1 }, 'ok.example': 'abc' }, connection: { ...s.connection, onDrop: 'xyz' }, vpn: { ...s.vpn, type: 'system' } });
  await alibi.worker.evaluate(() => globalThis.alibi.startOver());
  const now = (await alibi.state()).settings;
  expect([now.connection.onDrop, now.siteSalts, now.vpn.type, now.masterSeed]).toEqual(['block', { 'ok.example': 'abc' }, 'system', s.masterSeed]);
});

test('new identity for one site: new canvas there, its cookies and storage gone, other sites untouched', async ({ alibi, context, extensionId }) => {
  // asked for only now, when you press the button
  expect(await alibi.worker.evaluate(() => chrome.permissions.contains({ permissions: ['cookies'] }))).toBe(false);
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  await ext.evaluate(() => { document.body.addEventListener('click', () => chrome.permissions.request({ permissions: ['cookies'] }), { once: true }); });
  await ext.click('h1');
  await expect.poll(() => alibi.worker.evaluate(() => chrome.permissions.contains({ permissions: ['cookies'] }))).toBe(true);
  await ext.close();
  await alibi.set({ modules: { canvas: true }, deferToBrave: false, seed: { rotate: 'never' } });
  const page = await context.newPage();
  await page.goto(PAGE);
  const before = await canvasHashes(page);
  await page.evaluate(() => { document.cookie = 'track=1; max-age=3600'; localStorage.setItem('track', '1'); });
  const other = await context.newPage();
  await other.goto(PAGE.replace('localhost', '127.0.0.1'));
  const otherBefore = await canvasHashes(other);

  const r = await alibi.call({ type: 'newSiteIdentity', site: 'localhost' });
  expect(r.reloaded).toBeGreaterThan(0);
  // Alibi reloads the site's open tabs itself; check from a new tab so the test doesn't race that reload
  const fresh = await context.newPage();
  await fresh.goto(PAGE);
  expect(await fresh.evaluate(() => [document.cookie, localStorage.getItem('track')])).toEqual(['', null]);
  const after = await canvasHashes(fresh);
  expect(after.page).not.toBe(before.page);
  expect(after.iframe).toBe(after.page);

  await other.reload();
  expect((await canvasHashes(other)).page).toBe(otherBefore.page);
});

test('manual country: the exit is what you pick, without any lookup', async ({ alibi, context }) => {
  const cc = realTz === 'Asia/Tokyo' ? 'BR' : 'JP';
  const tz = cc === 'JP' ? 'Asia/Tokyo' : 'America/Sao_Paulo';
  await alibi.set({ vpn: { type: 'system', provider: 'manual', manualCountry: cc, syncTimezone: true }, persona: { timezone: '' } });
  const { geo } = await alibi.call({ type: 'refreshGeo' });
  expect(geo).toMatchObject({ provider: 'manual', countryCode: cc, timezone: tz, ip: '' });
  const page = await context.newPage();
  await page.goto(PAGE);
  expect((await page.evaluate(() => window.__early__)).tz).toBe(tz);
  expect((await alibi.state()).status.connection.dropped).toBe(false);
});

test('check diagnosis: tells whether the page\'s Worker is still Alibi\'s', async ({ alibi, context }) => {
  await spoofTimezone(alibi);
  const page = await context.newPage();
  await page.goto(PAGE);
  const diag = () => alibi.worker.evaluate(async (url) => {
    const [t] = await chrome.tabs.query({ url });
    return (await globalThis.alibi.askFrames(t.id, 'diag'))[0];
  }, PAGE);
  expect(await diag()).toMatchObject({ alibi: true, workerHooked: true, workerFallback: null });
  await page.evaluate(() => { const W = window.Worker; window.Worker = function Worker(u, o) { return new W(u, o); }; });
  const d = await diag();
  expect(d.workerHooked).toBe(false);
  expect(d.workerSrc).toContain('return new W(u, o)');
  expect(await page.evaluate(() => { try { return typeof Function.prototype.toString.call(undefined, 'x'); } catch (e) { return e.name; } })).toBe('TypeError');
});

test('blob workers are covered even when the page forbids reading blob: URLs', async ({ alibi, context }) => {
  await spoofTimezone(alibi);
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/test/e2e/csp-worker.html`);
  expect(await page.evaluate(() => window.workerTz)).toBe(TZ);
});

test('a VPN extension switching servers (proxy change) re-checks the exit right away', async ({ alibi }) => {
  test.skip(!!process.env.ALIBI_OFFLINE, 'needs network');
  // Not blocking: where the real connection counts as a VPN (the data centre CI runs in), Alibi would not trust
  // the made-up address below and look again by itself. Blocking on a proxy change is tested in vpn.spec.js
  await alibi.set({ vpn: { type: 'extension', provider: 'offline' }, connection: { onDrop: 'alert' } });
  await alibi.call({ type: 'refreshGeo' });
  await new Promise((r) => setTimeout(r, 1500)); // let lookups started by the settings change finish
  // pretend the last answer is an old server
  await alibi.worker.evaluate(() => chrome.storage.local.set({ geo: { ip: '203.0.113.7', countryCode: 'TR', timezone: 'Europe/Istanbul', provider: 'offline', checkedAt: Date.now(), stale: false } }));
  await new Promise((r) => setTimeout(r, 2500));
  expect((await alibi.state()).geo.ip).toBe('203.0.113.7'); // nothing else re-checks it
  // what a VPN extension does when you pick another location
  await alibi.worker.evaluate(() => chrome.proxy.settings.set({ value: { mode: 'direct' }, scope: 'regular' }));
  try {
    await expect.poll(async () => (await alibi.state()).geo.ip, { timeout: 10_000 }).not.toBe('203.0.113.7');
  } finally {
    await alibi.worker.evaluate(() => chrome.proxy.settings.clear({ scope: 'regular' }));
  }
});

test('opening the popup re-checks an old exit, but not a fresh one', async ({ alibi }) => {
  test.skip(!!process.env.ALIBI_OFFLINE, 'needs network');
  await alibi.set({ vpn: { type: 'extension', provider: 'offline' } });
  const old = { ip: '203.0.113.7', countryCode: 'TR', timezone: 'Europe/Istanbul', provider: 'offline', stale: false };
  await alibi.worker.evaluate((g) => chrome.storage.local.set({ geo: { ...g, checkedAt: Date.now() } }), old);
  expect((await alibi.call({ type: 'refreshGeoIfDue' })).checked).toBe(false);
  await alibi.worker.evaluate((g) => chrome.storage.local.set({ geo: { ...g, checkedAt: Date.now() - 60_000 } }), old);
  const r = await alibi.call({ type: 'refreshGeoIfDue' });
  expect(r.checked).toBe(true);
  expect(r.geo.ip).not.toBe('203.0.113.7');
});

test('a VPN switching off is noticed even after Alibi\'s background went to sleep', async ({ alibi, context, extensionId }) => {
  test.skip(!!process.env.ALIBI_OFFLINE, 'needs network');
  await alibi.set({ vpn: { type: 'extension', provider: 'offline' } });
  await alibi.call({ type: 'refreshGeo' });
  await new Promise((r) => setTimeout(r, 1500)); // let lookups started by the settings change finish
  await alibi.worker.evaluate(() => chrome.storage.local.set({ geo: { ip: '203.0.113.7', countryCode: 'US', timezone: 'America/New_York', provider: 'offline', checkedAt: Date.now(), stale: false } }));
  // the browser stops idle extension backgrounds after ~30 s; do it now
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/backup.html`);
  const cdp = await context.newCDPSession(ext);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await new Promise((r) => setTimeout(r, 1000));
  // the VPN extension changes the proxy setting (here: back to a direct connection)
  await ext.evaluate(() => chrome.proxy.settings.set({ value: { mode: 'direct' }, scope: 'regular' }));
  try {
    await expect.poll(() => ext.evaluate(() => chrome.storage.local.get('geo').then((r) => r.geo.ip)), { timeout: 10_000 }).not.toBe('203.0.113.7');
  } finally {
    await ext.evaluate(() => chrome.proxy.settings.clear({ scope: 'regular' }));
  }
});

test('zones with an older name: Date, Intl and Temporal all report the name the browser itself uses', async ({ alibi, context }) => {
  const tz = realTz === 'America/Buenos_Aires' ? 'Asia/Kolkata' : 'America/Argentina/Buenos_Aires';
  await alibi.set({ vpn: { type: 'none' }, persona: { timezone: tz, languages: '' } });
  const page = await context.newPage();
  await page.goto(PAGE);
  const r = await page.evaluate((zone) => ({
    intl: Intl.DateTimeFormat().resolvedOptions().timeZone,
    temporal: typeof Temporal !== 'undefined' ? Temporal.Now.timeZoneId() : null,
    zoned: typeof Temporal !== 'undefined' ? Temporal.Now.zonedDateTimeISO().timeZoneId : null,
    // what this browser calls the zone when asked directly (the name a real user there would get)
    own: new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone,
  }), tz);
  expect(r.intl).toBe(r.own);
  if (r.temporal !== null) {
    expect(r.temporal).toBe(r.own);
    expect(r.zoned).toBe(r.own);
  }
});

// Without "Allow User Scripts" (how every install starts): these don't use the alibi fixture,
// which turns it on.
const handle = (worker, msg) => worker.evaluate((m) => globalThis.alibi.handle(m), msg);
test('user scripts off: nothing is half done, and Alibi says so', async ({ context, worker, extensionId }) => {
  await handle(worker, { type: 'saveSettings', patch: { persona: { timezone: TZ, languages: 'ja-JP' } } });
  expect((await handle(worker, { type: 'getState' })).status).toMatchObject({ mode: 'needsUserScripts', errors: [] });
  expect(await worker.evaluate(async () => ({
    scripts: (await chrome.scripting.getRegisteredContentScripts()).filter((x) => x.id !== 'alibi-ready').length, headers: (await chrome.declarativeNetRequest.getDynamicRules()).length, badge: await chrome.action.getBadgeText({}),
  }))).toEqual({ scripts: 0, headers: 0, badge: '!' });
  const page = await context.newPage();
  await page.goto(PAGE);
  expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(realTz);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#hero-title')).toHaveText('Not protected');
});

test('what a page process could ask for: content scripts can\'t read storage or give orders', async ({ alibi, context }) => {
  const before = await alibi.state();
  const page = await context.newPage();
  await page.goto(PAGE);
  const r = await alibi.worker.evaluate(async (url) => {
    const [t] = await chrome.tabs.query({ url });
    const [x] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: async () => {
      const tryIt = (f) => Promise.race([f().then((v) => (v === undefined ? 'nothing' : JSON.stringify(v)), (e) => `refused: ${e.message}`), new Promise((res) => { setTimeout(res, 1500, 'no answer'); })]);
      return {
        local: await tryIt(() => chrome.storage.local.get()), session: await tryIt(() => chrome.storage.session.get()),
        state: await tryIt(() => chrome.runtime.sendMessage({ type: 'getState' })), off: await tryIt(() => chrome.runtime.sendMessage({ type: 'saveSettings', patch: { enabled: false } })),
        config: await tryIt(() => chrome.runtime.sendMessage({ type: 'frameConfig', site: 'bank.example' })),
      };
    } });
    return x.result;
  }, PAGE);
  expect(r.local).toMatch(/^refused/);
  expect(r.session).toMatch(/^refused/);
  for (const k of ['state', 'off']) expect(r[k], k).not.toContain('ok');
  expect(JSON.parse(r.config).result.site).toBe('localhost'); // its own site, whatever it asks for
  expect(JSON.stringify(r)).not.toContain(before.settings.masterSeed);
  expect((await alibi.state()).settings.enabled).toBe(true);
});

test('the real graphics card is known without opening the popup', async ({ context, worker }) => {
  const page = await context.newPage();
  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '';
  });
  test.skip(!/RTX|Radeon RX|Apple M\d/.test(renderer), 'needs a graphics card Alibi knows');
  await expect.poll(async () => ((await handle(worker, { type: 'getState' })).real || {}).gpu).toMatchObject({ renderer: expect.any(String) });
});

test('popup: the Check tab is highlighted when the site screen opens', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 });
  await page.goto(`${ORIGIN}/test/popup-preview.html`);
  await page.click('#open-site');
  await expect(page.locator('[data-stab="audit"]')).toHaveClass(/\bon\b/);
  await page.click('[data-stab="tracking"]');
  await expect(page.locator('[data-stab="tracking"]')).toHaveClass(/\bon\b/);
  await expect(page.locator('[data-stab="audit"]')).not.toHaveClass(/\bon\b/);
});

test('popup: a warning never cuts off the rest, however long it is', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 }); // the most Chrome gives a popup
  const look = () => page.evaluate(() => {
    const box = (q) => document.querySelector(q).getBoundingClientRect();
    const rows = document.querySelector('.rows');
    const text = document.querySelector('#persona-label');
    return {
      height: document.body.offsetHeight,
      button: box('#reload-tab').bottom <= document.body.offsetHeight && box('#reload-tab').height === 40,
      inOrder: box('.where').bottom <= box('#alert').top && box('#alert').bottom <= box('.hero').bottom && box('.hero').bottom <= box('.rows').top && box('.rows').bottom <= box('#reload-tab').top,
      wide: document.querySelector('#alert').scrollWidth <= document.querySelector('#alert').clientWidth,
      rowsFit: rows.scrollHeight <= rows.clientHeight,
      textFits: text.scrollHeight <= text.clientHeight + 1,
    };
  });
  const preview = `${ORIGIN}/test/popup-preview.html?engine=alibi&farble=0&home=1`;
  await page.goto(preview);
  await expect(page.locator('#hero-title')).toHaveText('Protected');
  await expect(page.locator('#alert')).toBeHidden();
  const plain = () => page.evaluate(() => [document.body.offsetHeight, document.querySelector('.rows').scrollHeight <= document.querySelector('.rows').clientHeight, document.querySelector('#reload-tab').getBoundingClientRect().bottom <= 600]);
  expect(await plain()).toEqual([600, true, true]);

  await page.goto(`${preview}&drop=1`);
  await expect(page.locator('#alert')).toBeVisible();
  // like render() does it: a long text takes the place of the details above it
  const say = (text) => page.evaluate((t) => { document.querySelector('#persona-label').textContent = t; document.querySelector('#alert').classList.toggle('long', t.length > 110); }, text);
  const fits = { height: 600, button: true, inOrder: true, wide: true, rowsFit: true, textFits: true };
  expect(await look()).toEqual(fits);
  for (const text of [
    'You’re on your home connection, not the VPN.',
    'Your device is disguised, but this connection isn’t one Alibi recognises as a VPN. Connect your VPN. If it’s on already, tell Alibi.',
    'You’re on your home connection: sites are blocked until the VPN is back. Closed 12 open connections: chat.example.com, live.example.org, stream.example.net.',
    'You’re on your home connection: sites are blocked until the VPN is back. Closed 12 open connections: chat.example.com, live.example.org, stream.example.net. The browser opened example.com before Alibi had started, so Alibi loaded it again. If your VPN was off, the site saw your home address.',
  ]) { await say(text); expect(await look(), text).toEqual(fits); }
  // two buttons, and the line about private windows
  await page.goto(`${preview}&state=vpn&noprivate=1&vpn=system`); // all green, and that line
  await expect(page.locator('#private-open')).toBeVisible();
  await expect(page.locator('#alert')).toBeHidden();
  expect(await plain()).toEqual([600, true, true]);
  await page.goto(`${preview}&state=unproven&noprivate=1`);
  await expect(page.locator('#confirm-vpn')).toBeVisible();
  await expect(page.locator('#open-details')).toHaveText('Allow for now');
  await expect(page.locator('#private-open')).toBeVisible();
  expect(await look()).toEqual(fits);
  expect(await page.evaluate(() => document.querySelector('.rows').getBoundingClientRect().bottom <= document.querySelector('#private-open').getBoundingClientRect().top && document.querySelector('#private-open').getBoundingClientRect().bottom <= document.querySelector('#reload-tab').getBoundingClientRect().top)).toBe(true);
  // every note at once, next to a message
  await page.goto(`${preview}&state=unproven&noprivate=1&early=exposed`);
  await expect(page.locator('#private-open')).toBeVisible();
  await expect(page.locator('#early-note')).toBeVisible();
  expect(await look()).toEqual(fits);
  // a message takes the place of the details: the rows don't move
  const top = () => page.evaluate(() => Math.round(document.querySelector('.rows').getBoundingClientRect().top));
  await page.goto(`${preview}&state=vpn`);
  await expect(page.locator('#hero-title')).toHaveText('Protected');
  const calm = await top();
  await page.goto(`${preview}&drop=1`);
  await expect(page.locator('#alert')).toBeVisible();
  expect(Math.abs(await top() - calm)).toBeLessThanOrEqual(6);
  await page.goto(`${preview}&drop=1`);
  await expect(page.locator('#alert')).toBeVisible();
  await say(`Error · ${'averylongname'.repeat(40)}`); // not even this: the rows and the text scroll, the button stays
  expect(await look()).toMatchObject({ height: 600, button: true, inOrder: true, wide: true });
});

test('popup: moving to something on a hidden screen never slides the popup sideways', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 });
  await page.goto(`${ORIGIN}/test/popup-preview.html`);
  const left = () => page.evaluate(() => [scrollX, document.documentElement.scrollLeft, document.body.scrollLeft, document.querySelector('#view-main').getBoundingClientRect().left]);
  for (const to of ['#audit-run', '[data-tab="safety"]', '#on-exit']) {
    await page.evaluate((q) => { const e = document.querySelector(q); e.focus(); e.scrollIntoView(); }, to);
    expect(await left(), to).toEqual([0, 0, 0, 0]);
  }
});

test('many changes at once: the protection is set up once, without errors', async ({ worker }) => {
  const statuses = await worker.evaluate(() => Promise.all([1, 2, 3, 4, 5, 6].map(() => globalThis.alibi.rebuild('burst'))));
  expect(statuses.flatMap((s) => s.errors)).toEqual([]);
  expect(statuses.map((s) => s.mode)).not.toContain('error');
});

test('the popup shows the installed version', async ({ context, alibi, extensionId }) => {
  const version = await alibi.worker.evaluate(() => chrome.runtime.getManifest().version);
  const page = await context.newPage();
  await page.setViewportSize({ width: 360, height: 600 });
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.locator('#version')).toHaveText('v' + version);
});

test('Tracking tab: says in plain words what a site was told', async ({ context, alibi, worker, extensionId }) => {
  await alibi.set({ deferToBrave: false });
  const site = await context.newPage();
  await site.goto(`${ORIGIN}/test/e2e/fingerprinter.html`);
  await site.waitForTimeout(1000);
  const tab = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url && t.url.startsWith(u)), `${ORIGIN}/test/e2e/fingerprinter.html`);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.addInitScript((t) => {
    chrome.tabs.query = async () => [t]; // the popup is a tab here, so say which tab it is for
    chrome.system.display.getInfo = async () => []; // crashes headless Chromium
  }, tab);
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.click('#open-site');
  await popup.click('[data-stab="tracking"]');
  await expect(popup.locator('#track-title')).toContainText('checked your device in', { timeout: 12_000 });
  const canvas = popup.locator('#track-list li', { hasText: 'Hidden drawing test' });
  await expect(canvas.locator('.track-head .verdict')).toHaveText('Disguised');
});
