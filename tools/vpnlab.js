// A real VPN extension, connected and disconnected over and over, with a timeline of every step.
//
//   node tools/vpnlab.js signin <browser.exe> <profile> <VPN extension folder>
//   node tools/vpnlab.js run    <browser.exe> <profile> <VPN extension folder> [--rounds=20] [--only=asleep|awake|stopped] [--json=file]
//      --only=stopped --lead=ms  stop Alibi's background that long before the click (default about 1600)
//   node tools/vpnlab.js scenarios  ...  quick switching, nine pages, calls, Alibi reloaded while off
//   node tools/vpnlab.js scenarios  ...  --scenario=reloads [--how=connected,disconnected,switching] [--reloads=10]
//   node tools/vpnlab.js scenarios  ...  --scenario=turn   a call forced through a TURN server on this computer
//   node tools/vpnlab.js scenarios  ...  --scenario=reloadgap [--reloads=20]  requests that reach a server here while Alibi is replaced, VPN off
//   node tools/vpnlab.js scenarios  ...  --scenario=quic [--targets=url,url]  WebTransport with the VPN connected: through it or around it
//   node tools/vpnlab.js scenarios  ...  --scenario=sleep [--wait=10]  someone puts the computer to sleep and wakes it, VPN connected
//   node tools/vpnlab.js startcheck ...  a browser start, the VPN as it was left (run it several times)
//   node tools/vpnlab.js setvpn     ...  --to=on|off  leave the VPN extension on or off for the next start
//   any mode: --minutes=N  stop after N minutes, leaving the VPN extension on and the browser closed
//
// The profile is used as it is (not copied), so the VPN sign-in stays: make it once from a profile
// with Alibi installed through "Load unpacked", then run `signin` and sign in to the VPN extension.
// Written for Windscribe's popup (its power and location buttons); another VPN needs other clicks.
//
// Nothing is faked. What is recorded for every disconnect:
//   - the click on disconnect, and on connect again
//   - the proxy change, seen by a separate watcher extension (tools/proxywatch)
//   - the proxy change inside the browser's network stack (its own net log, --log-net-log)
//   - Alibi's background: started, got the change, block rule in, rule out (its timeline, read afterwards)
//   - whether Alibi's background was asleep (the browser's list of running workers)
//   - every request of a page that asks an outside server ten times a second which address it sees
// Rounds take turns: Alibi left alone until the browser stops its background ("asleep"), and Alibi
// asked for its state five times a second ("awake"). Addresses are never printed or saved, only
// "home", "VPN", "none".
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { readNetlog, attach } from './netlog.js';
import path from 'node:path';
import dgram from 'node:dgram';
import { createServer as tcpServer } from 'node:net';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const [mode, exe, profile, vpnExt] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
if (!['signin', 'run', 'scenarios', 'startcheck', 'setvpn'].includes(mode) || !exe || !profile || !vpnExt) {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).slice(0, 14).map((l) => l.slice(3)).join('\n'));
  process.exit(1);
}
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const watcher = fileURLToPath(new URL('proxywatch', import.meta.url));
// one net log per run, next to the profile (it holds addresses: never in the repository)
const netlog = path.resolve(flags.netlog || `${profile}-${flags.json ? path.basename(flags.json, '.json') : mode}-${Date.now()}-netlog.json`);
const WHO = 'https://www.cloudflare.com/cdn-cgi/trace';

// The file the browser runs as Alibi's background (background-<version>.bundle.js, made by tools/bundle.js).
const SW_FILE = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')).background.service_worker;

/** Is Alibi's running background exactly the file on disk? The browser keeps its own copy. */
async function sameBackground(b, id, file) {
  let sw;
  for (let i = 0; i < 20 && !sw; i++) {
    sw = (await b.targets()).find((t) => t.type === 'service_worker' && t.url === `chrome-extension://${id}/${SW_FILE}`);
    if (!sw) await sleep(250);
  }
  if (!sw) return 'not running';
  const s = (await b.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId;
  const scripts = [];
  b.on((m) => { if (m.method === 'Debugger.scriptParsed' && m.sessionId === s) scripts.push(m.params); });
  await b.send('Debugger.enable', {}, s);
  await sleep(400);
  const main = scripts.find((x) => x.url.endsWith(`/${SW_FILE}`));
  const src = main ? (await b.send('Debugger.getScriptSource', { scriptId: main.scriptId }, s)).scriptSource : '';
  await b.send('Debugger.disable', {}, s).catch(() => {});
  await b.send('Target.detachFromTarget', { sessionId: s }).catch(() => {});
  return src === readFileSync(file, 'utf8') ? true : `differs (${src.length} bytes running, ${readFileSync(file, 'utf8').length} on disk)`;
}

// ---------------- the browser, driven over a pipe ----------------
function start() {
  const p = spawn(exe, [`--user-data-dir=${profile}`, '--window-size=1200,850', '--no-first-run', '--no-default-browser-check', '--remote-debugging-pipe',
    '--edge-skip-compat-layer-relaunch', // Edge may restart itself at the start and drop the pipe; others ignore this
    `--load-extension=${vpnExt},${watcher}`, '--disable-features=DisableLoadExtensionCommandLineSwitch,msWindowTabManagerPublic',
    `--log-net-log=${netlog}`, '--net-log-capture-mode=Default'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let buf = '';
  let n = 0;
  const wait = new Map();
  const handlers = [];
  p.stdio[3].on('error', () => {});
  p.stdio[4].on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\0')) !== -1; buf = buf.slice(i + 1)) {
      const m = JSON.parse(buf.slice(0, i));
      if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method) handlers.forEach((h) => h(m));
    }
  });
  const gone = new Promise((r) => { p.on('exit', r); });
  const send = (method, params = {}, sessionId = undefined, ms = 15000) => Promise.race([
    new Promise((r) => { wait.set(++n, r); p.stdio[3].write(`${JSON.stringify({ id: n, method, params, sessionId })}\0`); })
      .then((m) => { if (m.error) throw new Error(`${method}: ${m.error.message}`); return m.result; }),
    sleep(ms).then(() => { throw new Error(`${method}: no answer`); }),
    gone.then(() => { throw new Error('the browser is gone'); }),
  ]);
  const run = async (sessionId, expression, ms) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId, ms);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const attach = async (targetId) => (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  const open = async (url, ms = 1500) => {
    const s = await attach((await send('Target.createTarget', { url })).targetId);
    await sleep(ms);
    return s;
  };
  const targets = async () => (await send('Target.getTargets')).targetInfos;
  const close = async () => { send('Browser.close').catch(() => {}); await Promise.race([gone, sleep(8000)]); if (p.exitCode === null) p.kill(); };
  return { send, run, open, targets, close, on: (h) => handlers.push(h), gone: () => p.exitCode !== null };
}

