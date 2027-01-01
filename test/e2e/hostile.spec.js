// Pages that work against Alibi on purpose, and gaps found in the 1.4.5 code review.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { test, expect, ORIGIN } from './fixtures.js';
import { chromium } from '@playwright/test';

const TZ = 'Asia/Tokyo';
const PAGE = `${ORIGIN}/test/e2e/page.html`;

// The real timezone's name is only a secret worth searching for when it names a place: CI runs in
// "UTC", which is also part of ordinary code (getUTCDate).
const zoneSecret = (tz) => (tz.includes('/') ? [tz] : []);

async function setup(alibi, more = {}) {
  await alibi.set({ siteRules: { 'private.example': { canvas: false } }, ...more, persona: { timezone: TZ, ...more.persona } });
  const st = await alibi.state();
  return { real: st.real.timezone, secrets: [st.settings.masterSeed, 'private.example', ...zoneSecret(st.real.timezone)] };
}
async function open(context, url = PAGE) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
/** Ask Alibi in every frame of a tab, like the popup does. */
const ask = (alibi, url, question) => alibi.worker.evaluate(async ([u, q]) => {
  const [t] = await chrome.tabs.query({ url: u });
  return globalThis.alibi.askFrames(t.id, q);
}, [url, question]);
const expectNone = (text, secrets) => { for (const s of secrets) expect(text).not.toContain(s); };

test('traps on Object.prototype never see the settings', async ({ alibi, context }) => {
  const { secrets } = await setup(alibi);
  const page = await open(context);
  const seen = await page.evaluate(async () => {
    const stringify = JSON.stringify;
    const dump = (o, depth = 0) => {
      if (o === null || typeof o !== 'object') return String(o);
      if (depth > 4) return '';
      return Object.getOwnPropertyNames(o).map((k) => { try { return k + '=' + dump(o[k], depth + 1); } catch { return k; } }).join();
    };
    const got = [];
    const names = ['site', 'loadSalt', 'rotate', 'siteSalts', 'siteRules', 'masterSeed', 'seed', 'sites', 'workerUrl', 'api',
      'kind', 'modules', 'timezone', 'nav', 'gpu', 'screen', 'locale', 'geo', 'webrtc', 'media', 'fonts', 'length', 'env', '0'];
    for (const k of names) {
      Object.defineProperty(Object.prototype, k, { configurable: true, get() { if (this !== window) got.push(dump(this)); }, set() {} });
    }
    Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, get() { got.push(dump(this)); } });
    Object.defineProperty(Array.prototype, 'toJSON', { configurable: true, get() { got.push(dump(this)); } });
    const f = document.createElement('iframe');
    document.body.appendChild(f);
    try { new Worker(URL.createObjectURL(new Blob(['1']))); new Worker('/test/tests.js'); } catch { /* ignore */ }
    for (const k of [...names, 'toJSON']) delete Object.prototype[k];
    delete Array.prototype.toJSON;
    return stringify(got);
  });
  expectNone(seen, secrets);
});

for (const type of ['classic', 'module']) {
  test(`a ${type} worker that reads its own source finds no secrets`, async ({ alibi, context }) => {
    const { secrets } = await setup(alibi);
    const page = await open(context);
    const text = await page.evaluate((t) => new Promise((res) => {
      const src = `(async()=>{const out=[],seen=new Set();const go=async(t)=>{for(const u of t.match(/blob:[^"'\\s)]+?[0-9a-f-]{36}/g)||[]){
        if(seen.has(u))continue;seen.add(u);try{const s=await(await fetch(u)).text();out.push(s);await go(s)}catch(e){}}};
        await go(new Error().stack);postMessage(out.join('|'))})()`;
      const w = new Worker(URL.createObjectURL(new Blob([src])), { type: t });
      w.onmessage = (e) => res(e.data);
      w.onerror = (e) => res('error ' + e.message);
    }), type);
    expect(text).toContain('alibiBoot'); // it did find Alibi's source
    expectNone(text, secrets);
  });
}

test('a page that replaced toString or the event API hears nothing from Alibi', async ({ alibi, context }) => {
  const { secrets } = await setup(alibi);
  await alibi.set({ modules: { detect: true }, tracking: { badge: true } });
  const page = await open(context);
  await page.evaluate(() => {
    window.got = [];
    const note = (v) => { if (typeof v === 'string') window.got.push(v); };
    const wrap = (o, k) => {
      const f = o[k];
      o[k] = function (...a) { note(this); a.forEach(note); if (a[0] instanceof Event) note(a[0].type); return Reflect.apply(f, this, a); };
    };
    wrap(Function.prototype, 'toString');
    for (const k of ['addEventListener', 'dispatchEvent', 'removeEventListener']) wrap(EventTarget.prototype, k);
    const CE = window.CustomEvent;
    window.CustomEvent = function (t, o) { note(t); return new CE(t, o); };
    const f = document.createElement('iframe');
    document.body.append(f);
    wrap(f.contentWindow.Function.prototype, 'toString');
    f.contentWindow.length; document.body.append('x');
  });
  const read = async () => (await ask(alibi, PAGE, 'counters'))[0];
  expect(await read()).toBeTruthy(); // the counter still works there
  await page.waitForTimeout(3500); // the automatic read
  expectNone((await page.evaluate(() => window.got)).join('\n'), [...secrets, 'counters', 'answer', 'covers']);
});

test('document.open keeps the link to Alibi', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  await page.evaluate(() => { document.open(); document.write('<p>new'); document.close(); });
  expect((await ask(alibi, PAGE, 'state'))[0]).toMatchObject({ ok: true, by: 'own', site: 'localhost' });
});

test('a page can\'t talk to Alibi: not over events, not with elements named like it', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context, `${ORIGIN}/test/e2e/eavesdrop.html`);
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.heard)).toEqual([]);
  // <form id="alibi"> makes window.alibi an element, also for the extension's own scripts
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<form id="alibi"><input name="ask"><input name="kin"></form><object name="alibi"></object>');
    const f = document.createElement('iframe');
    f.src = '/test/e2e/page.html';
    return new Promise((r) => { f.onload = r; document.body.append(f); });
  });
  const states = await ask(alibi, `${ORIGIN}/test/e2e/eavesdrop.html`, 'state');
  expect(states.length).toBeGreaterThan(3);
  expect(states.filter((x) => !x || !x.ok)).toEqual([]);
  expect(await page.evaluate(() => Array.from({ length: frames.length }, (_, i) => frames[i]).map((f) => f.Intl.DateTimeFormat().resolvedOptions().timeZone))).toEqual(states.slice(1).map(() => TZ));
});

