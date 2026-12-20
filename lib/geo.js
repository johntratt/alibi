/**
 * VPN exit-node discovery.
 *
 * Requests made by the extension service worker follow the browser's proxy settings
 * (VPN extensions) and the OS routing table (VPN apps), so these endpoints report the
 * VPN exit IP — not the real one. Verify in the popup that the shown IP matches your
 * VPN client.
 *
 * Default ("offline"): one request to an IP echo that returns nothing but the IP, then the
 * country comes from the bundled DB-IP Lite table and the timezone/location from the IANA
 * zone table (lib/geoip.js). The full geo-IP services (ipwho.is, ipapi.co) are optional.
 *
 * No cookies/credentials are sent. Only the endpoint the user enabled is contacted.
 */
import { parseGeoDb, lookupCountry, locateCountry } from './geoip.js';

// IP echo services: the response is the caller's IP (Cloudflare's trace also has its own
// country guess, used only when the bundled table is missing or has no entry).
const ECHO = [
  {
    key: 'cloudflare',
    url: 'https://www.cloudflare.com/cdn-cgi/trace',
    async read(r) {
      const kv = {};
      for (const line of (await r.text()).split('\n')) {
        const i = line.indexOf('=');
        if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1).trim();
      }
      // warp: the request came through Cloudflare's own VPN
      return { ip: kv.ip, loc: kv.loc && kv.loc !== 'XX' && kv.loc !== 'T1' ? kv.loc : null, warp: /^(on|plus)$/.test(kv.warp || '') };
    },
  },
  {
    key: 'ipify',
    url: 'https://api.ipify.org/?format=json',
    async read(r) {
      return { ip: (await r.json()).ip, loc: null };
    },
  },
];

const PROVIDERS = {
  ipwhois: {
    url: 'https://ipwho.is/?fields=ip,success,country_code,city,latitude,longitude,timezone,connection',
    parse(j) {
      if (j.success === false) throw new Error(j.message || 'ipwho.is failed');
      return {
        ip: j.ip,
        countryCode: j.country_code,
        city: j.city,
        lat: j.latitude,
        lon: j.longitude,
        timezone: j.timezone && j.timezone.id,
        org: j.connection && (j.connection.org || j.connection.isp),
      };
    },
  },
  ipapico: {
    url: 'https://ipapi.co/json/',
    parse(j) {
      if (j.error) throw new Error(j.reason || 'ipapi.co failed');
      return {
        ip: j.ip,
        countryCode: j.country_code || j.country,
        city: j.city,
        lat: j.latitude,
        lon: j.longitude,
        timezone: j.timezone,
        org: j.org,
      };
    },
  },
};

const PROVIDER_ORDER = ['ipwhois', 'ipapico'];

async function request(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r;
  } finally {
    clearTimeout(t);
  }
}

async function fetchJson(url) {
  return (await request(url)).json();
}

