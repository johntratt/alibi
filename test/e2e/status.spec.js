// Alibi must not say "Protected" where it isn't: workers it couldn't cover, pages that were faster,
// an extension that was restarted or updated.
import http from 'node:http';
import { test, expect, ORIGIN, seesVpn } from './fixtures.js';

const PAGE = `${ORIGIN}/test/e2e/page.html`;
const protection = (worker, url) => worker.evaluate(async (u) => {
  const [t] = (await chrome.tabs.query({})).filter((x) => (x.url || '').startsWith(u));
  return t ? globalThis.alibi.tabProtection(t.id) : null;
}, url);

/** Start one worker of each kind and read the zone it sees. */
const zones = () => {
  const path_ = (kind) => `/zone-${kind}.js`;
  const first = (w, port) => new Promise((r) => { (port || w).onmessage = (e) => r(e.data); w.onerror = () => r('error'); setTimeout(() => r('silent'), 4000); });
  const shared = (o) => { const w = new SharedWorker(path_('shared'), o); return first(w, w.port); };
  return Promise.all([first(new Worker(path_('worker'))), first(new Worker(path_('worker'), { type: 'module' })), shared({ name: 'a' }), shared({ name: 'b', type: 'module' })]);
};
/** A real server: the browser's shared workers don't go through Playwright's routes. */
async function serve(policy) {
  const z = 'Intl.DateTimeFormat().resolvedOptions().timeZone';
  const server = http.createServer((q, r) => {
    const js = { '/zone-worker.js': `postMessage(${z})`, '/zone-shared.js': `onconnect = (e) => e.ports[0].postMessage(${z})` }[q.url];
    r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html', ...(policy ? { 'content-security-policy': policy } : {}) });
    r.end(js || '<title>zones</title>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  return { url: `http://localhost:${server.address().port}/zone-page`, close: () => { server.closeAllConnections(); server.close(); } };
}

test('dedicated, module and shared workers are covered, and counted as such', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const site = await serve();
  const page = await context.newPage();
  await page.goto(site.url);
  expect(await page.evaluate(zones)).toEqual(Array(4).fill('Asia/Tokyo'));
  expect(await protection(alibi.worker, site.url)).toMatchObject({ page: true, plain: 0 });
  site.close();
});

test('a site that forbids Alibi\'s workers: they run, and Alibi says "Partly protected"', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const site = await serve("worker-src 'self'");
  const page = await context.newPage();
  await page.goto(site.url);
  await expect.poll(() => page.evaluate(() => document.title)).toBe('zones');
  await page.waitForTimeout(300); // the policy reaches the page script a moment after the start
  const seen = await page.evaluate(zones);
  const real = await alibi.worker.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone); // "UTC" on some machines
  expect(real).not.toBe('Asia/Tokyo');
  expect(seen).toEqual(Array(4).fill(real));
  expect(await protection(alibi.worker, site.url)).toMatchObject({ page: true, plain: 4 });

  const popup = await context.newPage();
  await page.bringToFront();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const id = await alibi.worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u).id, site.url);
  await popup.addInitScript((tabId) => { const { query } = chrome.tabs; chrome.tabs.query = async (q) => (q && q.active ? [await chrome.tabs.get(tabId)] : query.call(chrome.tabs, q)); }, id);
  await popup.reload();
  await expect(popup.locator('#hero-title')).toHaveText('Partly protected here');
  await expect(popup.locator('#persona-label')).toContainText('4 background workers');
  for (let i = 0; i < 2; i++) { // the check's own workers aren't counted
    await expect(popup.locator('#audit-run')).toBeEnabled(); // locked for half a second after a check
    await popup.evaluate(() => { document.querySelector('#audit-list').textContent = ''; document.querySelector('#audit-run').click(); });
    await expect(popup.locator('#audit-list')).toContainText('4 background workers can see your real device', { timeout: 15_000 });
  }
  expect(await protection(alibi.worker, site.url)).toMatchObject({ plain: 4 });
  site.close();
});

