// Audio, the live clock after a VPN change, and private windows (1.5.0).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { test, expect, ORIGIN } from './fixtures.js';

const PAGE = `${ORIGIN}/test/e2e/page.html`;
async function open(context, url = PAGE) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}

/** The usual audio fingerprint, and sounds whose result a page can know in advance. */
const audio = (page) => page.evaluate(async () => {
  const render = async (build, length = 5000) => {
    const c = new OfflineAudioContext(1, length, 44100);
    build(c);
    const b = await c.startRendering();
    const copy = new Float32Array(length);
    b.copyFromChannel(copy, 0);
    const d = b.getChannelData(0);
    return { d, sameCopy: copy.every((v, i) => v === d[i]) };
  };
  const fingerprint = (delay) => (c) => {
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.value = 10000;
    const k = new DynamicsCompressorNode(c, { threshold: -50, knee: 40, ratio: 12, attack: 0, release: 0.25 });
    o.connect(k).connect(c.destination);
    o.start(delay / 44100);
  };
  const a = await render(fingerprint(0));
  const again = await render(fingerprint(0));
  const constant = await render((c) => { const s = new ConstantSourceNode(c, { offset: 0.3 }); s.connect(c.destination); s.start(); });
  const known = Float32Array.from({ length: 5000 }, (_, i) => Math.sin(i) / 3);
  const played = await render((c) => { const s = c.createBufferSource(); s.buffer = c.createBuffer(1, 5000, 44100); s.buffer.copyToChannel(known, 0); s.connect(c.destination); s.start(); });
  const silence = await render((c) => { c.createOscillator().connect(c.destination); });
  return {
    sum: a.d.slice(4500).reduce((n, v) => n + Math.abs(v), 0),
    stable: again.d.every((v, i) => v === a.d[i]), sameCopy: a.sameCopy,
    constant: constant.d.every((v) => v === Math.fround(0.3)), played: played.d.every((v, i) => v === known[i]), silence: silence.d.every((v) => v === 0),
    native: [BaseAudioContext.prototype.createOscillator, OscillatorNode, DynamicsCompressorNode].every((f) => /\{ \[native code\] \}$/.test(Function.prototype.toString.call(f))),
  };
});

test('audio: differs between sites, stays the same on one, and known sounds come back exactly', async ({ alibi, context }) => {
  await alibi.set({ enabled: false });
  const bare = await audio(await open(context)); // Brave adds noise of its own, also to known sounds
  await alibi.set({ enabled: true, deferToBrave: false });
  await context.route('http://other.test/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>other</title>' }));
  // OfflineAudioContext and copyFromChannel work on plain http too
  const here = await audio(await open(context));
  expect(here).toMatchObject({ stable: true, sameCopy: true, constant: bare.constant, played: bare.played, silence: true, native: true });
  const brave = !!process.env.ALIBI_BROWSER?.includes('brave');
  if (!brave) expect(bare).toMatchObject({ constant: true, played: true });
  expect((await audio(await open(context))).sum).toBe(here.sum);
  const there = await audio(await open(context, 'http://other.test/'));
  expect(there.sum).not.toBe(here.sum);
  await alibi.set({ modules: { audio: false } });
  const real = await audio(await open(context));
  expect(real.sum).not.toBe(here.sum);
  if (!brave) expect(Math.abs(real.sum - here.sum)).toBeLessThan(0.001);
});

const clock = (page) => page.evaluate(() => {
  const d = new Date(Date.UTC(2026, 0, 15, 12));
  return { intl: Intl.DateTimeFormat().resolvedOptions().timeZone, offset: d.getTimezoneOffset(), hours: d.getHours(), text: d.toString(), local: d.toLocaleString('en-US'), lang: navigator.language, langs: navigator.languages.join(), frozen: Object.isFrozen(navigator.languages) && navigator.languages === navigator.languages, locale: new Intl.NumberFormat().resolvedOptions().locale, cores: navigator.hardwareConcurrency };
});
const vpnMoves = (alibi, persona) => alibi.worker.evaluate(async (p) => {
  await globalThis.alibi.handle({ type: 'saveSettings', patch: { persona: p } });
  const { gen = 0 } = await chrome.storage.session.get('gen');
  await chrome.storage.session.set({ gen: gen + 1 });
  await globalThis.alibi.resyncTabs(await globalThis.alibi.getSettings());
}, persona);

