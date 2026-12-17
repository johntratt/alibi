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
import { buildPersona, fakesDevice, osFromPlatform, gpuArchOf, randomHex } from './lib/personas.js';
import { lookupExit } from './lib/geo.js';
import { locateCountry } from './lib/geoip.js';
import { auditProbe, auditDiag, scoreAudit, auditContext, effectiveAcceptLanguage, summarizeAudit } from './lib/audit.js';
import { siteOf, hostOf } from './lib/site.js';
import { siteToken } from './lib/sitetoken.js';
import { connectionState, ROUTE_ERRORS, exitCheckDue, proxyKey, PROXY_RECHECK_DELAYS_MS } from './lib/connection.js';
import { readCounters, mergeCounters, classifyTracking } from './lib/tracking.js';
import { setRule } from './lib/siterules.js';
import { addedFonts, fontConfig } from './lib/fonts.js';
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
  settingsVersion: 5,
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
    onExitChange: 'mark', // open tabs after the exit changed: 'mark' (badge) | 'reload' (background tabs) | 'all'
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

/** Current settings. The first call upgrades old ones and creates the identity, exactly once. */
let settingsReady = null;
async function getSettings() {
  if (!settingsReady) settingsReady = prepareSettings();
  try {
    await settingsReady;
  } catch (e) {
    settingsReady = null;
    throw e;
  }
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings || !settings.masterSeed || !settings.token) { // storage was cleared meanwhile
    settingsReady = prepareSettings();
    return settingsReady;
  }
  return deepMerge(DEFAULT_SETTINGS, settings);
}

async function prepareSettings() {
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
  // v5 (1.5.0): shared and service workers showed the real device next to the made-up one, and
  // audio changes no longer touch sound a page knows.
  if (settings && (s.settingsVersion || 1) < 5) {
    s = { ...s, settingsVersion: 5, modules: { ...s.modules, sharedWorkers: true, serviceWorkers: true, audio: true } };
    await chrome.storage.local.set({ settings: s });
  }
  if (!s.masterSeed || !s.token) {
    s = { ...s, masterSeed: s.masterSeed || randomHex(16), token: s.token || randomHex(16) };
    await chrome.storage.local.set({ settings: s });
  }
  return s;
}

/**
 * Change the settings: `change(current)` returns the new ones. One at a time, so two changes made
 * at the same moment can't overwrite each other.
 */
let settingsQueue = Promise.resolve();
function updateSettings(change) {
  const run = settingsQueue.then(async () => {
    const next = change(await getSettings());
    await chrome.storage.local.set({ settings: next });
    return next;
  });
  settingsQueue = run.catch(() => {});
  return run;
}

async function getLocal(key) {
  return (await chrome.storage.local.get(key))[key] || null;
}

// ---------------- real-browser facts ----------------
/**
 * The real graphics card, so the persona can pick a sibling before the popup was ever opened.
 * Null when WebGL isn't available here or runs in software (the popup then reports it instead).
 */
function realGpu() {
  try {
    const gl = new OffscreenCanvas(1, 1).getContext('webgl');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = { vendor: gl.getParameter(ext.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) };
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return gpuArchOf(gpu) ? gpu : null; // unknown or software renderer: don't guess
  } catch {
    return null;
  }
}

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
  if (!real.gpu) real.gpu = realGpu();
  await chrome.storage.local.set({ real });
  return real;
}