test('VPN drop: a page without Alibi can\'t be told to stop its calls, so it is taken away', async ({ alibi, context }) => {
  await seesVpn(alibi.worker);
  await alibi.set({ home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' }, excludedSites: ['localhost'] });
  const geo = (ip, countryCode) => alibi.worker.evaluate(async (g) => {
    globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
    globalThis.fetch = async (u, o) => (String(u).startsWith('chrome-extension:') ? globalThis.realFetch(u, o) : new Response(`ip=${g.ip}\nloc=${g.countryCode}\n`));
    await globalThis.alibi.refreshGeo({ force: true });
  }, { ip, countryCode });
  await geo('185.94.192.217', 'BG');
  await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(false);
  const page = await context.newPage();
  await page.goto(PAGE);
  expect(await protection(alibi.worker, PAGE)).toMatchObject({ page: false });
  await page.evaluate(() => { window.pc = new RTCPeerConnection(); });
  await geo('198.51.100.9', 'GR');
  const dropAt = Date.now();
  try {
    await expect.poll(() => page.evaluate(() => typeof window.pc).catch(() => 'moving')).toBe('undefined');
  } catch (e) {
    const timeline = (await alibi.session('timeline')) || [];
    const s = await alibi.state();
    throw new Error(`${e.message}\nAlibi's timeline since the drop: ${JSON.stringify(timeline.map(([t, w]) => [t - dropAt, w]))}\nconnection: ${JSON.stringify(s.status.connection)} geo: ${s.geo && s.geo.ip} reason: ${s.status.reason} closed: ${JSON.stringify(s.status.closed)} settings: ${JSON.stringify(s.settings && s.settings.connection)}`);

  }
  await geo('185.94.192.217', 'BG');
  await expect.poll(() => page.title(), { timeout: 10_000 }).toBe('Alibi e2e page');
});

test('an exit check that answers late can\'t undo a newer one', async ({ alibi }) => {
  await seesVpn(alibi.worker);
  await alibi.set({ home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } });
  const block = async () => (await alibi.state()).status.connection.block;
  // the older check still saw the VPN, slowly; the newer one sees home: the VPN dropped in between
  const answers = await alibi.worker.evaluate(async () => {
    let slow = true;
    const real = globalThis.fetch;
    globalThis.fetch = async (u, o) => {
      if (String(u).startsWith('chrome-extension:')) return real(u, o);
      if (slow) { await new Promise((r) => { setTimeout(r, 1500); }); return new Response('ip=185.94.192.217\nloc=BG\n'); }
      return new Response('ip=198.51.100.9\nloc=GR\n');
    };
    const older = globalThis.alibi.refreshGeo({ force: true });
    await new Promise((r) => { setTimeout(r, 100); });
    slow = false;
    const newer = await globalThis.alibi.refreshGeo({ force: true });
    return { newer: newer.geo.ip, older: (await older).outdated === true };
  });
  expect(answers).toEqual({ newer: '198.51.100.9', older: true });
  expect((await alibi.state()).geo.ip).toBe('198.51.100.9');
  expect(await block()).toBe(true);
  await expect.poll(async () => ((await alibi.session('timeline')) || []).map(([, w]) => w)).toContain('exit lookup answered too late: ignored'); // written a moment later
});

test('a page that loaded before Alibi is loaded again behind the protection', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  await alibi.worker.evaluate(() => chrome.userScripts.unregister()); // as if the browser wasn't ready yet
  const page = await context.newPage();
  await page.goto(PAGE);
  expect(await page.evaluate(zone)).not.toBe('Asia/Tokyo');
  expect(await protection(alibi.worker, PAGE)).toMatchObject({ page: false });
  await alibi.worker.evaluate(async () => { await globalThis.alibi.rebuild('startup'); await globalThis.alibi.catchEarlyPages(); });
  await expect.poll(() => page.evaluate(zone).catch(() => null)).toBe('Asia/Tokyo');
  expect((await alibi.session('early')).hosts).toEqual(['localhost']);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#early-text')).toBeVisible();
  await expect(popup.locator('#early-text')).toContainText('localhost');
});

