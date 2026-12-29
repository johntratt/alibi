// What people run into on an ordinary day: the check while Alibi is off, typed text, the keyboard, contrast themes,
// and small answers a site could compare.
import { chromium } from '@playwright/test';
import http from 'node:http';
import { test, expect, ORIGIN } from './fixtures.js';
import { makeBackup } from '../../lib/backup.js';

const PAGE = `${ORIGIN}/test/e2e/page.html`;
const VPN = { ip: '185.94.192.217', loc: 'BG' };
const VPN2 = { ip: '104.200.16.1', loc: 'US' };
const OTHER = { ip: '203.0.113.5', loc: 'DE' }; // not known as a VPN
const exit = (worker, to) => worker.evaluate((x) => {
  globalThis.exitNow = x;
  globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
  globalThis.fetch = async (u, o) => {
    if (!/cdn-cgi\/trace|ipify/.test(u)) return globalThis.realFetch(u, o);
    globalThis.asked = (globalThis.asked || 0) + 1;
    return /ipify/.test(u) ? Response.json({ ip: globalThis.exitNow.ip }) : new Response(`ip=${globalThis.exitNow.ip}\nloc=${globalThis.exitNow.loc}\n`);
  };
}, to);
async function onVpn(alibi, more = {}) {
  await exit(alibi.worker, VPN);
  await alibi.set({ deferToBrave: false, vpn: { type: 'system', provider: 'offline' }, ...more });
  await alibi.call({ type: 'refreshGeo' });
  await expect.poll(async () => (await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
}
/** The popup in a tab of its own, about `page`. */
async function popupFor(context, id, page) {
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.addInitScript((u) => {
    const q = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async (f) => (f && f.active ? (await q({})).filter((t) => t.url === u).slice(0, 1) : q(f));
  }, page.url());
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await expect(popup.locator('#hero-title')).not.toHaveText(/^(…|Starting)$/, { timeout: 15_000 });
  return popup;
}
const open = async (context, url = PAGE) => { const page = await context.newPage(); await page.goto(url); return page; };
const badge = (worker, url) => worker.evaluate(async (u) => {
  const [t] = (await chrome.tabs.query({})).filter((x) => x.url === u);
  return [await chrome.action.getBadgeText({ tabId: t.id }), await chrome.action.getTitle({ tabId: t.id })];
}, url);

// ---------------- the check says nothing good about a page without Alibi ----------------
test('check: user scripts off, so no score, no tick, and the reason', async ({ context, worker, extensionId }) => {
  await worker.evaluate(() => globalThis.alibi.handle({ type: 'saveSettings', patch: { autoCheck: { mode: 'always' } } }));
  const page = await open(context);
  await page.waitForTimeout(3500); // the automatic check comes after 1.5 seconds
  expect((await badge(worker, PAGE))[0]).toBe('!');
  expect((await badge(worker, PAGE))[1]).not.toMatch(/100|matches/);
  expect(await worker.evaluate(() => chrome.storage.session.get('checks'))).toEqual({});
  const popup = await popupFor(context, extensionId, page);
  await popup.locator('#open-site').click();
  await expect(popup.locator('#audit-title')).toHaveText('Alibi isn’t running here');
  await expect(popup.locator('#audit-score')).toHaveText('—');
  await expect(popup.locator('#audit-sub')).toContainText('Allow User Scripts');
  await context.route('https://example.com/', (r) => r.fulfill({ contentType: 'text/html', body: '<title>x</title>' }));
  const setup = await open(context, `chrome-extension://${extensionId}/welcome.html`);
  await setup.locator('#run-check').click();
  await expect(setup.locator('#check-status')).toContainText('Alibi isn’t running here', { timeout: 30_000 });
  await expect(setup.locator('#step-check')).toHaveClass('todo');
});

test('check: a site where Alibi is turned off gets no score', async ({ alibi, context, extensionId }) => {
  await alibi.set({ excludedSites: ['localhost'] });
  const popup = await popupFor(context, extensionId, await open(context));
  await popup.locator('#open-site').click();
  await expect(popup.locator('#audit-title')).toHaveText('Alibi isn’t running here');
  await expect(popup.locator('#audit-sub')).toContainText('turned Alibi off for this site');
});

test('setup page: a check that can\'t run says why, and the answers are still there later', async ({ alibi, context, extensionId }) => {
  const url = `chrome-extension://${extensionId}/welcome.html`;
  const setup = await open(context, url);
  await setup.locator('#vpn [data-v=none]').click();
  await expect(setup.locator('#step-vpn')).toHaveClass('done');
  await setup.reload();
  await expect(setup.locator('#vpn [data-v=none]')).toHaveAttribute('aria-pressed', 'true');
  await onVpn(alibi, { connection: { auto: false, onDrop: 'alert' } });
  await setup.reload();
  await expect(setup.locator('#off [data-v=browse]')).toHaveAttribute('aria-pressed', 'true');
  await alibi.set({ connection: { auto: false, onDrop: 'block' } });
  await exit(alibi.worker, OTHER);
  await alibi.call({ type: 'refreshGeo' });
  await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(true);
  await setup.locator('#run-check').click();
  await expect(setup.locator('#check-status')).toHaveText(/^Sites are blocked\. /, { timeout: 30_000 });
});

// ---------------- typed text ----------------
const EDITOR = `<title>e</title><textarea id=t></textarea><input id=framework><div id=r contenteditable style="min-height:40px"></div><button id=b>Bold</button><div id=host></div>
<script>const f = document.querySelector('#framework'); f.oninput = () => { f.defaultValue = f.value; };
document.querySelector('#host').attachShadow({ mode: 'closed' }).innerHTML = '<textarea style="width:200px;height:50px"></textarea>';</script>`;
for (const [where, type] of Object.entries({
  'a text field': (p) => p.locator('#t').fill('half a letter'),
  'a field whose script copies the text to defaultValue': async (p) => { await p.locator('#framework').click(); await p.keyboard.type('half a letter'); await p.locator('#b').click(); },
  'a rich editor, with a button in focus': async (p) => { await p.locator('#r').click(); await p.keyboard.type('half a letter'); await p.locator('#b').click(); },
  'a component closed to scripts': async (p) => { await p.locator('#host').click({ position: { x: 20, y: 20 } }); await p.keyboard.type('half a letter'); await p.locator('#b').click(); },
})) {
  test(`"Reload in background" leaves a tab with typed text alone: ${where}`, async ({ alibi, context }) => {
    await context.route('http://editor.test/**', (r) => r.fulfill({ contentType: 'text/html', body: EDITOR }));
    // opened before there was a VPN: without a reload these can't follow
    const [typed, empty] = [await open(context, 'http://editor.test/typed'), await open(context, 'http://editor.test/empty')];
    const loads = { typed: 0, empty: 0 };
    typed.on('load', () => { loads.typed++; });
    empty.on('load', () => { loads.empty++; });
    await type(typed);
    await (await open(context)).bringToFront();
    await exit(alibi.worker, VPN2);
    await alibi.set({ deferToBrave: false, vpn: { type: 'system', provider: 'offline' }, connection: { onDrop: 'browse', onExitChange: 'reload' } });
    await alibi.call({ type: 'refreshGeo' });
    await expect.poll(() => loads.empty, { timeout: 10_000 }).toBeGreaterThan(0);
    await typed.waitForTimeout(1500);
    expect(loads.typed).toBe(0);
    expect((await badge(alibi.worker, 'http://editor.test/typed'))[0]).toBe('OLD');
  });
}

// ---------------- the popup ----------------
test('popup by keyboard: only what is on the screen, and nothing hidden can be pressed', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const popup = await popupFor(context, extensionId, await open(context));
  const walk = async (n) => {
    const views = new Set();
    for (let i = 0; i < n; i++) {
      await popup.keyboard.press('Tab');
      views.add(await popup.evaluate(() => { const e = document.activeElement; return !e || e === document.body ? 'none' : e.closest('.view').id; }));
    }
    views.delete('none');
    return [...views];
  };
  expect(await walk(30)).toEqual(['view-main']);
  await popup.locator('#open-prefs').focus();
  await popup.keyboard.press('Enter');
  expect(await popup.evaluate(() => document.activeElement.id)).toBe('close-prefs');
  expect(await walk(20)).toEqual(['view-prefs']);
  await popup.locator('#close-prefs').click();
  await popup.locator('#open-site').click();
  expect(await walk(12)).toEqual(['view-site']);
  await popup.locator('#close-site').click();
  await popup.locator('#reload-tab').focus();
  for (let i = 0; i < 7; i++) await popup.keyboard.press('Tab');
  expect(await popup.evaluate(() => (document.activeElement.closest('.view') || { id: 'none' }).id)).toMatch(/none|view-main/);
  expect((await alibi.state()).settings.vpn.type).toBe('system');
});

test('popup: everything has a name, and says what is chosen', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const popup = await popupFor(context, extensionId, await open(context));
  await expect(popup.getByRole('checkbox', { name: 'Alibi', exact: true })).toBeAttached();
  await popup.locator('#open-prefs').click();
  await popup.getByRole('tab', { name: 'Safety' }).click();
  await expect(popup.getByRole('tab', { name: 'Safety', selected: true })).toBeVisible();
  await expect(popup.getByRole('tab', { name: 'Connection', selected: false })).toBeVisible();
  await popup.locator('#close-prefs').click();
  await popup.locator('#open-site').click();
  await popup.getByRole('tab', { name: 'Broken?' }).click();
  await expect(popup.locator('#rule-list input').first()).toBeAttached();
  const snap = await popup.locator('[data-spanel=broken]').ariaSnapshot();
  expect(snap.split('\n').filter((l) => /- (checkbox|combobox)( \[|:|$)/.test(l))).toEqual([]);
});

test('popup: on and off look different in a Windows contrast theme', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const popup = await popupFor(context, extensionId, await open(context));
  await popup.emulateMedia({ forcedColors: 'active' });
  const looks = async (box, input) => {
    const out = [];
    for (const on of [true, false]) {
      await popup.locator(input).evaluate((e, v) => { e.checked = v; }, on);
      await popup.waitForTimeout(400); // it slides
      out.push(await popup.locator(box).screenshot());
    }
    return out[0].equals(out[1]);
  };
  expect(await looks('label:has(#site-protect) .switch', '#site-protect')).toBe(false);
  expect(await looks('.track', '#enabled')).toBe(false);
  await popup.locator('#open-prefs').click();
  const colour = (v) => popup.locator(`#vpn-type [data-v=${v}]`).evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await colour('system')).not.toBe(await colour('none'));
});

