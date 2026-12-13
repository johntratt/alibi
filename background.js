/**
 * Alibi — service worker.
 *
 * Responsibilities
 *  1. Keep user settings, the master seed and the real-browser facts.
 *  2. Discover the VPN exit node (IP / country / timezone) and rebuild when it changes.
 *  3. Build the coherent persona and hand it to the MAIN-world core:
 *       - primary:  chrome.userScripts (config baked into the code string, synchronous)
 *       - fallback: chrome.scripting.registerContentScripts + ISOLATED bridge (racy)
 *  4. Apply declarativeNetRequest header rules and the WebRTC IP-handling policy,
 *     without ever touching proxy/routing settings owned by a VPN.
 */
import { buildPersona, osFromPlatform, randomHex } from './lib/personas.js';
import { lookupExit } from './lib/geo.js';
import { locateCountry } from './lib/geoip.js';
import { auditProbe, auditDiag, scoreAudit, auditContext, effectiveAcceptLanguage, summarizeAudit } from './lib/audit.js';
import { siteOf, hostOf } from './lib/site.js';
import { connectionState, ROUTE_ERRORS, exitCheckDue, proxyKey, PROXY_RECHECK_DELAYS_MS } from './lib/connection.js';
import { readCounters, mergeCounters, classifyTracking } from './lib/tracking.js';
import { setRule } from './lib/siterules.js';
import { fontConfig } from './lib/fonts.js';
import { echoIp, loadGeoDb, locateOffline } from './lib/geo.js';
import { buildHeaderRules, applyHeaderRules } from './lib/headers.js';

const SCRIPT_ID = 'alibi-core';
const BRIDGE_ID = 'alibi-bridge';
const ALARM = 'alibi-geo-check';
const ROTATE_ALARM = 'alibi-rotate';
const ROTATE_MINUTES = { hour: 60, day: 1440 };
// IDs used before the rename from "FPS Shield"; removed on upgrade.
const LEGACY_SCRIPT_IDS = ['fps-core', 'fps-bridge'];
const LEGACY_ALARM = 'fps-geo-check';
const SOURCE_URL = 'alibi-core.js';

export const DEFAULT_SETTINGS = {
  settingsVersion: 4,
  enabled: true,
  masterSeed: '',
  token: '',
  // New identity: 'never' | 'startup' | 'hour' | 'day' | 'load' (per-site parts only, every page load)
  seed: { rotate: 'never' },
  siteSalts: {}, // { site: salt } per-site "new identity" (P10)
  siteRules: {}, // { site: { module: false } } shields turned off on one site ("Site broken?")
  persona: { os: 'auto', tier: 'auto', salt: '', languages: '', timezone: '' },
  modules: {
    navigator: true,
    canvas: true,
    webgl: true,
    audio: false, // any audio noise is detectable (known-value lists); real values are low-entropy
    rects: false, // DOMRect noise is detectable by CreepJS; real geometry already matches the real OS
    screen: false, // CSS @media can't be patched -> off by default (see RESEARCH.md §3.6)
    timezone: true,
    intl: true, // only acts when a language override is active
    webrtc: true,
    media: true,
    geolocation: true,
    workers: true,
    sharedWorkers: false, // wrapping breaks cross-tab sharing
    serviceWorkers: false, // true = BLOCK new service-worker registrations (closes the SW-scope leak, breaks PWAs)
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
    zoneChoice: {}, // { CC: 'Area/City' } the user's pick for countries with several timezones
  },
  webrtc: { policy: 'auto', jsMode: 'filter' }, // policy: 'auto' | 'leave'; jsMode: 'filter' | 'relay' | 'off'
  // Brave already farbles hardware, GPU, screen, canvas and audio in EVERY scope (incl. service
  // workers, which extensions can't reach). Overriding them only on the page creates
  // page-vs-worker mismatches that CreepJS flags as "stealth". Defer to Brave by default.
  deferToBrave: true,
  excludedSites: [],
  // Run the consistency check on every page that finishes loading and show the result on the
  // toolbar icon: 'off' | 'problems' (badge only when something doesn't match) | 'always'
  autoCheck: { mode: 'off' },
  // Saved with the VPN off (Preferences → Safety). Lets Alibi tell VPN from home.
  home: { ip: '', countryCode: '', savedAt: 0 },
  connection: {
    homeMatch: 'country', // 'country' | 'ip' (use ip if your VPN server is in your home country)
    auto: false, // true: only protect while the exit is not home (VPN on), fully native at home
    onDrop: 'block', // VPN expected but exit is home: 'block' sites | 'pause' Alibi | 'alert' only
    onExitChange: 'mark', // open tabs after the exit changed: 'mark' (badge) | 'reload' (background tabs)
  },
};
const BLOCK_RULE = 3001; // session rule while the VPN is down

