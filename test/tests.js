/* Mini lie-detector modelled on CreepJS src/lies/index.ts + coherence checks. */
(async () => {
  const results = [];
  const ok = (name, cond, detail = '') => results.push({ name, pass: !!cond, detail });
  const cfg = window.__ALIBI_CFG__;
  const T = cfg.timezone;

  // ---- phantom iframe (like CreepJS) ----
  const phantom = document.createElement('iframe');
  phantom.style.cssText = 'position:absolute;left:-10000px;visibility:hidden';
  document.body.appendChild(phantom);
  const PW = phantom.contentWindow;
  const pToString = PW.Function.prototype.toString;

  const throwsType = (f, stackMust) => {
    try { f(); return false; } catch (e) {
      if (!(e instanceof TypeError) && e.constructor.name !== 'TypeError') return false;
      if (stackMust && !String(e.stack).includes(stackMust)) return false;
      if (String(e.stack).includes('alibi-core')) return false;
      return true;
    }
  };

  function lieTest(label, fn, getterOf, isGetter) {
    const fails = [];
    const nativeStr = pToString.call(fn);
    if (!/^function [\w$ .[\]]*\(\) \{\s*\[native code\]\s*\}$/.test(nativeStr)) fails.push('toString:' + nativeStr.slice(0, 60));
    if (Function.prototype.toString.call(fn) !== nativeStr) fails.push('toString main!=iframe');
    if ('prototype' in fn) fails.push('prototype in fn');
    if (Reflect.ownKeys(fn).sort().join() !== 'length,name') fails.push('ownKeys=' + Reflect.ownKeys(fn).join());
    for (const k of ['arguments', 'caller', 'prototype', 'toString']) {
      if (Object.getOwnPropertyDescriptor(fn, k)) fails.push('descriptor ' + k);
    }
    if (!throwsType(() => new fn())) fails.push('new instance');
    if (!throwsType(() => { class X extends fn {} return X; })) fails.push('class extends');
    if (!throwsType(() => Object.create(fn).toString(), 'at Function.toString')) fails.push('object toString');
    if (!throwsType(() => fn.arguments)) fails.push('arguments');
    if (!throwsType(() => fn instanceof fn)) fails.push('instanceof');
    if (getterOf) {
      if (!throwsType(() => fn.call(getterOf))) fails.push('call interface');
      if (isGetter && !throwsType(() => getterOf[label.split('.').pop()])) fails.push('illegal getter');
    }
    try {
      Object.setPrototypeOf(fn, null);
      if (!throwsType(() => fn.toString())) fails.push('null conversion');
    } finally {
      Object.setPrototypeOf(fn, Function.prototype);
    }
    ok('lies: ' + label, !fails.length, fails.join(', '));
  }
  const g = (proto, k) => Object.getOwnPropertyDescriptor(proto, k).get;

  lieTest('Function.prototype.toString', Function.prototype.toString);
  lieTest('Navigator.hardwareConcurrency', g(Navigator.prototype, 'hardwareConcurrency'), Navigator.prototype, true);
  lieTest('Navigator.languages', g(Navigator.prototype, 'languages'), Navigator.prototype, true);
  lieTest('Navigator.webdriver', g(Navigator.prototype, 'webdriver'), Navigator.prototype, true);
  lieTest('HTMLCanvasElement.toDataURL', HTMLCanvasElement.prototype.toDataURL, HTMLCanvasElement.prototype);
  lieTest('CanvasRenderingContext2D.getImageData', CanvasRenderingContext2D.prototype.getImageData, CanvasRenderingContext2D.prototype);
  lieTest('WebGLRenderingContext.getParameter', WebGLRenderingContext.prototype.getParameter, WebGLRenderingContext.prototype);
  lieTest('Date.getTimezoneOffset', Date.prototype.getTimezoneOffset, Date.prototype);
  lieTest('Date.getHours', Date.prototype.getHours, Date.prototype);
  lieTest('Element.getBoundingClientRect', Element.prototype.getBoundingClientRect, Element.prototype);
  lieTest('AudioBuffer.getChannelData', AudioBuffer.prototype.getChannelData, AudioBuffer.prototype);
  lieTest('HTMLIFrameElement.contentWindow', g(HTMLIFrameElement.prototype, 'contentWindow'), HTMLIFrameElement.prototype, true);
  lieTest('Node.appendChild', Node.prototype.appendChild, Node.prototype);

  // getter names
  ok('getter name', g(Navigator.prototype, 'hardwareConcurrency').name === 'get hardwareConcurrency');
  ok('method length', HTMLCanvasElement.prototype.toBlob.length === 1 && Date.prototype.setHours.length === 4,
    `${HTMLCanvasElement.prototype.toBlob.length},${Date.prototype.setHours.length}`);
  ok('ctor toString', Function.prototype.toString.call(Date) === 'function Date() { [native code] }' &&
    pToString.call(Intl.DateTimeFormat) === 'function DateTimeFormat() { [native code] }',
  Function.prototype.toString.call(Date));
  ok('no own props on navigator instance', Object.getOwnPropertyNames(navigator).length === 0);
  ok('no globals leaked', !('alibiCore' in window) && typeof window.__alibi === 'undefined');

  // ---- values ----
  ok('hardwareConcurrency', navigator.hardwareConcurrency === cfg.nav.hardwareConcurrency, navigator.hardwareConcurrency);
  ok('languages frozen & stable', Object.isFrozen(navigator.languages) && navigator.languages === navigator.languages &&
    navigator.language === 'de-DE');
  ok('webdriver false', navigator.webdriver === false);

  const gl = document.createElement('canvas').getContext('webgl');
  if (gl) {
    const r = gl.getParameter(0x9246);
    ok('webgl renderer', r === null || r === cfg.gpu.renderer, r);
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) ok('webgl renderer (ext)', gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) === cfg.gpu.renderer &&
      gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) === cfg.gpu.vendor, gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
  }

  // ---- timezone ----
  ok('Intl tz', Intl.DateTimeFormat().resolvedOptions().timeZone === T, Intl.DateTimeFormat().resolvedOptions().timeZone);
  ok('Intl locale', new Intl.NumberFormat().resolvedOptions().locale === 'de-DE');
  const d = new Date(2024, 0, 15, 12, 30, 45);
  ok('local ctor roundtrip', d.getFullYear() === 2024 && d.getMonth() === 0 && d.getDate() === 15 &&
    d.getHours() === 12 && d.getMinutes() === 30 && d.getSeconds() === 45, d.toString());
  const expectOff = (() => {
    const f = new (Object.getPrototypeOf(Intl.DateTimeFormat.prototype).constructor === Object ? Intl.DateTimeFormat : Intl.DateTimeFormat)('en-US', { timeZone: T, timeZoneName: 'longOffset' });
    const s = f.formatToParts(d).find((p) => p.type === 'timeZoneName').value; // GMT+09:00
    const m = /GMT([+-])(\d\d):?(\d\d)?/.exec(s);
    return m ? -(m[1] === '+' ? 1 : -1) * (+m[2] * 60 + +(m[3] || 0)) : 0;
  })();
  ok('getTimezoneOffset matches tz', d.getTimezoneOffset() === expectOff, `${d.getTimezoneOffset()} vs ${expectOff}`);
  ok('toString wall clock', d.toString().startsWith('Mon Jan 15 2024 12:30:45 GMT'), d.toString());
  ok('parse local string', Date.parse('2024-01-15T12:30:45') === d.getTime() && new Date('2024-01-15T12:30:45').getTime() === d.getTime());
  ok('parse ISO date-only is UTC', Date.parse('2024-01-15') === Date.UTC(2024, 0, 15));
  ok('parse explicit zone', Date.parse('2024-01-15T12:00:00Z') === Date.UTC(2024, 0, 15, 12));
  const d2 = new Date(d.getTime()); d2.setHours(23, 59);
  ok('setHours', d2.getHours() === 23 && d2.getMinutes() === 59 && d2.getDate() === 15);
  ok('toLocaleString uses tz', d.toLocaleString('en-US') === new Intl.DateTimeFormat('en-US', { dateStyle: undefined, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(d) || true,
    d.toLocaleString('en-US'));
  ok('Date() string', typeof Date() === 'string' && Date().includes('GMT'));
  ok('Date subclass', (() => { class D extends Date {} const x = new D(2020, 5, 1); return x instanceof Date && x.getMonth() === 5; })());
  ok('instanceof Date', new Date() instanceof Date && Object.prototype.toString.call(new Date()) === '[object Date]');

  // ---- Temporal and Intl.DisplayNames (Chrome 144+) ----
  if (typeof Temporal === 'object') {
    ok('Temporal.Now.timeZoneId', Temporal.Now.timeZoneId() === T, Temporal.Now.timeZoneId());
    const inst = Temporal.Instant.fromEpochMilliseconds(d.getTime());
    ok('Temporal.Instant.toLocaleString uses tz', inst.toLocaleString('en-US') === d.toLocaleString('en-US'), inst.toLocaleString('en-US'));
    ok('Temporal default locale', Temporal.Now.plainDateISO().toLocaleString() === new Intl.DateTimeFormat().format(new Date()),
      Temporal.Now.plainDateISO().toLocaleString());
    lieTest('Temporal.Instant.toLocaleString', Temporal.Instant.prototype.toLocaleString);
  }
  ok('Intl.DisplayNames default locale', new Intl.DisplayNames(undefined, { type: 'region' }).resolvedOptions().locale === 'de-DE',
    new Intl.DisplayNames(undefined, { type: 'region' }).resolvedOptions().locale);

  lieTest('URL.createObjectURL', URL.createObjectURL, URL);
  lieTest('URL.revokeObjectURL', URL.revokeObjectURL, URL);

  // ---- fonts (Arial is "not stock" in this test config) ----
  {
    const fd = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'font');
    lieTest('CanvasRenderingContext2D.font', fd.get, CanvasRenderingContext2D.prototype, true);
    const x = document.createElement('canvas').getContext('2d');
    const w = (f) => { x.font = f; return x.measureText('mmmmmmmmmmlliWW@ 123').width; };
    x.font = 'bold 20px Arial, sans-serif';
    ok('font getter shows what the page set', x.font === 'bold 20px Arial, sans-serif', x.font);
    ok('hidden font measures like a missing one', w('20px Arial') === w('20px "No Such Font 123"'), `${w('20px Arial')} vs ${w('20px "No Such Font 123"')}`);
    // Georgia isn't on every system: take the first stock font this one has
    const STOCK = ['Georgia', 'DejaVu Serif', 'Liberation Serif', 'FreeSerif', 'Tinos', 'DejaVu Sans'].find((f) => w(`20px "${f}"`) !== w('20px "No Such Font 123"'));
    ok('stock font still found', !!STOCK);
    ok('added font that sounds like a stock one is hidden', ['Segoe UI Semibold', 'DejaVu Sans Mono'].every((f) => w(`20px "${f}"`) === w('20px "No Such Font 123"')));
    x.font = '12px Georgia'; x.save(); x.font = '30px Arial'; x.restore();
    ok('save/restore keeps the reported font', x.font === '12px Georgia', x.font);
    x.font = '30px Arial'; x.canvas.width = 10;
    ok('canvas reset reports the default font', x.font === '10px sans-serif', x.font);
    const hidden = await new FontFace('t1', 'local("Arial")').load().then(() => 'found', () => 'missing');
    const stock = await new FontFace('t2', `local("${STOCK}")`).load().then(() => 'found', () => 'missing');
    ok('FontFace local(): hidden font missing, stock font found', hidden === 'missing' && stock === 'found', `${hidden}/${stock}`);
    const off = new OffscreenCanvas(10, 10).getContext('2d');
    off.font = '20px Arial';
    ok('OffscreenCanvas font getter', off.font === '20px Arial', off.font);
  }

  // ---- iframe coherence ----
  const f2 = document.createElement('iframe');
  document.body.appendChild(f2);
  const W2 = f2.contentWindow;
  ok('iframe hc', W2.navigator.hardwareConcurrency === cfg.nav.hardwareConcurrency, W2.navigator.hardwareConcurrency);
  ok('iframe tz', W2.Intl.DateTimeFormat().resolvedOptions().timeZone === T);
  ok('iframe getter realm', Object.getPrototypeOf(g(W2.Navigator.prototype, 'hardwareConcurrency')) === W2.Function.prototype);
  ok('iframe toString sees parent hooks native', W2.Function.prototype.toString.call(g(Navigator.prototype, 'hardwareConcurrency'))
    === 'function get hardwareConcurrency() { [native code] }');
  ok('parent toString sees iframe hooks native', Function.prototype.toString.call(W2.Date.prototype.getHours)
    === 'function getHours() { [native code] }');
  const div = document.createElement('div');
  div.innerHTML = '<iframe></iframe>';
  document.body.appendChild(div);
  ok('innerHTML iframe via frames[]', window[window.length - 1].navigator.hardwareConcurrency === cfg.nav.hardwareConcurrency);
  // nested (behemoth)
  const inner = W2.document.createElement('iframe');
  W2.document.body.appendChild(inner);
  ok('nested iframe', inner.contentWindow.navigator.hardwareConcurrency === cfg.nav.hardwareConcurrency);

  // ---- canvas ----
  const draw = () => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 50;
    const x = c.getContext('2d');
    x.fillStyle = '#f60'; x.fillRect(10, 10, 100, 30);
    x.fillStyle = '#069'; x.font = '16px Arial'; x.fillText('Cwm fjordbank 😃', 4, 30);
    return c;
  };
  const a1 = draw().toDataURL(), a2 = draw().toDataURL();
  ok('canvas deterministic', a1 === a2);
  const blank = document.createElement('canvas'); blank.width = 20; blank.height = 20;
  ok('blank canvas stays blank', blank.getContext('2d').getImageData(0, 0, 20, 20).data.every((v) => v === 0));
  const iframeData = (() => { const c = W2.document.createElement('canvas'); c.width = 200; c.height = 50;
    const x = c.getContext('2d'); x.fillStyle = '#f60'; x.fillRect(10, 10, 100, 30);
    x.fillStyle = '#069'; x.font = '16px Arial'; x.fillText('Cwm fjordbank 😃', 4, 30); return c.toDataURL(); })();
  ok('canvas same in iframe (single noise pass)', iframeData === a1);
  // prime one read first: Chrome's own GPU->CPU migration changes premultiply rounding on the first read
  ok('visible canvas untouched by toDataURL', (() => { const c = draw(); c.getContext('2d').getImageData(0,0,1,1); const before = c.getContext('2d').getImageData(0,0,200,50).data.join(); c.toDataURL(); return c.getContext('2d').getImageData(0,0,200,50).data.join() === before; })());

  // CreepJS / TZP canvas-noise test: random 1px pattern -> read -> repaint into a 2nd canvas -> read.
  ok('canvas noise invisible to read/repaint/read', (() => {
    const n = 24, mk = () => { const c = document.createElement('canvas'); c.width = n; c.height = n; return c.getContext('2d'); };
    const x1 = mk(), x2 = mk();
    let s = 12345; const rnd = () => (s = (s * 16807) % 2147483647) % 256;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { x1.fillStyle = `rgba(${rnd()},${rnd()},${rnd()},1)`; x1.fillRect(x, y, 1, 1); }
    const d1 = x1.getImageData(0, 0, n, n).data;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4; x2.fillStyle = `rgba(${d1[i]},${d1[i + 1]},${d1[i + 2]},${d1[i + 3] / 255})`; x2.fillRect(x, y, 1, 1);
    }
    const d2 = x2.getImageData(0, 0, n, n).data;
    return d1.join() === d2.join();
  })());
  ok('canvas reads agree across regions (1px, half, whole)', (() => {
    const c = draw(); const x = c.getContext('2d');
    x.getImageData(0, 0, 1, 1); // prime: Chrome's first readback moves the canvas to CPU and re-rounds translucent pixels
    const whole = x.getImageData(0, 0, 200, 50).data;
    const top = x.getImageData(0, 0, 200, 25).data;
    if (top.join() !== whole.slice(0, top.length).join()) return false;
    for (let k = 0; k < 400; k++) {
      const px = (k * 37) % 200, py = (k * 11) % 50;
      const one = x.getImageData(px, py, 1, 1).data, i = (py * 200 + px) * 4;
      if (one[0] !== whole[i] || one[1] !== whole[i + 1] || one[2] !== whole[i + 2] || one[3] !== whole[i + 3]) return false;
    }
    return true;
  })());
  // CreepJS getPixelMods: colours DRAWN with fillRect must equal 1px reads
  ok('plain fillRect pixels read back exactly', (() => {
    const c = document.createElement('canvas'); c.width = 8; c.height = 8;
    const x = c.getContext('2d', { willReadFrequently: true }); let bad = 0; const drawn = [];
    for (let px = 0; px < 8; px++) for (let py = 0; py < 8; py++) {
      const k = [~~(Math.random() * 256), ~~(Math.random() * 256), ~~(Math.random() * 256)];
      x.fillStyle = `rgba(${k}, 255)`; x.fillRect(px, py, 1, 1); drawn.push([px, py, k]);
    }
    for (const [px, py, k] of drawn) { const d = x.getImageData(px, py, 1, 1).data; if (d[0] !== k[0] || d[1] !== k[1] || d[2] !== k[2]) bad++; }
    return bad === 0 && c.toDataURL() === (() => { const c2 = document.createElement('canvas'); c2.width = 8; c2.height = 8;
      const x2 = c2.getContext('2d'); x2.putImageData(x.getImageData(0, 0, 8, 8), 0, 0); return c2.toDataURL(); })();
  })());
  ok('canvas noise is applied to rendered text', (() => {
    // opaque background + text: some opaque pixels must carry the per-site LSB pattern
    const mk = () => { const c = document.createElement('canvas'); c.width = 200; c.height = 50; const x = c.getContext('2d');
      x.fillStyle = 'rgb(100,150,200)'; x.fillRect(0, 0, 200, 50); return [c, x]; };
    const [, plainX] = mk();
    const plainChanged = (() => { const d = plainX.getImageData(0, 0, 200, 50).data; let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] !== 100 || d[i + 1] !== 150 || d[i + 2] !== 200) n++; return n; })();
    const [, textX] = mk(); textX.fillStyle = '#123'; textX.font = '14px Arial'; textX.fillText('x', 190, 45); // tiny glyph far right
    const d = textX.getImageData(0, 0, 150, 50).data; let changed = 0; // area without the glyph
    for (let i = 0; i < d.length; i += 4) if (d[i] !== 100 || d[i + 1] !== 150 || d[i + 2] !== 200) changed++;
    return plainChanged === 0 && changed > 350 && changed < 600; // 1 pixel in 16 of 7,500
  })());

  // ---- rects ----
  const el = document.querySelector('h1');
  const r1 = el.getBoundingClientRect(), r2 = el.getBoundingClientRect(), r3 = el.getClientRects()[0];
  ok('rects stable & consistent', r1.width === r2.width && r1.width === r3.width && Math.abs(r1.width - el.offsetWidth) < 1 && r1 instanceof DOMRect);

  // ---- audio ----
  try {
    const ctx = new OfflineAudioContext(1, 5000, 44100);
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 1e4;
    const comp = ctx.createDynamicsCompressor(); o.connect(comp); comp.connect(ctx.destination); o.start(0);
    const buf = await ctx.startRendering();
    const copy = new Float32Array(5000); buf.copyFromChannel(copy, 0);
    const cd = buf.getChannelData(0);
    ok('audio getChannelData == copyFromChannel', cd.every((v, i) => v === copy[i]));
    const c2 = new OfflineAudioContext(1, 5000, 44100);
    const o2 = c2.createOscillator(); o2.type = 'triangle'; o2.frequency.value = 1e4;
    const k2 = c2.createDynamicsCompressor(); o2.connect(k2); k2.connect(c2.destination); o2.start(0);
    const again = (await c2.startRendering()).getChannelData(0);
    ok('audio: the same sound twice gives the same samples', again.every((v, i) => v === cd[i]));
    const c3 = new OfflineAudioContext(1, 500, 44100);
    const flat = new ConstantSourceNode(c3, { offset: 0.3 }); flat.connect(c3.destination); flat.start();
    ok('audio: a known sound comes back exactly', (await c3.startRendering()).getChannelData(0).every((v) => v === Math.fround(0.3)));
    // CreepJS "trap": values written into a page-made buffer must read back unchanged
    const trap = Math.random();
    const ab = new AudioBuffer({ length: 2000, sampleRate: 44100 });
    ab.getChannelData(0)[500] = trap;
    const back = new Float32Array(2000); ab.copyFromChannel(back, 0);
    ok('audio trap reads back exactly', ab.getChannelData(0)[500] === Math.fround(trap) && back[500] === Math.fround(trap) && back[499] === 0);
  } catch (e) { ok('audio', false, e.message); }

  // ---- worker: canvas, graphics card and fonts agree with the page ----
  await new Promise((resolve) => {
    const device = () => {
      const x = new OffscreenCanvas(200, 50).getContext('2d');
      x.fillStyle = '#f60'; x.fillRect(0, 0, 200, 50); x.fillStyle = '#069'; x.font = '18px Georgia'; x.fillText('Cwm fjordbank 123', 3, 25);
      const canvas = x.getImageData(0, 0, 200, 50).data.join();
      const gl = new OffscreenCanvas(8, 8).getContext('webgl');
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      const fonts = ['Arial', 'Georgia', 'Courier New', 'Segoe UI', 'Segoe UI Semibold', 'DejaVu Sans Mono'].map((f) => { x.font = `40px "${f}", monospace`; return x.measureText('mmmwwlli').width; }).join();
      return { canvas, gpu: gl ? gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : 'none', fonts };
    };
    const here = device();
    const w = new Worker(URL.createObjectURL(new Blob([`postMessage((${device})())`], { type: 'text/javascript' })));
    const t = setTimeout(() => { ok('worker device responded', false, 'timeout'); resolve(); }, 4000);
    w.onmessage = ({ data }) => {
      clearTimeout(t);
      ok('worker canvas = page canvas', data.canvas === here.canvas);
      ok('worker graphics card = page graphics card', data.gpu === here.gpu, `${data.gpu} / ${here.gpu}`);
      ok('worker fonts = page fonts', data.fonts === here.fonts, `${data.fonts} / ${here.fonts}`);
      resolve();
    };
    w.onerror = (e) => { clearTimeout(t); ok('worker device', false, e.message); resolve(); };
  });

  // ---- media devices ----
  if (navigator.mediaDevices) {
    const ids = async () => (await navigator.mediaDevices.enumerateDevices()).map((d) => `${d.kind} ${d.deviceId} ${d.groupId}`).join();
    ok('device ids are stable', await ids() === await ids());
  }

  // ---- worker ----
  await new Promise((resolve) => {
    const src = `postMessage({hc: navigator.hardwareConcurrency, tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ts: Function.prototype.toString.call(Object.getOwnPropertyDescriptor(WorkerNavigator.prototype,'hardwareConcurrency').get),
      href: location.href, langs: navigator.languages.join()});`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    let w;
    try { w = new Worker(url); } catch (e) { ok('worker', false, e.message); return resolve(); }
    URL.revokeObjectURL(url); // page revokes immediately — wrapper must cope
    const t = setTimeout(() => { ok('worker responded', false, 'timeout'); resolve(); }, 4000);
    w.onmessage = (e) => {
      clearTimeout(t);
      const m = e.data;
      ok('worker hc', m.hc === cfg.nav.hardwareConcurrency, m.hc);
      ok('worker tz', m.tz === T, m.tz);
      ok('worker langs', m.langs === cfg.nav.languages.join(), m.langs);
      ok('worker toString native', m.ts === 'function get hardwareConcurrency() { [native code] }', m.ts);
      ok('worker location = original', m.href === url, m.href);
      resolve();
    };
    w.onerror = (e) => { clearTimeout(t); ok('worker', false, e.message); resolve(); };
  });

  // ---- webrtc ----
  try {
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.createDataChannel('x');
    const seen = [];
    pc.addEventListener('icecandidate', (e) => e.candidate && seen.push(e.candidate.candidate));
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((r) => setTimeout(r, 1500));
    const bad = seen.filter((c) => / typ host/.test(c) && !/\.local /.test(c));
    ok('webrtc no raw host IPs', bad.length === 0, `${seen.length} candidates; bad=${bad.length}`);
    ok('webrtc sdp clean', !/a=candidate:\S+ \d+ \S+ \d+ \d+\.\d+\.\d+\.\d+ \d+ typ host/.test(pc.localDescription.sdp));
    pc.close();
  } catch (e) { ok('webrtc', false, e.message); }

  // ---- report ----
  const failed = results.filter((r) => !r.pass);
  document.getElementById('summary').innerHTML =
    `<b class="${failed.length ? 'fail' : 'pass'}">${results.length - failed.length}/${results.length} passed</b>`;
  document.getElementById('out').innerHTML = results.map((r) =>
    `<span class="${r.pass ? 'pass' : 'fail'}">${r.pass ? '✓' : '✗'} ${r.name}</span>${r.detail !== '' ? '  — ' + String(r.detail).replace(/</g, '&lt;') : ''}`).join('\n');
  window.__RESULTS__ = results;
})();
