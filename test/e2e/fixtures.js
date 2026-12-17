// Loads the repository as an unpacked extension into a fresh Chromium profile and turns on
// "Allow User Scripts" the way a user would (chrome://extensions → Details).
import { test as base, chromium, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ORIGIN = 'http://localhost:8765';

export const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    // ALIBI_BROWSER=path/to/brave.exe runs the suite in another Chromium build (temporary profile).
    const exe = process.env.ALIBI_BROWSER;
    const context = await chromium.launchPersistentContext('', {
      ...(exe ? { executablePath: exe } : { channel: 'chromium' }),
      headless: !process.env.HEADED,
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
        '--disable-features=DisableLoadExtensionCommandLineSwitch', // Edge
        '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    });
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

async function enableUserScripts(context, id) {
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

export { expect };
