// Pages that work against Alibi on purpose, and gaps found in the 1.4.5 code review.
import { test, expect, ORIGIN } from './fixtures.js';
import { chromium } from '@playwright/test';

const TZ = 'Asia/Tokyo';
const PAGE = `${ORIGIN}/test/e2e/page.html`;

// The real timezone's name is only a secret worth searching for when it names a place: CI runs in
// "UTC", which is also part of ordinary code (getUTCDate).
const zoneSecret = (tz) => (tz.includes('/') ? [tz] : ['"realTimezone":']);

async function setup(alibi) {
  await alibi.set({ persona: { timezone: TZ }, siteRules: { 'private.example': { canvas: false } } });
  const st = await alibi.state();
  return { real: st.real.timezone, secrets: [st.settings.masterSeed, st.settings.token, 'private.example', ...zoneSecret(st.real.timezone)] };
}
async function open(context, url = PAGE) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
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
    const names = ['site', 'loadSalt', 'rotate', 'siteSalts', 'siteRules', 'masterSeed', 'seed', 'token', 'realTimezone', 'workerUrl', 'api',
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

test('a page that replaced toString or the event API never sees a token', async ({ alibi, context }) => {
  const { secrets } = await setup(alibi);
  await alibi.set({ modules: { detect: true }, tracking: { badge: true } });
  const page = await open(context);
  const siteToken = await alibi.worker.evaluate(async () => globalThis.alibi.siteToken(await globalThis.alibi.getSettings(), 'localhost'));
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
  const read = () => alibi.worker.evaluate(async ([u, tk]) => {
    const [t] = await chrome.tabs.query({ url: u });
    const [r] = await chrome.scripting.executeScript({ target: { tabId: t.id }, args: [tk], func: globalThis.alibi.readCounters });
    return r.result;
  }, [PAGE, siteToken]);
  expect(await read()).toBeTruthy(); // the counter still works there
  await page.waitForTimeout(3500); // the automatic read
  expectNone((await page.evaluate(() => window.got)).join('\n'), [...secrets, siteToken]);
});

test('two sites get different tokens, and document.open keeps the counter working', async ({ alibi, context }) => {
  await setup(alibi);
  const tokens = await alibi.worker.evaluate(async () => {
    const s = await globalThis.alibi.getSettings();
    return Promise.all(['localhost', 'a.example'].map((x) => globalThis.alibi.siteToken(s, x)));
  });
  expect(tokens[0]).not.toBe(tokens[1]);
  const page = await open(context);
  await page.evaluate(() => { document.open(); document.write('<p>new'); document.close(); });
  const r = await alibi.worker.evaluate(async ([u, tk]) => {
    const [t] = await chrome.tabs.query({ url: u });
    const [x] = await chrome.scripting.executeScript({ target: { tabId: t.id }, args: [tk], func: globalThis.alibi.readCounters });
    return x.result;
  }, [PAGE, tokens[0]]);
  expect(r).toBeTruthy();
});

test('user scripts off: listening inside its own frames gives a page no secrets', async ({ context, worker }) => {
  const call = (m) => worker.evaluate((x) => globalThis.alibi.handle(x), m);
  await call({ type: 'saveSettings', patch: { persona: { timezone: TZ }, siteRules: { 'private.example': { canvas: false } } } });
  const { settings, real, status } = await call({ type: 'getState' });
  expect(status.mode).toBe('fallback');
  const page = await open(context);
  const heard = await page.evaluate(async () => {
    const got = [];
    for (let i = 0; i < 12; i++) {
      const f = document.createElement('iframe');
      if (i % 2) f.srcdoc = '<p>x'; else f.src = `/test/e2e/page.html?${i}`;
      document.body.append(f);
      let last = null;
      for (let k = 0; k < 400; k++) {
        const d = f.contentDocument;
        if (d && d !== last) {
          last = d;
          d.addEventListener('alibi-bridge-pair', (e) => {
            got.push('paired');
            if (typeof e.detail === 'string') d.addEventListener(e.detail, (x) => got.push(String(x.detail)), true);
          }, true);
        }
        if (k % 10) await null; else await new Promise((r) => setTimeout(r, 0));
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return got.join('\n');
  });
  expectNone(heard, [settings.masterSeed, settings.token, 'private.example', ...zoneSecret(real.timezone)]);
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
    // these run their first script before the settings can arrive; later reads are covered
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
  expect(await lookups()).toBe(0);
  await alibi.set({ enabled: true });
  await expect.poll(alarm).toBe(true);
  expect(await lookups()).toBeGreaterThan(0);
});

test('turning Alibi off for an IP address keeps it on everywhere else', async ({ alibi, context }) => {
  await setup(alibi);
  await alibi.set({ persona: { languages: 'de-DE,de' } });
  for (const site of ['[::1]', '192.168.1.1', 'my_site.example', 'bad site/']) {
    const status = await alibi.call({ type: 'toggleSite', site });
    expect([site, status.mode, status.errors.filter((e) => e.startsWith('injection'))]).toEqual([site, 'userScripts', []]);
  }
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