// ---------------- storage helpers ----------------
function deepMerge(base, patch) {
  if (Array.isArray(patch) || typeof patch !== 'object' || patch === null) return patch;
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = typeof v === 'object' && v !== null && !Array.isArray(v) ? deepMerge(out[k], v) : v;
  }
  return out;
}

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  let s = deepMerge(DEFAULT_SETTINGS, settings || {});
  // v2 (1.2.0): audio and DOMRect noise are off by default (both detectable); old installs had them on.
  if (settings && (settings.settingsVersion || 1) < 2) {
    s = { ...s, settingsVersion: 2, modules: { ...s.modules, audio: false, rects: false } };
    await chrome.storage.local.set({ settings: s });
  }
  // v3 (1.4.0): exit lookups are offline by default (no third-party geo-IP service).
  if (settings && (s.settingsVersion || 1) < 3) {
    s = { ...s, settingsVersion: 3, vpn: { ...s.vpn, provider: 'offline' } };
    await chrome.storage.local.set({ settings: s });
  }
  // v4: "new identity each start" switch -> rotation schedule
  if (settings && (s.settingsVersion || 1) < 4) {
    const { rotateOnStartup, ...seed } = s.seed || {};
    s = { ...s, settingsVersion: 4, seed: { ...seed, rotate: rotateOnStartup ? 'startup' : seed.rotate || 'never' } };
    await chrome.storage.local.set({ settings: s });
  }
  if (!s.masterSeed || !s.token) {
    s = { ...s, masterSeed: s.masterSeed || randomHex(16), token: s.token || randomHex(16) };
    await chrome.storage.local.set({ settings: s });
  }
  return s;
}

async function saveSettings(s) {
  await chrome.storage.local.set({ settings: s });
}

async function getLocal(key) {
  return (await chrome.storage.local.get(key))[key] || null;
}

// ---------------- real-browser facts ----------------
async function detectReal() {
  const stored = (await getLocal('real')) || {};
  const real = { ...stored };
  real.ua = navigator.userAgent;
  real.languages = [...navigator.languages];
  real.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  real.hardwareConcurrency = navigator.hardwareConcurrency;
  real.deviceMemory = navigator.deviceMemory;
  try {
    const he = await navigator.userAgentData.getHighEntropyValues([
      'platform', 'platformVersion', 'architecture', 'bitness', 'fullVersionList', 'model', 'wow64',
    ]);
    real.uaData = he;
    real.os = osFromPlatform(he.platform);
    real.browser = (he.fullVersionList || []).some((b) => /brave/i.test(b.brand)) ? 'brave' : 'chromium';
  } catch {
    real.os = osFromPlatform(navigator.userAgent);
  }
  await chrome.storage.local.set({ real });
  return real;
}

// ---------------- injection ----------------
let coreSourceCache = null;
async function coreSource() {
  if (!coreSourceCache) {
    coreSourceCache = await (await fetch(chrome.runtime.getURL('inject.js'))).text();
  }
  return coreSourceCache;
}

async function userScriptsAvailable() {
  try {
    if (!chrome.userScripts) return false; // Chrome 138+: undefined until "Allow User Scripts" is on
    await chrome.userScripts.getScripts();
    return true;
  } catch {
    return false;
  }
}

function excludeMatchesFor(sites) {
  const out = [];
  for (const d of sites || []) {
    if (!d) continue;
    out.push(`*://${d}/*`, `*://*.${d}/*`);
  }
  return out;
}

async function unregisterAll() {
  try {
    if (await userScriptsAvailable()) {
      const existing = await chrome.userScripts.getScripts({ ids: [SCRIPT_ID, ...LEGACY_SCRIPT_IDS] });
      if (existing.length) await chrome.userScripts.unregister({ ids: existing.map((x) => x.id) });
    }
  } catch (e) {
    console.warn('userScripts unregister', e);
  }
  try {
    const ids = (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id)
      .filter((id) => id === SCRIPT_ID || id === BRIDGE_ID || LEGACY_SCRIPT_IDS.includes(id));
    if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
  } catch (e) {
    console.warn('scripting unregister', e);
  }
}

async function registerInjection(cfg, settings) {
  await unregisterAll();
  const excludeMatches = excludeMatchesFor(settings.excludedSites);

  if (await userScriptsAvailable()) {
    const code = `(function(__ALIBI_CFG__){\n${await coreSource()}\n})(${JSON.stringify(cfg)});\n//# sourceURL=${SOURCE_URL}`;
    const script = {
      id: SCRIPT_ID,
      matches: ['<all_urls>'],
      js: [{ code }],
      runAt: 'document_start',
      allFrames: true,
      world: 'MAIN',
    };
    if (excludeMatches.length) script.excludeMatches = excludeMatches;
    await chrome.userScripts.register([script]);
    return 'userScripts';
  }

  // Fallback: static core + async bridge (weak: early inline scripts can win the race).
  await chrome.storage.local.set({ injectCfg: cfg });
  const common = {
    matches: ['<all_urls>'],
    runAt: 'document_start',
    allFrames: true,
    matchOriginAsFallback: true,
    persistAcrossSessions: true,
  };
  if (excludeMatches.length) common.excludeMatches = excludeMatches;
  await chrome.scripting.registerContentScripts([
    { ...common, id: BRIDGE_ID, js: ['bridge.js'], world: 'ISOLATED' },
    { ...common, id: SCRIPT_ID, js: ['inject.js'], world: 'MAIN' },
  ]);
  return 'fallback';
}

