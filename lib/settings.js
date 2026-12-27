/**
 * The settings: what they are out of the box, and which values each of them may have.
 *
 * Everything that wants to change them (the popup, a backup file, what an older version stored)
 * goes through here, in the background. A type check isn't enough: "block" with a typo is a string
 * too, and would switch the VPN block off without a word.
 */
import { connectionState, isGuarded } from './connection.js';
import { siteOf } from './site.js';

export const DEFAULT_SETTINGS = {
  settingsVersion: 7,
  enabled: true,
  masterSeed: '',
  // New identity: 'never' | 'startup' | 'hour' | 'day' | 'load' (per-site parts only, every page load)
  seed: { rotate: 'never' },
  siteSalts: {}, // { site: salt } per-site "new identity" (P10)
  siteRules: {}, // { site: { module: false } } shields turned off on one site ("Site broken?")
  persona: { os: 'auto', tier: 'auto', salt: '', languages: '', timezone: '' },
  modules: {
    navigator: true,
    canvas: true,
    webgl: true,
    audio: true, // only in synthesized sound (the fingerprint); known sound stays exact
    rects: false, // DOMRect noise is detectable by CreepJS; real geometry already matches the real OS
    screen: false, // CSS @media can't be patched -> off by default (see RESEARCH.md §3.6)
    timezone: true,
    intl: true, // only acts when a language override is active
    webrtc: true,
    media: true,
    geolocation: true,
    workers: true,
    // These two only act while Alibi changes something they would contradict (see fakesDevice).
    sharedWorkers: true, // each tab gets its own instead of sharing one
    serviceWorkers: true, // BLOCK new registrations: they can't be patched and show the real device
    fonts: true, // hide fonts a stock install of the persona's OS wouldn't have (canvas, FontFace, queryLocalFonts)
    detect: true, // count fingerprinting attempts per site (pass-through hooks, nothing leaves the page)
  },
  tracking: { badge: true }, // show the number of fingerprinting techniques on the toolbar icon
  vpn: {
    type: 'none', // 'none' | 'system' (VPN app) | 'extension' (VPN browser extension / proxy)
    syncTimezone: true,
    syncLanguage: false,
    geolocation: 'vpn', // 'vpn' | 'block' | 'real'
    checkMinutes: 5,
    // 'offline': IP echo + bundled DB-IP table (default). 'ipwhois' | 'ipapico': online geo-IP.
    provider: 'offline', // or 'manual': the user picks the country, no lookups at all
    manualCountry: '', // ISO code for provider 'manual'
    onlineFallback: false, // offline mode: ask ipwho.is when the table can't pin the timezone
    seen: false, // Alibi has recognised a VPN here: from then on it expects one
    known: [], // networks the user said are their VPN, for servers Alibi can't recognise (networkOf)
    zoneChoice: {}, // { CC: 'Area/City' } the user's pick for countries with several timezones
  },
  canvasMode: 'pattern', // what a site gets when it reads back what it drew: 'pattern' (real, with a pattern) | 'blank'
  webrtc: { policy: 'auto', jsMode: 'filter' }, // policy: 'auto' | 'leave'; jsMode: 'filter' | 'relay' | 'off'
  // Brave already farbles hardware, GPU, screen, canvas and audio in EVERY scope (incl. service
  // workers, which extensions can't reach). Overriding them only on the page creates
  // page-vs-worker mismatches that CreepJS flags as "stealth". Defer to Brave by default.
  deferToBrave: true,
  excludedSites: [],
  // Run the consistency check on every page that finishes loading and show the result on the
  // toolbar icon: 'off' | 'problems' (badge only when something doesn't match) | 'always'
  autoCheck: { mode: 'off' },
  // Optional, saved with the VPN off (Preferences → Safety). Alibi recognises a VPN without it.
  home: { ip: '', ip2: '', countryCode: '', savedAt: 0 }, // ip2: the other address family
  connection: {
    homeMatch: 'country', // 'country' | 'ip' (use ip if your VPN server is in your home country)
    auto: false, // true: only protect while the exit is not home (VPN on), fully native at home
    onDrop: 'block', // without the VPN: 'block' sites | 'browse' on, disguised | 'pause' Alibi | 'alert' only
    onExitChange: 'mark', // open tabs after the exit changed: 'mark' (badge) | 'reload' (background tabs) | 'all'
  },
};

