// The packaged extension in an empty profile, as a person gets it: first install, "Allow User
// Scripts", a browser restart, and the upgrade from the last release with settings in it.
//
//   node tools/build.js && node tools/installtest.js <browser.exe> [--from=v2.3.3] [--json=file]
//
// Uses the files in dist/alibi-<version>.zip, never the ones in the project folder. Needs the test
// server (node tools/serve.js 8765) and the old release's tag in git.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';

const [exe] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')));
const { version } = JSON.parse(readFileSync('manifest.json', 'utf8'));
const from = flags.from || 'v2.3.3';
const PAGE = 'http://localhost:8765/test/e2e/page.html';
const dir = mkdtempSync(path.join(os.tmpdir(), 'alibi-install-'));
const results = [];
const check = (what, ok, detail = '') => { results.push({ what, ok: !!ok, detail: String(detail) }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` (${detail})`}`); };

function unzip(file, to) {
  const b = readFileSync(file);
  let at = b.readUInt32LE(b.length - 6); // the central directory: the zip has no comment
  let n = 0;
  while (b.readUInt32LE(at) === 0x02014b50) {
    const [size, name, extra, note, local] = [b.readUInt32LE(at + 20), b.readUInt16LE(at + 28), b.readUInt16LE(at + 30), b.readUInt16LE(at + 32), b.readUInt32LE(at + 42)];
    const rel = b.toString('utf8', at + 46, at + 46 + name);
    const out = path.join(to, rel);
    if (path.relative(to, out).startsWith('..')) throw new Error(`outside the folder: ${rel}`);
    const data = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, inflateRawSync(b.subarray(data, data + size)));
    at += 46 + name + extra + note;
    n++;
  }
  return n;
}

/**
 * Start the browser with the extension in `ext`. Normally installed the way "Load unpacked" does; the
 * browser drops such an install by automation when it closes. `bySwitch` uses --load-extension instead:
 * storage survives a restart then, but the browser calls every start a new install.
 */
async function launch(profile, ext, bySwitch = false) {
  const c = await chromium.launchPersistentContext(profile, {
    executablePath: exe, headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: bySwitch ? [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--disable-features=DisableLoadExtensionCommandLineSwitch,msWindowTabManagerPublic'] : ['--enable-unsafe-extension-debugging', '--disable-features=DisableLoadExtensionCommandLineSwitch,msWindowTabManagerPublic'],
  });
  // these browsers crash on this call without a window (see test/e2e/fixtures.js)
  await c.addInitScript(() => { if (globalThis.chrome?.system?.display) chrome.system.display.getInfo = async () => []; });
  if (bySwitch) {
    const sw = c.serviceWorkers()[0] || await c.waitForEvent('serviceworker', { timeout: 20000 });
    return { c, id: sw.url().split('/')[2] };
  }
  await manage({ c }, () => new Promise((r) => { chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, r); }));
  const cdp = await c.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: ext });
  return { c, id };
}
const until = async (f, ms = 15000) => { let v; for (const end = Date.now() + ms; Date.now() < end;) { v = await f().catch(() => null); if (v) return v; await new Promise((r) => { setTimeout(r, 200); }); } return v; };
async function manage({ c, id }, f, arg) {
  const p = await c.newPage();
  await p.goto('chrome://extensions/');
  try { return await p.evaluate(f, { id, ...arg }); } finally { await p.close(); }
}
const allow = (b) => manage(b, (a) => new Promise((r) => { chrome.developerPrivate.updateExtensionConfiguration({ extensionId: a.id, userScriptsAccess: true }, r); }));
const errorsOf = (b) => manage(b, (a) => new Promise((r) => { chrome.developerPrivate.getExtensionInfo(a.id, (i) => r([...i.manifestErrors, ...i.runtimeErrors].map((e) => e.message))); }));
async function ask(b, f, arg) {
  const p = await b.c.newPage();
  await p.goto(`chrome-extension://${b.id}/backup.html`);
  try { return await p.evaluate(f, arg); } finally { await p.close(); }
}
const state = (b) => ask(b, async () => (await chrome.runtime.sendMessage({ type: 'getState' })).result);
const stored = (b) => ask(b, async () => (await chrome.storage.local.get('settings')).settings);
async function popupTitle(b) {
  const tab = await ask(b, async (u) => (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(u))?.id, PAGE);
  const p = await b.c.newPage();
  await p.addInitScript((id) => { const { query } = chrome.tabs; chrome.tabs.query = async (q) => (q && q.active && id ? [await chrome.tabs.get(id)] : query.call(chrome.tabs, q)); }, tab);
  await p.goto(`chrome-extension://${b.id}/popup.html`);
  await until(async () => !/^…$|Starting|Checking/.test(await p.textContent('#hero-title')));
  const r = await p.evaluate(() => ({ title: document.querySelector('#hero-title').textContent, green: document.querySelector('#hero').classList.contains('ok'), version: document.querySelector('#version').textContent }));
  await p.close();
  return r;
}
const cores = async (page) => page.evaluate(() => navigator.hardwareConcurrency);
const zone = async (page) => page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