// ---------------- WebRTC policy (VPN aware) ----------------
async function applyWebRtcPolicy(settings) {
  const setting = chrome.privacy.network.webRTCIPHandlingPolicy;
  const cur = await setting.get({});
  const control = cur.levelOfControl;
  const ours = control === 'controllable_by_this_extension' || control === 'controlled_by_this_extension';
  let want = null;
  if (settings.enabled && settings.modules.webrtc && settings.webrtc.policy === 'auto') {
    if (settings.vpn.type === 'system') want = 'default_public_interface_only';
    if (settings.vpn.type === 'extension') want = 'disable_non_proxied_udp';
  }
  if (!ours) {
    // A VPN extension (or enterprise policy) owns this setting: respect it.
    return { control, value: cur.value, managedBy: control };
  }
  if (want) {
    await setting.set({ value: want });
    return { control: 'controlled_by_this_extension', value: want };
  }
  if (control === 'controlled_by_this_extension') await setting.clear({});
  const after = await setting.get({});
  return { control: after.levelOfControl, value: after.value };
}

// ---------------- config for the MAIN-world core ----------------
function braveDeferral(settings, real) {
  return !!(real && real.browser === 'brave' && settings.deferToBrave !== false);
}

function makeInjectConfig(settings, persona, geo, real) {
  let m = settings.modules;
  const vpnOn = settings.vpn.type !== 'none';
  if (braveDeferral(settings, real)) {
    // Brave also limits fonts to the OS defaults itself
    m = { ...m, canvas: false, audio: false, webgl: false, screen: false, fonts: false };
    persona = {
      ...persona,
      gpu: null,
      screen: null,
      nav: { ...persona.nav, hardwareConcurrency: null, deviceMemory: null },
    };
  }
  return {
    v: 1,
    token: settings.token,
    masterSeed: settings.masterSeed,
    rotate: settings.seed.rotate === 'load' ? 'load' : null,
    siteSalts: settings.siteSalts || {},
    siteRules: settings.siteRules || {},
    marker: 'alibi-core',
    modules: { ...m, timezone: m.timezone && !!persona.timezone, intl: m.intl && !!persona.locale },
    nav: persona.nav,
    gpu: persona.gpu,
    screen: persona.screen,
    timezone: persona.timezone,
    realTimezone: real ? real.timezone : null,
    locale: persona.locale,
    webrtc: {
      mode: m.webrtc ? settings.webrtc.jsMode : 'off',
      // srflx candidates are allowed only if they equal the detected exit IP
      // (with a VPN app, STUN sees the VPN exit; anything else is a leak).
      // Manual country: the exit IP is unknown, so no public candidate can be shown as "the exit".
      exitIp: geo ? geo.ip || (geo.provider === 'manual' ? 'none' : null) : null,
    },
    geo: {
      mode: !m.geolocation ? 'real' : vpnOn ? settings.vpn.geolocation : settings.vpn.geolocation === 'block' ? 'block' : 'real',
      lat: geo ? geo.lat : null,
      lon: geo ? geo.lon : null,
    },
    media: { labels: persona.crossOs ? 'generic' : 'keep', os: persona.os },
    fonts: m.fonts ? fontConfig(persona.os || (real && real.os)) : null,
  };
}

