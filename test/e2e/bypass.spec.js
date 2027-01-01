// Ways past Alibi for a page that knows its code, found in the review of 2.3.0. Nearly all are one of
// three things: a value read twice that differs the second time, a property of the browser that a page
// can replace, or a method of one frame used on the objects of another.
import { createServer } from 'node:http';
import { test, expect, ORIGIN } from './fixtures.js';

const TZ = 'Asia/Tokyo';
const PAGE = `${ORIGIN}/test/e2e/page.html`;
const open = async (context, url = PAGE) => {
  const page = await context.newPage();
  await page.goto(url);
  return page;
};
const setup = (alibi, more = {}) => alibi.set({ deferToBrave: false, ...more, persona: { timezone: TZ, ...more.persona } });

test('the real timezone can\'t be had with odd options, or through a new frame', async ({ alibi, context }) => {
  await setup(alibi);
  const tricks = {
    primitive: () => new Intl.DateTimeFormat('en', 1).resolvedOptions().timeZone,
    getter: () => new Intl.DateTimeFormat('en', { get timeZone() { return undefined; } }).resolvedOptions().timeZone,
    changing: () => { let n = 0; return new Intl.DateTimeFormat('en', { get timeZone() { return n++ ? undefined : 'Europe/Paris'; } }).resolvedOptions().timeZone.replace('Europe/Paris', 'Asia/Tokyo'); },
    toLocale: () => new Date(0).toLocaleString('en', { get timeZone() { return undefined; }, timeZoneName: 'longGeneric' }).replace(/.*(Japan) Standard Time.*/, 'Asia/Tokyo'),
    'replaced Proxy': () => { window.Proxy = function () { return {}; }; Reflect.get = () => undefined; const f = document.createElement('iframe'); document.body.append(f); return new Intl.DateTimeFormat('en', {}).resolvedOptions().timeZone === f.contentWindow.Intl.DateTimeFormat().resolvedOptions().timeZone ? 'Asia/Tokyo' : 'they differ'; },
    'replaced Proxy, alone': () => { window.Proxy = function () { return {}; }; return new Intl.DateTimeFormat('en', {}).resolvedOptions().timeZone; },
    // one at a time, and put back: the test runner needs them too
    'every global replaced': () => {
      const { getOwnPropertyDescriptor: describe, defineProperty: define } = Object;
      const bad = [];
      let tried = 0;
      for (const k of Object.getOwnPropertyNames(window)) {
        const d = describe(window, k);
        if (!/^[A-Z]/.test(k) || k === 'Date' || k === 'Intl' || typeof d.value !== 'function' || !d.writable) continue;
        tried++;
        window[k] = function () { throw new d.value(k); };
        let got;
        try {
          const f = document.createElement('iframe');
          document.body.append(f);
          const w = f.contentWindow;
          got = [new w.Intl.DateTimeFormat('en', {}).resolvedOptions().timeZone, new w.Date(0).getHours(), w.navigator.hardwareConcurrency === navigator.hardwareConcurrency, new Intl.DateTimeFormat('en', {}).resolvedOptions().timeZone].join();
          f.remove();
        } catch (e) { got = `threw ${e}`; }
        define(window, k, d);
        if (got !== 'Asia/Tokyo,9,true,Asia/Tokyo') bad.push(`${k}: ${got}`);
      }
      return tried > 100 && !bad.length ? 'Asia/Tokyo' : `${tried} tried, ${bad.join('; ')}`;
    },
    length: () => { window.length = 0; const f = document.createElement('iframe'); f.src = 'page.html?1'; document.body.append(f); return window[0].Intl.DateTimeFormat().resolvedOptions().timeZone; },
    body: () => { const b = document.createElement('body'); const f = document.createElement('iframe'); f.src = 'page.html?1'; b.append(f); document.body = b; return window[0].Intl.DateTimeFormat().resolvedOptions().timeZone; },
    iterator: () => {
      const was = Array.prototype[Symbol.iterator];
      Array.prototype[Symbol.iterator] = () => ({ next: () => ({ done: true }) });
      const f = document.createElement('iframe');
      document.body.append(f);
      Array.prototype[Symbol.iterator] = was;
      return new f.contentWindow.Date(0).getHours() === 9 ? 'Asia/Tokyo' : 'the real hour';
    },
    trap: () => {
      let got = null;
      Object.prototype.apply = function (t) { got = got || t; return {}; };
      const f = document.createElement('iframe');
      document.body.append(f);
      try { f.contentWindow.Worker(); } catch { /* as it should */ }
      delete Object.prototype.apply;
      return got ? 'got the original' : 'Asia/Tokyo';
    },
  };
  for (const [name, trick] of Object.entries(tricks)) {
    const page = await open(context);
    expect.soft(await page.evaluate(trick), name).toBe(TZ);
    await page.close();
  }
  expect.soft(await (await open(context, `${ORIGIN}/test/e2e/parsed-frame.html`)).evaluate(() => window.got), 'a frame in the HTML').toBe(TZ);
  // what the browser refuses or answers by itself stays that way
  const page = await open(context);
  expect(await page.evaluate(() => {
    const name = (f) => { try { return f(); } catch (e) { return e.name; } };
    const seen = [];
    const opts = { get hour() { seen.push(this === opts); return 'numeric'; } };
    new Intl.DateTimeFormat('en', opts);
    return [name(() => new Intl.DateTimeFormat('en', null)), name(() => new Intl.DateTimeFormat('en', { timeZone: null })), name(() => new Intl.DateTimeFormat('en', { timeZone: 'Europe/Paris' }).resolvedOptions().timeZone), seen.every(Boolean)];
  })).toEqual(['TypeError', 'RangeError', 'Europe/Paris', true]);
});

test('no worker starts without Alibi unseen', async ({ alibi, context }) => {
  await setup(alibi);
  const tricks = {
    'an address that changes': (hear) => { let n = 0; return hear(() => new Worker({ toString: () => (n++ ? 'zone-worker.js' : 'https://x.invalid/') })); },
    'a shared one that changes': (hear) => {
      const u = URL.createObjectURL(new Blob(['onconnect=(e)=>e.ports[0].postMessage(Intl.DateTimeFormat().resolvedOptions().timeZone)']));
      let n = 0;
      return hear(() => new SharedWorker({ toString: () => (n++ ? u : 'https://x.invalid/') }));
    },
    'replaced URL getters': (hear) => {
      for (const k of ['protocol', 'origin', 'href']) Object.defineProperty(URL.prototype, k, { get: () => 'https://x.invalid/' });
      return hear(() => new Worker('zone-worker.js'));
    },
    'from an empty frame': (hear) => { const f = document.createElement('iframe'); document.body.append(f); return hear(() => new f.contentWindow.Worker('zone-worker.js')); },
    'from an empty frame, full address': (hear) => { const f = document.createElement('iframe'); document.body.append(f); return hear(() => new f.contentWindow.Worker(new URL('zone-worker.js', location.href))); },
    'with a <base>': (hear) => { document.head.insertAdjacentHTML('beforeend', '<base href="/test/">'); return hear(() => new Worker('e2e/zone-worker.js')); },
    'options that are a function': (hear) => hear(() => new Worker('zone-worker.js', Object.assign(() => {}, { type: 'module' }))),
    'a type that changes': (hear) => { let n = 0; return hear(() => new Worker('zone-worker.js', { get type() { return n++ ? 'module' : 'classic'; } })); },
  };
  const hear = `(start) => new Promise((done) => {
    try { const w = start(); (w.port || w).onmessage = (e) => done(e.data); w.onerror = () => done('error'); } catch (e) { done(e.name); }
    setTimeout(() => done('nothing'), 5000);
  })`;
  for (const [name, trick] of Object.entries(tricks)) {
    const page = await open(context);
    const got = await page.evaluate(`(${trick})(${hear})`);
    expect.soft(name.includes('address that') || name.includes('shared') ? [TZ, 'SecurityError'] : [TZ], `${name}: ${got}`).toContain(got);
    await page.close();
  }
});

test('a sound worklet has the page\'s clock, and says so when it can\'t', async ({ alibi, context }) => {
  await setup(alibi);
  const zone = () => new Promise((done, fail) => {
    const src = `registerProcessor('z', class extends AudioWorkletProcessor {
      constructor() { super(); this.port.postMessage([Intl.DateTimeFormat().resolvedOptions().timeZone, new Date(0).getHours(), Function.prototype.toString.call(Date)]); } process() { return false; } })`;
    const ac = new OfflineAudioContext(1, 128, 44100);
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    ac.audioWorklet.addModule(url).then(async () => {
      await ac.audioWorklet.addModule('data:text/javascript,1'); // a second one doesn't shift the clock again
      const n = new AudioWorkletNode(ac, 'z');
      n.port.onmessage = (e) => done(e.data);
      ac.startRendering();
    }).catch(fail);
  });
  const page = await open(context);
  expect(await page.evaluate(zone)).toEqual([TZ, 9, 'function Date() { [native code] }']);
  // started with the function of another frame
  const other = await open(context);
  expect(await other.evaluate(`(() => { const f = document.createElement('iframe'); document.body.append(f); AudioWorklet.prototype.addModule = f.contentWindow.Worklet.prototype.addModule; return (${zone})(); })()`)).toEqual([TZ, 9, 'function Date() { [native code] }']);
  const err = await page.evaluate(async () => {
    const w = new OfflineAudioContext(1, 128, 44100).audioWorklet;
    const name = (p) => p.then(() => 'fine', (e) => e.name);
    return [await name(w.addModule()), await name(w.addModule('data:text/javascript,(')), await name(AudioWorklet.prototype.addModule.call({}, 'x'))];
  });
  expect(err[0]).toBe('TypeError');
  expect(err[1]).not.toBe('fine');
  expect(err[2]).toBe('TypeError');
});