test('popup: white text on blue is readable (4.5 to 1)', async ({ page }) => {
  await page.goto(`${ORIGIN}/test/popup-preview.html`);
  const worst = await page.evaluate(() => {
    const lum = (c) => c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    document.querySelector('#reload-tab').classList.add('due');
    document.querySelector('#reload-tab').style.transition = 'none';
    const out = [];
    for (const e of document.querySelectorAll('.tiles button.on, .seg button.on, #reload-tab')) {
      const s = getComputedStyle(e);
      const colours = (s.backgroundImage === 'none' ? s.backgroundColor : s.backgroundImage).match(/rgb\([^)]*\)/g).map((x) => x.match(/\d+/g).map(Number));
      for (const c of colours) out.push(1.05 / (lum(c) + 0.05));
    }
    return out;
  });
  expect(worst.length).toBeGreaterThan(2);
  expect(Math.min(...worst)).toBeGreaterThanOrEqual(4.5);
});

test('popup: while sites are blocked it doesn\'t offer to reload an open page', async ({ alibi, context, extensionId }) => {
  const page = await open(context); // from before the VPN: an old tab
  await onVpn(alibi);
  await exit(alibi.worker, OTHER);
  await alibi.call({ type: 'refreshGeo' });
  await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(true);
  const popup = await popupFor(context, extensionId, page);
  await popup.waitForTimeout(600);
  await expect(popup.locator('#reload-text')).toHaveText('Reload once the VPN is back');
  await expect(popup.locator('#reload-tab')).toBeDisabled();
  await expect(popup.locator('#reload-tab')).not.toHaveClass(/due/);
  // the fixes for a broken site don't take the page away either
  let loads = 0;
  page.on('load', () => { loads++; });
  await popup.locator('#open-site').click();
  await popup.getByRole('tab', { name: 'Broken?' }).click();
  await popup.locator('#fix-next').click();
  await expect(popup.locator('#fix-sub')).toHaveText('Saved. Reload the tab once the VPN is back.');
  await page.waitForTimeout(500);
  expect(loads).toBe(0);
  expect(await page.title()).toBe('Alibi e2e page');
  await popup.locator('#close-site').click();
  await popup.locator('#open-details').click(); // Allow for now
  await expect(popup.locator('#reload-tab')).toBeEnabled();
});