// ---------------- rebuild pipeline ----------------
let rebuilding = null;
async function rebuild(reason = '') {
  // Serialize rebuilds; collapse bursts into one.
  if (rebuilding) {
    await rebuilding.catch(() => {});
  }
  rebuilding = (async () => {
    const settings = await getSettings();
    const real = (await getLocal('real')) || (await detectReal());
    const geo = await getLocal('geo');
    const status = { reason, at: Date.now(), errors: [] };

    if (!settings.enabled) {
      await unregisterAll();
      await applyHeaderRules([]);
      await applyDropBlock(false).catch(() => {});
      status.webrtc = await applyWebRtcPolicy(settings).catch((e) => ({ error: e.message }));
      status.mode = 'disabled';
      await chrome.storage.local.set({ status, persona: null });
      await updateBadge(settings, geo, status);
      return status;
    }

    // Home / VPN / dropped (P4, P5)
    const { dropOverride = false } = await chrome.storage.session.get('dropOverride');
    const conn = connectionState(settings, geo, dropOverride);
    status.connection = conn;
    await applyDropBlock(conn.block).catch((e) => status.errors.push(`block: ${e.message}`));
    if (!conn.spoof) {
      // at home (auto mode) or VPN dropped with "pause": fully native, consistent with the real IP
      await unregisterAll();
      await applyHeaderRules([]);
      status.webrtc = await applyWebRtcPolicy({ ...settings, enabled: false }).catch((e) => ({ error: e.message }));
      status.mode = conn.dropped ? 'dropped' : 'home';
      await chrome.storage.local.set({ status, persona: null });
      await updateBadge(settings, geo, status);
      return status;
    }

    const persona = buildPersona({ settings, real, geo: settings.vpn.type !== 'none' ? geo : null });
    if (braveDeferral(settings, real)) {
      persona.label = `Brave handles hardware, GPU, screen, canvas & audio${persona.timezone ? ' · TZ ' + persona.timezone : ''}`;
      persona.braveDeferral = true;
    }
    const cfg = makeInjectConfig(settings, persona, geo, real);

    try {
      status.mode = await registerInjection(cfg, settings);
    } catch (e) {
      status.errors.push(`injection: ${e.message}`);
      status.mode = 'error';
    }
    try {
      await applyHeaderRules(buildHeaderRules(persona, settings));
    } catch (e) {
      status.errors.push(`headers: ${e.message}`);
    }
    try {
      status.webrtc = await applyWebRtcPolicy(settings);
    } catch (e) {
      status.errors.push(`webrtc: ${e.message}`);
    }
    await chrome.storage.local.set({ status, persona });
    await updateBadge(settings, geo, status);
    return status;
  })();
  try {
    return await rebuilding;
  } finally {
    rebuilding = null;
  }
}

async function updateBadge(settings, geo, status) {
  let text = '';
  let color = '#3b82f6';
  const conn = status.connection || {};
  if (!settings.enabled) {
    text = 'off';
    color = '#6b7280';
  } else if (conn.dropped) {
    text = 'DROP';
    color = '#ef4444';
  } else if (conn.state === 'home' && !conn.spoof) {
    text = 'home';
    color = '#6b7280';
  } else if (status.mode === 'fallback') {
    text = '!';
    color = '#f59e0b';
  } else if (status.mode === 'error') {
    text = 'err';
    color = '#ef4444';
  } else if (settings.vpn.type !== 'none' && geo && geo.countryCode) {
    text = geo.countryCode;
    color = geo.stale ? '#f59e0b' : '#16a34a';
  }
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
}

/** Block every request made by tabs while the VPN is down (the extension's own lookups go through). */
async function applyDropBlock(on) {
  const rules = await chrome.declarativeNetRequest.getSessionRules();
  const has = rules.some((r) => r.id === BLOCK_RULE);
  if (on === has) return;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [BLOCK_RULE],
    addRules: on ? [{
      id: BLOCK_RULE,
      priority: 1000,
      action: { type: 'block' },
      // without resourceTypes a rule skips main_frame, so list every type
      condition: {
        urlFilter: '*',
        excludedTabIds: [chrome.tabs.TAB_ID_NONE],
        resourceTypes: ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest',
          'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'],
      },
    }] : [],
  });
}

// ---------------- live re-sync of open tabs (P6) ----------------
// Each exit/connection change bumps a generation. Tabs remember the generation they loaded with,
// so after a change Alibi knows which open tabs still run the old persona.
async function bumpGeneration() {
  const { gen = 0 } = await chrome.storage.session.get('gen');
  await chrome.storage.session.set({ gen: gen + 1 });
  return gen + 1;
}

async function resyncTabs(settings) {
  const { gen = 0, tabGen = {} } = await chrome.storage.session.get(['gen', 'tabGen']);
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (!hostOf(t.url) || (tabGen[t.id] || 0) >= gen) continue;
    if (settings.connection.onExitChange === 'reload' && !t.active && !t.audible) {
      chrome.tabs.reload(t.id).catch(() => {});
    } else {
      chrome.action.setBadgeText({ tabId: t.id, text: '↻' }).catch(() => {});
      chrome.action.setBadgeBackgroundColor({ tabId: t.id, color: '#f59e0b' }).catch(() => {});
      chrome.action.setTitle({ tabId: t.id, title: 'Alibi: your VPN exit changed. Reload this tab to match it.' }).catch(() => {});
    }
  }
}

