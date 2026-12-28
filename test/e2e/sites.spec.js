// Sites with a rule of their own: the presets, and sites Alibi is turned off for.
import { createServer } from 'node:http';
import { test, expect } from './fixtures.js';
import { PRESETS, presetRule } from '../../lib/presets.js';

const ZONE = 'Asia/Tokyo';
const ME = '({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, date: new Date(0).getHours(), cores: navigator.hardwareConcurrency, languages: navigator.languages.join() })';

/** Pages on any host. `asked`: path -> the language header it was asked with. */
async function site() {
  const asked = {};
  const server = createServer((q, r) => {
    const { pathname } = new URL(q.url, 'http://x');
    asked[`${q.headers.host.split(':')[0]}${pathname}`] = q.headers['accept-language'];
    const js = { '/w.js': `postMessage(${ME})`, '/s.js': `onconnect = (e) => e.ports[0].postMessage(${ME})` }[pathname];
    r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html' });
    r.end(js || `<!doctype html><title>site</title><script>
      const me = () => ${ME};
      const first = me();
      onmessage = async (e) => {
        if (e.data.go) { location.href = (e.data.kind === 'blob' ? URL.createObjectURL(new Blob([e.data.go], { type: 'text/html' })) : 'data:text/html,' + encodeURIComponent(e.data.go)); return; }
        if (e.data !== 'who') return;
        await fetch('/data');
        const worker = await new Promise((r) => { new Worker('/w.js').onmessage = (x) => r(x.data); });
        parent.postMessage({ first, now: me(), worker }, '*');
      };
    </script>`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const { port } = server.address();
  return { asked, at: (host, path = '/') => `http://${host}:${port}${path}`, close: () => { server.closeAllConnections(); server.close(); } };
}

/** What a frame of `url` in this page sees. */
const inFrame = (page, url) => page.evaluate((u) => new Promise((r) => {
  const f = document.createElement('iframe');
  addEventListener('message', (e) => { if (e.source === f.contentWindow) r(e.data); });
  f.onload = () => f.contentWindow.postMessage('who', '*');
  f.src = u;
  document.body.append(f);
}), url);

test('no preset shows the real timezone or device in a worker', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: ZONE } });
  const s = await site();
  try {
    for (const id of Object.keys(PRESETS)) {
      await alibi.call({ type: 'setSiteRules', site: 'localhost', rule: presetRule(id) });
      const page = await context.newPage();
      await page.goto(s.at('localhost'));
      const got = await page.evaluate(async () => ({
        page: me(),
        worker: await new Promise((r) => { new Worker('/w.js').onmessage = (e) => r(e.data); }),
        shared: await new Promise((r) => { new SharedWorker('/s.js').port.onmessage = (e) => r(e.data); }),
      }));
      expect(got.page.zone, id).toBe(ZONE);
      expect(got.worker, id).toEqual(got.page);
      expect(got.shared, id).toEqual({ ...got.page, languages: expect.any(String) }); // the test tool sets a language of its own in pages, but not in shared workers
      await page.close();
    }
  } finally { s.close(); }
});