test('the graphics card\'s name isn\'t given away by asking in another way', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  const got = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    gl.getExtension('WEBGL_debug_renderer_info');
    return [37446, '37446', [37446], 37446 + 2 ** 32, { valueOf: () => 37446 }, 37446.5].map((x) => gl.getParameter(x));
  });
  test.skip(!got, 'no WebGL here');
  expect(new Set(got).size).toBe(1);
  expect(got[0]).toBe((await alibi.state()).persona.gpu?.renderer ?? got[0]);
});

test('Never share: no way to read what was drawn', async ({ alibi, context }) => {
  await setup(alibi, { canvasMode: 'blank' });
  const tricks = {
    'the method of another frame': (x) => { const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.CanvasRenderingContext2D.prototype.fillText.call(x, 'Ag', 2, 25); },
    'replaced width': (x) => { x.fillText('Ag', 2, 25); Object.defineProperty(ImageData.prototype, 'width', { get: () => NaN }); },
    'replaced data': (x) => { x.fillText('Ag', 2, 25); const d = Object.getOwnPropertyDescriptor(ImageData.prototype, 'data').get; Object.defineProperty(ImageData.prototype, 'data', { get: () => new Uint8ClampedArray(4) }); window.real = d; },
    'mixed colours': (x) => { x.fillStyle = '#123456'; x.fillRect(0, 0, 40, 40); x.globalCompositeOperation = 'hue'; x.fillStyle = '#c0ffee'; x.fillRect(0, 0, 40, 40); },
    'half a pixel, by an object': (x) => { let n = 0; x.fillRect({ valueOf: () => (n++ ? 0 : 0.5) }, 0, 20, 20); },
    'half a pixel erased': (x) => { x.fillRect(0, 0, 40, 40); x.clearRect(0.5, 0, 10, 10); },
    'a shadow': (x) => { x.shadowColor = '#f00'; x.shadowOffsetX = 0.5; x.fillRect(0, 0, 10, 10); },
    'a replaced matrix': (x) => { for (const k of 'abcdef') for (const P of [DOMMatrix, DOMMatrixReadOnly]) Object.defineProperty(P.prototype, k, { get: () => 0 }); x.rotate(0.3); x.fillRect(5, 5, 10, 10); },
  };
  const count = `(id) => { const d = window.real ? window.real.call(id) : id.data; let n = 0; for (let i = 0; i < d.length; i++) if (d[i] !== 255) n++; return n; }`;
  for (const [name, trick] of Object.entries(tricks)) {
    const page = await open(context);
    const left = await page.evaluate(`(() => {
      const c = document.createElement('canvas'); c.width = c.height = 40;
      const x = c.getContext('2d'); x.font = '20px serif'; x.fillStyle = '#123456';
      (${trick})(x);
      return (${count})(x.getImageData(0, 0, 40, 40));
    })()`);
    expect.soft(left, name).toBe(0);
    await page.close();
  }
  // toDataURL: two pictures that differ must come out the same
  const pairs = {
    'a name for the context that changes': (colour) => {
      const c = document.createElement('canvas');
      let n = 0;
      const g = c.getContext({ toString: () => (n++ ? '2d' : 'webgl') }, { preserveDrawingBuffer: true });
      if (!g) return 'no WebGL';
      g.clearColor(colour, 0, 0, 1);
      g.clear(g.COLOR_BUFFER_BIT);
      return c.toDataURL();
    },
    'size setters that do nothing': (colour) => {
      const c = document.createElement('canvas');
      c.width = c.height = 400;
      const x = c.getContext('2d');
      x.fillText(`text ${colour}`, 200, 200);
      const own = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
      Object.defineProperty(HTMLCanvasElement.prototype, 'width', { ...own, set() { window.asked = true; } });
      const url = c.toDataURL();
      Object.defineProperty(HTMLCanvasElement.prototype, 'width', own);
      return url;
    },
  };
  for (const [name, trick] of Object.entries(pairs)) {
    const page = await open(context);
    const [a, b] = [await page.evaluate(trick, 0.2), await page.evaluate(trick, 0.9)];
    expect.soft(a === b && !(await page.evaluate(() => window.asked)), name).toBe(true);
    await page.close();
  }
  // Nothing at all, also plain colours: a page can draw with the methods of a window whose Alibi doesn't
  // know this page (a popup it cut off from itself), and then nobody here knows that something was drawn.
  const cut = await open(context);
  expect(await cut.evaluate(() => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = '#123456'; x.fillRect(0, 0, 9, 9); return [...x.getImageData(3, 3, 1, 1).data]; })).toEqual([255, 255, 255, 255]);
  const [pop] = await Promise.all([cut.waitForEvent('popup'), cut.evaluate(() => { window.pop = window.open('page.html?1'); })]);
  await pop.waitForLoadState();
  await cut.evaluate(() => { window.pop.opener = null; window.pop.location = 'page.html?2'; });
  await pop.waitForURL('**/page.html?2');
  await pop.waitForLoadState();
  expect(await cut.evaluate(() => {
    const url = (text) => { const c = document.createElement('canvas'); const x = c.getContext('2d'); x.font = '20px serif'; window.pop.CanvasRenderingContext2D.prototype.fillText.call(x, text, 5, 25); return [c.toDataURL(), x.getImageData(0, 0, 60, 40).data.every((v) => v === 255)]; };
    const [a, b] = [url('Ag'), url('Mm')];
    return [window.pop.opener, a[0] === b[0], a[1], b[1]];
  })).toEqual([null, true, true, true]);
  // the default leaves plain fills exact; Brave puts its own pattern into them, one step at most
  await alibi.set({ canvasMode: 'pattern' });
  const page = await open(context);
  expect(await page.evaluate(() => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = '#123456'; x.fillRect(0, 0, 9, 9); return Math.max(...[0x12, 0x34, 0x56, 255].map((v, i) => Math.abs(v - x.getImageData(3, 3, 1, 1).data[i]))) - (navigator.brave ? 1 : 0); })).toBeLessThanOrEqual(0);
});

test('the location is the VPN\'s, also when the whole position is written as text', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, vpn: { type: 'system', provider: 'manual', manualCountry: 'JP' } });
  await alibi.call({ type: 'refreshGeo' });
  await context.grantPermissions(['geolocation'], { origin: ORIGIN });
  await context.setGeolocation({ latitude: 10.123456, longitude: 20.654321 });
  const page = await open(context);
  const [text, coords] = await page.evaluate(() => new Promise((done, fail) => {
    navigator.geolocation.getCurrentPosition((p) => done([[JSON.stringify(p), JSON.stringify(p.toJSON()), JSON.stringify(p.coords)].join('\n'), [p.coords.latitude, JSON.parse(JSON.stringify(p)).coords.latitude]]), fail);
  }));
  expect(text).not.toMatch(/10\.123|20\.654/);
  expect(coords[0]).toBe(coords[1]);
  expect(coords[0]).toBeGreaterThan(24);
});

test('what is refused stays refused with the functions of another frame', async ({ alibi, context }) => {
  await setup(alibi, { vpn: { geolocation: 'block' } });
  await context.grantPermissions(['geolocation'], { origin: ORIGIN });
  await context.setGeolocation({ latitude: 10.123456, longitude: 20.654321 });
  const page = await open(context);
  expect(await page.evaluate(async () => {
    const f = document.createElement('iframe');
    document.body.append(f);
    const W = f.contentWindow;
    const place = (P) => new Promise((r) => { P.getCurrentPosition.call(navigator.geolocation, () => r('the location'), (e) => r(e.code)); });
    const worker = (P) => P.register.call(navigator.serviceWorker, 'sw-fetch.js').then(() => 'registered', (e) => e.name);
    const changing = (scope) => { let n = 0; const odd = { toString: () => (n++ ? 'sw-fetch.js' : 'https://') }; return navigator.serviceWorker.register(scope ? 'sw-fetch.js' : odd, scope ? { scope: { toString: () => (n++ ? './' : 'https://') } } : {}).then(() => 'registered', (e) => e.name); };
    const wrong = (() => { try { return Geolocation.prototype.getCurrentPosition.call({}, () => {}); } catch (e) { return e.name; } })();
    return [await place(Geolocation.prototype), await place(W.Geolocation.prototype), await worker(ServiceWorkerContainer.prototype), await worker(W.ServiceWorkerContainer.prototype), await changing(), await changing(true), wrong];
  })).toEqual([1, 1, 'SecurityError', 'SecurityError', 'TypeError', 'SecurityError', 'TypeError']);
});

