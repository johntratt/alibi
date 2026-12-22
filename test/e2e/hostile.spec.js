// Pages that work against Alibi on purpose, and gaps found in the 1.4.5 code review.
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
  const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: 'chromium' });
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
  const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: 'chromium' });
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