test('a site Alibi is turned off for: off in its own pages, covered inside other sites', async ({ alibi, context }) => {
  const bare = await alibi.worker.evaluate(() => ({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, date: new Date(0).getHours(), languages: navigator.languages.join() }));
  await alibi.set({ deferToBrave: false, persona: { timezone: ZONE, languages: 'ja-JP, ja' }, modules: { intl: true, navigator: true } });
  const s = await site();
  try {
    // what the site sees without any Alibi: Brave has a processor count of its own for each site
    await alibi.set({ enabled: false });
    const without = await context.newPage();
    await without.goto(s.at('localhost'));
    const real = await without.evaluate(() => first);
    expect(real).toMatchObject(bare);
    await without.close();
    await alibi.set({ enabled: true });
    const normal = await context.newPage();
    await normal.goto(s.at('one.localhost'));
    const covered = await normal.evaluate(() => first);
    expect(covered).toMatchObject({ zone: ZONE, date: 9, languages: 'ja-JP,ja' });
    await alibi.call({ type: 'toggleSite', site: 'localhost' });
    await normal.close();
    for (const k of Object.keys(s.asked)) delete s.asked[k];

    // its own page, and whatever is in there
    const own = await context.newPage();
    await own.goto(s.at('localhost'));
    expect(await own.evaluate(() => first)).toEqual(real);
    expect(await inFrame(own, s.at('localhost', '/same'))).toEqual({ first: real, now: real, worker: real });
    expect(await inFrame(own, s.at('127.0.0.1', '/other'))).toEqual({ first: real, now: real, worker: real });
    const made = await own.evaluate(async (me) => {
      const code = `<script>const me = () => ${me}; const first = me(); onmessage = () => parent.postMessage({ first, now: me() }, '*')<\/script>`;
      const ask = (set, wait = 0) => new Promise((r) => {
        const f = document.createElement('iframe');
        addEventListener('message', (e) => { if (e.source === f.contentWindow) r(e.data); });
        f.onload = () => setTimeout(() => f.contentWindow.postMessage('who', '*'), wait);
        set(f);
        document.body.append(f);
      });
      const empty = document.createElement('iframe');
      document.body.append(empty);
      return {
        srcdoc: await ask((f) => { f.srcdoc = code; }),
        blob: await ask((f) => { f.src = URL.createObjectURL(new Blob([code], { type: 'text/html' })); }),
        sandbox: (await ask((f) => { f.sandbox = 'allow-scripts'; f.srcdoc = code; }, 700)).now,
        empty: empty.contentWindow.eval(me),
        // a frame made later in one of those that start with made-up values
        later: await ask((f) => {
          f.src = 'data:text/html,' + encodeURIComponent(`<body><script>onmessage = () => { const f = document.createElement('iframe'); document.body.append(f); setTimeout(() => parent.postMessage(f.contentWindow.eval(${JSON.stringify(me)}), '*'), 700); }<\/script>`);
        }, 1000),
      };
    }, ME);
    expect(made).toEqual({ srcdoc: { first: real, now: real }, blob: { first: real, now: real }, sandbox: real, empty: real, later: real });
    expect(s.asked['localhost/']).not.toMatch(/^ja/);
    for (const k of ['localhost/same', 'localhost/data', '127.0.0.1/other', '127.0.0.1/data']) expect(s.asked[k], k).toBe(s.asked['localhost/']);

    // inside another site
    for (const k of Object.keys(s.asked)) delete s.asked[k];
    const other = await context.newPage();
    await other.goto(s.at('127.0.0.1'));
    const outer = await other.evaluate(() => first);
    expect(outer).toEqual(covered);
    expect(await inFrame(other, s.at('localhost', '/same'))).toEqual({ first: outer, now: outer, worker: outer });
    for (const k of ['127.0.0.1/', 'localhost/same', 'localhost/data', 'localhost/w.js']) expect(s.asked[k], k).toMatch(/^ja/);
    // and it can't get out of it with a page of its own making
    for (const kind of ['data', 'blob']) {
      expect(await other.evaluate(({ url, me, as }) => new Promise((r) => {
        const f = document.createElement('iframe');
        addEventListener('message', (e) => { if (e.source === f.contentWindow && e.data.me) r(e.data.me); });
        f.onload = () => { f.onload = null; f.contentWindow.postMessage({ kind: as, go: `<script>setTimeout(() => parent.postMessage({ me: ${me} }, '*'), 700)<\/script>` }, '*'); };
        f.src = url;
        document.body.append(f);
      }), { url: s.at('localhost', '/leaves'), me: ME, as: kind }), kind).toEqual(outer);
    }
  } finally { s.close(); }
});

