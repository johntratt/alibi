// Shared and service workers, live connections, the full site check and the setup page (1.5.0).
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { test, expect, ORIGIN, seesVpn } from './fixtures.js';

const PAGE = `${ORIGIN}/test/e2e/page.html`;
const WORKER = `${ORIGIN}/test/shared-worker.js`;

async function open(context, url = PAGE) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
/** One answer from the shared worker at `url`, next to what the page itself sees. */
const askShared = (page, url = WORKER, opts) => page.evaluate(([u, o]) => new Promise((resolve) => {
  const w = new SharedWorker(u, o);
  w.port.onmessage = (e) => resolve({ ...e.data, page: { hc: navigator.hardwareConcurrency, dm: navigator.deviceMemory, tz: Intl.DateTimeFormat().resolvedOptions().timeZone } });
  w.onerror = () => resolve({ error: true });
  setTimeout(() => resolve({ error: 'timeout' }), 5000);
}), [url, opts]);
const register = (page) => page.evaluate((u) => navigator.serviceWorker.register(u).then(() => 'installed', (e) => `${e.name}: ${e.message}`), WORKER);

test('shared workers see the same device as the page', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const r = await askShared(await open(context));
  expect(r).toMatchObject({ ...r.page, href: WORKER });
  expect(r.tz).toBe('Asia/Tokyo');
});

test('shared workers: the same script on one page is still one worker', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const page = await open(context);
  const counts = await page.evaluate(async () => {
    const url = URL.createObjectURL(new Blob(['let n = 0; onconnect = (e) => e.ports[0].postMessage(++n);']));
    const ask = (name) => new Promise((resolve) => { new SharedWorker(url, name).port.onmessage = (e) => resolve(e.data); });
    return [await ask(), await ask(), await ask('other')];
  });
  expect(counts).toEqual([1, 2, 1]);
});