let b;
try {
  // ---------------- first install ----------------
  const ext = path.join(dir, 'new');
  console.log(`== first install of dist/alibi-${version}.zip: ${unzip(`dist/alibi-${version}.zip`, ext)} files`);
  b = await launch(path.join(dir, 'p1'), ext);
  check('the setup page opens by itself', await until(async () => b.c.pages().some((p) => p.url().endsWith('/welcome.html'))));
  let page = await b.c.newPage();
  await page.goto(PAGE);
  let t = await popupTitle(b);
  check('without "Allow User Scripts" the popup says "Not protected"', t.title === 'Not protected' && !t.green, t.title);
  await allow(b);
  await until(async () => { await ask(b, () => chrome.runtime.sendMessage({ type: 'sync' })); return (await state(b)).status.mode === 'userScripts'; });
  await ask(b, () => chrome.runtime.sendMessage({ type: 'saveSettings', patch: { persona: { timezone: 'Asia/Tokyo' } } }));
  await page.reload();
  check('with it, the page sees the made-up timezone', await zone(page) === 'Asia/Tokyo', await zone(page));
  t = await popupTitle(b);
  check('and the popup says "Disguised" (no VPN here)', t.title === 'Disguised' && !t.green && t.version === `v${version}`, `${t.title}, ${t.version}`);
  const seed = (await stored(b)).masterSeed;
  check('an identity of its own', /^[0-9a-f]{32}$/.test(seed));
  check('no permission to see cookies at install', !(await ask(b, () => chrome.permissions.contains({ permissions: ['cookies'] }))));
  check('no errors at the extension', !(await errorsOf(b)).length, (await errorsOf(b)).join(' | '));
  await b.c.close();
  // ---------------- browser restart ----------------
  // By --load-extension every start is a new install: the browser has forgotten the page scripts, and Alibi
  // registers them again within seconds. The saved status is still the old one, so look for the scripts themselves.
  // (An installed extension keeps them over a restart; this can't show that.)
  const registered = () => ask(b, async () => !!(await chrome.userScripts.getScripts()).length && (await chrome.scripting.getRegisteredContentScripts({ ids: ['alibi-bridge', 'alibi-core'] })).length === 2);
  const ready = async () => {
    const ok = await until(async () => { await ask(b, () => chrome.runtime.sendMessage({ type: 'sync' })); return (await state(b)).status.mode === 'userScripts' && registered(); });
    if (!ok) throw new Error('the page scripts were never registered');
  };
  b = await launch(path.join(dir, 'p4'), ext, true);
  await allow(b);
  await ready();
  await ask(b, () => chrome.runtime.sendMessage({ type: 'saveSettings', patch: { persona: { timezone: 'Asia/Tokyo' } } }));
  const first = await stored(b);
  await b.c.close();
  b = await launch(path.join(dir, 'p4'), ext, true);
  await ready();
  page = await b.c.newPage();
  await page.goto(PAGE);
  check('after a browser restart: same identity and settings', JSON.stringify(await stored(b)) === JSON.stringify(first));
  check('after a browser restart: pages are protected without doing anything', await zone(page) === 'Asia/Tokyo', await zone(page));
  await b.c.close();
  // a second install is somebody else
  b = await launch(path.join(dir, 'p2'), ext);
  const other = await until(async () => (await stored(b)).masterSeed);
  check('another installation gets another identity', other && other !== seed);
  await b.c.close();

  // ---------------- upgrade ----------------
  console.log(`== upgrade from ${from}`);
  const up = path.join(dir, 'up');
  mkdirSync(up);
  writeFileSync(path.join(dir, 'old.tar'), execFileSync('git', ['archive', from], { maxBuffer: 1 << 28 }));
  execFileSync('tar', ['-xf', '../old.tar'], { cwd: up });
  mkdirSync(path.join(up, 'data'), { recursive: true });
  for (const f of ['geoip.bin', 'geoip-meta.json']) if (existsSync(`data/${f}`)) copyFileSync(`data/${f}`, path.join(up, 'data', f)); // not in git
  b = await launch(path.join(dir, 'p3'), up);
  await allow(b);
  await until(async () => { await ask(b, () => chrome.runtime.sendMessage({ type: 'sync' })); return (await state(b)).status.mode === 'userScripts'; });
  await ask(b, () => { const off = (...k) => Object.fromEntries(k.map((x) => [x, false])); return chrome.runtime.sendMessage({ type: 'saveSettings', patch: { persona: { timezone: 'Asia/Tokyo' }, excludedSites: ['example.org', 'shop.co.uk', '10.0.0.5', '192.168.1.1', 'xn--mnchen-3ya.de'], siteRules: { 'example.com': { canvas: false }, 'bank.example': off('canvas', 'webgl', 'audio', 'rects', 'screen', 'navigator', 'workers', 'sharedWorkers', 'serviceWorkers'), 'maps.example': off('webgl', 'canvas', 'workers', 'sharedWorkers', 'serviceWorkers'), 'app.example': off('serviceWorkers', 'sharedWorkers', 'workers'), 'hand.example': off('workers') }, vpn: { checkMinutes: 15 }, connection: { onDrop: 'alert' }, tracking: { badge: false } } }); });
  const old = await stored(b);
  check('the old version runs and has settings', (await ask(b, () => chrome.runtime.getManifest().version)) === from.slice(1) && old.excludedSites.length === 5, `${old.excludedSites.length} sites turned off`);
  page = await b.c.newPage();
  await page.goto(PAGE);
  const typed = await b.c.newPage();
  await typed.goto(PAGE);
  await typed.evaluate(() => { document.body.innerHTML = '<textarea></textarea>'; });
  await typed.locator('textarea').fill('typed just now');
  // the new version's files in place of the old ones, then the browser swaps them while it runs
  for (const f of execFileSync('tar', ['-tf', '../old.tar'], { cwd: up }).toString().split(/\r?\n/).filter((x) => x && !x.endsWith('/'))) rmSync(path.join(up, f), { force: true });
  unzip(`dist/alibi-${version}.zip`, up);
  await manage(b, (a) => new Promise((r) => { chrome.developerPrivate.reload(a.id, { failQuietly: true }, r); setTimeout(r, 4000); }));
  await until(async () => (await ask(b, () => chrome.runtime.getManifest().version)) === version);
  await until(async () => (await stored(b)).settingsVersion === 7);
  const now = await stored(b);
  check('the new version runs', (await ask(b, () => chrome.runtime.getManifest().version)) === version);
  const keep = ({ excludedSites, siteRules, vpn, connection, tracking, persona }) => JSON.stringify({ excludedSites, siteRules, minutes: vpn.checkMinutes, drop: connection.onDrop, badge: tracking.badge, tz: persona.timezone });
  const flat = (o, at = '') => Object.entries(o ?? {}).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length ? flat(v, `${at}${k}.`) : [[at + k, JSON.stringify(v)]]));
  const [was, is] = [new Map(flat(old)), new Map(flat(now))];
  const changed = [...new Set([...was.keys(), ...is.keys()])].filter((k) => was.get(k) !== is.get(k)).sort();
  const renews = old.settingsVersion < 7; // 2.3.2 renewed three presets
  const expected = renews ? ['settingsVersion', ...['bank', 'maps', 'app'].flatMap((x) => [`siteRules.${x}.example.sharedWorkers`, `siteRules.${x}.example.workers`])].sort() : [];
  check(`every setting is kept (${was.size} of them)${renews ? ', only the three presets are renewed' : ''}`, JSON.stringify(changed) === JSON.stringify(expected), changed.map((k) => `${k}: ${k === 'masterSeed' ? 'changed' : `${was.get(k)} -> ${is.get(k)}`}`).join(', '));
  check('the identity is kept', now.masterSeed && now.masterSeed === old.masterSeed);
  const mode = await until(async () => { await ask(b, () => chrome.runtime.sendMessage({ type: 'sync' })); return (await state(b)).status.mode === 'userScripts' && 'userScripts'; });
  check('"Allow User Scripts" is still on', mode === 'userScripts', mode || (await state(b)).status.mode);
  await page.goto(PAGE);
  // An update takes the page scripts away for a moment. Alibi loads a page from that moment again by itself:
  // nothing here reloads it. How long that took is in the result.
  const opened = Date.now();
  const firstZone = await zone(page).catch(() => 'loading');
  const covered = await until(async () => await zone(page) === 'Asia/Tokyo', 12000);
  check('a page opened right after the update is protected, or Alibi loads it again', covered, firstZone === 'Asia/Tokyo' ? 'from the start' : covered ? `loaded again after ${Date.now() - opened} ms` : `still ${firstZone}`);
  await page.goto(PAGE);
  check('text typed a moment before the update is still there', await typed.locator('textarea').inputValue({ timeout: 2000 }).catch(() => 'gone') === 'typed just now');
  check('pages are protected by the new version', await zone(page) === 'Asia/Tokyo', `${await zone(page)}, ${await cores(page)} threads`);
  t = await popupTitle(b);
  check('the popup says so', t.title === 'Disguised' && !t.green && t.version === `v${version}`, `${t.title}, ${t.version}`);
  check('no errors at the extension after the upgrade', !(await errorsOf(b)).length, (await errorsOf(b)).join(' | '));
} catch (e) {
  check('the test ran to its end', false, e.stack);
} finally {
  if (b) await b.c.close().catch(() => {});
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed} of ${results.length} passed`);
if (flags.json) writeFileSync(flags.json, `${JSON.stringify({ browser: path.basename(exe), version, from, results }, null, 1)}\n`);
process.exit(failed ? 1 : 0);
