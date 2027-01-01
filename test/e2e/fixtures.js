// Loads the repository as an unpacked extension into a fresh Chromium profile and turns on
// "Allow User Scripts" the way a user would (chrome://extensions → Details).
import { test as base, chromium, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { bundle, pageCore, OUT, CORE_OUT } from '../../tools/bundle.js';

export const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// The browser runs background-<version>.bundle.js, made from background.js and lib/, and pages inject.js, made from core/: make both from the sources
// being tested, so the tests always run what would ship.
{
  for (const [name, text] of [[OUT, bundle(EXT).code], [CORE_OUT, pageCore(EXT)]]) {
    const out = path.join(EXT, name);
    if (!existsSync(out) || readFileSync(out, 'utf8') !== text) writeFileSync(out, text);
  }
}
export const ORIGIN = 'http://localhost:8765';

/** `ext`: another folder with the extension, or several, with commas. ALIBI_BROWSER=path/to/brave.exe runs the suite in another Chromium build. '' = temporary profile. */
export async function launch(profile, more = [], without = [], ext = EXT) {
  const exe = process.env.ALIBI_BROWSER;
  const context = await chromium.launchPersistentContext(profile, {
    ...(exe ? { executablePath: exe } : { channel: 'chromium' }),
    headless: !process.env.HEADED,
    ignoreDefaultArgs: without,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch,msWindowTabManagerPublic', // Edge: the second one leaves a dead entry in Windows' Alt-Tab for every tab
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...more],
  });
  // Chromium and Brave crash on this call (exit code 0x80000003) when they run without a window.
  // With one they don't: HEADED=1 runs the real call.
  if (!process.env.HEADED) {
    await context.addInitScript(() => {
      if (globalThis.chrome?.system?.display) chrome.system.display.getInfo = async () => [];
    });
  }
  return context;
}

export const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    const context = await launch('');
    await use(context);
    await context.close();
  },
  worker: async ({ context }, use) => {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    await use(sw);
  },
  extensionId: async ({ worker }, use) => {
    await use(worker.url().split('/')[2]);
  },
  alibi: async ({ context, worker, extensionId }, use) => {
    await enableUserScripts(context, extensionId);
    const api = {
      worker,
      /** Merge a settings patch and rebuild, like the popup does. */
      set: (patch) => worker.evaluate((p) => globalThis.alibi.handle({ type: 'saveSettings', patch: p }), patch),
      state: () => worker.evaluate(() => globalThis.alibi.handle({ type: 'getState' })),
      call: (msg) => worker.evaluate((m) => globalThis.alibi.handle(m), msg),
      session: (key) => worker.evaluate((k) => chrome.storage.session.get(k).then((r) => r[k]), key),
    };
    // wait for the first rebuild in User Scripts mode
    await expect.poll(async () => (await api.call({ type: 'sync' }), (await api.state()).status.mode), { timeout: 15_000 }).toBe('userScripts');
    await use(api);
  },
});

export async function enableUserScripts(context, id) {
  const page = await context.newPage();
  await page.goto(`chrome://extensions/?id=${id}`);
  if (page.url().startsWith('edge:')) { // another page there, so use the call behind the switch
    await page.evaluate((x) => new Promise((done) => { chrome.developerPrivate.updateExtensionConfiguration({ extensionId: x, userScriptsAccess: true }, done); }), id);
    await page.close();
    return;
  }
  // Playwright's CSS engine pierces the page's shadow roots.
  const toggle = page.locator('#allow-user-scripts cr-toggle, #allow-user-scripts #crToggle').first();
  await toggle.waitFor({ timeout: 10_000 });
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await page.close();
}

/**
 * From now on Alibi's lookups see a VPN. Before the settings turn guarding on: the real answer could come late, and
 * then counts as an older one without the VPN, for which sites wait until Alibi has looked again.
 */
export const seesVpn = (worker) => worker.evaluate(() => {
  globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
  globalThis.fetch = async (u, o) => (/cdn-cgi\/trace|ipify/.test(u) ? new Response('ip=185.94.192.217\nloc=BG\n') : globalThis.realFetch(u, o));
});

export { expect };
