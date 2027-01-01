/**
 * Retake the popup screenshots and everything built from them, so they always match the current
 * popup. The real extension runs on a real page; the VPN exit, the home connection and the computer
 * are made up (documentation addresses), so nothing of yours is in the pictures.
 *   docs/popup-*.jpg            the popup: protected, site check, tracking, identity, VPN dropped
 *   docs/social-preview.png     the GitHub banner
 *   store/images/               the Chrome Web Store images, when store/images.html is there
 * Usage: node tools/store-images.js   (ALIBI_BROWSER=path/to/chrome.exe to pick the browser)
 */
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, enableUserScripts } from '../test/e2e/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'store', 'images');

// The store's required sizes.
export const SHOTS = [
  { shot: '1', file: 'screenshot-1.png', width: 1280, height: 800 },
  { shot: '2', file: 'screenshot-2.png', width: 1280, height: 800 },
  { shot: '3', file: 'screenshot-3.png', width: 1280, height: 800 },
  { shot: '4', file: 'screenshot-4.png', width: 1280, height: 800 },
  { shot: '5', file: 'screenshot-5.png', width: 1280, height: 800 },
  { shot: 'promo-small', file: 'promo-small.png', width: 440, height: 280 },
  { shot: 'promo-marquee', file: 'promo-marquee.png', width: 1400, height: 560 },
];

const EXIT = { ip: '203.0.113.42', loc: 'NL' };
const HOME = { ip: '198.51.100.9', loc: 'DE' };
const COMPUTER = {
  os: 'windows', timezone: 'Europe/Berlin', languages: ['en-US', 'en'], hardwareConcurrency: 16, deviceMemory: 16,
  gpu: { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)' },
};
// a site that reads what fingerprinting scripts read
const SITE = `<!DOCTYPE html><html lang="en"><title>Example</title><p>Example</p><script>
  const c = document.createElement('canvas'); const x = c.getContext('2d'); x.fillText('example', 5, 20); for (let i = 0; i < 3; i++) c.toDataURL();
  const g = document.createElement('canvas').getContext('webgl');
  if (g) { const e = g.getExtension('WEBGL_debug_renderer_info'); for (let i = 0; i < 12; i++) g.getParameter([3379, 34076, 34024, 34921, 36347, 36348, 36349, 34930, 35660, 35661, 7936, 7937][i]); if (e) { g.getParameter(e.UNMASKED_RENDERER_WEBGL); g.getParameter(e.UNMASKED_VENDOR_WEBGL); } }
  const a = new OfflineAudioContext(1, 5000, 44100); const o = a.createOscillator(); o.connect(a.destination); o.start(); a.startRendering();
  for (const k of ['userAgent', 'platform', 'language', 'languages', 'hardwareConcurrency', 'deviceMemory', 'plugins', 'vendor', 'webdriver', 'maxTouchPoints', 'doNotTrack', 'cookieEnabled']) navigator[k];
</script>`;