test('dates: every way to write one gives what a real browser in that timezone gives', async ({ alibi, context }) => {
  await setup(alibi);
  const probe = () => {
    const days = ['2024-1-15', '01-15-2024', ' 2024-01-15', '2024-01-15 ', '2024-01-15', '2024-01', '2024', 'Jan-15-2024', '15-Jan-2024', '2024/01/15', '1/15/2024',
      'Jan 15 2024', 'Mon, 15 Jan 2024', '15 January 2024', 'Monday, January 15, 2024', '+002024-01-15', 'Jan 15 1890', '7/15/2024', 'Sept 5 2024',
      'March 10 2024', 'August 1 2024 (note)', '(GMT) Jan 15 2024'];
    const times = ['', ' 10:00', ' 10:00:05', ' 10:00 PM', ' 10:00 pm', ' 10:00 +0200', ' 10:00 -05:00', ' 10:00-0500', ' 10:00 GMT', ' 10:00 UTC+3',
      ' 10:00 GMT+0200 (x)', ' 10:00Z', ' 10:00 Z', ' 10:00 EST', ' 10:00 PM PDT', ' GMT', ' UTC', ' Z', 'T10:00', 'T10:00:00.5', 'T10:00Z', 'T10:00+02:00', 'T10:00:00-0300'];
    const out = {};
    for (const d of days) for (const t of times) out[d + t] = [Date.parse(d + t), +new Date(d + t)];
    for (const t of ['10:00 +0200 Jan 15 2024', '10:00 Jan 15 2024', 'GMT Jan 15 2024', 'nonsense', '', 'Jan 32 2024']) out[t] = [Date.parse(t), +new Date(t)];
    const s = '2024/01/15 08:00';
    out.objects = [new String(s), [s], { toString: () => s }, { valueOf: () => 5 }, { [Symbol.toPrimitive]: (h) => (h === 'default' ? s : 1) },
      new Date(5), true, null, undefined, 7.9].map((x) => +new Date(x));
    let err = '';
    try { new Date({ toString: () => ({}), valueOf: () => ({}) }); } catch (e) { err = e.name; }
    out.err = err;
    return out;
  };
  const page = await open(context);
  const got = await page.evaluate(probe);
  const exe = process.env.ALIBI_BROWSER;
  const browser = await chromium.launch(exe ? { executablePath: exe, args: ['--disable-features=msWindowTabManagerPublic'] } : { channel: 'chromium' });
  const native = await (await browser.newContext({ timezoneId: TZ })).newPage();
  const want = await native.evaluate(probe);
  await browser.close();
  const wrong = Object.keys(want).filter((k) => JSON.stringify(want[k]) !== JSON.stringify(got[k])).map((k) => `${k}: ${got[k]} instead of ${want[k]}`);
  expect(wrong).toEqual([]);
});

test('document.lastModified is in the persona timezone', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  const diff = await page.evaluate(() => Math.abs(new Date(document.lastModified) - Date.now()));
  expect(diff).toBeLessThan(120_000);
  expect(await page.evaluate(() => /^\d\d\/\d\d\/\d{4} \d\d:\d\d:\d\d$/.test(document.lastModified))).toBe(true);
});

test('frames and workers: object, range, shadow root, sandboxed, data:', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  const r = await page.evaluate(async () => {
    const tz = (w) => w.Intl.DateTimeFormat().resolvedOptions().timeZone;
    const o = {};
    const f = document.createElement('iframe');
    const range = document.createRange();
    range.selectNodeContents(document.body);
    range.insertNode(f);
    o.range = tz(window[0]);
    f.remove();
    const ob = document.createElement('object');
    ob.data = 'about:blank'; ob.type = 'text/html';
    const loaded = new Promise((res) => { ob.onload = res; setTimeout(res, 1000); });
    document.body.append(ob);
    await loaded;
    o.object = tz(ob.contentWindow);
    ob.remove();
    // once the settings have arrived; what the first script sees is in the tests below
    const ask = (set) => new Promise((res) => {
      const g = document.createElement('iframe');
      window.onmessage = (e) => { res(e.data); g.remove(); };
      set(g);
      document.body.append(g);
      setTimeout(() => res('timeout'), 4000);
    });
    const code = '<script>setTimeout(()=>parent.postMessage(Intl.DateTimeFormat().resolvedOptions().timeZone,"*"),500)<\/script>';
    o.sandbox = await ask((g) => { g.sandbox = 'allow-scripts'; g.srcdoc = code; });
    o.data = await ask((g) => { g.src = 'data:text/html,' + encodeURIComponent(code); });
    const work = (url, opt) => new Promise((res) => { const w = new Worker(url, opt); w.onmessage = (e) => res(e.data); w.onerror = (e) => res('error ' + e.message); });
    const src = 'postMessage(Intl.DateTimeFormat().resolvedOptions().timeZone+" é")';
    o.dataWorker = await work('data:text/javascript,' + encodeURIComponent(src));
    o.dataModule = await work('data:text/javascript,' + encodeURIComponent(src), { type: 'module' });
    o.dataBase64 = await work('data:text/javascript;charset=utf-8;base64,' + btoa(unescape(encodeURIComponent(src))));
    const err = (fn) => { try { fn(); return 'allowed'; } catch (e) { return e.name; } };
    o.noUrl = err(() => new Worker());
    o.otherOrigin = err(() => new Worker('http://127.0.0.1:8765/test/tests.js'));
    return o;
  });
  expect(r).toEqual({ range: TZ, object: TZ, sandbox: TZ, data: TZ, dataWorker: TZ + ' é', dataModule: TZ + ' é', dataBase64: TZ + ' é',
    noUrl: 'TypeError', otherOrigin: 'SecurityError' });
});

/** What one realm sees, read in the first script of a frame: no waiting. */
// Large letters: only solid pixels are changed, about 1 in 100, and a few small letters can have none (1.4% of the seeds).
const LOOK = `(() => { const c = document.createElement('canvas'); c.width = 480; c.height = 120; const x = c.getContext('2d');
  x.font = '60px Arial'; x.fillStyle = '#069'; x.fillText('Alibi \\u{1F600} test', 4, 80);
  const g = document.createElement('canvas').getContext('webgl'); const e = g && g.getExtension('WEBGL_debug_renderer_info');
  return { hc: navigator.hardwareConcurrency, dm: navigator.deviceMemory, tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    off: new Date(2026, 0, 5).getTimezoneOffset(), gpu: e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : null, px: c.toDataURL() }; })()`;

/** The same from a browser without Alibi. */
async function bareLook() {
  const exe = process.env.ALIBI_BROWSER;
  const browser = await chromium.launch(exe ? { executablePath: exe, args: ['--disable-features=msWindowTabManagerPublic'] } : { channel: 'chromium' });
  const page = await browser.newPage();
  await page.goto(PAGE);
  const r = await page.evaluate(LOOK);
  await browser.close();
  return r;
}