// ---------------- injection ----------------
let coreSourceCache = null;
async function coreSource() {
  if (!coreSourceCache) {
    const read = async (f) => (await fetch(chrome.runtime.getURL(f))).text();
    const [siteCfg, core] = await Promise.all([read('sitecfg.js'), read('inject.js')]);
    // the page's copy of the settings is cut down to its own site before the core starts
    coreSourceCache = `${siteCfg}\nconst __ALIBI_CFG__ = alibiSiteConfig(__ALIBI_ALL__);\n${core}`;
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
    // one invalid pattern would make Chrome reject the whole registration, on every site
    if (/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/i.test(d) && !/^[\d.]+$/.test(d)) out.push(`*://${d}/*`, `*://*.${d}/*`);
    else if (/^[\d.]+$|^\[[0-9a-f:.]+\]$/i.test(d || '')) out.push(`*://${d}/*`); // IP addresses have no subdomains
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

/**
 * Replace scripts in place. Removing them first would leave a moment without any, and a page
 * opened in that moment would see the real device.
 */
async function putScripts(api, get, update, scripts) {
  const known = new Set((await api[get]()).map((s) => s.id));
  const fresh = scripts.filter((s) => !known.has(s.id));
  const changed = scripts.filter((s) => known.has(s.id));
  if (changed.length) await api[update](changed);
  if (fresh.length) await api[get === 'getScripts' ? 'register' : 'registerContentScripts'](fresh);
}
const putUserScripts = (scripts) => putScripts(chrome.userScripts, 'getScripts', 'update', scripts);
const putContentScripts = (scripts) => putScripts(chrome.scripting, 'getRegisteredContentScripts', 'updateContentScripts', scripts);

async function registerInjection(cfg, settings) {
  const excludeMatches = excludeMatchesFor(settings.excludedSites);
  await chrome.storage.local.set({ injectCfg: cfg });
  const common = {
    matches: ['<all_urls>'],
    runAt: 'document_start',
    allFrames: true,
    matchOriginAsFallback: true,
    persistAcrossSessions: true,
    excludeMatches, // also when empty: an update keeps what it isn't told
  };

  if (await userScriptsAvailable()) {
    // User scripts can't reach sandboxed and data: frames: serve those through the bridge.
    // Registered first, because scripts run in that order: the core asks the bridge about private windows.
    await putContentScripts([
      { ...common, id: BRIDGE_ID, js: ['frames.js', 'sitecfg.js', 'bridge.js'], world: 'ISOLATED' },
      { ...common, id: SCRIPT_ID, js: ['inject.js'], world: 'MAIN' },
    ]).catch((e) => console.warn('sandboxed frames', e)); // the pages themselves are covered
    const code = `(function(__ALIBI_ALL__){\n${await coreSource()}\n})(${JSON.stringify(cfg)});\n//# sourceURL=${SOURCE_URL}`;
    const script = {
      id: SCRIPT_ID,
      matches: ['<all_urls>'],
      js: [{ code }],
      runAt: 'document_start',
      allFrames: true,
      world: 'MAIN',
      excludeMatches,
    };
    await putUserScripts([script]);
    return 'userScripts';
  }

  // Fallback: static core + async bridge (weak: early inline scripts can win the race).
  await putContentScripts([
    { ...common, id: BRIDGE_ID, js: ['sitecfg.js', 'bridge.js'], world: 'ISOLATED' },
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

/** What private windows use instead: another random identity, replaced when the last one closes. */
async function privateIdentity(settings, real, geo, persona) {
  let { privateSeed } = await chrome.storage.session.get('privateSeed');
  if (!privateSeed) {
    privateSeed = randomHex(16);
    await chrome.storage.session.set({ privateSeed });
  }
  const own = { ...settings, masterSeed: privateSeed };
  const p = buildPersona({ settings: own, real, geo: settings.vpn.type !== 'none' ? geo : null });
  // the request headers are the same for all windows, so what they say has to stay the same too
  const { userAgent, appVersion, platform, uaData } = persona.nav;
  p.nav = { ...p.nav, userAgent, appVersion, platform, uaData };
  if (persona.braveDeferral) Object.assign(p, { label: persona.label, braveDeferral: true });
  await chrome.storage.session.set({ privatePersona: p });
  return { settings: own, persona: p };
}

/** Fonts on this computer that a fresh install of the persona's system doesn't have. */
async function installedExtras(os) {
  try {
    const list = await chrome.fontSettings.getFontList();
    return addedFonts(os, [...new Set(list.flatMap((f) => [f.fontId, f.displayName]).filter(Boolean))]);
  } catch {
    return []; // not available in this browser
  }
}

function makeInjectConfig(settings, persona, geo, real, added = []) {
  let m = settings.modules;
  const vpnOn = settings.vpn.type !== 'none';
  if (!fakesDevice(persona)) m = { ...m, sharedWorkers: false, serviceWorkers: false }; // nothing to contradict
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
    fonts: m.fonts ? { ...fontConfig(persona.os || (real && real.os)), hide: added } : null,
    closeOnDrop: vpnOn && !settings.connection.auto && settings.connection.onDrop === 'block',
  };
}

// ---------------- rebuild pipeline ----------------
// Strictly one at a time, in order: two overlapping rebuilds would both register the page scripts,
// and the second one fails with "Duplicate script ID".
let rebuildQueue = Promise.resolve();
function rebuild(reason = '') {
  const run = rebuildQueue.then(() => rebuildNow(reason));
  rebuildQueue = run.catch(() => {});
  return run;
}

async function rebuildNow(reason) {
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
  const justDropped = await applyDropBlock(conn.block).catch((e) => status.errors.push(`block: ${e.message}`));
  if (justDropped === true) await chrome.storage.session.set({ dropClosed: await closeConnections(settings) });
  if (conn.block) status.closed = (await chrome.storage.session.get('dropClosed')).dropClosed || [];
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
  const added = await installedExtras(persona.os || real.os);
  await chrome.storage.session.set({ addedFonts: added });
  const cfg = makeInjectConfig(settings, persona, geo, real, added);
  if (await chrome.extension.isAllowedIncognitoAccess()) {
    const own = await privateIdentity(settings, real, geo, persona);
    const { masterSeed, nav, gpu, screen } = makeInjectConfig(own.settings, own.persona, geo, real);
    cfg.private = { masterSeed, nav, gpu, screen };
  }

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

/** Close the WebSockets open tabs still have from before the drop (new ones are blocked already). Returns their hosts. */
async function closeConnections(settings) {
  const tabs = await chrome.tabs.query({});
  const ask = async (question) => (await Promise.all(tabs.map(async (t) => {
    const host = hostOf(t.url);
    if (!host) return [];
    const frames = await chrome.scripting.executeScript({
      target: { tabId: t.id, allFrames: true }, world: 'ISOLATED', func: auditDiag, args: [await siteToken(settings, siteOf(host)), question],
    }).catch(() => []);
    return frames.flatMap((f) => (Array.isArray(f.result) ? f.result : []));
  }))).flat();
  const closed = await ask('drop');
  await new Promise((r) => { setTimeout(r, 300); }); // workers answer a moment later
  return [...closed, ...await ask('dropped')];
}

/**
 * Block every request made by tabs while the VPN is down (the extension's own lookups go through).
 * True when the block was just switched on.
 */
async function applyDropBlock(on) {
  const rules = await chrome.declarativeNetRequest.getSessionRules();
  const has = rules.some((r) => r.id === BLOCK_RULE);
  if (on === has) return false;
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
  return on;
}

// ---------------- live re-sync of open tabs (P6) ----------------
// Each exit/connection change bumps a generation. Tabs remember the generation they loaded with,
// so after a change Alibi knows which open tabs still run the old persona.
async function bumpGeneration() {
  const { gen = 0 } = await chrome.storage.session.get('gen');
  await chrome.storage.session.set({ gen: gen + 1 });
  return gen + 1;
}

const RELOAD_GRACE_MS = 8000; // a moment to finish a sentence before the tab in use reloads
async function isStale(tabId) {
  const { gen = 0, tabGen = {} } = await chrome.storage.session.get(['gen', 'tabGen']);
  const t = await chrome.tabs.get(tabId);
  return !!hostOf(t.url) && (tabGen[tabId] || 0) < gen;
}
async function reloadIfStale(tabId) {
  if (!await isStale(tabId) || (await chrome.tabs.get(tabId)).audible) return;
  // never throw away something the user is typing
  const frames = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => [...document.querySelectorAll('input, textarea')].some((e) => !['hidden', 'checkbox', 'radio', 'submit', 'button'].includes(e.type) && e.value !== e.defaultValue) ||
      !!(document.activeElement && document.activeElement.isContentEditable && document.activeElement.textContent.trim()),
  }).catch(() => []);
  if (!frames.some((f) => f.result)) await chrome.tabs.reload(tabId);
}

/**
 * Bring an open tab to the new exit without a reload: clock, language, location and WebRTC address,
 * in its frames and workers too. True when nothing is left that a reload would change.
 */
async function moveTab(t, settings, cfg) {
  const off = (settings.siteRules || {})[siteOf(hostOf(t.url))] || {}; // shields off here: the real values
  const to = {
    timezone: (off.timezone !== false && cfg.modules.timezone && cfg.timezone) || cfg.realTimezone,
    locale: off.intl !== false && cfg.modules.intl ? cfg.locale : null,
    languages: off.navigator !== false && cfg.modules.navigator !== false ? cfg.nav.languages : null,
    exitIp: cfg.webrtc.exitIp,
    geo: cfg.geo,
  };
  const frames = await chrome.scripting.executeScript({
    target: { tabId: t.id, allFrames: true }, world: 'ISOLATED', func: auditDiag,
    args: [await siteToken(settings, siteOf(hostOf(t.url))), 'move', to],
  });
  return frames.length > 0 && frames.every((f) => f.result === true);
}

async function resyncTabs(settings) {
  const { gen = 0, tabGen = {} } = await chrome.storage.session.get(['gen', 'tabGen']);
  const tabs = await chrome.tabs.query({});
  const [persona, cfg] = await Promise.all([getLocal('persona'), getLocal('injectCfg')]);
  const old = tabs.filter((t) => hostOf(t.url) && (tabGen[t.id] || 0) < gen);
  const moved = await Promise.all(old.map((t) => (persona && cfg ? moveTab(t, settings, cfg).catch(() => false) : false)));
  const { tabGen: now = {} } = await chrome.storage.session.get('tabGen');
  old.forEach((t, i) => { if (moved[i]) now[t.id] = gen; });
  await chrome.storage.session.set({ tabGen: now });
  for (const [i, t] of old.entries()) {
    if (moved[i]) {
      chrome.action.setBadgeText({ tabId: t.id, text: null }).catch(() => {}); // in case it was OLD
      continue;
    }
    const mode = settings.connection.onExitChange;
    if (mode !== 'mark' && !t.active && !t.audible) {
      chrome.tabs.reload(t.id).catch(() => {});
    } else {
      if (mode === 'all' && !t.audible) setTimeout(() => reloadIfStale(t.id).catch(() => {}), RELOAD_GRACE_MS);
      chrome.action.setBadgeText({ tabId: t.id, text: 'OLD' }).catch(() => {});
      chrome.action.setBadgeBackgroundColor({ tabId: t.id, color: '#f59e0b' }).catch(() => {});
      chrome.action.setTitle({ tabId: t.id, title: 'Alibi: this tab is from before your VPN changed. Reload it to match.' }).catch(() => {});
    }
  }
}

// ---------------- VPN exit discovery ----------------
async function refreshGeo({ force = false } = {}) {
  const settings = await getSettings();
  if (!force && (!settings.enabled || settings.vpn.type === 'none')) return { changed: false, geo: await getLocal('geo') };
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

const freshIdentity = (s) => ({ ...s, masterSeed: randomHex(16), token: randomHex(16), persona: { ...s.persona, salt: randomHex(4) } });

/** New master seed: new GPU pick, core count, canvas pattern and device IDs everywhere. */
async function newIdentity(reason) {
  await updateSettings(freshIdentity);
  return rebuild(reason);
}

/**
 * New identity for one site: a new per-site salt (new canvas/audio/WebGL patterns there) and the
 * site's cookies and storage cleared, since old cookies would link the new identity to the old one.
 */
async function newSiteIdentity(site) {
  await updateSettings((s) => ({ ...s, siteSalts: { ...(s.siteSalts || {}), [site]: randomHex(8) } }));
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
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }).catch(() => {});
  await getSettings();
  await detectReal();
  await scheduleAlarm();
  await refreshGeo();
  await rebuild('installed');
});

chrome.runtime.onStartup.addListener(async () => {
  const s = await getSettings();
  if (s.seed.rotate === 'startup') await updateSettings(freshIdentity);
  await detectReal();
  await scheduleAlarm();
  await refreshGeo();
  await rebuild('startup');
});

// Every private session starts as somebody new.
chrome.windows.onCreated.addListener((w) => {
  if (w.incognito) chrome.storage.session.set({ privateOpen: true });
});
chrome.windows.onRemoved.addListener(async () => {
  const { privateOpen } = await chrome.storage.session.get('privateOpen');
  if (!privateOpen || (await chrome.windows.getAll()).some((w) => w.incognito)) return;
  await chrome.storage.session.remove(['privateOpen', 'privateSeed']);
  await rebuild('private windows closed');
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
    frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'ISOLATED', func: readCounters, args: [await siteToken(settings, siteOf(hostOf(url)))] });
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
      const { privatePersona, addedFonts: extras } = await chrome.storage.session.get(['privatePersona', 'addedFonts']);
      return { addedFonts: extras, settings, real, geo, persona, status, userScriptsAvailable: usAvail, privatePersona };
    }
    case 'saveSettings': {
      let prev;
      const s = await updateSettings((cur) => {
        prev = cur;
        return deepMerge(cur, msg.patch || {});
      });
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
        refreshGeo({ force: s.enabled }).catch(() => {});
      }
      // Network lookup only when the VPN type changed, and never blocking the popup.
      // Pausing stops the regular exit checks; turning Alibi back on starts them again.
      if (s.vpn.type !== prev.vpn.type || s.enabled !== prev.enabled) {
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
      await updateSettings((s) => ({ ...s, siteRules: setRule(s.siteRules, msg.site, msg.module, !!msg.on) }));
      return rebuild('site rule');
    }
    case 'newSiteIdentity':
      if (!msg.site) throw new Error('No site');
      return newSiteIdentity(msg.site);
    case 'setSiteRules': {
      await updateSettings((s) => {
        const siteRules = { ...(s.siteRules || {}) };
        if (msg.rule && Object.keys(msg.rule).length) siteRules[msg.site] = msg.rule;
        else delete siteRules[msg.site];
        return { ...s, siteRules };
      });
      return rebuild('site preset');
    }
    case 'restoreSettings': {
      // already checked against the current settings by lib/backup.js (readBackup)
      const s = await updateSettings((prev) => ({ ...msg.settings, token: prev.token, settingsVersion: prev.settingsVersion }));
      await scheduleAlarm().catch(() => {});
      await scheduleRotation().catch(() => {});
      refreshGeo({ force: s.enabled }).catch(() => {});
      return rebuild('settings imported');
    }
    case 'resetSettings': {
      await updateSettings((prev) => ({ ...structuredClone(DEFAULT_SETTINGS), token: prev.token, masterSeed: prev.masterSeed,
        persona: { ...DEFAULT_SETTINGS.persona, salt: prev.persona.salt }, siteSalts: prev.siteSalts, home: prev.home, settingsVersion: DEFAULT_SETTINGS.settingsVersion }));
      await scheduleAlarm().catch(() => {});
      await scheduleRotation().catch(() => {});
      return rebuild('settings reset');
    }
    case 'clearSiteRules': {
      await updateSettings((s) => {
        const siteRules = { ...(s.siteRules || {}) };
        delete siteRules[msg.site];
        return { ...s, siteRules };
      });
      return rebuild('site rules cleared');
    }
    case 'toggleSite': {
      await updateSettings((s) => {
        const set = new Set(s.excludedSites);
        if (set.has(msg.site)) set.delete(msg.site);
        else set.add(msg.site);
        return { ...s, excludedSites: [...set] };
      });
      return rebuild('site toggled');
    }
    case 'saveHome': {
      // Run with the VPN off: the IP the echo sees now is the home connection.
      const echo = await echoIp();
      const place = locateOffline(await loadGeoDb(), echo.ip, { loc: echo.loc });
      const home = { ip: echo.ip, countryCode: (place && place.countryCode) || echo.loc || '', savedAt: Date.now() };
      await updateSettings((s) => ({ ...s, home }));
      await chrome.storage.session.set({ dropOverride: true }); // VPN is off on purpose right now
      await chrome.storage.local.set({ geo: { ...(place || {}), ip: echo.ip, checkedAt: Date.now(), stale: false } });
      await rebuild('home saved');
      return home;
    }
    case 'allowWithoutVpn': {
      await chrome.storage.session.set({ dropOverride: true });
      return rebuild('continue without VPN');
    }
    case 'tabStale':
      return isStale(msg.tabId).catch(() => false);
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

