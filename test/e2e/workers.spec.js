// Shared and service workers, live connections, the full site check and the setup page (1.5.0).
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import http from 'node:http';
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

// The page's own first script is faster than bridge.js, which has to ask the background for the policy.
const FIRST_SCRIPT = {
  'no policy': [null, true],
  "worker-src 'self'": ["worker-src 'self'", false],
  "child-src 'self'": ["child-src 'self'", false],
  "script-src 'self'": ["script-src 'self' 'nonce-a'", false],
  "default-src 'self'": ["default-src 'self'; script-src-elem 'nonce-a'", false],
  'two policies': ["worker-src 'self' blob:, worker-src 'self'", false],
  'blob: allowed': ["worker-src 'self' blob:", true],
  'blob: allowed, but not for scripts': ["worker-src 'self' blob:; script-src 'self' 'nonce-a'", true],
};
for (const [name, [policy, covered]] of Object.entries(FIRST_SCRIPT)) {
  test(`workers started by a page's first script run and get every message: ${name}`, async ({ alibi, context }) => {
    await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
    const tz = 'tz: Intl.DateTimeFormat().resolvedOptions().timeZone';
    const js = {
      '/worker.js': `let n = 0; onmessage = (e) => { const { data } = e; if (data.fail) throw new Error('own'); postMessage({ n: ++n, text: data.text, bytes: data.buffer && data.buffer.byteLength, ${tz} }); if (data.port) data.port.postMessage('port'); };`,
      '/hello.js': `postMessage({ ${tz} });`,
      '/shared.js': `onconnect = (e) => { const p = e.ports[0]; p.onmessage = (m) => p.postMessage({ text: m.data, ${tz} }); };`,
    };
    const first = `
      const until = (start) => new Promise((done) => { start(done); setTimeout(() => done('nothing'), 6000); });
      window.out = Promise.all([
        until((done) => {
          const w = window.w = new Worker('/worker.js');
          const got = [];
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = (e) => got.push(e.data);
          w.onmessage = (e) => { got.push({ ...e.data, same: e.target === w }); if (got.length === 5) done(got); };
          w.onerror = (e) => done('error ' + e.message);
          const buffer = new ArrayBuffer(8);
          w.postMessage({ text: 'a' });
          w.postMessage({ text: 'b', buffer }, [buffer]);
          w.postMessage({ text: 'c', port: port2 }, { transfer: [port2] });
          window.gone = buffer.byteLength;
          try { w.postMessage(() => {}); } catch (e) { window.refused = e.message; }
          setTimeout(() => w.postMessage({ text: 'd' }), 0);
        }),
        until((done) => { const w = new Worker('/hello.js'); w.addEventListener('message', (e) => done(e.data)); w.addEventListener('error', () => done('error')); }),
        until((done) => { const w = new Worker('/hello.js', { type: 'module' }); w.onmessage = (e) => done(e.data); w.onerror = () => done('error'); }),
        until((done) => { const w = new Worker('/worker.js'); w.onerror = (e) => { e.preventDefault(); done(e.message); }; w.postMessage({ fail: true }); }),
        until((done) => { const w = new SharedWorker('/shared.js'); w.port.onmessage = (e) => done({ ...e.data, same: w.port === e.target }); w.onerror = () => done('error'); w.port.postMessage('hi'); }),
      ]);
      const over = new Worker('/hello.js'); // ended at once: it must not come back
      over.onmessage = () => { window.back = true; };
      over.terminate();`;
    const server = createServer((q, r) => {
      r.writeHead(200, { 'content-type': js[q.url] ? 'text/javascript' : 'text/html', ...(policy && !js[q.url] ? { 'content-security-policy': policy } : {}) });
      r.end(js[q.url] || `<!doctype html><title>first</title><script nonce="a">${first}</script>`);
    });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const page = await open(context, `http://localhost:${server.address().port}/`);
    const [talk, hello, mod, error, shared] = await page.evaluate(() => window.out);
    expect(talk.filter((x) => x !== 'port').map((x) => [x.n, x.text, x.bytes, x.same])).toEqual([[1, 'a', undefined, true], [2, 'b', 8, true], [3, 'c', undefined, true], [4, 'd', undefined, true]]);
    expect(talk).toContain('port');
    expect(error).toMatch(/own/);
    expect(await page.evaluate(() => [window.gone, window.refused, window.back])).toEqual([0, expect.stringMatching(/^Failed to execute 'postMessage' on 'Worker'/), undefined]);
    for (const r of [talk[0], hello, ...(name.includes('scripts') ? [] : [mod]), shared]) {
      expect(r.tz).toBeTruthy();
      if (covered) expect(r.tz).toBe('Asia/Tokyo');
    }
    expect(mod.tz).toBeTruthy();
    expect(shared).toMatchObject({ text: 'hi', same: true });
    server.closeAllConnections();
    server.close();
  });
}