test('popup: turning Alibi or a shield off for a site says that the tab needs a reload', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const page = await open(context);
  let popup = await popupFor(context, extensionId, page);
  await expect(popup.locator('#fact-rtc')).toHaveText('VPN address only');
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab');
  await popup.locator('label:has(#site-protect)').click();
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab to apply');
  await expect(popup.locator('#reload-tab')).toHaveClass(/due/);
  await popup.locator('label:has(#site-protect)').click();
  await popup.close();
  popup = await popupFor(context, extensionId, page);
  await popup.locator('#open-site').click();
  await popup.getByRole('tab', { name: 'Broken?' }).click();
  await popup.locator('#rule-list li', { hasText: 'Canvas' }).locator('.switch').click();
  await expect(popup.locator('#fix-sub')).toContainText('Reload the tab');
  await expect(popup.locator('#reload-tab-3')).toHaveClass(/due/);
  const loaded = page.waitForEvent('load');
  await popup.locator('#reload-tab-3').click();
  await loaded;
  await expect(popup.locator('#reload-tab-3')).not.toHaveClass(/due/);
  await expect(popup.locator('#fix-sub')).not.toContainText('Reload the tab');
});

// ---------------- quiet, and small ----------------
test('a settings file loaded with "No VPN" asks nobody for the address', async ({ alibi }) => {
  await exit(alibi.worker, VPN);
  await alibi.set({ vpn: { type: 'none' } });
  await alibi.worker.evaluate(() => { globalThis.asked = 0; });
  const { settings } = await alibi.state();
  await alibi.call({ type: 'restoreSettings', text: JSON.stringify(makeBackup({ ...settings, canvasMode: 'blank' }, { version: '1' })) });
  await alibi.worker.evaluate(() => new Promise((r) => { setTimeout(r, 1500); }));
  expect((await alibi.state()).settings.canvasMode).toBe('blank'); // it was loaded
  expect(await alibi.worker.evaluate(() => globalThis.asked)).toBe(0);
});