async function popups() {
  const context = await launch('');
  try {
    const [worker] = context.serviceWorkers().length ? context.serviceWorkers() : [await context.waitForEvent('serviceworker')];
    const id = worker.url().split('/')[2];
    await enableUserScripts(context, id);
    const exit = (e) => worker.evaluate((x) => {
      globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
      globalThis.fetch = async (url, o) => {
        if (String(url).startsWith(chrome.runtime.getURL(''))) return globalThis.realFetch(url, o);
        if (!/cdn-cgi\/trace|ipify/.test(url) || /\[/.test(url)) throw new TypeError('Failed to fetch');
        return new Response(/ipify/.test(url) ? JSON.stringify({ ip: x.ip }) : `ip=${x.ip}\nloc=${x.loc}\n`);
      };
    }, e);
    const call = (m) => worker.evaluate((x) => globalThis.alibi.handle(x), m);
    const until = async (want) => { for (let i = 0; i < 100; i++) { const s = (await call({ type: 'getState' })).status; if (s && want(s)) return; await new Promise((r) => { setTimeout(r, 200); }); } throw new Error(`Alibi did not get there: ${JSON.stringify((await call({ type: 'getState' })).status)}`); };
    await exit(EXIT);
    await worker.evaluate(async (c) => { const { real } = await chrome.storage.local.get('real'); for (const k of ['hardwareConcurrency', 'deviceMemory']) Object.defineProperty(navigator, k, { get: () => c[k] }); /* the background reads these again */ await chrome.storage.local.set({ real: { ...real, ...c } }); }, COMPUTER);
    await call({ type: 'saveSettings', patch: { deferToBrave: false, vpn: { type: 'extension', provider: 'offline', seen: true, known: ['203.0.113.0/24'] }, connection: { onDrop: 'block' } } });
    await call({ type: 'refreshGeo' });
    await until((s) => s.mode === 'userScripts' && s.connection.state === 'vpn' && !s.connection.block);

    await context.route('https://example.com/**', (r) => r.fulfill({ contentType: 'text/html', body: SITE }));
    const site = await context.newPage();
    await site.goto('https://example.com/');
    await site.waitForTimeout(1000);
    const tab = await worker.evaluate(async () => (await chrome.tabs.query({})).find((t) => /example\.com/.test(t.url || '')).id);
    const popup = await context.newPage();
    const cdp = await context.newCDPSession(popup);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 600, deviceScaleFactor: 2, mobile: false });
    // opened as a page, the popup would look at itself. And as for somebody who allowed Alibi in private windows
    await popup.addInitScript((t) => { chrome.extension.isAllowedIncognitoAccess = async () => true; const { query } = chrome.tabs; chrome.tabs.query = async (q) => (q && q.active ? [await chrome.tabs.get(t)] : query.call(chrome.tabs, q)); }, tab);
    const shoot = async (name, height = 600) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height, deviceScaleFactor: 2, mobile: false });
      await popup.mouse.move(0, 0);
      await popup.evaluate(() => document.activeElement?.blur());
      await popup.waitForTimeout(700);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 92 });
      writeFileSync(join(ROOT, 'docs', `popup-${name}.jpg`), Buffer.from(data, 'base64'));
    };
    const show = async (title) => { await popup.goto(`chrome-extension://${id}/popup.html`); await popup.locator('#hero-title', { hasText: title }).waitFor(); };

    await show('Netherlands').catch(() => show('Protected'));
    await shoot('main');
    await popup.locator('#open-prefs').click();
    await popup.locator('[data-tab="persona"]').click();
    await shoot('identity');
    await show('');
    await popup.getByText('What this site sees').first().click();
    await popup.waitForTimeout(500);
    await popup.locator('#audit-run').evaluate((b) => b.click());
    await popup.locator('#audit-list li').nth(8).waitFor({ state: 'attached' });
    await shoot('check');
    await popup.getByText('Tracking', { exact: true }).first().click();
    await popup.waitForTimeout(800);
    await shoot('tracking');

    await exit(HOME);
    await worker.evaluate(() => chrome.storage.local.set({ bare: ['198.51.100.0/24'] })); // seen before the VPN was on
    await call({ type: 'refreshGeo' });
    await until((s) => s.connection.dropped && s.connection.block);
    await show('VPN dropped');
    await shoot('dropped');
  } finally {
    await context.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const exe = process.env.ALIBI_BROWSER;
  const browser = await chromium.launch(exe ? { executablePath: exe, args: ['--disable-features=msWindowTabManagerPublic'] } : { channel: 'chromium' });

  // 1. The popup of the real extension, at double resolution
  await popups();
  console.log('docs/popup-*.jpg  720x1080');

  // 2. The GitHub banner and the store images, built from those
  const banner = await browser.newPage({ deviceScaleFactor: 1.5, viewport: { width: 1280, height: 640 } });
  await banner.goto(pathToFileURL(join(ROOT, 'docs', 'social-preview.html')).href);
  await banner.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  await banner.screenshot({ path: join(ROOT, 'docs', 'social-preview.png') });
  console.log('docs/social-preview.png  1920x960');
  if (!existsSync(join(ROOT, 'store', 'images.html'))) { await browser.close(); process.exit(); }
  mkdirSync(OUT, { recursive: true });
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const src = pathToFileURL(join(ROOT, 'store', 'images.html')).href;
  for (const s of SHOTS) {
    await page.setViewportSize({ width: s.width, height: s.height });
    await page.goto(`${src}?shot=${s.shot}`);
    await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));
    await page.screenshot({ path: join(OUT, s.file) });
    console.log(`store/images/${s.file}  ${s.width}x${s.height}`);
  }
  await browser.close();
}
