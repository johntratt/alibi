// Rebuild the bundled offline geo-IP data.
//
//   node tools/update-geoip.js [YYYY-MM]     -> data/ (committed, with hashes; updated by hand)
//   node tools/update-geoip.js --zones       -> lib/zones-data.js (committed)
//
// Sources
//  - DB-IP "IP to Country Lite" (https://db-ip.com/db/lite.php), CC BY 4.0: IP range -> country.
//  - DB-IP "IP to ASN Lite" (the same page), CC BY 4.0: IP range -> network.
//  - ipverse as-metadata (https://github.com/ipverse/as-metadata), CC0: what kind of network it is.
//  - IANA tz database zone.tab (public domain): country -> timezones with a representative location.
//
// Output
//  - data/geoip.bin        compact range table (format below), loaded by lib/geoip.js
//  - data/vpn-nets.bin     the same format: "VP" where servers are rented out, see vpn-networks.js
//  - data/geoip-meta.json  sources, month, licences, SHA-256 of everything
//  - lib/zones-data.js     { CC: [[zone, lat, lon], ...] } as an ES module (--zones)
//
// geoip.bin format (all integers big-endian):
//   "AGEO" u8 version=1
//   u16 nCountries, then nCountries x 2 ASCII bytes (index 255 = no country)
//   u32 n4, n4 x u32 range starts (sorted), n4 x u8 country index
//   u32 n6, n6 x (u32 hi, u32 lo) = upper 64 bits of the range start, n6 x u8 country index
// A range runs until the next start. Gaps between DB-IP ranges are stored as index 255.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLists, recordList } from './lists.js';
import { rentsServers } from './vpn-networks.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NONE = 255;

function monthArg() {
  const a = process.argv.slice(2).find((x) => /^\d{4}-\d{2}$/.test(x));
  if (a && /^\d{4}-\d{2}$/.test(a)) return a;
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function download(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'alibi-geoip-updater' } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export function ipv4ToInt(s) {
  const p = s.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !(x >= 0 && x <= 255))) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

