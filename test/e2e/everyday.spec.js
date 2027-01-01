// What people run into on an ordinary day: the check while Alibi is off, typed text, the keyboard, contrast themes,
// and small answers a site could compare.
import { chromium } from '@playwright/test';
import http from 'node:http';
import { test, expect, ORIGIN, launch, enableUserScripts } from './fixtures.js';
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

test('setup page and popup agree on what the VPN shield does', async ({ alibi, context, extensionId }) => {
  const page = await open(context);
  const read = async () => {
    const setup = await open(context, `chrome-extension://${extensionId}/welcome.html`);
    await expect(setup.locator('#off-status')).not.toHaveText('');
    const popup = await popupFor(context, extensionId, page);
    const out = [await setup.locator('#vpn-status').textContent(), await setup.locator('#off-status').textContent(), await popup.locator('#fact-geo').textContent()];
    await setup.close();
    await popup.close();
    return out.map((x) => x.split(/[.:] /)[0]);
  };
  await onVpn(alibi, { connection: { auto: false, onDrop: 'block' } });
  expect(await read()).toEqual(['VPN recognised', 'On', 'Near your VPN']);
  await exit(alibi.worker, OTHER);
  await alibi.call({ type: 'refreshGeo' });
  expect((await read()).slice(0, 2)).toEqual(['You’re in Germany without a VPN Alibi knows, so sites are blocked', 'On']);
  await alibi.worker.evaluate(async () => { await chrome.storage.session.set({ dropOverride: true }); await globalThis.alibi.rebuild('allow for now'); });
  expect(await read()).toEqual(['Sites see you in Germany', 'Starts once Alibi has seen your VPN', 'Near this network']);
  await alibi.set({ vpn: { type: 'system', provider: 'manual', manualCountry: 'JP' } });
  expect(await read()).toEqual(['You picked Japan', 'Not with a country picked by hand', 'Near the country you picked']);
  await alibi.set({ excludedSites: ['localhost'] });
  expect((await read())[2]).toBe('Real'); // off for this site
});

