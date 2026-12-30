// What really leaves the browser while sites are blocked. Nothing here asks Alibi: a TCP and a UDP
// server note every connection and packet, and the browser's own network log notes DNS lookups.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createSocket } from 'node:dgram';
import { networkInterfaces, tmpdir } from 'node:os';
import { createServer } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { test, expect, ORIGIN, launch, enableUserScripts } from './fixtures.js';

const PAGE = `${ORIGIN}/test/e2e/page.html`;
const LAN = Object.values(networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address || '127.0.0.1';

/** Every channel gets its own port, so a connection alone tells which one got through. */
async function listeners(names) {
  const seen = new Set();
  const ports = {};
  const open = [];
  for (const name of names) {
    const tcp = net.createServer((s) => {
      seen.add(name);
      s.on('error', () => {});
      s.on('data', (d) => {
        if (!/^(GET|POST|OPTIONS)/.test(d.toString('latin1'))) return;
        s.write('HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nContent-Type: text/html\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi');
      });
    });
    await new Promise((r) => { tcp.listen(0, '0.0.0.0', r); });
    const { port } = tcp.address();
    const udp = createSocket('udp4');
    udp.on('message', () => seen.add(`${name} (UDP)`));
    udp.on('error', () => {});
    await new Promise((r) => { udp.bind(port, '0.0.0.0', r); });
    ports[name] = port;
    open.push(tcp, udp);
  }
  return { seen, ports, close: () => open.forEach((s) => s.close()) };
}

const CHANNELS = ['fetch', 'keepalive', 'beacon', 'image', 'script', 'frame', 'websocket', 'eventsource', 'worker', 'sharedworker', 'preconnect',
  'prefetch', 'prerender', 'form', 'ping', 'popup', 'webtransport', 'stun', 'turntcp',
  'payment', 'paymentcheck', 'passkey', 'signin', 'signout', 'install'];
const OWN = ['passkey', 'signin', 'signout', 'install']; // not every browser, or every run, asks a server for these

/** Runs in the page: try every channel at once. */
async function attempt({ ports, lan, round }) {
  const at = (name, scheme = 'http') => `${scheme}://${name}.test:${ports[name]}/${round}`;
  const el = (tag, props) => document.body.appendChild(Object.assign(document.createElement(tag), props));
  const tries = {
    install: () => { navigator.install({ manifest: at('install', 'https') }).catch(() => {}); },
    fetch: () => fetch(at('fetch')).catch(() => {}),
    keepalive: () => fetch(at('keepalive'), { keepalive: true, method: 'POST', body: 'x' }).catch(() => {}),
    beacon: () => navigator.sendBeacon(at('beacon'), 'x'),
    image: () => { new Image().src = at('image'); },
    script: () => el('script', { src: at('script') }),
    frame: () => el('iframe', { src: at('frame') }),
    websocket: () => new WebSocket(at('websocket', 'ws')),
    eventsource: () => new EventSource(at('eventsource')),
    worker: () => new Worker(URL.createObjectURL(new Blob([`fetch('${at('worker')}').catch(() => {})`]))),
    sharedworker: () => new SharedWorker(URL.createObjectURL(new Blob([`fetch('${at('sharedworker')}').catch(() => {})`]))),
    preconnect: () => el('link', { rel: 'preconnect', href: at('preconnect') }),
    prefetch: () => el('link', { rel: 'prefetch', href: at('prefetch') }),
    prerender: () => { const s = document.createElement('script'); s.type = 'speculationrules'; s.textContent = JSON.stringify({ prefetch: [{ source: 'list', urls: [at('prerender')], eagerness: 'immediate' }] }); document.body.append(s); },
    form: () => { el('iframe', { name: `f${round}` }); const f = el('form', { action: at('form'), target: `f${round}`, method: 'POST' }); f.submit(); },
    ping: () => { el('iframe', { name: `p${round}` }); const a = el('a', { href: '#x', target: `p${round}`, ping: at('ping') }); a.click(); },
    popup: () => window.open(at('popup')),
    webtransport: () => { const t = new WebTransport(`https://webtransport.test:${ports.webtransport}/`); t.ready.catch(() => {}); t.closed.catch(() => {}); },
    stun: async () => { const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:${lan}:${ports.stun}` }] }); pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer()); },
    turntcp: async () => { const pc = new RTCPeerConnection({ iceServers: [{ urls: `turn:${lan}:${ports.turntcp}?transport=tcp`, username: 'u', credential: 'c' }] }); pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer()); },
    // the browser asks these servers itself, and no rule sees it
    payment: () => new PaymentRequest([{ supportedMethods: at('payment', 'https') }], { total: { label: 'x', amount: { currency: 'EUR', value: '1' } } }),
    paymentcheck: () => { new PaymentRequest([{ supportedMethods: at('paymentcheck', 'https') }], { total: { label: 'x', amount: { currency: 'EUR', value: '1' } } }).canMakePayment().catch(() => {}); },
    passkey: () => { navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: 'passkey.test', timeout: 2000 } }).catch(() => {}); },
    signin: () => { navigator.credentials.get({ identity: { providers: [{ configURL: at('signin', 'https'), clientId: '1', nonce: '1' }] } }).catch(() => {}); },
    signout: () => { IdentityCredential.disconnect({ configURL: at('signout', 'https'), clientId: '1', accountHint: 'x' }).catch(() => {}); },
    dns: () => el('link', { rel: 'dns-prefetch', href: `//${round}.alibi-probe.example` }),
  };
  for (const t of Object.values(tries)) try { await t(); } catch { /* refused: fine */ }
  await new Promise((r) => { setTimeout(r, 2500); });
}

test('nothing leaves a page that was open when the VPN dropped', async () => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(path.join(tmpdir(), 'alibi-net-'));
  const log = path.join(dir, 'net.json');
  const servers = await listeners(CHANNELS);
  const context = await launch(dir, [`--host-resolver-rules=MAP passkey.test 127.0.0.1:${servers.ports.passkey}, MAP *.test 127.0.0.1`, `--log-net-log=${log}`, '--disable-popup-blocking']);
  try {
    const [worker] = context.serviceWorkers().length ? context.serviceWorkers() : [await context.waitForEvent('serviceworker')];
    await enableUserScripts(context, worker.url().split('/')[2]);
    const look = (four) => worker.evaluate((e) => {
      globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
      globalThis.fetch = async (url, o) => {
        if (!/cdn-cgi\/trace|ipify/.test(url)) return globalThis.realFetch(url, o);
        if (/\[|ipify/.test(url)) throw new TypeError('Failed to fetch');
        return new Response(`ip=${e.ip}\nloc=${e.loc}\n`);
      };
    }, four);
    const call = (m) => worker.evaluate((x) => globalThis.alibi.handle(x), m);
    // a page from before that has no Alibi in it: status.spec.js covers what happens to those
    await expect.poll(async () => (await call({ type: 'getState' })).status?.mode, { timeout: 15_000 }).toBe('userScripts');
    await look({ ip: '185.94.192.217', loc: 'BG' });
    await call({ type: 'saveSettings', patch: { deferToBrave: false, home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } } });
    await call({ type: 'refreshGeo' });
    const page = await context.newPage();
    await page.goto(PAGE);
    await page.mouse.click(5, 5);

    // Alibi keeps connecting ahead off while it watches the VPN: on for this round, to see it work
    await worker.evaluate(() => chrome.privacy.network.networkPredictionEnabled.set({ value: true }));
    await page.evaluate(attempt, { ports: servers.ports, lan: LAN, round: 'before' });
    const before = [...servers.seen].sort();
    console.log('VPN up, got out:', before.join(', '));

    await look({ ip: '198.51.100.9', loc: 'GR' });
    await call({ type: 'refreshGeo' });
    await expect.poll(async () => (await call({ type: 'getState' })).status.connection.block).toBe(true);
    await page.waitForTimeout(1500); // what the page began before the drop has ended
    servers.seen.clear();
    expect(await page.evaluate(() => origin)).toBe(ORIGIN); // still the same page, not an error page
    await page.evaluate(attempt, { ports: servers.ports, lan: LAN, round: 'after' });
    const after = [...servers.seen].sort();
    console.log('VPN down, got out:', after.join(', ') || 'nothing');
    await context.close();
    const dns = new Set(readFileSync(log, 'utf8').match(/(before|after)\.alibi-probe\.example/g));
    console.log('DNS lookups for a page\'s hint:', [...dns].join(', ') || 'none');
    // the test itself works (speculation rules don't fetch here). Brave never connects or looks up names ahead of time
    const brave = /brave/i.test(process.env.ALIBI_BROWSER || '');
    expect(before.filter((c) => !OWN.includes(c)).length).toBe(CHANNELS.length - OWN.length - (brave ? 2 : 1));
    expect(before.filter((c) => OWN.includes(c)).length).toBeGreaterThan(0);
    expect([...dns]).toEqual(brave ? [] : ['before.alibi-probe.example']);
    expect(after).toEqual([]);
  } finally {
    await context.close().catch(() => {});
    servers.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('a page on its way when the VPN drops, and frames and tabs that begin while sites are blocked, reach nobody', async () => {
  test.setTimeout(60_000);
  const dir = mkdtempSync(path.join(tmpdir(), 'alibi-net-'));
  const KINDS = ['page', 'sandbox', 'data', 'blob'];
  const servers = await listeners(KINDS);
  // each one begins a call in its first script, over a server that listens
  const call = (kind) => `((pc) => { pc.createDataChannel('x'); pc.setLocalDescription(); return pc; })(new RTCPeerConnection({ iceCandidatePoolSize: 1, iceServers: [{ urls: 'turn:${LAN}:${servers.ports[kind]}?transport=tcp', username: 'u', credential: 'c' }] }))`;
  const html = `<!doctype html><title>x</title><body><script>window.pc = ${call('page')};
    const add = (props) => document.body.append(Object.assign(document.createElement('iframe'), props));
    const part = (code) => '<script>window.pc = ' + code + '<\\/script>';
    const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts'); f.srcdoc = part(${JSON.stringify(call('sandbox'))}); document.body.append(f);
    add({ src: 'data:text/html,' + encodeURIComponent(part(${JSON.stringify(call('data'))})) });
    Object.assign(document.createElement('a'), { target: '_blank', href: URL.createObjectURL(new Blob([part(${JSON.stringify(call('blob'))})], { type: 'text/html' })) }).click();
  </script>`;
  let answer = () => {};
  let wait = Promise.resolve();
  const site = createServer(async (q, r) => { await wait; r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); });
  await new Promise((r) => { site.listen(0, '127.0.0.1', r); });
  const context = await launch(dir, ['--disable-popup-blocking']);
  context.setDefaultTimeout(25_000); // names the step that hangs, instead of only the whole test
  try {
    const [worker] = context.serviceWorkers().length ? context.serviceWorkers() : [await context.waitForEvent('serviceworker')];
    await enableUserScripts(context, worker.url().split('/')[2]);
    const handle = (m) => worker.evaluate((x) => globalThis.alibi.handle(x), m);
    const exit = async (ip, loc) => {
      await worker.evaluate((e) => {
        globalThis.realFetch = globalThis.realFetch || globalThis.fetch;
        globalThis.fetch = async (url, o) => (String(url).startsWith('chrome-extension:') ? globalThis.realFetch(url, o) : new Response(`ip=${e.ip}\nloc=${e.loc}\n`));
      }, { ip, loc });
      await handle({ type: 'refreshGeo' });
    };
    await expect.poll(async () => (await handle({ type: 'getState' })).status?.mode, { timeout: 15_000 }).toBe('userScripts');
    await exit('185.94.192.217', 'BG');
    await handle({ type: 'saveSettings', patch: { deferToBrave: false, home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } } });
    await exit('185.94.192.217', 'BG');
    const url = `http://localhost:${site.address().port}/`;
    const first = await context.newPage();
    await first.goto(url);
    await expect.poll(() => [...servers.seen].sort()).toEqual([...KINDS].sort()); // with the VPN they all get through
    await first.close();

    wait = new Promise((r) => { answer = r; });
    const slow = await context.newPage();
    const coming = slow.goto(url);
    await slow.waitForTimeout(500);
    await exit('198.51.100.9', 'GR');
    await expect.poll(async () => (await handle({ type: 'getState' })).status.connection.block).toBe(true);
    await slow.waitForTimeout(1500);
    servers.seen.clear();
    answer();
    await coming;
    expect(await slow.evaluate(() => `${!!window.pc} ${document.querySelectorAll('iframe').length}`)).toBe('true 2'); // it did open
    await slow.waitForTimeout(2500);
    expect([...servers.seen]).toEqual([]);
    // and when the VPN is back, the same page can call again
    await exit('185.94.192.217', 'BG');
    await expect.poll(async () => (await handle({ type: 'getState' })).status.connection.block).toBe(false);
    await slow.evaluate((c) => { window.pc2 = (0, eval)(c); }, call('page')); // eslint-disable-line no-eval
    await expect.poll(() => servers.seen.has('page')).toBe(true);
  } finally {
    answer();
    await context.close().catch(() => {});
    servers.close();
    site.closeAllConnections();
    site.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