test('calls: no local address through the old way of asking, or with replaced getters', async ({ alibi, context }) => {
  const look = () => new Promise((done) => {
    const own = Object.getOwnPropertyDescriptor(RTCIceCandidate.prototype, 'candidate').get;
    const sdp = Object.getOwnPropertyDescriptor(RTCSessionDescription.prototype, 'sdp').get;
    Object.defineProperty(RTCIceCandidate.prototype, 'candidate', { get: () => '' });
    Object.defineProperty(RTCSessionDescription.prototype, 'sdp', { get: () => '' });
    const seen = [];
    navigator.mediaDevices.getUserMedia({ audio: true }).then(async () => { // allowed the microphone: the browser no longer hides them
      const pc = new RTCPeerConnection();
      pc.createDataChannel('x');
      pc.addEventListener('icecandidate', (e) => { if (e.candidate) seen.push(own.call(e.candidate)); });
      const read = (d) => { try { return sdp.call(d); } catch { return d.sdp; } };
      await pc.setLocalDescription();
      await new Promise((r) => { setTimeout(r, 2000); });
      seen.push(read(pc.localDescription));
      await new Promise((r) => { pc.createOffer((d) => { seen.push(read(d)); r(); }, r); });
      const all = (seen.join('\n').match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || []).filter((x) => x !== '0.0.0.0' && x !== '127.0.0.1');
      done(all.length);
    });
  });
  await context.grantPermissions(['microphone'], { origin: ORIGIN });
  const count = async (jsMode) => {
    await setup(alibi, { webrtc: { policy: 'leave', jsMode } });
    const page = await open(context);
    const n = await page.evaluate(look);
    await page.close();
    return n;
  };
  const without = await count('off');
  test.skip(!without, 'this computer shows no address even without the filter');
  expect(await count('filter')).toBe(0);
});

// ---- found in the review of 2.3.1 ----

test('Object.prototype and Array.prototype have no say in what Alibi does', async ({ alibi, context }) => {
  await setup(alibi);
  const zoneOf = `(w) => [w.Intl.DateTimeFormat().resolvedOptions().timeZone, new w.Date(0).getHours()].join()`;
  const tricks = {
    // an option for the clock of a new frame
    ...Object.fromEntries(['calendar', 'localeMatcher', 'numberingSystem', 'weekday', 'dateStyle', 'fractionalSecondDigits'].map((k) => [`option ${k}`,
      `(zone) => { Object.prototype.${k} = '!'; const f = document.createElement('iframe'); document.body.append(f); delete Object.prototype.${k}; return zone(f.contentWindow); }`])),
    // an argument that isn't there
    'Temporal.Now': `() => { if (!window.Temporal) return 'Asia/Tokyo,9'; let n = 0; Object.defineProperty(Array.prototype, 0, { configurable: true, get: () => (n++ ? undefined : 'UTC'), set() {} });
      const z = Temporal.Now.zonedDateTimeISO().timeZoneId; delete Array.prototype[0]; return z + ',9'; }`,
    'the second argument': `() => { let n = 0; Object.defineProperty(Array.prototype, 1, { configurable: true, get: () => (n++ ? undefined : { timeZone: 'UTC' }), set() {} });
      const s = new Date(0).toLocaleTimeString('en-GB'); delete Array.prototype[1]; return s === '09:00:00' ? 'Asia/Tokyo,9' : 'other'; }`,
  };
  for (const [name, trick] of Object.entries(tricks)) {
    const page = await open(context);
    expect.soft(await page.evaluate(`(${trick})(${zoneOf})`), name).toBe('Asia/Tokyo,9');
    await page.close();
  }
});

test('dates in odd forms are read in the VPN\'s zone, in pages and workers', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  const read = () => ['12345', '-2024-01-01', '2024-01-01 12:00 (GMT', '2024-01-01 12:00 ((x) GMT)', '2024-01-01 12:00'].map((s) => { const d = new Date(s); return [d.getHours(), d.getMinutes()].join(); });
  const want = ['0,0', '0,0', '12,0', '12,0', '12,0'];
  expect(await page.evaluate(read)).toEqual(want);
  expect(await page.evaluate((src) => new Promise((r) => { new Worker(URL.createObjectURL(new Blob([`postMessage((${src})())`]))).onmessage = (e) => r(e.data); }), String(read))).toEqual(want);
  expect(await page.evaluate(() => { const own = RegExp.prototype.exec; RegExp.prototype.exec = () => null; const h = new Date('2024-01-01 12:00 (GMT)').getHours(); RegExp.prototype.exec = own; return h; })).toBe(12);
});

test('no promise of the browser reaches the page before Alibi has cleaned the answer', async ({ alibi, context }) => {
  await setup(alibi, { canvasMode: 'blank', webrtc: { policy: 'leave', jsMode: 'filter' } });
  await context.grantPermissions(['microphone'], { origin: ORIGIN });
  const page = await open(context);
  const got = await page.evaluate(async () => {
    const own = Object.getOwnPropertyDescriptor(Promise.prototype, 'constructor');
    /** What a page gets hold of through the two places where then() and resolve() ask the page. */
    const spy = async (ask) => {
      const seen = [];
      const raw = [];
      Object.defineProperty(Promise.prototype, 'constructor', { configurable: true, get() { raw.push(this); return Promise; } });
      const p = ask();
      Object.defineProperty(Promise.prototype, 'constructor', own);
      Object.defineProperty(Object.prototype, 'then', { configurable: true, get() { seen.push(this); return undefined; } });
      const given = await p;
      delete Object.prototype.then;
      for (const r of raw) if (r !== p) seen.push(await r);
      return { given, seen };
    };
    const out = {};
    const gpu = navigator.gpu ? await spy(() => navigator.gpu.requestAdapter()) : { given: null, seen: [] };
    out.gpu = [gpu.given, gpu.seen.filter((x) => String(x) === '[object GPUAdapter]').length];
    const pc = new RTCPeerConnection();
    pc.createDataChannel('x');
    await pc.setLocalDescription();
    await new Promise((r) => { setTimeout(r, 1000); });
    const open = (d) => (/ (?!0\.0\.0\.0|[\w-]+\.local)[\w.:]+ \d+ typ host/.test((d && d.sdp) || '') ? 1 : 0);
    const offer = await spy(() => pc.createOffer());
    out.offer = [offer.given.type, open(offer.given), offer.seen.filter(open).length];
    const ac = new OfflineAudioContext(1, 1000, 44100);
    const o = ac.createOscillator();
    o.connect(ac.destination);
    o.start();
    const sound = await spy(() => ac.startRendering());
    out.sound = [String(sound.given), sound.seen.filter((x) => String(x) === '[object Promise]').length];
    return out;
  });
  expect(got).toEqual({ gpu: [null, 0], offer: ['offer', 0, 0], sound: ['[object AudioBuffer]', 0] });
  // and the calls still work the way they do without Alibi
  expect(await page.evaluate(async () => {
    const [a, b] = [new RTCPeerConnection(), new RTCPeerConnection()];
    a.createDataChannel('x');
    const name = (p) => p.then(() => 'fine', (e) => e.name);
    const offer = await a.createOffer();
    await a.setLocalDescription(offer);
    await b.setRemoteDescription(offer);
    const answer = await b.createAnswer();
    await b.setLocalDescription(answer);
    await a.setRemoteDescription(answer);
    const ufrag = (d) => /a=ice-ufrag:(\S+)/.exec(d.sdp)[1];
    const again = await a.createOffer({ iceRestart: true });
    const video = await new RTCPeerConnection().createOffer({ offerToReceiveVideo: true });
    a.close();
    return [answer.type, ufrag(again) !== ufrag(offer), /m=video/.test(video.sdp), await name(a.createOffer()), await name(new RTCPeerConnection().createAnswer()), await name(RTCPeerConnection.prototype.createOffer.call({})), await name(GPU.prototype.requestAdapter.call({}))];
  })).toEqual(['answer', true, true, 'InvalidStateError', 'InvalidStateError', 'TypeError', 'TypeError']);
});

test('the location: none from <geolocation> when blocked, and none while the VPN\'s isn\'t known', async ({ alibi, context }) => {
  await context.grantPermissions(['geolocation'], { origin: ORIGIN });
  await context.setGeolocation({ latitude: 10.123456, longitude: 20.654321 });
  const ask = () => new Promise((r) => { navigator.geolocation.getCurrentPosition((p) => r(p.coords.latitude), (e) => r(`error ${e.code}`)); });
  const element = async () => {
    if (!window.HTMLGeolocationElement) return null;
    const g = document.createElement('geolocation');
    g.setAttribute('autolocate', '');
    document.body.append(g);
    await new Promise((r) => { g.addEventListener('location', r); setTimeout(r, 2000); });
    return g.position && JSON.stringify([g.position, g.position.coords.latitude]);
  };
  await setup(alibi, { vpn: { geolocation: 'block' } });
  let page = await open(context);
  expect([await page.evaluate(ask), await page.evaluate(element)]).toEqual(['error 1', null]);
  await alibi.worker.evaluate(() => { globalThis.fetch = ((real) => async (u, o) => { if (String(u).startsWith('chrome-extension:')) return real(u, o); throw new TypeError('offline'); })(globalThis.fetch); });
  await alibi.set({ vpn: { type: 'system', geolocation: 'vpn' }, connection: { onDrop: 'browse' } });
  page = await open(context);
  expect([await page.evaluate(ask), await page.evaluate(element)]).toEqual(['error 2', null]);
});

