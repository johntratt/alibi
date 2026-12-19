// The browser's own record of its network (--log-net-log), read line by line.
//
//   node tools/netlog.js <result.json of tools/vpnlab.js> <its net log>   adds the net log to a saved run
//
// Read line by line (a long run writes hundreds of MB). What it adds, independent of the page and of Alibi:
//   - when the network stack itself took the new proxy setting (PROXY_CONFIG_CHANGED)
//   - every connection decision for the measured server that went DIRECT, without the proxy, and who
//     started the request. A request that Alibi's rules blocked never gets that far, so each one from the
//     page is a request that went out at home. Extensions' own requests (Alibi's and the VPN's exit checks)
//     are kept apart: Alibi lets its own check out on purpose, that's how it sees the drop.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';

export async function readNetlog(file, host) {
  if (!existsSync(file) || !statSync(file).size) return null;
  const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  let offset = 0;
  let ids = {};
  const urls = new Map(); // stream job source -> host
  const owner = new Map(); // stream job source -> request source
  const initiator = new Map(); // request source -> who started it
  const decided = [];
  const out = { proxyChanges: [], direct: [], directByExtensions: [], viaProxy: [] };
  let first = true;
  for await (const line of lines) {
    if (first) {
      first = false;
      const c = JSON.parse(`${line.replace(/,\s*$/, '')}}`).constants;
      offset = Number(c.timeTickOffset);
      ids = { changed: c.logEventTypes.PROXY_CONFIG_CHANGED, job: c.logEventTypes.HTTP_STREAM_JOB_CONTROLLER, resolved: c.logEventTypes.PROXY_RESOLUTION_SERVICE_RESOLVED_PROXY_LIST };
      continue;
    }
    if (line.includes('"initiator":')) {
      const e = JSON.parse(line.replace(/,$/, ''));
      if (e.source?.type === 1 && e.params?.initiator) initiator.set(e.source.id, e.params.initiator);
      continue;
    }
    const m = line.match(/"time":"(\d+)","type":(\d+)\},?$/);
    if (!m) continue;
    const type = Number(m[2]);
    if (line.includes('"source_dependency":{"id":') && line.includes(',"type":1}')) {
      const e = JSON.parse(line.replace(/,$/, ''));
      if (e.params?.source_dependency?.type === 1 && !owner.has(e.source.id)) owner.set(e.source.id, e.params.source_dependency.id);
    }
    if (type !== ids.changed && type !== ids.job && type !== ids.resolved) continue;
    const e = JSON.parse(line.replace(/,$/, ''));
    const t = Number(e.time) + offset;
    if (type === ids.changed) out.proxyChanges.push(t);
    else if (type === ids.job && e.params?.url) urls.set(e.source.id, new URL(e.params.url).host);
    else if (type === ids.resolved && urls.get(e.source.id) === host) decided.push({ t, job: e.source.id, direct: /^DIRECT/.test(e.params?.proxy_info || '') });
  }
  out.decisions = decided.map((d) => ({ ...d, by: initiator.get(owner.get(d.job)) || null, request: owner.get(d.job) ?? null }));
  for (const d of decided) {
    const by = initiator.get(owner.get(d.job)) || '';
    if (!d.direct) out.viaProxy.push(d.t);
    else if (by.startsWith('chrome-extension://')) out.directByExtensions.push(d.t);
    else out.direct.push(d.t);
  }
  return out;
}

/**
 * Puts the net log next to each disconnect of a run. `t0` is the run's start on the wall clock; without it,
 * the run is lined up once, through the proxy changes the watcher saw. The browser's clock for the
 * net log and the wall clock drift apart by up to about 20 ms in 15 minutes, so these times are +-20 ms.
 */
export function attach(rounds, net, t0) {
  if (t0 == null) {
    // an older run without its start time: the one start that fits the watcher's times best
    const w = rounds.map((r) => r['proxy change (watcher)']).filter((x) => x != null);
    let best = null;
    for (const c of net.proxyChanges) {
      const s = c - w[0];
      const err = w.reduce((n, x) => n + Math.min(...net.proxyChanges.map((k) => Math.abs(k - (s + x)))), 0);
      if (!best || err < best.err) best = { s, err };
    }
    t0 = best?.s;
    if (t0 == null) return;
  }
  for (const r of rounds) {
    const c = r['disconnect clicked'] + t0;
    const near = (l) => l.filter((t) => t >= c - 100 && t < c + 8000).map((t) => t - c);
    r['net log: proxy taken by the network stack'] = near(net.proxyChanges)[0] ?? null;
    r['net log: DIRECT for the server, started by the page'] = near(net.direct);
    r['net log: DIRECT for the server, started by an extension'] = near(net.directByExtensions);
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const [resultFile, logFile] = process.argv.slice(2);
  const { readFileSync, writeFileSync } = await import('node:fs');
  const res = JSON.parse(readFileSync(resultFile, 'utf8'));
  const net = await readNetlog(logFile, 'www.cloudflare.com');
  attach(res.rounds, net, res.t0);
  res.netlog = 'added afterwards with tools/netlog.js';
  writeFileSync(resultFile, `${JSON.stringify(res, null, 1)}\n`);
  console.table(res.rounds.map((r) => ({ round: r.round, alibi: r.alibi, 'stack took proxy': r['net log: proxy taken by the network stack'], watcher: r['proxy change (watcher)'] - r['disconnect clicked'], 'block rule': r['block rule in'] - r['disconnect clicked'], 'page DIRECT': (r['net log: DIRECT for the server, started by the page'] || []).join(' '), 'extensions DIRECT': (r['net log: DIRECT for the server, started by an extension'] || []).join(' '), 'home (page)': r['home requests (sent, answered)'].map(([s]) => s - r['disconnect clicked']).join(' ') })));
}
