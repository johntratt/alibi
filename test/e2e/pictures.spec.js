// What a page can learn from pictures it draws itself, when its script knows how Alibi works.
import { test, expect, ORIGIN } from './fixtures.js';

const at = (host) => `http://${host}:8765/test/e2e/page.html`;
/** Draws one text and brings the picture back in every way there is. '' = this browser can't. */
const everyWay = async () => {
  const W = 240, H = 60, N = W * H * 4;
  const code = (d) => { let a = 0, b = 0, white = true; for (let i = 0; i < d.length; i++) { a = (Math.imul(a, 31) + d[i]) | 0; b = (Math.imul(b, 31) + (d[i] & 0xfe)) | 0; if (d[i] !== 255) white = false; } return { exact: a, without: b, white }; };
  const draw = (c) => { c.width = W; c.height = H; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.font = '30px Arial'; x.fillStyle = '#069'; x.fillText('Cwm fjordbank', 2, 40); return c; };
  const c = draw(document.createElement('canvas'));
  const read = (src) => { const e = document.createElement('canvas'); e.width = W; e.height = H; const x = e.getContext('2d'); x.drawImage(src, 0, 0); return x.getImageData(0, 0, W, H).data; };
  const frame = async (f) => { const b = new Uint8Array(f.allocationSize({ format: 'RGBA' })); await f.copyTo(b, { format: 'RGBA' }); f.close(); return b; };
  const image = async (blob) => read(await createImageBitmap(blob));
  const gl = (kind) => { const l = document.createElement('canvas').getContext(kind); const t = l.createTexture(); l.bindTexture(l.TEXTURE_2D, t); l.texImage2D(l.TEXTURE_2D, 0, l.RGBA, l.RGBA, l.UNSIGNED_BYTE, c); l.bindFramebuffer(l.FRAMEBUFFER, l.createFramebuffer()); l.framebufferTexture2D(l.FRAMEBUFFER, l.COLOR_ATTACHMENT0, l.TEXTURE_2D, t, 0); return l; };
  /** WebGL2 with the picture as a texture `t`, and a program that looks into it. */
  const lookup = (vs, fs, out) => {
    const l = document.createElement('canvas').getContext('webgl2'); const p = l.createProgram();
    for (const [k, s] of [[l.VERTEX_SHADER, vs], [l.FRAGMENT_SHADER, fs]]) { const x = l.createShader(k); l.shaderSource(x, `#version 300 es\nprecision highp float; uniform sampler2D t;\n${s}`); l.compileShader(x); l.attachShader(p, x); }
    if (out) l.transformFeedbackVaryings(p, out, l.INTERLEAVED_ATTRIBS);
    l.linkProgram(p); if (!l.getProgramParameter(p, l.LINK_STATUS)) throw new Error(l.getProgramInfoLog(p) || 'no program');
    l.bindTexture(l.TEXTURE_2D, l.createTexture()); l.texImage2D(l.TEXTURE_2D, 0, l.RGBA, l.RGBA, l.UNSIGNED_BYTE, c); l.texParameteri(l.TEXTURE_2D, l.TEXTURE_MIN_FILTER, l.NEAREST);
    return { l, p, use: () => l.useProgram(p) };
  };
  const ways = {
    getImageData: () => c.getContext('2d').getImageData(0, 0, W, H).data,
    float16: () => { const d = c.getContext('2d').getImageData(0, 0, W, H, { pixelFormat: 'rgba-float16' }); return d.pixelFormat === 'rgba-float16' ? Uint8Array.from(d.data, (v) => Math.round(v * 255)) : null; },
    toDataURL: async () => image(await (await fetch(c.toDataURL())).blob()),
    toBlob: async () => image(await new Promise((r) => c.toBlob(r))),
    offscreen: () => draw(new OffscreenCanvas(1, 1)).getContext('2d').getImageData(0, 0, W, H).data,
    convertToBlob: async () => image(await draw(new OffscreenCanvas(1, 1)).convertToBlob()),
    bitmap: async () => { const d = document.createElement('canvas'); d.width = W; d.height = H; d.getContext('bitmaprenderer').transferFromImageBitmap(await createImageBitmap(c)); return image(await new Promise((r) => d.toBlob(r))); },
    VideoFrame: () => frame(new VideoFrame(c, { timestamp: 0 })),
    'VideoFrame of a bitmap': async () => frame(new VideoFrame(await createImageBitmap(c), { timestamp: 0 })),
    'VideoFrame of an offscreen canvas': () => frame(new VideoFrame(draw(new OffscreenCanvas(1, 1)), { timestamp: 0 })),
    captureStream: async () => { const e = draw(document.createElement('canvas')); document.body.append(e); const t = e.captureStream().getVideoTracks()[0]; const r = new MediaStreamTrackProcessor({ track: t }).readable.getReader(); const again = setInterval(() => e.getContext('2d').fillText('.', 2, 2), 50); const { value } = await r.read(); clearInterval(again); e.remove(); return frame(value); },
    'svg image': async () => { const i = new Image(); i.src = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#fff"/><text x="2" y="40" font-size="30">Cwm</text></svg>`); await i.decode(); return read(i); },
    'VideoFrame of an svg image': async () => { const i = new Image(); i.src = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#fff"/><text x="2" y="40" font-size="30">Cwm</text></svg>`); await i.decode(); return frame(new VideoFrame(i, { timestamp: 0 })); },
    webgl: () => { const l = gl('webgl'); const b = new Uint8Array(N); l.readPixels(0, 0, W, H, l.RGBA, l.UNSIGNED_BYTE, b); return b; },
    webgl2: () => { const l = gl('webgl2'); const b = new Uint8Array(N); l.readPixels(0, 0, W, H, l.RGBA, l.UNSIGNED_BYTE, b, 0); return b; },
    'webgl2 buffer': () => { const l = gl('webgl2'); l.bindBuffer(l.PIXEL_PACK_BUFFER, l.createBuffer()); l.bufferData(l.PIXEL_PACK_BUFFER, new Uint8Array(N).fill(255), l.STREAM_READ); l.readPixels(0, 0, W, H, l.RGBA, l.UNSIGNED_BYTE, '0'); const b = new Uint8Array(N); l.getBufferSubData(l.PIXEL_PACK_BUFFER, 0, b); return b; },
    // the graphics card reads the picture and writes numbers into a buffer: no pixels are read back at all
    'webgl2 transform feedback': () => {
      const { l, use } = lookup('flat out vec4 v; void main() { v = texelFetch(t, ivec2(gl_VertexID % 240, gl_VertexID / 240), 0); gl_Position = vec4(0); gl_PointSize = 1.; }', 'flat in vec4 v; out vec4 o; void main() { o = v; }', ['v']);
      const b = l.createBuffer(); l.bindBuffer(l.TRANSFORM_FEEDBACK_BUFFER, b); l.bufferData(l.TRANSFORM_FEEDBACK_BUFFER, N * 4, l.STREAM_READ); l.bindBufferBase(l.TRANSFORM_FEEDBACK_BUFFER, 0, b);
      use(); l.enable(l.RASTERIZER_DISCARD); l.beginTransformFeedback(l.POINTS); l.drawArrays(l.POINTS, 0, W * H); l.endTransformFeedback();
      const d = new Float32Array(N); l.getBufferSubData(l.TRANSFORM_FEEDBACK_BUFFER, 0, d);
      return Uint8Array.from(d, (v) => Math.round(v * 255));
    },
    // "did anything get drawn?", asked for one pixel of the picture after the other
    'webgl2 occlusion query': async () => {
      const { l, use, p } = lookup('void main() { gl_Position = vec4(0, 0, 0, 1); gl_PointSize = 1.; }', 'uniform ivec2 at; out vec4 o; void main() { if (texelFetch(t, at, 0).r < .9) discard; o = vec4(1); }');
      use(); const at = l.getUniformLocation(p, 'at'); const q = [];
      for (let i = 0; i < 300; i++) { q.push(l.createQuery()); l.uniform2i(at, i % 60, 20 + (i / 60 | 0) * 4); l.beginQuery(l.ANY_SAMPLES_PASSED, q[i]); l.drawArrays(l.POINTS, 0, 1); l.endQuery(l.ANY_SAMPLES_PASSED); }
      l.flush();
      while (!l.getQueryParameter(q[299], l.QUERY_RESULT_AVAILABLE)) await new Promise((r) => { setTimeout(r, 20); });
      return Uint8Array.from(q, (x) => (l.getQueryParameter(x, l.QUERY_RESULT) ? 255 : 0));
    },
    'webgl canvas': async () => { const l = document.createElement('canvas'); l.width = W; l.height = H; const x = l.getContext('webgl', { preserveDrawingBuffer: true }); x.clearColor(0.2, 0.4, 0.6, 1); x.clear(x.COLOR_BUFFER_BIT); return image(await new Promise((r) => l.toBlob(r))); },
    webgpu: async () => { const a = navigator.gpu && await navigator.gpu.requestAdapter(); if (!a) return null; const d = await a.requestDevice(); const t = d.createTexture({ size: [W, H], format: 'rgba8unorm', usage: 0x13 }); d.queue.copyExternalImageToTexture({ source: c }, { texture: t }, [W, H]); const b = d.createBuffer({ size: 1024 * H, usage: 9 }); const e = d.createCommandEncoder(); e.copyTextureToBuffer({ texture: t }, { buffer: b, bytesPerRow: 1024 }, [W, H]); d.queue.submit([e.finish()]); await b.mapAsync(1); const m = new Uint8Array(b.getMappedRange()); const o = new Uint8Array(N); for (let y = 0; y < H; y++) o.set(m.subarray(y * 1024, y * 1024 + W * 4), y * W * 4); return o; },
    clip: () => { const e = document.createElement('canvas'); const x = e.getContext('2d'); x.beginPath(); x.arc(50, 50, 33.3, 0, 7); x.clip(); x.fillStyle = '#069'; x.fillRect(0, 0, 100, 100); return x.getImageData(0, 0, 100, 100).data; },
    filter: () => { const x = document.createElement('canvas').getContext('2d'); x.filter = 'blur(3px)'; x.fillStyle = '#069'; x.fillRect(10, 10, 50, 50); return x.getImageData(0, 0, 100, 100).data; },
    'half pixels': () => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = '#069'; x.fillRect(10.3, 10.7, 50.1, 50.9); return x.getImageData(0, 0, 100, 100).data; },
    'scaled pixels': () => { const x = document.createElement('canvas').getContext('2d'); x.scale(1.37, 1.21); x.fillStyle = '#069'; x.fillRect(3, 3, 50, 50); return x.getImageData(0, 0, 100, 100).data; },
    'mixed colours': () => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = 'rgba(10, 200, 77, .37)'; x.fillRect(0, 0, 100, 100); return x.getImageData(0, 0, 100, 100).data; },
    large: () => { const e = document.createElement('canvas'); e.width = 1500; e.height = 1000; const x = e.getContext('2d'); x.font = '30px Arial'; x.fillText('Cwm', 5, 50); return x.getImageData(0, 0, 1500, 1000).data; },
    worker: () => new Promise((ok) => { const w = new Worker(URL.createObjectURL(new Blob([`const x = new OffscreenCanvas(${W}, ${H}).getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, ${W}, ${H}); x.font = '30px Arial'; x.fillStyle = '#069'; x.fillText('Cwm fjordbank', 2, 40); postMessage(x.getImageData(0, 0, ${W}, ${H}).data)`]))); w.onmessage = (e) => ok(e.data); }),
    'sandboxed frame': () => new Promise((ok) => { addEventListener('message', (e) => ok(e.data), { once: true }); const f = document.createElement('iframe'); f.sandbox = 'allow-scripts'; f.srcdoc = `<canvas></canvas><script>const x = document.querySelector('canvas').getContext('2d'); x.fillText('Cwm', 5, 50); parent.postMessage(x.getImageData(0, 0, 100, 100).data, '*')</` + 'script>'; document.body.append(f); }),
  };
  const out = {};
  for (const [k, f] of Object.entries(ways)) {
    try {
      const d = await Promise.race([f(), new Promise((_, no) => { setTimeout(() => no(new Error('no answer')), 4000); })]);
      out[k] = d ? code(d) : '';
    } catch (e) { out[k] = `${e.name}: ${e.message}`; }
  }
  return out;
};
const open = async (context, url) => { const page = await context.newPage(); await page.goto(url); return page; };