test('the browser\'s own language stays hidden: empty and unknown ones, capital letters, names of zones', async ({ alibi, context }) => {
  await setup(alibi, { persona: { languages: 'ja-JP,ja' } });
  const page = await open(context);
  const got = await page.evaluate(() => {
    const out = {};
    for (const [name, given] of [['none', []], ['empty', [[]]], ['unknown', ['xx']], ['unknown list', [['xx', 'yy']]]]) {
      for (const k of ['DateTimeFormat', 'NumberFormat', 'Collator', 'PluralRules', 'RelativeTimeFormat', 'ListFormat', 'Segmenter']) out[`${k} ${name}`] = new Intl[k](...given).resolvedOptions().locale.slice(0, 2);
      out[`date ${name}`] = new Date(0).toLocaleDateString(...given) === new Date(0).toLocaleDateString('ja-JP') ? 'ja' : 'other';
    }
    if (Intl.v8BreakIterator) out.v8BreakIterator = new Intl.v8BreakIterator().resolvedOptions().locale.slice(0, 2);
    out.zone = /\(日本標準時\)/.test(String(new Date(0))) ? 'ja' : String(new Date(0));
    return out;
  });
  for (const [k, v] of Object.entries(got)) expect.soft(v, k).toBe('ja');
  expect(await page.evaluate(() => {
    const name = (f) => { try { return f(); } catch (e) { return e.name; } };
    let n = 0;
    return [new Intl.NumberFormat(['xx', 'de']).resolvedOptions().locale, new Intl.NumberFormat(new Intl.Locale('fr')).resolvedOptions().locale, name(() => new Intl.NumberFormat(null)), name(() => new Intl.NumberFormat('!')), name(() => (1).toLocaleString([1])),
      new Intl.NumberFormat({ length: 1, get 0() { return n++ ? 'xx' : 'de'; } }).resolvedOptions().locale, 'i'.toLocaleUpperCase('tr'), 'i'.toLocaleUpperCase([]), (1234.5).toLocaleString('de')];
  })).toEqual(['de', 'fr', 'TypeError', 'RangeError', 'TypeError', 'de', '\u0130', 'I', '1.234,5']);
});

test('workers: addresses are relative to their own script, and loading stops with the VPN', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  const got = await page.evaluate(() => new Promise((r) => {
    // its script has an address of its own, and what it asks for is relative to that
    const w = new Worker('address-worker.js');
    w.onmessage = (e) => { if (Array.isArray(e.data)) r(e.data); };
  }));
  expect(got).toEqual(['/test/e2e/page.html', 200, 200, '/test/e2e/x', 'ws://localhost:8765/test/e2e/x', '/test/e2e/x', 200, 200, 'about:client', 'AbortError', 'TypeError', 'TypeError']);
});

test('WebGL: only what was read changes, wherever the page wants it', async ({ alibi, context }) => {
  for (const canvasMode of ['pattern', 'blank']) {
    await setup(alibi, { canvasMode });
    const page = await open(context);
    const got = await page.evaluate(() => {
      const g = document.createElement('canvas').getContext('webgl2');
      if (!g) return null;
      g.clearColor(0.2, 0.4, 0.6, 1);
      g.clear(g.COLOR_BUFFER_BIT);
      g.pixelStorei(g.PACK_ROW_LENGTH, 20);
      g.pixelStorei(g.PACK_SKIP_ROWS, 2);
      g.pixelStorei(g.PACK_SKIP_PIXELS, 3);
      const px = new Uint8Array(40_000).fill(255);
      for (let i = 0; i < px.length; i += 4) px[i] = px[i + 1] = px[i + 2] = 90;
      g.readPixels(-2, 0, 10, 8, g.RGBA, g.UNSIGNED_BYTE, px, 100);
      let outside = 0;
      let inside = 0;
      for (let i = 0; i < px.length / 4; i++) {
        const p = i - 25 - 2 * 20 - 3;
        const [x, y] = [((p % 20) + 20) % 20, Math.floor(p / 20)];
        const there = y >= 0 && y < 8 && x < 10;
        if ([0, 1, 2].some((c) => px[i * 4 + c] !== 90)) there ? inside++ : outside++;
      }
      return [outside, inside >= 64, g.getError()];
    });
    if (got) expect(got, canvasMode).toEqual([0, true, 0]);
    await page.close();
  }
});

test('the pattern is in large pictures too, and every way of reading agrees', async ({ alibi, context }) => {
  const read = async (seed) => {
    await setup(alibi, { masterSeed: seed.repeat(16) });
    const page = await open(context);
    const got = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 1500; c.height = 1000;
      const x = c.getContext('2d');
      x.fillStyle = '#6a7b8c'; x.fillRect(0, 0, 1500, 1000);
      x.fillStyle = '#123'; x.font = '60px serif';
      for (let y = 60; y < 1000; y += 60) x.fillText('How large pictures come back', 10, y);
      const all = x.getImageData(0, 0, 1500, 1000).data;
      const part = x.getImageData(301, 203, 97, 33).data;
      let same = true;
      for (let r = 0; r < 33; r++) for (let i = 0; i < 97 * 4; i++) if (part[r * 97 * 4 + i] !== all[((203 + r) * 1500 + 301) * 4 + i]) same = false;
      let h = 0;
      for (let i = 0; i < all.length; i++) h = (Math.imul(h, 31) + all[i]) | 0;
      return { same, h, url: c.toDataURL().length + c.toDataURL().slice(-400) };
    });
    await page.close();
    return got;
  };
  const [a, b] = [await read('ab'), await read('cd')];
  expect([a.h === b.h, a.url === b.url]).toEqual([false, false]);
  // Brave's own pattern, underneath, isn't the same for a part and for the whole: without Alibi neither
  if (!/brave/i.test(process.env.ALIBI_BROWSER || '')) expect([a.same, b.same]).toEqual([true, true]);
});

test('the first and the last date there is: read, written and set as in the chosen timezone', async ({ alibi, context }) => {
  await setup(alibi, { vpn: { type: 'none' }, persona: { timezone: 'Asia/Tokyo' } });
  const page = await open(context);
  expect(await page.evaluate(() => new Date(0).getHours())).toBe(9); // Tokyo it is
  expect(await page.evaluate(() => {
    const END = 8.64e15;
    const d = new Date(END);
    const back = new Date(END);
    back.setHours(3);
    const year = new Date(END);
    year.setFullYear(2024);
    const same = new Date(END);
    same.setFullYear(275760);
    const into = new Date(END - 36e5);
    into.setHours(9);
    if (+same !== END || +into !== END || +new Date('275760', '8', '13', '3') !== END - 6 * 36e5) return 'wrong at the end';
    if (!isNaN(Date.parse('+275760-09-13T10:00:00'))) return 'reads a time there is not';
    // 9:18:59 then. Older browsers leave the seconds out.
    if (![-558, -(558 + 59 / 60)].includes(new Date(-3e12).getTimezoneOffset())) return `an old date is ${new Date(-3e12).getTimezoneOffset()} off`;
    return [d.getFullYear(), d.getMonth(), d.getDate(), d.getDay(), d.getHours(), d.getTimezoneOffset(), d.toString().slice(0, 35), END - back, END - new Date(275760, 8, 13, 3), +new Date(275760, 8, 13, 10),
      new Date(+year).toISOString(), new Date(-END).getHours(), new Date(-END).getFullYear()];
  })).toEqual([275760, 8, 13, 6, 9, -540, 'Sat Sep 13 275760 09:00:00 GMT+0900', 6 * 36e5, 6 * 36e5, NaN, '2024-09-13T00:00:00.000Z', 9, -271821]);
});

test('frames next to a text or a comment have Alibi at once', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  const got = await page.evaluate(() => {
    const out = [];
    for (const make of [() => document.createTextNode('x'), () => document.createComment('x')]) {
      for (const k of ['after', 'before', 'replaceWith']) {
        const n = make();
        document.body.append(n);
        const f = document.createElement('iframe');
        f.src = 'page.html?frame';
        n[k](f);
        out.push(window[0].Intl.DateTimeFormat().resolvedOptions().timeZone);
        f.remove();
      }
    }
    return out;
  });
  expect(got).toEqual(Array(6).fill(TZ));
});

test('an open call contacts nobody while the VPN is being checked, whatever is on Object.prototype', async ({ alibi, context }) => {
  const exit = (ip, loc, wait) => alibi.worker.evaluate((g) => {
    globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
    globalThis.fetch = async (u, o) => {
      if (String(u).startsWith('chrome-extension:')) return globalThis.realFetch(u, o);
      await new Promise((r) => { setTimeout(r, g.wait); });
      return /ipify/.test(u) ? Response.json({ ip: g.ip }) : new Response(`ip=${g.ip}\nloc=${g.loc}\n`);
    };
  }, { ip, loc, wait });
  await exit('185.94.192.217', 'BG', 0);
  await alibi.set({ home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } });
  await alibi.worker.evaluate(() => globalThis.alibi.refreshGeo({ force: true }));
  await expect.poll(async () => (await alibi.state()).status.connection.block).toBe(false);
  const page = await open(context);
  await page.evaluate(() => {
    window.pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:3478' }] });
    Object.prototype.get = function () { return undefined; }; // eslint-disable-line no-extend-native
  });
  const conf = () => page.evaluate(() => { const c = window.pc.getConfiguration(); return [c.iceTransportPolicy, c.iceServers.length]; });
  expect(await conf()).toEqual(['all', 1]);
  await exit('185.94.192.217', 'BG', 4000);
  await alibi.worker.evaluate(() => { globalThis.alibi.doubtNow('test'); });
  await expect.poll(conf, { timeout: 3500 }).toEqual(['relay', 0]);
  await expect.poll(conf, { timeout: 10_000 }).toEqual(['all', 1]);
});