test('workers still start where the page\'s security policy forbids Alibi\'s wrapper', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const policies = ["worker-src 'self'", "script-src 'self' 'unsafe-inline' 'unsafe-eval'", "default-src 'self'", 'worker-src *',
    "child-src 'self'", 'script-src https: http:', "default-src 'none'; worker-src 'self'", "worker-src 'self' blob:", "script-src 'nonce-a' 'strict-dynamic'"];
  let meta = false;
  // A real server: extensions don't see the headers of answers made up in the test browser once they change headers themselves.
  const server = createServer((q, r) => {
    const js = { '/worker.js': 'postMessage(1)', '/shared.js': 'onconnect = (e) => e.ports[0].postMessage({})' }[q.url];
    const p = policies[Number(q.url.split('-').pop())];
    r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html', ...(js || meta || !p ? {} : { 'content-security-policy': p }) });
    r.end(js || `<title>csp</title>${meta ? `<meta http-equiv="Content-Security-Policy" content="${p}">` : ''}`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const base = `http://localhost:${server.address().port}`;
  for (meta of [false, true]) {
    for (let i = 0; i < policies.length; i++) {
      const page = await open(context, `${base}/csp-${i}`);
      expect((await askShared(page, `${base}/shared.js`)).error, `shared: ${policies[i]}`).toBeUndefined();
      expect(await page.evaluate((u) => new Promise((resolve) => {
        const w = new Worker(u);
        w.onmessage = () => resolve('runs');
        w.onerror = () => resolve('broken');
      }), `${base}/worker.js`), policies[i]).toBe('runs');
      await page.close();
    }
  }
  server.closeAllConnections();
  server.close();
});

test('workers a page makes itself run, with Alibi in them, whatever its security policy says about scripts', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const split = "default-src 'none'; worker-src 'self' blob:; script-src 'nonce-x'";
  const policies = [split, `${split}; require-trusted-types-for 'script'`, `${split}; require-trusted-types-for 'script'; trusted-types mine`,
    "worker-src blob:; script-src 'nonce-x' 'self'", "worker-src blob:; script-src 'nonce-x' 'strict-dynamic'; require-trusted-types-for 'script'", "script-src 'nonce-x' blob:"];
  let meta = false;
  // the page starts its workers in its first script, as a video player does
  const code = `const seen = {}; window.seen = seen; const asked = []; window.asked = asked;
    const ok = trustedTypes.createPolicy('mine', { createScriptURL(u) { asked.push(u); return u; } });
    const made = [];
    const see = "({ hc: navigator.hardwareConcurrency, tz: Intl.DateTimeFormat().resolvedOptions().timeZone })";
    const run = (name, src, opt, Kind = Worker) => { seen[name] = 'timeout'; const w = new Kind(ok.createScriptURL(made[made.push(URL.createObjectURL(new Blob([src]))) - 1]), opt);
      const p = w.port || w; p.onmessage = (e) => { seen[name] = e.data; }; w.onerror = (e) => { seen[name] = 'broken: ' + e.message; }; };
    run('classic', 'postMessage(' + see + ')'); run('module', 'postMessage(' + see + ')', { type: 'module' });
    run('shared', 'onconnect = (e) => e.ports[0].postMessage(' + see + ')', {}, SharedWorker);
    run('nested', 'const ok = trustedTypes.createPolicy("mine", { createScriptURL: (u) => u }); const w = new Worker(ok.createScriptURL(URL.createObjectURL(new Blob(["postMessage(' + see + ')"])))); w.onmessage = (e) => postMessage(e.data); w.onerror = (e) => postMessage("broken inside: " + e.message);');
    run('stack', 'try { new Intl.DateTimeFormat("xx-invalid-locale-"); } catch (e) { postMessage(e.stack.split(String.fromCharCode(10)).filter((l) => /blob:/.test(l)).length); }');
    window.mine = { hc: navigator.hardwareConcurrency, tz: Intl.DateTimeFormat().resolvedOptions().timeZone };`;
  await context.route('**/split-*', (route) => {
    const p = policies[Number(route.request().url().split('-').pop())];
    return route.fulfill({ contentType: 'text/html', headers: meta ? {} : { 'content-security-policy': p },
      body: `<!doctype html>${meta ? `<meta http-equiv="Content-Security-Policy" content="${p}">` : ''}<title>split</title><script nonce="x">${code}</script>` });
  });
  for (meta of [false, true]) {
    for (let i = 0; i < policies.length; i++) {
      const page = await open(context, `${ORIGIN}/split-${i}`);
      const mine = await page.evaluate(() => window.mine);
      expect(mine.tz).toBe('Asia/Tokyo');
      await expect.poll(() => page.evaluate(() => window.seen), { message: `${meta ? 'meta' : 'header'}: ${policies[i]}`, timeout: 6000 })
        .toEqual({ classic: mine, module: mine, shared: mine, nested: mine, stack: 1 });
      expect(await page.evaluate(`JSON.stringify(asked) === JSON.stringify(made)`), 'the page\'s policy only sees its own addresses').toBe(true);
      await page.close();
    }
  }
});

test('service workers: blocked like in a browser without site storage, allowed again for one site', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  expect(await register(await open(context))).toMatch(/^SecurityError: Failed to register a ServiceWorker/);
  await alibi.call({ type: 'setSiteRule', site: 'localhost', module: 'serviceWorkers', on: false });
  expect(await register(await open(context))).toBe('installed');
});

test('service workers from before are removed on the next visit, unless they are allowed there', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  await alibi.call({ type: 'setSiteRule', site: 'localhost', module: 'serviceWorkers', on: false });
  const page = await open(context);
  expect(await register(page)).toBe('installed');
  const left = () => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
  await page.reload();
  expect(await left()).toBe(1);
  await page.evaluate(() => { localStorage.setItem('kept', 'yes'); });
  await alibi.call({ type: 'clearSiteRules', site: 'localhost' });
  await page.reload();
  await expect.poll(left).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('kept'))).toBe('yes');
  await page.reload();
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBe(null);
});

test('upgrade: old settings get both worker shields', async ({ alibi }) => {
  const modules = await alibi.worker.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, masterSeed: '', settingsVersion: 4, modules: { ...settings.modules, sharedWorkers: false, serviceWorkers: false } } });
    return (await globalThis.alibi.getSettings()).modules;
  });
  expect(modules).toMatchObject({ sharedWorkers: true, serviceWorkers: true });
});

/** A WebSocket server that only accepts and keeps the connection. */
async function socketServer() {
  const server = createServer();
  const sockets = new Set();
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket)).on('error', () => {}).on('data', () => socket.end());
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { url: `ws://127.0.0.1:${server.address().port}`, close: () => { for (const s of sockets) s.destroy(); server.close(); } };
}