test('a frame of the same site has the page\'s values from its first script, and lends nobody a real function', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  const real = await bareLook();
  const r = await page.evaluate(async (look) => {
    window.got = {}; window.kept = {};
    const script = (k) => `const w = window.opener || top; w.got[${JSON.stringify(k)}] = ${look};
      w.kept[${JSON.stringify(k)}] = { px: HTMLCanvasElement.prototype.toDataURL, gl: WebGLRenderingContext.prototype.getParameter, hc: Object.getOwnPropertyDescriptor(Navigator.prototype, 'hardwareConcurrency').get };`;
    const html = (k) => `<!doctype html><script>${script(k)}<\/script>`;
    const blob = (k) => URL.createObjectURL(new Blob([html(k)], { type: 'text/html' }));
    const frame = (set, where = document.body) => { const f = document.createElement('iframe'); set(f); where.append(f); return f; };
    frame((f) => { f.srcdoc = html('srcdoc'); });
    frame((f) => { f.src = blob('blob:'); });
    frame((f) => { f.sandbox = 'allow-scripts allow-same-origin'; f.srcdoc = html('sandboxed, same site'); });
    frame(() => {}).contentWindow.location = blob('sent to a blob:');
    frame((f) => { f.srcdoc = `<iframe src="${blob('a frame in a frame')}"></iframe>`; });
    const host = document.createElement('div');
    document.body.append(host);
    host.attachShadow({ mode: 'closed' }).innerHTML = `<iframe src="${blob('closed shadow root')}"></iframe>`;
    for (const t of ['object', 'embed']) { const o = document.createElement(t); o.type = 'text/html'; o[t === 'embed' ? 'src' : 'data'] = blob(t); document.body.append(o); }
    for (let i = 0; i < 60 && Object.keys(window.got).length < 8; i++) await new Promise((done) => { setTimeout(done, 100); });
    // a function taken from each frame, used on the page's own things
    const mine = (0, eval)(look);
    const c = document.createElement('canvas'); c.width = 480; c.height = 120; const x = c.getContext('2d'); // as in LOOK
    x.font = '60px Arial'; x.fillStyle = '#069'; x.fillText('Alibi \u{1F600} test', 4, 80);
    const g = document.createElement('canvas').getContext('webgl'); g && g.getExtension('WEBGL_debug_renderer_info');
    const used = {};
    for (const [k, v] of Object.entries(window.kept)) used[k] = { hc: v.hc.call(navigator), px: v.px.call(c) === mine.px, gpu: g ? v.gl.call(g, 0x9246) : null };
    return { got: window.got, mine, used };
  }, LOOK);
  expect(Object.keys(r.got).sort()).toEqual(['a frame in a frame', 'blob:', 'closed shadow root', 'embed', 'object', 'sandboxed, same site', 'sent to a blob:', 'srcdoc']);
  for (const [k, v] of Object.entries(r.got)) expect(v, k).toEqual(r.mine);
  for (const [k, v] of Object.entries(r.used)) expect(v, `function taken from: ${k}`).toEqual({ hc: r.mine.hc, px: true, gpu: r.mine.gpu });
  if (!/brave/i.test(process.env.ALIBI_BROWSER || '')) expect(r.mine.px).not.toBe(real.px); // Brave draws its own pattern
});

test('a frame cut off from the page never sees the real device, and then has the page\'s values', async ({ alibi, context }) => {
  await setup(alibi, { persona: { tier: 'low' }, deferToBrave: false }); // Brave's own mode leaves the hardware to Brave
  const page = await open(context);
  const real = await bareLook();
  const r = await page.evaluate(async (look) => {
    const got = {};
    addEventListener('message', (e) => { if (e.data && e.data.k) got[e.data.k] = e.data.v; });
    // keeps its functions from the first moment and uses them later, next to fresh ones
    const html = (k) => `<!doctype html><script>const first = ${look};
      const kept = { hc: Object.getOwnPropertyDescriptor(Navigator.prototype, 'hardwareConcurrency').get, D: Date, px: HTMLCanvasElement.prototype.toDataURL, F: Intl.DateTimeFormat };
      const own = navigator.constructor.prototype.toString = function () { return 'the page was here'; };
      const c = document.createElement('canvas'); c.width = 480; c.height = 120; const x = c.getContext('2d'); x.font = '60px Arial'; x.fillStyle = '#069'; x.fillText('Alibi \\u{1F600} test', 4, 80);
      setTimeout(() => top.postMessage({ k: ${JSON.stringify(k)}, v: { first, later: ${look}, keptHc: kept.hc.call(navigator), keptTz: kept.F().resolvedOptions().timeZone, keptOff: new kept.D(2026, 0, 5).getTimezoneOffset(),
        keptPx: kept.px.call(c) === c.toDataURL(), same: [kept.hc === Object.getOwnPropertyDescriptor(Navigator.prototype, 'hardwareConcurrency').get, kept.D === Date, kept.px === HTMLCanvasElement.prototype.toDataURL].join(),
        native: [kept.hc, kept.D, kept.px, kept.F].every((f) => /\\[native code\\]/.test(Function.prototype.toString.call(f))), theirs: navigator.constructor.prototype.toString === own } }, '*'), 1200);<\/script>`;
    const frame = (set) => { const f = document.createElement('iframe'); set(f); document.body.append(f); };
    frame((f) => { f.sandbox = 'allow-scripts'; f.srcdoc = html('srcdoc'); });
    frame((f) => { f.sandbox = 'allow-scripts'; f.src = URL.createObjectURL(new Blob([html('blob:')], { type: 'text/html' })); });
    frame((f) => { f.src = 'data:text/html;charset=utf-8,' + encodeURIComponent(html('data:')); });
    for (let i = 0; i < 80 && Object.keys(got).length < 3; i++) await new Promise((done) => { setTimeout(done, 100); });
    return { got, mine: (0, eval)(look) };
  }, LOOK);
  expect(Object.keys(r.got).sort()).toEqual(['blob:', 'data:', 'srcdoc']);
  // Brave makes up another number of cores in each session, sometimes the same as Alibi: so look for Alibi's own
  expect(r.mine.hc).toBe((await alibi.state()).persona.nav.hardwareConcurrency);
  const brave = /brave/i.test(process.env.ALIBI_BROWSER || '');
  if (!brave) expect(r.mine.hc).not.toBe(real.hc);
  for (const [k, v] of Object.entries(r.got)) {
    expect(v.first.hc, k).toBe(8); // the stand-in
    if (!brave) expect(v.first.hc, k).not.toBe(real.hc);
    expect(v.first.tz, k).toBe('UTC');
    expect(v.first.off, k).toBe(0);
    if (real.gpu) expect(v.first.gpu, k).not.toBe(real.gpu);
    expect(v.first.px, k).not.toBe(real.px);
    // some browsers have no deviceMemory in a data: frame (no secure context). Then it must stay that way
    const mine = k === 'data:' && v.first.dm === undefined ? { ...r.mine, dm: undefined } : r.mine;
    expect({ ...v.later, px: 0 }, k).toEqual({ ...mine, px: 0 });
    expect(v.later.px, k).toBe(r.mine.px);
    expect({ hc: v.keptHc, tz: v.keptTz, off: v.keptOff, px: v.keptPx, same: v.same, native: v.native, theirs: v.theirs }, k)
      .toEqual({ hc: r.mine.hc, tz: r.mine.tz, off: r.mine.off, px: true, same: 'true,true,true', native: true, theirs: true });
  }
});