// ---------------- VPN exit discovery ----------------
async function refreshGeo({ force = false } = {}) {
  const settings = await getSettings();
  if (!force && settings.vpn.type === 'none') return { changed: false, geo: await getLocal('geo') };
  const prev = await getLocal('geo');
  try {
    const geo = await lookupExit(settings.vpn.provider, {
      zoneChoice: settings.vpn.zoneChoice,
      onlineFallback: settings.vpn.onlineFallback,
      manualCountry: settings.vpn.manualCountry,
    });
    await chrome.storage.local.set({ geo });
    const changed =
      !prev || prev.ip !== geo.ip || prev.timezone !== geo.timezone || prev.countryCode !== geo.countryCode || prev.stale;
    if (changed) {
      if (prev && prev.ip !== geo.ip) await chrome.storage.session.remove('dropOverride'); // new exit: ask again
      await rebuild(`exit changed: ${prev ? prev.ip : 'none'} -> ${geo.ip}`);
      if (prev && (prev.ip !== geo.ip || prev.timezone !== geo.timezone)) {
        await bumpGeneration();
        await resyncTabs(settings);
      }
    }
    return { changed, geo };
  } catch (e) {
    // VPN reconnecting / offline: keep the last known exit, mark stale (never silently revert
    // to the real timezone mid-session).
    if (prev) {
      const geo = { ...prev, stale: true, lastError: e.message };
      await chrome.storage.local.set({ geo });
      await updateBadge(settings, geo, (await getLocal('status')) || {});
      return { changed: false, geo, error: e.message };
    }
    return { changed: false, geo: null, error: e.message };
  }
}

/** New master seed: new GPU pick, core count, canvas pattern and device IDs everywhere. */
async function newIdentity(reason) {
  const s = await getSettings();
  await saveSettings({ ...s, masterSeed: randomHex(16), token: randomHex(16), persona: { ...s.persona, salt: randomHex(4) } });
  return rebuild(reason);
}

/**
 * New identity for one site: a new per-site salt (new canvas/audio/WebGL patterns there) and the
 * site's cookies and storage cleared, since old cookies would link the new identity to the old one.
 */
async function newSiteIdentity(site) {
  const s = await getSettings();
  await saveSettings({ ...s, siteSalts: { ...(s.siteSalts || {}), [site]: randomHex(8) } });
  const tabs = (await chrome.tabs.query({})).filter((t) => siteOf(hostOf(t.url || '')) === site);
  const origins = new Set();
  for (const scheme of ['https', 'http']) for (const h of [site, 'www.' + site]) origins.add(`${scheme}://${h}`);
  for (const t of tabs) {
    try { origins.add(new URL(t.url).origin); } catch { /* skip */ }
  }
  // cookies are removed for the whole registrable domain; storage per listed origin
  await chrome.browsingData.remove({ origins: [...origins] }, {
    cookies: true, localStorage: true, indexedDB: true, cacheStorage: true, serviceWorkers: true, fileSystems: true, cache: true,
  });
  const { checks = {} } = await chrome.storage.session.get('checks');
  delete checks[site];
  await chrome.storage.session.set({ checks });
  const r = await rebuild('new site identity');
  for (const t of tabs) chrome.tabs.reload(t.id, { bypassCache: true }).catch(() => {});
  return { ...r, cleared: [...origins], reloaded: tabs.length };
}

async function scheduleRotation() {
  const s = await getSettings();
  const minutes = ROTATE_MINUTES[s.seed.rotate];
  const cur = await chrome.alarms.get(ROTATE_ALARM);
  if (!minutes || !s.enabled) {
    if (cur) await chrome.alarms.clear(ROTATE_ALARM);
  } else if (!cur || cur.periodInMinutes !== minutes) {
    await chrome.alarms.create(ROTATE_ALARM, { delayInMinutes: minutes, periodInMinutes: minutes });
  }
}

async function scheduleAlarm() {
  await scheduleRotation();
  const settings = await getSettings();
  await chrome.alarms.clear(ALARM);
  await chrome.alarms.clear(LEGACY_ALARM);
  if (settings.enabled && settings.vpn.type !== 'none') {
    await chrome.alarms.create(ALARM, {
      delayInMinutes: 0.5,
      periodInMinutes: Math.max(1, Number(settings.vpn.checkMinutes) || 5),
    });
  }
}

// ---------------- lifecycle ----------------
chrome.runtime.onInstalled.addListener(async () => {
  await getSettings();
  await detectReal();
  await scheduleAlarm();
  await refreshGeo();
  await rebuild('installed');
});

chrome.runtime.onStartup.addListener(async () => {
  const s = await getSettings();
  if (s.seed.rotate === 'startup') {
    await saveSettings({ ...s, masterSeed: randomHex(16), token: randomHex(16), persona: { ...s.persona, salt: randomHex(4) } });
  }
  await detectReal();
  await scheduleAlarm();
  await refreshGeo();
  await rebuild('startup');
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) refreshGeo();
  if (a.name === ROTATE_ALARM) newIdentity('scheduled rotation');
});

chrome.privacy.network.webRTCIPHandlingPolicy.onChange.addListener(async (details) => {
  const status = (await getLocal('status')) || {};
  status.webrtc = { control: details.levelOfControl, value: details.value };
  await chrome.storage.local.set({ status });
});