test('VPN drop: open WebSockets are closed and new ones fail', async ({ alibi, context }) => {
  test.skip(!!process.env.ALIBI_OFFLINE, 'needs network');
  const server = await socketServer();
  try {
    await alibi.set({ vpn: { type: 'system' }, connection: { auto: false, onDrop: 'block' } });
    await alibi.call({ type: 'saveHome' }); // also allows sites without the VPN for now
    const page = await open(context);
    const connect = (u) => page.evaluate((url) => new Promise((resolve) => {
      window.ws = new WebSocket(url);
      window.wsClosed = new Promise((done) => { window.ws.onclose = () => done(true); });
      window.ws.onopen = () => resolve('open');
      window.ws.onerror = () => resolve('failed');
    }), u);
    expect(await connect(server.url)).toBe('open');
    expect(await page.evaluate(() => [Function.prototype.toString.call(WebSocket), WebSocket.prototype.constructor === WebSocket, window.ws instanceof WebSocket]))
      .toEqual(['function WebSocket() { [native code] }', true, true]);
    await alibi.worker.evaluate(() => chrome.storage.session.remove('dropOverride'));
    await alibi.worker.evaluate(() => globalThis.alibi.rebuild('drop'));
    expect(await page.evaluate(() => Promise.race([window.wsClosed, new Promise((r) => { setTimeout(() => r(false), 5000); })]))).toBe(true);
    await expect.poll(async () => (await alibi.state()).status).toMatchObject({ connection: { block: true }, closed: [new URL(server.url).host] });
    expect(await connect(server.url)).toBe('failed');
  } finally {
    server.close();
  }
});

test('VPN drop: WebSockets inside workers and shared workers are closed too', async ({ alibi, context }) => {
  test.skip(!!process.env.ALIBI_OFFLINE, 'needs network');
  const server = await socketServer();
  try {
    await alibi.set({ deferToBrave: false, vpn: { type: 'system' }, connection: { auto: false, onDrop: 'block' } });
    await alibi.call({ type: 'saveHome' });
    const page = await open(context);
    const kinds = await page.evaluate(async (u) => {
      window.wsDone = {};
      const code = (send) => `const ws = new WebSocket('${u}'); ws.onopen = () => ${send}('open'); ws.onclose = () => ${send}('closed');`;
      const url = (s) => URL.createObjectURL(new Blob([s]));
      const watch = (name, target) => new Promise((done) => { target.onmessage = (e) => { if (e.data === 'open') done(name); else window.wsDone[name] = true; }; });
      const shared = new SharedWorker(url(`onconnect = (e) => { const p = e.ports[0]; ${code('p.postMessage.bind(p)')} }`));
      const nested = new Worker(url(`const w = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(code('postMessage'))}]))); w.onmessage = (e) => postMessage(e.data);`));
      window.keep = [shared, nested];
      return Promise.all([watch('worker', window.keep[2] = new Worker(url(code('postMessage')))), watch('shared', shared.port), watch('nested', nested)]);
    }, server.url);
    expect(kinds).toEqual(['worker', 'shared', 'nested']);
    await alibi.worker.evaluate(() => chrome.storage.session.remove('dropOverride'));
    await alibi.worker.evaluate(() => globalThis.alibi.rebuild('drop'));
    await expect.poll(() => page.evaluate(() => window.wsDone)).toEqual({ worker: true, shared: true, nested: true });
    const { host } = new URL(server.url);
    await expect.poll(async () => (await alibi.state()).status.closed).toEqual([host, host, host]);
  } finally {
    server.close();
  }
});