// ---------------- what each value may be ----------------
const oneOf = (...list) => (v) => list.includes(v);
const flag = (v) => typeof v === 'boolean';
const matching = (re) => (v) => typeof v === 'string' && re.test(v);
const zoneName = (v) => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(v)) return false;
  try {
    return !!new Intl.DateTimeFormat('en-US', { timeZone: v });
  } catch {
    return false;
  }
};
const languageList = (v) => {
  if (typeof v !== 'string' || v.length > 200) return false;
  try {
    return Intl.getCanonicalLocales(v.split(',').map((x) => x.trim()).filter(Boolean)).length <= 20;
  } catch {
    return false;
  }
};
const hostName = (v) => typeof v === 'string' && v.length <= 253 && /^[\x21-\x7e]+$/.test(v) && // the browser writes other letters as xn--
  /^(?:[^\s/\\?#@*:"'<>[\]]+|\[[0-9a-f:.]+\])$/.test(v) && v !== '__proto__';
/** A whole site, like the popup saves it: for `www.a.example` alone, headers would be off and page scripts on. */
const siteName = (v) => hostName(v) && siteOf(v) === v;
const address = matching(/^(?:|\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:.]{2,45})$/i);
const networkName = matching(/^(?:\d{1,3}\.\d{1,3}\.\d{1,3}\.0\/24|[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){3}::\/64)$/);
const countryCode = matching(/^(?:|[A-Za-z]{2})$/);
const country = matching(/^[A-Z]{2}$/);

const listOf = (ok, max) => ({ list: ok, max });
/** Names the user's data decides (sites, countries), each with a value of one kind. */
const mapOf = (key, value) => ({ key, value });

export const RULES = {
  enabled: flag,
  masterSeed: matching(/^[0-9a-f]{16,200}$/i), // goes into the page script, which takes plain text only
  seed: { rotate: oneOf('never', 'startup', 'hour', 'day', 'load') },
  siteSalts: mapOf(hostName, matching(/^[0-9a-z]{0,64}$/i)),
  siteRules: mapOf(hostName, mapOf((k) => Object.hasOwn(DEFAULT_SETTINGS.modules, k), (v) => v === false)), // a rule can only turn a shield off
  persona: {
    os: oneOf('auto', 'windows', 'macos', 'linux'),
    tier: oneOf('auto', 'low', 'mid', 'high'),
    salt: matching(/^[0-9a-z]{0,64}$/i),
    languages: languageList,
    timezone: (v) => v === '' || zoneName(v),
  },
  modules: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.modules).map((k) => [k, flag])),
  tracking: { badge: flag },
  vpn: {
    type: oneOf('none', 'system', 'extension'),
    syncTimezone: flag,
    syncLanguage: flag,
    geolocation: oneOf('vpn', 'block', 'real'),
    checkMinutes: (v) => Number.isInteger(v) && v >= 1 && v <= 1440,
    provider: oneOf('offline', 'ipwhois', 'ipapico', 'manual'),
    manualCountry: countryCode,
    onlineFallback: flag,
    seen: flag,
    known: listOf(networkName, 50),
    zoneChoice: mapOf(country, zoneName),
  },
  canvasMode: oneOf('pattern', 'blank'),
  webrtc: { policy: oneOf('auto', 'leave'), jsMode: oneOf('filter', 'relay', 'off') },
  deferToBrave: flag,
  excludedSites: listOf(siteName, 5000),
  autoCheck: { mode: oneOf('off', 'problems', 'always') },
  home: { ip: address, ip2: address, countryCode, savedAt: (v) => Number.isFinite(v) && v >= 0 },
  connection: {
    homeMatch: oneOf('country', 'ip'),
    auto: flag,
    onDrop: oneOf('block', 'browse', 'pause', 'alert'),
    onExitChange: oneOf('mark', 'reload', 'all'),
  },
};