// Also from the page's first script, before Alibi knows the policy.
const TYPES = "require-trusted-types-for 'script'";
for (const [name, headers, covered] of [
  ['Trusted Types', { 'content-security-policy': TYPES }, true],
  ['Trusted Types, any name', { 'content-security-policy': `${TYPES}; trusted-types *` }, true],
  ['Trusted Types, only the site\'s own names', { 'content-security-policy': `${TYPES}; trusted-types mine default` }, false], // a module needs no approval
  ['a policy that only reports', { 'content-security-policy-report-only': "worker-src 'self'" }, true],
]) {
  test(`workers from a site's own files run with Alibi in them: ${name}`, async ({ alibi, context }) => {
    await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
    const tz = 'Intl.DateTimeFormat().resolvedOptions().timeZone';
    const js = {
      '/worker.js': `postMessage(${tz});`,
      '/shared.js': `onconnect = (e) => e.ports[0].postMessage(${tz});`,
    };
    const first = `
      const mine = window.trustedTypes.createPolicy('mine', { createScriptURL: (u) => u });
      const ask = (make) => new Promise((done) => {
        const w = make();
        (w.port || w).onmessage = (e) => done(e.data);
        w.onerror = (e) => done('error ' + e.message);
        setTimeout(() => done('nothing'), 6000);
      });
      window.start = (url) => Promise.all([
        ask(() => new Worker(url('/worker.js'))), ask(() => new SharedWorker(url('/shared.js'))),
        ask(() => new Worker(url('/worker.js'), { type: 'module' })), ask(() => new SharedWorker(url('/shared.js'), { type: 'module' })),
      ]);
      window.out = [window.start((u) => mine.createScriptURL(u))];`;
    const server = createServer((q, r) => {
      r.writeHead(200, { 'content-type': js[q.url] ? 'text/javascript' : 'text/html', ...(js[q.url] ? {} : headers) });
      r.end(js[q.url] || `<!doctype html><title>types</title><script>${first}</script>`);
    });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    try {
      const page = await open(context, `http://localhost:${server.address().port}/`);
      const expected = [covered, covered, true, true];
      const check = (got, when) => got.forEach((x, i) => {
        expect(x, `${when} ${i}`).toMatch(/^\w+\/\w+$|^UTC$/);
        if (expected[i]) expect(x, `${when} ${i}`).toBe('Asia/Tokyo');
      });
      check(await page.evaluate(() => window.out[0]), 'at once');
      check(await page.evaluate(() => window.start((u) => mine.createScriptURL(u))), 'later'); // eslint-disable-line no-undef
      check(await page.evaluate(() => { trustedTypes.createPolicy('default', { createScriptURL: (u) => u }); return window.start((u) => u); }), 'default policy');
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
}

test('a worker\'s own file runs whatever type the server calls it, unless the server forbids that', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const types = { '/js': 'text/javascript', '/text': 'text/plain', '/bytes': 'application/octet-stream', '/none': '', '/json': 'application/json', '/nosniff': 'text/plain', '/throws': 'text/plain' };
  const server = createServer((q, r) => {
    const type = types[q.url];
    r.writeHead(200, { 'content-type': type ?? 'text/html', ...(q.url === '/nosniff' ? { 'x-content-type-options': 'nosniff' } : {}) });
    r.end(type === undefined ? '<title>types</title>' : q.url === '/throws' ? '\nthrow new Error("mine")' : 'let own = "ä"; postMessage([own, Intl.DateTimeFormat().resolvedOptions().timeZone].join());');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const page = await open(context, `http://localhost:${server.address().port}/`);
    const run = (u) => page.evaluate((url) => new Promise((done) => {
      const w = new Worker(url);
      w.onmessage = (e) => done(e.data);
      w.onerror = (e) => { e.preventDefault(); done(['error', e.message, new URL(e.filename || location.href).pathname, e.lineno].join()); };
    }), u);
    for (const u of ['/js', '/text', '/bytes', '/none', '/json']) expect(await run(u), u).toBe('ä,Asia/Tokyo');
    expect(await run('/nosniff')).toMatch(/^error/);
    expect(await run('/throws')).toBe('error,Uncaught Error: mine,/throws,2');
  } finally {
    server.closeAllConnections();
    server.close();
  }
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

test('while sites are blocked, no shared worker gets a WebSocket out: from before, and new', async ({ alibi, context }) => {
  test.skip(!!process.env.ALIBI_OFFLINE, 'needs network');
  const seen = [];
  const server = createServer((q, r) => {
    r.writeHead(200, { 'content-type': q.url === '/shared.js' ? 'text/javascript' : 'text/html' });
    r.end(q.url === '/shared.js' ? code : '<title>sockets</title>');
  });
  server.on('upgrade', (q, socket) => { seen.push(q.url); socket.on('error', () => {}); socket.end('HTTP/1.1 400 no\r\n\r\n'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const base = `localhost:${server.address().port}`;
  // tells how the attempt ended, and what the page would see of it
  const code = `onconnect = (e) => { const p = e.ports[0]; p.onmessage = (m) => {
    const out = {};
    const ws = new WebSocket('ws://${base}/' + m.data);
    out.at = [ws.url, ws.readyState, ws instanceof WebSocket];
    try { new WebSocket('http://['); } catch (x) { out.wrong = x.name; }
    try { new WebSocket('ws://${base}/#part'); } catch (x) { out.hash = x.name; }
    const stream = typeof WebSocketStream === 'function' ? new WebSocketStream('ws://${base}/stream-' + m.data).opened.then(() => 'open', () => 'failed') : 'failed';
    ws.onclose = async (c) => { p.postMessage({ ...out, end: [c.code, c.wasClean, ws.readyState], stream: await stream }); };
  }; p.postMessage('up'); };`;
  try {
    await alibi.set({ deferToBrave: false, vpn: { type: 'system' }, connection: { auto: false, onDrop: 'block' } });
    await alibi.call({ type: 'saveHome' });
    const page = await open(context, `http://${base}/`);
    const start = (names) => page.evaluate(async ([list, src]) => {
      window.ports ||= {};
      const urls = { file: '/shared.js', blob: URL.createObjectURL(new Blob([src])), data: `data:text/javascript,${encodeURIComponent(src)}` };
      await Promise.all(list.map((n) => new Promise((up) => {
        const { port } = new SharedWorker(urls[n.split('-')[0]], n);
        window.ports[n] = port;
        port.onmessage = up;
      })));
    }, [names, code]);
    const connect = (n) => page.evaluate((name) => new Promise((done) => {
      window.ports[name].onmessage = (e) => done(e.data);
      window.ports[name].postMessage(name);
      setTimeout(() => done('nothing'), 5000);
    }), n);
    const says = (n) => ({ at: [`ws://${base}/${n}`, 0, true], wrong: 'SyntaxError', hash: 'SyntaxError', end: [1006, false, 3], stream: 'failed' });
    await start(['file', 'blob']);
    for (const n of ['file', 'blob']) expect(await connect(n)).toEqual(says(n));
    expect(seen.length).toBeGreaterThanOrEqual(2); // they do get out with the VPN
    await alibi.worker.evaluate(() => chrome.storage.session.remove('dropOverride'));
    await alibi.worker.evaluate(() => globalThis.alibi.rebuild('drop'));
    await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(true);
    await start(['blob-new', 'data-new']);
    seen.length = 0;
    for (const n of ['file', 'blob', 'blob-new', 'data-new']) expect(await connect(n), n).toEqual(says(n));
    expect(seen).toEqual([]);
    await alibi.call({ type: 'saveHome' }); // allowed again
    await expect.poll(async () => (await alibi.state()).status.connection.block).toBeFalsy();
    // the browser itself waits up to five seconds after several connections that failed
    for (const n of ['file', 'blob', 'blob-new']) await expect.poll(async () => { await connect(n); return seen.includes(`/${n}`); }, { timeout: 25_000 }).toBe(true);
  } finally {
    server.closeAllConnections();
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
  let asked = 0;
  const server = createServer((q, r) => {
    const [type, body] = q.url === '/once.js' && asked++ ? [] : { '/': ['text/html', '<title>w</title>'], '/once.js': ['text/plain', 'postMessage(1)'], '/image.js': ['image/png', 'postMessage(1)'], '/throws.js': ['text/javascript', 'var a;\nthrow new Error("mine");'], '/ok.js': ['text/javascript', 'let s = 5; postMessage(s)'] }[q.url] || [];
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
    expect(await look('/image.js')).toEqual(['didn\'t start', 0]); // the browser refuses that one itself
    expect((await look('/once.js'))[1]).toBe(1); // importScripts is stricter about the type, and this server gives a file only once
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

/** Pages at / and /frame, a counting shared worker, and one that keeps a WebSocket open. */
async function familySite(sockets) {
  const code = {
    '/count.js': 'let n = 0; onconnect = (e) => e.ports[0].postMessage([++n, Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.hardwareConcurrency]);',
    '/zone.js': 'onconnect = (e) => { const p = e.ports[0]; p.onmessage = () => p.postMessage(Intl.DateTimeFormat().resolvedOptions().timeZone); p.postMessage("up"); };',
    '/socket.js': `let all = [], state = 'starting'; const ws = new WebSocket('${sockets}'); const tell = (s) => { state = s; for (const p of all) p.postMessage(s); }; ws.onopen = () => tell('open'); ws.onclose = () => tell('closed'); onconnect = (e) => { all.push(e.ports[0]); e.ports[0].postMessage(state); };`,
  };
  const server = createServer((q, r) => {
    const path = q.url.split('?')[0];
    r.writeHead(200, { 'content-type': code[path] ? 'text/javascript' : 'text/html', ...(path === '/nonce' && { 'content-security-policy': `script-src 'self' 'nonce-${Math.random().toString(36).slice(2)}' blob:; worker-src 'self' blob:` }), ...(path === '/strict' && { 'content-security-policy': "require-trusted-types-for 'script'; trusted-types mine" }) });
    r.end(code[path] || `<title>${path}</title><body>`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const { port } = server.address();
  return { at: `http://localhost:${port}`, other: `http://127.0.0.1:${port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
const addFrame = (where, src) => where.evaluate((u) => new Promise((r) => { const f = document.createElement('iframe'); f.src = u; f.onload = () => r(); document.body.append(f); }), src);
const countIn = (frame, file = '/count.js', opts) => frame.evaluate(([u, o]) => new Promise((r) => {
  const w = new SharedWorker(u, o);
  (window.kept ||= []).push(w);
  w.port.onmessage = (e) => r(e.data);
  w.onerror = () => r('error');
  setTimeout(() => r('nothing'), 5000);
}), [file, opts]);

test('a page and its frames of the same site have one shared worker, like without Alibi', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const site = await familySite('ws://localhost:1');
  try {
    const page = await context.newPage();
    await page.goto(`${site.at}/`);
    await addFrame(page, '/frame?a');
    await addFrame(page, '/frame?b');
    const [, a, b] = page.frames();
    await addFrame(a, '/frame?deep');
    const deep = a.childFrames()[0];
    const threads = await page.evaluate(() => navigator.hardwareConcurrency);
    const order = [a, page, b, deep, a]; // a frame starts it, not the page
    for (let i = 0; i < order.length; i++) expect(await countIn(order[i])).toEqual([i + 1, 'Asia/Tokyo', threads]);
    // a name or a type of its own: another worker
    expect((await countIn(b, '/count.js', { name: 'other' }))[0]).toBe(1);
    expect((await countIn(b, '/count.js', { type: 'module' }))[0]).toBe(1);
    expect((await countIn(page, '/count.js', { type: 'module' }))[0]).toBe(2);
    // the frame that started it goes: the others keep it, and new ones find it
    await page.evaluate(() => document.querySelector('iframe').remove());
    expect((await countIn(b))[0]).toBe(6);
    await addFrame(page, '/frame?late');
    expect((await countIn(page.frames().at(-1)))[0]).toBe(7);
    // an empty frame, by its own window
    expect(await page.evaluate(() => new Promise((r) => { const f = document.createElement('iframe'); document.body.append(f); const w = new f.contentWindow.SharedWorker('/count.js'); window.kept.push(w); w.port.onmessage = (e) => r(e.data[0]); setTimeout(() => r('nothing'), 5000); }))).toBe(8);
  } finally {
    site.close();
  }
});

test('shared workers: a frame inside another site\'s frame, or with stricter rules, gets a disguised one of its own', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const site = await familySite('ws://localhost:1');
  try {
    const page = await context.newPage();
    await page.goto(`${site.at}/`);
    expect((await countIn(page)).slice(0, 2)).toEqual([1, 'Asia/Tokyo']);
    await addFrame(page, `${site.other}/frame`);
    const foreign = page.frames()[1];
    expect((await countIn(foreign)).slice(0, 2)).toEqual([1, 'Asia/Tokyo']);
    await addFrame(foreign, `${site.at}/frame?inside`); // the browser keeps its workers apart from the page's
    expect((await countIn(foreign.childFrames()[0])).slice(0, 2)).toEqual([1, 'Asia/Tokyo']);
    await addFrame(page, '/strict');
    const strict = page.frames().find((f) => f.url().endsWith('/strict'));
    const said = await strict.evaluate(() => new Promise((r) => {
      const url = trustedTypes.createPolicy('mine', { createScriptURL: (u) => u }).createScriptURL('/count.js');
      const w = new SharedWorker(url);
      w.port.onmessage = (e) => r(e.data[0] >= 1 ? 'runs' : e.data);
      setTimeout(() => r('nothing'), 5000);
    }));
    expect(said).toBe('runs');
    expect((await countIn(page))[0]).toBeGreaterThanOrEqual(2);
  } finally {
    site.close();
  }
});

test('shared workers: whoever starts one first doesn\'t give its security policy to the others', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const other = createServer((q, r) => { r.setHeader('access-control-allow-origin', '*'); r.end('x'); });
  await new Promise((r) => { other.listen(0, '127.0.0.1', r); });
  const from = `http://localhost:${other.address().port}/`;
  const policies = { '/lax': null, '/connect': "connect-src 'self'", '/script': "script-src 'self' 'unsafe-inline'" };
  const server = createServer((q, r) => {
    if (q.url === '/s.js') {
      r.setHeader('content-type', 'text/javascript');
      return r.end(`onconnect = (e) => fetch('${from}').then(() => 'ok', () => 'blocked').then((t) => e.ports[0].postMessage(t + ' ' + Intl.DateTimeFormat().resolvedOptions().timeZone));`);
    }
    r.setHeader('content-type', 'text/html');
    if (policies[q.url]) r.setHeader('content-security-policy', policies[q.url]);
    return r.end('<!doctype html><title>x</title><body>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const at = `http://localhost:${server.address().port}`;
  const ask = (f) => f.evaluate(() => new Promise((r) => {
    window.kept = new SharedWorker('/s.js');
    window.kept.onerror = () => r('error');
    window.kept.port.onmessage = (e) => r(e.data);
    setTimeout(r, 5000, 'nothing');
  }));
  try {
    for (const [outer, inner, frameFirst] of [['/lax', '/connect', true], ['/lax', '/connect', false], ['/connect', '/lax', false], ['/connect', '/lax', true], ['/lax', '/script', true]]) {
      const page = await context.newPage();
      await page.goto(at + outer);
      await page.evaluate((u) => new Promise((r) => { const f = document.createElement('iframe'); f.src = u; f.onload = r; document.body.append(f); }), inner);
      const frame = page.frames()[1];
      const first = await ask(frameFirst ? frame : page);
      const second = await ask(frameFirst ? page : frame);
      const said = { [outer]: frameFirst ? second : first, [inner]: frameFirst ? first : second };
      expect(said['/lax'], `${outer} ${inner} ${frameFirst}`).toBe('ok Asia/Tokyo'); // never the other one's rules
      if (said['/script']) expect(said['/script']).toMatch(/^ok /); // can only start without Alibi, but it starts
      await page.close();
    }
  } finally {
    for (const x of [server, other]) { x.closeAllConnections(); x.close(); }
  }
});

test('VPN drop: a shared worker is closed though the frame that started it is gone, and only the others have it', async ({ alibi, context }) => {
  const sockets = await socketServer();
  const site = await familySite(sockets.url);
  try {
    await alibi.set({ deferToBrave: false, vpn: { type: 'system' }, connection: { auto: false, onDrop: 'block' } });
    await alibi.call({ type: 'saveHome' });
    const page = await context.newPage();
    await page.goto(`${site.at}/`);
    await addFrame(page, '/frame?a');
    await addFrame(page, '/frame?b');
    const [, a, b] = page.frames();
    await countIn(a, '/socket.js');
    await countIn(b, '/socket.js');
    await b.evaluate(() => { window.said = []; window.kept[0].port.onmessage = (e) => window.said.push(e.data); });
    await expect.poll(() => countIn(b, '/socket.js')).toBe('open');
    await page.evaluate(() => document.querySelector('iframe').remove());
    await page.waitForTimeout(300);
    expect(await countIn(b, '/socket.js')).toBe('open'); // still there
    await alibi.worker.evaluate(() => chrome.storage.session.remove('dropOverride'));
    await alibi.worker.evaluate(() => globalThis.alibi.rebuild('drop'));
    await expect.poll(() => b.evaluate(() => window.said.at(-1))).toBe('closed');
    const { host } = new URL(sockets.url);
    await expect.poll(async () => (await alibi.state()).status.closed).toEqual([host]); // counted once
  } finally {
    site.close();
    sockets.close();
  }
});

test('VPN change: a shared worker only a frame has follows it', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, vpn: { type: 'extension', provider: 'manual', manualCountry: 'JP' } });
  await expect.poll(async () => (await alibi.state()).persona?.timezone).toBe('Asia/Tokyo');
  const site = await familySite('ws://localhost:1');
  try {
    const page = await context.newPage();
    await page.goto(`${site.at}/`);
    await addFrame(page, '/frame');
    const frame = page.frames()[1];
    expect(await countIn(frame, '/zone.js')).toBe('up');
    const zone = () => frame.evaluate(() => new Promise((r) => { const { port } = window.kept[0]; port.onmessage = (e) => r(e.data); port.postMessage(1); }));
    expect(await zone()).toBe('Asia/Tokyo');
    await alibi.set({ vpn: { type: 'extension', provider: 'manual', manualCountry: 'DE' } });
    await expect.poll(zone).toBe('Europe/Berlin');
  } finally {
    site.close();
  }
});

test('worker files that are missing, refused or wrong: the same events as without Alibi', async ({ alibi, context }) => {
  await alibi.state();
  const server = createServer((q, r) => {
    const js = { '/syntax.js': '\n\n let a = ;', '/throws.js': '\nthrow new Error("boom")', '/nest.js': 'const w = new Worker("/nope.js"); let n = 0; self.onerror = () => { n++; }; w.onerror = (e) => setTimeout(() => postMessage([e.constructor.name, e.isTrusted, n]), 200);' }[q.url];
    if (q.url === '/') r.setHeader('content-type', 'text/html');
    else if (js) r.setHeader('content-type', 'text/javascript');
    else if (q.url === '/image.js') r.setHeader('content-type', 'image/png');
    else r.statusCode = 404;
    r.end(q.url === '/' ? '<!doctype html><title>x</title>' : js || 'x');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const page = await context.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    const got = await page.evaluate(async () => {
      const out = {};
      const on = [];
      const say = (e) => [e.constructor.name, Object.prototype.toString.call(e), e.isTrusted, e.defaultPrevented, e.message, (e.filename || '').split('/').at(-1), e.lineno];
      addEventListener('error', (e) => on.push(say(e)));
      const ask = (n, w) => new Promise((r) => { w.onerror = (e) => { out[n] = say(e); r(); }; w.onmessage = (e) => { out[n] = e.data; r(); }; setTimeout(r, 6000); });
      for (const n of ['nope', 'image', 'syntax', 'throws', 'nest']) await ask(n, new Worker(`/${n}.js`));
      // the browser itself doesn't send this one every time: 21 of 720 never came, without any extension
      for (let i = 0; i < 4 && !out.shared; i++) await ask('shared', new SharedWorker(`/nope.js?${i}`));
      const texts = [() => new Worker(Symbol('x')), () => new SharedWorker(Symbol('x')), () => new Worker('/x', { type: Symbol('x') })].map((f) => { try { f(); } catch (e) { return e.message; } return ''; });
      await new Promise((r) => { setTimeout(r, 300); });
      return { out, on, texts };
    });
    const plain = ['Event', '[object Event]', true, false, null, '', null].map((x) => x ?? undefined);
    const say = (n) => got.out[n].map((x) => x ?? undefined);
    for (const n of ['nope', 'image', 'shared']) expect(say(n), n).toEqual(plain);
    expect(got.out.nest).toEqual(['Event', true, 0]);
    const syntax = ['ErrorEvent', '[object ErrorEvent]', true, false, "Uncaught SyntaxError: Unexpected token ';'", 'syntax.js', 3];
    const boom = ['ErrorEvent', '[object ErrorEvent]', true, false, 'Uncaught Error: boom', 'throws.js', 2];
    expect(got.out).toMatchObject({ syntax, throws: boom });
    expect(got.on).toEqual([syntax, boom]);
    const no = 'Cannot convert a Symbol value to a string';
    expect(got.texts).toEqual([`Failed to construct 'Worker': ${no}`, `Failed to construct 'SharedWorker': ${no}`, `Failed to construct 'Worker': Failed to read the 'type' property from 'WorkerOptions': ${no}`]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('sandboxed and data: frames: covered with and without the user script, and workers get their messages at once', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const inside = `<!doctype html><script>
    const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
    const first = zone();
    const t = performance.now();
    const w = new Worker(URL.createObjectURL(new Blob(['onmessage = () => postMessage(Intl.DateTimeFormat().resolvedOptions().timeZone)'])));
    w.onmessage = (e) => parent.postMessage([first, zone(), e.data, performance.now() - t], '*');
    w.postMessage(1);
  </script>`;
  await context.route('http://localhost:8765/box/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/in') ? inside : '<!doctype html><title>x</title>' }));
  const run = async (how) => {
    const page = await context.newPage();
    await page.goto('http://localhost:8765/box/page');
    const got = await page.evaluate(([h, html]) => new Promise((ok) => {
      const f = document.createElement('iframe');
      f.sandbox = 'allow-scripts';
      if (h === 'address') f.src = '/box/in'; else if (h === 'srcdoc') f.srcdoc = html; else f.src = `data:text/html,${encodeURIComponent(html)}`;
      onmessage = (e) => ok(e.data);
      document.body.append(f);
    }), [how, inside]);
    await page.close();
    return got;
  };
  for (const how of ['address', 'address', 'address', 'srcdoc', 'data']) {
    const [first, later, worker, ms] = await run(how);
    expect([how, first === 'Asia/Tokyo' || (how !== 'address' && first === 'UTC'), later === 'Asia/Tokyo' || later === 'UTC', worker === 'Asia/Tokyo' || worker === 'UTC']).toEqual([how, true, true, true]);
    expect(ms).toBeLessThan(1500);
  }
  // where the browser runs no user script, the other one still covers the frame
  await alibi.worker.evaluate(() => chrome.userScripts.unregister());
  for (let i = 0; i < 3; i++) {
    const page = await context.newPage();
    await page.goto('http://localhost:8765/box/page');
    await page.evaluate(() => { const f = document.createElement('iframe'); f.sandbox = 'allow-scripts'; f.src = '/box/in'; document.body.append(f); });
    await expect.poll(() => page.frames()[1]?.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone).catch(() => ''), { timeout: 5000 }).toBe('Asia/Tokyo');
    await page.close();
  }
});

test('a promise that fails names only the site\'s own lines, in workers and for calls and pictures', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const page = await context.newPage();
  await page.goto('http://localhost:8765/test/e2e/page.html');
  const inWorker = () => page.evaluate(() => new Promise((ok) => {
    const w = new Worker(URL.createObjectURL(new Blob([`(async () => {
      const out = [];
      const no = (name, p) => p.then(() => out.push([name, 'worked']), (e) => out.push([name, typeof e.stack, /alibi/i.test(e.stack)]));
      await no('fetch', fetch('http://localhost:1/'));
      await no('fetch wrong', fetch('http://'));
      await no('picture', new OffscreenCanvas(0, 0).convertToBlob());
      const c = self.caches && await caches.open('x').catch(() => null);
      if (c) await no('cache', c.add('http://localhost:1/'));
      postMessage(out);
    })()`])));
    w.onmessage = (e) => ok(e.data);
  }));
  const inPage = () => page.evaluate(async () => {
    const out = [];
    const no = (name, p) => p.then(() => out.push([name, 'worked']), (e) => out.push([name, typeof e.stack, /alibi/i.test(e.stack)]));
    await no('offer', new RTCPeerConnection().createOffer(1));
    await no('answer', RTCPeerConnection.prototype.createAnswer.call({}));
    await no('picture', new OffscreenCanvas(0, 0).convertToBlob());
    await no('sound', OfflineAudioContext.prototype.startRendering.call({}));
    return out;
  });
  for (const on of [true, false]) {
    await alibi.set({ modules: { canvas: on, audio: on } });
    await page.reload();
    for (const got of [await inWorker(), await inPage()]) {
      expect(got.length).toBeGreaterThan(2);
      for (const [name, stack, named] of got) expect([on, name, stack, named]).toEqual([on, name, 'string', false]);
    }
  }
});

test('a shared worker starts in a frame without the page\'s storage (credentialless), and has the made-up values', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const page = await context.newPage();
  const server = http.createServer((q, r) => {
    r.writeHead(200, { 'content-type': q.url === '/w.js' ? 'text/javascript' : 'text/html' });
    r.end(q.url === '/w.js' ? 'let n = 0; onconnect = (e) => e.ports[0].postMessage([++n, Intl.DateTimeFormat().resolvedOptions().timeZone]);' : '<!doctype html><title>x</title>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    await page.goto(`http://localhost:${server.address().port}/`);
    for (const type of ['classic', 'module']) {
      const got = await page.evaluate(async (type) => {
        const ask = (W) => new Promise((ok) => { const w = new W.SharedWorker('/w.js', { type }); w.onerror = () => ok('error'); w.port.onmessage = (e) => ok(e.data); });
        const out = [await ask(window)];
        for (const credentialless of [false, true]) {
          const f = document.createElement('iframe');
          f.credentialless = credentialless;
          f.src = '/frame';
          await new Promise((r) => { f.onload = r; document.body.append(f); });
          if (credentialless) { // the page can't reach into it: let it ask itself
            const s = `<script>const w = new SharedWorker('/w.js', { type: '${type}' }); w.onerror = () => parent.postMessage('error', '*'); w.port.onmessage = (e) => parent.postMessage(e.data, '*');<\/script>`;
            const g = document.createElement('iframe');
            g.credentialless = true;
            g.srcdoc = s;
            const said = new Promise((r) => { window.onmessage = (e) => r(e.data); });
            document.body.append(g);
            out.push(await said);
          } else out.push(await ask(f.contentWindow));
        }
        return out;
      }, type);
      expect([type, ...got]).toEqual([type, [1, 'Asia/Tokyo'], [2, 'Asia/Tokyo'], [1, 'Asia/Tokyo']]);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('after document.open() an error still names the page\'s own file', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const page = await context.newPage();
  await page.goto('http://localhost:8765/test/e2e/page.html');
  const got = await page.evaluate(() => new Promise((ok) => {
    document.open();
    document.write('<!doctype html><body>x');
    document.close();
    const out = [];
    window.onerror = (m, file) => { out.push(file); return true; };
    setTimeout(() => document.body.appendChild(null));
    setTimeout(() => ok(out), 300);
  }));
  expect(got.length).toBe(1);
  expect(got[0]).not.toMatch(/alibi/i);
});

test('a page and its frame share a shared worker when their policies only differ in the nonce', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const site = await familySite('ws://localhost:1');
  try {
    const page = await context.newPage();
    await page.goto(`${site.at}/nonce`);
    await addFrame(page, '/nonce');
    expect((await countIn(page)).slice(0, 2)).toEqual([1, 'Asia/Tokyo']);
    expect((await countIn(page.frames()[1])).slice(0, 2)).toEqual([2, 'Asia/Tokyo']);
  } finally {
    site.close();
  }
});

test('a wrong call for the cache, in a worker with a file of its own, names only the site\'s lines', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/w.js' ? 'text/javascript' : 'text/html');
    r.end(q.url === '/w.js' ? `(async () => {
      const c = await caches.open('x');
      const out = [];
      for (const [k, ...a] of [['addAll'], ['addAll', 'x'], ['matchAll', undefined, 5], ['keys', undefined, 5]]) await c[k](...a).then(() => out.push('worked'), (e) => out.push(/w\\.js/.test(e.stack) && !/alibi/i.test(e.stack)));
      postMessage(out);
    })()` : '<title>x</title>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const page = await context.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    expect(await page.evaluate(() => new Promise((r) => { new Worker('/w.js').onmessage = (e) => r(e.data); }))).toEqual([true, true, true, true]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
