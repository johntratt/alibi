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