const isGroup = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isMap = (r) => typeof r.key === 'function';

function takeMap(rule, given, path, refused) {
  const out = {};
  for (const [k, v] of Object.entries(given)) {
    const p = `${path}.${k}`;
    if (!rule.key(k)) refused.push(p);
    else if (typeof rule.value !== 'function') {
      if (isGroup(v)) out[k] = takeMap(rule.value, v, p, refused);
      else refused.push(p);
    } else if (rule.value(v)) out[k] = v;
    else refused.push(p);
  }
  return out;
}

/**
 * `current` with those values of `given` that may be there. What may not keeps its current value and
 * is named in `refused`. Lists and maps are replaced as a whole.
 * @returns {{ settings: object, refused: string[] }}
 */
export function takeSettings(current, given, rules = RULES, path = '', refused = []) {
  const settings = { ...current };
  for (const [k, v] of Object.entries(given)) {
    const p = path ? `${path}.${k}` : k;
    const rule = Object.hasOwn(rules, k) ? rules[k] : null;
    if (!rule) refused.push(p);
    else if (typeof rule === 'function') {
      if (rule(v)) settings[k] = v;
      else refused.push(p);
    } else if (rule.list) {
      if (Array.isArray(v)) {
        settings[k] = [...new Set(v.filter(rule.list))].slice(0, rule.max);
        if (settings[k].length < v.length) refused.push(p);
      } else refused.push(p);
    } else if (!isGroup(v)) refused.push(p);
    else if (isMap(rule)) settings[k] = takeMap(rule, v, p, refused);
    else settings[k] = takeSettings(isGroup(current[k]) ? current[k] : {}, v, rule, p, refused).settings;
  }
  return { settings, refused };
}

const SHIELD_NAMES = {
  navigator: 'Browser details', canvas: 'Canvas', webgl: 'Graphics card', audio: 'Audio', timezone: 'Timezone', intl: 'Language formats', webrtc: 'WebRTC', screen: 'Screen', rects: 'Element sizes',
  media: 'Cameras and microphones', geolocation: 'Location', workers: 'Workers', sharedWorkers: 'Shared workers', serviceWorkers: 'Service workers', fonts: 'Fonts',
};
const some = (list) => (list.length > 5 ? `${list.slice(0, 5).join(', ')} and ${list.length - 5} more` : list.join(', '));

/** On which connection do the settings `next` block or disguise less than `now`? */
function losses(now, next) {
  const lost = { disguise: false, block: false };
  if (!now.enabled || !next.enabled) return lost;
  const exits = [null, { ip: '203.0.113.7', stale: true }];
  // home, somewhere else, and in the VPN networks only one of the two knows (a few: a file can list thousands)
  const nets = [...now.vpn.known.filter((n) => !next.vpn.known.includes(n)), ...next.vpn.known.filter((n) => !now.vpn.known.includes(n))].slice(0, 5);
  const ips = new Set([now.home.ip, now.home.ip2, next.home.ip, next.home.ip2, '203.0.113.7', '198.18.0.7', ...nets.map((n) => n.split('/')[0])]);
  for (const cc of new Set([now.home.countryCode, next.home.countryCode, 'ZZ'])) {
    for (const ip of ips) {
      if (ip) for (const more of [{}, { proof: 'network' }, { bare: true }]) exits.push({ ip, countryCode: cc, ...more });
    }
  }
  // and one that has two addresses, of which one may be home
  const single = exits.slice(2);
  for (const a of single) for (const b of single) if (a.ip !== b.ip) exits.push({ ...a, other: b });
  for (const exit of exits) {
    const [was, is] = [connectionState(now, exit), connectionState(next, exit)];
    if (was.spoof && !is.spoof) lost.disguise = true;
    if (was.block && !is.block) lost.block = true;
  }
  return lost;
}