test('a cut-off frame on a page Alibi leaves alone gets the real values back', async ({ alibi, context }) => {
  await setup(alibi, { modules: { navigator: false, timezone: false } });
  const page = await open(context);
  // with these modules off the page itself sees the real ones (Brave makes up others in each session)
  const { first, real } = await page.evaluate((look) => new Promise((done) => {
    onmessage = (e) => done({ first: e.data, real: (0, eval)(look) });
    const f = document.createElement('iframe'); f.sandbox = 'allow-scripts';
    f.srcdoc = `<script>top.postMessage(${look}, '*')<\/script>`;
    document.body.append(f);
  }), LOOK);
  expect({ hc: first.hc, tz: first.tz }).toEqual({ hc: real.hc, tz: real.tz }); // nothing to hide: no stand-ins
  if (!/brave/i.test(process.env.ALIBI_BROWSER || '')) expect(real.hc).toBe((await bareLook()).hc);
});

test('calls: speakers can be chosen and a saved camera opens after a reload', async ({ alibi, context }) => {
  await setup(alibi);
  await context.grantPermissions(['camera', 'microphone'], { origin: ORIGIN });
  const page = await open(context);
  const first = await page.evaluate(async () => {
    const md = navigator.mediaDevices;
    (await md.getUserMedia({ audio: true, video: true })).getTracks().forEach((t) => t.stop());
    const list = await md.enumerateDevices();
    const pick = (kind) => list.filter((d) => d.kind === kind && !['default', 'communications'].includes(d.deviceId)).map((d) => d.deviceId).pop();
    localStorage.ids = JSON.stringify({ cam: pick('videoinput'), mic: pick('audioinput'), out: pick('audiooutput') });
    return JSON.parse(localStorage.ids);
  });
  for (const step of first.out ? ['cam', 'out', 'ctx', 'apply'] : ['cam', 'apply']) { // CI has no speakers
    await page.reload(); // nothing listed yet on this page
    const r = await page.evaluate(async (s) => {
      const ids = JSON.parse(localStorage.ids);
      const md = navigator.mediaDevices;
      if (s === 'out') { const a = new Audio(); await a.setSinkId(ids.out); return 'ok'; }
      if (s === 'ctx') { await new AudioContext().setSinkId(ids.out); return 'ok'; }
      const st = await md.getUserMedia({ video: { deviceId: { exact: ids.cam } } });
      const tr = st.getVideoTracks()[0];
      if (s === 'apply') await tr.applyConstraints({ deviceId: { exact: ids.cam }, width: 320 });
      return tr.getSettings().deviceId;
    }, step).catch((e) => e.message);
    expect([step, r]).toEqual([step, step === 'cam' || step === 'apply' ? first.cam : 'ok']);
  }
  const wrong = await page.evaluate(() => new Audio().setSinkId('f'.repeat(64)).then(() => 'ok', (e) => e.name));
  expect(wrong).toBe('NotFoundError');
});

test('settings: changes at the same moment are all kept', async ({ alibi }) => {
  await alibi.set({ modules: { audio: false, rects: false, screen: false } });
  await alibi.worker.evaluate(() => Promise.all(['audio', 'rects', 'screen'].map((k) =>
    globalThis.alibi.handle({ type: 'saveSettings', patch: { modules: { [k]: true } } }))));
  expect((await alibi.state()).settings.modules).toMatchObject({ audio: true, rects: true, screen: true });
});

test('paused: no exit lookups; turned back on: the regular checks return', async ({ alibi }) => {
  const alarm = () => alibi.worker.evaluate(async () => !!(await chrome.alarms.get('alibi-geo-check')));
  await alibi.set({ vpn: { type: 'system' } });
  await expect.poll(alarm).toBe(true);
  await alibi.set({ enabled: false });
  await expect.poll(alarm).toBe(false);
  const lookups = () => alibi.worker.evaluate(async () => {
    const real = globalThis.fetch;
    let n = 0;
    globalThis.fetch = () => { n++; return Promise.reject(new Error('test')); };
    await globalThis.alibi.refreshGeo();
    globalThis.fetch = real;
    return n;
  });
  // one that was under way when it was paused may still send its last request, so ask more than once
  await expect.poll(lookups).toBe(0);
  await alibi.set({ enabled: true });
  await expect.poll(alarm).toBe(true);
  expect(await lookups()).toBeGreaterThan(0);
});

test('turning Alibi off for an IP address keeps it on everywhere else', async ({ alibi, context }) => {
  await setup(alibi);
  await alibi.set({ persona: { languages: 'de-DE,de' } });
  for (const site of ['[::1]', '192.168.1.1', 'my_site.example']) {
    const status = await alibi.call({ type: 'toggleSite', site });
    expect([site, status.mode, status.errors.filter((e) => e.startsWith('injection'))]).toEqual([site, 'userScripts', []]);
  }
  await expect(alibi.call({ type: 'toggleSite', site: 'bad site/' })).rejects.toThrow(/excludedSites/); // no such site
  const page = await open(context);
  expect((await page.evaluate(() => window.__early__)).tz).toBe(TZ);
});

test('blocked geolocation: the page can\'t tell that Alibi answers', async ({ alibi, context }) => {
  await alibi.set({ vpn: { geolocation: 'block' } });
  const page = await open(context);
  const r = await page.evaluate(async () => {
    let seen = 0;
    const real = Object.prototype.isPrototypeOf;
    Geolocation.prototype.isPrototypeOf = Object.prototype.isPrototypeOf = function (o) { seen++; return real.call(this, o); };
    const ask = (name) => new Promise((done) => navigator.geolocation[name](() => done('position'), (e) => done(e.code)));
    const codes = [await ask('getCurrentPosition'), await ask('watchPosition')];
    return { seen, codes };
  });
  expect(r).toEqual({ seen: 0, codes: [1, 1] });
});

test('canvas: the rgba-float16 way of reading gets the same pattern as the normal one', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const read = async (page) => page.evaluate(() => {
    const x = document.createElement('canvas').getContext('2d');
    x.fillStyle = '#f60'; x.fillRect(0, 0, 200, 60);
    x.fillStyle = '#069'; x.font = '18px Arial'; x.fillText('Cwm fjordbank 123', 3, 25);
    const b = x.getImageData(5, 3, 150, 50).data;
    const im = x.getImageData(5, 3, 150, 50, { pixelFormat: 'rgba-float16' });
    if (im.pixelFormat !== 'rgba-float16') return null;
    const again = x.getImageData(5, 3, 150, 50, { pixelFormat: 'rgba-float16' }).data;
    return { bytes: [...b], same: b.every((v, i) => im.data[i] === Math.f16round(v / 255)), stable: again.every((v, i) => v === im.data[i]) };
  });
  const page = await open(context);
  const on = await read(page);
  test.skip(!on, 'this browser has no rgba-float16');
  await alibi.set({ modules: { canvas: false } });
  const off = await read(await open(context));
  expect(on.bytes).not.toEqual(off.bytes);
  expect(on.stable).toBe(true);
  // Brave's own randomization, underneath Alibi's, already treats the two formats differently.
  expect(on.same).toBe(off.same);
});