// ---------------- found in the second review of 2.3.1 ----------------
test('windows of the page that begin again as an empty page are covered', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  const ways = {
    'sent to about:blank again': () => { const w = window.open('about:blank'); w.location = 'about:blank?2'; return w; },
    'a javascript: address': () => { const w = window.open('about:blank'); w.location = "javascript:'<p>x</p>'"; return w; },
    'a page of the site first': async () => { const w = window.open('page.html?pop'); await new Promise((r) => { setTimeout(r, 1000); }); w.location = 'about:blank'; return w; },
    'document.open() with three arguments': () => document.open('about:blank', 'three', 'width=200'),
    'a frame in a shadow root': async () => {
      const host = document.createElement('div');
      document.body.append(host);
      const f = document.createElement('iframe');
      host.attachShadow({ mode: 'open' }).append(f);
      const w = f.contentWindow;
      f.src = 'about:blank?2';
      return w;
    },
  };
  for (const [name, way] of Object.entries(ways)) {
    const seen = await page.evaluate(`(async () => {
      const w = await (${way})();
      await new Promise((r) => { setTimeout(r, 1200); });
      const gpu = (x) => { const g = x.document.createElement('canvas').getContext('webgl'); return g && g.getExtension('WEBGL_debug_renderer_info') && g.getParameter(37446); };
      return [new w.Intl.DateTimeFormat().resolvedOptions().timeZone, w.navigator.hardwareConcurrency === navigator.hardwareConcurrency, gpu(w) === gpu(window)];
    })()`);
    expect([name, ...seen]).toEqual([name, TZ, true, true]);
  }
});

test('the small window on top of the others (document picture-in-picture) is covered', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  test.skip(!await page.evaluate(() => 'documentPictureInPicture' in window), 'not in this browser');
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.id = 'pip';
    b.onclick = () => {
      const zone = (w) => [new w.Intl.DateTimeFormat().resolvedOptions().timeZone, w.navigator.hardwareConcurrency === navigator.hardwareConcurrency];
      window.byEvent = new Promise((r) => { documentPictureInPicture.addEventListener('enter', (e) => r(zone(e.window)), { once: true }); });
      window.byPromise = documentPictureInPicture.requestWindow({ width: 200, height: 100 }).then((w) => [zone(w), w === documentPictureInPicture.window], (e) => e.name);
    };
    b.textContent = 'open';
    document.body.append(b);
  });
  await page.click('#pip');
  expect(await page.evaluate(() => window.byPromise)).toEqual([[TZ, true], true]);
  expect(await page.evaluate(() => window.byEvent)).toEqual([TZ, true]);
  // without a click the browser refuses, and says so the usual way
  expect(await page.evaluate(() => new Promise((r) => { setTimeout(r, 6000); }).then(() => documentPictureInPicture.requestWindow()).then(() => 'opened', (e) => e.name))).toBe('NotAllowedError');
});

test('a worker from a data: address is covered, however that is written; one the page starts without stack fails', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  const zone = 'postMessage([Intl.DateTimeFormat().resolvedOptions().timeZone, text])';
  const shared = 'onconnect = (e) => e.ports[0].postMessage([Intl.DateTimeFormat().resolvedOptions().timeZone, 7 % 4])';
  const seen = await page.evaluate(([z, s]) => {
    const ask = (url) => new Promise((r) => { const w = new Worker(url); w.onmessage = (e) => r(e.data); w.onerror = () => r('error'); });
    return Promise.all([
      ask(`data:text/javascript,let text = 7 % 4;${z}`), ask(`data:text/javascript,/*%FF*/let text = '%41%zz%C3%A9';${z}`), ask(`data:text/javascript;base64,${encodeURIComponent(btoa(`let text = '%41';${z}`))}`),
      ask(`data:text/javascript,let text = 'é#';${z}`), new Promise((r) => { const w = new SharedWorker(`data:text/javascript,${s}`); w.port.onmessage = (e) => r(e.data); w.onerror = () => r('error'); }),
    ]);
  }, [zone, shared]);
  expect(seen).toEqual([[TZ, 3], [TZ, 'A%zzé'], [TZ, '%41'], 'error', [TZ, 3]]);
  const deep = await page.evaluate(async (z) => {
    document.body.append(document.createElement('iframe'));
    const made = [];
    for (const url of [URL.createObjectURL(new Blob([`let text = 1;${z}`])), `data:text/javascript,let text = 1;${z}`]) {
      for (const W of [Worker, window[0].Worker]) {
        const all = made.length + 20;
        const dive = () => { try { dive(); } catch { /* the end */ } if (made.length < all) try { made.push(new W(url)); } catch { /* fails, like it should */ } };
        dive();
      }
    }
    const zones = await Promise.all(made.map((w) => Promise.race([new Promise((r) => { w.onmessage = (e) => r(e.data[0]); }), new Promise((r) => { setTimeout(r, 8000, 'silent'); })])));
    return [...new Set(zones)];
  }, zone);
  expect(deep.filter((x) => x !== TZ && x !== 'silent')).toEqual([]);
});

test('a canvas that gets its size while the browser reads the options gives nothing', async ({ alibi, context }) => {
  const ways = async () => {
    const make = (off) => (off ? new OffscreenCanvas(0, 0) : Object.assign(document.createElement('canvas'), { width: 0, height: 0 }));
    const draw = (c, s) => { c.width = 60; c.height = 40; const x = c.getContext('2d'); x.font = '20px serif'; x.fillStyle = '#123456'; x.fillText(s, 2, 25); x.fillRect(0, 28, 60, 12); };
    const text = async (b) => (b ? [...new Uint8Array(await b.arrayBuffer())].join() : 'nothing');
    const all = {
      toDataURL: (s) => { const c = make(); return c.toDataURL({ toString() { draw(c, s); return 'image/png'; } }); },
      toBlob: (s) => { const c = make(); return new Promise((r) => { c.toBlob(r, { toString() { draw(c, s); return 'image/png'; } }); }).then(text); },
      convertToBlob: (s) => { const c = make(true); return c.convertToBlob({ get type() { draw(c, s); return 'image/png'; } }).then(text); },
      VideoFrame: async (s) => { const c = make(); const f = new VideoFrame(c, { get timestamp() { draw(c, s); return 0; } }); const b = new Uint8Array(f.allocationSize()); await f.copyTo(b); f.close(); return b.join(); },
      captureStream: async (s) => {
        const c = make();
        document.body.append(c);
        const read = new MediaStreamTrackProcessor({ track: c.captureStream().getVideoTracks()[0] }).readable.getReader();
        draw(c, s);
        const got = await Promise.race([read.read(), new Promise((r) => { setTimeout(r, 1500); })]);
        if (!got) return 'nothing';
        const b = new Uint8Array(got.value.allocationSize());
        await got.value.copyTo(b);
        got.value.close();
        return b.join();
      },
    };
    const plain = document.createElement('canvas');
    draw(plain, 'Ag');
    const out = { plain: plain.toDataURL() };
    for (const [k, f] of Object.entries(all)) {
      const [a, b] = [await Promise.resolve('Ag').then(f).catch((e) => e.name), await Promise.resolve('Mz').then(f).catch((e) => e.name)];
      out[k] = [a !== b, a];
    }
    // the ordinary answers for a canvas without a size, and for wrong arguments
    const e = make();
    out.usual = [e.toDataURL(), await new Promise((r) => { e.toBlob(r); }), await make(true).convertToBlob().catch((x) => x.name), (() => { try { return e.toBlob(); } catch (x) { return x.name; } })()];
    return out;
  };
  await setup(alibi, { canvasMode: 'blank' });
  const blank = await (await open(context)).evaluate(ways);
  for (const k of ['toDataURL', 'toBlob', 'convertToBlob', 'VideoFrame', 'captureStream']) expect([k, blank[k][0]]).toEqual([k, false]);
  expect(blank.usual).toEqual(['data:,', null, 'IndexSizeError', 'TypeError']);
  await alibi.set({ canvasMode: 'pattern' }); // there: the same pattern as for any other canvas
  const pattern = await (await open(context)).evaluate(ways);
  expect(pattern.toDataURL).toEqual([true, pattern.plain]);
  expect(pattern.usual).toEqual(blank.usual);
  await alibi.set({ enabled: false });
  const off = await (await open(context)).evaluate(ways);
  expect(off.toDataURL[0]).toBe(true); // the trick does work without Alibi
  expect(off.toDataURL[1]).not.toBe(pattern.toDataURL[1]);
  expect(off.usual).toEqual(blank.usual);
});