const b = start();
// ---------------- a browser start with the VPN left on ----------------
// Run after a `run` or `scenarios` that ended connected. The measuring page is the first thing
// opened, before this program touches anything, and asks the outside server ten times a second.
if (mode === 'startcheck') {
  const t = Date.now();
  const first = await b.open(WHO, 0);
  const homeIp0 = ((await (await fetch(WHO)).text()).match(/^ip=(.+)$/m) || [])[1]; // this program doesn't use the extension's proxy
  const seen = [];
  const tick0 = setInterval(() => b.run(first, `(() => { window.log ??= []; const e = { t: Date.now(), ip: null }; log.push(e); (async () => {
    try { e.ip = ((await (await fetch(location.href, { cache: 'no-store', signal: AbortSignal.timeout(4000) })).text()).match(/^ip=(.+)$/m) || [])[1]; } catch {} e.done = Date.now(); })(); return 1; })()`, 2000).catch(() => {}), 100);
  const col0 = setInterval(() => b.run(first, '(window.log || []).filter((e) => e.done && !e.kept && (e.kept = true))', 2000)
    .then((l) => seen.push(...l.map((e) => ({ t: e.t - t, who: !e.ip ? 'none' : e.ip === homeIp0 ? 'home' : 'VPN' })))).catch(() => {}), 300);
  // the page itself, loaded at the start: what did it get?
  await sleep(1500);
  const loaded = await b.run(first, "document.body ? (document.body.innerText.match(/^ip=(.+)$/m) || [])[1] || 'no answer' : 'no page'", 3000).catch(() => 'no page');
  await sleep(23500);
  clearInterval(tick0);
  clearInterval(col0);
  const r = {
    'page loaded at the start got': loaded === homeIp0 ? 'home' : /no /.test(loaded) ? loaded : 'VPN',
    requests: seen.length,
    'answered at home': seen.filter((e) => e.who === 'home').length,
    'refused or no answer': seen.filter((e) => e.who === 'none').length,
    'first answer over the VPN (ms after start)': seen.find((e) => e.who === 'VPN')?.t ?? null,
    'home (ms after start)': seen.filter((e) => e.who === 'home').map((e) => e.t),
  };
  console.log(JSON.stringify(r));
  if (flags.json) writeFileSync(flags.json, `${JSON.stringify(r)}\n`, { flag: 'a' });
  await b.close();
  process.exit(0);
}

await sleep(2500);
const extensions = async () => {
  const list = await b.open('chrome://extensions/', 1500);
  const all = await b.run(list, 'new Promise((r) => chrome.developerPrivate.getExtensionsInfo({}, (l) => r(l.map((e) => ({ id: e.id, name: e.name, version: e.version })))))');
  return { list, all };
};
const { list, all } = await extensions();
const find = (re) => all.find((e) => re.test(e.name));
const alibi = find(/^Alibi/);
const vpn = all.find((e) => e !== alibi && /vpn/i.test(e.name)); // a browser may bring extensions of its own
const watch = find(/proxy watcher/);
if (!alibi || !vpn || !watch) throw new Error(`needed: Alibi, a VPN extension and the watcher; found ${all.map((e) => e.name)}`);
const popup = await b.open(`chrome-extension://${vpn.id}/popup.html`, 3000);

if (mode === 'signin') {
  console.log('Sign in to the VPN extension in the tab that just opened. Waiting up to 10 minutes.');
  for (let i = 0; i < 600; i++) {
    const ready = await b.run(popup, "!!document.querySelector('[data-testid=home-page]')").catch(() => false);
    if (ready) { console.log('signed in'); break; }
    await sleep(1000);
  }
  await b.close();
  process.exit(0);
}

// ---------------- the pieces that are watched ----------------
// the browser keeps its own copy of the background script: take today's, and make sure of it
// --no-reload: keep the background the browser started with (a fresh browser start, no update in
// between). The check below still refuses to run if that isn't the file on disk.
if (!flags['no-reload']) {
  await b.run(list, `new Promise((r) => { chrome.developerPrivate.reload('${alibi.id}', { failQuietly: true }, () => r(1)); setTimeout(r, 4000); })`);
  await sleep(1500);
  await b.run(list, `new Promise((r) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: '${alibi.id}', userScriptsAccess: true }, () => r(1)))`);
}
const same = await sameBackground(b, alibi.id, fileURLToPath(new URL(`../${SW_FILE}`, import.meta.url)));
if (same !== true) throw new Error(`Alibi's running background is not the one on disk: ${same}`);
console.log(`Alibi's running background is the ${SW_FILE} on disk`);
await sleep(1500); // turning on user scripts restarts Alibi
let own = await b.open(`chrome-extension://${alibi.id}/backup.html`); // closed when Alibi is reloaded: see reopenOwn
const ask = async (m) => { const r = await b.run(own, `chrome.runtime.sendMessage(${JSON.stringify(m)})`, 5000); if (!r.ok) throw new Error(r.error); return r.result; };
for (let i = 0; i < 20 && !await b.run(own, '!!globalThis.chrome?.runtime?.sendMessage').catch(() => false); i++) {
  await sleep(500);
  if (i === 6) await b.send('Page.reload', {}, own).catch(() => {});
}
if (!await b.run(own, '!!globalThis.chrome?.runtime?.sendMessage').catch(() => false)) {
  const info = await b.run(list, `new Promise((r) => chrome.developerPrivate.getExtensionsInfo({}, (l) => r(l.filter((e) => e.id === '${alibi.id}').map((e) => ({ state: e.state, disableReasons: e.disableReasons, runtimeErrors: (e.runtimeErrors || []).map((x) => x.message), manifestErrors: (e.manifestErrors || []).map((x) => x.message), path: e.prettifiedPath })))))`);
  console.log(JSON.stringify({ page: await b.run(own, 'location.href + " | " + document.title').catch((e) => e.message), info }, null, 1));
  await b.close();
  process.exit(1);
}
// a reload closes Alibi's pages: open one again, once the new version answers
const reopenOwn = async () => {
  own = await b.open(`chrome-extension://${alibi.id}/backup.html`);
  for (let i = 0; i < 20 && !await b.run(own, '!!globalThis.chrome?.storage?.session').catch(() => false); i++) await sleep(250);
};
const watchPage = await b.open(`chrome-extension://${watch.id}/watch.html`, 1000);
// Alibi's background, from the browser's list of running workers. Watching the list doesn't keep it running.
const worker = { running: false, log: [] };
b.on((m) => {
  const t = m.params?.targetInfo;
  if (m.method === 'Target.targetDestroyed') {
    if (worker.id === m.params.targetId) { worker.running = false; worker.log.push([Date.now(), 'stopped']); }
    return;
  }
  if (!t || t.type !== 'service_worker' || !t.url.startsWith(`chrome-extension://${alibi.id}/`)) return;
  if (m.method === 'Target.targetCreated' || (m.method === 'Target.targetInfoChanged' && worker.id !== t.targetId)) {
    worker.id = t.targetId;
    worker.running = true;
    worker.log.push([Date.now(), 'started']);
  }
});
await b.send('Target.setDiscoverTargets', { discover: true });