test('WebRTC: with the microphone allowed, no way of reading gives the local address', async ({ alibi, context }) => {
  const probe = (page) => page.evaluate(async () => {
    await navigator.mediaDevices.getUserMedia({ audio: true });
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'turn:127.0.0.1:9?transport=tcp', username: 'a', credential: 'b' }] });
    pc.createDataChannel('x');
    const errors = [];
    pc.onicecandidateerror = (e) => errors.push(`${e.address} ${e.hostCandidate}`);
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((r) => setTimeout(r, 2500));
    const R = await pc.getStats();
    const each = [];
    R.forEach(function (v, k, m) { each.push(v, k, this.ok, m === R); }, { ok: 'this' });
    const stolenNext = Object.getPrototypeOf(R.keys()).next;
    const it = R.values();
    const stolen = [];
    for (let r = stolenNext.call(it); !r.done; r = stolenNext.call(it)) stolen.push(r.value);
    const ice = pc.sctp.transport.iceTransport;
    const ways = {
      get: [...R.keys()].map((k) => R.get(k)), values: [...R.values()], entries: [...R.entries()], loop: [...R], forEach: each, stolen,
      candidates: ice.getLocalCandidates().map((c) => c.candidate), errors, sdp: pc.localDescription.sdp,
    };
    return {
      leaks: Object.keys(ways).filter((k) => /\b\d+\.\d+\.\d+\.(\d+|x)\b/.test(JSON.stringify(ways[k]).replace(/0\.0\.0\.[0x]|127\.0\.0\.1/g, ''))),
      locals: ways.values.filter((s) => s.type === 'local-candidate').length,
      native: [R.get, R.values, R.entries, R.forEach, stolenNext, ice.getLocalCandidates].every((f) => /\[native code\]/.test(Function.prototype.toString.call(f))),
      iterator: RTCStatsReport.prototype[Symbol.iterator] === RTCStatsReport.prototype.entries, size: R.size === ways.values.length, thisArg: each[2], self: each[3],
    };
  });
  const r = await probe(await open(context));
  expect(r).toMatchObject({ leaks: [], native: true, iterator: true, size: true, thisArg: 'this', self: true });
  expect(r.locals).toBeGreaterThan(0);
  await alibi.set({ modules: { webrtc: false } });
  const real = await probe(await open(context)); // the test can see a leak when nothing is filtered
  expect(real.leaks).toEqual(expect.arrayContaining(['get', 'values', 'entries', 'loop', 'forEach', 'stolen', 'candidates']));
});

test('the stack of an error looks the same as without Alibi, as text and as objects, however deep', async ({ alibi, context }) => {
  const look = () => {
    const bad = {
      method: () => HTMLCanvasElement.prototype.toDataURL.call({}),
      getter: () => Object.getOwnPropertyDescriptor(Navigator.prototype, 'hardwareConcurrency').get.call({}),
      ctor: () => new RTCPeerConnection(5),
      native: () => Element.prototype.getAttribute.call({}),
      // page code that runs inside the call
      inside: () => document.createElement('canvas').getContext({ toString() { throw new Error('page'); } }),
    };
    const deep = (n, f) => (n ? deep(n - 1, f) : f()); // the browser keeps 10 frames
    const out = {};
    const read = (name, f) => {
      for (const [k, g] of Object.entries(bad)) {
        for (const n of [0, 3, 20]) {
          let e = null;
          try { deep(n, g); } catch (x) { e = x; }
          out[`${name} ${k} ${n}`] = f(e);
        }
      }
    };
    const shape = (e) => { const { value, get, set, ...d } = Object.getOwnPropertyDescriptor(e, 'stack') || {}; return { ...d, kind: [typeof value, typeof get, typeof set] }; };
    read('text', (e) => [e.name, shape(e), e.stack]);
    const called = [];
    const own = (err, sites) => { called.push(1); return sites.map((s) => `${s.getFunctionName()} ${s.getScriptNameOrSourceURL()} ${s.getLineNumber()}:${s.getColumnNumber()}`); };
    const objects = (e) => { const before = called.length; const s = e.stack; const all = called.length; called.length = 0; return [before, all, s]; };
    Error.prepareStackTrace = own;
    read('objects', objects);
    const kept = [Error.prepareStackTrace === own];
    Object.defineProperty(Error, 'prepareStackTrace', { get: () => own, configurable: true });
    read('through a getter', objects);
    kept.push(typeof Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace').get);
    Object.defineProperty(Error, 'prepareStackTrace', { value: own, configurable: false, writable: true });
    read('fixed', objects);
    kept.push(Error.prepareStackTrace === own, Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace').configurable);
    out.kept = kept;
    out.fresh = Object.getOwnPropertyNames(Error).sort();
    return out;
  };
  const at = async (enabled) => {
    await alibi.set({ deferToBrave: false, enabled });
    const page = await context.newPage();
    await page.goto(PAGE);
    const names = await page.evaluate(() => Object.getOwnPropertyNames(Error).sort());
    return { names, ...await page.evaluate(look) };
  };
  const [bare, mine] = [await at(false), await at(true)];
  expect(JSON.stringify(mine)).not.toContain('alibi');
  // Page code that runs inside a call can ask for the stack itself, so Alibi can't be hidden there
  // (THREAT_MODEL.md). In the errors it throws, at least nothing names Alibi.
  const direct = (x) => Object.fromEntries(Object.entries(x).filter(([k]) => !/ inside /.test(k)));
  expect(direct(mine)).toEqual(direct(bare));
  expect(Object.keys(direct(bare)).length).toBe(4 * 4 * 3 + 3);
});

test('a page can\'t make the tracker counter grow without end', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false });
  const page = await context.newPage();
  await page.goto(PAGE);
  const n = await page.evaluate(() => {
    const c = document.createElement('canvas').getContext('2d');
    for (let i = 0; i < 200; i++) { c.font = `10px a${i}${'a'.repeat(100_000)}`; c.measureText('x'); document.fonts.check(`10px b${i}${'b'.repeat(100_000)}`); }
    return c.font.length;
  });
  expect(n).toBeGreaterThan(100_000); // the browser takes such names
  const size = await alibi.worker.evaluate(async (url) => {
    const t = (await chrome.tabs.query({})).find((x) => x.url === url);
    const frames = await globalThis.alibi.askFrames(t.id, 'counters');
    return [JSON.stringify(frames).length, JSON.stringify(frames).includes('measure')];
  }, page.url());
  expect(size[1]).toBe(true);
  expect(size[0]).toBeLessThan(64 * 1024);
});