/** In plain words: where `next` protects less than `now`. Empty when nowhere. */
export function weakerThan(now, next) {
  const out = [];
  const off = (get) => !!get(now) && !get(next);
  if (off((s) => s.enabled)) out.push('Alibi is turned off');
  const shields = Object.keys(SHIELD_NAMES).filter((k) => off((s) => s.modules[k]));
  if (shields.length) out.push(`Shields turned off: ${shields.map((k) => SHIELD_NAMES[k]).join(', ')}`);
  if (now.canvasMode === 'blank' && next.canvasMode !== 'blank') out.push('Sites can read the pictures they draw');
  const before = out.length;
  if (now.vpn.type !== 'none' && next.vpn.type === 'none') out.push('The VPN is no longer followed');
  // only calls differ, unless they are off here
  if (now.vpn.type === 'extension' && next.vpn.type === 'system' && next.webrtc.policy === 'auto') out.push('Video calls may go around the VPN extension');
  if (now.vpn.type !== 'none' && next.vpn.checkMinutes > now.vpn.checkMinutes) out.push(`The full VPN check runs every ${next.vpn.checkMinutes} minutes instead of every ${now.vpn.checkMinutes}`);
  if (now.masterSeed !== next.masterSeed) out.push('Your identity is replaced by the one in the file: whoever has the file can recognise you by it');
  if (now.connection.onDrop === 'block' && next.connection.onDrop !== 'block') out.push(`Sites are no longer blocked without the VPN${next.connection.onDrop === 'pause' ? ', and see your real device then' : ''}`);
  else if (now.vpn.type !== 'none' && !now.connection.auto && next.connection.auto) out.push('Alibi pauses while the VPN is off');
  else if (off((s) => s.vpn.seen) || (now.vpn.provider !== 'manual' && next.vpn.provider === 'manual')) out.push('Alibi no longer checks that the VPN is on');
  const without = { block: 3, browse: 2, alert: 2, pause: 1 }; // sites opened without the VPN: none, disguised, with the real device
  if (now.connection.onDrop !== 'block' && without[next.connection.onDrop] < without[now.connection.onDrop]) out.push('Without the VPN, sites see your real device');
  const nets = next.vpn.known.filter((n) => !now.vpn.known.includes(n));
  if (nets.length) out.push(`Networks that count as your VPN: ${some(nets)}`);
  if ((now.home.ip || now.home.countryCode) && (now.home.ip !== next.home.ip || now.home.ip2 !== next.home.ip2 || now.home.countryCode !== next.home.countryCode)) out.push('Your saved home connection is replaced');
  if (now.home.countryCode && now.connection.homeMatch === 'country' && next.connection.homeMatch === 'ip') out.push('Only your exact home address counts as home');
  // What Alibi does depends on several settings together: compare what comes out, on every kind of connection.
  const lost = losses(now, next);
  if (lost.disguise && !out.some((x) => /turned off$|pauses|real device/.test(x))) out.push('Sites see your real device on some connections, such as at home');
  if (lost.block && out.length === before) out.push('Sites are no longer blocked without the VPN');
  else if (isGuarded(now) && !isGuarded(next) && !out.some((x) => /no longer blocked|no longer checks|no longer followed|pauses|turned off$/.test(x))) out.push('Sites are no longer blocked without the VPN');
  if (now.webrtc.jsMode === 'relay' && next.webrtc.jsMode === 'filter') out.push('Video calls connect directly instead of only through relays');
  const level = { filter: 2, relay: 2, off: 0 };
  if (level[next.webrtc.jsMode] < level[now.webrtc.jsMode] || (now.webrtc.policy === 'auto' && next.webrtc.policy === 'leave')) out.push('Video calls can show your real address');
  if (now.vpn.provider === 'manual' && next.vpn.provider === 'manual' && now.vpn.manualCountry && now.vpn.manualCountry !== next.vpn.manualCountry) out.push('The country you chose for the VPN is changed');
  if (now.persona.os !== 'auto' && now.persona.os !== next.persona.os) out.push('The system you chose for your device is changed');
  if (now.vpn.geolocation !== 'real' && next.vpn.geolocation === 'real') out.push('Sites can get your real location');
  if (now.vpn.geolocation === 'block' && next.vpn.geolocation === 'vpn') out.push('Sites get a location near the VPN instead of none');
  // as buildPersona() decides: following the VPN comes before what was chosen
  const from = (s, follow, chosen) => (s.vpn.type !== 'none' && s.vpn[follow] ? 'vpn' : (s.persona[chosen] || '').trim());
  const stops = (follow, chosen) => next.vpn.type !== 'none' && from(now, follow, chosen) === 'vpn' && from(next, follow, chosen) !== 'vpn';
  const swaps = (follow, chosen) => (now.persona[chosen] && now.persona[chosen] !== next.persona[chosen])
    || (from(now, follow, chosen) !== 'vpn' && from(now, follow, chosen) !== '' && from(now, follow, chosen) !== from(next, follow, chosen));
  if (stops('syncTimezone', 'timezone')) out.push('The clock no longer follows the VPN');
  else if (swaps('syncTimezone', 'timezone')) out.push('The timezone you chose is changed');
  else if (!now.persona.timezone && next.persona.timezone) out.push(`The clock shows ${next.persona.timezone} whenever it doesn’t follow the VPN`);
  if (stops('syncLanguage', 'languages')) out.push('Your languages no longer follow the VPN');
  else if (swaps('syncLanguage', 'languages')) out.push('The languages you chose are changed');
  const reloads = { mark: 0, reload: 1, all: 2 };
  if (now.vpn.type !== 'none' && reloads[next.connection.onExitChange] < reloads[now.connection.onExitChange]) out.push('Fewer open tabs are reloaded after the VPN changes');
  const zones = Object.keys(now.vpn.zoneChoice).filter((c) => now.vpn.zoneChoice[c] !== next.vpn.zoneChoice[c]);
  if (zones.length) out.push(`Another timezone for: ${some(zones)}`);
  const often = { never: 0, startup: 1, day: 2, hour: 3, load: 4 };
  if (often[next.seed.rotate] < often[now.seed.rotate]) out.push('Your identity is renewed less often');
  // the salt is what a new identity changed: another one, or none, brings an older identity back
  const old = Object.keys(now.siteSalts).filter((h) => now.siteSalts[h] !== next.siteSalts[h]);
  if (now.masterSeed === next.masterSeed && (old.length || now.persona.salt !== next.persona.salt)) out.push(old.length ? `An earlier identity can come back on: ${some(old)}` : 'An earlier identity can come back');
  if (!now.deferToBrave && next.deferToBrave) out.push('In Brave, Brave decides what the device looks like');
  const online = (s) => ['ipwhois', 'ipapico'].includes(s.vpn.provider) || s.vpn.onlineFallback;
  if (now.vpn.provider === 'manual' && now.vpn.type !== 'none' && next.vpn.provider !== 'manual') out.push('Alibi asks online services which address you have');
  else if (!online(now) && online(next)) out.push('Your address is looked up at an online service');
  const sites = next.excludedSites.filter((h) => !now.excludedSites.includes(h));
  if (sites.length) out.push(`Alibi is off on: ${some(sites)}`);
  const ruled = Object.entries(next.siteRules).filter(([h, r]) => Object.keys(r).some((k) => !(now.siteRules[h] && now.siteRules[h][k] === false))).map(([h]) => h);
  if (ruled.length) out.push(`Fewer shields on: ${some(ruled)}`);
  return out;
}
