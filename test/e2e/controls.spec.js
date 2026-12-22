// Every control of the popup, used the way a person does: click it, see that the setting was saved,
// open the popup again and see that it still says so.
import { test, expect, ORIGIN } from './fixtures.js';

const PAGE = `${ORIGIN}/test/e2e/page.html`;
const get = (o, path) => path.split('.').reduce((x, k) => (x == null ? x : x[k]), o);

/** [preferences tab, control, what to pick, setting, saved value]. null as tab: the first screen. */
const CONTROLS = [
  ['vpn', '#vpn-type [data-v=system]', 'click', 'vpn.type', 'system'],
  ['vpn', '#vpn-type [data-v=extension]', 'click', 'vpn.type', 'extension'],
  ['vpn', '#sync-tz', false, 'vpn.syncTimezone', false],
  ['vpn', '#sync-tz', true, 'vpn.syncTimezone', true],
  ['vpn', '#sync-lang', true, 'vpn.syncLanguage', true],
  ['vpn', '#sync-lang', false, 'vpn.syncLanguage', false],
  ...['block', 'real', 'vpn'].map((v) => ['vpn', '#geo-mode', v, 'vpn.geolocation', v]),
  ...[1, 15, 60, 5].map((v) => ['vpn', '#check-min', `${v}`, 'vpn.checkMinutes', v]),
  ['vpn', '#geo-source', 'offline+', 'vpn.onlineFallback', true],
  ['vpn', '#geo-source', 'ipwhois', 'vpn.provider', 'ipwhois'],
  ['vpn', '#geo-source', 'ipapico', 'vpn.provider', 'ipapico'],
  ['vpn', '#geo-source', 'manual', 'vpn.provider', 'manual'],
  ['vpn', '#manual-country', 'US', 'vpn.manualCountry', 'US'],
  ['vpn', '#zone-choice', 'America/Denver', 'vpn.zoneChoice.US', 'America/Denver'],
  ['vpn', '#geo-source', 'offline', 'vpn.provider', 'offline'],
  ...['blank', 'pattern'].map((v) => ['protection', '#canvas-mode', v, 'canvasMode', v]),
  ...['relay', 'off', 'filter'].map((v) => ['protection', '#webrtc-js', v, 'webrtc.jsMode', v]),
  ...['leave', 'auto'].map((v) => ['protection', '#webrtc-policy', v, 'webrtc.policy', v]),
  ...['ip', 'country'].map((v) => ['safety', '#home-match', v, 'connection.homeMatch', v]),
  ['vpn', '#off-mode [data-v=rest]', 'click', 'connection.auto', true],
  ['vpn', '#off-mode [data-v=browse]', 'click', 'connection.onDrop', 'browse'],
  ['vpn', '#off-mode [data-v=browse]', 'click', 'connection.auto', false],
  ['safety', '#warn-off', true, 'connection.onDrop', 'alert'],
  ['safety', '#warn-off', false, 'connection.onDrop', 'browse'],
  ['vpn', '#off-mode [data-v=block]', 'click', 'connection.onDrop', 'block'],
  [null, '#guard', false, 'connection.onDrop', 'browse'],
  [null, '#guard', true, 'connection.onDrop', 'block'],
  ...['reload', 'all', 'mark'].map((v) => ['safety', '#on-exit', v, 'connection.onExitChange', v]),
  ...['windows', 'macos', 'linux', 'auto'].map((v) => ['persona', '#persona-os', v, 'persona.os', v]),
  ...['low', 'mid', 'high', 'auto'].map((v) => ['persona', '#persona-tier', v, 'persona.tier', v]),
  ...['startup', 'hour', 'day', 'load', 'never'].map((v) => ['persona', '#rotate', v, 'seed.rotate', v]),
  [null, '#enabled', false, 'enabled', false],
  [null, '#enabled', true, 'enabled', true],
];

