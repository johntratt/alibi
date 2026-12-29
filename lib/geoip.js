/**
 * Offline geo-IP: exit IP -> country (bundled DB-IP Lite table) -> timezone + approximate
 * location (IANA zone.tab). No network access here; see tools/update-geoip.js for the data.
 */
import { ZONES } from './zones-data.js';

// Most populous zone of countries that have several (zone.tab order is not by population).
const PRIMARY_ZONE = {
  US: 'America/New_York', CA: 'America/Toronto', MX: 'America/Mexico_City', BR: 'America/Sao_Paulo',
  AR: 'America/Argentina/Buenos_Aires', CL: 'America/Santiago', EC: 'America/Guayaquil', CO: 'America/Bogota',
  RU: 'Europe/Moscow', UA: 'Europe/Kyiv', KZ: 'Asia/Almaty', UZ: 'Asia/Tashkent', CN: 'Asia/Shanghai',
  MN: 'Asia/Ulaanbaatar', ID: 'Asia/Jakarta', MY: 'Asia/Kuala_Lumpur', AU: 'Australia/Sydney',
  NZ: 'Pacific/Auckland', ES: 'Europe/Madrid', PT: 'Europe/Lisbon', DE: 'Europe/Berlin', CY: 'Asia/Nicosia',
  CD: 'Africa/Kinshasa', GL: 'America/Nuuk', PF: 'Pacific/Tahiti', KI: 'Pacific/Tarawa', FM: 'Pacific/Pohnpei',
  MH: 'Pacific/Majuro', PG: 'Pacific/Port_Moresby', PS: 'Asia/Hebron', VN: 'Asia/Ho_Chi_Minh', NL: 'Europe/Amsterdam',
  DK: 'Europe/Copenhagen', FR: 'Europe/Paris', GB: 'Europe/London', IT: 'Europe/Rome', NO: 'Europe/Oslo',
  UM: 'Pacific/Midway', AQ: 'Antarctica/McMurdo',
};

const NONE = 255;

/** Parse data/geoip.bin (see tools/update-geoip.js for the format). */
export function parseGeoDb(buffer) {
  const v = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer, buffer.byteOffset || 0, buffer.byteLength);
  const magic = String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3));
  if (magic !== 'AGEO' || v.getUint8(4) !== 1) throw new Error('not an Alibi geo-IP file');
  let o = 5;
  const nc = v.getUint16(o); o += 2;
  const countries = [];
  for (let i = 0; i < nc; i++) { countries.push(String.fromCharCode(v.getUint8(o), v.getUint8(o + 1))); o += 2; }
  const n4 = v.getUint32(o); o += 4;
  const s4 = new Uint32Array(n4);
  for (let i = 0; i < n4; i++) { s4[i] = v.getUint32(o); o += 4; }
  const c4 = new Uint8Array(v.buffer, v.byteOffset + o, n4); o += n4;
  const n6 = v.getUint32(o); o += 4;
  const hi6 = new Uint32Array(n6);
  const lo6 = new Uint32Array(n6);
  for (let i = 0; i < n6; i++) { hi6[i] = v.getUint32(o); lo6[i] = v.getUint32(o + 4); o += 8; }
  const c6 = new Uint8Array(v.buffer, v.byteOffset + o, n6);
  return { countries, s4, c4, hi6, lo6, c6 };
}

function ipv4(s) {
  const p = String(s).split('.');
  if (p.length !== 4) return null;
  let n = 0;
  for (const x of p) {
    if (!/^\d{1,3}$/.test(x) || +x > 255) return null;
    n = n * 256 + +x;
  }
  return n;
}

/** Upper 64 bits of an IPv6 address as [hi32, lo32], or null. */
function ipv6(s) {
  s = String(s).split('%')[0];
  if (!s.includes(':')) return null;
  const v4tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4tail) {
    const n = ipv4(v4tail[1]);
    if (n === null) return null;
    s = s.slice(0, -v4tail[1].length) + ((n >>> 16) & 0xffff).toString(16) + ':' + (n & 0xffff).toString(16);
  }
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail === undefined ? null : tail ? tail.split(':') : [];
  const g = t === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  if (g.length !== 8 || g.some((x) => !/^[0-9a-f]{1,4}$/i.test(x))) return null;
  const n = g.map((x) => parseInt(x, 16));
  return [((n[0] << 16) | n[1]) >>> 0, ((n[2] << 16) | n[3]) >>> 0];
}

/** Country code for an IP address, or null. */
export function lookupCountry(db, ip) {
  if (!db) return null;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(String(ip));
  if (mapped) return lookupCountry(db, mapped[1]);
  const a = ipv4(ip);
  let i = -1;
  let c;
  if (a !== null) {
    let lo = 0;
    let hi = db.s4.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (db.s4[mid] <= a) { i = mid; lo = mid + 1; } else hi = mid - 1;
    }
    c = i >= 0 ? db.c4[i] : NONE;
  } else {
    const k = ipv6(ip);
    if (!k) return null;
    let lo = 0;
    let hi = db.hi6.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const le = db.hi6[mid] < k[0] || (db.hi6[mid] === k[0] && db.lo6[mid] <= k[1]);
      if (le) { i = mid; lo = mid + 1; } else hi = mid - 1;
    }
    c = i >= 0 ? db.c6[i] : NONE;
  }
  return c === NONE || c === undefined ? null : db.countries[c] || null;
}

/** All timezones of a country: [{ zone, lat, lon, city }] (primary first). */
export function zonesFor(cc) {
  const list = ZONES[String(cc || '').toUpperCase()] || [];
  const primary = PRIMARY_ZONE[String(cc || '').toUpperCase()];
  const out = list.map(([zone, lat, lon]) => ({ zone, lat, lon, city: cityOf(zone) }));
  out.sort((x, y) => (x.zone === primary ? -1 : y.zone === primary ? 1 : x.city.localeCompare(y.city)));
  return out;
}

function cityOf(zone) {
  return String(zone || '').split('/').pop().replace(/_/g, ' ');
}

/** Do these zones show the same time, this year and the next? Then it makes no difference which one it is. */
const alike = new Map(); // country -> answer
function sameClock(cc, zones) {
  const year = new Date().getUTCFullYear();
  const key = `${cc}${year}`;
  if (!alike.has(key)) {
    const read = zones.map(({ zone }) => new Intl.DateTimeFormat('en-US', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' }));
    let same = true;
    for (let t = Date.UTC(year, 0, 1); same && t < Date.UTC(year + 2, 0, 1); t += 7 * 86400000) {
      const first = read[0].format(t);
      same = read.every((f) => f.format(t) === first);
    }
    alike.set(key, same);
  }
  return alike.get(key);
}

/**
 * Location of a country from the timezone table.
 * @param cc     country code
 * @param chosen zone the user picked for this country (countries with several zones), optional
 * @returns {{countryCode, timezone, lat, lon, city, zoneCount, timezoneGuess}} or null
 */
export function locateCountry(cc, chosen) {
  const zones = zonesFor(cc);
  if (!zones.length) return null;
  const z = zones.find((x) => x.zone === chosen) || zones[0];
  const guess = zones.length > 1 && z.zone !== chosen;
  const same = guess && sameClock(String(cc).toUpperCase(), zones);
  return {
    countryCode: String(cc).toUpperCase(),
    timezone: z.zone,
    lat: z.lat,
    lon: z.lon,
    city: zones.length > 1 && !same ? z.city : null,
    zoneCount: zones.length,
    // several clocks and the user hasn't picked one: the timezone is our best guess
    timezoneGuess: guess && !same,
  };
}