test('popup: opened while the background is halfway, it shows the result by itself', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false });
  const page = await context.newPage();
  await page.goto(PAGE);
  const popup = await context.newPage();
  // the background answers that nothing changed: it was done before the popup asked
  await popup.addInitScript(() => {
    const ask = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (m) => (m.type === 'getState' ? ask(m) : { ok: true, result: {} });
  });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#hero-title')).toHaveText('Disguised');
  const errors = [];
  popup.on('pageerror', (e) => errors.push(e.message));
  // the status as it is between two steps of a rebuild, and the finished one
  const done = await alibi.worker.evaluate(async () => {
    const { status } = await chrome.storage.local.get('status');
    await chrome.storage.local.set({ status: { ...status, mode: 'dropped' } });
    return status;
  });
  await popup.reload();
  await expect(popup.locator('#hero-title')).toHaveText('Starting');
  await alibi.worker.evaluate((status) => chrome.storage.local.set({ status }), done);
  await expect(popup.locator('#hero-title')).toHaveText('Disguised');
  expect(errors).toEqual([]);
});

/** The popup for the tab at `url`, writing down every title it showed and whether it looked fine (green, or blue without a VPN). */
async function popupFor(context, worker, extensionId, url) {
  const id = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(u)).id, url);
  const popup = await context.newPage();
  await popup.addInitScript((tabId) => {
    const { query } = chrome.tabs;
    chrome.tabs.query = async (q) => (q && q.active ? [await chrome.tabs.get(tabId)] : query.call(chrome.tabs, q));
    window.shown = [];
    new MutationObserver(() => {
      const t = document.querySelector('#hero-title');
      if (t) window.shown.push([t.textContent, ['ok', 'info'].some((c) => document.querySelector('#hero').classList.contains(c))]);
    }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  }, id);
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  return popup;
}
const lookedFine = (popup) => popup.evaluate(() => window.shown.some(([, fine]) => fine));

test('popup: a tab that doesn\'t answer is never called "Protected"', async ({ alibi, context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(PAGE);
  // too busy to answer for a while
  await page.evaluate(() => { setTimeout(() => { for (const end = Date.now() + 6000; Date.now() < end;); }, 0); });
  const popup = await popupFor(context, alibi.worker, extensionId, PAGE);
  await expect(popup.locator('#hero-title')).toHaveText('Can’t check this tab', { timeout: 5000 });
  expect(await lookedFine(popup)).toBe(false);
  await expect(popup.locator('#site-note')).not.toContainText('Protected on this site');
  // it asks again by itself, and says so once the tab has answered
  await expect(popup.locator('#hero-title')).toHaveText('Disguised', { timeout: 12_000 }); // no VPN here, so not "Protected"
  await expect(popup.locator('#hero')).toHaveClass(/\binfo\b/);
});

test('popup: a site Alibi is turned off for is not called "Protected"', async ({ alibi, context, extensionId }) => {
  await alibi.set({ excludedSites: ['localhost'] });
  const page = await context.newPage();
  await page.goto(PAGE);
  const popup = await popupFor(context, alibi.worker, extensionId, PAGE);
  await expect(popup.locator('#hero-title')).toHaveText('Off for this site');
  expect(await lookedFine(popup)).toBe(false);
});

test('popup: the site check doesn\'t say "Everything matches" next to a warning', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false, modules: { serviceWorkers: false } }); // in Brave, Alibi fakes nothing by default
  const page = await context.newPage();
  await page.goto(PAGE);
  const popup = await popupFor(context, alibi.worker, extensionId, PAGE);
  // Before that the popup may not know its tab yet. With Brave's own blocking on as well, that is what it says as soon as it has looked.
  await expect(popup.locator('#hero-title')).toHaveText(await page.evaluate(() => 'brave' in navigator) ? /^(Disguised|Brave in the way)$/ : 'Disguised');
  await popup.evaluate(() => document.querySelector('#audit-run').click());
  await expect(popup.locator('#audit-list li.warn')).not.toHaveCount(0, { timeout: 15_000 });
  await expect(popup.locator('#audit-list li.bad')).toHaveCount(0);
  await expect(popup.locator('#audit-title')).toHaveText(/^No mismatch, \d+ to know$/);
});