// ---------------- typed text ----------------
const EDITOR = `<title>e</title><textarea id=t></textarea><input id=framework><div id=r contenteditable style="min-height:40px"></div><button id=b>Bold</button><select id=s><option>a<option>b</select><select id=many multiple size=3><option>a<option>b</select><input type=checkbox id=c><input type=range id=slide><input id=full value=abc><canvas id=drawn tabindex=0 width=90 height=30></canvas><div id=host></div>
<script>const f = document.querySelector('#framework'); f.oninput = () => { f.defaultValue = f.value; };
if (window.EditContext) document.querySelector('#drawn').editContext = new EditContext();
document.querySelector('#host').attachShadow({ mode: 'closed' }).innerHTML = '<textarea style="width:200px;height:50px"></textarea>';</script>`;
for (const [where, type] of Object.entries({
  'a text field': (p) => p.locator('#t').fill('half a letter'),
  'a list or a box, picked by hand': async (p) => { await p.locator('#s').focus(); await p.keyboard.press('ArrowDown'); await p.locator('#c').click(); },
  'a list that shows several lines': async (p) => { await p.locator('#many option').nth(1).click(); await p.locator('#b').click(); },
  'an editor that draws its text itself': async (p) => { await p.locator('#drawn').focus(); await p.keyboard.type('half a letter'); await p.evaluate(() => { const e = document.querySelector('#drawn').editContext; if (!e.text) e.updateText(0, 0, 'half a letter'); }); },
  'a field whose script copies the text to defaultValue': async (p) => { await p.locator('#framework').click(); await p.keyboard.type('half a letter'); await p.locator('#b').click(); },
  'an editor with only a picture': async (p) => { await p.locator('#r').click(); await p.evaluate(() => document.execCommand('insertImage', false, 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=')); await p.locator('#b').click(); },
  'a slider, moved with the keyboard': async (p) => { await p.locator('#slide').focus(); await p.keyboard.press('ArrowRight'); await p.locator('#b').click(); },
  'a field that was emptied, whose script copies the text to defaultValue': async (p) => { await p.locator('#framework').click(); await p.keyboard.type('a'); await p.keyboard.press('Backspace'); await p.locator('#b').click(); },
  'a field that was emptied': async (p) => { await p.locator('#full').fill(''); await p.locator('#b').click(); },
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

for (const noted of [true, false]) {
  test(`"Reload in background" leaves the answer to a form alone${noted ? '' : ', also when it was sent before an update'}`, async () => {
    // as people have it: Playwright turns off the browser's question whether to send a form again
    const context = await launch('', [], ['--disable-prompt-on-repost']);
    const got = [];
    const server = http.createServer((q, r) => {
      if (q.url !== '/favicon.ico') got.push(`${q.method} ${q.url}`);
      r.writeHead(200, { 'content-type': 'text/html' });
      r.end(q.url === '/holder' ? '<iframe src=/form></iframe>' : q.method === 'POST' ? '<h1>paid</h1>' : '<form method=post action=/pay><button>pay</button></form><h1>nothing</h1>');
    });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const site = `http://localhost:${server.address().port}`;
    try {
      const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
      const page = await open(context, `${site}/form`); // before Alibi can run: without a reload it can't follow
      await page.locator('button').click();
      await page.waitForURL('**/pay');
      const holder = await open(context, `${site}/holder`); // the same in a frame, like a payment's
      await holder.frameLocator('iframe').locator('button').click();
      await expect(holder.frameLocator('iframe').locator('h1')).toHaveText('paid');
      const plain = await open(context, `${site}/plain`);
      await enableUserScripts(context, worker.url().split('/')[2]);
      await expect.poll(() => worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('form:')).length)).toBe(1);
      if (!noted) await worker.evaluate(async () => chrome.storage.session.remove(Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('form:'))));
      await (await open(context, 'about:blank')).bringToFront();
      const before = got.length;
      await exit(worker, VPN2);
      const call = (m) => worker.evaluate((x) => globalThis.alibi.handle(x), m);
      await call({ type: 'saveSettings', patch: { deferToBrave: false, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'browse', onExitChange: 'reload' } } });
      await call({ type: 'refreshGeo' });
      await expect.poll(() => got.slice(before), { timeout: 10_000 }).toContain('GET /plain');
      await plain.waitForTimeout(5000);
      expect(got.slice(before)).not.toContain('GET /holder');
      expect(got.filter((x) => x.includes('/pay'))).toEqual(['POST /pay', 'POST /pay']);
      await expect(page.locator('h1')).toHaveText('paid');
    } finally {
      await context.close();
      server.closeAllConnections();
      server.close();
    }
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
  const due = () => alibi.worker.evaluate(() => chrome.storage.session.get('due').then((r) => Object.values(r.due || {})[0] || 0));
  const earlier = await due();
  await popup.locator('#rule-list li', { hasText: 'Canvas' }).locator('.switch').click();
  await expect(popup.locator('#fix-sub')).toContainText('Reload the tab');
  await expect(popup.locator('#reload-tab-3')).toHaveClass(/due/);
  await expect.poll(due).toBeGreaterThan(earlier); // the shield is off now: a page loaded before that would still have it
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

test('fonts: no text is as wide as the stand-in of a hidden font, and the list and errors are the browser\'s own', async ({ alibi, context }) => {
  await alibi.worker.evaluate(() => {
    const real = chrome.fontSettings.getFontList.bind(chrome.fontSettings);
    chrome.fontSettings.getFontList = async () => [...(await real()), ...['Algerian', 'Bell MT'].map((n) => ({ fontId: n, displayName: n }))];
  });
  await alibi.set({ deferToBrave: false, persona: { tier: 'mid' } });
  expect((await alibi.state()).addedFonts).toEqual(expect.arrayContaining(['Algerian', 'Bell MT']));
  const page = await open(context);
  const got = await page.evaluate(async () => {
    const cx = document.createElement('canvas').getContext('2d');
    const sizes = (name) => ['\u{10FFFD}', '\uD800', 'a\uD800b', '\uDC00', '\uFFFD', '\u{F0000}', '\0', 'abc', '\u200B'].map((t) => {
      const s = document.createElement('span');
      s.style.cssText = `font:40px "${name}",monospace;position:absolute`;
      s.textContent = t;
      document.body.append(s);
      cx.font = `40px "${name}",monospace`;
      const r = s.getBoundingClientRect();
      s.remove();
      return [r.width, r.height, cx.measureText(t).width].map((x) => x.toFixed(1)).join('/');
    }).join(' ');
    const f = document.createElement('iframe');
    document.body.append(f);
    let read = 0;
    const own = Object.getOwnPropertyDescriptor(Array.prototype, 'constructor');
    Object.defineProperty(Array.prototype, 'constructor', { configurable: true, get() { read++; return own.value; } });
    await document.fonts.load('16px Algerian');
    Object.defineProperty(Array.prototype, 'constructor', own);
    const list = await f.contentDocument.fonts.load('16px Algerian');
    return { sizes: ['Algerian', 'Bell MT', 'No Such Font'].map(sizes), read, frames: list instanceof f.contentWindow.Array, error: await document.fonts.load().catch((e) => `${e.name} ${/alibi/i.test(e.stack)}`) };
  });
  expect(got.sizes[0]).toBe(got.sizes[2]);
  expect(got.sizes[1]).toBe(got.sizes[2]);
  expect(got).toMatchObject({ read: 0, frames: true, error: 'TypeError false' });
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
  const browser = await chromium.launch(process.env.ALIBI_BROWSER ? { executablePath: process.env.ALIBI_BROWSER, args: ['--disable-features=msWindowTabManagerPublic'] } : { channel: 'chromium' });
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

test('another system chosen: a site gets the extra details only once it asked, and never the real ones', async ({ alibi, context }) => {
  const os = process.platform === 'darwin' ? 'windows' : 'macos';
  const got = [];
  const names = ['platform', 'platform-version', 'arch', 'bitness', 'model', 'wow64'];
  const server = http.createServer((q, r) => {
    got.push([q.url, Object.fromEntries(names.map((n) => [n, q.headers[`sec-ch-ua-${n}`]]).filter(([, v]) => v !== undefined))]);
    r.setHeader('content-type', 'text/html');
    if (q.url.startsWith('/ask')) r.setHeader('accept-ch', 'Sec-CH-UA-Platform-Version, Sec-CH-UA-Arch');
    r.end('<!doctype html><title>x</title>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const at = `http://localhost:${server.address().port}`;
  const last = (url) => got.filter(([u]) => u === url).at(-1)[1];
  try {
    await alibi.set({ deferToBrave: false, persona: { os } });
    const page = await context.newPage();
    await page.goto(`${at}/plain`);
    expect(Object.keys(last('/plain'))).toEqual(['platform']);
    const told = await page.evaluate(() => navigator.userAgentData.getHighEntropyValues(['platformVersion', 'architecture']));
    await page.goto(`${at}/ask`);
    expect(Object.keys(last('/ask'))).toEqual(['platform']);
    const want = { platform: `"${told.platform}"`, 'platform-version': `"${told.platformVersion}"`, arch: `"${told.architecture}"` };
    await expect.poll(async () => { await page.goto(`${at}/again`); return last('/again'); }).toEqual(want);
    await page.evaluate(() => fetch('/fetched'));
    expect(last('/fetched')).toEqual(want);
    await page.goto(`http://127.0.0.1:${server.address().port}/other`); // another site, which didn't ask
    expect(Object.keys(last('/other'))).toEqual(['platform']);
    // While a private window is open, none; and a visit there is forgotten. (The windows are only claimed here.)
    const ask = async (url, when) => { await page.goto(`${at}${url}`); await page.waitForTimeout(500); await page.goto(`${at}${when}`); return Object.keys(last(when)); };
    await alibi.worker.evaluate(async () => {
      globalThis.real = [chrome.windows.getAll, chrome.tabs.get];
      chrome.windows.getAll = async () => [{ incognito: true }];
      chrome.tabs.get = async (id) => ({ ...await globalThis.real[1].call(chrome.tabs, id), incognito: true });
      await globalThis.alibi.rebuild('test');
    });
    expect(await ask('/ask', '/while')).toEqual(['platform']);
    await alibi.worker.evaluate(async () => {
      [chrome.windows.getAll, chrome.tabs.get] = globalThis.real;
      await chrome.storage.session.remove('asked');
      await globalThis.alibi.rebuild('test');
    });
    expect(await ask('/plain', '/after')).toEqual(['platform']);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('error reports name the page\'s own file and line, not Alibi', async ({ alibi, context }) => {
  await alibi.state();
  const page = await context.newPage();
  const site = 'http://localhost:8765/errors';
  await context.route(`${site}/**`, (r) => {
    const u = new URL(r.request().url()).pathname;
    if (u.endsWith('/w.js')) return r.fulfill({ contentType: 'text/javascript', body: `onerror = (...a) => { postMessage(['handler', a[1], a[2]]); };\naddEventListener('error', (e) => postMessage(['event', e.filename, e.lineno]));\nonmessage = () => {\n  new OffscreenCanvas(1, 1).getContext('2d').getImageData(0, 0, 0, 0);\n};` });
    if (u.endsWith('/t.js')) return r.fulfill({ contentType: 'text/javascript', body: `setTimeout(() => document.body.appendChild(null));\nsetTimeout(() => { null.x; }, 50);\nsetTimeout(() => {\n  Error.prepareStackTrace = (e, s) => s.length;\n  document.body.appendChild(null);\n}, 100);` });
    return r.fulfill({ contentType: 'text/html', body: `<!doctype html><body><script>
      window.out = [];
      const mine = function (...a) { out.push(['handler', a[1], a[2], a[3], a.length === 5 && window.onerror === mine && document.body.onerror === mine, /alibi/i.test(String(new Error().stack))]); };
      window.onerror = mine;
      addEventListener('error', (e) => out.push(['event', e.filename, e.lineno, e.colno]));
      const made = new ErrorEvent('error', { filename: 'alibi-core.js', lineno: 7 });
      window.written = [made.filename, made.lineno];
      </script><script src="t.js"></script></body>` });
  });
  await page.goto(`${site}/page`);
  await expect.poll(() => page.evaluate(() => out.length)).toBe(6);
  const t = `${site}/t.js`;
  expect(await page.evaluate(() => out)).toEqual([
    ['handler', t, 1, 32, true, false], ['event', t, 1, 32],
    ['handler', t, 2, 25, true, false], ['event', t, 2, 25],
    ['handler', t, 5, 17, true, false], ['event', t, 5, 17],
  ]);
  expect(await page.evaluate(() => written)).toEqual(['alibi-core.js', 7]); // what a page wrote itself stays: it could compare
  const got = await page.evaluate(async () => {
    const all = [];
    const w = new Worker('w.js');
    w.onmessage = (e) => all.push(e.data);
    w.onerror = (e) => { all.push(['page', e.filename]); };
    w.postMessage(0);
    await new Promise((r) => { setTimeout(r, 1500); });
    return all;
  });
  const own = `${site}/w.js`;
  expect(got.sort()).toEqual([['event', own, 4], ['handler', own, 4], ['page', own]]);
});

test('Norwegian: every kind of Intl names the language the same way', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Europe/Oslo', languages: 'nb-NO,nb' } });
  const page = await open(context);
  const got = await page.evaluate(() => ['DateTimeFormat', 'NumberFormat', 'Collator', 'PluralRules', 'RelativeTimeFormat', 'ListFormat', 'Segmenter'].map((n) => [new Intl[n]().resolvedOptions().locale, new Intl[n]('de').resolvedOptions().locale].join()));
  expect(new Set(got)).toEqual(new Set(['nb-NO,de']));
});

test('a call\'s description never keeps the address of the VPN server before', async ({ alibi, context }) => {
  await onVpn(alibi, { connection: { onExitChange: 'mark' } });
  const page = await open(context);
  await page.evaluate(async (ip) => {
    const pc = window.pc = new RTCPeerConnection();
    pc.createDataChannel('x');
    const o = await pc.createOffer();
    await pc.setLocalDescription({ type: 'offer', sdp: `${o.sdp}a=candidate:1 1 udp 1677729535 ${ip} 50000 typ srflx raddr 0.0.0.0 rport 0 generation 0\r\n` });
  }, VPN.ip);
  const says = () => page.evaluate((ip) => pc.localDescription.sdp.includes(ip), VPN.ip);
  expect(await says()).toBe(true); // the exit of now: a call needs it
  await exit(alibi.worker, VPN2);
  await alibi.call({ type: 'refreshGeo' });
  await expect.poll(says).toBe(false);
});

// ---------------- the reviews of 2.3.4 ----------------
test('"Reload all" leaves typed text in the tab in use alone, and one that doesn\'t answer', async ({ alibi, context }) => {
  await context.route('http://editor.test/**', (r) => r.fulfill({ contentType: 'text/html', body: EDITOR }));
  const [busy, empty, front] = [await open(context, 'http://editor.test/busy'), await open(context, 'http://editor.test/empty'), await open(context, 'http://editor.test/front')];
  const loads = { busy: 0, empty: 0, front: 0 };
  busy.on('load', () => { loads.busy++; });
  empty.on('load', () => { loads.empty++; });
  front.on('load', () => { loads.front++; });
  await busy.locator('#t').fill('half a letter');
  await front.locator('#t').fill('half a letter');
  await front.bringToFront();
  busy.evaluate(() => { const end = Date.now() + 9000; while (Date.now() < end); }).catch(() => {});
  await exit(alibi.worker, VPN2);
  await alibi.set({ deferToBrave: false, vpn: { type: 'system', provider: 'offline' }, connection: { onDrop: 'browse', onExitChange: 'all' } });
  await alibi.call({ type: 'refreshGeo' });
  await expect.poll(() => loads.empty, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await badge(alibi.worker, 'http://editor.test/busy'))[0], { timeout: 20_000 }).toBe('OLD');
  await expect.poll(() => busy.locator('#t').inputValue(), { timeout: 20_000 }).toBe('half a letter');
  expect(await front.locator('#t').inputValue()).toBe('half a letter');
  expect([loads.busy, loads.front]).toEqual([0, 0]);
});

test('popup by keyboard: a shield switched under "Broken?" and "Your fake device" keep the focus', async ({ alibi, context, extensionId }) => {
  await onVpn(alibi);
  const popup = await popupFor(context, extensionId, await open(context));
  const at = () => popup.evaluate(() => document.activeElement.id || document.activeElement.getAttribute('aria-label'));
  await popup.locator('#open-identity').focus();
  await popup.keyboard.press('Enter');
  await expect.poll(at).toBe('close-prefs');
  await popup.keyboard.press('Enter');
  await expect.poll(at).toBe('open-identity');
  await popup.locator('#open-site').click();
  await popup.getByRole('tab', { name: 'Broken?' }).click();
  const canvas = popup.locator('#rule-list').getByRole('checkbox', { name: 'Canvas' });
  await canvas.focus();
  await popup.keyboard.press('Space');
  await expect(canvas).not.toBeChecked();
  await expect.poll(at).toBe('Canvas');
  // the VPN goes and comes back while this is open: the advice follows
  await expect(popup.locator('#fix-sub')).toContainText('with the arrow above');
  await exit(alibi.worker, OTHER);
  await alibi.call({ type: 'refreshGeo' });
  await expect(popup.locator('#fix-sub')).toContainText('once the VPN is back');
  await exit(alibi.worker, VPN);
  await alibi.call({ type: 'refreshGeo' });
  await expect(popup.locator('#fix-sub')).toContainText('with the arrow above');
  await expect.poll(at).toBe('Canvas');
});

test('check: Alibi rests because the VPN is off, and says so', async () => {
  const { whyNotHere } = await import('../../lib/sitecheck.js');
  const settings = { enabled: true, excludedSites: [] };
  for (const mode of ['home', 'dropped']) expect(whyNotHere({ settings, status: { mode } }, 'a.test')).toBe('Alibi rests while your VPN is off.');
});

/** As if this computer had two more fonts. */
const addFonts = (worker) => worker.evaluate(() => {
  const real = chrome.fontSettings.getFontList.bind(chrome.fontSettings);
  chrome.fontSettings.getFontList = async () => [...(await real()), ...['Algerian', 'Bell MT'].map((n) => ({ fontId: n, displayName: n }))];
});

test('fonts: the first page of a frame or a popup has the stand-ins too, and no other window\'s functions show them', async ({ alibi, context }) => {
  await addFonts(alibi.worker);
  await alibi.set({ deferToBrave: false });
  const site = 'http://localhost:8765/fonts';
  await context.route(`${site}/**`, (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><body>${r.request().url().endsWith('/page') ? '<iframe src="/fonts/inner"></iframe>' : 'x'}` }));
  const page = await context.newPage();
  await page.goto(`${site}/page`);
  const popup = context.waitForEvent('page');
  await page.evaluate(() => { window.w = open('/fonts/popup'); });
  await (await popup).waitForLoadState();
  /** How many there are really: the extension's side of the page has the browser's own functions. */
  const really = () => alibi.worker.evaluate(async (u) => {
    const out = {};
    for (const t of await chrome.tabs.query({ url: `${u}/*` })) {
      for (const x of await chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, func: () => [location.pathname, document.fonts.size] })) if (x.result[0] !== 'blank') out[x.result[0]] = x.result[1];
    }
    return out;
  }, site);
  const n = (await alibi.worker.evaluate(() => chrome.storage.session.get('addedFonts'))).addedFonts.length;
  expect(n).toBeGreaterThanOrEqual(2);
  expect(await really()).toEqual({ '/fonts/page': n, '/fonts/inner': n, '/fonts/popup': n });
  const got = await page.evaluate(() => {
    const f = document.querySelector('iframe').contentWindow;
    const empty = document.body.appendChild(document.createElement('iframe')).contentWindow;
    const sizeOf = Object.getOwnPropertyDescriptor(empty.FontFaceSet.prototype, 'size').get;
    const before = [document, f.document, window.w.document].map((d) => sizeOf.call(d.fonts));
    empty.FontFaceSet.prototype.clear.call(document.fonts);
    empty.frameElement.remove();
    return { before, after: document.fonts.size, listed: [...f.document.fonts].length };
  });
  expect(got).toEqual({ before: [0, 0, 0], after: 0, listed: 0 });
  expect(await really()).toEqual({ '/fonts/page': n, '/fonts/inner': n, '/fonts/popup': n });
});

test('fonts: a site\'s own font shows at every weight, also when one of that name is installed and hidden', async ({ alibi, context }) => {
  await addFonts(alibi.worker);
  await alibi.set({ deferToBrave: false });
  const file = Buffer.from(/const BLANK = '([^']+)'/.exec((await import('node:fs')).readFileSync(new URL('../../core/fonts.js', import.meta.url), 'utf8'))[1], 'base64');
  await context.route('http://localhost:8765/own/**', (r) => r.fulfill(r.request().url().includes('.ttf') ? { contentType: 'font/ttf', body: file } : { contentType: 'text/html', body: '<!doctype html><body>x' }));
  const page = await context.newPage();
  await page.goto('http://localhost:8765/own/page');
  const got = await page.evaluate(async () => {
    const out = [];
    for (const [face, use] of [['400', '400'], ['600', '400'], ['300', '400'], ['100 900', '400'], ['100 900', '700'], ['400', '700'], ['400;font-style:italic', '400'], ['400', '400;font-style:italic'], ['400;font-stretch:75%', '400']]) {
      const style = document.head.appendChild(document.createElement('style'));
      style.textContent = `@font-face{font-family:Algerian;src:url(/own/${out.length}.ttf);font-weight:${face}}`;
      const e = document.body.appendChild(document.createElement('span'));
      e.style.cssText = `font:40px Algerian,monospace;font-weight:${use}`;
      e.textContent = 'x';
      void e.offsetWidth;
      await document.fonts.ready;
      out.push([face, use, [...document.fonts][0].status]); // the browser only fetches a font it uses
      style.remove();
      e.remove();
    }
    return out;
  });
  for (const [face, use, status] of got) expect([face, use, status]).toEqual([face, use, 'loaded']);
});

test('a page can\'t read hidden fonts out of its worker, nor where Alibi\'s code is', async ({ alibi, context }) => {
  await addFonts(alibi.worker);
  await alibi.set({ deferToBrave: false });
  const page = await context.newPage();
  await context.route('http://localhost:8765/plain', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>x</title>' }));
  await page.goto('http://localhost:8765/plain');
  const got = await page.evaluate(async () => {
    const seen = (make) => new Promise((r) => { window.onerror = (...a) => { r(a.slice(1, 4)); return true; }; make(); setTimeout(r, 4000, ['none']); });
    const data = 'data:text/javascript,%0A%0Athrow 1';
    const blob = URL.createObjectURL(new Blob(['\n\nthrow 1']));
    const out = { data: await seen(() => new Worker(data)), blob: await seen(() => new Worker(blob)) };
    return { data: [out.data[0] === data, out.data[1]], blob: [out.blob[0] === blob, out.blob[1]] };
  });
  expect(got).toEqual({ data: [true, 3], blob: [true, 3] });
  // Whatever a worker finds out about its own code: the names aren't in it. The real address is what a debugger sees.
  const started = page.waitForEvent('worker');
  await page.evaluate(() => { window.w = new Worker('data:text/javascript,onmessage=()=>{}'); });
  const code = decodeURIComponent((await started).url());
  expect(code).toContain('"seed"'); // it's all there
  expect(code).not.toMatch(/algerian|bell mt/i);
  // nor where the shield for fonts is off
  await alibi.set({ siteRules: { localhost: { fonts: false } } });
  await page.reload();
  const other = page.waitForEvent('worker');
  await page.evaluate(() => { window.w = new Worker('data:text/javascript,onmessage=()=>{}'); });
  const bare = decodeURIComponent((await other).url());
  expect(bare).toContain('"seed"');
  expect(bare).not.toMatch(/algerian|bell mt/i);
});

test('update: a page the version before covered is left alone, with what was typed', async ({ alibi, context }) => {
  await alibi.set({ persona: { timezone: 'Asia/Tokyo' } });
  const page = await open(context);
  await page.evaluate(() => { document.body.innerHTML = '<textarea></textarea>'; window.same = true; });
  await page.locator('textarea').fill('typed');
  // as after an update: this page can't answer any more.
  await alibi.worker.evaluate(() => {
    const real = chrome.scripting.executeScript.bind(chrome.scripting);
    chrome.scripting.executeScript = (o) => (/alibi\.ask|ask\(/.test(String(o.func)) ? Promise.resolve([{ result: null }]) : real(o));
  });
  await alibi.worker.evaluate(() => globalThis.alibi.catchEarlyPages(true));
  expect(await page.evaluate(() => window.same)).toBe(true);
  await expect(page.locator('textarea')).toHaveValue('typed');
});

test('calls that fail later don\'t name Alibi either, and keep the page\'s own lines', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  const got = await page.evaluate(async () => {
    const calls = {
      camera: () => navigator.mediaDevices.getUserMedia({}),
      sound: async () => { const o = new OfflineAudioContext(1, 9, 44100); await o.startRendering(); return o.startRendering(); },
      picture: () => { const c = new OffscreenCanvas(0, 0); c.getContext('2d'); return c.convertToBlob(); },
      key: () => navigator.credentials.get({ publicKey: {} }),
      font: () => document.fonts.load('bad font'),
      offer: () => { const p = new RTCPeerConnection(); p.close(); return p.createOffer(); },
      answer: () => new RTCPeerConnection().createAnswer(),
    };
    const out = {};
    for (const [k, f] of Object.entries(calls)) out[k] = await f().then(() => 'worked', (e) => [typeof e.stack, /alibi/i.test(e.stack), /\n {4}at /.test(e.stack)].join());
    return out;
  });
  // the browser gives the font's error no stack at all
  expect(got).toEqual({ ...Object.fromEntries(['camera', 'sound', 'picture', 'key', 'offer', 'answer'].map((k) => [k, 'string,false,true'])), font: 'undefined,false,false' });
});

test('popup: it still says that the tab needs a reload when it is opened again, until the tab was', async ({ alibi, context, extensionId }) => {
  await alibi.state();
  const page = await open(context);
  let popup = await popupFor(context, extensionId, page);
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab');
  await popup.locator('.row:has(#site-protect)').click();
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab to apply');
  await popup.close();
  popup = await popupFor(context, extensionId, page);
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab to apply');
  await popup.close();
  await page.reload();
  popup = await popupFor(context, extensionId, page);
  await expect(popup.locator('#site-note')).toHaveText('Off for this site');
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab');
});

test('popup: a page it reloaded isn\'t called protected before it has looked at the new one', async ({ alibi, context, extensionId }) => {
  await alibi.state();
  const popup = await popupFor(context, extensionId, await open(context));
  await expect(popup.locator('#site-note')).toHaveText('Protected on this site');
  await popup.locator('#open-site').click();
  await popup.getByRole('tab', { name: 'Broken?' }).click();
  await popup.locator('#fix-off').click();
  await expect.poll(async () => (await alibi.state()).settings.excludedSites).toEqual(['localhost']);
  await popup.waitForTimeout(1500);
  await popup.locator('#close-site').click();
  await popup.locator('label:has(#site-protect)').click();
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab to apply');
  await expect(popup.locator('#site-note')).not.toContainText('Protected on this site');
});

test('a page hears of no error it didn\'t make when it starts a call', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  expect(await page.evaluate(async () => {
    let n = 0;
    Error.prepareStackTrace = (e) => { n++; return String(e); };
    const [a, b] = [new RTCPeerConnection(), new RTCPeerConnection()];
    a.createDataChannel('x');
    await a.setLocalDescription(await a.createOffer());
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer());
    a.close();
    b.close();
    return n;
  })).toBe(0);
});

test('fonts: a web font that gets another name is drawn at once', async ({ alibi, context }) => {
  await addFonts(alibi.worker);
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  const [first, after, plain] = await page.evaluate(async () => {
    const names = ['First Of Mine', 'Second Of Mine'];
    const g = document.createElement('canvas').getContext('2d');
    const shown = (n) => { g.font = `40px "${n}", serif`; return g.font.includes(n); };
    const face = new FontFace(names[0], 'local("Courier New")');
    await face.load();
    document.fonts.add(face);
    const wide = (n) => { shown(n); return g.measureText('iiiiii').width; };
    const one = wide(names[0]);
    face.family = names[1];
    return [one, wide(names[1]), wide('Nowhere At All')];
  });
  expect(first).not.toBe(plain);
  expect(after).toBe(first);
});

test('a covered call that fails in a worker: the page hears the worker\'s own file, also of a module or a blob:', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const code = "\n\nnew Date().toLocaleString('xx-invalid-locale-zzzzzzzzzzzz')";
  await context.route('http://localhost:8765/own/w.js', (r) => r.fulfill({ contentType: 'text/javascript', body: code }));
  const page = await open(context);
  const got = await page.evaluate(async (src) => {
    const hear = (w) => new Promise((r) => { w.onerror = (e) => { e.preventDefault(); r([e.filename, e.lineno]); }; setTimeout(r, 5000, 'none'); });
    const blob = URL.createObjectURL(new Blob([src]));
    const out = [await hear(new Worker('/own/w.js')), await hear(new Worker('/own/w.js', { type: 'module' })), await hear(new Worker(blob))];
    return out.map(([file, line]) => [file === blob ? 'blob' : new URL(file).pathname, line]);
  }, code);
  expect(got).toEqual([['/own/w.js', 1], ['/own/w.js', 1], ['blob', 1]]);
});

test('fonts: one stylesheet font for another in the same moment: the new one is drawn at once', async ({ alibi, context }) => {
  await addFonts(alibi.worker);
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  const [before, after, missing] = await page.evaluate(async () => {
    const face = (n) => { const s = document.createElement('style'); s.textContent = `@font-face{font-family:"${n}";src:local("Courier New")}`; return s; };
    const g = document.createElement('canvas').getContext('2d');
    const wide = (n) => { g.font = `40px "${n}", serif`; return g.measureText('iiiiii').width; };
    const one = document.head.appendChild(face('First Of Mine'));
    await document.fonts.load('40px "First Of Mine"');
    await new Promise((r) => { setTimeout(r, 100); });
    const a = wide('First Of Mine');
    one.remove();
    document.head.append(face('Second Of Mine'));
    wide('Second Of Mine');
    await document.fonts.load('40px "Second Of Mine"');
    g.fillText('x', 0, 0);
    return [a, g.measureText('iiiiii').width, wide('Nowhere At All')];
  });
  expect(before).not.toBe(missing);
  expect(after).toBe(before);
});

test('"Reload in background" leaves the answer to a form alone, also after a download from it', async () => {
  const context = await launch('', [], ['--disable-prompt-on-repost']);
  const got = [];
  const server = http.createServer((q, r) => {
    if (q.url !== '/favicon.ico') got.push(`${q.method} ${q.url}`);
    if (q.url === '/bill') { r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename=bill.txt' }); return void r.end('bill'); }
    if (q.url === '/nothing') { r.writeHead(204); return void r.end(); }
    if (q.url === '/sent') { r.writeHead(303, { location: '/done' }); return void r.end(); }
    r.writeHead(200, { 'content-type': 'text/html' });
    return void r.end(q.method === 'POST' ? '<h1>paid</h1><a id=a href=/bill>bill</a><a id=b href=/nothing>x</a>' : '<form method=post action=/pay><button>pay</button></form><form method=post action=/sent><button id=s>send</button></form>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const site = `http://localhost:${server.address().port}`;
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = await open(context, `${site}/form`);
    await page.locator('button').first().click();
    await page.waitForURL('**/pay');
    await page.locator('#a').click();
    await expect.poll(() => got).toContain('GET /bill');
    await page.locator('#b').click();
    await expect.poll(() => got).toContain('GET /nothing');
    const done = await open(context, `${site}/form`); // this form leads on to a page like any other
    await done.locator('#s').click();
    await done.waitForURL('**/done');
    await enableUserScripts(context, worker.url().split('/')[2]);
    await (await open(context, 'about:blank')).bringToFront();
    await exit(worker, VPN2);
    const call = (m) => worker.evaluate((x) => globalThis.alibi.handle(x), m);
    await call({ type: 'saveSettings', patch: { deferToBrave: false, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'browse', onExitChange: 'reload' } } });
    const asked = [];
    page.on('request', (q) => asked.push(q.url())); // also a reload the browser only asks about shows a dialog, not a request
    await worker.evaluate(() => { globalThis.reloaded = []; const real = chrome.tabs.reload.bind(chrome.tabs); chrome.tabs.reload = async (id, o) => { globalThis.reloaded.push((await chrome.tabs.get(id)).url); return real(id, o); }; });
    await call({ type: 'refreshGeo' });
    await expect.poll(() => worker.evaluate(() => globalThis.reloaded), { timeout: 10_000 }).toContain(`${site}/done`);
    await page.waitForTimeout(1500);
    expect(await worker.evaluate(() => globalThis.reloaded)).not.toContain(`${site}/pay`);
    expect(asked).toEqual([]);
    await expect(page.locator('h1')).toHaveText('paid');
  } finally {
    await context.close();
    server.closeAllConnections();
    server.close();
  }
});

test('another window\'s functions, also of a frame\'s second page: no hidden fonts, no name of Alibi\'s, no crash', async ({ alibi, context }) => {
  await addFonts(alibi.worker);
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  const read = async (loads) => {
    const f = document.body.appendChild(document.createElement('iframe'));
    for (let i = 0; i < loads; i++) await new Promise((r) => { f.onload = r; f.src = `/test/e2e/page.html?${i}`; });
    const w = f.contentWindow;
    const names = [];
    w.FontFaceSet.prototype.forEach.call(document.fonts, (x) => names.push(x.family));
    document.fonts.forEach.call(w.document.fonts, (x) => names.push(x.family));
    const it = document.fonts.values();
    const next = Object.getPrototypeOf(w.document.fonts.values()).next;
    for (let r = next.call(it); !r.done; r = next.call(it)) names.push(r.value.family);
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    g.font = '10px "Quite Unknown"';
    const font = Object.getOwnPropertyDescriptor(w.CanvasRenderingContext2D.prototype, 'font').get.call(g);
    g.fillText('Hello', 5, 15);
    w.CanvasRenderingContext2D.prototype.getContextAttributes.call(g);
    const [a, b] = [w.HTMLCanvasElement.prototype.toDataURL.call(c), c.toDataURL()];
    const d = document.createElement('canvas');
    d.getContext('2d').drawImage(c, 0, 0);
    return [names, font, a === b, d.toDataURL().length > 100, await new Promise((r) => { c.toBlob((x) => r(x.size > 100)); })];
  };
  for (const loads of [0, 1, 2]) expect([loads, await page.evaluate(read, loads)]).toEqual([loads, [[], '10px "Quite Unknown"', true, true, true]]);
});

test('fonts: a page\'s own functions on document.fonts are never asked', async ({ alibi, context }) => {
  await addFonts(alibi.worker);
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  expect(await page.evaluate(async () => {
    let n = 0;
    const face = new FontFace('Mine', 'local("Courier New")');
    document.fonts.add(face);
    for (const k of ['has', 'forEach', 'values', 'entries', 'keys']) FontFaceSet.prototype[k] = function () { n++; return false; };
    const g = document.createElement('canvas').getContext('2d');
    for (const f of ['Unknown A', 'Unknown B', 'Unknown C', 'Mine']) { g.font = `10px "${f}"`; g.measureText('x'); }
    return n;
  })).toBe(0);
});

test('a shared worker from the page\'s first script: a missing file, a mistake and a wrong type are as without Alibi', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const files = { 'none.js': [404, 'text/html', 'no'], 'bad.js': [200, 'text/javascript', '\nthrow new Error("bad")'], 'plain.js': [200, 'application/octet-stream', 'onconnect=(e)=>e.ports[0].postMessage("ran")'] };
  const server = http.createServer((q, r) => { // Playwright's routes don't see what a shared worker asks for
    const f = files[q.url.split('/').pop()];
    r.writeHead(f ? f[0] : 200, { 'content-type': f ? f[1] : 'text/html' });
    r.end(f ? f[2] : `<!doctype html><script>window.got={};for(const n of ${JSON.stringify(Object.keys(files))}){const w=new SharedWorker('/early/'+n);
      w.onerror=(e)=>{got[n]=[e.constructor.name,e.message,e.filename&&new URL(e.filename).pathname,e.lineno]};w.port.onmessage=(e)=>{got[n]=e.data}}</script>`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  let got;
  try {
    const page = await open(context, `http://localhost:${server.address().port}/early/page`);
    await expect.poll(() => page.evaluate(() => Object.keys(window.got).length)).toBe(3);
    got = await page.evaluate(() => window.got);
  } finally {
    server.closeAllConnections();
    server.close();
  }
  expect(got['none.js'].filter(Boolean)).toEqual(['Event']);
  expect(got['bad.js']).toEqual(['ErrorEvent', 'Uncaught Error: bad', '/early/bad.js', 2]);
  expect(got['plain.js']).toBe('ran');
});

test('popup: on the answer to a form nothing is reloaded, and it doesn\'t say so', async () => {
  const context = await launch('', [], ['--disable-prompt-on-repost']); // as people have it
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(q.method === 'POST' ? '<h1>paid</h1>' : '<form method=post action=/pay><button>pay</button></form>'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = worker.url().split('/')[2];
    await enableUserScripts(context, id);
    await worker.evaluate(() => globalThis.alibi.handle({ type: 'saveSettings', patch: { deferToBrave: false } }));
    const page = await open(context, `http://localhost:${server.address().port}/form`);
    await page.locator('button').click();
    await page.waitForURL('**/pay');
    let popup = await popupFor(context, id, page);
    await popup.locator('#open-site').click();
    await popup.getByRole('tab', { name: 'Broken?' }).click();
    await popup.locator('#fix-off').click();
    await expect(popup.locator('#fix-sub')).toHaveText(/^Saved\. Reload the tab/);
    await popup.close();
    popup = await popupFor(context, id, page);
    await expect(popup.locator('#reload-text')).toHaveText('Reload tab to apply');
  } finally {
    await context.close();
    server.closeAllConnections();
    server.close();
  }
});

test('popup: after a reload it made itself, it doesn\'t ask for another, also on a slow site', async ({ alibi, context, extensionId }) => {
  let wait = 0;
  const server = http.createServer((q, r) => setTimeout(() => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<h1>page</h1>'); }, wait));
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    await alibi.set({ deferToBrave: false });
    const page = await open(context, `http://localhost:${server.address().port}/`);
    for (wait of [0, 3000]) {
      let popup = await popupFor(context, extensionId, page);
      await popup.locator('#open-site').click();
      await popup.getByRole('tab', { name: 'Broken?' }).click();
      const loaded = page.waitForEvent('load');
      await popup.locator('#fix-off').click();
      await loaded;
      await popup.waitForTimeout(700);
      await expect(popup.locator('#reload-text')).toHaveText('Reload tab');
      await popup.close();
      popup = await popupFor(context, extensionId, page);
      await popup.waitForTimeout(700); // the background's answer
      await expect(popup.locator('#reload-text')).toHaveText('Reload tab');
      await popup.close();
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('popup: with "Reload all", it sees that the tab was loaded again by itself', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false, enabled: false, connection: { onExitChange: 'all' } });
  const page = await open(context);
  const popup = await popupFor(context, extensionId, page);
  await popup.waitForTimeout(1000);
  const loaded = page.waitForEvent('load');
  await popup.locator('label:has(#enabled)').click();
  await loaded;
  await expect(popup.locator('#site-note')).toHaveText('Protected on this site', { timeout: 6000 });
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab');
});

test('popup: a shield turned on for a site, or for all sites, is said in the other tabs too', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false, siteRules: { localhost: { webgl: false } }, modules: { audio: false } });
  const at = (host, n) => open(context, `http://${host}:8765/test/e2e/page.html?${n}`);
  const [one, two, other] = [await at('localhost', 1), await at('localhost', 2), await at('127.0.0.1', 3)];
  const says = async (page, text) => {
    const popup = await popupFor(context, extensionId, page);
    await popup.waitForTimeout(700); // the background's answer
    await expect(popup.locator('#reload-text')).toHaveText(text);
    return popup;
  };
  await (await says(two, 'Reload tab')).close();
  let popup = await says(one, 'Reload tab');
  await popup.locator('#open-site').click();
  await popup.getByRole('tab', { name: 'Broken?' }).click();
  await popup.evaluate(() => [...document.querySelectorAll('#rule-list input')].find((i) => !i.checked && !i.disabled).click());
  await expect.poll(async () => (await alibi.state()).settings.siteRules.localhost?.webgl).not.toBe(false);
  await popup.waitForTimeout(500);
  await popup.close();
  await (await says(two, 'Reload tab to apply')).close();
  popup = await says(other, 'Reload tab'); // another site
  await popup.evaluate(() => document.querySelector('[data-module=audio]').click());
  await expect.poll(async () => (await alibi.state()).settings.modules.audio).toBe(true);
  await popup.waitForTimeout(500);
  await popup.close();
  await two.reload();
  await (await says(two, 'Reload tab')).close();
  await (await says(one, 'Reload tab to apply')).close();
});

test('popup: a tab that was brought along with the VPN isn\'t called old any more, without opening the popup again', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  const mark = (n) => alibi.worker.evaluate(async ([u, n]) => { const t = (await chrome.tabs.query({})).find((x) => x.url === u); await chrome.storage.session.set({ gen: 5, tabGen: { [t.id]: n } }); }, [page.url(), n]);
  await page.waitForTimeout(1000);
  await mark(4);
  const popup = await popupFor(context, extensionId, page);
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab to match');
  await mark(5);
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab');
});

test('a canvas that is given something that is no font keeps the page\'s font, by its own name', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  expect(await page.evaluate(() => {
    const c = document.createElement('canvas').getContext('2d');
    const out = [];
    for (const bad of ['', 'nonsense', undefined, '16px MyWebFont, sans-serif']) {
      c.font = '16px MyWebFont, sans-serif';
      c.font = bad;
      out.push(c.font);
    }
    return out;
  })).toEqual(Array(4).fill('16px MyWebFont, sans-serif'));
});

test('popup: a tab with the browser\'s error page isn\'t said to need a reload for a setting', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false });
  const page = await context.newPage();
  await page.goto('http://localhost:1/').catch(() => {});
  await alibi.set({ modules: { audio: false } });
  const id = await alibi.worker.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.url === 'http://localhost:1/').id);
  expect(await alibi.call({ type: 'tabDue', tabId: id })).toBe(false);
});

test('popup: what open tabs do when the VPN moves is no reason to load this one again', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  const id = await alibi.worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u).id, page.url());
  const popup = await popupFor(context, extensionId, page);
  await expect(popup.locator('#reload-text')).toHaveText('Reload tab'); // it knows its tab
  await popup.waitForTimeout(1000);
  const choose = (sel) => popup.evaluate((q) => { const e = document.querySelector(q); e.value = [...e.options].find((o) => o.value !== e.value).value; e.dispatchEvent(new Event('change')); }, sel);
  await choose('#on-exit');
  await popup.waitForTimeout(800);
  expect(await alibi.call({ type: 'tabDue', tabId: id })).toBe(false);
  await choose('#rotate'); // this one a page does have
  await expect.poll(() => alibi.call({ type: 'tabDue', tabId: id })).toBe(true);
});