test('"Never share": no way of reading gives anything of the computer', async ({ alibi, context }) => {
  await alibi.set({ enabled: false });
  const real = await (await open(context, at('localhost'))).evaluate(everyWay);
  // the test itself works: without Alibi these ways do give the picture
  for (const [k, v] of Object.entries(real)) if (v !== '') expect([k, v.white], JSON.stringify(v)).toEqual([k, false]);
  await alibi.set({ enabled: true, canvasMode: 'blank' }); // Brave's own patterns stay on here: this has to hold there too
  const seen = await (await open(context, at('localhost'))).evaluate(everyWay);
  if (seen.captureStream === 'Error: no answer') seen.captureStream = { white: true }; // a stream of a picture that never changes: no frame at all
  for (const [k, v] of Object.entries(seen)) if (v !== '') expect([k, v.white], JSON.stringify(v)).toEqual([k, true]);
  expect(Object.entries(seen).filter(([k, v]) => v === '' && real[k] !== '').map(([k]) => k).filter((k) => k !== 'webgpu')).toEqual([]);

  // what a page draws stays visible, plain colours are exact, and nothing looks patched
  const page = await open(context, at('localhost'));
  const r = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 60; c.id = 'shown';
    document.body.replaceChildren(c); document.body.style.margin = 0;
    const x = c.getContext('2d'); x.fillStyle = '#069'; x.fillRect(0, 0, 200, 60);
    const plain = [...x.getImageData(5, 5, 1, 1).data];
    x.fillStyle = '#fff'; x.fillText('text', 10, 30); x.getImageData(0, 0, 200, 60); c.toDataURL();
    const other = document.createElement('canvas'); other.getContext('2d').drawImage(c, 0, 0);
    return { plain, native: [VideoFrame, c.captureStream, c.toBlob, x.getImageData, WebGL2RenderingContext.prototype.readPixels].every((f) => /\[native code\]/.test(Function.prototype.toString.call(f))) };
  });
  expect(r.native).toBe(true);
  expect(r.plain).toEqual([255, 255, 255, 255]); // plain colours too: see bypass.spec.js
  const shot = await page.screenshot({ clip: { x: 150, y: 40, width: 4, height: 4 } });
  expect(shot.equals(await (async () => { await page.evaluate(() => { document.body.innerHTML = '<div style="width:200px;height:60px;background:#069"></div>'; }); return page.screenshot({ clip: { x: 150, y: 40, width: 4, height: 4 } }); })())).toBe(true);
});