test('icon: shows that something failed, and above all that blocking failed', async ({ alibi }) => {
  const icon = () => alibi.worker.evaluate(() => chrome.action.getBadgeText({}));
  await alibi.worker.evaluate(async () => {
    const dnr = chrome.declarativeNetRequest;
    globalThis.real = dnr.updateDynamicRules;
    dnr.updateDynamicRules = async () => { throw new Error('refused'); };
    await globalThis.alibi.rebuild('test');
  });
  expect((await alibi.state()).status.errors.join()).toContain('refused');
  expect(await icon()).toBe('err');
  // the VPN dropped and the blocking rule can't go in: "DROP" would look as if it had worked
  await alibi.worker.evaluate(() => { chrome.declarativeNetRequest.updateDynamicRules = globalThis.real; });
  await seesVpn(alibi.worker);
  await alibi.set({ home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } });
  await alibi.worker.evaluate(async () => { // the VPN first, or the block is in already
    globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
    globalThis.fetch = async (u, o) => (String(u).startsWith('chrome-extension:') ? globalThis.realFetch(u, o) : new Response('ip=185.94.192.217\nloc=BG\n'));
    await globalThis.alibi.refreshGeo({ force: true });
  });
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
  expect(await icon()).toBe('BG');
  await alibi.worker.evaluate(async () => {
    chrome.declarativeNetRequest.updateSessionRules = async () => { throw new Error('refused'); };
    globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
    globalThis.fetch = async (u, o) => (String(u).startsWith('chrome-extension:') ? globalThis.realFetch(u, o) : new Response('ip=198.51.100.9\nloc=GR\n'));
    await globalThis.alibi.refreshGeo({ force: true });
  });
  const { status } = await alibi.state();
  expect(status.connection.dropped).toBe(true);
  expect(status.errors.join()).toContain('block: refused');
  expect(await icon()).toBe('err');
});

