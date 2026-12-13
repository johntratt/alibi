/**
 * Home / VPN / dropped: what the current exit means, and what Alibi should do about it.
 * Pure (no chrome.*), so the unit tests can cover every combination.
 */

/** Is this exit the user's saved home connection? */
export function isHome(geo, home, match = 'country') {
  if (!geo || !home) return false;
  if (match === 'ip') return !!home.ip && geo.ip === home.ip;
  return !!home.countryCode && !!geo.countryCode && geo.countryCode.toUpperCase() === home.countryCode.toUpperCase();
}

/**
 * @param settings  full settings (uses vpn.type, connection, home)
 * @param geo       last exit lookup (may be stale or null)
 * @param override  true when the user chose to continue without the VPN this time
 * @returns {{ state: 'vpn'|'home'|'unknown'|'off', spoof: boolean, dropped: boolean, block: boolean }}
 *   spoof:   register the persona scripts
 *   dropped: the VPN is expected but the exit is home
 *   block:   block web requests from tabs (only while dropped, onDrop = 'block', no override)
 */
export function connectionState(settings, geo, override = false) {
  const c = settings.connection || {};
  const home = settings.home && (settings.home.ip || settings.home.countryCode) ? settings.home : null;
  if (settings.vpn.type === 'none' || !home) return { state: 'off', spoof: true, dropped: false, block: false };
  // no exit known, or picked by hand (no IP to compare): never call it a drop
  if (!geo || geo.provider === 'manual') return { state: 'unknown', spoof: true, dropped: false, block: false };
  const atHome = isHome(geo, home, c.homeMatch);
  if (!atHome) return { state: 'vpn', spoof: true, dropped: false, block: false };
  // At home. Auto mode: the VPN is simply off, stay native.
  if (c.auto) return { state: 'home', spoof: false, dropped: false, block: false };
  // Otherwise the VPN was expected: it dropped.
  const action = c.onDrop || 'block';
  if (override) return { state: 'home', spoof: action !== 'pause', dropped: true, block: false };
  return { state: 'home', spoof: action !== 'pause', dropped: true, block: action === 'block' };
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

/** How old the last exit check may be before opening the popup re-checks it. */
export const POPUP_RECHECK_MS = 20_000;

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