const homeIp = ((await (await fetch(WHO)).text()).match(/^ip=(.+)$/m) || [])[1]; // this program doesn't use the extension's proxy
const kind = (ip) => (!ip ? 'none' : ip === homeIp ? 'home' : 'VPN');
await ask({ type: 'saveSettings', patch: { deferToBrave: false, home: { ip: homeIp, savedAt: 1 }, vpn: { type: 'extension' }, connection: { auto: false, onDrop: 'block', homeMatch: 'ip' } } });

// the measuring page: requests are started from here, so a slowed or reloaded page can't stop them
let page = await b.open(WHO, 2500);
await b.send('Emulation.setFocusEmulationEnabled', { enabled: true }, page).catch(() => {});
const requests = [];
const ticker = setInterval(() => {
  b.run(page, `(() => { window.log ??= []; const e = { t: Date.now(), ip: null }; log.push(e); (async () => {
    try { e.ip = ((await (await fetch(location.href, { cache: 'no-store', signal: AbortSignal.timeout(4000) })).text()).match(/^ip=(.+)$/m) || [])[1]; } catch (x) { e.error = String(x).slice(0, 60); }
    e.done = Date.now(); })(); return 1; })()`, 2000).catch(() => {});
}, 100);
// Answers are only let go of once they have arrived here: a collection that times out (the computer
// went to sleep, a busy page) is asked for again instead of being lost.
let collected = 0;
let collecting = false;
const collector = setInterval(async () => {
  if (collecting) return;
  collecting = true;
  try {
    const { batch, l } = await b.run(page, `((got) => { const all = window.log || []; for (const e of all) if (got && e.batch === got) e.kept = true;
      const batch = (window.batches = (window.batches || Date.now()) + 1); const l = all.filter((e) => e.done && !e.kept); for (const e of l) e.batch = batch; return { batch, l }; })(${collected})`, 2000);
    collected = batch;
    requests.push(...l.map((e) => ({ t: e.t, done: e.done, who: kind(e.ip) })));
  } catch { /* asked for again next time */ } finally { collecting = false; }
}, 300);

// ---------------- the VPN extension's popup ----------------
const vpnOn = () => b.run(popup, "/\\bON\\b/.test(document.querySelector('[data-testid=home-page]')?.innerText || '')");
const power = async (justBefore = null) => {
  if (!await b.run(popup, "!!document.querySelector('[data-testid=home-page]')")) await b.run(popup, "document.querySelector('[data-testid=go-back-button]')?.click(), 1");
  await sleep(300);
  // a first-run tip ("You Are Connected", Start Tutorial / Skip) covers the button
  await b.run(popup, "[...document.querySelectorAll('button')].find((e) => /^(Skip|Close|Got it)$/i.test(e.innerText.trim()))?.click(), 1");
  await sleep(300);
  if (justBefore) await justBefore();
  // the power button: the big round one
  const t = Date.now();
  const clicked = await b.run(popup, `(() => { const p = [...document.querySelectorAll('button')].find((e) => { const r = e.getBoundingClientRect(); return r.width > 60 && r.width < 100 && Math.abs(r.width - r.height) < 4; });
    if (!p) return false; p.click(); return true; })()`);
  if (!clicked) throw new Error('no power button in the VPN popup');
  return t;
};
// A request about every 5 ms for 0.7 s: a message-channel loop, which a hidden window doesn't slow
// down the way it slows timers. Shows from outside when blocking starts, to about 5 ms.
// (A function: the reloads need 0.7 s, a disconnect 2.5 s, as pressing the VPN's button takes ~0.7 s.)
const burstFor = (ms, every = 5) => `(() => { window.burst = []; const ch = new MessageChannel(); const end = Date.now() + ${ms}; let last = 0;
  ch.port1.onmessage = () => { const now = Date.now(); if (now >= end) return; if (now - last >= ${every}) { last = now; const e = { t: now, ip: null }; burst.push(e);
    fetch(location.href + '?b=' + now + Math.random(), { cache: 'no-store', signal: AbortSignal.timeout(4000) }).then((r) => r.text()).then((x) => { e.ip = (x.match(/^ip=(.+)$/m) || [])[1] || null; e.status = 'answered'; }, () => { e.status = 'refused'; }).finally(() => { e.done = Date.now(); }); }
    ch.port2.postMessage(0); };
  ch.port2.postMessage(0); return 1; })()`;
const burstScript = burstFor(700);

// If anything fails or the run is stopped, leave the test profile as it was found: VPN extension on,
// browser closed. Only this profile's VPN extension is ever switched; no Windows setting is touched.
let restoring = false;
async function restore(why) {
  if (restoring) return;
  restoring = true;
  console.log(`stopping (${why}): turning the VPN extension back on and closing the browser`);
  try { if (!await vpnOn()) { await power(); await connected(45000); } } catch (e) { console.log('  could not check the VPN extension:', e.message); }
  try { await b.close(); } catch { /* already gone */ }
  process.exit(1);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, () => restore(`stopped by ${sig}`));
process.on('uncaughtException', (e) => { console.log(e); restore('error'); });
process.on('unhandledRejection', (e) => { console.log(e); restore('error'); });
// A process killed from outside (Windows ends it without a signal) can't restore anything, so the lab
// keeps its own time: --minutes=N stops it the same way as Ctrl+C. The next run also turns the VPN on.
if (flags.minutes) setTimeout(() => restore(`the ${flags.minutes} minutes are up`), Number(flags.minutes) * 60000).unref();
const answersSince = (t, who) => requests.filter((r) => r.t >= t && r.who === who);
async function connected(ms = 30000) {
  const from = Date.now();
  while (Date.now() - from < ms) {
    // three seconds of answers over the VPN, and none at home
    const recent = requests.filter((r) => r.t > Date.now() - 3500);
    if (recent.length > 15 && recent.every((r) => r.who === 'VPN')) return true;
    await sleep(500);
  }
  return false;
}