/** Upper 64 bits of an IPv6 address as a BigInt. */
export function ipv6Hi64(s) {
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : null;
  let groups;
  if (t === null) groups = h;
  else groups = [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  if (groups.length !== 8) return null;
  let v = 0n;
  for (let i = 0; i < 4; i++) v = (v << 16n) | BigInt(parseInt(groups[i] || '0', 16));
  return v;
}

function buildTable(rows, toKey, next) {
  // rows: [start, end, cc] sorted by start; merge neighbours with the same country, fill gaps
  const out = [];
  let expected = null;
  for (const [s, e, cc] of rows) {
    if (expected !== null && s > expected && out[out.length - 1][1] !== NONE) out.push([expected, NONE]);
    const last = out[out.length - 1];
    if (!last || last[1] !== cc) out.push([s, cc]);
    expected = next(e);
  }
  if (expected !== null && expected !== false && out[out.length - 1][1] !== NONE) out.push([expected, NONE]);
  return out.map(([k, c]) => [toKey(k), c]);
}

/** Parse the DB-IP CSV text into merged range tables. */
export function parseCsv(csv) {
  const countries = [];
  const idx = new Map();
  const ccIndex = (cc) => {
    if (!/^[A-Z]{2}$/.test(cc) || cc === 'ZZ') return NONE;
    if (!idx.has(cc)) {
      idx.set(cc, countries.length);
      countries.push(cc);
    }
    return idx.get(cc);
  };
  const v4 = [];
  const v6 = [];
  for (const line of csv.split('\n')) {
    const [a, b, cc] = line.trim().split(',');
    if (!cc) continue;
    if (a.includes(':')) {
      const s = ipv6Hi64(a);
      const e = ipv6Hi64(b);
      if (s !== null && e !== null) v6.push([s, e, ccIndex(cc)]);
    } else {
      const s = ipv4ToInt(a);
      const e = ipv4ToInt(b);
      if (s !== null && e !== null) v4.push([s, e, ccIndex(cc)]);
    }
  }
  if (countries.length >= NONE) throw new Error('too many countries for u8 indices');
  v4.sort((x, y) => x[0] - y[0]);
  v6.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  const MAX64 = (1n << 64n) - 1n;
  const t4 = buildTable(v4, (k) => k, (e) => (e >= 0xffffffff ? false : e + 1));
  // Ranges finer than /64 collapse onto their /64 (a later entry with the same key wins).
  const t6 = [];
  for (const r of buildTable(v6, (k) => k, (e) => (e >= MAX64 ? false : e + 1n))) {
    if (t6.length && t6[t6.length - 1][0] === r[0]) t6[t6.length - 1] = r;
    else t6.push(r);
  }
  return { countries, t4, t6 };
}

/** Encode the tables into the geoip.bin format described at the top. */
export function encodeGeoDb({ countries, t4, t6 }) {
  const size = 5 + 2 + countries.length * 2 + 4 + t4.length * 5 + 4 + t6.length * 9;
  const buf = Buffer.alloc(size);
  let o = 0;
  buf.write('AGEO', o, 'ascii'); o += 4;
  buf.writeUInt8(1, o); o += 1;
  buf.writeUInt16BE(countries.length, o); o += 2;
  for (const cc of countries) { buf.write(cc, o, 'ascii'); o += 2; }
  buf.writeUInt32BE(t4.length, o); o += 4;
  for (const [k] of t4) { buf.writeUInt32BE(k, o); o += 4; }
  for (const [, c] of t4) { buf.writeUInt8(c, o); o += 1; }
  buf.writeUInt32BE(t6.length, o); o += 4;
  for (const [k] of t6) { buf.writeUInt32BE(Number(k >> 32n), o); buf.writeUInt32BE(Number(k & 0xffffffffn), o + 4); o += 8; }
  for (const [, c] of t6) { buf.writeUInt8(c, o); o += 1; }
  return buf;
}

export function parseZoneTab(text) {
  const zones = {};
  const coord = (s, degDigits) => {
    const sign = s[0] === '-' ? -1 : 1;
    const d = +s.slice(1, 1 + degDigits);
    const m = +s.slice(1 + degDigits, 3 + degDigits);
    const sec = s.length > 3 + degDigits ? +s.slice(3 + degDigits, 5 + degDigits) : 0;
    return Math.round(sign * (d + m / 60 + sec / 3600) * 100) / 100;
  };
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [cc, iso, tz] = line.split('\t');
    const m = /^([+-]\d+)([+-]\d+)$/.exec(iso);
    if (!m || !tz) continue;
    (zones[cc] = zones[cc] || []).push([tz, coord(m[1], 2), coord(m[2], 3)]);
  }
  return zones;
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** IP ranges of networks that rent out servers, in the same format as the countries: "VP" or nothing. */
export function networksCsv(asnCsv, metadata) {
  const yes = new Set(metadata.filter((x) => rentsServers(x.metadata || {})).map((x) => String(x.asn)));
  const out = [];
  for (const line of asnCsv.split('\n')) {
    const [from, to, asn] = line.trim().split(',');
    if (asn) out.push(`${from},${to},${yes.has(asn) ? 'VP' : 'ZZ'}`);
  }
  return out.join('\n');
}

/**
 * The tables are committed, and so are the hashes of what they were made from: what is tested is
 * what is released, and nothing is downloaded while a release is built. Run this by hand to update.
 * --asn FILE and --networks FILE use files that are there already.
 */
async function main() {
  if (process.argv.includes('--zones')) {
    await writeZones();
    return;
  }
  const given = (name) => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
  const get = async (file, url) => (file ? readFile(file) : download(url));
  const month = monthArg();
  const sources = {
    country: { name: 'DB-IP IP to Country Lite', license: 'CC BY 4.0', url: `https://download.db-ip.com/free/dbip-country-lite-${month}.csv.gz` },
    asn: { name: 'DB-IP IP to ASN Lite', license: 'CC BY 4.0', url: `https://download.db-ip.com/free/dbip-asn-lite-${month}.csv.gz` },
    networks: { name: 'ipverse as-metadata', license: 'CC0 1.0', url: `https://raw.githubusercontent.com/ipverse/as-metadata/${given('--commit') || 'master'}/as.json` },
  };
  const raw = {};
  for (const [k, s] of Object.entries(sources)) {
    raw[k] = await get(given(`--${k}`), s.url);
    s.sha256 = sha256(raw[k]);
  }
  const made = {
    'geoip.bin': parseCsv(gunzipSync(raw.country).toString('utf8')),
    'vpn-nets.bin': parseCsv(networksCsv(gunzipSync(raw.asn).toString('utf8'), JSON.parse(raw.networks.toString('utf8')))),
  };
  const files = {};
  await mkdir(path.join(ROOT, 'data'), { recursive: true });
  for (const [name, t] of Object.entries(made)) {
    const buf = encodeGeoDb(t);
    if (t.t4.length < 10_000) throw new Error(`${name}: only ${t.t4.length} ranges, something is wrong with the source`);
    await writeFile(path.join(ROOT, 'data', name), buf);
    files[name] = { sha256: sha256(buf), bytes: buf.length, ipv4Ranges: t.t4.length, ipv6Ranges: t.t6.length };
  }
  const meta = { month, files, sources };
  await writeFile(path.join(ROOT, 'data', 'geoip-meta.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(meta);
}

/** Are the committed tables the ones the hashes are about? Returns what's wrong, or ''. */
export async function checkData() {
  try {
    const { files } = JSON.parse(await readFile(path.join(ROOT, 'data', 'geoip-meta.json'), 'utf8'));
    for (const name of ['geoip.bin', 'vpn-nets.bin']) {
      if (sha256(await readFile(path.join(ROOT, 'data', name))) !== files[name].sha256) return `data/${name} isn't the file its hash is about`;
    }
    return checkLists();
  } catch (e) {
    return `data: ${e.message}`;
  }
}

/** lib/zones-data.js is committed; refresh it with --zones when the tz database changes. */
async function writeZones() {
  const from = 'https://data.iana.org/time-zones/tzdb/zone.tab';
  const table = await download(from);
  const zones = parseZoneTab(table.toString('utf8'));
  const js = '// Generated by tools/update-geoip.js --zones from the IANA tz database zone.tab (public domain).\n' +
    '// country -> [[timezone, latitude, longitude], ...] (representative location of each zone)\n' +
    'export const ZONES = ' + JSON.stringify(zones).replace(/\],"/g, '],\n"') + ';\n';
  await writeFile(path.join(ROOT, 'lib', 'zones-data.js'), js);
  recordList('lib/zones-data.js', from, table);
  console.log(`zones for ${Object.keys(zones).length} countries`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
