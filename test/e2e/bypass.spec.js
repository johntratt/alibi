// Ways past Alibi for a page that knows its code, found in the review of 2.3.0. Nearly all are one of
// three things: a value read twice that differs the second time, a property of the browser that a page
// can replace, or a method of one frame used on the objects of another.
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
  // plain fills still read back exactly; Brave puts its own pattern into them, one step at most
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
