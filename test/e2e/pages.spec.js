// The stand-alone test pages, run on every system CI has, and (on request) the CreepJS website.
import { writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { test as ext, expect, ORIGIN } from './fixtures.js';

const test = ext.extend({
  // a plain browser: these pages load inject.js themselves
  // eslint-disable-next-line no-empty-pattern
  plain: async ({}, use) => {
    const exe = process.env.ALIBI_BROWSER;
    const browser = await chromium.launch(exe ? { executablePath: exe, args: ['--disable-features=msWindowTabManagerPublic'] } : { channel: 'chromium' });
    await use(await browser.newPage());
    await browser.close();
  },
});

for (const zone of ['', '?tz=America/New_York']) {
  test(`harness: no lies, page and workers agree ${zone}`, async ({ plain }, info) => {
    await plain.goto(`${ORIGIN}/test/harness.html${zone}`);
    test.skip(await plain.evaluate(() => 'brave' in navigator), 'Brave adds its own noise to canvas and audio, which this page counts as lies');
    await plain.waitForFunction(() => window.__RESULTS__, null, { timeout: 45_000 });
    const results = await plain.evaluate(() => window.__RESULTS__);
    info.annotations.push({ type: 'harness', description: `${results.filter((r) => r.pass).length}/${results.length}` });
    expect(results.filter((r) => !r.pass)).toEqual([]);
    expect(results.length).toBeGreaterThan(75);
  });
}

test('site check on its own page: nothing is a mismatch', async ({ plain }, info) => {
  await plain.goto(`${ORIGIN}/test/audit.html`);
  await plain.waitForFunction(() => window.__AUDIT__, null, { timeout: 30_000 });
  const { rows, score } = await plain.evaluate(() => ({ rows: window.__AUDIT__.rows, score: window.__AUDIT__.score }));
  info.annotations.push({ type: 'audit', description: `${score}/100` });
  expect(rows.filter((r) => r.status === 'bad')).toEqual([]);
  // fonts added to the computer running this are the only thing that may be amber
  expect(rows.filter((r) => r.status === 'warn' && r.id !== 'layout-fonts')).toEqual([]);
});

for (const name of ['shared', 'sw']) {
  test(`test page ${name}.html`, async ({ plain }) => {
    await plain.goto(`${ORIGIN}/test/${name}.html`);
    await expect(plain.locator('#out')).toContainText('PASS');
  });
}

test('CreepJS website, default settings', async ({ alibi, context }, info) => {
  test.skip(!process.env.CREEPJS, 'set CREEPJS=1: needs the network and a visible browser (HEADED=1)');
  test.setTimeout(120_000);
  const state = await alibi.set({ deferToBrave: false }).then(() => alibi.state());
  const page = await context.newPage();
  await page.goto('https://abrahamjuliot.github.io/creepjs/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.Fingerprint && window.Fingerprint.headless && window.Fingerprint.lies, null, { timeout: 60_000 });
  const r = await page.evaluate(() => {
    const fp = window.Fingerprint;
    const audio = fp.offlineAudioContext || {};
    return { stealth: fp.headless.stealth, lies: fp.lies.data || {}, worker: fp.workerScope && fp.workerScope.webglRenderer, sum: audio.sampleSum, audioLied: audio.lied, noise: audio.noise, trap: audio.binsSample && audio.binsSample.length };
  });
  console.log(JSON.stringify(r));
  if (process.env.CREEPJS_OUT) writeFileSync(process.env.CREEPJS_OUT, JSON.stringify(r));
  const hits = Object.values(r.stealth).filter(Boolean).length;
  const lies = Object.keys(r.lies);
  info.annotations.push({ type: 'creepjs', description: `${lies.length ? `lies: ${lies.join(', ')}` : 'no lies'}, ${Math.round((hits / Object.keys(r.stealth).length) * 100)}% stealth` });
  expect(lies).toEqual([]);
  expect(hits).toBe(0);
  if (state.persona.gpu) expect(r.worker).toBe(state.persona.gpu.renderer);
});