test('a site\'s frames in a blob: page of its own: the same site as ever', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: ZONE }, canvasMode: 'pattern' });
  const s = await site();
  const look = async (host) => {
    const page = await context.newPage();
    await page.goto(s.at(host));
    const code = `(() => { const x = new OffscreenCanvas(200, 60).getContext('2d'); x.fillStyle = '#f60'; x.fillRect(0, 0, 200, 60); x.fillStyle = '#069'; x.font = '20px Arial'; x.fillText('Cwm fjordbank', 3, 25); return { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, picture: x.getImageData(0, 0, 200, 60).data.join() }; })()`;
    const own = await page.evaluate(code);
    const [popup] = await Promise.all([context.waitForEvent('page'), page.evaluate((url) => { open(URL.createObjectURL(new Blob([`<!doctype html><iframe src="${url}"></iframe>`], { type: 'text/html' }))); }, s.at(host))]);
    await popup.waitForLoadState();
    const again = popup.waitForEvent('framenavigated', (f) => f.url().endsWith('/again'));
    await popup.evaluate((url) => { document.querySelector('iframe').src = url; }, s.at(host, '/again')); // the page above covers only the first document
    await again;
    const frame = popup.frames().find((f) => f.url().endsWith('/again'));
    await frame.waitForLoadState();
    const inside = await frame.evaluate(code);
    await popup.close();
    await page.close();
    return { own, inside };
  };
  try {
    const [one, two] = [await look('localhost'), await look('127.0.0.1')];
    // Brave's own pattern, underneath, is another one in a blob: page
    if (!/brave/i.test(process.env.ALIBI_BROWSER || '')) expect([one.inside.picture === one.own.picture, two.inside.picture === two.own.picture, one.own.picture === two.own.picture]).toEqual([true, true, false]);
    expect(one.inside.zone).toBe(ZONE);
    await alibi.call({ type: 'toggleSite', site: 'localhost' });
    const off = await look('localhost');
    expect(off.inside.zone).toBe(off.own.zone);
    expect(off.own.zone).not.toBe(ZONE);
    expect(s.asked['localhost/again']).toBe(s.asked['localhost/']); // the headers agree
  } finally { s.close(); }
});

test('a page of a site Alibi is turned off for looks like one in a browser where Alibi is off', async ({ alibi, context }) => {
  const look = async () => {
    const page = await context.newPage();
    const s = `http://localhost:8765/test/e2e/page.html`;
    await page.goto(s);
    const out = await page.evaluate(() => {
      const lines = [];
      const seen = new Set();
      const text = (f) => { try { return Function.prototype.toString.call(f); } catch (e) { return `${e}`; } };
      const walk = (name, o, depth) => {
        if (o === null || !['object', 'function'].includes(typeof o) || seen.has(o)) return;
        seen.add(o);
        for (const k of Reflect.ownKeys(o)) {
          const d = Reflect.getOwnPropertyDescriptor(o, k);
          const id = `${name}.${String(k)}`;
          const fn = (f) => (typeof f === 'function' ? `${text(f)}|${f.name}|${f.length}|${Reflect.ownKeys(f).map(String)}` : typeof f);
          lines.push(`${id} ${d.enumerable}${d.configurable}${d.writable} ${fn(d.value)} ${fn(d.get)} ${fn(d.set)}`);
          if (depth && 'value' in d && (typeof d.value === 'function' || ['prototype', 'Intl', 'Reflect'].includes(k))) walk(id, d.value, depth - 1);
        }
      };
      walk('window', window, 3);
      walk('document', document, 0);
      walk('navigator', navigator, 0);
      let cyclic = '';
      try { Object.setPrototypeOf(Date, Object.create(Date)); } catch (e) { cyclic = `${e}`; }
      let deep = '';
      try { Reflect.construct(Intl.DateTimeFormat, [], Object.defineProperty(function () {}, 'prototype', { get() { deep = new Error().stack; return null; } })); } catch { /* fine */ }
      return { lines, cyclic, deep: deep.replace(/:\d+:\d+/g, ''), date: new Date(0).toString() };
    });
    await page.close();
    return out;
  };
  await alibi.set({ deferToBrave: false, persona: { timezone: ZONE } });
  const covered = await look();
  await alibi.call({ type: 'toggleSite', site: 'localhost' });
  const turnedOff = await look();
  await alibi.set({ enabled: false });
  const without = await look();
  expect(without.lines.length).toBeGreaterThan(5000);
  expect(covered.date).not.toBe(without.date); // the comparison sees something
  expect(turnedOff).toEqual(without);
});