test('exit change: "reload all" also reloads the tab in use, after a moment', async ({ alibi, context }) => {
  await alibi.set({ connection: { onExitChange: 'all' } });
  const page = await open(context); // loaded with its real clock, so it can't follow without a reload
  await page.evaluate(() => { window.before = true; document.body.append(Object.assign(document.createElement('input'), { id: 'typed' })); });
  await alibi.set({ persona: { timezone: 'Asia/Tokyo' } });
  const stale = () => alibi.worker.evaluate(async (url) => globalThis.alibi.handle({ type: 'tabStale', tabId: (await chrome.tabs.query({ url }))[0].id }), PAGE);
  expect(await stale()).toBe(false);
  await page.bringToFront();
  await alibi.worker.evaluate(async () => {
    const { gen = 0 } = await chrome.storage.session.get('gen');
    await chrome.storage.session.set({ gen: gen + 1 });
    await globalThis.alibi.resyncTabs(await globalThis.alibi.getSettings());
  });
  expect(await stale()).toBe(true);
  expect(await page.evaluate(() => window.before)).toBe(true);
  // not while there is typed text to lose
  await page.fill('#typed', 'half a message');
  await page.waitForTimeout(9500);
  expect(await page.evaluate(() => window.before)).toBe(true);
  await page.fill('#typed', '');
  await alibi.worker.evaluate(async () => globalThis.alibi.resyncTabs(await globalThis.alibi.getSettings()));
  await expect.poll(() => page.evaluate(() => window.before).catch(() => true), { timeout: 15_000 }).toBeUndefined();
  expect(await stale()).toBe(false);
});

async function setupPage(context, extensionId) {
  const page = await context.newPage();
  await page.addInitScript(() => { if (chrome.system) chrome.system.display.getInfo = async () => []; }); // crashes headless Chromium
  await context.route('https://example.com/', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Example</title><p>Example' }));
  await page.goto(`chrome-extension://${extensionId}/welcome.html`);
  return page;
}

test('setup page: goes from the first choice to a passed check', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false });
  const page = await setupPage(context, extensionId);
  await expect(page.locator('#step-scripts')).toHaveClass('done');
  await expect(page.locator('#step-vpn')).toHaveClass('todo');
  await page.click('#vpn [data-v="none"]');
  await expect(page.locator('#step-vpn')).toHaveClass('done');
  await page.click('#run-check');
  await expect(page.locator('#check-status')).toContainText('out of 100', { timeout: 20_000 });
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
  await expect(page.locator('#step-check')).toHaveClass('done');
});

test('setup page: says so when user scripts are off', async ({ context, worker, extensionId }) => {
  await expect.poll(() => worker.evaluate(() => chrome.action.getBadgeText({})), { timeout: 30_000 }).toBe('!');
  const page = await setupPage(context, extensionId);
  await expect(page.locator('#scripts-status')).toContainText('Still off');
});

test('full check: workers match, and its own reading isn\'t counted as tracking', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const site = await open(context);
  await register(site);
  const tabId = await alibi.worker.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, PAGE);
  const ext = await setupPage(context, extensionId);
  const check = () => ext.evaluate(async (id) => {
    const { checkTab } = await import('./lib/sitecheck.js');
    const state = (await chrome.runtime.sendMessage({ type: 'getState' })).result;
    return Object.fromEntries((await checkTab(id, 'localhost', state)).rows.map((r) => [r.id, r]));
  }, tabId);
  const rows = await check();
  for (const id of ['worker', 'worker-canvas', 'worker-webgl', 'worker-fonts', 'shared-worker', 'service-worker']) expect(rows[id], id).toMatchObject({ status: 'ok' });
  expect(rows['service-worker'].detail).toContain('tried to install');
  expect(rows['layout-fonts'].status).toMatch(/ok|warn/);
  const counters = await alibi.worker.evaluate(async (id) => {
    return Object.keys((await globalThis.alibi.askFrames(id, 'counters'))[0]);
  }, tabId);
  expect(counters).not.toContain('canvas');
  expect(counters).not.toContain('webgl');

  // with the shields off the check must say so
  await alibi.set({ modules: { sharedWorkers: false, serviceWorkers: false } });
  await site.reload();
  const off = await check();
  expect(off['shared-worker'].status).toBe('bad');
  expect(off['service-worker'].status).toBe('warn');
});

/** Pages load again. The status says so a moment before: the block is lifted last, when everything else is in place. */
const lifted = (alibi) => expect.poll(() => alibi.worker.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules()).some((r) => r.id === 3003))).toBe(true);

