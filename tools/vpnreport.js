// Groups the results of tools/vpnlab.js runs, without mixing them, and prints every leak's raw timeline.
//
//   node tools/vpnreport.js <group name>=<result.json>[,<result.json>...] ...
//
// For each group: disconnects, how many let a request out at home, and the timings as median, p95,
// minimum and maximum. Times are ms. Rounds the lab could not stop are counted as their own group.

import { readFileSync } from 'node:fs';

const stats = (l) => {
  const v = l.filter((x) => x != null && !Number.isNaN(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const q = (p) => v[Math.min(v.length - 1, Math.ceil(p * v.length) - 1)];
  return { n: v.length, median: q(0.5), p95: q(0.95), min: v[0], max: v.at(-1) };
};
const show = (s) => (s ? `${s.median} / ${s.p95} / ${s.min} / ${s.max} (n ${s.n})` : '-');

function timings(r) {
  const tl = r['raw timeline, first second'] || [];
  const first = (re) => tl.find(([, w]) => re.test(w))?.[0] ?? null;
  const click = 0;
  const proxy = first(/^watcher: proxy change/);
  const started = first(/^browser: Alibi's background started/);
  const line = first(/^Alibi: background started/);
  const rule = first(/^Alibi: block rule in/);
  return {
    'click to proxy change': proxy == null ? null : proxy - click,
    'proxy change to block rule': proxy == null || rule == null ? null : rule - proxy,
    'browser starts the background to Alibi\'s first line': started == null || line == null ? null : line - started,
    'Alibi\'s first line to block rule': line == null || rule == null ? null : rule - line,
    'proxy change to first refused request': proxy == null || r['first refused request (sent)'] == null ? null : r['first refused request (sent)'] - r['disconnect clicked'] - proxy,
  };
}

const out = {};
for (const arg of process.argv.slice(2)) {
  const [name, files] = arg.split('=');
  const rounds = files.split(',').flatMap((f) => JSON.parse(readFileSync(f, 'utf8')).rounds.map((r) => ({ ...r, file: f })));
  const groups = new Map();
  for (const r of rounds) {
    const g = r.alibi === 'could not be stopped' ? `${name}: could not be stopped` : name;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  for (const [g, l] of groups) {
    const leaks = l.filter((r) => r['answered at home'] || (r['burst: answered at home (sent, ms after the click)'] || []).length);
    const t = l.map(timings);
    const keys = Object.keys(t[0]);
    out[g] = {
      disconnects: l.length,
      'with a request at home': leaks.length,
      'requests at home': l.reduce((n, r) => n + r['answered at home'], 0),
      'net log: page requests without the proxy': l[0]['net log: DIRECT for the server, started by the page'] === undefined ? 'no net log' : l.reduce((n, r) => n + (r['net log: DIRECT for the server, started by the page'] || []).length, 0),
      timings: Object.fromEntries(keys.map((k) => [k, stats(t.map((x) => x[k]))])),
      leaks: leaks.map((r) => ({ file: r.file.split(/[\\/]/).pop(), round: r.round, 'net log: page request without the proxy': r['net log: DIRECT for the server, started by the page'], 'net log: network stack switched': r['net log: proxy taken by the network stack'], 'raw timeline': (r['raw timeline, first second'] || []).filter(([x]) => x <= 300) })),
    };
  }
}

for (const [g, o] of Object.entries(out)) {
  console.log(`\n## ${g}: ${o['with a request at home']} of ${o.disconnects} disconnects let a request out at home (net log: ${o['net log: page requests without the proxy']})`);
  console.log('   median / p95 / min / max');
  for (const [k, s] of Object.entries(o.timings)) console.log(`   ${k}: ${show(s)}`);
  for (const l of o.leaks) {
    console.log(`   leak ${l.file} round ${l.round}: stack switched ${l['net log: network stack switched'] ?? '-'}, page request without proxy ${JSON.stringify(l['net log: page request without the proxy'] ?? '-')}`);
    for (const [x, w] of l['raw timeline']) console.log(`      ${String(x).padStart(5)}  ${w}`);
  }
}
if (process.env.JSON_OUT) (await import('node:fs')).writeFileSync(process.env.JSON_OUT, `${JSON.stringify(out, null, 1)}\n`);