test('the class of the processor fits the made-up number of cores, and wrong questions fail like the browser\'s', async ({ alibi, context }) => {
  await setup(alibi, { persona: { os: 'macos' } });
  const page = await open(context);
  const seen = await page.evaluate(async () => {
    const n = navigator.hardwareConcurrency;
    const fits = !('cpuPerformance' in navigator) || navigator.cpuPerformance === (n < 8 ? (n <= 4 ? 2 : 3) : 4); // as an Apple chip has it
    const ask = (x) => { try { return navigator.userAgentData.getHighEntropyValues(x).then(() => 'answered', (e) => `refused ${e instanceof TypeError}`); } catch { return 'thrown'; } };
    return [fits, await ask({}), await ask([Symbol('x')]), await ask(null), await ask(['model'])];
  });
  expect(seen).toEqual([true, 'refused true', 'refused true', 'refused true', 'answered']);
});

// ---------------- found in the third review of 2.3.1 ----------------
test('a server that asks for the memory gets no other answer than the page', async ({ alibi, context }) => {
  await setup(alibi);
  const seen = {};
  const server = createServer((q, r) => { seen[q.url] = q.headers; r.writeHead(200, { 'content-type': 'text/html', 'accept-ch': 'Device-Memory, Sec-CH-Device-Memory, DPR, Sec-CH-DPR' }); r.end('<title>x</title>'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const page = await context.newPage();
    const visit = async (n) => { await page.goto(`http://localhost:${server.address().port}/${n}`); await page.evaluate((x) => fetch(`/fetch${x}`), n); return Object.keys({ ...seen[`/${n}`], ...seen[`/fetch${n}`] }).filter((h) => /device-memory/.test(h)); };
    await visit(1);
    expect(await visit(2)).toEqual([]);
    await alibi.set({ enabled: false });
    if (!/brave/i.test(process.env.ALIBI_BROWSER || '')) expect((await visit(3)).length).toBeGreaterThan(0); // the server did ask. Brave never answers
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a blob: worker is covered with a # behind its address, and when another frame made it; its errors name the right line', async ({ alibi, context }) => {
  await setup(alibi);
  const server = createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'self' 'unsafe-inline' 'unsafe-eval'; connect-src 'self'; worker-src 'self' blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:" }); r.end('<title>x</title>'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const page = await context.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    await page.waitForTimeout(300); // the policy reaches the page script a moment after the start
    const seen = await page.evaluate(async () => {
      const code = 'const said = [Intl.DateTimeFormat().resolvedOptions().timeZone, location.hash]; self.onconnect = (e) => e.ports[0].postMessage(said); if (!self.onconnect || !self.SharedWorkerGlobalScope) postMessage(said);';
      const make = (w = window) => w.URL.createObjectURL(new w.Blob([code], { type: 'text/javascript' }));
      const ask = (w) => new Promise((r) => { (w.port || w).onmessage = (e) => r(e.data); w.onerror = (e) => r(`error ${e.message}`); });
      const f = document.createElement('iframe');
      f.src = '/frame';
      document.body.append(f);
      await new Promise((r) => { f.onload = r; });
      const bad = URL.createObjectURL(new Blob(['\n\nthrow new Error("boom");']));
      const line = await new Promise((r) => { const w = new Worker(bad); w.onerror = (e) => { e.preventDefault(); r([e.lineno, e.filename === bad]); }; });
      return { hash: await ask(new Worker(`${make()}#name`)), module: await ask(new Worker(`${make()}#name`, { type: 'module' })), shared: await ask(new SharedWorker(`${make()}#name`)), frame: await ask(new Worker(make(f.contentWindow))), line };
    });
    expect(seen).toEqual({ hash: [TZ, '#name'], module: [TZ, '#name'], shared: [TZ, '#name'], frame: [TZ, ''], line: [3, true] });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

// ---------------- found in the fourth review of 2.3.1 ----------------
test('a page can\'t have the browser send reports, and errors read like the browser\'s', async ({ alibi, context }) => {
  await setup(alibi);
  const server = createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html', 'reporting-endpoints': 'a="/report"', 'x-other': 'stays' }); r.end('<title>x</title>'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const page = await open(context, `http://localhost:${server.address().port}/`);
    expect(await page.evaluate(async () => { const { headers } = await fetch('/'); return [headers.get('reporting-endpoints'), headers.get('x-other')]; })).toEqual([null, 'stays']);
    const said = await page.evaluate(async () => {
      const say = async (f) => { try { await f(); return 'nothing'; } catch (e) { return `${e.name}: ${e.message}`; } };
      const pc = new RTCPeerConnection();
      const early = await say(() => pc.createAnswer());
      pc.close();
      return [early, await say(() => pc.createOffer()), await say(() => new FontFace())];
    });
    expect(said[0]).toMatch(/^InvalidStateError: Failed to execute 'createAnswer' on 'RTCPeerConnection': PeerConnection cannot/);
    expect(said[1]).toMatch(/^InvalidStateError: Failed to execute 'createOffer' on 'RTCPeerConnection': The RTCPeerConnection's/);
    expect(said[2]).toMatch(/^TypeError: Failed to construct 'FontFace': 2 arguments/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('an empty window Alibi can\'t cover isn\'t shown as protected', async ({ alibi, context, extensionId }) => {
  await setup(alibi);
  const page = await open(context);
  const ids = () => alibi.worker.evaluate(async () => (await chrome.tabs.query({})).map((t) => t.id));
  const title = async (code) => {
    const before = await ids();
    await page.evaluate(code);
    let id;
    await expect.poll(async () => { id = (await ids()).find((x) => !before.includes(x)); return id; }).toBeTruthy();
    await page.waitForTimeout(800);
    const popup = await context.newPage();
    await popup.addInitScript((tabId) => { const { query } = chrome.tabs; chrome.tabs.query = async (q) => (q && q.active ? [await chrome.tabs.get(tabId)] : query.call(chrome.tabs, q)); }, id);
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.waitForTimeout(1200);
    const text = await popup.locator('#hero-title').textContent();
    await popup.close();
    return text;
  };
  expect(await title(() => { window.open('about:blank'); })).not.toMatch(/Not protected/);
  expect(await title(() => { const w = window.open('about:blank'); w.opener = null; w.location.href = 'about:blank'; })).toBe('Not protected here');
});

// ---------------- found in the fifth review of 2.3.1 ----------------
test('a page the site made (blob:), opened by a plain link, never sees the real device, and then is the same device as the site', async ({ alibi, context }) => {
  await setup(alibi, { canvasMode: 'blank' });
  const page = await open(context);
  const { mine, first, later, kept } = await page.evaluate(async () => {
    const look = `(() => { const c = document.createElement('canvas'); const x = c.getContext('2d'); x.fillStyle = '#123456'; x.fillRect(0, 0, 9, 9); const g = document.createElement('canvas').getContext('webgl');
      const d = g && g.getExtension('WEBGL_debug_renderer_info'); return { tz: Intl.DateTimeFormat().resolvedOptions().timeZone, off: new Date(0).getTimezoneOffset(), cores: navigator.hardwareConcurrency,
        gpu: g && g.getParameter(d.UNMASKED_RENDERER_WEBGL), white: [...x.getImageData(1, 1, 1, 1).data].join() }; })`;
    const code = `<script>const look = ${look}; const kept = Date.prototype.getTimezoneOffset; const said = { first: look() }; const ch = new BroadcastChannel('blobtab');
      setTimeout(() => ch.postMessage({ ...said, later: look(), kept: kept.call(new Date(0)) }), 1500);<\/script>`;
    const ch = new BroadcastChannel('blobtab');
    const answer = new Promise((r) => { ch.onmessage = (e) => r(e.data); });
    Object.assign(document.createElement('a'), { target: '_blank', href: URL.createObjectURL(new Blob([code], { type: 'text/html' })) }).click();
    return { mine: (0, eval)(look)(), ...await answer }; // eslint-disable-line no-eval
  });
  expect(first).toMatchObject({ tz: 'UTC', off: 0, cores: 8, white: '255,255,255,255' }); // a plain device until this site's values are here
  expect(first.gpu).toMatch(/Intel|Apple/);
  expect(later).toEqual(mine);
  expect(kept).toBe(mine.off);
});

test('dates made from numbers, where the clocks change, are the ones the browser itself makes', async ({ alibi, context }) => {
  // a browser really in that place says the same: midnight that doesn't exist, an hour that doesn't, one that comes twice
  const cases = [['Africa/Cairo', [2026, 3, 24], '2026-04-23T22:00:00.000Z', 24, 1], ['Asia/Beirut', [2026, 2, 29], '2026-03-28T22:00:00.000Z', 29, 1],
    ['Europe/Berlin', [2026, 2, 29, 2, 30], '2026-03-29T01:30:00.000Z', 29, 3], ['Europe/Berlin', [2026, 9, 25, 2, 30], '2026-10-25T00:30:00.000Z', 25, 2],
    ['America/New_York', [2026, 2, 8, 2, 30], '2026-03-08T07:30:00.000Z', 8, 3], ['America/New_York', [2026, 10, 1, 1, 30], '2026-11-01T05:30:00.000Z', 1, 1]];
  const read = (a) => { const d = new Date(...a); return [d.toISOString(), d.getDate(), d.getHours()]; };
  for (const [zone, numbers, ...want] of cases) {
    await alibi.set({ persona: { timezone: zone } });
    const page = await context.newPage();
    await page.goto(PAGE);
    expect(await page.evaluate(read, numbers), `${zone} ${numbers}`).toEqual(want);
    await page.close();
  }
  // the control: the same browser without Alibi, told to be there
  const { chromium } = await import('@playwright/test');
  const plain = await chromium.launch(process.env.ALIBI_BROWSER ? { executablePath: process.env.ALIBI_BROWSER, args: ['--disable-features=msWindowTabManagerPublic'] } : { channel: 'chromium' });
  for (const [zone, numbers, ...want] of cases) {
    const page = await (await plain.newContext({ timezoneId: zone })).newPage();
    expect(await page.evaluate(read, numbers), `untouched, ${zone} ${numbers}`).toEqual(want);
  }
  await plain.close();
});

test('WebGL: no argument and no binding takes the pattern away', async ({ alibi, context }) => {
  await setup(alibi, { canvasMode: 'pattern' });
  const page = await open(context);
  const got = await page.evaluate(() => {
    const make = (kind, size) => { const c = document.createElement('canvas'); c.width = c.height = size; return c.getContext(kind); };
    const paint = (g) => { g.clearColor(0.2, 0.4, 0.6, 1); g.clear(g.COLOR_BUFFER_BIT); };
    const read = (g, ...more) => { const px = new Uint8Array(64 * 64 * 4); g.readPixels(0, 0, 64, 64, g.RGBA, g.UNSIGNED_BYTE, px, ...more); return px; };
    const changed = (px) => px.reduce((n, v, i) => n + (i % 4 < 3 && v !== [51, 102, 153][i % 4]), 0);
    const one = make('webgl', 64); const two = make('webgl2', 64);
    paint(one); paint(two);
    let asked = 0;
    const same = (a, b) => a.every((v, i) => v === b[i]);
    const odd = [same(read(one, 1e9), read(one)), same(read(two, { valueOf: () => (asked++ ? 1e9 : 0) }), read(two)),
      ...[Infinity, -Infinity, 2 ** 64, -(2 ** 64), 1e300, NaN, -0.5].map((n) => same(read(two, n), read(two)))]; // the browser begins at 0 for all of these
    const g = make('webgl2', 1);
    const tex = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, tex);
    g.texStorage2D(g.TEXTURE_2D, 1, g.RGBA8, 64, 64);
    const fb = g.createFramebuffer();
    g.bindFramebuffer(g.FRAMEBUFFER, fb);
    g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, tex, 0);
    paint(g);
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    g.bindFramebuffer(g.READ_FRAMEBUFFER, fb);
    return { odd, pattern: changed(read(one)) > 20, readOnly: changed(read(g)) > 20 };
  });
  expect(got).toEqual({ odd: Array(9).fill(true), pattern: true, readOnly: true });
});

for (const canvasMode of ['pattern', 'blank']) test(`WebGL: another prototype on the array changes nothing (${canvasMode})`, async ({ alibi, context }) => {
  await setup(alibi, { canvasMode });
  const page = await open(context);
  expect(await page.evaluate((white) => ['webgl', 'webgl2'].map((kind) => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext(kind);
    g.clearColor(0.2, 0.4, 0.6, 1); g.clear(g.COLOR_BUFFER_BIT);
    const read = (proto, C = Uint8Array) => {
      const px = new C(64 * 64 * 4);
      if (proto !== undefined) Object.setPrototypeOf(px, proto);
      g.readPixels(0, 0, 64, 64, g.RGBA, g.UNSIGNED_BYTE, px);
      return Array.from({ length: 64 * 64 * 4 }, (_, i) => px[i]).join();
    };
    const plain = read();
    const good = white ? /^255(,255)*$/.test(plain) : plain !== Array(64 * 64).fill('51,102,153,255').join();
    return good && [read(null), read({ BYTES_PER_ELEMENT: 1e-9 }), read({ BYTES_PER_ELEMENT: 1e9 }), read(undefined, Uint8ClampedArray)].every((x) => x === plain);
  }), canvasMode === 'blank')).toEqual([true, true]);
});

test('Never share: WebGL gives white wherever the page asks to begin', async ({ alibi, context }) => {
  await setup(alibi, { canvasMode: 'blank' });
  const page = await open(context);
  expect(await page.evaluate(() => {
    const g = document.createElement('canvas').getContext('webgl2');
    g.clearColor(0.2, 0.4, 0.6, 1); g.clear(g.COLOR_BUFFER_BIT);
    return [0, Infinity, 2 ** 64, -0.5].map((n) => { const px = new Uint8Array(400); g.readPixels(0, 0, 10, 10, g.RGBA, g.UNSIGNED_BYTE, px, n); return px.every((v) => v === 255); });
  })).toEqual([true, true, true, true]);
});

test('a picture read backwards is the same picture', async ({ alibi, context }) => {
  await setup(alibi, { canvasMode: 'pattern' });
  const page = await open(context);
  expect(await page.evaluate(() => {
    const x = document.createElement('canvas').getContext('2d');
    x.font = '30px serif'; x.fillStyle = '#456'; x.fillRect(0, 0, 100, 60); x.fillText('backwards', 2, 40);
    const get = (...a) => x.getImageData(...a).data.join();
    const want = get(0, 0, 100, 60);
    return [get(100, 0, -100, 60) === want, get(0, 60, 100, -60) === want, get(100, 60, -100, -60) === want];
  })).toEqual([true, true, true]);
});

for (const os of ['auto', 'linux']) test(`replacing array methods gets nothing of the device ids (${os})`, async ({ alibi, context }) => { // Windows alone has "communications" devices
  await setup(alibi, os === 'auto' ? {} : { persona: { os } });
  const page = await open(context);
  expect(await page.evaluate(async () => {
    const got = [];
    const { map, filter } = Array.prototype;
    Array.prototype.map = function (f) { got.push('map'); return map.call(this, f); };
    Array.prototype.filter = function (f) { got.push('filter'); return filter.call(this, f); };
    await navigator.mediaDevices.getUserMedia({ audio: { deviceId: ['x'] } }).then((s) => s.getTracks().forEach((t) => t.stop()), () => {});
    await navigator.mediaDevices.enumerateDevices();
    Object.assign(Array.prototype, { map, filter });
    return got;
  })).toEqual([]);
});

test('WebGL: a read the browser refuses changes nothing, and one that just fits has the pattern', async ({ alibi, context }) => {
  await setup(alibi, { canvasMode: 'pattern' });
  const page = await open(context);
  expect(await page.evaluate(() => {
    const make = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c.getContext('webgl2'); };
    const paint = (g) => { g.clearColor(0.2, 0.4, 0.6, 1); g.clear(g.COLOR_BUFFER_BIT); };
    const all = (g, w, h, px, ...more) => { g.readPixels(0, 0, w, h, g.RGBA, g.UNSIGNED_BYTE, px, ...more); return px; };
    const filled = (n) => new Uint8Array(n).fill(255);
    const is255 = (px) => px.every((v) => v === 255);
    const g = make(300, 150);
    paint(g);
    const short = is255(all(g, 100, 100, filled(400)));
    const past = is255(all(g, 10, 10, filled(400), 1)) && is255(all(g, 10, 10, filled(400), -1));
    g.bindBuffer(g.PIXEL_PACK_BUFFER, g.createBuffer());
    g.bufferData(g.PIXEL_PACK_BUFFER, 40000, g.STREAM_READ);
    const packed = is255(all(g, 100, 100, filled(40000)));
    g.bindBuffer(g.PIXEL_PACK_BUFFER, null);
    g.pixelStorei(g.PACK_ALIGNMENT, 8);
    g.pixelStorei(g.PACK_ROW_LENGTH, 101);
    g.pixelStorei(g.PACK_SKIP_ROWS, 1);
    const stride = 408;
    const px = all(g, 99, 64, new Uint8Array(stride * 64 + 99 * 4));
    let off = 0;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 99; x++) for (let c = 0; c < 3; c++) off += px[stride * (y + 1) + x * 4 + c] !== [51, 102, 153][c];
    const f = make(4, 4);
    f.bindTexture(f.TEXTURE_2D, f.createTexture());
    f.texStorage2D(f.TEXTURE_2D, 1, f.RGBA8, 2048, 1024);
    f.bindFramebuffer(f.FRAMEBUFFER, f.createFramebuffer());
    f.framebufferTexture2D(f.FRAMEBUFFER, f.COLOR_ATTACHMENT0, f.TEXTURE_2D, f.getParameter(f.TEXTURE_BINDING_2D), 0);
    paint(f);
    const full = all(f, 2048, 1024, new Uint8Array(2048 * 1024 * 4));
    const part = all(f, 2048, 4, new Uint8Array(2048 * 4 * 4));
    let asked = 0;
    g.getParameter({ valueOf() { asked++; return 0x1F00; } });
    return { short, past, packed, exact: off > 20, agree: part.every((v, i) => v === full[i]), asked };
  })).toEqual({ short: true, past: true, packed: true, exact: true, agree: true, asked: 1 });
});

test('a saved device id still opens its device, also in a list', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  expect(await page.evaluate(async () => {
    const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId.length === 64);
    const out = [];
    for (const d of list) {
      for (const deviceId of [{ exact: d.deviceId }, { exact: [d.deviceId] }, { exact: ['x', d.deviceId] }]) {
        const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId } });
        out.push(s.getTracks()[0].getSettings().deviceId === d.deviceId);
        s.getTracks().forEach((t) => t.stop());
      }
    }
    const seen = [];
    Object.defineProperty(Object.prototype, 'exact', { configurable: true, get() { seen.push(JSON.stringify(this)); return undefined; } });
    const step = Array.prototype[Symbol.iterator];
    Array.prototype[Symbol.iterator] = function () { if (typeof this[0] === 'string') seen.push(this[0]); return step.call(this); };
    await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { ideal: [list[0].deviceId] } } }).then((s) => s.getTracks().forEach((t) => t.stop()));
    Array.prototype[Symbol.iterator] = step;
    delete Object.prototype.exact;
    const ids = list.map((d) => d.deviceId);
    return { n: out.length > 0, all: out.every(Boolean), leaked: seen.filter((x) => /[0-9a-f]{64}/.test(x) && !ids.some((id) => x.includes(id))) };
  })).toEqual({ n: true, all: true, leaked: [] });
});