function validTimezone(tz) {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const tables = {};
const loadTable = (file) => (tables[file] = tables[file] || fetch(chrome.runtime.getURL(file))
  .then((r) => (r.ok ? r.arrayBuffer() : null))
  .then((b) => (b ? parseGeoDb(b) : null))
  .catch(() => null)
  .then((t) => { if (!t) delete tables[file]; return t; })); // try again next time
/** The bundled table of countries, or null when it can't be read. */
export const loadGeoDb = () => loadTable('data/geoip.bin');

/** Does this address belong to a company that rents out servers, where VPN exits stand? No network access. */
export async function isServerNetwork(ip) {
  return lookupCountry(await loadTable('data/vpn-nets.bin'), ip) === 'VP';
}

/** Only the exit IP, from the first IP echo that answers. */
export async function echoIp(timeoutMs = 8000) {
  const errors = [];
  for (const e of ECHO) {
    try {
      const r = await e.read(await request(e.url, timeoutMs));
      if (!r.ip) throw new Error('no ip in response');
      return { ...r, via: e.key };
    } catch (err) {
      errors.push(`${e.key}: ${err.message}`);
    }
  }
  throw new Error(errors.join('; '));
}

/**
 * The address as another company sees it. One wrong answer must not be enough to let sites through.
 * Null when it can't be reached: then there is only the first answer.
 */
export async function secondOpinion() {
  try {
    const r = await ECHO[1].read(await request(ECHO[1].url, 3000));
    return r.ip ? { ip: r.ip, countryCode: lookupCountry(await loadGeoDb(), r.ip) || '' } : null;
  } catch {
    return null;
  }
}

/**
 * The exit of the other address family. A VPN that only carries IPv4 leaves IPv6 on the home
 * connection, and one lookup can't show that. Cloudflare's own addresses force the family. Null
 * when this network has no such family (or it can't be reached).
 */
export async function echoOtherFamily(ip) {
  const host = ip.includes(':') ? '1.1.1.1' : '[2606:4700:4700::1111]';
  try {
    const r = await ECHO[0].read(await request(`https://${host}/cdn-cgi/trace`, 4000));
    if (!r.ip || r.ip.includes(':') === ip.includes(':')) return null; // a proxy chose for us
    return { ip: r.ip, countryCode: lookupCountry(await loadGeoDb(), r.ip) || r.loc || '', warp: r.warp };
  } catch {
    return null;
  }
}

/** Turn an IP into a location with the bundled data only (no network). */
export function locateOffline(db, ip, { zoneChoice = {}, loc = null } = {}) {
  let cc = lookupCountry(db, ip);
  let source = 'db-ip';
  if (!cc && loc) {
    cc = loc;
    source = 'cloudflare';
  }
  const place = cc ? locateCountry(cc, zoneChoice[cc]) : null;
  if (!place) return null;
  return { ip, ...place, org: null, provider: 'offline', source };
}

async function lookupOnline(preferred) {
  const order = [preferred, ...PROVIDER_ORDER.filter((p) => p !== preferred)];
  const errors = [];
  for (const key of order) {
    const p = PROVIDERS[key];
    if (!p) continue;
    try {
      const info = p.parse(await fetchJson(p.url));
      if (!info.ip) throw new Error('no ip in response');
      if (!validTimezone(info.timezone)) info.timezone = null;
      return { ...info, provider: key, checkedAt: Date.now(), stale: false };
    } catch (e) {
      errors.push(`${key}: ${e.message}`);
    }
  }
  throw new Error(errors.join('; '));
}

/**
 * @param {string} preferred 'offline' (default) | 'ipwhois' | 'ipapico'
 * @param {object} opts { zoneChoice: {CC: zone}, onlineFallback: boolean }
 *   onlineFallback: in offline mode, ask ipwho.is/ipapi.co when the table has no entry or the
 *   country has several timezones and the user hasn't picked one.
 * @returns {Promise<{ip,countryCode,city,lat,lon,timezone,org,provider,checkedAt,stale,timezoneGuess?}>}
 */
/**
 * Manual country: the user says where the exit is. No network request at all, so no IP is known
 * (VPN-drop detection and the WebRTC exit-IP match can't work in this mode).
 */
export function manualExit(cc, zoneChoice = {}) {
  const place = cc && locateCountry(cc, zoneChoice[String(cc).toUpperCase()]);
  if (!place) throw new Error('Pick a country first');
  return { ip: '', ...place, org: null, provider: 'manual', source: 'manual', checkedAt: Date.now(), stale: false };
}

export async function lookupExit(preferred = 'offline', opts = {}) {
  if (preferred === 'manual') return manualExit(opts.manualCountry, opts.zoneChoice || {});
  if (preferred !== 'offline') return lookupOnline(preferred);
  const echo = await echoIp();
  const geo = locateOffline(await loadGeoDb(), echo.ip, { zoneChoice: opts.zoneChoice || {}, loc: echo.loc });
  if ((!geo || geo.timezoneGuess) && opts.onlineFallback) {
    try {
      const online = await lookupOnline('ipwhois');
      if (online.ip === echo.ip) return online;
    } catch { /* keep the offline answer */ }
  }
  if (!geo) throw new Error(`no location known for ${echo.ip}`);
  return { ...geo, via: echo.via, warp: echo.warp, checkedAt: Date.now(), stale: false };
}