test('a cut-off frame that breaks the browser\'s own names never gets the real values, nor the names of hidden fonts', async ({ alibi, context }) => {
  await alibi.worker.evaluate(() => {
    const real = chrome.fontSettings.getFontList.bind(chrome.fontSettings);
    chrome.fontSettings.getFontList = async () => [...(await real()), ...['Algerian', 'Bell MT'].map((n) => ({ fontId: n, displayName: n }))];
  });
  await alibi.set({ deferToBrave: false, persona: { timezone: TZ } });
  const breaks = {
    nothing: '',
    json: 'self.JSON=null',
    promise: "Object.defineProperty(self,'Promise',{get(){throw 1}})",
    navigator: 'self.Navigator=null',
    intl: 'self.Intl=null',
    date: 'self.Date=class{}',
    webgl: 'self.WebGLRenderingContext=null',
    frame: 'delete HTMLIFrameElement.prototype.contentWindow;delete Document.prototype.defaultView',
    fontface: 'const N=self.FontFace;self.FontFace=function(n,s,d){names.push(n);return Reflect.construct(N,[n,s,d],N)}',
    setter: "for(const k of ['names','hide','blanks'])Object.defineProperty(Array.prototype,k,{set(v){names.push(...v)},configurable:true})",
  };
  const inner = (k) => `<!doctype html><script>
    const names=[],st=setTimeout,D=Date,I=Intl,P=parent,nav=navigator;
    const read=()=>{const g=document.createElement('canvas').getContext('webgl');const e=g&&g.getExtension('WEBGL_debug_renderer_info');
      return [new I.DateTimeFormat().resolvedOptions().timeZone,new D(0).getTimezoneOffset(),nav.hardwareConcurrency,g?g.getParameter(e.UNMASKED_RENDERER_WEBGL):null]};
    const first=read();${breaks[k]};
    st(()=>P.postMessage({k:'${k}',first,later:read(),names},'*'),2000);</script>`;
  const page = await open(context);
  const got = await page.evaluate((frames) => new Promise((res) => {
    const out = {};
    window.onmessage = (e) => { out[e.data.k] = e.data; if (Object.keys(out).length === frames.length) res(out); };
    for (const f of frames) document.body.appendChild(document.createElement('iframe')).src = `data:text/html,${encodeURIComponent(f)}`;
  }), Object.keys(breaks).map(inner));
  const { first, later } = got.nothing;
  expect(first.slice(0, 3)).toEqual(['UTC', 0, 8]);
  expect(later.slice(0, 2)).toEqual([TZ, -540]);
  for (const k of Object.keys(breaks)) {
    expect([k, got[k].first]).toEqual([k, first]);
    // the values of this site, or the stand-ins where the frame can't be covered with them
    for (let i = 0; i < 4; i++) expect([k, [first[i], later[i]].includes(got[k].later[i])]).toEqual([k, true]);
    expect([k, got[k].names.filter((n) => /algerian|bell mt/i.test(n))]).toEqual([k, []]);
  }
});

for (const [mode, want] of [['vpn', 'made up'], ['block', 'none'], ['real', 'real']]) {
  test(`location "${mode}": a cut-off frame that kept the browser's functions gets no other place than the page`, async ({ alibi, context }) => {
    const REAL = { latitude: 12.3456, longitude: 65.4321 };
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation(REAL);
    await alibi.set({ deferToBrave: false, persona: { timezone: TZ }, vpn: { type: 'system', provider: 'manual', manualCountry: 'JP', geolocation: mode } });
    await expect.poll(() => alibi.worker.evaluate(() => chrome.storage.session.get('injectCfg').then((r) => r.injectCfg.geo.lat))).toBeGreaterThan(20); // the place is known
    const page = await open(context);
    const got = await page.evaluate(async () => {
      const inner = (k) => `<!doctype html><script>
        const P=parent,lat=Object.getOwnPropertyDescriptor(GeolocationCoordinates.prototype,'latitude').get,json=GeolocationPosition.prototype.toJSON,ask=Geolocation.prototype.getCurrentPosition,g=navigator.geolocation;
        const say=(when)=>ask.call(g,(p)=>P.postMessage({k:'${k}',when,out:[lat.call(p.coords),p.coords.latitude,json.call(p).coords.latitude]},'*'),(e)=>P.postMessage({k:'${k}',when,out:['error '+e.code]},'*'));
        say('first');setTimeout(say,1500,'later');</script>`;
      const out = {};
      window.onmessage = (e) => { if (e.data.k) (out[e.data.k] ||= {})[e.data.when] = e.data.out; };
      const add = (f) => { const i = document.createElement('iframe'); i.allow = 'geolocation *'; f(i); document.body.append(i); };
      add((i) => { i.src = `data:text/html,${encodeURIComponent(inner('data'))}`; });
      add((i) => { i.sandbox = 'allow-scripts'; i.srcdoc = inner('srcdoc'); });
      add((i) => { i.sandbox = 'allow-scripts'; i.src = URL.createObjectURL(new Blob([inner('blob')], { type: 'text/html' })); });
      await new Promise((r) => { setTimeout(r, 4000); });
      const top = await new Promise((r) => { navigator.geolocation.getCurrentPosition((p) => r(p.coords.latitude), (e) => r(`error ${e.code}`)); });
      return { out, top };
    });
    expect(Object.keys(got.out).length).toBeGreaterThanOrEqual(2);
    for (const [k, r] of Object.entries(got.out)) {
      const all = [...(r.first || []), ...(r.later || [])];
      if (want === 'real') expect([k, r.later.every((x) => x === REAL.latitude || /^error/.test(x))]).toEqual([k, true]);
      else expect([k, all.filter((x) => typeof x === 'number' && Math.abs(x - REAL.latitude) < 1)]).toEqual([k, []]);
      if (want === 'made up') expect([k, r.later.every((x) => /^error/.test(x) || Math.abs(x - got.top) < 1)]).toEqual([k, true]);
    }
  });
}