test('VPN change: an open tab\'s clock and language follow at once, its device stays', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo', languages: 'ja-JP, ja' } });
  const page = await open(context);
  const before = await clock(page);
  expect(before).toMatchObject({ intl: 'Asia/Tokyo', offset: -540, hours: 21, lang: 'ja-JP' });
  await vpnMoves(alibi, { timezone: 'America/New_York', languages: 'en-US, en' });
  await expect.poll(async () => (await clock(page)).intl).toBe('America/New_York');
  const after = await clock(page);
  expect(after).toMatchObject({ offset: 300, hours: 7, lang: 'en-US', langs: 'en-US,en', frozen: true, locale: 'en-US', cores: before.cores });
  expect(after.text).toMatch(/07:00:00 GMT-0500 \(Eastern Standard Time\)/);
  expect(after.local).toContain('7:00:00 AM');
  await page.reload();
  expect(await clock(page)).toEqual(after); // the reload shows the same place
});

const badge = (alibi) => alibi.worker.evaluate(async (url) => chrome.action.getBadgeText({ tabId: (await chrome.tabs.query({ url }))[0].id }), PAGE);

test('VPN change: workers, new workers and new frames follow too, and nothing is left to reload', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const page = await open(context);
  await page.evaluate(async () => {
    const zone = 'Intl.DateTimeFormat().resolvedOptions().timeZone + new Date(2026, 0, 1).getTimezoneOffset()';
    const url = (s) => URL.createObjectURL(new Blob([s]));
    const one = new Worker(url(`onmessage = () => postMessage(${zone})`));
    const shared = new SharedWorker(url(`onconnect = (e) => { const p = e.ports[0]; p.onmessage = () => p.postMessage(${zone}); }`));
    const ask = (w) => new Promise((done) => { w.onmessage = (e) => done(e.data); w.postMessage(1); });
    window.zones = async () => {
      const fresh = new Worker(url(`onmessage = () => postMessage(${zone})`));
      const f = document.createElement('iframe');
      document.body.append(f);
      const frame = new Function('w', 'with (w) return Intl.DateTimeFormat().resolvedOptions().timeZone + new w.Date(2026, 0, 1).getTimezoneOffset()')(f.contentWindow);
      return [await ask(one), await ask(shared.port), await ask(fresh), frame];
    };
    await window.zones();
  });
  expect(new Set(await page.evaluate(() => window.zones()))).toEqual(new Set(['Asia/Tokyo-540']));
  await vpnMoves(alibi, { timezone: 'America/New_York' });
  await expect.poll(() => page.evaluate(async () => [...new Set(await window.zones())])).toEqual(['America/New_York300']);
  expect(await badge(alibi)).not.toBe('OLD');
});

test('VPN change: the location follows without a reload', async ({ alibi, context }) => {
  await context.grantPermissions(['geolocation'], { origin: ORIGIN });
  await context.setGeolocation({ latitude: 1, longitude: 1 });
  // a country picked by hand: the same path as a new exit, without a lookup that could answer in between
  const country = async (manualCountry, zone) => {
    await alibi.set({ deferToBrave: false, vpn: { type: 'extension', geolocation: 'vpn', provider: 'manual', manualCountry } });
    await expect.poll(async () => { const s = await alibi.state(); return [s.geo?.timezone, s.persona?.timezone]; }).toEqual([zone, zone]);
  };
  await country('JP', 'Asia/Tokyo');
  const page = await open(context);
  const at = () => page.evaluate(() => new Promise((done) => { navigator.geolocation.getCurrentPosition((p) => done([Math.round(p.coords.latitude), Math.round(p.coords.longitude), Math.round(p.coords.toJSON().latitude)]), (e) => done(e.message)); }));
  expect(await at()).toEqual([36, 140, 36]);
  await country('US', 'America/New_York');
  await expect.poll(at).toEqual([41, -74, 41]);
  expect((await clock(page)).intl).toBe('America/New_York');
  expect(await badge(alibi)).not.toBe('OLD');
});