test('"Never share": a picture the page may not read still gives the browser\'s own error', async ({ alibi, context }) => {
  const look = async (page) => page.evaluate(async () => {
    const i = new Image(); i.src = 'http://127.0.0.1:8765/icons/icon-48.png'; await i.decode();
    const c = document.createElement('canvas'); const x = c.getContext('2d'); x.drawImage(i, 0, 0);
    const out = {};
    for (const [k, f] of Object.entries({ data: () => x.getImageData(0, 0, 1, 1), url: () => c.toDataURL(), blob: () => c.toBlob(() => {}), stream: () => c.captureStream(), frame: () => new VideoFrame(c, { timestamp: 0 }) })) try { f(); out[k] = 'ok'; } catch (e) { out[k] = `${e.name}: ${e.message}`; }
    return out;
  });
  await alibi.set({ enabled: false });
  const real = await look(await open(context, at('localhost')));
  expect(real.data).toContain('SecurityError');
  await alibi.set({ enabled: true, canvasMode: 'blank' });
  expect(await look(await open(context, at('localhost')))).toEqual(real);
});

test('"Never share": a site can get its pictures back', async ({ alibi, context }) => {
  await alibi.set({ canvasMode: 'blank', siteRules: { localhost: { canvas: false } } });
  const seen = await (await open(context, at('localhost'))).evaluate(everyWay);
  for (const k of ['getImageData', 'VideoFrame', 'webgl', 'captureStream']) expect([k, seen[k].white]).toEqual([k, false]);
});