test('a cut-off frame that changes functions Alibi doesn\'t cover is never asked while its real values can be read', async ({ alibi, context }) => {
  test.setTimeout(60_000);
  await alibi.set({ deferToBrave: false, persona: { timezone: TZ } });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  test.skip(zone === TZ || zone === 'UTC', 'needs a computer in another timezone');
  // `spy()` notes the timezone at that moment, of the frame and of a worker started then
  const own = (o, k) => `{const D=Object.defineProperty,F=${o}.${k};D(${o},'${k}',{configurable:true,writable:true,value:function(...a){spy(this);return Reflect.apply(F,this,a)}});}`;
  const root = (k) => `{const D=Object.defineProperty,a=Object.create(null);a.configurable=true;a.get=function(){spy();return undefined};
    a.set=function(v){const d=Object.create(null);d.value=v;d.writable=d.configurable=d.enumerable=true;D(this,'${k}',d)};D(Object.prototype,'${k}',a);}`;
  const tricks = {
    nothing: '',
    resolve: own('Promise', 'resolve'),
    then: own('Promise.prototype', 'then'),
    options: own('Intl.DateTimeFormat.prototype', 'resolvedOptions'),
    utc: own('Date', 'UTC'),
    now: own('Date', 'now'),
    agent: "{const v=navigator.userAgent;Object.defineProperty(navigator,'userAgent',{configurable:true,get(){spy();return v}})}",
    fonts: "{const v=document.fonts;Object.defineProperty(document,'fonts',{configurable:true,get(){spy();return v}})}",
    parents: "for(const o of [Navigator.prototype,Document.prototype,Promise,Date,Intl])Object.setPrototypeOf(o,new Proxy(Object.getPrototypeOf(o),{get(t,k,r){spy();return Reflect.get(t,k,r)},has(t,k){spy();return k in t}}));",
    value: root('value'),
    get: root('get'),
    locked: "{const F=Promise.resolve;Object.defineProperty(Promise,'resolve',{configurable:false,writable:false,value:function(...a){spy();return Reflect.apply(F,this,a)}})}",
    fixed: "Object.defineProperty(navigator,'userAgent',{configurable:false,get(){spy();return 'x'}});",
  };
  const inner = (k) => `<!doctype html><script>{
    const st=setTimeout,say=parent.postMessage.bind(parent),B=Blob,made=URL.createObjectURL,W=Worker,seen={},put=Reflect.defineProperty,NV=Object.create(null);
    const note=(v)=>{const d=Object.create(null);d.value=1;d.enumerable=d.configurable=true;put(seen,String(v),d)};
    let busy=false,left=2;
    const spy=(self)=>{if(busy)return;busy=true;
      try{note(new Intl.DateTimeFormat().resolvedOptions().timeZone)}catch(e){}
      try{if(typeof self==='function'&&self.prototype&&self.prototype.getTimezoneOffset)note(new self(2026,0,15).getTimezoneOffset())}catch(e){}
      try{if(left-->0){const w=new W(made(new B(['postMessage(Intl.DateTimeFormat().resolvedOptions().timeZone)'])));w.addEventListener('message',(e)=>note(e.data))}}catch(e){}
      busy=false};
    ${tricks[k]}
    st(()=>{busy=true;say(['${k}',Object.keys(seen),Intl.DateTimeFormat().resolvedOptions().timeZone],'*')},3000);}</script>`;
  const page = await open(context);
  const got = await page.evaluate((frames) => new Promise((res) => {
    const out = {};
    window.onmessage = (e) => { if (!Array.isArray(e.data)) return; out[e.data[0]] = e.data.slice(1); if (Object.keys(out).length === frames.length) res(out); };
    frames.forEach((f, i) => {
      const el = document.createElement('iframe');
      if (i % 2) el.src = `data:text/html,${encodeURIComponent(f)}`;
      else { el.sandbox = 'allow-scripts'; el.srcdoc = f; }
      document.body.appendChild(el);
    });
  }), Object.keys(tricks).map(inner));
  const real = [zone, String(new Date(2026, 0, 15).getTimezoneOffset())];
  for (const k of Object.keys(tricks)) {
    expect([k, got[k][0].filter((x) => real.includes(x))]).toEqual([k, []]);
    // what a frame locked can't be put back: it keeps the stand-ins
    expect([k, got[k][1]]).toEqual([k, ['locked', 'fixed'].includes(k) ? 'UTC' : TZ]);
  }
});

for (const at of ['a secure page', 'an http page']) {
  test(`a cut-off frame that lays a trap under every name Alibi asks a window for sees nothing real: ${at}`, async ({ alibi, context }) => {
    test.setTimeout(60_000);
    await alibi.set({ deferToBrave: false, persona: { timezone: TZ } });
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    test.skip(zone === TZ || zone === 'UTC', 'needs a computer in another timezone');
    await alibi.worker.evaluate(() => { // the answer takes a moment: every frame begins with the stand-ins
      const get = chrome.storage.session.get.bind(chrome.storage.session);
      chrome.storage.session.get = async (k) => { if (JSON.stringify(k || '').includes('injectCfg')) await new Promise((r) => { setTimeout(r, 1000); }); return get(k); };
    });
    const asked = /const ASKED = '([^']+)'/.exec(readFileSync(new URL('../../inject.js', import.meta.url), 'utf8'))[1].split(' ');
    expect(asked).toEqual(expect.arrayContaining(['Error', 'Navigator', 'MediaDeviceInfo', 'queryLocalFonts', 'SharedWorkerGlobalScope', 'DocumentPictureInPicture']));
    // [which names, how]: `there` are the browser's, `absent` the ones it doesn't have
    const lock = ['Error', 'Navigator', 'Function', 'Promise', 'Object', 'Document', 'JSON', 'FontFace', 'Worker'];
    const kinds = {
      nothing: [[], ''],
      there: ['there', 'configurable:true'],
      absent: ['absent', 'configurable:true'],
      'absent, locked': ['absent', 'configurable:false'],
      // an element answers to a name the browser doesn't have, and an image called `fonts` to document.fonts
      named: [[], '', "for(const n of ['MediaDeviceInfo','queryLocalFonts','DocumentPictureInPicture'])document.body.appendChild(document.createElement('iframe')).name=n;const im=document.body.appendChild(document.createElement('img'));im.name='fonts';"],
      declared: [[], '', '', 'var MediaDeviceInfo={get prototype(){spy();return {}}};function Navigator(){}'],
      // every function and getter the browser has, on its classes, on what they inherit from, and on the objects of the page
      everything: [[], '', `{const app=Reflect.apply,keys=Reflect.ownKeys,up=Reflect.getPrototypeOf,done=new Set(),was=done.has.bind(done),add=done.add.bind(done);
        const lay=(o,deep)=>{if(!o||(typeof o!=='object'&&typeof o!=='function')||o===self||was(o))return;add(o);
          for(const k of keys(o)){const d=own(o,k);if(!d)continue;const v=d.value,g=d.get;
            if(deep&&v)lay(v,deep-1);
            if(!d.configurable||k==='constructor'||k==='prototype')continue;d.__proto__=null;
            if(typeof v==='function')d.value={f(...a){spy(this);return new.target?Reflect.construct(v,a):app(v,this,a)}}.f;
            else if(g)d.get=function(){spy(this);return app(g,this,[])};
            else if('value' in d){delete d.value;delete d.writable;d.get=()=>{spy();return v}}
            put(o,k,d);count++}
          lay(up(o),0)};
        for(const o of [document,navigator,screen,performance,crypto,history,location,document.fonts,navigator.mediaDevices,CSS,up([][Symbol.iterator]()),up(new Map().entries())])try{lay(o,0)}catch(e){}
        for(const k of keys(self)){const d=own(self,k);if(d&&d.value)try{lay(d.value,2)}catch(e){}}}`],
      ...Object.fromEntries(lock.map((n) => [`${n}, locked`, [[n], 'configurable:false']])),
    };
    const inner = (k) => `<!doctype html><body><script>${kinds[k][3] || ''}
      var spy=()=>{};{
      const st=setTimeout,say=parent.postMessage.bind(parent),B=Blob,made=URL.createObjectURL,W=Worker,I=Intl.DateTimeFormat,O=Object,P=Proxy,seen={},own=Reflect.getOwnPropertyDescriptor,put=Reflect.defineProperty;
      let busy=false,left=2,count=0;const ro=I.prototype.resolvedOptions,ask=Reflect.apply,oks=O.keys,A=Array;const zoneNow=()=>ask(ro,new I(),[]).timeZone;const note=(v)=>put(seen,String(v),{__proto__:null,value:1,enumerable:true,configurable:true});
      const first=new I().resolvedOptions().timeZone;
      spy=(self)=>{if(busy)return;busy=true;try{note(zoneNow())}catch(e){}
        try{if(typeof self==='function'&&self.UTC)note(new self(2026,0,15).getTimezoneOffset())}catch(e){}
        try{if(left-->0){const w=new W(made(new B(['postMessage(Intl.DateTimeFormat().resolvedOptions().timeZone)'])));w.addEventListener('message',(e)=>note(e.data))}}catch(e){}busy=false};
      const which=${JSON.stringify(kinds[k][0])},all=${JSON.stringify(asked)};
      const names=which==='there'?all.filter((n)=>own(self,n)?.configurable):which==='absent'?all.filter((n)=>!(n in self)):which;
      for(const n of names){const v=self[n];put(self,n,{__proto__:null,${kinds[k][1] || 'configurable:true'},get(){spy();return v},set(){}})}
      ${kinds[k][2] || ''}
      st(()=>{busy=true;say(['${k}',first,names.length+count,oks(seen),zoneNow()],'*')},5000);}</script>`;
    const url = at === 'a secure page' ? PAGE : 'http://plain.test/';
    if (url !== PAGE) await context.route('http://plain.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>x</title><body>' }));
    const page = await context.newPage();
    await page.goto(url);
    const got = await page.evaluate((frames) => new Promise((res) => {
      const out = {};
      window.onmessage = (e) => { if (!Array.isArray(e.data)) return; out[e.data[0]] = e.data.slice(1); if (Object.keys(out).length === frames.length) res(out); };
      for (const f of frames) document.body.appendChild(document.createElement('iframe')).src = `data:text/html,${encodeURIComponent(f)}`;
    }), Object.keys(kinds).map(inner));
    expect(got.there[1]).toBeGreaterThan(80);
    expect(got.absent[1]).toBeGreaterThan(5);
    expect(got.everything[1]).toBeGreaterThan(5000);
    for (const k of Object.keys(kinds)) {
      expect([k, got[k][0]]).toEqual([k, 'UTC']); // it did begin with the stand-ins
      expect([k, got[k][2].filter((x) => x === zone || x === String(new Date(2026, 0, 15).getTimezoneOffset()))]).toEqual([k, []]);
      expect([k, [TZ, 'UTC'].includes(got[k][3])]).toEqual([k, true]);
    }
    for (const k of ['nothing', 'there', 'absent', 'named', 'declared']) expect([k, got[k][3]]).toEqual([k, TZ]);
  });
}

