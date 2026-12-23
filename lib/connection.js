/**
 * Home / VPN / dropped: what the current exit means, and what Alibi should do about it.
 * Pure (no chrome.*), so the unit tests can cover every combination.
 */

/** An IPv4 address written as an IPv6 one (::ffff:1.2.3.4), as IPv4. Anything else stays as it is. */
export function plainIp(ip) {
  const m = /^(?:::|(?:0{1,4}:){5})ffff:(?:(\d{1,3}(?:\.\d{1,3}){3})|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(ip || '');
  if (!m) return ip;
  if (m[1]) return m[1];
  const [a, b] = [parseInt(m[2], 16), parseInt(m[3], 16)];
  return [a >> 8, a & 255, b >> 8, b & 255].join('.');
}
/** The network part of an IPv6 address (first 64 bits): the rest changes all the time. */
const net6 = (ip) => {
  const [head, tail] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  return [...h, ...(tail === undefined ? [] : Array(Math.max(0, 8 - h.length - t.length)).fill('0')), ...t].slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':');
};
const sameIp = (x, y) => {
  const [a, b] = [plainIp(x), plainIp(y)];
  return a.includes(':') && b.includes(':') ? net6(a) === net6(b) : a === b;
};

/** Is this exit the user's saved home connection? Its exact address is, whatever `match` says. */
export function isHome(geo, home, match = 'country') {
  if (!geo || !home) return false;
  if (geo.ip && [home.ip, home.ip2].some((ip) => !!ip && sameIp(geo.ip, ip))) return true;
  // without both countries only the address can tell
  if (match === 'ip' || !home.countryCode || !geo.countryCode) return false;
  return geo.countryCode.toUpperCase() === home.countryCode.toUpperCase();
}
const hasHome = (settings) => !!(settings.home && (settings.home.ip || settings.home.countryCode));

/**
 * The network an address is in, the way a confirmed VPN is remembered: its servers share one.
 * IPv4 the first three numbers, IPv6 the first 64 bits.
 */
export function networkOf(given) {
  const ip = plainIp(given);
  if (!ip) return '';
  return ip.includes(':') ? `${net6(ip)}::/64` : `${ip.split('.').slice(0, 3).join('.')}.0/24`;
}

/**
 * Is this exit a VPN? Being away from home proves nothing: a hotel's Wi-Fi isn't home either. It
 * takes a sign of its own, found by the exit check (`proof`, see lib/geo.js and proxyProof below):
 *   'network'  the address belongs to a company that rents out servers, where VPN exits stand
 *   'warp'     Cloudflare says it came through its own VPN
 *   'proxy'    another extension sends the browser through a server
 * or the user said so once (`vpn.known`).
 */
export function isVpn(exit, settings) {
  if (!exit || !exit.ip) return false;
  return !!exit.proof || (settings.vpn.known || []).includes(networkOf(exit.ip));
}

/** Does Alibi expect the VPN to be on? Once it has seen one, or when it knows the home connection. */
export const expectsVpn = (settings) => hasHome(settings) || !!settings.vpn.seen;

/** Is the VPN meant to be on, and should sites be blocked when it isn't? */
export function isGuarded(settings) {
  const c = settings.connection || {};
  return !!settings.enabled && settings.vpn.type !== 'none' && settings.vpn.provider !== 'manual' && !c.auto && (c.onDrop || 'block') === 'block' && expectsVpn(settings);
}

/**
 * Did the user choose to browse without a VPN too ("VPN guard" off)? Nothing is blocked then and the
 * disguise stays on. Alibi still looks for the VPN, to match it as soon as it's there.
 */
export function browsesFreely(settings) {
  const c = settings.connection || {};
  return !!settings.enabled && settings.vpn.type !== 'none' && settings.vpn.provider !== 'manual' && !c.auto && c.onDrop === 'browse';
}

/** After this long without an answer, the last one says nothing about now. */
const maxAgeMs = (settings) => (2 * Math.max(1, Number(settings.vpn.checkMinutes) || 5) + 2) * 60_000;

/**
 * @param settings  full settings (uses vpn, connection, home)
 * @param geo       last exit lookup (or null). `unverified`: not confirmed since the browser started
 *                  or the network changed. `stale`: the last lookup failed. `other`: the exit of the
 *                  other address family (IPv6 next to IPv4), if there is one. `proof`: see isVpn.
 *                  `bare`: the connection this browser had without a VPN.
 * @param override  true when the user chose to continue without the VPN this time
 * @returns {{ state: string, spoof: boolean, dropped: boolean, block: boolean, leak?: string }}
 *   state:   'off' no VPN expected | 'manual' exit picked by hand | 'unguarded' no VPN recognised so
 *            far, and nothing to expect one | 'unknown' not checked yet | 'stale' can't be checked |
 *            'vpn' recognised, the only one that may be shown green | 'unproven' a VPN is expected,
 *            and nothing says this is one | 'home' on the home connection | 'novpn' no VPN, and that is
 *            fine: the user chose to browse without one too (onDrop = 'browse')
 *   spoof:   register the persona scripts
 *   dropped: the VPN is expected but the exit is home
 *   block:   block web requests from tabs: anything but 'vpn' while one is expected, with onDrop = 'block'
 *   leak:    'ipv6' | 'ipv4' when only that family bypasses the VPN
 */