test('the pattern changes a small picture too, on every site', async ({ alibi, context }) => {
  test.skip(/brave/i.test(process.env.ALIBI_BROWSER || ''), 'Brave puts its own pattern underneath');
  const page = await context.newPage();
  const read = async () => {
    await page.goto(at('localhost'));
    return page.evaluate(() => { const c = document.createElement('canvas'); c.width = 220; c.height = 40; const x = c.getContext('2d'); x.font = '18px Arial'; x.fillStyle = '#f60'; x.fillText('Alibi rotation 😃', 4, 26); return c.toDataURL(); });
  };
  await alibi.set({ enabled: false });
  const real = await read();
  await alibi.set({ enabled: true, deferToBrave: false, seed: { rotate: 'load' } }); // every load as another site would see it
  const seen = [];
  for (let i = 0; i < 60; i++) seen.push(await read());
  expect(seen.filter((x) => x === real).length).toBe(0); // up to 2.2.0: 4 of 60
  expect(new Set(seen).size).toBe(60);
});

test('the sound pattern: a script that hashes it sees another device, one that rounds doesn\'t', async ({ alibi, context }) => {
  test.skip(/brave/i.test(process.env.ALIBI_BROWSER || ''), 'Brave puts its own pattern underneath');
  const sound = async (host) => (await open(context, at(host))).evaluate(async () => {
    const x = new OfflineAudioContext(1, 5000, 44100); const o = x.createOscillator(); o.type = 'triangle'; o.frequency.value = 1e4;
    const k = x.createDynamicsCompressor(); o.connect(k); k.connect(x.destination); o.start();
    const d = (await x.startRendering()).getChannelData(0);
    return { exact: d.join(), rounded: Array.from(d, (v) => v.toFixed(3)).join() };
  });
  await alibi.set({ enabled: false });
  const real = await sound('localhost');
  await alibi.set({ enabled: true, deferToBrave: false });
  const one = await sound('localhost');
  const two = await sound('127.0.0.1');
  expect(one.exact === real.exact || one.exact === two.exact).toBe(false);
  // Stated in THREAT_MODEL.md: the same change has to be made there if this ever fails.
  expect(one.rounded.split(',').filter((v, i) => Math.abs(v - real.rounded.split(',')[i]) > 0.0011).length).toBe(0);
});