test('a frame inside a same-site frame is covered from the first script on, also when its page never comes', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } });
  const see = 'const see = () => self[0].Intl.DateTimeFormat().resolvedOptions().timeZone;';
  const server = http.createServer((q, r) => {
    if (q.url === '/204') return r.writeHead(204).end();
    if (q.url === '/hang') return undefined;
    r.writeHead(200, { 'content-type': 'text/html' });
    const [, where, what] = q.url.split('/');
    if (where === 'in') return r.end(`<!doctype html><p>a</p><iframe src=/${what}></iframe><script>${see} window.first = see(); setTimeout(() => { top.got = [first, see()]; }, 300);</script><p>b`);
    return r.end(where === 'out' ? `<!doctype html><iframe src=/in/${what}></iframe>` : `<!doctype html><iframe src=/out/${what}></iframe>`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    for (const url of ['in/204', 'out/204', 'out/hang', 'deep/204']) {
      const page = await context.newPage();
      await page.goto(`http://localhost:${server.address().port}/${url}`, { waitUntil: 'commit' });
      await expect.poll(() => page.evaluate(() => window.got)).toEqual(['Asia/Tokyo', 'Asia/Tokyo']);
      await page.close();
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a cut-off frame whose scripts add functions that can\'t be taken away gets its values all the same, and they are never asked', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: TZ } });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const core = readFileSync(new URL('../../inject.js', import.meta.url), 'utf8');
  const listed = ['ASKED', 'READ'].flatMap((n) => new RegExp(`const ${n} = '([^']+)'`).exec(core)[1].split(' '));
  listed.push(.../const BY_ITSELF = ([^;]+);/.exec(core)[1].match(/[\w$]+/g));
  expect(listed).not.toContain('last');
  // every name the browser has anywhere, and that Alibi says it never reads, as a function that notes the timezone when it's asked
  const all = `const names=new Set(['last','zzz']);for(const k of Object.getOwnPropertyNames(self))try{const v=self[k];for(const o of [v,v&&v.prototype])if(o&&/object|function/.test(typeof o))for(const n of Object.getOwnPropertyNames(o))names.add(n)}catch(e){}
    for(const n of ${JSON.stringify(listed)})names.delete(n);let i=0;for(const n of names)if(!(n>=0))for(const o of [Object.prototype,Array.prototype,Function.prototype,Promise,document])if(!(n in o)){i++;const f=function(){spy();return this};f.toString=f.valueOf=f;Reflect.defineProperty(o,n,{value:f})}`;
  const tricks = {
    helper: "Object.defineProperty(Array.prototype,'last',{value:function(){return this[this.length-1]}});const i=1;",
    everywhere: "for(const o of [Object.prototype,String.prototype,Symbol,document,navigator])Object.defineProperty(o,'zzz',{value:1});const i=1;",
    hidden: "Object.defineProperty(document,'hidden',{value:false});const i=1;",
    all,
  };
  const inner = (k) => `<!doctype html><script>{const say=parent.postMessage.bind(parent),st=setTimeout,seen=[],zone=()=>new Intl.DateTimeFormat().resolvedOptions().timeZone;let busy=false;
    const spy=()=>{if(busy)return;busy=true;try{seen.push(zone())}catch(e){}busy=false};
    ${tricks[k]}
    st(()=>{busy=true;say(['${k}',zone(),i,seen],'*')},2500);}</script>`;
  const see = async () => {
    const page = await open(context);
    return page.evaluate((frames) => new Promise((res) => {
      const out = {};
      window.onmessage = (e) => { if (!Array.isArray(e.data)) return; out[e.data[0]] = e.data.slice(1); if (Object.keys(out).length === frames.length) res(out); };
      for (const f of frames) {
        const el = document.createElement('iframe');
        el.sandbox = 'allow-scripts';
        el.srcdoc = f;
        document.body.appendChild(el);
      }
      setTimeout(() => res(out), 8000);
    }), Object.keys(tricks).map(inner));
  };
  let got = await see();
  for (const k of Object.keys(tricks)) expect([k, got[k]?.[0]]).toEqual([k, TZ]);
  expect(got.all[1]).toBeGreaterThan(1000);
  if (zone !== TZ && zone !== 'UTC') expect(got.all[2].filter((x) => x === zone)).toEqual([]);
  await alibi.set({ excludedSites: ['localhost'] });
  got = await see();
  for (const k of Object.keys(tricks)) expect([k, got[k]?.[0]]).toEqual([k, zone]);
});
