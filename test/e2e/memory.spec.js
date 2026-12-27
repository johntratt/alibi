// A frame a page removed has to go from memory, as it does without Alibi. Pages with advertising, editors
// and widgets make and remove frames all day.
import { test, expect, ORIGIN, seesVpn } from './fixtures.js';

/** Documents the browser still keeps for this page, after it cleaned up. */
async function documents(cdp) {
  for (let i = 0; i < 4; i++) {
    await cdp.send('HeapProfiler.collectGarbage');
    await new Promise((r) => { setTimeout(r, 100); });
  }
  return (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'Documents').value;
}

test('frames that are gone leave nothing in memory, and those that are there still follow the VPN', async ({ alibi, context }) => {
  await seesVpn(alibi.worker);
  await alibi.set({ deferToBrave: false, vpn: { type: 'system', provider: 'offline' } });
  await alibi.call({ type: 'refreshGeo' });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/test/e2e/page.html`);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const kept = await page.evaluate(async () => {
    const add = (src) => new Promise((r) => {
      const f = document.createElement('iframe');
      if (src) { f.src = src; f.onload = () => r(f); }
      document.body.append(f);
      if (!src) r(f);
    });
    window.stay = [await add(''), await add('page.html?stay')];
    const gone = await add('');
    window.taken = gone.contentWindow.Date; // the page may keep something of a frame
    gone.remove();
    return window.stay.map((f) => f.contentWindow.Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
  expect(kept).toEqual(['Europe/Sofia', 'Europe/Sofia']);
  const kinds = {
    empty: '',
    'of this site': 'page.html?frame',
    // only a guard: the page never could hold on to these
    'of another site': 'http://127.0.0.1:8765/test/e2e/page.html',
  };
  for (const [kind, src] of Object.entries(kinds)) {
    const before = await documents(cdp);
    await page.evaluate(async (url) => {
      for (let i = 0; i < 30; i++) {
        const f = document.createElement('iframe');
        if (url) f.src = url;
        const loaded = new Promise((r) => { f.onload = r; });
        document.body.append(f);
        const w = f.contentWindow;
        if (url) await loaded;
        else {
          new w.Date(0).getHours();
          w.URL.createObjectURL(new w.Blob(['x'], { type: 'text/javascript' })); // goes with its frame too
        }
        f.remove();
      }
    }, src);
    expect(await documents(cdp) - before, kind).toBeLessThan(6);
  }
  // cleaned up around them, the others work as before
  await alibi.worker.evaluate(() => {
    globalThis.fetch = async (u, o) => (/cdn-cgi\/trace|ipify/.test(u) ? new Response('ip=45.83.223.10\nloc=SE\n') : globalThis.realFetch(u, o));
  });
  await alibi.call({ type: 'refreshGeo' });
  const zones = () => page.evaluate(() => {
    const [empty, site] = window.stay.map((f) => f.contentWindow);
    const text = window.taken.toString();
    return [window, empty, site, { Date: window.taken }].map((w) => new w.Date(0).getHours()).concat(text === 'function Date() { [native code] }');
  });
  await expect.poll(zones).toEqual([1, 1, 1, 1, true]); // Stockholm; in Sofia it was 2
});