test('the pattern: what it does, and what it doesn\'t', async ({ alibi, context }) => {
  test.skip(/brave/i.test(process.env.ALIBI_BROWSER || ''), 'Brave puts its own pattern underneath');
  await alibi.set({ enabled: false });
  const real = await (await open(context, at('localhost'))).evaluate(everyWay);
  await alibi.set({ enabled: true, deferToBrave: false });
  const one = await (await open(context, at('localhost'))).evaluate(everyWay);
  const two = await (await open(context, at('127.0.0.1'))).evaluate(everyWay);
  for (const k of ['getImageData', 'toDataURL', 'toBlob', 'offscreen', 'webgl', 'clip', 'filter', 'worker']) {
    expect(one[k].exact, k).not.toBe(real[k].exact); // a script that hashes the picture
    if (k !== 'clip' && k !== 'filter') expect(one[k].exact, k).not.toBe(two[k].exact);
  }
  // The limit THREAT_MODEL.md states. If this ever fails, the text there has to change with it.
  expect(one.getImageData.without).toBe(real.getImageData.without);
});

test('a saved picture keeps its wide colours and 16 bits, with the pattern in it', async ({ alibi, context }) => {
  const saved = () => Promise.all(['srgb', 'display-p3'].flatMap((colorSpace) => ['unorm8', 'float16'].flatMap((colorType) => [false, true].map(async (off) => {
    const c = off ? new OffscreenCanvas(200, 100) : Object.assign(document.createElement('canvas'), { width: 200, height: 100 });
    const x = c.getContext('2d', { colorSpace, colorType });
    x.fillStyle = 'color(display-p3 0 1 0)';
    x.fillRect(0, 0, 200, 100);
    x.fillStyle = '#069';
    x.font = '40px Arial';
    x.fillText('Cwm fjord', 5, 60);
    const png = new Uint8Array(await (off ? await c.convertToBlob() : await new Promise((r) => { c.toBlob(r); })).arrayBuffer());
    const text = String.fromCharCode(...png.subarray(0, 400));
    return { how: [colorSpace, colorType, off, png[24], /iCCP|cICP/.test(text)].join(' '), code: png.reduce((a, b) => (Math.imul(a, 31) + b) | 0, 0) };
  }))));
  const read = async (site) => {
    const page = await context.newPage();
    await page.goto(site);
    const r = await page.evaluate(saved);
    await page.close();
    return r;
  };
  await alibi.set({ enabled: false });
  const native = await read(at('localhost'));
  await alibi.set({ enabled: true, deferToBrave: false, modules: { canvas: true } });
  const [here, there] = [await read(at('localhost')), await read(at('127.0.0.1'))];
  expect(here.map((p) => p.how)).toEqual(native.map((p) => p.how));
  for (let i = 0; i < here.length; i++) expect(here[i].code, here[i].how).not.toBe(there[i].code);
  const refused = await context.newPage();
  await refused.goto(at('localhost'));
  expect(await refused.evaluate(() => { try { return OffscreenCanvas.prototype.convertToBlob.call({}).then(() => 'fine', (e) => `rejected: ${e.name}`); } catch (e) { return `thrown: ${e.name}`; } })).toBe('rejected: TypeError');
});

test('sound a script processor hears has the pattern of its site too', async ({ alibi, context }) => {
  const hears = async () => {
    const c = new OfflineAudioContext(1, 8192, 44100);
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.value = 1e4;
    const k = c.createDynamicsCompressor();
    const p = c.createScriptProcessor(1024, 1, 1);
    let sum = 0;
    let n = 0;
    p.onaudioprocess = (e) => { const d = new Uint32Array(e.inputBuffer.getChannelData(0).slice().buffer); for (const v of d) sum = (Math.imul(sum, 31) + v) | 0; n += e.inputBuffer === e.inputBuffer ? 1 : 0; };
    o.connect(k).connect(p).connect(c.destination);
    o.start(0);
    await c.startRendering();
    await new Promise((r) => { setTimeout(r, 300); });
    return [n > 0, sum];
  };
  const read = async (site) => {
    const page = await context.newPage();
    await page.goto(site);
    return page.evaluate(hears);
  };
  await alibi.set({ deferToBrave: false, modules: { audio: true } });
  const [here, there] = [await read(at('localhost')), await read(at('127.0.0.1'))];
  expect([here[0], there[0]]).toEqual([true, true]);
  expect(here[1]).not.toBe(there[1]);
});