test('fonts: ones you installed are gone from page text too, and document.fonts looks untouched', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const { addedFonts } = await alibi.state();
  test.skip(!addedFonts.length, 'this computer only has stock fonts');
  const url = 'http://fonts.test/';
  await context.route(url, (r) => r.fulfill({ contentType: 'text/html', body: `<style>@font-face{font-family:mine;src:url(/no)} @font-face{font-family:"${addedFonts[1] || 'x'}";src:local("Arial")}</style><p>x<script>
    const width = (f) => { const s = document.createElement('span'); s.style.cssText = 'position:absolute;font-size:40px;white-space:nowrap'; s.style.fontFamily = f; s.textContent = 'mmmwwlliЖλ'; document.body.append(s); const r = s.getBoundingClientRect(); s.remove(); return r.width + ' ' + r.height; };
    const found = (list) => list.filter((f) => ['monospace', 'serif'].some((g) => width(g) !== width(JSON.stringify(f) + ',' + g)));
    window.early = found(${JSON.stringify([addedFonts[0], ...addedFonts.slice(2)])});
    window.stock = found(['Arial', 'Georgia', 'Times New Roman', 'DejaVu Sans', 'Helvetica']);</script>` }));
  const read = async () => {
    const page = await open(context, url);
    return page.evaluate(() => {
      const f = document.fonts;
      const each = [];
      f.forEach((v, k, s) => { each.push(v === k && s === f && v.family); });
      const before = [f.size, [...f].length, [...f.keys()].length, [...f.entries()].length, each.length, f.status];
      const own = new FontFace('own', 'local("Arial")');
      f.add(own);
      const has = f.has(own);
      f.clear();
      return { early: window.early, stock: window.stock, before, has, names: each, cleared: f.size, native: [f.forEach, f.values().next, f.clear, Object.getOwnPropertyDescriptor(FontFaceSet.prototype, 'size').get].every((x) => /\[native code\]/.test(Function.prototype.toString.call(x))) };
    });
  };
  const on = await read();
  await alibi.set({ enabled: false });
  const off = await read();
  if (!process.env.ALIBI_BROWSER?.includes('brave')) expect(off.early.length).toBeGreaterThan(0); // Brave hides them itself
  expect(on.early).toEqual([]);
  expect({ ...on, early: 0 }).toEqual({ ...off, early: 0 });
});

test('refreshing the settings never leaves a page unprotected', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' }, excludedSites: ['off.example'] });
  await alibi.set({ excludedSites: [] });
  const page = await open(context);
  let busy = true;
  const refresh = (async () => { while (busy) await alibi.worker.evaluate(() => globalThis.alibi.rebuild('test')); })();
  const zones = new Set();
  for (let i = 0; i < 60; i++) {
    await page.goto(PAGE);
    zones.add(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone));
  }
  busy = false;
  await refresh;
  expect([...zones]).toEqual(['Asia/Tokyo']);
});