test('a block that could not be set: no tab is loaded again, and it is done once it can', async ({ alibi, context }) => {
  await seesVpn(alibi.worker);
  await alibi.set({ home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' }, excludedSites: ['127.0.0.1'] });
  await alibi.worker.evaluate(() => globalThis.alibi.refreshGeo({ force: true }));
  expect((await alibi.state()).status.connection).toMatchObject({ state: 'vpn', block: false });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:8765/test/e2e/page.html'); // Alibi is off there, so it can't be told
  await alibi.worker.evaluate(async () => {
    globalThis.reloads = [];
    const reload = chrome.tabs.reload.bind(chrome.tabs);
    chrome.tabs.reload = (id, o) => { globalThis.reloads.push(id); return reload(id, o); };
    globalThis.realSession = chrome.declarativeNetRequest.updateSessionRules.bind(chrome.declarativeNetRequest);
    chrome.declarativeNetRequest.updateSessionRules = async () => { throw new Error('refused'); };
    const real = globalThis.fetch;
    globalThis.fetch = async (u, o) => (String(u).startsWith('chrome-extension:') ? real(u, o) : new Response('ip=198.51.100.9\nloc=GR\n'));
    await globalThis.alibi.refreshGeo({ force: true });
  });
  expect((await alibi.state()).status.errors.join()).toContain('block: refused');
  expect(await alibi.worker.evaluate(() => globalThis.reloads)).toEqual([]);
  // the next check does it, once the browser takes the rule again
  expect(await alibi.worker.evaluate(() => chrome.alarms.get('alibi-retry').then((a) => !!a))).toBe(true);
  const [id] = await alibi.worker.evaluate(async () => (await chrome.tabs.query({ url: 'http://127.0.0.1/*' })).map((t) => t.id));
  await alibi.worker.evaluate(async () => {
    chrome.declarativeNetRequest.updateSessionRules = globalThis.realSession;
    await globalThis.alibi.refreshGeo();
  });
  await expect.poll(() => alibi.worker.evaluate(() => globalThis.reloads)).toContain(id);
});

test('popup: a status that changes while the popup is still reading it is shown, not lost', async ({ alibi, context, extensionId }) => {
  await alibi.set({ enabled: true });
  const good = await alibi.worker.evaluate(() => chrome.storage.local.get('status').then((r) => r.status));
  expect(good.mode).toBe('userScripts');
  for (const slow of ['storage', 'message']) {
    await alibi.worker.evaluate((s) => chrome.storage.local.set({ status: { ...s, mode: 'disabled' } }), good); // as right after turning Alibi on
    const popup = await context.newPage();
    await popup.addInitScript((which) => {
      chrome.system.display.getInfo = async () => []; // crashes headless Chromium
      const later = (v) => new Promise((r) => { setTimeout(() => r(v), 1500); });
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      const get = chrome.storage.session.get.bind(chrome.storage.session);
      const local = chrome.storage.local.get.bind(chrome.storage.local);
      if (which === 'storage') chrome.storage.session.get = (...a) => get(...a).then(later);
      else chrome.storage.local.get = async (k) => (Array.isArray(k) ? {} : local(k)); // nothing there yet: ask the background
      chrome.runtime.sendMessage = async (m) => {
        const r = m.type === 'sync' ? { ok: true, result: { rebuilt: false } } : await send(m);
        return which === 'message' && m.type === 'getState' ? later(r) : r;
      };
    }, slow);
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.waitForTimeout(500);
    await alibi.worker.evaluate((s) => chrome.storage.local.set({ status: s }), good); // done, while the popup waits
    await popup.waitForTimeout(1500);
    await expect(popup.locator('#hero-title'), slow).not.toHaveText(/^(…|Starting)$/, { timeout: 3000 });
    await popup.close();
  }
});

test('popup: an empty tab you opened yourself isn\'t called a site\'s window', async ({ alibi, context, extensionId }) => {
  await alibi.set({ enabled: true });
  const own = await context.newPage();
  await own.goto('about:blank');
  const texts = async () => {
    const popup = await popupFor(context, alibi.worker, extensionId, ''); // the only tab: the browser doesn't tell its address
    await popup.waitForTimeout(1500);
    const text = await popup.evaluate(() => document.body.innerText);
    await popup.close();
    return text;
  };
  for (const p of context.pages()) if (p !== own) await p.close();
  expect(await texts()).not.toContain('A site opened this window');
});

test('the browser took the page scripts away, as in an update, and the saved status doesn\'t know: back at the next start', async ({ alibi, context }) => {
  await alibi.set({ persona: { timezone: 'Asia/Tokyo' }, deferToBrave: false });
  const zoneNow = async () => {
    const page = await context.newPage();
    await page.goto('http://localhost:8765/test/e2e/page.html');
    const z = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    await page.close();
    return z;
  };
  expect(await zoneNow()).toBe('Asia/Tokyo');
  expect(await alibi.call({ type: 'sync' })).toEqual({ rebuilt: false }); // all there: nothing to do
  await alibi.worker.evaluate(async () => { await chrome.userScripts.unregister(); await chrome.scripting.unregisterContentScripts(); });
  expect((await alibi.state()).status.mode).toBe('userScripts'); // what was saved before
  expect(await alibi.call({ type: 'sync' })).toEqual({ rebuilt: true }); // runs each time the background starts
  expect(await zoneNow()).toBe('Asia/Tokyo');
});

test('a page that loaded before Alibi and is loaded again starts with the # in its address', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  await context.route('http://localhost:8765/hash/**', (r) => r.fulfill({ contentType: 'text/html',
    body: '<!doctype html><title>x</title><script>if (!location.hash) location.replace(location.pathname.includes("app") ? "#/home" : "/hash/login")</script>' }));
  await alibi.worker.evaluate(() => chrome.userScripts.unregister());
  const pages = [];
  for (const at of ['/hash/app#/invoice/123', '/hash/reset#token=abc']) {
    const page = await context.newPage();
    await page.goto(`http://localhost:8765${at}`);
    pages.push([at, page, await page.evaluate(() => history.length)]);
  }
  await alibi.worker.evaluate(async () => { await globalThis.alibi.rebuild('startup'); await globalThis.alibi.catchEarlyPages(); });
  for (const [at, page, before] of pages) {
    await expect.poll(() => page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone).catch(() => null), { timeout: 10_000 }).toBe('Asia/Tokyo');
    await page.waitForTimeout(500);
    expect(page.url()).toBe(`http://localhost:8765${at}`);
    expect(await page.evaluate(() => history.length)).toBe(before);
  }
});
