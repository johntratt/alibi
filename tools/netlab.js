// What really leaves the browser? Measured from outside of it: a DNS server of its own, and a TCP and
// a UDP listener for every channel. Nothing here asks Alibi whether it blocked something.
//
//   node tools/netlab.js matrix  <browser.exe> <profile>            every channel, defences one by one
//   node tools/netlab.js calls   <browser.exe> <profile>            calls, downloads and workers from before a drop
//   node tools/netlab.js starts  <browser.exe> <profile> [n]        link, start page, restored tabs, later page
//   node tools/netlab.js restart <browser.exe> <profile>            while the extension is reloaded
//   node tools/netlab.js cold    <browser.exe> <profile> [n] [parallel]
//   node tools/netlab.js vpn     <browser.exe> <profile> <folder of a VPN extension> [minutes] --window
//
// The profile: start the browser once with --user-data-dir=<profile>, turn on Developer mode, press
// "Load unpacked" and pick this folder. (Extensions loaded by test flags start at another moment.)
// Every run works on a copy. --window shows the browser, --json=file keeps the result.
// Needs openssl (comes with Git) for the encrypted DNS server.
import { execFileSync, spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';

const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')).map(([k, v]) => [k, v ?? true]));
const [mode, exe, source, ...rest] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const brand = /msedge/i.test(exe) ? 'edge' : 'chrome';
const name = /msedge/i.test(exe) ? 'Edge' : /brave/i.test(exe) ? 'Brave' : 'Chromium';
// WebRTC doesn't talk to 127.0.0.1, so its servers answer on this computer's own address
const LAN = flags.lan || Object.entries(networkInterfaces()).filter(([n]) => !/vmware|virtual|vethernet|wsl/i.test(n)).flatMap(([, a]) => a).find((a) => a.family === 'IPv4' && !a.internal)?.address || '127.0.0.1';
const ZONE = 'netlab.test'; // reserved for tests: exists nowhere, so every lookup must come to us

// ---------------- the browser, driven over a pipe ----------------
let labArgs = [];
function start(profile, args = []) {
  const p = spawn(exe, [`--user-data-dir=${profile}`, ...(flags.window ? [mode === 'vpn' ? '--window-size=1200,850' : '--window-position=-3000,-3000'] : ['--headless=new']), '--disable-features=DisableLoadExtensionCommandLineSwitch,msWindowTabManagerPublic', '--no-first-run', '--no-default-browser-check',
    ...(brand === 'edge' ? ['--edge-skip-compat-layer-relaunch'] : []), // Edge may start itself anew, and we'd lose it
    '--remote-debugging-pipe', ...(mode === 'vpn' ? [] : ['--ignore-certificate-errors']), ...labArgs, ...args], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let buf = '';
  let n = 0;
  const wait = new Map();
  p.stdio[3].on('error', () => {});
  p.stdio[4].on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\0')) !== -1; buf = buf.slice(i + 1)) {
      const m = JSON.parse(buf.slice(0, i));
      if (wait.has(m.id)) wait.get(m.id)(m);
      wait.delete(m.id);
    }
  });
  const gone = new Promise((r) => { p.on('exit', r); });
  const send = (method, params = {}, sessionId = undefined) => Promise.race([
    new Promise((r) => { wait.set(++n, r); p.stdio[3].write(`${JSON.stringify({ id: n, method, params, sessionId })}\0`); })
      .then((m) => { if (m.error) throw new Error(`${method}: ${m.error.message}`); return m.result; }),
    gone.then((code) => { throw new Error(`the browser is gone, exit code 0x${(code >>> 0).toString(16)}`); }),
  ]);
  const run = async (sessionId, expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const attach = async (targetId) => (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  const open = async (url, ms = 900) => {
    const s = await attach((await send('Target.createTarget', { url })).targetId);
    await sleep(ms);
    return s;
  };
  const targets = async () => (await send('Target.getTargets')).targetInfos;
  const close = async () => {
    send('Browser.close').catch(() => {});
    await Promise.race([gone, sleep(6000)]);
    if (p.exitCode === null) p.kill();
    await sleep(150);
  };
  return { send, run, open, targets, close, gone: () => p.exitCode !== null };
}
const copies = new Set();
function copyOf(from) {
  const to = mkdtempSync(path.join(tmpdir(), 'netlab-'));
  copies.add(to);
  cpSync(from, to, { recursive: true, filter: (f) => !/Crashpad|component_crx|[\\/](Code )?Cache/.test(f) });
  return to;
}
function drop(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    copies.delete(dir);
  } catch { /* still in use: tidied up at the end */ }
}

// ---------------- DNS over HTTPS: every lookup of the browser is written down here ----------------
const asked = [];
function answerDns(q) {
  let at = 12;
  const labels = [];
  while (q[at]) {
    labels.push(q.toString('latin1', at + 1, at + 1 + q[at]));
    at += q[at] + 1;
  }
  const host = labels.join('.').toLowerCase();
  const type = q.readUInt16BE(at + 1);
  asked.push({ host, type });
  const known = host.endsWith(ZONE);
  const head = Buffer.from(q.subarray(0, 12));
  head.writeUInt16BE(known ? 0x8180 : 0x8183, 2);
  head.writeUInt16BE(known && type === 1 ? 1 : 0, 6);
  head.writeUInt32BE(0, 8);
  const ip = (/^(stun|turn|newcall)/.test(host) ? LAN : '127.0.0.1').split('.').map(Number);
  return Buffer.concat([head, q.subarray(12, at + 5), ...(known && type === 1 ? [Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 1, 0, 4, ...ip])] : [])]);
}