export function connectionState(settings, geo, override = false, now = Date.now()) {
  const c = settings.connection || {};
  const is = (state, more = {}) => ({ state, spoof: true, dropped: false, block: false, ...more });
  if (settings.vpn.type === 'none') return is('off');
  if (settings.vpn.provider === 'manual' || (geo && geo.provider === 'manual')) return is('manual');
  const action = c.onDrop || 'block';
  const free = action === 'browse' && !c.auto;
  const expected = expectsVpn(settings) || free;
  const block = expected && !c.auto && action === 'block' && !override;
  if (!geo || geo.unverified) return is(expected ? 'unknown' : 'unguarded', { block });
  if (geo.stale || (geo.checkedAt && now - geo.checkedAt > maxAgeMs(settings))) return is(expected ? 'stale' : 'unguarded', { block });
  const atHome = (x) => !!x && (isHome(x, settings.home, c.homeMatch) || (!!x.bare && !isVpn(x, settings)));
  const first = atHome(geo);
  const second = atHome(geo.other);
  const family = (x) => ({ leak: x.ip.includes(':') ? 'ipv6' : 'ipv4' });
  if (free) {
    const [ok, okToo] = [isVpn(geo, settings) && !first, isVpn(geo.other, settings) && !second];
    if (ok && (okToo || !geo.other)) return is('vpn');
    if (!ok && !okToo) return is('novpn');
    return is('unproven', family(ok ? geo.other : geo)); // the VPN is on, and one address goes around it
  }
  if (!first && !second) {
    const ok = isVpn(geo, settings);
    const okToo = !geo.other || isVpn(geo.other, settings);
    if (ok && okToo) return is('vpn');
    if (!expected && !ok) return is('unguarded');
    // a VPN for one address family, and the other one goes out some other way
    return is('unproven', { block, ...(geo.other && ok !== okToo ? family(ok ? geo.other : geo) : {}) });
  }
  const leak = first && second ? {} : geo.other ? family(first ? geo : geo.other) : {};
  // Auto mode: the VPN is simply off, stay native.
  if (c.auto) return first ? is('home', { spoof: false }) : is(isVpn(geo, settings) ? 'vpn' : 'unproven', leak);
  if (!expected) return is('unguarded');
  // Otherwise the VPN was expected: it dropped, or lets one address family past.
  return is('home', { spoof: action !== 'pause', dropped: true, block, ...leak });
}

/** Is this host a server elsewhere, and not a program on this computer or a box in this network? */
const elsewhere = (host) => {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || (!h.includes('.') && !h.includes(':'))) return false;
  return !/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|f[cd]|fe80:)/.test(h);
};

/**
 * Does the browser's proxy setting prove that a VPN extension is at work?
 *   'yes'    another extension sends everything through servers elsewhere
 *   'maybe'  its script names such servers, but decides for each address: the exit has to fit too
 *   ''       no
 * A script that may fall back to a direct connection proves nothing: the browser does that silently
 * when the server can't be reached, and the setting stays as it was.
 */
export function proxyProof(details) {
  if (!details || details.levelOfControl !== 'controlled_by_other_extensions') return '';
  const v = details.value || {};
  if (v.mode === 'fixed_servers' && v.rules) {
    const r = v.rules;
    const used = r.singleProxy ? [r.singleProxy] : [r.proxyForHttps || r.fallbackProxy, r.proxyForHttp || r.fallbackProxy];
    return used.every((x) => x && elsewhere(x.host)) ? 'yes' : '';
  }
  if (v.mode !== 'pac_script') return '';
  const text = (v.pacScript && v.pacScript.data) || '';
  if (fallsBack(details)) return '';
  const hosts = [...text.matchAll(/\b(?:PROXY|HTTPS?|SOCKS[45]?|QUIC)\s+(\[[0-9a-f:]+\]|[\w.-]+):\d+/gi)].map((m) => m[1]);
  return hosts.length && hosts.every(elsewhere) ? 'maybe' : '';
}

/** May this proxy script let requests out directly when its server can't be reached? */
export function fallsBack(details) {
  const v = (details && details.value) || {};
  return v.mode === 'pac_script' && /;\s*DIRECT\b/i.test((v.pacScript && v.pacScript.data) || '');
}

/**
 * What the exit check found about one address, as `proof` (see isVpn).
 * @param seen  { network: in the list of server networks, warp, proxy: proxyProof(), bare: the address
 *              is the one this browser has without a VPN, bareKnown: there is such an address }
 */
export function proofOf({ network = false, warp = false, proxy = '', bare = false, bareKnown = false }) {
  if (warp) return 'warp';
  if (network) return 'network';
  if (bare) return '';
  return proxy === 'yes' || (proxy === 'maybe' && bareKnown) ? 'proxy' : '';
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

/**
 * A VPN app tells nobody that it dropped: requests simply go out another way, without an error. So
 * while Alibi guards one, it asks for the address this often. Until the next answer a drop goes unseen.
 */
export const WATCH_EXIT_MS = 15_000;

/**
 * Browsing without a VPN on purpose, there is nothing to guard and every question shows the real address
 * to the service. So Alibi only asks this often then, to notice a VPN app that comes on.
 */
export const NO_VPN_LOOK_MS = 60_000;

/** After a proxy switch: look again once the new server has had time to connect. */
export const PROXY_RECHECK_DELAYS_MS = [1500, 6000];