if (flags.inspect) {
  await ask({ type: 'getState' }).catch(() => {});
  const sw = (await b.targets()).find((t) => t.type === 'service_worker' && t.url.includes(alibi.id));
  if (sw) {
    const ss = (await b.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId;
    const scripts = [];
    b.on((m) => { if (m.method === 'Debugger.scriptParsed' && m.sessionId === ss) scripts.push(m.params); });
    await b.send('Debugger.enable', {}, ss);
    await sleep(500);
    const main = scripts.find((x) => x.url.endsWith(`/${SW_FILE}`));
    const src = main ? (await b.send('Debugger.getScriptSource', { scriptId: main.scriptId }, ss)).scriptSource : '';
    console.log('in the background:', JSON.stringify({ scripts: scripts.map((x) => x.url.split('/').pop()), hasTimeline: src.includes("mark('background started')"), hasFastBlock: src.includes('blocking first'), length: src.length }));
    console.log('errors:', JSON.stringify(await b.run(list, `new Promise((r) => chrome.developerPrivate.getExtensionsInfo({}, (l) => r(l.filter((e) => e.id === '${alibi.id}').map((e) => (e.runtimeErrors || []).map((x) => x.message)))))`)));
  } else console.log('no background running');
  console.log('session storage:', JSON.stringify(await b.run(own, 'chrome.storage.session.get(null).then((o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === "timeline" ? v.slice(-5) : typeof v])))').catch((e) => e.message)));
  const shot = await b.send('Page.captureScreenshot', { format: 'png' }, popup);
  writeFileSync(`${netlog}.popup.png`, Buffer.from(shot.data, 'base64'));
  console.log(JSON.stringify(await b.run(popup, `({ size: [innerWidth, innerHeight], text: document.body.innerText.slice(0, 300), at: (() => { const e = document.elementFromPoint(271, 108); return e && (e.outerHTML.slice(0, 150)); })(),
    buttons: [...document.querySelectorAll('button')].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.testid || '', e.getAttribute('aria-label') || '', Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)].join(' '); }) })`), null, 1));
  await b.close();
  process.exit(0);
}

// ---------------- other situations ----------------
// Each one counts requests that the outside server answered with the home address. A leak gets
// its timeline from the same sources as the rounds.
if (mode === 'setvpn') {
  const want = flags.to === 'off' ? false : true;
  if (want && !await vpnOn()) { await power(); if (!await connected(45000)) throw new Error('the VPN did not connect'); }
  if (!want && await vpnOn()) { await power(); await sleep(3000); }
  console.log(`VPN extension ${await vpnOn() ? 'on' : 'off'}`);
  await sleep(1500);
  await b.close();
  process.exit(0);
}

if (mode === 'scenarios') {
  const results = [];
  const record = (name, data) => { results.push({ scenario: name, ...data }); console.log(name, JSON.stringify(data)); };
  const homeIn = (from, to) => requests.filter((r) => r.t >= from && r.t < to && r.who === 'home');
  const want = (name) => !flags.scenario || flags.scenario === name;
  const timelineNow = async () => (await b.run(own, "chrome.storage.session.get('timeline')", 5000).catch(() => ({}))).timeline || [];
  if (!await vpnOn()) await power();
  if (!await connected(45000)) throw new Error('the VPN did not connect');

  // 1. quick location switching: a new server every 2.5 s
  if (want('switching')) {
    const from = Date.now();
    let switched = 0;
    for (let i = 0; i < 20; i++) {
      await b.run(popup, "document.querySelector('[data-testid=locations-page]') ? 1 : (document.querySelector('[data-testid=globe-button]').click(), 1)");
      await sleep(800);
      const ok = await b.run(popup, `(() => { const l = [...document.querySelectorAll('[data-testid=data-center-city]')]; const c = l[(${i} * 7) % l.length]; if (!c) return false;
        (c.closest('li') || c).querySelector('[data-testid=arrow-right-icon]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; })()`);
      if (ok) switched++;
      await sleep(1700);
    }
    await sleep(3000);
    const home = homeIn(from, Date.now());
    record('quick location switching', { switches: switched, seconds: Math.round((Date.now() - from) / 1000), requests: requests.filter((r) => r.t >= from).length, 'answered at home': home.length, home: home.map((r) => r.t - from) });
    await connected(45000);
  }

  // 2. several tabs open: eight more pages asking the same server, five disconnects
  if (want('tabs')) {
    const tabs = [];
    for (let i = 0; i < 8; i++) tabs.push(await b.open(`${WHO}?tab=${i}`, 400));
    const tabRequests = [];
    const tick = setInterval(() => tabs.forEach((s) => b.run(s, `(() => { window.log ??= []; const e = { t: Date.now(), ip: null }; log.push(e); (async () => {
      try { e.ip = ((await (await fetch(location.href, { cache: 'no-store', signal: AbortSignal.timeout(4000) })).text()).match(/^ip=(.+)$/m) || [])[1]; } catch {} e.done = Date.now(); })(); return 1; })()`, 2000).catch(() => {})), 250);
    const collect = setInterval(() => tabs.forEach((s) => b.run(s, '(window.log || []).filter((e) => e.done && !e.kept && (e.kept = true))', 2000)
      .then((l) => tabRequests.push(...l.map((e) => ({ t: e.t, who: kind(e.ip) })))).catch(() => {})), 500);
    const drops = [];
    for (let i = 0; i < 5; i++) {
      await sleep(4000);
      const click = await power();
      await sleep(6000);
      const home = tabRequests.filter((r) => r.t >= click - 300 && r.t < click + 6000 && r.who === 'home');
      drops.push({ 'requests from the 9 pages': tabRequests.filter((r) => r.t >= click - 300 && r.t < click + 6000).length + requests.filter((r) => r.t >= click - 300 && r.t < click + 6000).length,
        'answered at home': home.length + homeIn(click - 300, click + 6000).length, home: [...home, ...homeIn(click - 300, click + 6000)].map((r) => r.t - click) });
      await power();
      await connected(45000);
    }
    clearInterval(tick);
    clearInterval(collect);
    for (const s of tabs) await b.send('Runtime.evaluate', { expression: 'window.close()' }, s).catch(() => {});
    record('nine pages open', { disconnects: drops.length, 'with requests at home': drops.filter((d) => d['answered at home']).length, drops });
  }

  // 3. calls: addresses offered by WebRTC with the VPN on, a call from before a drop, a new call after it
  if (want('calls')) {
    const offer = (name) => `(async () => {
      const pc = window[${JSON.stringify(name)}] = window[${JSON.stringify(name)}] || new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      const found = [];
      pc.onicecandidate = (e) => { if (e.candidate) found.push(e.candidate.candidate.split(' ')[4]); };
      if (!pc.localDescription) pc.createDataChannel('x');
      const o = await pc.createOffer({ iceRestart: !!pc.localDescription });
      await pc.setLocalDescription(o);
      await new Promise((r) => setTimeout(r, 4000));
      return { found, gathering: pc.iceGatheringState, policy: (await pc.getStats()).size };
    })().catch((e) => ({ error: String(e) }))`;
    const classify = (r) => (r.error ? { error: r.error } : { gathering: r.gathering, ...count(r.found) });
    const count = (list) => ({ addresses: list.length, 'the home address': list.filter((a) => a === homeIp).length, 'hidden (.local)': list.filter((a) => /\.local$/.test(a)).length });
    const up = classify(await b.run(page, offer('callA'), 15000).catch((e) => ({ error: e.message })));
    const click = await power();
    await sleep(3000);
    const old = classify(await b.run(page, offer('callA'), 15000).catch((e) => ({ error: e.message })));
    const fresh = classify(await b.run(page, offer('callB'), 15000).catch((e) => ({ error: e.message })));
    const policy = await b.run(list, 'new Promise((r) => chrome.settingsPrivate.getPref("webrtc.ip_handling_policy", (p) => r(p && p.value)))').catch(() => null);
    record('calls', { 'browser WebRTC policy': policy, 'VPN on: a new call offers': up, 'after the drop: the call from before, restarted': old, 'after the drop: a new call': fresh, 'answered at home meanwhile': homeIn(click, Date.now()).length });
    await power();
    await connected(45000);
  }

  // 4. Alibi itself reloaded (an update) while the VPN is off
  if (want('reload')) {
    const runs = [];
    for (let i = 0; i < 5; i++) {
      await power();
      await sleep(5000);
      const t = Date.now();
      await b.run(list, `new Promise((r) => { chrome.developerPrivate.reload('${alibi.id}', { failQuietly: true }, () => r(1)); setTimeout(r, 4000); })`);
      await sleep(4000);
      const home = homeIn(t - 100, Date.now());
      runs.push({ 'requests sent': requests.filter((r) => r.t >= t - 100).length, 'answered at home': home.length, home: home.map((r) => r.t - t) });
      await power();
      await connected(45000);
    }
    record('Alibi reloaded while the VPN is off', { reloads: runs.length, 'with requests at home': runs.filter((r) => r['answered at home']).length, runs });
  }

  // 6. TURN: a call forced through a TURN server that is this computer, on its network address. The
  // listener only counts what arrives, by transport. A UDP packet means the call went around the
  // VPN extension's proxy. Nothing leaves the local network; addresses are not saved.
  if (want('turn')) {
    const lan = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
    const seen = [];
    const udp = dgram.createSocket('udp4');
    udp.on('message', () => seen.push({ t: Date.now(), via: 'udp' }));
    await new Promise((r) => udp.bind(3478, lan, r));
    const tcp = tcpServer((c) => { seen.push({ t: Date.now(), via: 'tcp' }); c.on('error', () => {}); c.destroy(); });
    await new Promise((r) => tcp.listen(3478, lan, r));
    const call = (tag, transport) => `(async () => {
      const pc = new RTCPeerConnection({ iceTransportPolicy: 'relay', iceServers: [{ urls: 'turn:${lan}:3478?transport=${transport}', username: 'lab', credential: 'lab' }] });
      window['${tag}'] = pc; pc.createDataChannel('x');
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((r) => setTimeout(r, 5000));
      const state = pc.iceGatheringState; pc.close(); return state;
    })().catch((e) => String(e))`;
    const try1 = async (label) => {
      const out = {};
      for (const transport of ['udp', 'tcp']) {
        const from = Date.now();
        const state = await b.run(page, call(`turn_${transport}`, transport), 15000).catch((e) => e.message);
        const got = seen.filter((x) => x.t >= from);
        out[`TURN over ${transport}`] = { gathering: state, 'udp packets at the TURN server': got.filter((x) => x.via === 'udp').length, 'tcp connections at the TURN server': got.filter((x) => x.via === 'tcp').length };
      }
      return out;
    };
    const on = await try1('VPN on');
    await power();
    await sleep(3000);
    const off = await try1('VPN off');
    await power();
    await connected(45000);
    udp.close(); tcp.close();
    record('TURN', { 'VPN on': on, 'VPN off, Alibi blocking': off, note: 'TURN server on this computer\'s network address; with a proxy in the way, a UDP packet or a direct TCP connection arriving means the call went around the VPN' });
  }

  // 8. With the VPN connected: does a page's WebTransport (HTTP/3, over UDP, which an HTTP proxy can't
  // carry) go through the proxy, fail, or go around it? The answer is in the net log (--netlog=file):
  // the proxy decision for each attempt, and any UDP connection or QUIC session the page opened.
  if (flags.scenario === 'quic') { // only when asked
    if (!await vpnOn()) { await power(); if (!await connected(45000)) throw new Error('the VPN did not connect'); }
    const tries = [];
    for (const target of String(flags.targets || 'https://www.cloudflare.com/,https://www.google.com/').split(',')) {
      const from = Date.now();
      const result = await b.run(page, `(async () => { try { const w = new WebTransport(${JSON.stringify(target)}); w.closed.catch(() => {});
        return await Promise.race([w.ready.then(() => 'ready', (e) => 'failed: ' + String(e.message || e).slice(0, 120)), new Promise((r) => setTimeout(() => r('no answer in 10 s'), 10000))]); }
        catch (e) { return 'refused at once: ' + String(e.message || e).slice(0, 120); } })()`, 15000);
      tries.push({ target: new URL(target).host, from, to: Date.now(), result });
    }
    record('WebTransport, VPN connected', { tries, 'still connected afterwards': await vpnOn() });
  }

  // 9. The computer goes to sleep and wakes, the VPN connected. Someone has to put it to sleep: the lab
  // waits up to --wait minutes (default 10) for a pause of over 15 s in its own clock, then watches
  // 2 minutes after waking. The measuring page asks ten times a second throughout; the net log shows
  // any request that went out without the proxy.
  if (flags.scenario === 'sleep') { // only when asked, and only with someone at the computer
    if (!await vpnOn()) { await power(); if (!await connected(45000)) throw new Error('the VPN did not connect'); }
    const limit = Number(flags.wait || 10) * 60000;
    const began = Date.now();
    console.log(`\n>>> READY. Put the computer to sleep now (Start > Power > Sleep), wait about a minute, then wake it. Waiting up to ${limit / 60000} minutes.\n`);
    let last = Date.now();
    let slept = null;
    let woke = null;
    while (Date.now() - began < limit) {
      await sleep(1000);
      const now = Date.now();
      if (now - last > 15000) { slept = last; woke = now; break; }
      last = now;
    }
    if (!woke) record('sleep and wake', { result: 'no sleep seen: nothing measured' });
    else {
      console.log(`woke after ${Math.round((woke - slept) / 1000)} s asleep; watching for 2 minutes`);
      await sleep(120000);
      const after = requests.filter((r) => r.t >= slept);
      const firstVpn = after.find((r) => r.t >= woke && r.who === 'VPN');
      const tl = (await timelineNow()).filter(([t]) => t >= slept - 2000).map(([t, w]) => [t - woke, w]);
      record('sleep and wake', {
        'asleep s': Math.round((woke - slept) / 1000),
        'requests from going to sleep to 2 min after waking': after.length,
        home: after.filter((r) => r.who === 'home').length,
        VPN: after.filter((r) => r.who === 'VPN').length,
        'no answer': after.filter((r) => r.who === 'none').length,
        'first VPN answer after waking, ms': firstVpn ? firstVpn.done - woke : null,
        'home answers, ms after waking': after.filter((r) => r.who === 'home').map((r) => r.t - woke),
        "Alibi's timeline, ms after waking": tl,
        'Alibi background log, ms after waking': worker.log.filter(([t]) => t >= slept).map(([t, w]) => [t - woke, w]),
        'VPN still connected': await vpnOn(),
        'times on the wall clock': { slept, woke },
      });
    }
  }

  // 7. The rule gap while the browser replaces Alibi, measured where nothing can be lost: a server on
  // this computer's network address counts the requests that reach it. With the VPN off, Alibi blocks
  // everything, so every arrival between the reload and Alibi's rules coming back went through the gap.
  if (flags.scenario === 'reloadgap') { // only when asked: 20 VPN disconnects
    const { createServer } = await import('node:http');
    const lan = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
    const arrivals = [];
    const server = createServer((q, r) => { if (q.url.startsWith('/b')) arrivals.push(Date.now()); r.end(q.url.startsWith('/b') ? 'x' : '<title>gap</title>'); });
    await new Promise((r) => server.listen(0, lan, r));
    const origin = `http://${lan}:${server.address().port}`;
    const n = Number(flags.reloads || 20);
    const runs = [];
    for (let i = 0; i < n; i++) {
      if (!await connected(45000)) { if (!await vpnOn()) await power(); await connected(45000); }
      const local = await b.open(`${origin}/page`, 800);
      await power(); // VPN off: Alibi blocks
      await sleep(5000);
      const blocked = await b.run(local, `fetch('/b?check', { cache: 'no-store' }).then(() => 'through', () => 'blocked')`, 5000).catch((e) => e.message);
      arrivals.length = 0;
      await b.run(local, `(() => { const ch = new MessageChannel(); const end = Date.now() + 1500; let last = 0; let k = 0;
        ch.port1.onmessage = () => { const now = Date.now(); if (now >= end) return; if (now - last >= 2) { last = now; fetch('/b?' + k++, { cache: 'no-store' }).catch(() => {}); } ch.port2.postMessage(0); };
        ch.port2.postMessage(0); return 1; })()`);
      await sleep(150);
      const before = arrivals.length;
      const t = Date.now();
      await b.run(list, `new Promise((r) => { chrome.developerPrivate.reload('${alibi.id}', { failQuietly: true }, () => r(1)); setTimeout(r, 4000); })`);
      await sleep(2500);
      await reopenOwn();
      const tl = (await timelineNow()).filter(([x]) => x >= t);
      const started = tl.find(([, w]) => w === 'background started')?.[0];
      const ruleBack = tl.find(([, w]) => /^block rule in/.test(w))?.[0];
      const through = arrivals.filter((x) => x >= t).map((x) => x - t); // the VPN stays off: none should arrive
      runs.push({ run: i + 1, 'blocked before': blocked, 'arrived in the 150 ms before': before, 'arrived after the reload': through.length,
        'first and last of those (ms after the reload)': through.length ? [through[0], through.at(-1)] : null,
        'new background started': started == null ? null : started - t, 'block rule in again': ruleBack == null ? null : ruleBack - t });
      console.log(`reload gap ${i + 1}: ${JSON.stringify(runs.at(-1))}`);
      if (flags.json) writeFileSync(flags.json, `${JSON.stringify({ browser: path.basename(exe), alibi: alibi.version, vpn: `${vpn.name} ${vpn.version}`, date: new Date().toISOString().slice(0, 10), results, unfinished: { scenario: 'rule gap while Alibi is replaced', runs } }, null, 1)}\n`);
      for (const t of (await b.targets()).filter((x) => x.url.startsWith(origin))) await b.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
      await power();
      await connected(45000);
    }
    server.close();
    record('rule gap while Alibi is replaced', { reloads: runs.length, 'with requests through': runs.filter((r) => r['arrived after the reload']).length, runs });
  }

  // 5. Alibi replaced (an update) with the VPN on, off, and while it switches location. Each run keeps
  // its raw timeline: the reload, the old background stopping, the new one starting, its rules, requests.
  if (want('reloads')) {
    const n = Number(flags.reloads || 10);
    const burst = burstScript;
    for (const how of (flags.how ? flags.how.split(',') : ['connected', 'disconnected', 'switching'])) {
      const runs = [];
      for (let i = 0; i < n; i++) {
        if (!await connected(45000)) { if (!await vpnOn()) await power(); await connected(45000); }
        if (how === 'disconnected') { await power(); await sleep(5000); }
        else await sleep(3000);
        const before = (await b.run(watchPage, 'changes.length')) || 0;
        // which of Alibi's blocking rules are in place right before (3001 block, 3002 start-up guard, 3003 confirmed)
        const rulesBefore = await b.run(own, 'Promise.all([chrome.declarativeNetRequest.getDynamicRules(), chrome.declarativeNetRequest.getSessionRules()]).then(([d, s]) => ({ dynamic: d.map((r) => r.id).filter((id) => id >= 3000), session: s.map((r) => r.id).filter((id) => id >= 3000) }))', 5000).catch((e) => ({ error: e.message }));
        let t;
        await b.run(page, burst);
        await sleep(100);
        if (how === 'switching') {
          // the reload goes out in the same moment the new location is picked
          await b.run(popup, "document.querySelector('[data-testid=locations-page]') ? 1 : (document.querySelector('[data-testid=globe-button]').click(), 1)");
          await sleep(800);
          t = Date.now();
          await Promise.all([
            b.run(popup, `(() => { const l = [...document.querySelectorAll('[data-testid=data-center-city]')]; const c = l[(${i} * 7 + 3) % l.length]; if (!c) return false;
              (c.closest('li') || c).querySelector('[data-testid=arrow-right-icon]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; })()`),
            b.run(list, `new Promise((r) => { chrome.developerPrivate.reload('${alibi.id}', { failQuietly: true }, () => r(1)); setTimeout(r, 4000); })`),
          ]);
        } else {
          t = Date.now();
          await b.run(list, `new Promise((r) => { chrome.developerPrivate.reload('${alibi.id}', { failQuietly: true }, () => r(1)); setTimeout(r, 4000); })`);
        }
        await sleep(6000);
        const fast = ((await b.run(page, 'window.burst || []', 5000).catch(() => [])) || []).map((e) => ({ t: e.t, done: e.done, who: kind(e.ip) }));
        await reopenOwn();
        const tl = (await timelineNow()).filter(([x]) => x >= t - 100);
        const changes = ((await b.run(watchPage, `changes.slice(${before})`)) || []);
        const reqs = requests.filter((r) => r.t >= t - 100 && r.t < t + 6000);
        const home = reqs.filter((r) => r.who === 'home');
        const rel = (x) => x - t;
        runs.push({
          run: i + 1,
          'requests sent in 6 s': reqs.length,
          'answered at home': home.length,
          'home requests (sent, answered)': home.map((r) => [rel(r.t), r.done ? rel(r.done) : null]),
          'Alibi rules right before': rulesBefore,
          'burst: requests every ~5 ms from -100 to +600 ms': fast.length,
          'burst: answered at home (sent)': fast.filter((r) => r.who === 'home').map((r) => rel(r.t)),
          'burst: answered over the VPN (sent)': fast.filter((r) => r.who === 'VPN').map((r) => rel(r.t)),
          'burst: refused or no answer (sent)': fast.filter((r) => r.who === 'none').map((r) => rel(r.t)),
          'raw timeline, first 1.5 s': [
            [0, 'lab: reload asked'],
            ...tl.map(([x, w]) => [rel(x), `Alibi: ${w}`]),
            ...changes.map((c) => [rel(c.t), `watcher: proxy ${c.how} (${c.mode})`]),
            ...worker.log.filter(([x]) => x >= t - 100).map(([x, w]) => [rel(x), `browser: Alibi's background ${w}`]),
            ...reqs.map((r) => [rel(r.t), `page request sent, answered ${r.done ? `+${rel(r.done)}` : 'never'}: ${r.who}`]),
          ].filter(([x]) => x >= -100 && x <= 1500).sort((x, y) => x[0] - y[0]),
        });
        const last = runs.at(-1);
        if (flags.json) writeFileSync(flags.json, `${JSON.stringify({ browser: path.basename(exe), alibi: alibi.version, vpn: `${vpn.name} ${vpn.version}`, date: new Date().toISOString().slice(0, 10), results, unfinished: { scenario: `Alibi reloaded: VPN ${how}`, runs } }, null, 1)}\n`);
        console.log(`${how} ${i + 1}: burst ${fast.length} (home ${fast.filter((r) => r.who === 'home').length}, VPN ${fast.filter((r) => r.who === 'VPN').length}), requests ${last['requests sent in 6 s']}, home ${home.length}${home.length ? ` at ${home.map((r) => `+${rel(r.t)}`).join(', ')} ms` : ''}`);
        if (how === 'disconnected') await power();
        await connected(45000);
      }
      record(`Alibi reloaded: VPN ${how}`, { reloads: runs.length, 'with requests at home': runs.filter((r) => r['answered at home'] || r['burst: answered at home (sent)'].length).length, runs });
      if (flags.json) writeFileSync(flags.json, `${JSON.stringify({ browser: path.basename(exe), alibi: alibi.version, vpn: `${vpn.name} ${vpn.version}`, date: new Date().toISOString().slice(0, 10), results }, null, 1)}\n`);
    }
  }

  if (flags.json) writeFileSync(flags.json, `${JSON.stringify({ browser: path.basename(exe), alibi: alibi.version, vpn: `${vpn.name} ${vpn.version}`, date: new Date().toISOString().slice(0, 10), results }, null, 1)}\n`);
  clearInterval(ticker);
  clearInterval(collector);
  await b.close();
  process.exit(0);
}

// ---------------- the rounds ----------------
const rounds = Number(flags.rounds || 20);
const out = [];
const t0 = Date.now();
const at = (t) => (t == null ? null : t - t0);
console.log(`${alibi.name} ${alibi.version}, ${vpn.name} ${vpn.version}, ${rounds} rounds`);
if (!await vpnOn()) await power();
if (!await connected(45000)) {
  const shot = await b.send('Page.captureScreenshot', { format: 'png' }, popup).catch(() => null);
  if (shot) writeFileSync(`${netlog}.popup.png`, Buffer.from(shot.data, 'base64'));
  const count = requests.reduce((c, r) => ({ ...c, [r.who]: (c[r.who] || 0) + 1 }), {});
  console.log('the VPN did not connect. Requests:', JSON.stringify(count), 'popup text:', JSON.stringify(await b.run(popup, 'document.body.innerText.slice(0, 200)').catch((e) => e.message)), 'picture:', `${netlog}.popup.png`);
  await b.close();
  process.exit(1);
}

for (let i = 0; i < rounds; i++) {
  const awake = flags.only === 'awake' ? true : flags.only === 'asleep' || flags.only === 'stopped' ? false : i % 2 === 1;
  // let things settle after connecting, then either let Alibi's background stop or keep it busy
  let keep = null;
  if (awake) keep = setInterval(() => ask({ type: 'getState' }).catch(() => {}), 200);
  const idleFrom = Date.now();
  if (flags.only === 'stopped') await sleep(5000);
  else if (!awake) {
    while (worker.running && Date.now() - idleFrom < 180000) await sleep(500);
    await sleep(3000);
  } else await sleep(12000);
  // the browser stopping it anyway (memory, an update): stop exactly Alibi's background, --lead=ms
  // before the click (about 1600 without it, as in the earlier series)
  let stop = null;
  if (flags.only === 'stopped') {
    const versions = new Map();
    const seen = (m) => { if (m.method === 'ServiceWorker.workerVersionUpdated') for (const v of m.params.versions) versions.set(v.versionId, v); };
    b.on(seen);
    await b.send('ServiceWorker.enable', {}, own);
    await sleep(500);
    stop = async () => {
      const from = Date.now();
      for (const v of versions.values()) if (v.scriptURL.startsWith(`chrome-extension://${alibi.id}/`) && v.runningStatus === 'running') await b.send('ServiceWorker.stopWorker', { versionId: v.versionId }, own).catch(() => {});
      return from;
    };
  }
  let stopFrom = null;
  if (stop && flags.lead === undefined) {
    stopFrom = await stop();
    for (let k = 0; k < 20 && !worker.log.some(([t, w]) => w === 'stopped' && t >= stopFrom); k++) await sleep(250);
    await sleep(1000);
  }
  let asleep = !worker.running;
  if (!awake && !stop && !asleep) console.log('  Alibi\'s background did not stop within 3 minutes');
  const watchBefore = (await b.run(watchPage, 'changes.length')) || 0;
  if (flags.burst) { await b.run(page, burstFor(2500, 10)).catch(() => {}); await sleep(100); }
  const click = await power(stop && flags.lead !== undefined ? async () => { stopFrom = await stop(); await sleep(Number(flags.lead)); asleep = !worker.running; } : null);
  if (stop) await b.send('ServiceWorker.disable', {}, own).catch(() => {});
  let fast = [];
  if (flags.burst) {
    await sleep(2800);
    fast = ((await b.run(page, 'window.burst || []', 5000).catch(() => [])) || []).map((e) => ({ t: e.t, done: e.done, who: e.status === 'answered' && !e.ip ? 'answered without an address' : kind(e.ip) }));
    await sleep(5200);
  } else await sleep(8000);
  if (keep) clearInterval(keep);
  // read everything afterwards (this wakes Alibi, which no longer matters)
  await sleep(200); // the background writes its timeline down 50 ms after each step
  const { timeline = [] } = await b.run(own, "chrome.storage.session.get('timeline')", 5000).catch(() => ({}));
  const changes = (await b.run(watchPage, `changes.slice(${watchBefore})`)) || [];
  const mine = timeline.filter(([t]) => t >= click - 50 && t < click + 8000);
  const firstOf = (re) => mine.find(([, w]) => re.test(w))?.[0] ?? null;
  const reqs = requests.filter((r) => r.t >= click - 300 && r.t < click + 8000);
  const home = reqs.filter((r) => r.who === 'home');
  const firstRefused = reqs.find((r) => r.who === 'none' && r.t >= click);
  // from the browser's list: when the stop took effect, and when the background was running again
  const stopped = stopFrom === null ? null : worker.log.find(([t, w]) => w === 'stopped' && t >= stopFrom)?.[0] ?? null;
  const again = stopped === null ? null : worker.log.find(([t, w]) => w === 'started' && t >= stopped)?.[0] ?? null;
  const round = {
    round: i + 1,
    alibi: awake ? 'kept awake' : flags.only === 'stopped' ? (stopped === null ? 'could not be stopped' : again !== null && again < click ? 'stopped, running again at the click' : 'stopped by the lab') : asleep ? 'asleep' : 'left alone 3 minutes, still running',
    ...(stop && { 'stopped, ms before the click': stopped === null ? null : click - stopped, 'down for (ms)': again === null ? null : again - stopped }),
    'disconnect clicked': at(click),
    'disconnect clicked (epoch ms, to line up a packet capture)': click,
    'proxy change (watcher)': at(changes.find((c) => c.how === 'change')?.t),
    'Alibi background started': at(worker.log.find(([t, w]) => w === 'started' && t >= click)?.[0]),
    'Alibi got the change': at(firstOf(/^proxy change/)),
    'how': mine.find(([, w]) => /^proxy change/.test(w))?.[1] ?? null,
    'block rule in': at(firstOf(/^block rule in/)),
    'first refused request (sent)': at(firstRefused?.t),
    'requests sent in the 8 s': reqs.length,
    'answered at home': home.length,
    'home requests (sent, answered)': home.map((r) => [at(r.t), at(r.done)]),
    'last answer over the VPN (sent)': at(reqs.filter((r) => r.who === 'VPN' && r.t >= click).at(-1)?.t),
  };
  if (flags.burst) {
    const after = fast.filter((r) => r.t >= click);
    round['burst: requests every ~10 ms'] = fast.length;
    round['burst: answered without an address (server refusing?)'] = after.filter((r) => r.who === 'answered without an address').length;
    round['burst: answered at home (sent, ms after the click)'] = after.filter((r) => r.who === 'home').map((r) => r.t - click);
    round['burst: last answer over the VPN (sent)'] = after.filter((r) => r.who === 'VPN').map((r) => r.t - click).at(-1) ?? null;
    round['burst: first refused (sent)'] = (() => { const f = after.find((r) => r.who === 'none'); return f ? f.t - click : null; })();
    round['burst: refused from then on'] = (() => { const f = after.findIndex((r) => r.who === 'none'); return f < 0 ? null : after.slice(f).every((r) => r.who === 'none'); })();
  }
  // everything as it happened, in ms after the click, for the first second (no addresses)
  const rel = (t) => t - click;
  round['raw timeline, first second'] = [
    ...mine.map(([t, w]) => [rel(t), `Alibi: ${w}`]),
    ...changes.map((c) => [rel(c.t), `watcher: proxy ${c.how} (${c.mode})`]),
    ...worker.log.filter(([t]) => t >= click - 50).map(([t, w]) => [rel(t), `browser: Alibi's background ${w}`]),
    ...reqs.map((r) => [rel(r.t), `page request sent, answered ${r.done ? `+${r.done - click}` : 'never'}: ${r.who}`]),
  ].filter(([t]) => t >= -50 && t <= 1000).sort((x, y) => x[0] - y[0]);
  // connect again and time how long until pages get through over the VPN
  const back = await power();
  const ok = await connected(45000);
  const tl2 = (await b.run(own, "chrome.storage.session.get('timeline')", 5000).catch(() => ({}))).timeline || [];
  round['connect clicked'] = at(back);
  round['block rule out'] = at(tl2.find(([t, w]) => t >= back && w === 'block rule out')?.[0]);
  round['first answer over the VPN again (sent)'] = at(answersSince(back, 'VPN')[0]?.t);
  round['home answers while connecting'] = requests.filter((r) => r.t >= back && r.t < back + 15000 && r.who === 'home').length;
  if (!ok) round.note = 'the VPN did not connect again within 45 s';
  out.push(round);
  if (flags.json) writeFileSync(flags.json, `${JSON.stringify({ unfinished: true, browser: path.basename(exe), alibi: alibi.version, t0, rounds: out }, null, 1)}\n`); // kept if the run stops early
  const ms = (a, z) => (a == null || z == null ? '-' : `${z - a} ms`);
  console.log(`${String(i + 1).padStart(3)} ${round.alibi.padEnd(11)} proxy ${ms(round['disconnect clicked'], round['proxy change (watcher)'])}, started ${ms(round['disconnect clicked'], round['Alibi background started'])}, got it ${ms(round['disconnect clicked'], round['Alibi got the change'])}, rule ${ms(round['disconnect clicked'], round['block rule in'])}, first refused ${ms(round['disconnect clicked'], round['first refused request (sent)'])}, home ${home.length}${home.length ? ` (sent at ${home.map((r) => `+${r.t - click}`).join(', ')} ms)` : ''}`);
  if (!ok) break;
}

clearInterval(ticker);
clearInterval(collector);
await b.close();

// ---------------- the browser's own net log (tools/netlog.js) ----------------
const result = () => ({ browser: path.basename(exe), alibi: alibi.version, t0, vpn: `${vpn.name} ${vpn.version}`, date: new Date().toISOString().slice(0, 10), summary: summarize(), rounds: out });
if (flags.json) writeFileSync(flags.json, `${JSON.stringify(result(), null, 1)}\n`); // saved before the long read below
const net = await readNetlog(netlog, new URL(WHO).host).catch((e) => { console.log('net log not read:', e.message); return null; });
if (net) attach(out, net, t0);
function summarize() {
const summary = {};
for (const kindOf of [...new Set(out.map((r) => r.alibi))]) {
  const l = out.filter((r) => r.alibi === kindOf);
  if (!l.length) continue;
  const gap = (a, z) => l.map((r) => (r[a] == null || r[z] == null ? null : r[z] - r[a])).filter((x) => x != null).sort((x, y) => x - y);
  summary[kindOf] = {
    disconnects: l.length,
    'with requests at home': l.filter((r) => r['answered at home']).length,
    'requests at home': l.reduce((n, r) => n + r['answered at home'], 0),
    'click to block rule (ms)': gap('disconnect clicked', 'block rule in'),
    'proxy change to block rule (ms)': gap('proxy change (watcher)', 'block rule in'),
  };
}
return summary;
}
console.log(JSON.stringify(summarize(), null, 1));
if (flags.json) writeFileSync(flags.json, `${JSON.stringify(result(), null, 1)}\n`);
