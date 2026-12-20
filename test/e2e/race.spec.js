// A page that gets into its own frame after the new document exists, but before any extension script.
import { createServer } from 'node:http';
import { test, expect, ORIGIN } from './fixtures.js';

test('race: nothing of the install-wide secrets can be caught in a frame', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' }, siteRules: { 'private.example': { canvas: false } } });
  const st = await alibi.state();
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/test/e2e/page.html`);
  const r = await page.evaluate(async (secrets) => {
    const got = new Set(); let docs = 0; let last = null; let n = 0;
    const { stringify } = JSON;
    const define = Object.defineProperty;
    const flat = (v, depth = 0) => { // strings, and what plain objects hold
      if (typeof v === 'string') return v;
      if (v === null || typeof v !== 'object' || depth > 2 || v === window[0]) return '';
      if (Object.prototype.toString.call(v) !== '[object Object]' && !ArrayBuffer.isView(v)) return '';
      try { return stringify(v) || ''; } catch { return ''; }
    };
    const note = (v) => { const t = flat(v); secrets.forEach((x, i) => { if (x && t.includes(x)) got.add(i); }); };
    const f = document.createElement('iframe');
    document.body.append(f);
    f.src = '/test/e2e/page.html?0';
    const c = new MessageChannel();
    const done = new Promise((res) => {
      c.port1.onmessage = () => {
        const w = window[0]; // an index can't be hooked
        let d = null;
        try { d = w.document; } catch { /* between pages */ }
        if (d && d !== last && d.URL.includes('page.html')) {
          last = d; docs++;
          for (const [o, k] of [[w.TextEncoder.prototype, 'encode'], [w.Object, 'entries'], [w.Object, 'keys'], [w.Object, 'create'], [w.JSON, 'stringify'],
            [w.JSON, 'parse'], [w.Array.prototype, 'push'], [w.Array.prototype, 'map'], [w.String.prototype, 'charCodeAt'], [w.EventTarget.prototype, 'dispatchEvent'], [w.Array.prototype, 'forEach']]) {
            const orig = o[k];
            o[k] = function (...a) { note(this); a.forEach(note); return Reflect.apply(orig, this, a); };
          }
          for (const k of ['private', 'siteSalts', 'masterSeed', 'token', 'site', 'zz']) w.Object.prototype.__defineGetter__(k, function () { note(this); });
          for (let i = 0; i < 64; i++) w.Object.prototype.__defineSetter__(i, function (v) { note(this); note(v); define(this, i, { value: v, writable: true, enumerable: true, configurable: true }); });
          w.Error.prepareStackTrace = (e, cs) => { for (const s of cs) { try { const fn = s.getFunction(); if (fn) { note('' + fn); [...(fn.arguments || [])].forEach((a) => note(a)); } } catch { /* strict */ } } return ''; };
          f.onload = () => { if (++n < 20) f.src = `/test/e2e/page.html?${n}`; else res(); };
        }
        c.port2.postMessage(0);
      };
      c.port2.postMessage(0);
    });
    await Promise.race([done, new Promise((res) => { setTimeout(res, 12000); })]);
    return { docs, caught: [...got] };
  }, [st.settings.masterSeed, 'private.example']);
  expect(r.docs).toBeGreaterThan(5); // it did get in early
  expect(r.caught).toEqual([]);
});

test('a page where bridge.js runs after the core is still connected to Alibi', async ({ alibi, context }) => {
  // Now and then the browser does this by itself, on the first page after the scripts changed.
  // Here it is certain: the page stops after <html>, and bridge.js comes only then.
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  let finish;
  const server = createServer((q, a) => {
    if (q.url !== '/') { a.writeHead(404).end(); return; }
    a.writeHead(200, { 'content-type': 'text/html' });
    a.write(`<!doctype html><html>${' '.repeat(2048)}`);
    finish = () => a.end('<head><title>late</title><script>window.zone = Intl.DateTimeFormat().resolvedOptions().timeZone</script></head><body></body></html>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await alibi.worker.evaluate(async () => {
      const bridge = (await chrome.scripting.getRegisteredContentScripts()).find((s) => s.js.includes('bridge.js'));
      await chrome.scripting.unregisterContentScripts({ ids: [bridge.id] });
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'commit' });
    await expect.poll(() => typeof finish).toBe('function');
    await page.waitForTimeout(300);
    const linked = (inject) => alibi.worker.evaluate(async ([u, files]) => {
      const tab = (await chrome.tabs.query({})).find((t) => (t.url || t.pendingUrl || '') === u);
      if (files) await chrome.scripting.executeScript({ target: { tabId: tab.id }, files, injectImmediately: true });
      return (await globalThis.alibi.tabProtection(tab.id))?.page;
    }, [url, inject]);
    expect(await linked(['bridge.js'])).toBe(true);
    finish();
    await page.waitForFunction(() => window.zone);
    expect(await page.evaluate(() => window.zone)).toBe('Asia/Tokyo'); // in time for the page's first script
    expect(await linked()).toBe(true);
  } finally {
    finish?.();
    server.closeAllConnections();
    server.close();
  }
});

test('without bridge.js the page still never sees the real device', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  await alibi.worker.evaluate(async () => {
    const bridge = (await chrome.scripting.getRegisteredContentScripts()).find((s) => s.js.includes('bridge.js'));
    await chrome.scripting.unregisterContentScripts({ ids: [bridge.id] });
  });
  const server = createServer((q, a) => a.writeHead(200, { 'content-type': 'text/html' })
    .end('<!doctype html><script>window.zone = Intl.DateTimeFormat().resolvedOptions().timeZone</script>'));
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    expect(await page.evaluate(() => window.zone)).toBe('Asia/Tokyo');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