test('private windows are somebody else, and somebody new each time', async () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const profile = mkdtempSync(path.join(tmpdir(), 'alibi-private-'));
  const exe = process.env.ALIBI_BROWSER;
  let context;
  const launch = async () => {
    context = await chromium.launchPersistentContext(profile, {
      ...(exe ? { executablePath: exe } : { channel: 'chromium' }), headless: !process.env.HEADED,
      args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, '--disable-features=DisableLoadExtensionCommandLineSwitch,msWindowTabManagerPublic'],
    });
    return context.serviceWorkers()[0] || context.waitForEvent('serviceworker');
  };
  try {
    const id = (await launch()).url().split('/')[2];
    // each switch restarts the extension, which an unpacked one only survives with a browser restart
    let worker;
    for (const name of ['allow-incognito', 'allow-user-scripts']) {
      const page = await context.newPage();
      await page.goto(`chrome://extensions/?id=${id}`);
      if (page.url().startsWith('edge:')) {
        const what = name === 'allow-incognito' ? 'incognitoAccess' : 'userScriptsAccess';
        await page.evaluate(([x, k]) => { chrome.developerPrivate.updateExtensionConfiguration({ extensionId: x, [k]: true }); }, [id, what]);
      } else {
        const toggle = page.locator(`#${name} cr-toggle, #${name} #crToggle`).first();
        await toggle.waitFor();
        if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
      }
      await page.waitForTimeout(1000);
      await context.close();
      worker = await launch();
    }
    const call = (msg) => worker.evaluate((m) => globalThis.alibi.handle(m), msg);
    await expect.poll(async () => (await call({ type: 'sync' }), (await call({ type: 'getState' })).status.mode), { timeout: 15_000 }).toBe('userScripts');
    await call({ type: 'saveSettings', patch: { deferToBrave: false } });

    const look = (incognito) => worker.evaluate(async ([url, priv]) => {
      const win = await chrome.windows.create({ incognito: priv, url });
      let t;
      do {
        await new Promise((r) => { setTimeout(r, 200); });
        [t] = await chrome.tabs.query({ windowId: win.id });
      } while (t.status !== 'complete');
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: t.id }, world: 'MAIN', func: () => {
          const x = new OffscreenCanvas(200, 60).getContext('2d');
          x.fillStyle = '#f60'; // a filled background, like real fingerprint scripts: thin text alone has few pixels to mark
          x.fillRect(0, 0, 200, 60);
          x.fillStyle = '#069';
          x.font = '20px Arial';
          x.fillText('Cwm fjordbank 123', 3, 25);
          // a page that asks by itself must get no answer
          const answered = !document.dispatchEvent(new CustomEvent('alibi-bridge-private', { cancelable: true }));
          return { canvas: String(x.getImageData(0, 0, 200, 60).data), answered };
        },
      });
      await chrome.windows.remove(win.id);
      return r.result;
    }, [PAGE, incognito]);
    const normal = await look(false);
    const first = await look(true);
    await worker.evaluate(() => new Promise((r) => { setTimeout(r, 1000); })); // the new identity is set up
    const second = await look(true);
    expect([normal.answered, first.answered]).toEqual([false, false]);
    expect((await look(false)).canvas).toBe(normal.canvas);
    expect(first.canvas).not.toBe(normal.canvas);
    expect(second.canvas).not.toBe(normal.canvas);
    expect(second.canvas).not.toBe(first.canvas);
    // nothing about private windows on disk, and nothing in memory once the last one closed
    const kept = () => worker.evaluate(async () => {
      const { privateSeed, injectCfg } = await chrome.storage.session.get(['privateSeed', 'injectCfg']);
      return { seed: privateSeed, used: injectCfg.private.masterSeed, disk: JSON.stringify(await chrome.storage.local.get()) };
    });
    const before = await kept();
    expect(before.disk).not.toContain(before.seed);
    expect(before.disk).not.toContain('"private"');
    await look(true);
    await expect.poll(async () => (await kept()).seed).not.toBe(before.seed);
    await expect.poll(async () => (await kept()).used).not.toBe(before.seed);
  } finally {
    if (context) await context.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('fonts: one the made-up system lacks isn\'t found with local(), however a script writes it', async ({ alibi, context }) => {
  const page = await context.newPage();
  await page.goto('http://localhost:8765/test/e2e/page.html');
  const found = (name) => page.evaluate(async (n) => {
    const ways = [`local("${n}")`, `LOCAL('${n}')`, `local(/* x */"${n}"/**/ )`, `local(${n})`, `local("\\${n.charCodeAt(0).toString(16)} ${n.slice(1)}")`,
      `\\6c ocal("${n}")`, `local("${n}"`, { toString: () => `local("${n}")` }];
    return Promise.all(ways.map((w) => new FontFace('t', w).load().then(() => 1, () => 0)));
  }, name);
  const [own, other, theirs] = await page.evaluate(() => (/Windows/.test(navigator.userAgent) ? ['Segoe UI', 'macos', 'Arial'] : ['DejaVu Sans', 'windows', 'Arial']));
  await alibi.set({ enabled: false });
  await page.reload();
  const [before, stock] = [await found(own), await found(theirs)];
  test.skip(!before[0], `${own} isn't installed here`);
  expect(before).toEqual(before.map(() => 1)); // the browser understands each of these
  await alibi.set({ enabled: true, deferToBrave: false, persona: { os: other } });
  await page.reload();
  expect(await found(own)).toEqual(before.map(() => 0));
  expect(await found(theirs)).toEqual(stock); // and the others still load
});