test('the background forgets the security policies of frames that are gone', async ({ alibi, context }) => {
  await alibi.worker.evaluate(() => {
    const { set } = Map.prototype;
    Map.prototype.set = function (k, v) { if (typeof k === 'string' && /^\d+\/\d+$/.test(k) && Array.isArray(v)) globalThis.kept = this; return set.call(this, k, v); };
  });
  // a real server: extensions don't hear about answers that Playwright makes up
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': 'img-src *' }); r.end('<p>x'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const url = `http://localhost:${server.address().port}/`;
  const page = await open(context, url);
  const size = () => alibi.worker.evaluate(() => (globalThis.kept ? globalThis.kept.size : -1));
  await page.evaluate(async () => {
    for (let i = 0; i < 230; i++) {
      const f = document.createElement('iframe');
      const l = new Promise((r) => { f.onload = r; });
      f.src = `/f?${i}`;
      document.body.append(f);
      await l;
      f.remove();
    }
  });
  const before = await size();
  expect(before).toBeGreaterThan(0);
  expect(before).toBeLessThanOrEqual(200);
  await page.goto(`${url}next`);
  await expect.poll(size, { timeout: 5000 }).toBe(1); // only the new page
  server.closeAllConnections();
  server.close();
});

// ---------------- answers a site can compare ----------------
test('fonts: document.fonts doesn\'t tell a hidden font from one that isn\'t there', async ({ alibi, context }) => {
  // as if this computer had them; Webdings is on every Windows, so here it has to look missing too
  await alibi.worker.evaluate(() => {
    const real = chrome.fontSettings.getFontList.bind(chrome.fontSettings);
    chrome.fontSettings.getFontList = async () => [...(await real()), ...['Algerian', 'Bell MT'].map((n) => ({ fontId: n, displayName: n }))];
  });
  await alibi.set({ deferToBrave: false, persona: { tier: 'mid' } });
  expect((await alibi.state()).addedFonts).toEqual(expect.arrayContaining(['Algerian', 'Bell MT']));
  const page = await open(context);
  const got = await page.evaluate(async () => {
    const events = [];
    for (const k of ['loading', 'loadingdone', 'loadingerror']) document.fonts.addEventListener(k, (e) => events.push(k + e.fontfaces.map((f) => f.family)));
    const all = {};
    for (const n of ['Algerian', 'Bell MT', 'No Such Font', 'Segoe UI']) {
      const s = document.createElement('span');
      s.style.fontFamily = `"${n}"`;
      s.textContent = 'x\u{10FFFD}';
      document.body.append(s);
      void s.offsetWidth;
      const load = (...a) => document.fonts.load(`16px "${n}"`, ...a).then((l) => [Array.isArray(l), l.length], String);
      all[n] = JSON.stringify([document.fonts.check(`16px "${n}"`), document.fonts.check(`16px "${n}"`, '\u{10FFFD}'), await load(), await load('\u{10FFFD}'), await load('x\u{10FFFD}')]);
    }
    await new Promise((r) => { setTimeout(r, 300); });
    // a page's own web font still loads, and is given back
    const own = new FontFace('Algerian', 'local("Arial"), local("DejaVu Sans"), local("Liberation Sans")');
    document.fonts.add(own);
    return { all, events, size: document.fonts.size, own: (await document.fonts.load('16px Algerian', 'x')).map((f) => f === own), native: /\[native code\]/.test(document.fonts.load.toString()) };
  });
  expect(new Set(Object.values(got.all)).size, JSON.stringify(got.all)).toBe(1);
  expect(got.all.Algerian).toBe('[true,true,[true,0],[true,0],[true,0]]');
  expect(got).toMatchObject({ events: [], size: 1, own: [true], native: true });
});