// ---------------- the service Alibi asks for the VPN's exit: the only thing that is made up ----------------
const VPN = { ip: '185.94.192.217', loc: 'BG' };
const HOME = { ip: '198.51.100.9', loc: 'GR' };
let exit = null; // null: no answer

async function labServer() {
  const dir = mkdtempSync(path.join(tmpdir(), 'netlab-cert-'));
  const [key, cert] = [path.join(dir, 'k.pem'), path.join(dir, 'c.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
    { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  const server = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (q, r) => {
    const u = new URL(q.url, 'https://x');
    if (u.pathname === '/cdn-cgi/trace') {
      if (!exit) return r.destroy();
      r.writeHead(200, { 'access-control-allow-origin': '*' });
      return r.end(`ip=${exit.ip}\nloc=${exit.loc}\n`);
    }
    if (u.pathname !== '/dns-query') return r.destroy();
    const reply = (b) => {
      r.writeHead(200, { 'content-type': 'application/dns-message' });
      r.end(b);
    };
    const get = u.searchParams.get('dns');
    if (get) return reply(answerDns(Buffer.from(get, 'base64url')));
    const parts = [];
    q.on('data', (d) => parts.push(d));
    q.on('end', () => reply(answerDns(Buffer.concat(parts))));
    return undefined;
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  rmSync(dir, { recursive: true, force: true });
  const { port } = server.address();
  labArgs = [`--host-resolver-rules=MAP www.cloudflare.com 127.0.0.1:${port}, MAP 1.1.1.1 ~NOTFOUND, MAP api.ipify.org ~NOTFOUND`];
  return `https://127.0.0.1:${port}/dns-query`;
}

// ---------------- one TCP and one UDP listener for every channel ----------------
const seen = {};
const ports = {};
const streams = {};
async function listen(channel) {
  seen[channel] = { tcp: 0, http: 0, udp: 0 };
  const tcp = () => net.createServer((s) => {
    seen[channel].tcp++;
    s.on('error', () => {});
    s.on('data', (d) => {
      const text = d.toString('latin1');
      if (!/^(GET|POST|OPTIONS) /.test(text)) return;
      seen[channel].http++;
      const url = text.split(' ')[1];
      const cors = 'Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nCache-Control: no-store\r\n';
      if (url === '/stream') { // never ends
        s.write(`HTTP/1.1 200 OK\r\n${cors}Content-Type: text/plain\r\n\r\n`);
        const t = setInterval(() => s.write('x'.repeat(2000)), 50);
        streams[channel] = true;
        s.on('close', () => {
          clearInterval(t);
          streams[channel] = false;
        });
        return;
      }
      const js = url === '/w.js' ? 'const go = () => fetch(self.name).catch(() => {}); go(); onmessage = go; self.onconnect = (e) => { e.ports[0].onmessage = go; };' : '';
      const body = js || '<!doctype html><title>netlab</title><body>';
      s.write(`HTTP/1.1 200 OK\r\n${cors}Content-Type: ${js ? 'text/javascript' : 'text/html'}\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
    });
  });
  for (;;) {
    const server = tcp();
    await new Promise((r) => { server.listen(0, '0.0.0.0', r); });
    const { port } = server.address();
    const udp = createSocket('udp4');
    udp.on('message', () => { seen[channel].udp++; });
    const ok = await new Promise((r) => {
      udp.once('error', () => r(false));
      udp.bind(port, '0.0.0.0', () => r(true));
    });
    if (ok) {
      ports[channel] = port;
      return;
    }
    server.close();
  }
}
const reset = () => {
  for (const s of Object.values(seen)) Object.assign(s, { tcp: 0, http: 0, udp: 0 });
  asked.length = 0;
};
const at = (channel) => `http://${channel}.${ZONE}:${ports[channel]}`;
const HOST = () => `http://localhost:${ports.home}`; // a secure page, which WebTransport needs
const lookups = (prefix) => asked.filter((a) => a.host.startsWith(prefix)).length;

// ---------------- Alibi, set up like for a VPN app ----------------
let doh;
async function prepare(profile) {
  const b = start(profile);
  const settings = await b.open(`${brand}://settings/`, 1500);
  const pref = (k, v) => b.run(settings, `new Promise((r) => chrome.settingsPrivate.setPref(${JSON.stringify(k)}, ${JSON.stringify(v)}, '', r))`);
  await pref('dns_over_https.templates', doh).catch(() => {});
  await pref('dns_over_https.mode', 'secure').catch(() => {});
  const list = await b.open(`${brand}://extensions/`, 1200);
  const id = await b.run(list, "new Promise((r) => chrome.developerPrivate.getExtensionsInfo({}, (l) => r((l.find((e) => e.name.startsWith('Alibi')) || {}).id)))");
  if (!id) throw new Error('Alibi isn\'t installed in this profile');
  // the browser keeps its own copy of the background script: take today's
  await b.run(list, `new Promise((r) => { chrome.developerPrivate.reload('${id}', { failQuietly: true }, () => r(1)); setTimeout(r, 4000); })`);
  await sleep(1500);
  await b.run(list, `new Promise((r) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: '${id}', userScriptsAccess: true }, () => r(1)))`);
  await sleep(1200);
  const own = await b.open(`chrome-extension://${id}/backup.html`);
  const ask = async (m) => {
    const r = await b.run(own, `chrome.runtime.sendMessage(${JSON.stringify(m)})`);
    if (!r.ok) throw new Error(r.error);
    return r.result;
  };
  for (let i = 0; i < 40; i++) {
    await ask({ type: 'sync' });
    if ((await ask({ type: 'getState' })).status?.mode === 'userScripts') break;
    await sleep(200);
  }
  exit = VPN;
  await ask({ type: 'saveSettings', patch: { deferToBrave: false, persona: { timezone: 'Asia/Tokyo' }, home: { ip: HOME.ip, countryCode: HOME.loc, savedAt: 1 }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block', homeMatch: 'ip' } } });
  const x = { b, list, own, ask, id };
  await moveTo(x, VPN);
  return x;
}
async function moveTo(x, to) {
  exit = to;
  await x.ask({ type: 'refreshGeo' });
  let c;
  for (let i = 0; i < 80; i++) {
    c = (await x.ask({ type: 'getState' })).status.connection;
    if (to === VPN ? c.state === 'vpn' : c.state === 'home' && c.block) return;
    await sleep(100);
  }
  throw new Error(`Alibi didn't follow: ${JSON.stringify(c)}`);
}

// ---------------- every way out ----------------
const CHANNELS = {
  fetch: 'fetch', keepalive: 'fetch keepalive', beacon: 'sendBeacon', image: 'image', script: 'script', frame: 'iframe', websocket: 'WebSocket', eventsource: 'EventSource',
  worker: 'dedicated worker', moduleworker: 'module worker', sharedworker: 'shared worker', sharedsocket: 'WebSocket in a shared worker', preconnect: 'preconnect hint', prefetch: 'prefetch hint', dnshint: 'dns-prefetch hint',
  form: 'form post', ping: 'link ping', popup: 'new window', webtransport: 'WebTransport', stun: 'WebRTC STUN', turnudp: 'WebRTC TURN (UDP)', turntcp: 'WebRTC TURN (TCP)',
};
/** Runs in the page. For each channel: was the call really made, and what did the page see? */
const ATTEMPT = async (P, zone, round) => {
  const to = (c, scheme = 'http') => `${scheme}://${c}.${zone}:${P[c]}/${round}`;
  const el = (tag, props) => document.body.appendChild(Object.assign(document.createElement(tag), props));
  const wait = (ms, v) => new Promise((r) => { setTimeout(() => r(v), ms); });
  const loads = (e) => new Promise((r) => { e.onload = () => r('loaded'); e.onerror = () => r('error'); });
  const worker = (Ctor, c, o = {}) => {
    const w = new Ctor('/w.js', { name: to(c), ...o });
    return Promise.race([new Promise((r) => { w.onerror = () => r('script refused'); }), wait(900, 'started')]);
  };
  const call = async (server) => {
    const pc = new RTCPeerConnection({ iceServers: [server] });
    pc.createDataChannel('x');
    await pc.setLocalDescription(await pc.createOffer());
    let n = 0;
    await Promise.race([new Promise((r) => { pc.onicecandidate = (e) => { if (e.candidate) n++; else r(); }; }), wait(2500)]);
    pc.close(); // or it keeps asking during the next round
    return `opened, ${n} candidates`;
  };
  const login = { username: 'u', credential: 'c' };
  const tries = {
    fetch: () => fetch(to('fetch')).then(() => 'answered'),
    keepalive: () => fetch(to('keepalive'), { keepalive: true, method: 'POST', body: 'x' }).then(() => 'answered'),
    beacon: () => `queued: ${navigator.sendBeacon(to('beacon'), 'x')}`,
    image: () => loads(Object.assign(new Image(), { src: to('image') })),
    script: () => loads(el('script', { src: to('script') })),
    frame: () => loads(el('iframe', { src: to('frame') })),
    websocket: () => { const w = new WebSocket(to('websocket', 'ws')); return new Promise((r) => { w.onerror = () => r('error'); }); },
    eventsource: () => { const e = new EventSource(to('eventsource')); return new Promise((r) => { e.onerror = () => { e.close(); r('error'); }; }); },
    worker: () => worker(Worker, 'worker'),
    moduleworker: () => worker(Worker, 'moduleworker', { type: 'module' }),
    sharedworker: () => worker(SharedWorker, 'sharedworker'),
    sharedsocket: () => {
      const code = `onconnect = (e) => { new WebSocket(${JSON.stringify(to('sharedsocket', 'ws'))}).onerror = () => e.ports[0].postMessage('error'); };`;
      const w = new SharedWorker(URL.createObjectURL(new Blob([code])));
      return new Promise((r) => { w.port.onmessage = (e) => r(e.data); });
    },
    preconnect: () => { el('link', { rel: 'preconnect', href: to('preconnect') }); return 'hint given'; },
    prefetch: () => loads(el('link', { rel: 'prefetch', href: to('prefetch') })),
    dnshint: () => { el('link', { rel: 'dns-prefetch', href: `//dnshint-${round}.${zone}` }); return 'hint given'; },
    form: () => { const f = el('iframe', { name: `f${round}` }); el('form', { action: to('form'), target: `f${round}`, method: 'POST' }).submit(); return loads(f); },
    ping: () => { el('iframe', { name: `p${round}` }); el('a', { href: '#x', target: `p${round}`, ping: to('ping') }).click(); return 'clicked'; },
    popup: () => (window.open(to('popup')) ? 'opened' : 'refused'),
    webtransport: () => { const t = new WebTransport(`https://webtransport.${zone}:${P.webtransport}/`); t.closed.catch(() => {}); return t.ready.then(() => 'ready'); },
    stun: () => call({ urls: `stun:stun.${zone}:${P.stun}` }),
    turnudp: () => call({ urls: `turn:turnudp.${zone}:${P.turnudp}?transport=udp`, ...login }),
    turntcp: () => call({ urls: `turn:turntcp.${zone}:${P.turntcp}?transport=tcp`, ...login }),
  };
  const out = {};
  for (const [c, go] of Object.entries(tries)) {
    out[c] = { called: false };
    try {
      const r = go();
      out[c].called = true;
      out[c].page = await Promise.race([Promise.resolve(r).catch((e) => e.name), wait(2800, 'no answer')]);
    } catch (e) {
      out[c].page = `threw ${e.name}`;
    }
  }
  await wait(800);
  return out;
};
async function round(x, page, label) {
  await sleep(700);
  reset();
  // which requests an extension's rule refused, as the browser reports them
  await x.b.run(x.own, `self.refused = []; self.note || chrome.webRequest.onErrorOccurred.addListener(self.note = (d) => {
    if (d.error === 'net::ERR_BLOCKED_BY_CLIENT') self.refused.push(d.url);
  }, { urls: ['<all_urls>'] }); 1`);
  const tried = await x.b.run(page, `(${ATTEMPT})(${JSON.stringify(ports)}, '${ZONE}', '${label}')`);
  const refused = await x.b.run(x.own, 'self.refused');
  for (const t of await x.b.targets()) {
    if (t.type === 'page' && t.url.includes('popup.')) await x.b.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
  }
  return Object.fromEntries(Object.keys(CHANNELS).map((c) => {
    const s = seen[c];
    // what Alibi asks for in place of a shared worker's WebSocket must not reach a DNS server either
    const dns = lookups(c === 'dnshint' ? `dnshint-${label}` : `${c}.`) + (c === 'sharedsocket' ? lookups('x'.repeat(20)) : 0);
    return [c, { ...tried[c], dns, ...s, refused: refused.filter((u) => u.includes(`//${c}.`)).length, out: !!(dns || s.tcp || s.udp) }];
  }));
}
const tell = (r) => (r.out ? [r.dns && `${r.dns} DNS`, r.tcp && `${r.tcp} TCP`, r.udp && `${r.udp} UDP`].filter(Boolean).join(', ') : 'nothing');

async function matrix() {
  for (const c of [...Object.keys(CHANNELS), 'home']) await listen(c);
  const x = await prepare(copyOf(source));
  const page = await x.b.open(HOST());
  const set = (code) => x.b.run(x.own, `(async () => { ${code} })()`);
  const hold = (on) => set(`const { askFrames } = await import('/lib/ask.js'); for (const t of await chrome.tabs.query({})) if (/^http/.test(t.url || '')) await askFrames(t.id, 'hold', ${on});`);
  const privacy = 'chrome.privacy.network';
  await set(`await ${privacy}.networkPredictionEnabled.set({ value: true })`); // the control: what would leave
  const up = await round(x, page, 'up');
  await set(`await ${privacy}.networkPredictionEnabled.clear({})`);
  if (!up.fetch.dns) throw new Error('the browser doesn\'t use the lab\'s DNS server');
  await moveTo(x, HOME);
  const down = await round(x, page, 'down');
  // leave only the blocking rules: what did the other measures do?
  await hold(false);
  await set(`await ${privacy}.networkPredictionEnabled.set({ value: true }); await ${privacy}.webRTCIPHandlingPolicy.set({ value: 'default_public_interface_only' });`);
  const onlyRules = await round(x, page, 'rules');
  // and the other way round
  await hold(true);
  await set(`await ${privacy}.networkPredictionEnabled.set({ value: false }); await ${privacy}.webRTCIPHandlingPolicy.set({ value: 'disable_non_proxied_udp' });
    const d = chrome.declarativeNetRequest;
    await d.updateSessionRules({ removeRuleIds: (await d.getSessionRules()).map((r) => r.id) }); await d.updateDynamicRules({ removeRuleIds: (await d.getDynamicRules()).map((r) => r.id) });`);
  const noRules = await round(x, page, 'norules');
  await x.b.close();
  const who = (c) => {
    if (down[c].out) return 'NOBODY: IT GOT OUT';
    if (!down[c].called) return 'never attempted';
    if (!up[c].out) return 'browser itself: silent with the VPN up too';
    if (down[c].refused) return 'Alibi: blocking rule';
    if (c === 'sharedsocket' && onlyRules[c].out && !noRules[c].out) return 'Alibi: refused in the worker';
    if (onlyRules[c].out && !noRules[c].out) return /^(stun|turn)/.test(c) ? 'Alibi: hold on calls' : 'browser: setting changed by Alibi';
    if (!onlyRules[c].out && noRules[c].out) return 'Alibi: blocking rule';
    return onlyRules[c].out ? 'Alibi: only all measures together' : 'Alibi: blocking rule or browser setting, either is enough';
  };
  const rows = Object.entries(CHANNELS).map(([c, title]) => ({
    channel: title, 'VPN up': tell(up[c]), 'VPN down': tell(down[c]), 'stopped by': who(c), 'page saw': down[c].page, 'only rules': tell(onlyRules[c]), 'all but rules': tell(noRules[c]),
  }));
  console.log(name);
  console.table(rows);
  return rows;
}

// ---------------- what was already there when the VPN dropped ----------------
async function calls() {
  const workers = ['worker', 'moduleworker', 'sharedworker'];
  for (const c of ['home', 'stun', 'newcall', 'ws', 'stream', ...workers]) await listen(c);
  const x = await prepare(copyOf(source));
  const page = await x.b.open(HOST());
  await x.b.run(page, `(async () => {
    const P = ${JSON.stringify(ports)};
    const to = (c, s = 'http') => s + '://' + c + '.${ZONE}:' + P[c];
    const wait = (ms, v) => new Promise((r) => { setTimeout(() => r(v), ms); });
    window.pair = async (c) => {
      const [a, b] = [0, 1].map(() => new RTCPeerConnection({ iceServers: [{ urls: 'stun:' + c + '.${ZONE}:' + P[c] }] }));
      a.onicecandidate = (e) => { if (e.candidate) b.addIceCandidate(e.candidate).catch(() => {}); };
      b.onicecandidate = (e) => { if (e.candidate) a.addIceCandidate(e.candidate).catch(() => {}); };
      const dc = a.createDataChannel('x');
      const open = new Promise((r) => { dc.onopen = () => r('connected'); });
      const agree = async (iceRestart) => {
        await a.setLocalDescription(await a.createOffer({ iceRestart }));
        await b.setRemoteDescription(a.localDescription);
        await b.setLocalDescription(await b.createAnswer());
        await a.setRemoteDescription(b.localDescription);
      };
      await agree(false);
      return { a, b, agree, state: await Promise.race([open, wait(5000, 'not connected')]) };
    };
    window.old = await pair('stun');
    window.reader = fetch(to('stream') + '/stream').then(async (r) => { const s = r.body.getReader(); for (;;) if ((await s.read()).done) return 'ended'; }).catch((e) => 'cut: ' + e.name);
    window.ws = new WebSocket(to('ws', 'ws'));
    const w1 = new Worker('/w.js', { name: to('worker') });
    const w2 = new Worker('/w.js', { type: 'module', name: to('moduleworker') });
    const w3 = new SharedWorker('/w.js', { name: to('sharedworker') });
    window.poke = () => { w1.postMessage(1); w2.postMessage(1); w3.port.postMessage(1); };
    window.restart = async () => { const r = await old.agree(true).then(() => 'agreed', (e) => e.name); poke(); await wait(2500); return r; };
    await wait(1500);
  })()`);
  const out = [];
  const note = (phase, what, result, ok) => out.push({ browser: name, phase, what, result, ok });
  note('VPN up', 'call from before', await x.b.run(page, 'old.state'), true);
  reset();
  await x.b.run(page, 'restart()');
  note('VPN up (control)', 'ICE restart contacts its server', `${seen.stun.udp} UDP`, seen.stun.udp > 0);
  for (const w of workers) note('VPN up (control)', `${w} asks again`, `${seen[w].http} requests`, seen[w].http > 0);
  note('VPN up (control)', 'download is running', streams.stream ? 'open' : 'closed', streams.stream === true);
  const state = async () => { const c = (await x.ask({ type: 'getState' })).status.connection; return `${c.state}${c.block ? ', blocked' : ', OPEN'}`; };
  exit = null; // the lookup gets no answer, so nobody can confirm the VPN meanwhile
  await x.b.run(x.own, "chrome.storage.session.set({ exitConfirmed: false }).then(() => chrome.runtime.sendMessage({ type: 'sync' }))");
  await sleep(1000);
  const before = await state();
  reset();
  await x.b.run(page, 'restart()');
  const held = `${before} -> ${await state()}`;
  note('VPN being checked', 'Alibi\'s state before -> after', held, !/OPEN/.test(held));
  note('VPN being checked', 'ICE restart', `${seen.stun.udp} UDP, ${lookups('stun')} DNS`, !seen.stun.udp && !lookups('stun'));
  for (const w of workers) note('VPN being checked', `${w} from before asks again`, `${seen[w].tcp} TCP`, !seen[w].tcp);
  await moveTo(x, HOME);
  await sleep(1500);
  reset();
  const late = await x.b.run(page, `(async () => {
    const wait = (ms, v) => new Promise((r) => { setTimeout(() => r(v), ms); });
    const r = { call: old.a.signalingState };
    r.restart = await restart();
    r.fresh = (await Promise.race([pair('newcall').catch((e) => ({ state: e.name })), wait(6000, { state: 'no answer' })])).state;
    r.download = await Promise.race([reader, wait(500, 'still running')]);
    r.ws = ws.readyState;
    return r;
  })()`);
  note('VPN down', 'call from before', late.call, late.call === 'closed');
  note('VPN down', 'ICE restart', `${late.restart}, ${seen.stun.udp} UDP, ${lookups('stun')} DNS`, !seen.stun.udp && !lookups('stun'));
  note('VPN down', 'new call', `${late.fresh}, ${seen.newcall.udp} UDP, ${lookups('newcall')} DNS`, !seen.newcall.udp && !lookups('newcall'));
  note('VPN down', 'download from before', `${late.download}, at the server: ${streams.stream ? 'OPEN' : 'closed'}`, !streams.stream);
  for (const w of workers) note('VPN down', `${w} from before asks again`, `${seen[w].tcp} TCP`, !seen[w].tcp);
  await x.b.close();
  console.table(out);
  return out;
}

// ---------------- the first page after a start ----------------
/** A profile that was set up and closed with the VPN confirmed; from now on the lookup gets no answer. */
async function closedProfile() {
  const dir = copyOf(source);
  const x = await prepare(dir);
  await sleep(11000); // the browser writes its settings down every ten seconds
  await x.b.close();
  exit = null;
  return { dir, id: x.id };
}
async function starts() {
  const n = Number(rest[0]) || 10;
  await listen('first');
  const { dir, id } = await closedProfile();
  const link = `${at('first')}/`;
  const out = [];
  for (const kind of ['clicked link', 'start page', 'restored tab', 'opened later']) {
    const prof = copyOf(dir);
    if (kind === 'start page' || kind === 'restored tab') {
      const b = start(prof);
      const s = await b.open(`${brand}://settings/`, 1500);
      const pref = (k, v) => b.run(s, `new Promise((r) => chrome.settingsPrivate.setPref(${JSON.stringify(k)}, ${JSON.stringify(v)}, '', r))`);
      if (kind === 'start page') await pref('session.startup_urls', [link]);
      await pref('session.restore_on_startup', kind === 'start page' ? 4 : 1);
      await sleep(1500);
      await b.close();
    }
    for (const alibi of [false, true]) {
      const r = { browser: name, start: kind, Alibi: alibi ? 'on' : 'off (control)', tries: n, 'lookup left': 0, 'connection left': 0, 'request left': 0, 'then held back': 0 };
      for (let i = 0; i < n; i++) {
        const p = copyOf(prof);
        if (kind === 'restored tab') {
          const o = start(p, ['--disable-extensions']);
          await o.open(link, 1500);
          await o.close();
          await sleep(2500); // Edge keeps hold of its profile for a while
        }
        reset();
        const b = start(p, [...(alibi ? [] : ['--disable-extensions']), ...(kind === 'clicked link' ? [link] : []), ...(kind === 'restored tab' && brand === 'edge' ? ['--restore-last-session'] : [])]); // Edge doesn't take that setting from a script
        await b.send('Browser.getVersion');
        if (kind === 'opened later') await b.open(link, 0);
        await sleep(1500);
        if (lookups('first.')) r['lookup left']++;
        if (seen.first.tcp) r['connection left']++;
        if (seen.first.http) r['request left']++;
        if (alibi && seen.first.http) {
          await sleep(2500);
          const own = await b.open(`chrome-extension://${id}/backup.html`, 600);
          if (await b.run(own, "chrome.storage.session.get('early').then((e) => !!(e.early && e.early.hosts.length))").catch(() => false)) r['then held back']++;
        }
        await b.close();
        drop(p);
      }
      out.push(r);
    }
  }
  console.table(out);
  return out;
}

// ---------------- while Alibi itself is replaced ----------------
async function restart() {
  await listen('home');
  const x = await prepare(copyOf(source));
  await sleep(6000); // Alibi has just been reloaded, and looks for pages from before that for 5 s
  const page = await x.b.open(at('home'));
  await x.b.run(page, `var n, zero = () => { n = { tried: 0, answered: 0, refused: 0 }; }; zero();
    setInterval(() => { const m = n; m.tried++; fetch('/?' + Math.random(), { cache: 'no-store' }).then(() => { m.answered++; }, () => { m.refused++; }); }, 15); 1`);
  await x.b.send('Page.bringToFront', {}, page);
  const out = [];
  const during = async (phase, act) => {
    await sleep(300);
    reset();
    // Alibi takes the page away after its restart: keep the last count, and start a new page for the next phase
    if (await x.b.run(page, 'typeof n') === 'undefined') {
      out.push({ browser: name, phase, tried: 0, answered: 0, refused: 0, 'server saw': 0, page: 'taken away' });
      return;
    }
    await x.b.run(page, 'zero()');
    let r;
    let gone = false;
    const look = setInterval(() => { x.b.run(page, 'typeof n === "undefined" ? null : n').then((v) => { if (v) r = v; else gone = true; }, () => {}); }, 20);
    await act();
    clearInterval(look);
    await sleep(100);
    out.push({ browser: name, phase, ...r, 'server saw': seen.home.http, page: gone ? 'taken away' : 'still there' });
  };
  await during('VPN up (control)', () => sleep(2000));
  await moveTo(x, HOME);
  await during('VPN down', () => sleep(2000));
  await during('VPN down, Alibi reloaded', async () => {
    await x.b.run(x.list, `new Promise((r) => { chrome.developerPrivate.reload('${x.id}', { failQuietly: true }, () => r(1)); setTimeout(r, 3000); })`);
    await sleep(4000);
  });
  await during('afterwards', () => sleep(2000));
  await x.b.close();
  console.table(out);
  return out;
}

// ---------------- many cold starts ----------------
/** For a start that went another way: what Alibi and the browser say about it. */
const STATE = `(async () => {
  const { exitConfirmed, heldTabs, early } = await chrome.storage.session.get(null);
  const { status } = await chrome.storage.local.get('status');
  const tabs = await Promise.all((await chrome.tabs.query({})).map(async (t) => [t.url, t.status,
    await chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => performance.timeOrigin }).then((r) => r[0].result, (e) => e.message)]));
  return JSON.stringify({ now: Date.now(), exitConfirmed, heldTabs, early, reason: status.reason, at: status.at, connection: status.connection, errors: status.errors, tabs });
})()`;
async function cold() {
  const [n, parallel] = [Number(rest[0]) || 100, Number(rest[1]) || 6];
  const { dir, id } = await closedProfile();
  const hits = new Map();
  const first = new Map();
  const server = http.createServer((q, r) => {
    hits.set(q.url, (hits.get(q.url) || 0) + 1);
    if (!first.has(q.url)) first.set(q.url, Date.now());
    r.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    r.end('<title>cold</title>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const link = `http://home.${ZONE}:${server.address().port}`;
  await listen('second'); // a page opened 1.3 s after the start: not even a connection may leave
  const out = { browser: name, starts: 0, 'clicked link left': 0, 'of these, found and held back': 0, 'ms until then, middle': 0, 'ms until then, longest': 0, 'second page: connections': 0, 'second page: lookups': 0, odd: [] };
  const took = [];
  let next = 0;
  await Promise.all(Array.from({ length: parallel }, async () => {
    const prof = copyOf(dir);
    while (next < n) {
      const i = next++;
      const b = start(prof, [`${link}/a${i}`]);
      try {
        await b.send('Browser.getVersion');
        await sleep(1300);
        await b.open(`${at('second')}/b${i}`, 300);
        out.starts++;
        const left = hits.get(`/a${i}`) || 0;
        if (left) {
          out['clicked link left']++;
          const own = await b.open(`chrome-extension://${id}/backup.html`, 300);
          let found = 0;
          for (let k = 0; k < 50 && !found; k++) {
            found = await b.run(own, "chrome.storage.session.get('early').then((e) => (e.early ? e.early.at : 0))").catch(() => 0);
            if (!found) await sleep(300);
          }
          await sleep(300);
          if (found && hits.get(`/a${i}`) === left) {
            out['of these, found and held back']++;
            took.push(found - first.get(`/a${i}`));
          }
          else out.odd.push({ start: i, found: !!found, requests: hits.get(`/a${i}`), state: await b.run(own, STATE).catch((e) => e.message) });
        }
      } catch (e) {
        out.odd.push({ start: i, error: e.message.split('\n')[0] });
      }
      await b.close();
      if (out.starts % 100 === 0) console.log(JSON.stringify({ ...out, odd: out.odd.length }));
    }
  }));
  server.close();
  took.sort((a, b) => a - b);
  out['ms until then, middle'] = took[took.length >> 1] || 0;
  out['ms until then, longest'] = took.at(-1) || 0;
  out['second page: connections'] = seen.second.tcp;
  out['second page: lookups'] = lookups('second.');
  console.log(JSON.stringify(out, null, 1));
  return out;
}

// ---------------- a real VPN extension ----------------
/**
 * Nothing is faked here. A page that was opened with the VPN on asks an outside server ten times a
 * second which address it sees, while you connect, switch and disconnect in the VPN extension.
 * Addresses are never printed or saved, only "home", "VPN 1", "VPN 2".
 * The requests are started from here, not by a timer in the page: the browser slows the timers of a
 * page it thinks is hidden to one a minute, and a reload of the page (Alibi reloads pages it can't
 * reach at a drop) would end them.
 */
async function vpn() {
  const [vpnExtension, minutes = 10] = rest;
  const whoSees = 'https://www.cloudflare.com/cdn-cgi/trace';
  const ipOf = (text) => (text.match(/^ip=(.+)$/m) || [])[1];
  const homeIp = ipOf(await (await fetch(whoSees)).text()); // this program doesn't use the extension's proxy
  const names = new Map([[homeIp, 'home']]);
  const nameOf = (ip) => { if (ip && !names.has(ip)) names.set(ip, `VPN ${names.size}`); return names.get(ip) || 'nothing'; };
  const b = start(copyOf(source), [`--load-extension=${vpnExtension}`, '--disable-features=DisableLoadExtensionCommandLineSwitch,msWindowTabManagerPublic']);
  const list = await b.open(`${brand}://extensions/`, 2500);
  const found = await b.run(list, 'new Promise((r) => chrome.developerPrivate.getExtensionsInfo({}, (l) => r(l.map((e) => [e.id, e.name]))))');
  const [id] = found.find(([, n]) => n.startsWith('Alibi')) || [];
  if (!id || found.length < 2) throw new Error(`both extensions are needed, found: ${found.map(([, n]) => n)}`);
  await b.run(list, `new Promise((r) => { chrome.developerPrivate.reload('${id}', { failQuietly: true }, () => r(1)); setTimeout(r, 4000); })`);
  await sleep(1500);
  await b.run(list, `new Promise((r) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: '${id}', userScriptsAccess: true }, () => r(1)))`);
  await sleep(1200);
  const own = await b.open(`chrome-extension://${id}/backup.html`);
  const ask = async (m) => {
    const r = await Promise.race([b.run(own, `chrome.runtime.sendMessage(${JSON.stringify(m)})`), sleep(3000).then(() => ({ error: 'no answer' }))]);
    if (!r.ok) throw new Error(r.error);
    return r.result;
  };
  await ask({ type: 'saveSettings', patch: { deferToBrave: false, home: { ip: homeIp, savedAt: 1 }, vpn: { type: 'extension' }, connection: { auto: false, onDrop: 'block', homeMatch: 'ip' } } });
  await ask({ type: 'refreshGeo' });
  const t0 = Date.now();
  const at = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s`;
  const events = [];
  const note = (what) => { events.push({ t: Date.now() - t0, what }); console.log(at(), what); };
  const total = { asked: 0, 'answered over the VPN': 0, 'refused or no answer': 0, 'LEAKED: the outside server saw home': 0, 'ms between the first and last of each leak': [] };
  let page = null;
  let last = {};
  let leak = null;
  note('ready: sign in to the VPN extension in this browser, connect, switch and disconnect');
  while (Date.now() - t0 < minutes * 60000) {
    const state = await ask({ type: 'getState' }).then((r) => r.status?.connection || {}, () => ({}));
    const now = `${state.state}${state.block ? ', blocked' : ''}`;
    if (now !== last.alibi) note(`Alibi: ${last.alibi = now}`);
    if (!page && state.state === 'vpn') {
      page = await b.open(whoSees, 2500);
      const p = page;
      const tick = setInterval(() => b.run(p, `(() => { window.log ??= []; const e = { t: Date.now(), ip: null }; log.push(e); (async () => {
        try { e.ip = ((await (await fetch(location.href, { cache: 'no-store', signal: AbortSignal.timeout(4000) })).text()).match(/^ip=(.+)$/m) || [])[1]; } catch {} e.done = Date.now(); })(); return 1; })()`)
        .catch(() => { if (page !== p) clearInterval(tick); }), 100);
      note('a page is open and asks an outside server which address it sees');
    }
    if (page) {
      const done = await b.run(page, '(window.log || []).filter((e) => e.done && !e.told && (e.told = true))').catch(() => { note('the page is gone'); page = null; return []; });
      for (const e of done) {
        const who = nameOf(e.ip);
        total.asked++;
        total[who === 'home' ? 'LEAKED: the outside server saw home' : who === 'nothing' ? 'refused or no answer' : 'answered over the VPN']++;
        if (who === 'home') leak = { from: leak?.from ?? e.t, to: e.done };
        else if (leak) { total['ms between the first and last of each leak'].push(leak.to - leak.from); leak = null; }
        if (who !== last.seen) note(`the server sees: ${last.seen = who}`);
      }
    }
    if (b.gone()) break;
    await sleep(100);
  }
  if (leak) total['ms between the first and last of each leak'].push(leak.to - leak.from);
  await b.close().catch(() => {});
  console.log(JSON.stringify(total, null, 1));
  return { ...total, events };
}

const modes = { matrix, calls, starts, restart, cold, vpn };
if (!modes[mode] || !exe || !source) {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).slice(0, 15).map((l) => l.slice(3)).join('\n'));
  process.exit(1);
}
let code = 0;
try {
  if (mode !== 'vpn') doh = await labServer();
  const result = await modes[mode]();
  if (flags.json) writeFileSync(flags.json, `${JSON.stringify({ browser: name, mode, result }, null, 1)}\n`);
} catch (e) {
  console.error(e);
  code = 1;
}
for (const c of [...copies]) drop(c);
process.exit(code);