// ---------------- faster exit-change detection (P4, P6) ----------------
// A VPN connecting or dropping breaks in-flight requests with route errors. Re-check the exit soon
// after one instead of waiting for the next alarm.
let recheckTimer = null;
let lastRecheck = 0;
function recheckSoon(why) {
  if (recheckTimer) return;
  const wait = Math.max(3000, 15000 - (Date.now() - lastRecheck));
  recheckTimer = setTimeout(async () => {
    recheckTimer = null;
    lastRecheck = Date.now();
    const s = await getSettings();
    if (s.enabled && s.vpn.type !== 'none') refreshGeo().catch((e) => console.warn('recheck', why, e));
  }, wait);
}
chrome.webRequest.onErrorOccurred.addListener((d) => {
  if (d.tabId >= 0 && ROUTE_ERRORS.includes(d.error)) recheckSoon(d.error);
}, { urls: ['<all_urls>'] });
if (self.navigator && navigator.connection) navigator.connection.addEventListener('change', () => recheckSoon('connection change'));

// VPN browser extensions switch servers by changing the browser's proxy setting: nothing fails,
// so watch the setting itself (read-only; Alibi never changes it) and look again right away,
// then once more in case the new server was still connecting.
// The last value seen is kept in session storage: the background sleeps after ~30 s idle and
// forgets its variables, and the change that wakes it must still count as a change.
let proxyQueue = Promise.resolve();
let proxyTimers = [];
function onProxyChange(details) {
  proxyQueue = proxyQueue.then(() => handleProxyChange(details)).catch((e) => console.warn('proxy change', e));
}
async function handleProxyChange(details) {
  const key = proxyKey(details);
  const { proxyKey: last } = await chrome.storage.session.get('proxyKey');
  if (key === last) return;
  await chrome.storage.session.set({ proxyKey: key });
  if (last === undefined) return; // first reading since the browser started: nothing changed
  const s = await getSettings();
  if (!exitCheckDue(s, null, Date.now())) return; // VPN mode off or exit picked by hand
  for (const t of proxyTimers) clearTimeout(t);
  proxyTimers = PROXY_RECHECK_DELAYS_MS.map((ms) =>
    setTimeout(() => refreshGeo().catch((e) => console.warn('proxy recheck', e)), ms));
}
if (chrome.proxy && chrome.proxy.settings) {
  chrome.proxy.settings.get({}, (d) => onProxyChange(d));
  chrome.proxy.settings.onChange.addListener(onProxyChange);
}

// ---------------- automatic per-site check ----------------
const CHECK_DELAY_MS = 1500; // let the page settle (and start its own fingerprinting) first
const checkTimers = new Map();

async function autoCheck(tabId, url) {
  const settings = await getSettings();
  const host = hostOf(url);
  const site = siteOf(host);
  if (!host || !settings.enabled || settings.autoCheck.mode === 'off' || settings.excludedSites.includes(site)) return;
  let probe;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: 'MAIN',
      func: auditProbe,
      args: [{ webrtc: false }], // same on every site; the popup's manual check covers it
    });
    probe = res && res.result;
  } catch {
    return; // tab closed, navigated away, or a page extensions can't script
  }
  if (!probe) return;
  const [geo, persona, real, status] = await Promise.all([getLocal('geo'), getLocal('persona'), getLocal('real'), getLocal('status')]);
  const ctx = { ...auditContext({ settings, geo, persona, real, status }, site), acceptLanguage: await effectiveAcceptLanguage(host) };
  const result = scoreAudit(probe, ctx);
  const { checks = {} } = await chrome.storage.session.get('checks');
  checks[site] = { score: result.score, rows: result.rows, at: Date.now() };
  await chrome.storage.session.set({ checks });
  await showCheckBadge(tabId, site, result, settings.autoCheck.mode);
}

// Tabs whose badge shows a consistency problem: that wins over the tracking count.
const problemTabs = new Set();

/** Per-tab toolbar badge: red count of mismatches, amber "!" for minor ones, green check when clean. */
async function showCheckBadge(tabId, site, result, mode) {
  const bad = result.rows.filter((r) => r.status === 'bad').length;
  const warn = result.rows.filter((r) => r.status === 'warn').length;
  if (bad || warn) problemTabs.add(tabId);
  else problemTabs.delete(tabId);
  let text = '';
  let color = '#16a34a';
  if (bad) [text, color] = [String(bad), '#ef4444'];
  else if (warn) [text, color] = ['!', '#f59e0b'];
  else if (mode === 'always') text = '✓';
  const score = result.score === null ? '–' : result.score;
  const title = `Alibi · ${site}: ${score}/100\n${summarizeAudit(result)}`;
  try {
    if (text) {
      await chrome.action.setBadgeText({ tabId, text });
      await chrome.action.setBadgeBackgroundColor({ tabId, color });
    }
    await chrome.action.setTitle({ tabId, title });
  } catch { /* tab closed */ }
}