// ---------------- page security policies ----------------
// Some pages forbid workers from blob: URLs, which is how Alibi starts them. Remember each frame's
// policy while it loads; bridge.js in that frame asks for it right away.
const policies = new Map(); // "tab/frame" -> policy strings
chrome.webRequest.onHeadersReceived.addListener((d) => {
  const list = (d.responseHeaders || []).filter((h) => h.name.toLowerCase() === 'content-security-policy' && h.value).map((h) => h.value);
  if (list.length) policies.set(`${d.tabId}/${d.frameId}`, list);
  else policies.delete(`${d.tabId}/${d.frameId}`);
}, { urls: ['<all_urls>'], types: ['main_frame', 'sub_frame'] }, ['responseHeaders']);
chrome.tabs.onRemoved.addListener((tabId) => {
  for (const k of policies.keys()) if (k.startsWith(`${tabId}/`)) policies.delete(k);
});

// For the service-worker console and the end-to-end tests (test/e2e). Pages can't reach it.
globalThis.alibi = { handle, rebuild, refreshGeo, getSettings, resyncTabs, auditDiag, readCounters, siteToken };

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id === chrome.runtime.id && sender.tab && msg && msg.type === 'csp') {
    sendResponse({ ok: true, result: policies.get(`${sender.tab.id}/${sender.frameId}`) || [] });
    return false;
  }
  // everything else: the popup and Alibi's own pages only; never content scripts on websites
  const own = (sender.url || '').startsWith(chrome.runtime.getURL(''));
  if (sender.id !== chrome.runtime.id || !own) return false;
  handle(msg).then(
    (r) => sendResponse({ ok: true, result: r }),
    (e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }),
  );
  return true;
});
