// The moment after an update: the browser has thrown away the scripts Alibi registered, and the background has yet to
// register them again. gap.js, the one file the manifest names, stops a page that begins then.
import http from 'node:http';
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect, launch, EXT } from './fixtures.js';

const TOKYO = { deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } };
/**
 * As the browser does it: every registered script gone, and the background not ready. The browser does that before the new
 * version runs, so never in the middle of a rebuild: that one would think the scripts are still there.
 */
const takeAway = (worker) => worker.evaluate(async () => {
  await Promise.race([globalThis.alibi.rebuild('test').catch(() => {}), new Promise((r) => { setTimeout(r, 3000); })]); // some tests break it on purpose
  await Promise.all([chrome.scripting.unregisterContentScripts(), chrome.userScripts.unregister()]);
});
/** A site that writes down every request, and what the first script of each page saw. */
async function site() {
  const got = [];
  const server = http.createServer((q, r) => {
    if (q.url !== '/favicon.ico') got.push(`${q.method} ${q.url}`);
    r.setHeader('content-type', 'text/html');
    if (q.url === '/form') return r.end('<!doctype html><title>form</title><form method=post action=/pay><button>pay</button></form>');
    if (q.url === '/picture') {
      r.setHeader('content-type', 'image/svg+xml');
      return r.end(`<svg xmlns="http://www.w3.org/2000/svg"><script>{ const x = new XMLHttpRequest(); x.open('GET', '/saw/' + Intl.DateTimeFormat().resolvedOptions().timeZone.replace('/', '-'), false); x.send(); }</script></svg>`);
    }
    if (q.url === '/framed') return r.end('<!doctype html><title>framed</title><iframe></iframe>');
    return r.end(`<!doctype html><title>page</title><script>{ const x = new XMLHttpRequest(); x.open('GET', '/saw/' + Intl.DateTimeFormat().resolvedOptions().timeZone.replace('/', '-'), false); if (location.pathname !== '/x') x.send(); }</script><p>text`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  return { got, saw: () => got.filter((x) => x.includes('/saw/')), at: `http://localhost:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

/** What pages saw that isn't made up. A page is stopped, or, on a busy computer, covered again by the time a test looks. */
const real = (s) => s.saw().filter((x) => x !== 'GET /saw/Asia-Tokyo');

test('update: a page that begins before the scripts are back shows nothing, and is loaded again by itself', async ({ alibi, context }) => {
  await alibi.set(TOKYO);
  const s = await site();
  try {
    const page = await context.newPage();
    await takeAway(alibi.worker);
    page.goto(`${s.at}/a`).catch(() => {});
    await expect.poll(() => s.got).toContain('GET /a');
    await page.waitForTimeout(700);
    expect(real(s)).toEqual([]); // stopped before its first script
    await alibi.call({ type: 'sync' });
    await expect.poll(() => s.saw(), { timeout: 10_000 }).toEqual(['GET /saw/Asia-Tokyo']);
    await expect(page.locator('p')).toHaveText('text');
    await page.waitForTimeout(1500);
    expect(s.got).toEqual(['GET /a', 'GET /a', 'GET /saw/Asia-Tokyo']); // once more, and no further
  } finally { s.close(); }
});

test('update: the scripts don\'t come back: the page is opened again, never over and over', async ({ alibi, context }) => {
  await alibi.set(TOKYO);
  const s = await site();
  try {
    const page = await context.newPage();
    for (const [broken, loads] of [[false, 2], [true, 4]]) {
      if (broken) await alibi.worker.evaluate(() => { chrome.scripting.registerContentScripts = async () => { throw new Error('no'); }; });
      await takeAway(alibi.worker);
      const before = s.got.length;
      page.goto(`${s.at}/a?${broken}`).catch(() => {});
      await expect.poll(() => s.got.slice(before).filter((x) => x.includes('/saw/')).length, { timeout: 20_000 }).toBe(1); // it runs in the end
      await page.waitForTimeout(1500);
      expect(s.got.slice(before).filter((x) => x.startsWith('GET /a')).length).toBeLessThanOrEqual(loads);
    }
  } finally { s.close(); }
});

test('update: a form that was sent is never sent twice', async ({ alibi, context }) => {
  await alibi.set(TOKYO);
  const s = await site();
  try {
    const page = await context.newPage();
    await page.goto(`${s.at}/form`);
    await takeAway(alibi.worker);
    page.locator('button').click().catch(() => {});
    await expect.poll(() => s.got).toContain('POST /pay');
    await alibi.call({ type: 'sync' });
    await expect.poll(() => s.got).toContain('GET /pay');
    await page.waitForTimeout(1500);
    expect(s.got.filter((x) => x === 'POST /pay').length).toBe(1);
  } finally { s.close(); }
});

test('update: a form is never sent twice, also when something goes wrong meanwhile', async ({ alibi, context }) => {
  test.setTimeout(180_000);
  await alibi.set(TOKYO);
  const s = await site();
  const posts = () => s.got.filter((x) => x === 'POST /pay').length;
  const send = async (page) => {
    await page.goto(`${s.at}/form`);
    await takeAway(alibi.worker);
    const [sent, ran] = [posts(), s.saw().length];
    page.locator('button').click().catch(() => {});
    await expect.poll(posts).toBe(sent + 1);
    return async () => {
      await expect.poll(() => s.saw().length, { timeout: 40_000 }).toBeGreaterThan(ran); // the page runs in the end
      await page.waitForTimeout(1000);
      expect(posts()).toBe(sent + 1);
    };
  };
  try {
    const page = await context.newPage();
    for (let i = 0; i < 4; i++) { // the same tab again and again: from the third time on it runs as it is
      const check = await send(page);
      await alibi.call({ type: 'sync' });
      await check();
    }
    await alibi.worker.evaluate(() => {
      globalThis.realRegister = chrome.scripting.registerContentScripts;
      chrome.scripting.registerContentScripts = async () => { throw new Error('no'); };
    });
    await (await send(await context.newPage()))(); // they never come back
    await alibi.worker.evaluate(() => {
      chrome.scripting.registerContentScripts = globalThis.realRegister;
      chrome.scripting.getRegisteredContentScripts = () => new Promise(() => {});
    });
    await (await send(await context.newPage()))(); // the background never answers
  } finally { s.close(); }
});

test('update: a page with a # in its address, and one at the root', async ({ alibi, context }) => {
  await alibi.set(TOKYO);
  const s = await site();
  try {
    for (const path of ['/a?b=1#part', '/#part', '/?#part']) {
      const before = s.saw().length;
      const page = await context.newPage();
      await takeAway(alibi.worker);
      page.goto(s.at + path).catch(() => {});
      await page.waitForTimeout(500);
      expect(s.saw().slice(before).filter((x) => !x.includes('Tokyo'))).toEqual([]);
      await alibi.call({ type: 'sync' });
      await expect.poll(() => s.saw().length).toBe(before + 1);
      expect(s.saw().at(-1)).toContain('Asia-Tokyo');
      expect(page.url()).toBe(s.at + path);
      await page.close();
    }
  } finally { s.close(); }
});

test('update: frames are left alone, and so is a page of another kind', async ({ alibi, context }) => {
  await alibi.set(TOKYO);
  const s = await site();
  try {
    const page = await context.newPage();
    await page.goto(`${s.at}/framed`);
    await takeAway(alibi.worker);
    await page.evaluate(() => { document.querySelector('iframe').src = '/inner'; });
    await expect.poll(() => s.saw().length).toBe(1);
    await alibi.call({ type: 'sync' });
    await page.waitForTimeout(1000);
    expect(s.got.filter((x) => x === 'GET /inner').length).toBe(1);
  } finally { s.close(); }
});

test('update: a picture opened as a page can have scripts too', async ({ alibi, context }) => {
  await alibi.set(TOKYO);
  const s = await site();
  try {
    const page = await context.newPage();
    await takeAway(alibi.worker);
    page.goto(`${s.at}/picture`).catch(() => {});
    await expect.poll(() => s.got).toContain('GET /picture');
    await page.waitForTimeout(700);
    expect(real(s)).toEqual([]);
    await alibi.call({ type: 'sync' });
    await expect.poll(() => s.saw(), { timeout: 10_000 }).toEqual(['GET /saw/Asia-Tokyo']);
  } finally { s.close(); }
});

test('update: a page nobody covered is loaded again, but its form isn\'t sent again', async ({ alibi, context }) => {
  await alibi.set({ ...TOKYO, excludedSites: ['localhost'] });
  const s = await site();
  try {
    const page = await context.newPage();
    await page.goto(`${s.at}/form`);
    await page.locator('button').click();
    await expect.poll(() => s.saw().length).toBe(1);
    expect(s.saw()[0]).not.toContain('Tokyo');
    await alibi.set({ excludedSites: [] });
    await alibi.worker.evaluate(() => globalThis.alibi.catchEarlyPages(true));
    await expect.poll(() => s.saw().at(-1)).toContain('Asia-Tokyo');
    await expect(page.locator('p')).toHaveText('text');
    expect(s.got.filter((x) => x === 'POST /pay').length).toBe(1);
  } finally { s.close(); }
});

for (const [kind, script, part] of [
  ['refuses every reload', "navigation.addEventListener('navigate', (e) => e.preventDefault())", ''],
  ['is a single-page app', "navigation.addEventListener('navigate', (e) => { if (e.canIntercept && !e.hashChange && e.downloadRequest === null) e.intercept({ handler: async () => {} }); })", ''],
  ['is a single-page app at a #', "navigation.addEventListener('navigate', (e) => { if (e.canIntercept && !e.hashChange) e.intercept({ handler: async () => {} }); })", '#/inbox'],
  ['is busy', 'setTimeout(() => { for (const end = Date.now() + 9000; Date.now() < end;); }, 1500)', ''],
]) {
  test(`update: a page nobody covered is loaded again, also when it ${kind}, and no other tab waits for it`, async ({ alibi, context }) => {
    await alibi.set({ ...TOKYO, excludedSites: ['localhost'] });
    const s = await site();
    try {
      const page = await context.newPage();
      await page.goto(`${s.at}/one${part}`);
      await page.evaluate((code) => { (0, eval)(code); window.old = true; }, script);
      const other = await context.newPage();
      await other.goto(`${s.at}/two`);
      expect(s.saw().join()).not.toContain('Tokyo');
      await alibi.set({ excludedSites: [] });
      if (kind === 'is busy') await other.waitForTimeout(1500);
      await alibi.worker.evaluate(() => { globalThis.alibi.catchEarlyPages(true); });
      const zone = (p) => p.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone + !!window.old).catch(() => '');
      await expect.poll(() => zone(other), { timeout: 5000 }).toBe('Asia/Tokyofalse');
      await expect.poll(() => zone(page), { timeout: 15_000 }).toBe('Asia/Tokyofalse');
      await expect.poll(() => page.url()).toBe(`${s.at}/one${part}`);
    } finally { s.close(); }
  });
}

test('update: a page that is reloaded just then is stopped too', async ({ alibi, context }) => {
  await alibi.set(TOKYO);
  const s = await site();
  try {
    const page = await context.newPage();
    await page.goto(`${s.at}/a`);
    await takeAway(alibi.worker);
    page.reload().catch(() => {});
    await expect.poll(() => s.got.filter((x) => x === 'GET /a').length).toBe(2);
    await page.waitForTimeout(700);
    // stopped, or, on a busy computer, covered again by then: never the real one
    expect(real(s)).toEqual([]);
    await alibi.call({ type: 'sync' });
    await expect.poll(() => s.saw(), { timeout: 10_000 }).toEqual(['GET /saw/Asia-Tokyo', 'GET /saw/Asia-Tokyo']);
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  } finally { s.close(); }
});

test('update: the scripts take eight seconds: a page waits for them, and isn\'t let go without', async ({ alibi, context }) => {
  test.setTimeout(60_000);
  await alibi.set(TOKYO);
  const s = await site();
  try {
    const page = await context.newPage();
    await alibi.worker.evaluate(() => {
      const from = Date.now();
      for (const [api, name] of [[chrome.scripting, 'registerContentScripts'], [chrome.userScripts, 'register']]) {
        const real = api[name].bind(api);
        api[name] = async (x) => { if (x[0].id !== 'alibi-ready') await new Promise((r) => { setTimeout(r, Math.max(0, from + 8000 - Date.now())); }); return real(x); };
      }
    });
    await takeAway(alibi.worker);
    alibi.call({ type: 'sync' }).catch(() => {});
    page.goto(`${s.at}/a`).catch(() => {});
    await page.waitForTimeout(6500);
    expect(real(s)).toEqual([]);
    await expect.poll(() => s.saw(), { timeout: 10_000 }).toEqual(['GET /saw/Asia-Tokyo']);
  } finally { s.close(); }
});

test('update: typed text stays, also where the made-up values are like the real ones', async ({ alibi, context }) => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  await alibi.set({ deferToBrave: false, persona: { timezone: zone }, modules: { navigator: false, canvas: false } });
  const s = await site();
  try {
    const page = await context.newPage();
    await page.goto(`${s.at}/a`);
    await page.evaluate(() => { document.body.innerHTML = '<textarea></textarea>'; });
    await page.locator('textarea').fill('typed');
    await alibi.worker.evaluate(() => { // as after an update: the page can't answer any more
      const real = chrome.scripting.executeScript.bind(chrome.scripting);
      chrome.scripting.executeScript = (o) => (/alibi\.ask/.test(String(o.func)) ? Promise.resolve([{ result: null }]) : real(o));
      return globalThis.alibi.catchEarlyPages(true);
    });
    await expect(page.locator('textarea')).toHaveValue('typed');
  } finally { s.close(); }
});

test('Alibi off, or off for a site: gap.js stops nothing', async ({ alibi, context }) => {
  const s = await site();
  try {
    for (const patch of [{ ...TOKYO, enabled: false }, { ...TOKYO, enabled: true, excludedSites: ['localhost'] }]) {
      await alibi.set(patch);
      const before = s.got.length;
      const page = await context.newPage();
      await page.goto(`${s.at}/a`);
      await page.waitForTimeout(600);
      expect(s.got.length - before).toBe(2); // the page and what it says
      expect(s.saw().at(-1)).not.toContain('Tokyo');
      await page.close();
    }
  } finally { s.close(); }
});

test('update: with Alibi off nothing is put in again, and pages don\'t wait for it', async ({ alibi, context }) => {
  await alibi.set({ ...TOKYO, enabled: false });
  const s = await site();
  try {
    const page = await context.newPage();
    await takeAway(alibi.worker);
    page.goto(`${s.at}/a`).catch(() => {});
    await expect.poll(() => s.got).toContain('GET /a');
    await page.waitForTimeout(500);
    await alibi.call({ type: 'sync' }); // as at every start of the background
    await expect(page.locator('p')).toHaveText('text', { timeout: 4000 });
  } finally { s.close(); }
});

test('update: the background goes away with the page\'s question: the page asks again', async ({ alibi, context }) => {
  await alibi.set(TOKYO);
  const s = await site();
  try {
    const page = await context.newPage();
    await takeAway(alibi.worker);
    page.goto(`${s.at}/a`).catch(() => {});
    await expect.poll(() => s.got).toContain('GET /a');
    await page.waitForTimeout(300);
    const cdp = await context.newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await expect.poll(() => s.saw(), { timeout: 12_000 }).toEqual(['GET /saw/Asia-Tokyo']);
  } finally { s.close(); }
});

test('gap.js leaves a page\'s storage alone where the scripts are, with Alibi on, off, or off for the site', async ({ alibi, context }) => {
  const s = await site();
  try {
    for (const patch of [TOKYO, { ...TOKYO, excludedSites: ['localhost'] }, { ...TOKYO, enabled: false }]) {
      await alibi.set(patch);
      const page = await context.newPage();
      await page.goto(`${s.at}/x`);
      await page.evaluate(() => sessionStorage.setItem('2f81c4', 'x'));
      await page.reload();
      expect(await page.evaluate(() => sessionStorage.getItem('2f81c4'))).toBe('x');
      await page.close();
    }
  } finally { s.close(); }
});

test('a new version put in place while the browser was closed answers at once, also with a tab of Alibi\'s open', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'alibi-new-'));
  const [ext, profile] = [path.join(dir, 'ext'), path.join(dir, 'profile')];
  for (const f of ['manifest.json', 'gap.js', 'ready.js', 'inject.js', 'bridge.js', 'tie.js', 'popup.html', 'popup.js', 'popup.css', 'backup.html', 'backup.js', 'welcome.html', 'welcome.js', 'icons', '_locales', 'lib', 'veil', 'data']) cpSync(path.join(EXT, f), path.join(ext, f), { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  const file = manifest.background.service_worker;
  cpSync(path.join(EXT, file), path.join(ext, file));
  let context = await launch(profile, [], [], ext);
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = worker.url().split('/')[2];
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/backup.html`);
    await page.waitForTimeout(1500);
    await context.close();
    manifest.version = '99.0';
    manifest.background.service_worker = 'background-99.0.bundle.js';
    renameSync(path.join(ext, file), path.join(ext, 'background-99.0.bundle.js'));
    writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));
    context = await launch(profile, ['--restore-last-session'], [], ext);
    await new Promise((r) => { setTimeout(r, 3000); });
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    expect(await popup.evaluate(() => Promise.race([
      chrome.runtime.sendMessage({ type: 'getState' }).then((r) => !!r),
      new Promise((r) => { setTimeout(r, 6000, 'no answer'); }),
    ]))).toBe(true);
  } finally {
    await context.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});