// ---------------- fingerprinting detector badge (P7) ----------------
async function trackTab(tabId, url) {
  const settings = await getSettings();
  if (!settings.enabled || !settings.modules.detect || settings.tracking.badge === false) return;
  let frames;
  try {
    frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: readCounters, args: [settings.token] });
  } catch {
    return;
  }
  const r = classifyTracking(mergeCounters(frames.map((f) => f.result)));
  if (!r.count || problemTabs.has(tabId)) return;
  const site = siteOf(hostOf(url));
  try {
    await chrome.action.setBadgeText({ tabId, text: String(r.count) });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#7c3aed' });
    await chrome.action.setTitle({
      tabId,
      title: `Alibi · ${site} tried ${r.count} fingerprinting technique${r.count === 1 ? '' : 's'}:\n` +
        r.techniques.map((t) => `• ${t.label}`).join('\n') + '\nOpen Alibi for what it got back.',
    });
  } catch { /* tab gone */ }
}

const trackTimers = new Map();
function scheduleTracking(tabId, url) {
  for (const t of trackTimers.get(tabId) || []) clearTimeout(t);
  // fingerprinting scripts often run a few seconds after load
  trackTimers.set(tabId, [3000, 10000].map((ms) => setTimeout(() => trackTab(tabId, url).catch(() => {}), ms)));
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'loading') {
    problemTabs.delete(tabId);
    // a new page: drop the previous page's per-tab result (falls back to the global badge) and
    // remember which persona generation it loads with
    chrome.action.setBadgeText({ tabId, text: null }).catch(() => {});
    chrome.action.setTitle({ tabId, title: '' }).catch(() => {});
    chrome.storage.session.get(['gen', 'tabGen']).then(({ gen = 0, tabGen = {} }) => {
      tabGen[tabId] = gen;
      return chrome.storage.session.set({ tabGen });
    }).catch(() => {});
    return;
  }
  if (info.status !== 'complete' || !hostOf(tab.url)) return;
  scheduleTracking(tabId, tab.url);
  clearTimeout(checkTimers.get(tabId));
  checkTimers.set(tabId, setTimeout(() => {
    checkTimers.delete(tabId);
    autoCheck(tabId, tab.url).catch((e) => console.warn('autoCheck', e));
  }, CHECK_DELAY_MS));
});