for (const kind of ['one the site\'s rules keep Alibi out of', 'one from a data: address', 'one on a site with the workers shield off', 'one started by a worker Alibi does reach']) {
  test(`VPN drop: the WebSocket of a worker Alibi can't reach is cut too (${kind})`, async ({ alibi, context }) => {
    await seesVpn(alibi.worker);
    await alibi.set({ home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } });
    const exit = (ip, countryCode) => alibi.worker.evaluate(async (g) => {
      globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
      globalThis.fetch = async (u, o) => (String(u).startsWith('chrome-extension:') ? globalThis.realFetch(u, o) : new Response(`ip=${g.ip}\nloc=${g.countryCode}\n`));
      await globalThis.alibi.refreshGeo({ force: true });
    }, { ip, countryCode });
    await exit('185.94.192.217', 'BG');
    await lifted(alibi);
    const data = kind.includes('data:');
    const off = kind.includes('shield off');
    const nested = kind.includes('started by a worker');
    if (off) await alibi.set({ siteRules: { localhost: { workers: false, sharedWorkers: false } } });
    const open = new Set();
    const server = createServer((q, r) => {
      const js = q.url === '/ws-worker.js';
      r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html', ...(data || off || nested ? {} : { 'content-security-policy': "worker-src 'self'" }) });
      const ws = `new WebSocket('ws://localhost:${server.address().port}/')`;
      r.end(js ? (nested ? `new Worker(${JSON.stringify(`data:text/javascript,${ws}`)})` : ws) : '<title>ws</title>');
    });
    server.on('upgrade', (req, socket) => {
      open.add(socket);
      // the browser's goodbye: a close frame, or the end of the connection
      const over = () => { open.delete(socket); socket.end(); };
      socket.on('error', over).on('close', over).on('end', over).on('data', over);
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const { port } = server.address();
    try {
      const page = await context.newPage();
      await page.goto(`http://localhost:${port}/`);
      await page.waitForTimeout(300); // the policy reaches the page script a moment after the start
      await page.evaluate(([d, p]) => { window.w = new Worker(d ? `data:text/javascript,new WebSocket('ws://localhost:${p}/')` : '/ws-worker.js'); }, [data, port]);
      await expect.poll(() => open.size).toBe(1);
      await exit('198.51.100.9', 'GR');
      await expect.poll(() => open.size, { timeout: 10_000 }).toBe(0);
    } finally {
      server.closeAllConnections();
      for (const s of open) s.destroy();
      server.close();
    }
  });
}

test('VPN drop: what a worker is still loading is stopped, and it can load again afterwards', async ({ alibi, context }) => {
  await seesVpn(alibi.worker);
  await alibi.set({ home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } });
  const exit = (ip, countryCode) => alibi.worker.evaluate(async (g) => {
    globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
    globalThis.fetch = async (u, o) => (String(u).startsWith('chrome-extension:') ? globalThis.realFetch(u, o) : new Response(`ip=${g.ip}\nloc=${g.countryCode}\n`));
    await globalThis.alibi.refreshGeo({ force: true });
  }, { ip, countryCode });
  await exit('185.94.192.217', 'BG');
  await lifted(alibi);
  const open = new Set();
  const server = createServer((q, r) => {
    if (q.url.startsWith('/endless')) {
      open.add(q.url);
      r.writeHead(200, { 'content-type': 'text/plain' });
      const more = setInterval(() => r.write('x'.repeat(100)), 50);
      r.on('close', () => { clearInterval(more); open.delete(q.url); });
      return;
    }
    r.writeHead(200, { 'content-type': q.url === '/w.js' ? 'text/javascript' : 'text/html' });
    r.end(q.url === '/w.js' ? `const said = {};
      const read = async (name, p) => { try { const b = (await p).body.getReader(); while (!(await b.read()).done); said[name] = 'done'; } catch (e) { said[name] = e.name; } };
      read('fetch', fetch('endless?fetch'));
      read('request', fetch(new Request('/endless?request')));
      const x = new XMLHttpRequest(); x.open('GET', 'endless?xhr'); x.onabort = () => { said.xhr = 'abort'; }; x.send();
      onmessage = async (e) => postMessage(e.data ? await fetch('/').then((r) => r.status, (f) => f.name) : said);` : '<title>loading</title>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const page = await context.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    await page.evaluate(() => { window.w = new Worker('/w.js'); });
    const ask = (what) => page.evaluate((x) => new Promise((r) => { window.w.onmessage = (e) => r(e.data); window.w.postMessage(x); }), what);
    await expect.poll(() => open.size).toBe(3);
    await exit('198.51.100.9', 'GR');
    await expect.poll(() => open.size, { timeout: 5000 }).toBe(0);
    expect(await ask(false)).toEqual({ fetch: 'AbortError', request: 'AbortError', xhr: 'abort' });
    await exit('185.94.192.217', 'BG');
    await lifted(alibi);
    await expect.poll(() => ask(true)).toBe(200);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('requests of a worker say who sent them, and approved scripts load, like without Alibi', async ({ alibi, context }) => {
  const seen = [];
  const server = createServer((q, r) => {
    if (q.url.startsWith('/ref')) seen.push(`${q.url} ${(q.headers.referer || 'nobody').replace(/^http:\/\/[^/]+/, '')}`);
    const js = /\.js/.test(q.url);
    r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html', ...(q.url === '/types' ? { 'content-security-policy': "require-trusted-types-for 'script'" } : {}) });
    r.end(q.url === '/w/w.js' ? `(async () => {
      const said = [];
      let i = 0;
      for (const f of [(u) => fetch(u), (u) => fetch(u, { referrer: '/some/page' }), (u) => fetch(u, { referrer: 'https://other.example/' }), (u) => fetch(u, { referrer: '' }), (u) => fetch(new Request(u)),
        (u) => fetch(new Request(u, { referrer: '/other' })), (u) => fetch(new Request(u), { referrerPolicy: 'no-referrer' }), (u) => fetch(new Request(u, { referrerPolicy: 'no-referrer' })), (u) => fetch(u, { referrer: 'http://[' })]) {
        try { await f('/ref' + i++); said.push('ok'); } catch (e) { said.push(e.name); }
      }
      postMessage(said);
    })()` : js ? 'self.loaded = (self.loaded || 0) + 1;' : '<title>x</title>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const base = `http://localhost:${server.address().port}`;
  const run = async () => {
    const page = await context.newPage();
    await page.goto(`${base}/`);
    const said = await page.evaluate(() => new Promise((r) => { const w = new Worker('/w/w.js'); w.onmessage = (e) => r(e.data); w.onerror = (e) => r(e.message); }));
    await page.goto(`${base}/types`);
    const loaded = await page.evaluate((b) => new Promise((r) => {
      const policy = trustedTypes.createPolicy('page', { createScriptURL: (x) => x });
      const code = `const p = trustedTypes.createPolicy('worker', { createScriptURL: (x) => x }); try { importScripts(p.createScriptURL('${b}/a.js'), p.createScriptURL('${b}/b.js')); postMessage(self.loaded); } catch (e) { postMessage(e.message); }`;
      const w = new Worker(policy.createScriptURL(URL.createObjectURL(new Blob([code]))));
      w.onmessage = (e) => r(e.data);
      w.onerror = (e) => r(e.message);
    }), base);
    await page.close();
    return { said, loaded, seen: seen.splice(0) };
  };
  try {
    const on = await run();
    await alibi.set({ enabled: false });
    const off = await run();
    expect(on).toEqual(off);
    expect(on.loaded).toBe(2);
    expect(on.seen[0]).toBe('/ref0 /w/w.js');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a worker from data: stays strict, and onerror gets its own address and line', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/test/e2e/page.html`);
  expect(await page.evaluate(async () => {
    const ask = (url) => new Promise((r) => { const w = new Worker(url); w.onmessage = (e) => r(e.data); w.onerror = (e) => r(e.message); });
    const strict = await ask('data:text/javascript,"use strict";postMessage(function () { return this === undefined; }())');
    const bad = URL.createObjectURL(new Blob(['self.onerror = (m, f, l) => { postMessage([f, l]); return true; };\nthrow new Error("x");']));
    const [file, line] = await ask(bad);
    const loose = await ask('data:text/javascript,/* not "use strict" */ var x = "use strict"; postMessage(function () { return this === undefined; }())');
    const say = 'postMessage(function () { return this === undefined; }())';
    const from = (src) => ask(`data:text/javascript,${encodeURIComponent(src)}`);
    const many = '/* one */ // two\n'.repeat(3000);
    const forms = [];
    for (const src of [`${many}'use strict'\n${say}`, `${many}${say}`, `'use strict'.length;${say}`, `'use strict' /* x */;${say}`, `\ufeff"use strict";${say}`, `"use strict"\n+1;${say}`,
      `"use strict"/*x*/+1;${say}`, `"use strict"\ninstanceof Object;${say}`, `"use strict"\n/2;${say}`, `"use strict" // x\n${say}`, `"other";\n"use strict";${say}`, `#!x\n"use strict";${say}`, `#!x\n${say}`]) forms.push(await from(src));
    // in the page too
    const wrong = `data:text/javascript,${encodeURIComponent('var a;\nthrow new Error("x");')}`;
    const seen = await new Promise((r) => { new Worker(wrong).onerror = (e) => { e.preventDefault(); r([e.filename === wrong, e.lineno].join()); }; });
    const kept = await ask(URL.createObjectURL(new Blob(['const f = () => {}; self.onerror = f; const a = self.onerror === f; self.onerror = null; postMessage([a, self.onerror]);'])));
    return [strict, file === bad, line, loose, ...kept, forms.join(), seen];
  })).toEqual([true, true, 2, false, true, null, 'true,false,false,true,true,false,false,false,false,true,true,true,false', 'true,2']);
});

test('a worker whose file is missing isn\'t Alibi\'s doing; one that only fails with Alibi in it is', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const server = createServer((q, r) => {
    const [type, body] = { '/': ['text/html', '<title>w</title>'], '/image.js': ['image/png', 'postMessage(1)'], '/throws.js': ['text/javascript', 'var a;\nthrow new Error("mine");'], '/ok.js': ['text/javascript', 'let s = 5; postMessage(s)'] }[q.url] || [];
    r.writeHead(type ? 200 : 404, { 'content-type': type || 'text/plain' });
    r.end(body || 'no');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const at = `http://localhost:${server.address().port}`;
    const look = async (file) => {
      const page = await context.newPage();
      await page.goto(`${at}/`);
      const said = await page.evaluate((f) => new Promise((r) => {
        const w = new Worker(f);
        w.onmessage = (e) => r(e.data);
        w.onerror = (e) => { e.preventDefault(); r(e.message ? [e.message, new URL(e.filename).pathname, e.lineno].join() : 'didn\'t start'); };
      }), file);
      const dead = await alibi.worker.evaluate(async () => {
        const [t] = (await chrome.tabs.query({})).filter((x) => /localhost:\d+\/$/.test(x.url || '') && !x.url.includes(':8765'));
        return (await globalThis.alibi.tabProtection(t.id)).dead;
      });
      await page.close();
      return [said, dead];
    };
    expect(await look('/ok.js')).toEqual([5, 0]);
    expect(await look('/throws.js')).toEqual(['Uncaught Error: mine,/throws.js,2', 0]);
    expect((await look('/missing.js'))[1]).toBe(0);
    expect((await look('/image.js'))[1]).toBe(1); // importScripts is stricter about the type
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a sound worklet where the page\'s policy forbids Alibi\'s script: nothing is reported to the site', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  let reports = 0;
  const server = createServer((q, r) => {
    const js = q.url === '/w.js';
    if (q.url === '/report') reports++;
    r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html', ...(js || q.url === '/free' ? {} : { 'content-security-policy': "script-src 'self'; report-uri /report" }) });
    r.end(js ? 'registerProcessor("zone", class extends AudioWorkletProcessor { constructor() { super(); this.port.postMessage(new Date(0).getHours()); } process() { return false; } });' : '<title>worklet</title>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const look = async (path) => {
      const page = await context.newPage();
      await page.goto(`http://localhost:${server.address().port}${path}`);
      await page.waitForTimeout(300); // the policy reaches the page script a moment after the start
      return page.evaluate(async () => {
        let reported = 0;
        document.addEventListener('securitypolicyviolation', () => { reported++; });
        const ac = new OfflineAudioContext(1, 128, 44100);
        await ac.audioWorklet.addModule('/w.js');
        const hours = await new Promise((r) => { new AudioWorkletNode(ac, 'zone').port.onmessage = (e) => r(e.data); ac.startRendering(); });
        await new Promise((r) => { setTimeout(r, 200); });
        return { reported, hours };
      });
    };
    expect(await look('/free')).toEqual({ reported: 0, hours: 9 });
    const strict = await look('/');
    expect({ ...strict, reports }).toEqual({ reported: 0, hours: expect.any(Number), reports: 0 });
  } finally { server.closeAllConnections(); server.close(); }
});