test('one language everywhere, also where the browser says its own: Bank, and Processor, RAM turned off', async ({ alibi, context, extensionId }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: ZONE, languages: 'ja-JP, ja' }, modules: { intl: true, navigator: true } });
  const s = await site();
  const look = () => {
    const say = '[navigator.language, Intl.DateTimeFormat().resolvedOptions().locale, new Intl.NumberFormat().resolvedOptions().locale, new Date(0).toLocaleDateString() === new Date(0).toLocaleDateString(navigator.language)].join()';
    const frame = document.body.appendChild(document.createElement('iframe')).contentWindow;
    return new Promise((r) => { new Worker(URL.createObjectURL(new Blob([`postMessage(${say})`]))).onmessage = (e) => r([eval(say), frame.eval(say), e.data]); });
  };
  const all = async (lang) => {
    const page = await context.newPage();
    await page.goto(s.at('localhost'));
    const want = [lang, lang, lang, true].join();
    expect(await page.evaluate(look)).toEqual([want, want, want]);
    expect(s.asked['localhost/'].split(',')[0]).toBe(lang);
    await page.close();
    // what the popup's site check compares with
    const own = await context.newPage();
    await own.goto(`chrome-extension://${extensionId}/backup.html`);
    expect((await own.evaluate(async () => (await import('/lib/audit.js')).effectiveAcceptLanguage('localhost'))).split(',')[0]).toBe(lang);
    await own.close();
  };
  try {
    const plain = await context.newPage();
    await plain.goto(`chrome-extension://${extensionId}/backup.html`);
    const real = await plain.evaluate(() => navigator.language);
    await all('ja-JP');
    await alibi.call({ type: 'setSiteRules', site: 'localhost', rule: presetRule('bank') });
    await all(real);
    await alibi.call({ type: 'clearSiteRules', site: 'localhost' });
    await alibi.set({ modules: { navigator: false } });
    await all(real);
  } finally { s.close(); }
});

test('many frames of other sites don\'t slow the page down, and one that comes back to the site is covered', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: ZONE } });
  const s = await site();
  try {
    const page = await context.newPage();
    await page.goto(s.at('localhost'));
    const { share, zones } = await page.evaluate(async (other) => {
      const frames = await Promise.all(Array.from({ length: 20 }, () => new Promise((r) => { const f = document.createElement('iframe'); f.onload = () => r(f); f.src = other; document.body.append(f); })));
      const time = (fn) => { const t = performance.now(); fn(); return performance.now() - t; };
      const box = document.body.appendChild(document.createElement('div'));
      // measured against looking into each of them, on this computer right now
      const looking = time(() => { for (let i = 0; i < 1000; i++) for (let k = 0; k < 20; k++) try { window[k].Function; } catch { /* another site's */ } });
      const adding = time(() => { for (let i = 0; i < 1000; i++) box.appendChild(document.createElement('i')); });
      const zone = (w) => w.Intl.DateTimeFormat().resolvedOptions().timeZone;
      const out = [];
      await new Promise((r) => { frames[3].onload = r; frames[3].src = 'about:blank'; });
      box.append('x');
      out.push(zone(window[3]));
      frames[5].remove();
      document.body.append(document.createElement('iframe')); // the last one now
      out.push(zone(window[19]));
      return { share: adding / looking, zones: out };
    }, s.at('127.0.0.1'));
    expect(zones).toEqual([ZONE, ZONE]);
    expect(share).toBeLessThan(0.4);
  } finally { s.close(); }
});

test('a shared worker\'s requests name the language its scripts do', async ({ alibi, context }) => {
  await alibi.set({ deferToBrave: false, persona: { timezone: ZONE, languages: 'ja-JP, ja' }, modules: { intl: true, navigator: true } });
  const asked = {};
  const server = createServer((q, r) => {
    asked[q.url] = q.headers['accept-language'];
    const js = q.url === '/s.js';
    r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html' });
    r.end(js ? 'onconnect = async (e) => { await fetch("/from-shared"); e.ports[0].postMessage(navigator.language); }' : '<title>shared</title>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const look = async () => {
    const page = await context.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    const said = await page.evaluate(() => new Promise((r) => { new SharedWorker('/s.js').port.onmessage = (e) => r(e.data); }));
    await page.close();
    return { said, asked: asked['/from-shared'].split(',')[0] };
  };
  try {
    expect(await look()).toEqual({ said: 'ja-JP', asked: 'ja-JP' });
    await alibi.call({ type: 'setSiteRules', site: 'localhost', rule: { navigator: false, intl: false } });
    const ruled = await look();
    expect(ruled.asked, 'shield off').toBe(ruled.said);
    await alibi.call({ type: 'setSiteRules', site: 'localhost', rule: {} });
    await alibi.call({ type: 'toggleSite', site: 'localhost' });
    const off = await look();
    expect(off.asked, 'site off').toBe(off.said);
  } finally { server.closeAllConnections(); server.close(); }
});
