// Sites can have the browser itself report failed requests to a server (the NEL and Report-To headers). No blocking rule
// sees those, and most go out up to a minute later: from home, if the VPN dropped in between. A real server counts them.
import { execFileSync } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect, launch, enableUserScripts, seesVpn } from './fixtures.js';

const VPN = 'ip=185.94.192.217\nloc=BG\n';
const HOME = 'ip=198.51.100.9\nloc=GR\n';

/** The browser only listens to these headers over https, with a certificate it accepts. */
function certificate() {
  const dir = mkdtempSync(path.join(tmpdir(), 'alibi-cert-'));
  const [key, cert] = [path.join(dir, 'k.pem'), path.join(dir, 'c.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=lab.test', '-addext', 'subjectAltName=DNS:*.lab.test'],
    { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  const tls = { key: readFileSync(key), cert: readFileSync(cert) };
  rmSync(dir, { recursive: true, force: true });
  return { tls, pin: createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64') };
}

/** Failed requests, then the VPN drops. How many reports came before, how many after, and what is left of the site's own data? */
async function drop({ tls, pin }, forgets) {
  const reports = [];
  const server = https.createServer(tls, (q, r) => {
    if (q.url === '/fails') { q.socket.destroy(); return; }
    if (q.headers.host.startsWith('collect.')) {
      let body = '';
      q.on('data', (d) => { body += d; });
      q.on('end', () => {
        if (q.method === 'POST') for (const x of JSON.parse(body)) reports.push([Date.now(), x.type]);
        r.writeHead(200, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }).end();
      });
      return;
    }
    r.writeHead(200, { 'content-type': 'text/html', NEL: JSON.stringify({ report_to: 'g', max_age: 86400, failure_fraction: 1 }),
      'Report-To': JSON.stringify({ group: 'g', max_age: 86400, endpoints: [{ url: `https://collect.lab.test:${server.address().port}/r` }] }) }).end('<title>site</title>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const context = await launch('', ['--host-resolver-rules=MAP *.lab.test 127.0.0.1', `--ignore-certificate-errors-spki-list=${pin}`]);
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await enableUserScripts(context, worker.url().split('/')[2]);
    const exit = (answer) => worker.evaluate(async (x) => {
      globalThis.realFetch ||= globalThis.fetch;
      globalThis.fetch = async (u, o) => {
        if (!/cdn-cgi|ipify/.test(u)) return globalThis.realFetch(u, o);
        if (/\[|ipify/.test(u)) throw new TypeError('Failed to fetch');
        return new Response(x);
      };
      await globalThis.alibi.handle({ type: 'refreshGeo' });
      return (await globalThis.alibi.handle({ type: 'getState' })).status.connection;
    }, answer);
    await seesVpn(worker);
    await worker.evaluate(() => globalThis.alibi.handle({ type: 'saveSettings', patch: { home: { ip: '198.51.100.9', countryCode: 'GR' }, vpn: { type: 'system', provider: 'offline' }, connection: { auto: false, onDrop: 'block' } } }));
    await expect.poll(() => exit(VPN)).toMatchObject({ state: 'vpn', block: false });
    await expect.poll(() => worker.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules()).some((r) => r.id === 3003))).toBe(true); // lifted last
    if (!forgets) await worker.evaluate(() => { chrome.browsingData.remove = async () => {}; });
    const page = await context.newPage();
    await page.goto(`https://site.lab.test:${server.address().port}/`);
    await page.evaluate(async () => {
      document.cookie = 'login=1; max-age=99999; secure';
      localStorage.setItem('kept', '1');
      for (let i = 0; i < 4; i++) {
        await fetch('/fails').catch(() => {});
        await new Promise((r) => { setTimeout(r, 200); });
      }
    });
    expect(await exit(HOME)).toMatchObject({ state: 'home', block: true });
    const since = Date.now() + 200; // what was on its way at that moment doesn't count
    await new Promise((r) => { setTimeout(r, 64_000); }); // the browser sends the rest after a minute
    return {
      before: reports.filter(([t]) => t <= since).length,
      after: reports.filter(([t]) => t > since).length,
      kept: await page.evaluate(() => [document.cookie, localStorage.getItem('kept')]),
    };
  } finally {
    await context.close();
    server.closeAllConnections();
    server.close();
  }
}

test('VPN drop: the browser sends no error reports for sites from home, and logins stay', async () => {
  test.setTimeout(150_000);
  const cert = certificate();
  const [without, withIt] = await Promise.all([drop(cert, false), drop(cert, true)]);
  // the test itself works: without it reports do arrive (Brave sends none at all)
  if (!/brave/i.test(process.env.ALIBI_BROWSER || '')) expect(without.after).toBeGreaterThan(0);
  expect(withIt.after).toBe(0);
  expect(withIt.kept).toEqual(['login=1', '1']);
});
