// Turns the raw results of tools/netlab.js into the tables of NETWORK_TESTS.md, and fails when a
// browser behaves differently from what is written down here.
//
//   npm run netreport            write the tables and check
//   npm run netreport -- --check only check
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const DOC = new URL('../NETWORK_TESTS.md', import.meta.url);
const BROWSERS = ['chromium', 'edge', 'brave'];
const load = (browser, mode) => {
  const f = new URL(`../test/results/${browser}-${mode}.json`, import.meta.url);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
const all = (mode) => BROWSERS.map((b) => [b, load(b, mode)]).filter(([, r]) => r);
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');

/** What each browser does by itself. A change here is news, good or bad. */
const KNOWN = {
  // name lookups that leave while blocked: the name only, no connection
  dns: { chromium: [], edge: ['form post', 'iframe', 'new window'], brave: [] },
  // never sent, also with the VPN up
  silent: { chromium: 0, edge: 0, brave: 4 },
  // does a page that comes with the browser start leave before any extension runs?
  // opening any page while blocked: does its name get looked up?
  openLookup: { chromium: false, edge: true, brave: false },
  // the test can't set a start page here
  noStartPage: ['edge'],
  startLeaves: { chromium: true, edge: true, brave: false },
};
const wrong = [];
const must = (ok, text) => { if (!ok) wrong.push(text); };

const parts = {
  matrix() {
    const got = all('matrix');
    for (const [b, { result }] of got) {
      const out = result.filter((r) => r['VPN down'] !== 'nothing');
      must(out.every((r) => r['VPN down'] === '1 DNS'), `${b}: more than a lookup got out: ${out.map((r) => `${r.channel} (${r['VPN down']})`).join(', ')}`);
      const names = out.map((r) => r.channel).sort();
      must(JSON.stringify(names) === JSON.stringify(KNOWN.dns[b]), `${b}: lookups got out for [${names}], known are [${KNOWN.dns[b]}]`);
      for (const r of result) if (/WebRTC/.test(r.channel)) must(/UDP|TCP/.test(r['VPN up']), `${b}: the control for ${r.channel} reached no server`);
      const silent = result.filter((r) => /^browser itself/.test(r['stopped by'])).length;
      must(silent === KNOWN.silent[b], `${b}: ${silent} channels are silent by themselves, known are ${KNOWN.silent[b]}`);
    }
    const short = (r) => (/^NOBODY/.test(r['stopped by']) ? 'Alibi stops the request, nobody the lookup' : r['stopped by'].replace('browser itself: silent with the VPN up too', 'browser: never sends it').replace('browser: setting changed by Alibi', 'browser, by a setting Alibi changes'));
    return table(['Channel', ...got.flatMap(([, r]) => [`${r.browser}: VPN up`, 'VPN down', 'Stopped by'])],
      got[0][1].result.map((row) => [row.channel, ...got.flatMap(([, r]) => { const x = r.result.find((y) => y.channel === row.channel); return [x['VPN up'], x['VPN down'] === 'nothing' ? 'nothing' : `**${x['VPN down']}**`, short(x)]; })]));
  },
  calls() {
    const got = all('calls');
    for (const [b, { result }] of got) for (const r of result) must(r.ok, `${b}: ${r.phase}, ${r.what}: ${r.result}`);
    return table(['When', 'What', ...got.map(([, r]) => r.browser)], got[0][1].result.map((row, i) => [row.phase, row.what, ...got.map(([, r]) => r.result[i].result)]));
  },
  starts() {
    const got = all('starts');
    const rows = [];
    for (const [b, { browser, result }] of got) {
      for (const r of result) {
        if (r.start === 'start page' && KNOWN.noStartPage.includes(b)) {
          if (r.Alibi === 'on') rows.push([browser, r.start, 'not tested', ...Array(5).fill('')]);
          continue;
        }
        const on = r.Alibi === 'on';
        if (on && r.start === 'opened later') must(!r['request left'] && !r['connection left'] && (KNOWN.openLookup[b] || !r['lookup left']), `${b}: a page opened after the start got out`);
        if (on && !KNOWN.startLeaves[b]) must(!r['request left'], `${b}: ${r.start} left ${r['request left']} times, known is never`);
        if (on) must(r['then held back'] === r['request left'], `${b}: ${r.start}: ${r['request left']} left, only ${r['then held back']} found afterwards`);
        if (!on) must(r['request left'] > 0, `${b}: the control for "${r.start}" sent nothing, so this row proves nothing`);
        rows.push([browser, r.start, r.Alibi, r.tries, r['lookup left'], r['connection left'], r['request left'], on ? r['then held back'] : '']);
      }
    }
    return table(['Browser', 'Start', 'Alibi', 'Tries', 'Lookup left', 'Connection left', 'Request left', 'Then taken away'], rows);
  },
  cold() {
    const got = all('cold');
    for (const [b, { result: r }] of got) {
      must(r.starts >= 1000, `${b}: only ${r.starts} starts`);
      must(!r.odd.length, `${b}: ${r.odd.length} starts went another way`);
      must(r['of these, found and held back'] === r['clicked link left'], `${b}: ${r['clicked link left']} first pages left, ${r['of these, found and held back']} found`);
      must(!r['second page: connections'] && (KNOWN.openLookup[b] || !r['second page: lookups']), `${b}: the second page got out`);
      if (!KNOWN.startLeaves[b]) must(!r['clicked link left'], `${b}: ${r['clicked link left']} first pages left, known is none`);
    }
    const line = (title, f) => [title, ...got.map(([, { result }]) => f(result))];
    return table(['', ...got.map(([, r]) => r.browser)], [
      line('Cold starts with a clicked link, VPN not confirmed', (r) => r.starts),
      line('The link was requested before Alibi could block', (r) => r['clicked link left']),
      line('Of these: found by Alibi and taken away', (r) => r['of these, found and held back']),
      line('Time until then, middle / longest', (r) => (r['clicked link left'] ? `${r['ms until then, middle']} / ${r['ms until then, longest']} ms` : '–')),
      line('Second page, opened 1.3 s after the start: connections / lookups', (r) => `${r['second page: connections']} / ${r['second page: lookups']}`),
      line('Starts that went another way', (r) => r.odd.length),
    ]);
  },
  restart() {
    const got = all('restart');
    for (const [b, { result }] of got) {
      const at = (p) => result.find((r) => r.phase === p);
      must(at('VPN up (control)').answered > 0, `${b}: the control sent nothing`);
      must(at('VPN down')['server saw'] === 0, `${b}: requests got out before the reload`);
      must(at('afterwards')['server saw'] === 0, `${b}: requests got out after the reload`);
    }
    return table(['Phase', ...got.map(([, r]) => `${r.browser}: tried / reached the server`)], got[0][1].result.map((row, i) => [row.phase, ...got.map(([, r]) => { const x = r.result[i]; return x.tried ? `${x.tried} / ${x['server saw']}${x.page === 'taken away' ? ', then Alibi took the page away' : ''}` : 'page is gone'; })]));
  },
};

let doc = existsSync(DOC) ? readFileSync(DOC, 'utf8') : '';
for (const [id, make] of Object.entries(parts)) {
  if (!all(id).length) { wrong.push(`no results for "${id}"`); continue; }
  if (all(id).length < BROWSERS.length) wrong.push(`"${id}" was not run in every browser`);
  const text = make();
  const [from, to] = [`<!-- ${id} -->`, `<!-- /${id} -->`];
  if (doc.includes(from)) doc = `${doc.slice(0, doc.indexOf(from) + from.length)}\n${text}\n${doc.slice(doc.indexOf(to))}`;
  else wrong.push(`NETWORK_TESTS.md has no place for "${id}"`);
}
if (!process.argv.includes('--check')) writeFileSync(DOC, doc);
console.log(wrong.length ? wrong.map((w) => `  x ${w}`).join('\n') : 'Every browser behaved as written down.');
process.exit(wrong.length ? 1 : 0);