test('update: a page that was still loading is loaded again if it lacks something, not with typed text, nor a form\'s answer', async ({ alibi, context }) => {
  await alibi.set(TOKYO);
  let broken = true;
  const got = [];
  const server = http.createServer((q, r) => {
    if (q.url === '/part') {
      if (broken) return q.socket.destroy(); // as the browser does it in that moment
      return r.end('all');
    }
    got.push(`${q.method} ${q.url}`);
    r.setHeader('content-type', 'text/html');
    return r.end(`<!doctype html><title>x</title><input><form method=post action=/pay><button>pay</button></form><p></p>${q.url === '/whole' ? '' : "<script>fetch('/part').then((x) => x.text()).then((x) => { document.querySelector('p').textContent = x; })</script>"}`);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const at = `http://localhost:${server.address().port}`;
    const pages = {};
    await alibi.worker.evaluate(async () => { const { formPages } = await chrome.storage.local.get('formPages'); await chrome.storage.local.set({ formPages: { salt: 'x', list: [], ...formPages, since: 1 } }); });
    const start = Date.now();
    for (const k of ['cut', 'whole', 'typed', 'form']) {
      pages[k] = await context.newPage();
      await pages[k].goto(`${at}/${k}`);
    }
    await pages.typed.locator('input').fill('half a letter');
    await pages.form.locator('button').click();
    await pages.form.waitForURL('**/pay');
    await pages.form.waitForTimeout(500);
    broken = false;
    await alibi.worker.evaluate((at) => { // as if it had started when the first of them began: it looks at the three seconds before that, and since
      Object.defineProperty(performance, 'timeOrigin', { value: at, configurable: true });
      globalThis.alibi.catchEarlyPages(true);
    }, start);
    await expect(pages.cut.locator('p')).toHaveText('all');
    await pages.cut.waitForTimeout(3000);
    expect(got.filter((x) => x !== 'GET /favicon.ico').sort()).toEqual(['GET /cut', 'GET /cut', 'GET /form', 'GET /typed', 'GET /whole', 'POST /pay']);
    expect(await pages.typed.locator('input').inputValue()).toBe('half a letter');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('update: a page nobody covered is loaded again too when its server was slow, or the new version started late', async ({ alibi, context }) => {
  await alibi.set({ ...TOKYO, excludedSites: ['localhost'] });
  const got = [];
  const server = http.createServer((q, r) => {
    if (q.url === '/favicon.ico') return r.end();
    got.push(q.url);
    setTimeout(() => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>x</title><p>x'); }, q.url === '/slow' && got.filter((x) => x === '/slow').length === 1 ? 17_000 : 0);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const [slow, old, late] = [await context.newPage(), await context.newPage(), await context.newPage()];
    const at = `http://localhost:${server.address().port}`;
    await old.goto(`${at}/old`);
    const there = slow.goto(`${at}/slow`);
    await late.waitForTimeout(12_000);
    await late.goto(`${at}/late`); // came five seconds before the slow one, and the start
    await there;
    await alibi.set({ excludedSites: [] });
    await alibi.worker.evaluate(() => {
      Object.defineProperty(performance, 'timeOrigin', { value: Date.now(), configurable: true });
      globalThis.alibi.catchEarlyPages(true);
    });
    const zone = (p) => p.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone).catch(() => '');
    await expect.poll(() => zone(slow), { timeout: 10_000 }).toBe('Asia/Tokyo');
    await expect.poll(() => zone(late), { timeout: 10_000 }).toBe('Asia/Tokyo');
    expect(got.filter((x) => x === '/old').length).toBe(1); // long there before: left alone
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

for (const how of ['F5', 'other links']) {
  test(`update: ${how} on the page that waits doesn't let it run without Alibi`, async ({ alibi, context }) => {
    await alibi.set(TOKYO);
    const s = await site();
    try {
      const page = await context.newPage();
      await takeAway(alibi.worker);
      for (let i = 0; i < 5; i++) {
        if (i && how === 'F5') page.reload().catch(() => {});
        else page.goto(`${s.at}/a${i}`).catch(() => {});
        await page.waitForTimeout(700);
      }
      expect(real(s)).toEqual([]);
      await alibi.call({ type: 'sync' });
      await expect.poll(() => s.saw().at(-1), { timeout: 10_000 }).toBe('GET /saw/Asia-Tokyo');
      await page.waitForTimeout(1500);
      expect(real(s)).toEqual([]);
      await expect(page.locator('p')).toHaveText('text');
    } finally { s.close(); }
  });
}