// ---------------- popup API ----------------
async function handle(msg) {
  switch (msg && msg.type) {
    case 'getState': {
      const [settings, real, geo, persona, status, usAvail] = await Promise.all([
        getSettings(), getLocal('real'), getLocal('geo'), getLocal('persona'), getLocal('status'), userScriptsAvailable(),
      ]);
      return { settings, real, geo, persona, status, userScriptsAvailable: usAvail };
    }
    case 'saveSettings': {
      const prev = await getSettings();
      const s = deepMerge(prev, msg.patch || {});
      await saveSettings(s);
      // Picked a city for a multi-timezone country: re-locate from the table, no lookup needed.
      const zc = msg.patch && msg.patch.vpn && msg.patch.vpn.zoneChoice;
      const geo = await getLocal('geo');
      if (zc && geo && (geo.provider === 'offline' || geo.provider === 'manual') && zc[geo.countryCode]) {
        const place = locateCountry(geo.countryCode, zc[geo.countryCode]);
        if (place) await chrome.storage.local.set({ geo: { ...geo, ...place } });
      }
      const r = await rebuild('settings');
      if (msg.patch && msg.patch.vpn && (msg.patch.vpn.provider !== undefined || msg.patch.vpn.onlineFallback !== undefined ||
        msg.patch.vpn.manualCountry !== undefined)) {
        refreshGeo({ force: true }).catch(() => {});
      }
      // Network lookup only when the VPN type changed, and never blocking the popup.
      if (msg.patch && msg.patch.vpn && msg.patch.vpn.type !== undefined && msg.patch.vpn.type !== prev.vpn.type) {
        scheduleAlarm().then(() => refreshGeo()).catch(() => {});
      } else if (msg.patch && msg.patch.vpn && msg.patch.vpn.checkMinutes !== undefined) {
        scheduleAlarm().catch(() => {});
      }
      if (msg.patch && (msg.patch.seed || msg.patch.enabled !== undefined)) scheduleRotation().catch(() => {});
      return r;
    }
    case 'sync': {
      const [status, avail] = await Promise.all([getLocal('status'), userScriptsAvailable()]);
      const s = await getSettings();
      const want = !s.enabled ? 'disabled' : avail ? 'userScripts' : 'fallback';
      const atHome = status && (status.mode === 'home' || status.mode === 'dropped');
      if (!status || (status.mode !== want && !(atHome && want !== 'disabled'))) {
        await rebuild('sync');
        return { rebuilt: true };
      }
      return { rebuilt: false };
    }
    case 'regenerateSeed':
      return newIdentity('seed regenerated');
    case 'refreshGeoIfDue': {
      // popup opened: re-check only if the last answer is old (no lookup on every click)
      const [s, geo] = await Promise.all([getSettings(), getLocal('geo')]);
      if (!exitCheckDue(s, geo, Date.now())) return { checked: false };
      return { checked: true, ...(await refreshGeo()) };
    }
    case 'refreshGeo': {
      const r = await refreshGeo({ force: true });
      if (!r.changed) await rebuild('geo refresh');
      return r;
    }
    case 'reportReal': {
      const real = (await getLocal('real')) || (await detectReal());
      const next = { ...real, gpu: msg.gpu || real.gpu, screen: msg.screen || real.screen };
      const key = (sc) => (sc ? [sc.width, sc.height, sc.availWidth, sc.availHeight, sc.dpr].join() : '');
      const changed = JSON.stringify(next.gpu) !== JSON.stringify(real.gpu) || key(next.screen) !== key(real.screen);
      await chrome.storage.local.set({ real: next });
      if (changed) await rebuild('real facts updated');
      return { changed };
    }
    case 'setSiteRule': {
      const s = await getSettings();
      await saveSettings({ ...s, siteRules: setRule(s.siteRules, msg.site, msg.module, !!msg.on) });
      return rebuild('site rule');
    }
    case 'newSiteIdentity':
      if (!msg.site) throw new Error('No site');
      return newSiteIdentity(msg.site);
    case 'setSiteRules': {
      const s = await getSettings();
      const siteRules = { ...(s.siteRules || {}) };
      if (msg.rule && Object.keys(msg.rule).length) siteRules[msg.site] = msg.rule;
      else delete siteRules[msg.site];
      await saveSettings({ ...s, siteRules });
      return rebuild('site preset');
    }
    case 'restoreSettings': {
      // already checked against the current settings by lib/backup.js (readBackup)
      const prev = await getSettings();
      await saveSettings({ ...msg.settings, token: prev.token, settingsVersion: prev.settingsVersion });
      await scheduleAlarm().catch(() => {});
      await scheduleRotation().catch(() => {});
      refreshGeo({ force: true }).catch(() => {});
      return rebuild('settings imported');
    }
    case 'resetSettings': {
      const prev = await getSettings();
      await saveSettings({ ...structuredClone(DEFAULT_SETTINGS), token: prev.token, masterSeed: prev.masterSeed,
        persona: { ...DEFAULT_SETTINGS.persona, salt: prev.persona.salt }, siteSalts: prev.siteSalts, home: prev.home, settingsVersion: DEFAULT_SETTINGS.settingsVersion });
      await scheduleAlarm().catch(() => {});
      await scheduleRotation().catch(() => {});
      return rebuild('settings reset');
    }
    case 'clearSiteRules': {
      const s = await getSettings();
      const siteRules = { ...(s.siteRules || {}) };
      delete siteRules[msg.site];
      await saveSettings({ ...s, siteRules });
      return rebuild('site rules cleared');
    }
    case 'toggleSite': {
      const s = await getSettings();
      const set = new Set(s.excludedSites);
      if (set.has(msg.site)) set.delete(msg.site);
      else set.add(msg.site);
      await saveSettings({ ...s, excludedSites: [...set] });
      return rebuild('site toggled');
    }
    case 'saveHome': {
      // Run with the VPN off: the IP the echo sees now is the home connection.
      const echo = await echoIp();
      const place = locateOffline(await loadGeoDb(), echo.ip, { loc: echo.loc });
      const s = await getSettings();
      const home = { ip: echo.ip, countryCode: (place && place.countryCode) || echo.loc || '', savedAt: Date.now() };
      await saveSettings({ ...s, home });
      await chrome.storage.session.set({ dropOverride: true }); // VPN is off on purpose right now
      await chrome.storage.local.set({ geo: { ...(place || {}), ip: echo.ip, checkedAt: Date.now(), stale: false } });
      await rebuild('home saved');
      return home;
    }
    case 'allowWithoutVpn': {
      await chrome.storage.session.set({ dropOverride: true });
      return rebuild('continue without VPN');
    }
    case 'redetect': {
      await detectReal();
      return rebuild('redetect');
    }
    default:
      throw new Error(`unknown message ${msg && msg.type}`);
  }
}

// Every service-worker wake-up: re-check the injection mode. Flipping "Allow User Scripts"
// fires no event, so without this the extension stays in weak (fallback) mode until the
// popup is opened or the browser restarts.
handle({ type: 'sync' }).catch((e) => console.warn('sync on wake', e));

// For the service-worker console and the end-to-end tests (test/e2e). Pages can't reach it.
globalThis.alibi = { handle, rebuild, refreshGeo, getSettings, resyncTabs, auditDiag };

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // the popup and Alibi's own pages (backup.html) only; never content scripts on websites
  const own = (sender.url || '').startsWith(chrome.runtime.getURL(''));
  if (sender.id !== chrome.runtime.id || !own) return false;
  handle(msg).then(
    (r) => sendResponse({ ok: true, result: r }),
    (e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }),
  );
  return true;
});
