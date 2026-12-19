/**
 * Home / VPN / dropped: what the current exit means, and what Alibi should do about it.
 * Pure (no chrome.*), so the unit tests can cover every combination.
 */

/** The network part of an IPv6 address (first 64 bits): the rest changes all the time. */
const net6 = (ip) => {
  const [head, tail] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  return [...h, ...(tail === undefined ? [] : Array(Math.max(0, 8 - h.length - t.length)).fill('0')), ...t].slice(0, 4).map((x) => parseInt(x, 16)).join(':');
};
const sameIp = (a, b) => (a.includes(':') && b.includes(':') ? net6(a) === net6(b) : a === b);

/** Is this exit the user's saved home connection? */
export function isHome(geo, home, match = 'country') {
  if (!geo || !home) return false;
  // without both countries only the address can tell
  if (match === 'ip' || !home.countryCode || !geo.countryCode) return !!geo.ip && [home.ip, home.ip2].some((ip) => !!ip && sameIp(geo.ip, ip));
  return geo.countryCode.toUpperCase() === home.countryCode.toUpperCase();
}

/** Is the VPN meant to be on, and should sites be blocked when it isn't? Needs the home connection to compare with. */
export function isGuarded(settings) {
  const c = settings.connection || {};
  return !!settings.enabled && settings.vpn.type !== 'none' && settings.vpn.provider !== 'manual' && !c.auto && (c.onDrop || 'block') === 'block' && hasHome(settings);
}
const hasHome = (settings) => !!(settings.home && (settings.home.ip || settings.home.countryCode));

/** After this long without an answer, the last one says nothing about now. */
const maxAgeMs = (settings) => (2 * Math.max(1, Number(settings.vpn.checkMinutes) || 5) + 2) * 60_000;

/**
 * @param settings  full settings (uses vpn, connection, home)
 * @param geo       last exit lookup (or null). `unverified`: not confirmed since the browser started
 *                  or the network changed. `stale`: the last lookup failed. `other`: the exit of the
 *                  other address family (IPv6 next to IPv4), if there is one.
 * @param override  true when the user chose to continue without the VPN this time
 * @returns {{ state: string, spoof: boolean, dropped: boolean, block: boolean, leak?: string }}
 *   state:   'off' no VPN expected | 'manual' exit picked by hand | 'unguarded' no home connection
 *            saved, so a drop can't be told | 'unknown' not checked yet | 'stale' can't be checked |
 *            'vpn' confirmed | 'home' on the home connection
 *   spoof:   register the persona scripts
 *   dropped: the VPN is expected but the exit is home
 *   block:   block web requests from tabs: dropped, unknown or stale, with onDrop = 'block'
 *   leak:    'ipv6' | 'ipv4' when only that family bypasses the VPN
 */
export function connectionState(settings, geo, override = false, now = Date.now()) {
  const c = settings.connection || {};
  const is = (state, more = {}) => ({ state, spoof: true, dropped: false, block: false, ...more });
  if (settings.vpn.type === 'none') return is('off');
  if (settings.vpn.provider === 'manual' || (geo && geo.provider === 'manual')) return is('manual');
  if (!hasHome(settings)) return is('unguarded');
  const action = c.onDrop || 'block';
  const block = !c.auto && action === 'block' && !override;
  if (!geo || geo.unverified) return is('unknown', { block });
  if (geo.stale || (geo.checkedAt && now - geo.checkedAt > maxAgeMs(settings))) return is('stale', { block });
  const first = isHome(geo, settings.home, c.homeMatch);
  const second = isHome(geo.other, settings.home, c.homeMatch);
  if (!first && !second) return is('vpn');
  const leak = first && second ? {} : geo.other ? { leak: (first ? geo.ip : geo.other.ip).includes(':') ? 'ipv6' : 'ipv4' } : {};
  // Auto mode: the VPN is simply off, stay native.
  if (c.auto) return first ? is('home', { spoof: false }) : is('vpn', leak);
  // Otherwise the VPN was expected: it dropped, or lets one address family past.
  return is('home', { spoof: action !== 'pause', dropped: true, block, ...leak });
}

/** Network errors that usually mean the route changed (VPN up/down, proxy switched). */
export const ROUTE_ERRORS = [
  'net::ERR_NETWORK_CHANGED',
  'net::ERR_PROXY_CONNECTION_FAILED',
  'net::ERR_TUNNEL_CONNECTION_FAILED',
  'net::ERR_INTERNET_DISCONNECTED',
  'net::ERR_NAME_NOT_RESOLVED',
  'net::ERR_ADDRESS_UNREACHABLE',
  'net::ERR_CONNECTION_RESET',
];

/** After one of these the last answer can't be trusted any more, not even until the next check. */
export const DOUBT_ERRORS = ['net::ERR_NETWORK_CHANGED', 'net::ERR_PROXY_CONNECTION_FAILED', 'net::ERR_INTERNET_DISCONNECTED'];

/** How old the last exit check may be before opening the popup re-checks it. */
const POPUP_RECHECK_MS = 20_000;

/**
 * Should the exit be looked up again now? Only when following a VPN automatically (not off, not
 * picked by hand) and the last answer is older than `maxAgeMs` (or missing / marked stale).
 */
export function exitCheckDue(settings, geo, now, maxAgeMs = POPUP_RECHECK_MS) {
  if (!settings || !settings.enabled || settings.vpn.type === 'none' || settings.vpn.provider === 'manual') return false;
  if (!geo || geo.stale || !geo.checkedAt) return true;
  return now - geo.checkedAt >= maxAgeMs;
}

/**
 * A stable key for the browser's proxy setting, so repeated change events with the same value
 * (Chrome fires one per extension that touches it) don't trigger extra lookups.
 */
export function proxyKey(details) {
  if (!details) return '';
  const v = details.value || {};
  const pac = v.pacScript || {};
  const rules = v.rules ? JSON.stringify(v.rules) : '';
  return [details.levelOfControl || '', v.mode || '', pac.url || '', pac.data || '', rules].join('|');
}

/** After a proxy switch: look again once the new server has had time to connect. */
export const PROXY_RECHECK_DELAYS_MS = [1500, 6000];