test('a worker whose file isn\'t there: a plain event, and nothing on the page', async ({ alibi, context }) => {
  await alibi.state();
  const page = await open(context);
  const got = await page.evaluate(async () => {
    const seen = [];
    window.addEventListener('error', (e) => seen.push(`page: ${e.message}`));
    const start = (url, opts) => new Promise((r) => {
      const w = new Worker(url, opts);
      let n = 0;
      let first;
      const note = (e) => { n++; first = first || [e.constructor.name, e.type, e.message === undefined, e.cancelable, e.target === w]; setTimeout(() => r([...first, n]), 300); };
      w.addEventListener('error', note, true);
      w.onmessage = (e) => r(e.data);
    });
    const missing = await start('/no-such-worker.js');
    const broken = await start(URL.createObjectURL(new Blob(['\nthrow new Error("mine")'])));
    // its own importScripts fails: that is an error like any other
    const inner = await start(URL.createObjectURL(new Blob([`\nimportScripts("${location.origin}/no-such-part.js")`])));
    return { missing, broken: broken[0], inner: inner[0], seen: seen.length, text: seen.join() };
  });
  expect(got.missing).toEqual(['Event', 'error', true, true, true, 1]);
  expect([got.broken, got.inner]).toEqual(['ErrorEvent', 'ErrorEvent']);
  expect(got.seen).toBe(2); // the two that ran
  expect(got.text).not.toContain('no-such-worker');
});