test('device ids: the page gets back the ones it used', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  expect(await page.evaluate(async () => {
    (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); // for the names of the speakers
    const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.deviceId.length === 64);
    const mic = all.find((d) => d.kind === 'audioinput').deviceId;
    const speaker = all.find((d) => d.kind === 'audiooutput').deviceId;
    const out = [];
    for (const x of [new Audio(), new AudioContext()]) { await x.setSinkId(speaker); out.push(x.sinkId === speaker, (await x.setSinkId(''), x.sinkId)); }
    for (const deviceId of [mic, { exact: mic }, { exact: ['x', mic] }]) {
      const [t] = (await navigator.mediaDevices.getUserMedia({ audio: { deviceId } })).getTracks();
      out.push(JSON.stringify(t.getConstraints().deviceId) === JSON.stringify(deviceId));
      t.stop();
    }
    return out;
  })).toEqual([true, '', true, '', true, true, true]);
});

test('blocked location behaves like the browser\'s own refusal', async ({ alibi, context }) => {
  await setup(alibi, { vpn: { type: 'none', geolocation: 'block' } });
  const page = await open(context);
  expect(await page.evaluate(async () => {
    const G = navigator.geolocation;
    const name = (f) => { try { f(); return 'no error'; } catch (e) { return e.name; } };
    const words = (v) => { try { G.getCurrentPosition(() => {}, null, { timeout: v }); return ''; } catch (e) { return e.message.replace(/: [^:]*$/, ''); } };
    const e = await new Promise((r) => G.getCurrentPosition(() => r(null), r));
    return [name(() => G.getCurrentPosition()), name(() => G.watchPosition(1)), name(() => G.getCurrentPosition(() => {}, null, 5)),
      e instanceof GeolocationPositionError, Object.prototype.toString.call(e), Object.keys(e).length, e.code, e.message, e.PERMISSION_DENIED, words(Symbol('x')), words(1n)];
  })).toEqual(['TypeError', 'TypeError', 'TypeError', true, '[object GeolocationPositionError]', 0, 1, 'User denied Geolocation', 1,
    ...Array(2).fill('Failed to execute \'getCurrentPosition\' on \'Geolocation\': Failed to read the \'timeout\' property from \'PositionOptions\'')]);
});

