// The package itself: what `node tools/build.js` puts in the zip, loaded as a user would. The other
// tests run the repository, which has a handle for them that doesn't ship.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect, ORIGIN, launch, enableUserScripts } from './fixtures.js';
import { bundle, OUT } from '../../tools/bundle.js';
import { pack, unzip, zip } from '../../tools/build.js';

const PAGE = `${ORIGIN}/test/e2e/page.html`;
const write = (dir, files) => {
  for (const { name, data } of files) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), data);
  }
};
const temp = (name) => mkdtempSync(path.join(tmpdir(), name));
const gone = (...dirs) => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };

// ALIBI_ZIP: test this file (the release does, and publishes the same one)
test('the packaged extension starts, protects a page, and has no test handle', async () => {
  const files = unzip(process.env.ALIBI_ZIP ? readFileSync(process.env.ALIBI_ZIP) : zip(await pack()));
  expect(files.map((f) => f.name)).toEqual((await pack()).map((f) => f.name));
  const [ext, profile] = [temp('alibi-zip-'), temp('alibi-')];
  write(ext, files);
  const context = await launch(profile, [], [], ext);
  try {
    const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = sw.url().split('/')[2];
    await enableUserScripts(context, id);
    expect(await sw.evaluate(() => [typeof globalThis.alibi, typeof self.alibi])).toEqual(['undefined', 'undefined']);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    const send = (m) => popup.evaluate((x) => chrome.runtime.sendMessage(x).then((r) => r.result), m);
    await expect.poll(async () => { await send({ type: 'sync' }); return (await send({ type: 'getState' })).status?.mode; }, { timeout: 15_000 }).toBe('userScripts');
    await send({ type: 'saveSettings', patch: { deferToBrave: false, persona: { timezone: 'Asia/Tokyo' } } });
    const page = await context.newPage();
    await page.goto(PAGE);
    expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('Asia/Tokyo');
    expect((await send({ type: 'getState' })).status.errors).toEqual([]);
    // the network table came along and can be read
    expect(await sw.evaluate(async () => (await (await fetch(chrome.runtime.getURL('data/vpn-nets.bin'))).arrayBuffer()).byteLength)).toBeGreaterThan(100_000);
  } finally {
    await context.close();
    gone(ext, profile);
  }
});

test('a newer version put in place while guarding starts blocked, until it has confirmed the VPN itself', async () => {
  test.setTimeout(90_000);
  const [ext, profile] = [temp('alibi-old-'), temp('alibi-')];
  const files = await pack();
  // with the handle, to play the VPN; and the first lookup of the new version gets no answer
  const code = bundle().code;
  const background = (first) => ({ name: OUT, data: Buffer.from(`${first}\n${code}`) });
  const fake = (answer) => `{ const real = globalThis.fetch; globalThis.fetch = async (u, o) => { if (!/cdn-cgi|ipify/.test(u)) return real(u, o); if (/\\[|ipify/.test(u) || !${answer}) throw new TypeError('Failed to fetch'); return new Response('ip=185.94.192.217\\nloc=BG\\n'); }; }`;
  write(ext, [...files, background(fake(true))]);
  const context = await launch(profile, [], [], ext);
  try {
    const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = sw.url().split('/')[2];
    await enableUserScripts(context, id);
    const list = await context.newPage(); // without developer mode the browser turns an unpacked extension off when it loads again
    await list.goto('chrome://extensions/');
    await list.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    const call = (w, m) => w.evaluate((x) => globalThis.alibi.handle(x), m);
    await call(sw, { type: 'saveSettings', patch: { home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } } });
    await call(sw, { type: 'refreshGeo' });
    await expect.poll(async () => (await call(sw, { type: 'getState' })).status.connection).toMatchObject({ state: 'vpn', block: false });
    const page = await context.newPage();
    await page.goto(PAGE);
    const out = []; // requests that still get through, with their time
    await page.exposeFunction('through', (t) => out.push(t));
    await page.evaluate(() => { setInterval(() => { const t = Date.now(); fetch(`/test/e2e/page.html?${Math.random()}`).then(() => window.through(t), () => {}); }, 15); });
    await expect.poll(() => out.length).toBeGreaterThan(3);

    const manifest = JSON.parse(files.find((f) => f.name === 'manifest.json').data);
    write(ext, [{ name: 'manifest.json', data: JSON.stringify({ ...manifest, version: `${manifest.version}.1` }) }, background(fake(false))]);
    const reloadAt = Date.now();
    sw.evaluate(() => { globalThis.alibi.onUpdateAvailable({ version: 'newer' }); }).catch(() => {}); // through Alibi's own updater; its answer may never come
    // a page of the extension opened during the swap is closed by the browser, so wait for the new version
    await expect.poll(() => list.evaluate((x) => chrome.developerPrivate.getExtensionInfo(x).then((i) => [i.state, i.version]), id), { timeout: 15_000, intervals: [50] }).toEqual(['ENABLED', `${manifest.version}.1`]);
    const next = await context.newPage(); // Playwright doesn't see the new background: ask from a page of the extension
    await next.goto(`chrome-extension://${id}/backup.html`);
    const rules = await next.evaluate(async () => [...await chrome.declarativeNetRequest.getDynamicRules(), ...await chrome.declarativeNetRequest.getSessionRules()].map((r) => r.id));
    expect(rules).toContain(3002);
    expect(rules).not.toContain(3003);
    await new Promise((r) => { setTimeout(r, 3000); });
    const late = out.map((t) => t - reloadAt).filter((t) => t > 0);
    console.log(`requests that got out after the reload began, ms: ${late.join(', ') || 'none'}`);
    expect(late.filter((t) => t > 1000)).toEqual([]); // the swap itself is a known gap (THREAT_MODEL.md), nothing after it
    const error = await (await context.newPage()).goto(PAGE).then(() => null, (e) => e.message);
    expect(error).toMatch(/ERR_BLOCKED_BY_CLIENT/);
  } finally {
    await context.close();
    gone(ext, profile);
  }
});