test('the same for a worker a page starts right away, before Alibi knows its policy', async ({ alibi, context }) => {
  await alibi.state();
  const server = http.createServer((q, r) => {
    const html = q.url.startsWith('/p');
    r.writeHead(html ? 200 : 404, { 'content-type': 'text/html' });
    r.end(html ? `<script>window.seen = []; addEventListener('error', (e) => seen.push('page ' + e.message));
      const w = new Worker('/missing.js'); for (const c of [true, false]) w.addEventListener('error', (e) => seen.push(e.constructor.name), c); w.onerror = () => seen.push('on');</script>` : 'no');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    for (let i = 0; i < 6; i++) {
      const page = await open(context, `http://localhost:${server.address().port}/p${i}`);
      await expect.poll(() => page.evaluate(() => window.seen.length), { timeout: 10_000 }).toBeGreaterThan(0);
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => window.seen), `load ${i}`).toEqual(['Event', 'Event', 'on']);
      await page.close();
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('another system chosen: a microphone in use has the name it has in the list', async ({ alibi, context }) => {
  const own = await alibi.worker.evaluate(() => navigator.userAgent.includes('Macintosh'));
  await alibi.set({ deferToBrave: false, persona: { os: own ? 'windows' : 'macos' } });
  await context.grantPermissions(['camera', 'microphone'], { origin: ORIGIN });
  const page = await open(context);
  const got = await page.evaluate(async () => {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    const list = (await navigator.mediaDevices.enumerateDevices()).map((d) => d.label);
    const c = document.createElement('canvas');
    c.getContext('2d');
    const drawn = c.captureStream().getVideoTracks()[0];
    const tracks = s.getTracks();
    const before = tracks.map((t) => t.label);
    const clones = tracks.map((t) => t.clone().label);
    tracks.forEach((t) => t.stop());
    return { list, before, clones, after: tracks.map((t) => t.label), drawn: drawn.label };
  });
  for (const l of [...got.before, ...got.clones, ...got.after]) expect(got.list).toContain(l);
  expect([...got.list, ...got.before, ...got.after].join()).not.toMatch(/fake/i); // the test browser's real names
  expect(got.list).not.toContain(got.drawn);
});

test('location blocked: the permission says so too, in workers as well', async ({ alibi, context }) => {
  await alibi.set({ vpn: { type: 'none', geolocation: 'block' } });
  const page = await open(context);
  const got = await page.evaluate(async () => {
    const ask = async (name) => (await navigator.permissions.query({ name })).state;
    const w = new Worker(URL.createObjectURL(new Blob(['navigator.permissions.query({ name: "geolocation" }).then((s) => postMessage(s.state))'])));
    return [await ask('geolocation'), await new Promise((r) => { w.onmessage = (e) => r(e.data); }), await ask('notifications') !== undefined];
  });
  expect(got).toEqual(['denied', 'denied', true]);
});

test('a call\'s own description is the same object each time', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  expect(await page.evaluate(async () => {
    const pc = new RTCPeerConnection();
    pc.addTransceiver('audio');
    pc.createDataChannel('x');
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((r) => { setTimeout(r, 1000); });
    const out = [pc.localDescription === pc.localDescription, pc.pendingLocalDescription === pc.pendingLocalDescription, /candidate:\S+ \d+ \S+ \d+ (?:192\.168|10)\./.test(pc.localDescription.sdp)];
    pc.close();
    return out;
  })).toEqual([true, true, false]);
});

test('another language: every part of Intl names it like a browser in that language', async ({ alibi, context }) => {
  const read = () => {
    const out = {};
    for (const n of ['DateTimeFormat', 'NumberFormat', 'Collator', 'PluralRules', 'RelativeTimeFormat', 'ListFormat', 'Segmenter']) {
      const L = (...a) => new Intl[n](...a).resolvedOptions().locale;
      out[n] = [L(), L(undefined), L([]), L('de-DE'), L('de'), L('fr-FR'), L(['pt-BR'])];
    }
    out.called = Intl.Collator().resolvedOptions().locale;
    out.sub = new (class extends Intl.Collator {})().resolvedOptions().locale;
    out.keys = [Object.keys(new Intl.Collator().resolvedOptions()).join(), Object.keys(new Intl.PluralRules().resolvedOptions()).join()];
    return out;
  };
  const browser = await chromium.launch(process.env.ALIBI_BROWSER ? { executablePath: process.env.ALIBI_BROWSER } : { channel: 'chromium' });
  try {
    for (const lang of ['de-DE', 'ja-JP', 'pt-BR']) {
      await alibi.set({ persona: { languages: lang } });
      const page = await open(context);
      const [got, want] = [await page.evaluate(read), await (await (await browser.newContext({ locale: lang })).newPage()).evaluate(read)];
      expect(got, lang).toEqual(want);
    }
  } finally { await browser.close(); }
});

test('known limit: an error can show the text of Alibi\'s own functions, but no real value in it', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const { real } = await alibi.state();
  const page = await open(context);
  const texts = await page.evaluate(() => {
    const out = [];
    for (const f of [Node.prototype.appendChild, HTMLCanvasElement.prototype.toDataURL, Date.prototype.getHours, WebGLRenderingContext.prototype.getParameter]) {
      try { Reflect.construct(f, []); } catch (e) { out.push(e.message); }
    }
    return out.join('\n');
  });
  expect(texts).toContain('is not a constructor');
  for (const v of [real.timezone, real.gpu && real.gpu.renderer].filter(Boolean)) expect(texts).not.toContain(v);
});