test('blocked location: with the permission given, still nothing gets through', async ({ alibi, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 37.98, longitude: 23.72 });
  await setup(alibi, { vpn: { type: 'none', geolocation: 'block' } });
  const page = await open(context);
  expect(await page.evaluate(async () => {
    const G = navigator.geolocation;
    let got = 0;
    let refused = 0;
    const yes = () => { got++; };
    const no = () => { refused++; };
    const threw = [];
    let calls = 0;
    GeolocationPosition.prototype.toString = () => { got++; return ''; }; // document.all, called with a position, asks for its text
    for (const f of ['getCurrentPosition', 'watchPosition']) {
      for (const args of [[yes], [yes, no], [yes, null], [yes, undefined, {}], [yes, no, null], [yes, no, { timeout: 5e3, maximumAge: Infinity, enableHighAccuracy: 1 }], [yes, no, () => {}],
        [yes, no, []], [yes, no, 'x'], [yes, no, { timeout: Symbol('x') }], [yes, 1], [{ handleEvent: yes }, no], [undefined, no], [null], [new Proxy(yes, {}), no], [document.all, no], [yes, document.all], [yes, no, document.all]]) {
        try { G[f](...args); calls++; } catch (e) { threw.push(e.name); }
      }
    }
    await new Promise((r) => { setTimeout(r, 1500); });
    return { got, refused, calls, threw };
  })).toEqual({ got: 0, refused: 16, calls: 24, threw: Array(12).fill('TypeError') });
});

test('the font read back after restore() is the one that was set', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  expect(await page.evaluate(() => [document.createElement('canvas').getContext('2d'), new OffscreenCanvas(10, 10).getContext('2d')].map((x) => {
    x.font = '12px NopeA'; x.save(); x.font = '12px NopeB'; x.restore();
    const first = x.font;
    x.font = '12px NopeB';
    return [first, x.font];
  }))).toEqual([['12px NopeA', '12px NopeB'], ['12px NopeA', '12px NopeB']]);
});

test('dates in words are the browser\'s own, with and without options, and follow the browser\'s errors', async ({ alibi, context }) => {
  await setup(alibi, { persona: { timezone: 'America/New_York' } });
  const read = () => {
    const out = {};
    const say = (k, f) => { try { out[k] = f(); } catch (e) { out[k] = `${e.name}: ${e.message}`; } };
    const D = Date.prototype;
    for (const t of [0, 1773000000000, 1793500000000, -5e12, 8.64e15, NaN]) {
      for (const k of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
        for (const l of [undefined, 'en-US', 'de', 'ar-EG', 'ja-JP-u-ca-japanese', 'fa', 'en-GB-u-hc-h12', 'x', '', 'el']) {
          say(`${k} ${t} ${l}`, () => new Date(t)[k](l));
          say(`${k} ${t} ${l} again`, () => new Date(t)[k](l, undefined));
        }
        say(`${k} ${t} {}`, () => new Date(t)[k]('en-US', {}));
        say(`${k} ${t} null`, () => new Date(t)[k]('en-US', null));
        say(`${k} ${t} list`, () => new Date(t)[k](['de', 'fr']));
        say(`${k} ${t} style`, () => new Date(t)[k]('fr', k === 'toLocaleString' ? { dateStyle: 'full' } : { weekday: 'long' }));
      }
    }
    for (const k of Object.getOwnPropertyNames(D)) if (k !== 'constructor') for (const o of [{}, 1, null, undefined, D]) say(`${k} on ${o === D ? 'the prototype' : JSON.stringify(o)}`, () => String(D[k].call(o, 1)));
    for (const k of Object.getOwnPropertyNames(D)) if (k !== 'constructor') for (const o of [{}, 1, null]) say(`${k} on ${JSON.stringify(o)}, no arguments`, () => String(D[k].call(o)));
    say('odd toPrimitive', () => new Date({ [Symbol.toPrimitive]: 1 }) + '');
    say('symbol', () => new Date(Symbol('x')) + '');
    return out;
  };
  const page = await open(context);
  const got = await page.evaluate(read);
  const { chromium } = await import('@playwright/test');
  const plain = await chromium.launch(process.env.ALIBI_BROWSER ? { executablePath: process.env.ALIBI_BROWSER, args: ['--disable-features=msWindowTabManagerPublic'] } : { channel: 'chromium' });
  const want = await (await (await plain.newContext({ timezoneId: 'America/New_York' })).newPage()).evaluate(read);
  await plain.close();
  expect(Object.keys(want).length).toBeGreaterThan(400);
  expect(got).toEqual(want);
});

test('dates in words don\'t take much longer than without Alibi', async ({ alibi, context }) => {
  await setup(alibi);
  const page = await open(context);
  // Making a formatter for each takes over 50 µs. Compared with that in the same page, so a busy computer counts for both.
  const [plain, made] = await page.evaluate(() => {
    const time = (f) => { let best = Infinity; for (let r = 0; r < 5; r++) { const t = performance.now(); for (let i = 0; i < 2000; i++) f(new Date(i * 1e9)); best = Math.min(best, performance.now() - t); } return best; };
    return [time((d) => d.toLocaleString()), time((d) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo' }).format(d))];
  });
  expect(plain).toBeLessThan(made / 4);
});

test('screen sizes in em, like the browser counts them', async ({ alibi, context }) => {
  await setup(alibi, { persona: { os: 'linux' }, modules: { screen: true } });
  const page = await open(context);
  expect(await page.evaluate(() => {
    const m = (q) => matchMedia(q).matches;
    return ['width', 'height'].flatMap((s) => ['em', 'rem', 'px', 'in', 'pt'].map((u) => {
      const n = screen[s] / { em: 16, rem: 16, px: 1, in: 96, pt: 4 / 3 }[u];
      return [m(`(min-device-${s}: ${n - 1}${u})`), m(`(min-device-${s}: ${n + 1}${u})`), m(`(max-device-${s}: ${n - 1}${u})`)].join();
    }));
  })).toEqual(Array(10).fill('true,false,false'));
});