test('popup: every control saves its setting and still shows it when the popup is opened again', async ({ alibi, context, extensionId }) => {
  test.setTimeout(240_000);
  await alibi.worker.evaluate(() => { globalThis.fetch = ((real) => async (u, o) => (String(u).startsWith('chrome-extension:') ? real(u, o) : new Response('ip=185.94.192.217\nloc=BG\n')))(globalThis.fetch); });
  const page = await context.newPage();
  await page.goto(PAGE);
  const popup = await context.newPage();
  const errors = [];
  popup.on('pageerror', (e) => errors.push(e.message));
  popup.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const open = async (tab) => {
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    // drawn ("…" before that), and Alibi set up: right after it is turned on again that takes a few seconds on a slow computer
    await expect(popup.locator('#hero-title'), `after ${step}`).not.toHaveText(/^(…|Starting)$/, { timeout: 20_000 });
    if (!tab) return;
    await popup.click('#open-prefs');
    await popup.click(`.tabs [data-tab=${tab}]`);
    const closed = popup.locator('.panel.on details:not([open]) > summary:visible');
    while (await closed.count()) await closed.first().click(); // "Advanced"
  };
  const tried = new Set();
  let step = 'opening';
  for (const [tab, control, pick, path, value] of CONTROLS) {
    const what = `${control} -> ${pick}`;
    step = what;
    await open(tab);
    if (pick === 'click') await popup.click(control);
    else if (typeof pick === 'boolean') {
      expect(await popup.isChecked(control), `${what}: was the other way round`).toBe(!pick);
      await popup.click(`${control} + span`);
    } else await popup.selectOption(control, pick);
    await expect.poll(async () => get((await alibi.state()).settings, path), { message: what }).toEqual(value);
    await open(tab);
    if (pick === 'click') await expect(popup.locator(control), what).toHaveClass(/\bon\b/);
    else if (typeof pick === 'boolean') expect(await popup.isChecked(control), what).toBe(pick);
    else await expect(popup.locator(control), what).toHaveValue(pick);
    tried.add(control.split(' ')[0]);
  }
  // free text: kept when it's valid
  await open('persona');
  for (const [field, text, key] of [['#manual-tz', 'Asia/Tokyo', 'timezone'], ['#manual-lang', 'de-DE, de', 'languages']]) {
    await popup.fill(field, text);
    await popup.press(field, 'Tab');
    await expect.poll(async () => (await alibi.state()).settings.persona[key]).toBe(text);
  }
  tried.add('#manual-tz').add('#manual-lang');
  // a new identity is really a new one
  const seed = async () => (await alibi.worker.evaluate(async () => (await chrome.storage.local.get('settings')).settings.masterSeed));
  const before = await seed();
  await open('persona');
  await popup.click('#regen');
  await expect.poll(seed).not.toBe(before);
  tried.add('#regen');
  // the shields, one by one, off or on and back
  await alibi.set({ deferToBrave: false }); // Brave's own are locked otherwise
  await open('protection');
  const count = await popup.locator('[data-module]').count();
  expect(count).toBe(16);
  for (let i = 0; i < count; i++) {
    const shields = async () => Object.values((await alibi.state()).settings.modules).filter(Boolean).length;
    const was = await shields();
    const on = await popup.locator('[data-module]').nth(i).isChecked();
    await popup.locator('.tog').nth(i).click();
    await expect.poll(shields, { message: `shield ${i}` }).toBe(on ? was - 1 : was + 1);
    await open('protection');
    expect(await popup.locator('[data-module]').nth(i).isChecked(), `shield ${i}`).toBe(!on);
    await popup.locator('.tog').nth(i).click();
    await expect.poll(shields).toBe(was);
  }
  // nothing the popup offers was forgotten here
  const all = await popup.evaluate(() => [...document.querySelectorAll('.panel select, .panel input')].filter((e) => e.id).map((e) => `#${e.id}`));
  expect(all.filter((x) => !tried.has(x))).toEqual([]);
  expect(errors).toEqual([]);
});
