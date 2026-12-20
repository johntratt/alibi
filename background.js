/**
 * Alibi — service worker.
 *
 * Responsibilities
 *  1. Keep user settings, the master seed and the real-browser facts.
 *  2. Discover the VPN exit node (IP / country / timezone) and rebuild when it changes.
 *  3. Build the coherent persona and hand it to the MAIN-world core with chrome.userScripts (config
 *     baked into the code string, synchronous). Without "Allow User Scripts" nothing is injected:
 *     a page could look before Alibi starts, and the popup must not call that protection.
 *  4. Apply declarativeNetRequest header rules and the WebRTC IP-handling policy,
 *     without ever touching proxy/routing settings owned by a VPN.
 */
import { buildPersona, fakesDevice, osFromPlatform, gpuArchOf, randomHex } from './lib/personas.js';
import { lookupExit } from './lib/geo.js';
import { locateCountry } from './lib/geoip.js';
import { auditProbe, scoreAudit, auditContext, effectiveAcceptLanguage, summarizeAudit } from './lib/audit.js';
import { siteOf, hostOf } from './lib/site.js';
import { askFrames, pageStart, tabProtection } from './lib/ask.js';
import { configFor, pageScript } from './lib/sitecfg.js';
import { connectionState, isGuarded, browsesFreely, expectsVpn, isVpn, isHome, networkOf, proxyProof, fallsBack, proofOf, DOUBT_ERRORS, ROUTE_ERRORS, exitCheckDue, proxyKey, PROXY_RECHECK_DELAYS_MS, WATCH_EXIT_MS } from './lib/connection.js';
import { mergeCounters, classifyTracking } from './lib/tracking.js';
import { setRule } from './lib/siterules.js';
import { addedFonts, fontConfig } from './lib/fonts.js';
import { echoIp, echoOtherFamily, secondOpinion, isServerNetwork, loadGeoDb, locateOffline } from './lib/geo.js';
import { buildHeaderRules, applyHeaderRules } from './lib/headers.js';

// ---------------- timeline of the background, for the network lab ----------------
// Times and fixed labels only, never sites or addresses. In session storage, which lives in memory
// and is gone when the browser closes. tools/netlab.js reads it to line up the background's moves
// with what the network saw.
const timeline = [];
let timelineWrite = null;
function mark(what) {
  timeline.push([Date.now(), what]);
  if (timeline.length > 80) timeline.shift();
  timelineWrite ??= setTimeout(() => {
    timelineWrite = null;
    chrome.storage.session.get('timeline').then(({ timeline: before = [] }) => {
      const merged = [...before.filter(([t]) => t < timeline[0][0]), ...timeline].slice(-200);
      return chrome.storage.session.set({ timeline: merged });
    }).catch(() => {});
  }, 50);
}
mark('background started');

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
  settingsVersion: 6,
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
const BLOCK_RULE = 3001; // session rule while the VPN is down or not confirmed
// Session rules are gone when the browser starts. So a permanent rule holds back pages until
// Alibi has confirmed the VPN, and this session's rule lets them through.
const STARTUP_RULE = 3002;
const CONFIRMED_RULE = 3003;
const RETRY_ALARM = 'alibi-retry';
const WATCH_ALARM = 'alibi-watch'; // only starts the background: see stayAwake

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
  if (!settings || !settings.masterSeed) { // storage was cleared meanwhile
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
  // v6: no more token (pages and the extension talk over an object now, see bridge.js), and the
  // seed is replaced once: before this version a page could read it.
  if (settings && (s.settingsVersion || 1) < 6) {
    const { token, ...rest } = s;
    s = { ...rest, settingsVersion: 6, masterSeed: '' };
    await chrome.storage.local.remove('injectCfg');
  }
  if (!s.masterSeed) {
    s = { ...s, masterSeed: randomHex(16) };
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

async function getSession(key) {
  return (await chrome.storage.session.get(key))[key] || null;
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
    coreSourceCache = await read('inject.js');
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
  const known = new Map((await api[get]()).map((s) => [s.id, s]));
  const fresh = scripts.filter((s) => !known.has(s.id));
  // Only what really changed: after an update the browser loads the file again, and a page opened
  // in that moment gets it late.
  const same = (a, b) => Object.keys(b).every((k) => JSON.stringify(a[k] ?? []) === JSON.stringify(b[k]));
  // All of them then, in order: one updated by itself would run behind the others from then on.
  const old = scripts.filter((s) => known.has(s.id));
  if (old.some((s) => !same(known.get(s.id), s))) await api[update](old);
  if (fresh.length) await api[get === 'getScripts' ? 'register' : 'registerContentScripts'](fresh);
}
const putUserScripts = (scripts) => putScripts(chrome.userScripts, 'getScripts', 'update', scripts);
const putContentScripts = (scripts) => putScripts(chrome.scripting, 'getRegisteredContentScripts', 'updateContentScripts', scripts);

async function registerInjection(cfg, settings) {
  if (!await userScriptsAvailable()) {
    await unregisterAll();
    return 'needsUserScripts';
  }
  const excludeMatches = excludeMatchesFor(settings.excludedSites);
  await chrome.storage.session.set({ injectCfg: cfg }); // in memory only: it holds the private windows' identity
  const common = {
    matches: ['<all_urls>'],
    runAt: 'document_start',
    allFrames: true,
    matchOriginAsFallback: true,
    persistAcrossSessions: true,
    excludeMatches, // also when empty: an update keeps what it isn't told
  };

  // Registered first, because scripts run in that order: the core asks the bridge for its line.
  // The second one is for frames user scripts can't reach (sandboxed, data:, blob:, srcdoc).
  // Those can't be given any values in time, only which files run: that tells them what to hide.
  const veils = [];
  if (cfg.modules.navigator && cfg.modules.canvas && cfg.modules.webgl) veils.push('veil/device.js');
  if (cfg.modules.timezone) veils.push('veil/clock.js');
  await putContentScripts([
    { ...common, id: BRIDGE_ID, js: [...veils, 'bridge.js', 'tie.js'], world: 'ISOLATED' },
    { ...common, id: SCRIPT_ID, js: ['inject.js'], world: 'MAIN' },
  ]);
  await putUserScripts([{
    id: SCRIPT_ID,
    matches: ['<all_urls>'],
    js: [{ code: `${pageScript(cfg, await coreSource())}\n//# sourceURL=${SOURCE_URL}` }],
    runAt: 'document_start',
    allFrames: true,
    world: 'MAIN',
    excludeMatches,
  }]);
  return 'userScripts';
}

// ---------------- WebRTC policy (VPN aware) ----------------
async function applyWebRtcPolicy(settings, blocked = false) {
  const setting = chrome.privacy.network.webRTCIPHandlingPolicy;
  const cur = await setting.get({});
  const control = cur.levelOfControl;
  const ours = control === 'controllable_by_this_extension' || control === 'controlled_by_this_extension';
  let want = null;
  if (settings.enabled && settings.modules.webrtc && settings.webrtc.policy === 'auto') {
    if (settings.vpn.type === 'system') want = 'default_public_interface_only';
    if (settings.vpn.type === 'extension') want = 'disable_non_proxied_udp';
  }
  if (blocked) want = 'disable_non_proxied_udp'; // the blocking rules don't reach calls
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
    masterSeed: settings.masterSeed,
    rotate: settings.seed.rotate === 'load' ? 'load' : null,
    siteSalts: settings.siteSalts || {},
    siteRules: settings.siteRules || {},
    modules: { ...m, timezone: m.timezone && !!persona.timezone, intl: m.intl && !!persona.locale },
    nav: persona.nav,
    gpu: persona.gpu,
    screen: persona.screen,
    timezone: persona.timezone,
    tzChecked: !!(real && real.timezone), // buildPersona compared it with the real zone already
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
    await applyStartupGuard(false).catch(() => {});
    await applyNoGuessing(false).catch(() => {});
    await holdPages(false).catch(() => {});
    stayAwake(false);
    watchExit(false);
    tiePages(false);
    guardedNow = false;
    await chrome.storage.session.set({ guarded: false });
    status.webrtc = await applyWebRtcPolicy(settings).catch((e) => ({ error: e.message }));
    status.mode = 'disabled';
    await chrome.storage.local.set({ status, persona: null });
    await updateBadge(settings, geo, status);
    return status;
  }

  // Home / VPN / dropped (P4, P5)
  const conn = await currentConnection(settings, geo);
  status.connection = conn;
  await applyDropBlock(conn.block).catch((e) => status.errors.push(`block: ${e.message}`));
  // Asleep, the background needs to start before it hears that the VPN let go of the proxy: with a
  // real VPN extension one request got out at home in 9 of 20 disconnects then, and in none of 20
  // while it was running. So it stays running for as long as it guards the VPN.
  status.keptAwake = conn.block || isGuarded(settings);
  stayAwake(status.keptAwake);
  // the popup must not say "protected" while open tabs are still being told
  const before = await getLocal('status');
  if (before && before.connection) await chrome.storage.local.set({ status: { ...before, connection: conn } });
  await holdPages(conn.block).catch((e) => status.errors.push(`hold: ${e.message}`));
  guardedNow = isGuarded(settings);
  // a VPN extension with a fixed server can't drop without changing the setting; all others can
  // Browsing without one is fine too: then only to match the VPN soon after it comes or goes, and not
  // worth keeping the background running for.
  watchExit((guardedNow || browsesFreely(settings)) && !!geo && (settings.vpn.type === 'system' || geo.proof !== 'proxy' || !!geo.direct));
  // for a background that the browser stopped anyway: the first thing it reads after waking
  if ((await chrome.storage.session.get('guarded')).guarded !== guardedNow) await chrome.storage.session.set({ guarded: guardedNow });
  tiePages(guardedNow, settings.excludedSites);
  if (update.problem) status.errors.push(update.problem);
  updateWhenSafe(isGuarded(settings), conn).catch((e) => console.warn('update', e));
  await applyNoGuessing(isGuarded(settings)).catch((e) => status.errors.push(`preconnect: ${e.message}`));
  await applyStartupGuard(isGuarded(settings)).catch((e) => status.errors.push(`startup guard: ${e.message}`));
  if (!conn.block) await chrome.storage.session.remove('dropClosed');
  else if (conn.state !== 'unknown') { // a moment of checking is no reason to cut calls and chats
    let { dropClosed } = await chrome.storage.session.get('dropClosed');
    if (!dropClosed) await chrome.storage.session.set({ dropClosed: dropClosed = await closeConnections() });
    status.closed = dropClosed;
  }
  if (!conn.spoof) {
    // at home (auto mode) or VPN dropped with "pause": fully native, consistent with the real IP
    await unregisterAll();
    await applyHeaderRules([]);
    status.webrtc = await applyWebRtcPolicy({ ...settings, enabled: false }, conn.block).catch((e) => ({ error: e.message }));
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
    // without the page scripts, changed headers would only contradict what the page says
    await applyHeaderRules(status.mode === 'userScripts' ? buildHeaderRules(persona, settings) : []);
  } catch (e) {
    status.errors.push(`headers: ${e.message}`);
  }
  try {
    status.webrtc = await applyWebRtcPolicy(settings, conn.block);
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
  const errors = status.errors || [];
  if (!settings.enabled) {
    text = 'off';
    color = '#6b7280';
  } else if (errors.some((e) => /^(block|hold|startup guard):/.test(e))) { // before "DROP", which says that blocking works
    text = 'err';
    color = '#ef4444';
  } else if (conn.dropped) {
    text = 'DROP';
    color = '#ef4444';
  } else if (conn.block) {
    text = ['stale', 'unproven'].includes(conn.state) ? 'VPN?' : '…';
    color = '#f59e0b';
  } else if (conn.state === 'home' && !conn.spoof) {
    text = 'home';
    color = '#6b7280';
  } else if (status.mode === 'needsUserScripts') {
    text = '!';
    color = '#ef4444';
  } else if (status.mode === 'error' || errors.length) {
    text = 'err';
    color = '#ef4444';
  } else if (settings.vpn.type !== 'none' && geo && geo.countryCode) {
    text = geo.countryCode;
    // green only for a VPN Alibi recognised; blue without one, when the user is fine with that
    color = conn.state === 'vpn' && !conn.leak && !geo.stale ? '#16a34a' : conn.state === 'novpn' ? '#3b82f6' : '#f59e0b';
  }
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
}

/**
 * While an extension is replaced by a new version, the browser drops its rules for about 50 ms.
 * It waits with an update while the extension is busy, so be busy as long as sites are blocked.
 */
let awake = null;
function stayAwake(on) {
  if (on && !awake) awake = setInterval(() => chrome.runtime.getPlatformInfo(), 20_000);
  if (!on && awake) awake = clearInterval(awake) || null;
  // If the browser stops the background anyway (an update, memory, a crash), an alarm starts it
  // again within about 30 seconds instead of at the next event, which may be the VPN dropping.
  if (on) chrome.alarms.get(WATCH_ALARM).then((a) => a || chrome.alarms.create(WATCH_ALARM, { periodInMinutes: 0.5 })).catch(() => {});
  else chrome.alarms.clear(WATCH_ALARM).catch(() => {});
}

/**
 * Lines that open pages hold to this background (tie.js). When the browser stops it, they break, and
 * the pages start it again at once; the alarm above needs up to 30 seconds.
 */
const ties = new Set();
let tied = false;
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'alibi-tie' || !port.sender || port.sender.id !== chrome.runtime.id) return;
  if (!ties.size) mark('an open page holds a line');
  ties.add(port);
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; ties.delete(port); });
  // just started, it may not know yet whether it guards
  chrome.storage.session.get('guarded').then(({ guarded }) => port.postMessage(!!guarded)).catch(() => {});
});
/** Tell the pages whether to wake Alibi. Pages from before (an update, guarding just turned on) get a line too. */
function tiePages(on, excluded = []) {
  if (on === tied) return;
  tied = on;
  for (const port of ties) try { port.postMessage(on); } catch { /* closed meanwhile */ }
  if (!on) return;
  chrome.tabs.query({}).then((tabs) => {
    for (const t of tabs) {
      const host = hostOf(t.url);
      if (host && !excluded.includes(siteOf(host))) chrome.scripting.executeScript({ target: { tabId: t.id }, injectImmediately: true, files: ['tie.js'] }).catch(() => {});
    }
  }).catch(() => {});
}

/**
 * The browser connects to sites and looks up names ahead of time, before any rule is asked. Off for
 * as long as Alibi watches over the VPN: the browser remembers it, so it also counts at the next start.
 */
async function applyNoGuessing(on) {
  const guess = chrome.privacy.network.networkPredictionEnabled;
  const { levelOfControl, value } = await guess.get({});
  if (on && value && /^control/.test(levelOfControl)) await guess.set({ value: false });
  if (!on && levelOfControl === 'controlled_by_this_extension') await guess.clear({});
}

/** Blocking rules can't reach calls (WebRTC): tell the open pages. */
async function holdPages(on) {
  const { pagesHeld = false } = await chrome.storage.session.get('pagesHeld');
  if (on === pagesHeld) return;
  await chrome.storage.session.set({ pagesHeld: on });
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map((t) => (hostOf(t.url) ? askFrames(t.id, 'hold', on).catch(() => {}) : null)));
}

/** Close the WebSockets open tabs still have from before the drop (new ones are blocked already). Returns their hosts. */
async function closeConnections() {
  mark('closing connections');
  const tabs = await chrome.tabs.query({});
  const ask = async (question) => (await Promise.all(tabs.map(async (t) => {
    if (!hostOf(t.url)) return [];
    return (await askFrames(t.id, question).catch(() => [])).flatMap((r) => (Array.isArray(r) ? r : []));
  }))).flat();
  const closed = await ask('drop');
  await new Promise((r) => { setTimeout(r, 300); }); // workers answer a moment later
  closed.push(...await ask('dropped'));
  // Nobody could tell a page without Alibi (too early, or turned off for that site), or a worker Alibi
  // doesn't reach, and blocking rules don't end calls and open WebSockets. Load the page again: it is blocked then, and comes back with the VPN.
  await Promise.all(tabs.map(async (t) => {
    if (!hostOf(t.url) || await pageStart(t.id) === null) return; // blocked already
    const p = await tabProtection(t.id);
    if (!p || p.covered < p.frames || p.plain || p.deaf) await chrome.tabs.reload(t.id).then(() => mark('page Alibi couldn\'t tell reloaded'), () => {});
  }));
  mark('connections closed');
  return closed;
}

// A confirmation names the exit it's about. A rebuild reads the exit first and the confirmation a moment
// later: with a plain yes, an answer saved in between ("you're at home") passed for a yes to the exit
// before it, and the block was lifted for about 30 ms.
const exitKey = (geo) => JSON.stringify([geo.ip, geo.countryCode, !!geo.stale, geo.other && geo.other.ip, geo.proof, geo.other && geo.other.proof].map((x) => x ?? null));
/** Save what a check found, as confirmed. Both at once: a doubt that comes later is also written later, and wins. */
const saveExit = (geo, more = {}) => Promise.all([
  chrome.storage.local.set({ geo }),
  chrome.storage.session.set({ ...more, exitConfirmed: exitKey(geo) }),
]);

/** The connection state right now, including whether this exit was confirmed since the browser started. */
async function currentConnection(settings, geo) {
  const { dropOverride = false, exitConfirmed } = await chrome.storage.session.get(['dropOverride', 'exitConfirmed']);
  return connectionState(settings, geo && { ...geo, unverified: exitConfirmed !== exitKey(geo) }, dropOverride);
}

const ALL_TYPES = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest',
  'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'];

/**
 * The permanent rule for the moment between the browser's start and Alibi's. The browser keeps
 * requests of other extensions (a VPN) away from these rules.
 */
async function applyStartupGuard(on) {
  const has = (await chrome.declarativeNetRequest.getDynamicRules()).some((r) => r.id === STARTUP_RULE);
  if (on === has) return;
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [STARTUP_RULE],
    addRules: on ? [{ id: STARTUP_RULE, priority: 900, action: { type: 'block' }, condition: { urlFilter: '*', resourceTypes: ALL_TYPES, excludedInitiatorDomains: [chrome.runtime.id] } }] : [],
  });
}

const DROP_BLOCK = {
  id: BLOCK_RULE,
  priority: 1000,
  action: { type: 'block' },
  // without resourceTypes a rule skips main_frame, so list every type
  // and no tab ids: shared and service workers belong to none
  condition: { urlFilter: '*', resourceTypes: ALL_TYPES, excludedInitiatorDomains: [chrome.runtime.id] },
};

// While one of these is out, nothing lifts the block. The block of a proxy change goes in at once, but
// a rebuild that started before it still believes in the VPN and would lift it; the same goes for the
// block an update needs until the browser has unloaded this version.
const keeps = new Set();
function keepBlocked() {
  const keep = {};
  keeps.add(keep);
  return () => keeps.delete(keep);
}

/**
 * Block every request while the VPN is down or not confirmed (the extension's own lookups go
 * through). Pages that were held back load once it's lifted.
 */
async function applyDropBlock(on) {
  const rules = await chrome.declarativeNetRequest.getSessionRules();
  const has = rules.some((r) => r.id === BLOCK_RULE);
  const open = rules.some((r) => r.id === CONFIRMED_RULE);
  if (on === has && open === !on) return;
  if (!on && keeps.size) return; // asked last, right before: whoever keeps it rebuilds afterwards
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [BLOCK_RULE, CONFIRMED_RULE],
    addRules: [on ? DROP_BLOCK : { id: CONFIRMED_RULE, priority: 950, action: { type: 'allow' }, condition: { urlFilter: '*', resourceTypes: ALL_TYPES } }],
  });
  mark(on ? 'block rule in' : 'block rule out');
  if (on) return;
  liftedAt = Date.now();
  loadHeld().catch((e) => console.warn('held pages', e)); // the protection doesn't wait for this
}

let liftedAt = 0; // when the block was last taken out
let heldQueue = Promise.resolve(); // one change of the list at a time: many tabs can be blocked at once
function editHeld(change) {
  const run = heldQueue.then(async () => {
    const { heldTabs = [] } = await chrome.storage.session.get('heldTabs');
    const next = change(heldTabs);
    if (next.length) await chrome.storage.session.set({ heldTabs: next });
    else if (heldTabs.length) await chrome.storage.session.remove('heldTabs');
  });
  heldQueue = run.catch(() => {});
  return run;
}

/** Load the pages that were held back. */
async function loadHeld() {
  let held = [];
  await editHeld((tabs) => { held = tabs; return []; });
  for (const id of held) loadAgain(id).catch(() => {}); // closed meanwhile
}

/**
 * The request is refused before the tab has moved on to the page it belongs to (its error page). A
 * reload before that would load the page from before again, and the new one would be lost.
 */
async function loadAgain(tabId) {
  for (const end = Date.now() + 5000; Date.now() < end;) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === 'complete' && !t.pendingUrl) break;
    await new Promise((r) => { setTimeout(r, 50); });
  }
  await chrome.tabs.reload(tabId);
}

/** Remember tabs whose page was blocked while the VPN wasn't confirmed, to load them afterwards. `at`: when it was blocked. */
async function holdTab(tabId, at) {
  const s = await getSettings();
  const block = isGuarded(s) && (await currentConnection(s, await getLocal('geo'))).block;
  // blocked just before the block was lifted: still Alibi's doing. Anything later is somebody else's (an ad blocker)
  if (!block && !(at <= liftedAt && at > liftedAt - 5000)) return;
  await editHeld((tabs) => (tabs.includes(tabId) ? tabs : [...tabs, tabId]));
  // lifted while this was written down: whoever did that looked at the list too early
  if ((await chrome.declarativeNetRequest.getSessionRules()).some((r) => r.id === CONFIRMED_RULE)) await loadHeld();
}

/**
 * The network changed under us: the last answer is worth nothing until it's confirmed again. With
 * the VPN expected, sites wait for that (usually well under a second).
 */
let doubts = 0; // a lookup that started before the last doubt confirms nothing
// Lookups can answer out of order. An answer from before a newer one that already came in, or from
// before the network changed, describes a connection that is gone: it must not undo a newer answer,
// for example lift the block because it still saw the VPN. A newer lookup always follows a doubt.
let lookups = 0;
let newestAnswered = 0;
const outdated = (seq, started) => seq < newestAnswered || started !== doubts;
async function doubtExit(why) {
  for (let asked = -1; asked !== doubts;) { // changed again during the check: its answer is old, start over
    const s = await getSettings();
    if (!s.enabled || s.vpn.type === 'none' || s.vpn.provider === 'manual') return;
    if (isGuarded(s)) {
      await chrome.storage.session.set({ exitConfirmed: false });
      await rebuild(`checking the VPN: ${why}`);
    }
    asked = doubts;
    await refreshGeo();
  }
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
async function moveTab(t, settings, cfg, real) {
  const off = (settings.siteRules || {})[siteOf(hostOf(t.url))] || {}; // shields off here: the real values
  const to = {
    timezone: (off.timezone !== false && cfg.modules.timezone && cfg.timezone) || (real && real.timezone),
    locale: off.intl !== false && cfg.modules.intl ? cfg.locale : null,
    languages: off.navigator !== false && cfg.modules.navigator !== false ? cfg.nav.languages : null,
    exitIp: cfg.webrtc.exitIp,
    geo: cfg.geo,
  };
  const frames = await askFrames(t.id, 'move', to);
  return frames.length > 0 && frames.every((r) => r === true);
}

async function resyncTabs(settings) {
  const { gen = 0, tabGen = {} } = await chrome.storage.session.get(['gen', 'tabGen']);
  const tabs = await chrome.tabs.query({});
  const [persona, cfg, real] = await Promise.all([getLocal('persona'), getSession('injectCfg'), getLocal('real')]);
  const old = tabs.filter((t) => hostOf(t.url) && (tabGen[t.id] || 0) < gen);
  const moved = await Promise.all(old.map((t) => (persona && cfg ? moveTab(t, settings, cfg, real).catch(() => false) : false)));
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
const proxyNow = () => new Promise((done) => {
  if (!chrome.proxy || !chrome.proxy.settings) done(null);
  else chrome.proxy.settings.get({}, (d) => done(chrome.runtime.lastError ? null : d));
});
/**
 * Look for signs of a VPN in what an exit check found, and note them in it (see isVpn). The address
 * this browser has without any is remembered (`bare`), to know it again behind a proxy that isn't used.
 */
async function findProof(exit, proxy) {
  const bare = (await getLocal('bare')) || [];
  const seen = { network: await isServerNetwork(exit.ip), warp: !!exit.warp, proxy, bare: bare.includes(networkOf(exit.ip)), bareKnown: bare.length > 0 };
  return { ...exit, proof: proofOf(seen), bare: seen.bare };
}
async function rememberBare(geo, settings) {
  const nets = [geo, geo.other].filter((x) => x && x.ip && !isVpn(x, settings)).map((x) => networkOf(x.ip));
  const bare = (await getLocal('bare')) || [];
  const next = [...new Set([...nets, ...bare])].slice(0, 6);
  if (JSON.stringify(next) !== JSON.stringify(bare)) await chrome.storage.local.set({ bare: next });
}

/** While a VPN can come or go without a sign: ask for the address every few seconds. */
let exitWatch = null;
function watchExit(on) {
  if (on && !exitWatch) exitWatch = setInterval(() => glance().catch((e) => console.warn('exit watch', e)), WATCH_EXIT_MS);
  if (!on && exitWatch) exitWatch = clearInterval(exitWatch) || null;
}
/** One small request. Only when it says something else than before, the full check follows. */
async function glance() {
  const [settings, geo] = [await getSettings(), await getLocal('geo')];
  if (!geo || !(isGuarded(settings) || browsesFreely(settings))) return;
  const { state } = await currentConnection(settings, geo);
  if (state !== 'vpn' && state !== 'novpn') return; // the other timers look
  const started = doubts;
  const seq = ++lookups;
  const now = await echoIp(5000).catch(() => null);
  if (outdated(seq, started)) return;
  if (!now) { await refreshGeo(); return; } // looks twice, then says it can't tell
  newestAnswered = seq;
  if ([geo.ip, geo.other && geo.other.ip].includes(now.ip)) {
    if (Date.now() - geo.checkedAt > 60_000) await chrome.storage.local.set({ geo: { ...geo, checkedAt: Date.now() } });
    return;
  }
  // another server of the VPN, or the VPN is gone: only the second may not wait
  const found = await findProof({ ip: now.ip, warp: now.warp }, proxyProof(await proxyNow()));
  if (isVpn(found, settings) && !isHome(found, settings.home, 'ip')) await refreshGeo();
  else doubtNow('another address');
}

async function refreshGeo({ force = false } = {}) {
  const settings = await getSettings();
  if (!force && (!settings.enabled || settings.vpn.type === 'none')) return { changed: false, geo: await getLocal('geo') };
  const prev = await getLocal('geo');
  const started = doubts;
  const seq = ++lookups;
  const look = () => lookupExit(settings.vpn.provider, {
    zoneChoice: settings.vpn.zoneChoice,
    onlineFallback: settings.vpn.onlineFallback,
    manualCountry: settings.vpn.manualCountry,
  });
  /** Rebuild when what Alibi has to do about the connection changed, though the exit didn't. */
  const settle = async (geo, why) => {
    await rebuildQueue; // one under way may still have the exit from before
    const was = ((await getLocal('status')) || {}).connection || {};
    const is = await currentConnection(settings, geo);
    if (was.state !== is.state || was.block !== is.block || was.leak !== is.leak) await rebuild(why);
  };
  try {
    const guarded = isGuarded(settings);
    // one failed request must not cut the user off: try once more before calling it stale
    // Sites wait, and this answer may let them through: ask a second company too.
    const waiting = guarded && (await currentConnection(settings, prev)).block;
    const second = waiting && settings.vpn.provider !== 'manual' ? secondOpinion() : null;
    let geo = await look().catch(async (e) => {
      if (!guarded) throw e;
      await new Promise((r) => { setTimeout(r, 1500); });
      return look();
    });
    if (geo.provider !== 'manual') {
      const proxy = await proxyNow();
      const proxied = proxyProof(proxy);
      const [other, also] = await Promise.all([guarded || !settings.vpn.seen ? echoOtherFamily(geo.ip) : null, geo.via === 'ipify' ? null : second]);
      geo = await findProof(geo, proxied);
      geo.other = other && await findProof(other, proxied);
      geo.direct = fallsBack(proxy); // the proxy script may let requests past the VPN
      if (also && connectionState(settings, geo).state === 'vpn' && connectionState(settings, await findProof(also, proxied)).state !== 'vpn') {
        throw new Error('two services see different addresses, and one is no VPN');
      }
      if (!proxied && !outdated(seq, started) && !expectsVpn(settings) && ['unguarded', 'novpn'].includes(connectionState(settings, geo).state)) await rememberBare(geo, settings);
    }
    if (outdated(seq, started)) {
      mark('exit lookup answered too late: ignored');
      return { changed: false, geo: await getLocal('geo'), outdated: true };
    }
    newestAnswered = seq;
    mark('exit lookup answered');
    await saveExit(geo); // right after the check above
    // From the first VPN Alibi recognised on, it expects one. Nobody has to set that up.
    if (!settings.vpn.seen && connectionState(settings, geo).state === 'vpn') {
      await updateSettings((s) => ({ ...s, vpn: { ...s.vpn, seen: true } }));
      mark('a VPN recognised for the first time');
      await rebuild('VPN recognised');
    }
    await chrome.alarms.clear(RETRY_ALARM);
    const changed =
      !prev || prev.ip !== geo.ip || prev.timezone !== geo.timezone || prev.countryCode !== geo.countryCode || prev.stale;
    if (changed) {
      if (prev && prev.ip !== geo.ip) await chrome.storage.session.remove('dropOverride'); // new exit: ask again
      await rebuild(`exit changed: ${prev ? prev.ip : 'none'} -> ${geo.ip}`);
      if (prev && (prev.ip !== geo.ip || prev.timezone !== geo.timezone)) {
        await bumpGeneration();
        await resyncTabs(settings);
      }
    } else await settle(geo, 'connection checked');
    return { changed, geo };
  } catch (e) {
    // VPN reconnecting / offline: keep the last known exit, mark stale (never silently revert
    // to the real timezone mid-session).
    if (outdated(seq, started)) return { changed: false, geo: await getLocal('geo'), outdated: true, error: e.message };
    newestAnswered = seq;
    if (prev) {
      mark('exit lookup failed');
      const geo = { ...prev, stale: true, lastError: e.message };
      await saveExit(geo); // looked, and it can't be said: 'stale', not 'unknown'
      await settle(geo, 'VPN not confirmed');
      await updateBadge(settings, geo, (await getLocal('status')) || {});
      if (isGuarded(settings)) await chrome.alarms.create(RETRY_ALARM, { delayInMinutes: 0.5 });
      return { changed: false, geo, error: e.message };
    }
    if (isGuarded(settings)) await chrome.alarms.create(RETRY_ALARM, { delayInMinutes: 0.5 });
    return { changed: false, geo: null, error: e.message };
  }
}

const freshIdentity = (s) => ({ ...s, masterSeed: randomHex(16), persona: { ...s.persona, salt: randomHex(4) } });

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
  // storage has no "whole site" like cookies do: the site's other addresses are known by their cookies
  const hosts = chrome.cookies ? (await chrome.cookies.getAll({ domain: site })).map((c) => c.domain.replace(/^\./, '')) : [];
  for (const scheme of ['https', 'http']) for (const h of new Set([site, 'www.' + site, ...hosts])) origins.add(`${scheme}://${h}`);
  for (const t of tabs) {
    try { origins.add(new URL(t.url).origin); } catch { /* skip */ }
  }
  // cookies are removed for the whole registrable domain; storage per listed origin
  if (!chrome.browsingData) throw new Error('Alibi needs your permission to clear this site’s cookies');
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

// ---------------- pages that were faster than Alibi ----------------
/**
 * A link or start page that opens the browser can be requested before the browser has loaded any
 * extension, whatever rules that extension has stored. Nothing can take that request back. So find
 * such pages, load them again behind the protection, and tell the user.
 */
async function catchEarlyPages(updated = false) {
  const since = updated ? performance.timeOrigin - 3000 : 0;
  const ready = Date.now(); // the stored rules stand by now
  const s = await getSettings();
  if (!s.enabled) return;
  const guarded = !updated && isGuarded(s); // through an update the blocking rules stay
  const done = new Set();
  const found = [];
  const look = async (t) => {
    const host = hostOf(t.url);
    if (!host || done.has(t.id) || s.excludedSites.includes(siteOf(host))) return;
    const began = await pageStart(t.id);
    if (began === null || (began && began < since)) return;
    const bare = ((await getLocal('status')) || {}).mode === 'userScripts' && !((await tabProtection(t.id)) || {}).page;
    const exposed = guarded && began < ready;
    if (done.has(t.id) || (!bare && !exposed)) return;
    done.add(t.id);
    found.push(host);
    await chrome.storage.session.set({ early: { at: Date.now(), exposed: guarded, hosts: [...new Set(found)] } });
    await chrome.tabs.reload(t.id).catch(() => {});
  };
  for (const wait of [0, 400, 1200, 3000, 5000]) { // an answer may still be on its way
    await new Promise((r) => { setTimeout(r, wait); });
    await Promise.all((await chrome.tabs.query({})).map(look));
  }
}

// ---------------- updates ----------------
// While the browser replaces one version of Alibi with the next, neither one's rules are in force:
// with the VPN down, requests went out at home 15 to 50 ms after the switch began, in 7 of 10 tries.
// The browser keeps an update waiting while the background runs, and it runs while it guards the
// VPN. So Alibi installs it itself, at a moment when that gap can't let anything out at home: the
// VPN confirmed, or nothing to guard. Otherwise it waits (at the latest for the next browser start).
// ---- updates: installed only at a safe moment, and never without the block in place ----
//
// The state lives in session storage, so a background the browser stopped and started again keeps
// its count and its next attempt; a browser restart clears it (the browser installs a waiting update
// when it starts, before Alibi runs, with the start-up guard 3002 in place).
//   ready     an update is waiting
//   attempts  attempts for this version: those that couldn't set the block, and the one that installs it
//   nextAt    no attempt before this time (backoff after a failure)
//   gaveUp    the attempts ran out: no automatic attempts until the browser restarts
const UPDATE_ALARM = 'alibi-update-retry'; // one name: there is never more than one retry timer
const UPDATE_BACKOFF_MIN = [1, 2, 4, 8]; // minutes to wait after failure 1, 2, 3, 4
const UPDATE_MAX_ATTEMPTS = UPDATE_BACKOFF_MIN.length + 1; // 5 attempts, about 15 minutes
let update = { ready: false, version: null, attempts: 0, nextAt: 0, gaveUp: false, problem: null };
let updating = false; // an attempt is under way: no second one starts beside it
const updateLoaded = chrome.storage.session.get('update').then(({ update: u }) => { if (u) update = { ...update, ...u }; }).catch(() => {});
// alarms outlive a browser restart, the state doesn't: a timer without a waiting update goes
updateLoaded.then(() => { if (!update.ready) chrome.alarms.clear(UPDATE_ALARM).catch(() => {}); });
const saveUpdate = () => chrome.storage.session.set({ update }).catch((e) => console.warn('update state', e));

/**
 * Install a waiting update, if this is a safe moment: nothing to guard, or the VPN confirmed.
 *
 * What keeps the new version blocked is the start-up guard (3002): dynamic rules and the registered
 * scripts stay when a version is replaced. Session rules and session storage don't have to: the
 * browser clears them when it installs a new version, and with them the "VPN confirmed". Where it
 * keeps them (the same version loaded again), the allow-rule of the confirmed VPN would outrank the
 * guard until the first rebuild (69-90 ms after the reload began, measured). So while guarding, that
 * rule goes and the block goes in first: then both ways start blocked.
 *
 * If the block can't be set, or isn't there when read back, Alibi does NOT reload. It keeps running,
 * puts its rules back as the connection needs them (directly, not through a rebuild, so a failure
 * can't start another attempt), says so in the popup, and doesn't try again for 1, 2, 4 and then 8
 * minutes. After 5 failed attempts it stops trying until the browser restarts. A VPN that drops
 * while the block goes in is no failure: the update goes back to waiting.
 * Resolves to whether it reloaded.
 */
async function updateWhenSafe(guarded, conn) {
  await updateLoaded;
  if (!update.ready || update.gaveUp || updating || Date.now() < update.nextAt) return false;
  if (guarded && !confirmed(conn)) return false;
  updating = true;
  const before = doubts;
  const release = guarded ? keepBlocked() : () => {};
  mark(`installing the update now (attempt ${update.attempts + 1})`);
  try {
    if (guarded) {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [BLOCK_RULE, CONFIRMED_RULE], addRules: [DROP_BLOCK] });
      // The VPN may have dropped meanwhile. The block doesn't cover the gap while the browser swaps
      // the versions, so then this is no longer a safe moment.
      const now = await connectionNow();
      const ids = (await chrome.declarativeNetRequest.getSessionRules()).map((r) => r.id);
      if (!ids.includes(BLOCK_RULE) || ids.includes(CONFIRMED_RULE)) throw new Error(`the block isn't in after setting it (rules: ${ids.join(', ') || 'none'})`);
      if (doubts !== before || !confirmed(now)) {
        release();
        mark('update: the VPN changed meanwhile, waiting again');
        await restoreRules();
        await chrome.alarms.create(UPDATE_ALARM, { delayInMinutes: 1 }).catch(() => {}); // in case nothing else asks again
        updating = false;
        return false;
      }
      mark('block rule in (before the update)');
    }
  } catch (e) {
    release();
    update.attempts++;
    try { await updateFailed(e); } finally { updating = false; } // a fault in there must not stop all later attempts
    return false;
  }
  // Nothing is waited for between the check above and the reload, and nothing lifts the block until
  // the browser has unloaded this version.
  // `updating` stays set: another rebuild can run before that, and must not reload again.
  update = { ...update, attempts: update.attempts + 1, nextAt: Date.now() + 60_000, problem: null };
  let refused = null;
  try { chrome.runtime.reload(); } catch (e) { refused = e; }
  // A reload clears both of these. If the browser doesn't do it, the update is still waiting, also for
  // a background that was stopped and started again meanwhile.
  saveUpdate();
  chrome.alarms.create(UPDATE_ALARM, { when: update.nextAt }).catch(() => {});
  setTimeout(async () => { // still here: the browser didn't do it
    release();
    try { await updateFailed(refused || new Error('no restart within 10 s'), 'the browser did not restart Alibi'); } finally { updating = false; }
    await rebuild('the update did not start');
  }, refused ? 0 : 10_000);
  return !refused;
}
const confirmed = (conn) => !!conn && conn.state === 'vpn' && !conn.block && !conn.leak;
const connectionNow = async () => currentConnection(await getSettings(), await getLocal('geo'));
/** The rules as the connection needs them, without a rebuild. If it can't be told: blocked. */
async function restoreRules() {
  const conn = await connectionNow().catch(() => null);
  await applyDropBlock(conn ? conn.block : true).catch((x) => console.warn('rules after an update attempt', x));
}

async function updateFailed(e, what = 'the block could not be set first') {
  console.warn('update', e);
  const failed = update.attempts;
  if (failed >= UPDATE_MAX_ATTEMPTS) {
    update.gaveUp = true;
    update.problem = `update not installed: ${what} (${e.message}). Tried ${failed} times; it installs when the browser restarts`;
    await chrome.alarms.clear(UPDATE_ALARM).catch(() => {});
    mark(`update: gave up after ${failed} attempts`);
  } else {
    const wait = UPDATE_BACKOFF_MIN[failed - 1];
    update.nextAt = Date.now() + wait * 60_000;
    update.problem = `update postponed: ${what} (${e.message}). Attempt ${failed} of ${UPDATE_MAX_ATTEMPTS}; next in ${wait} min`;
    await chrome.alarms.create(UPDATE_ALARM, { when: update.nextAt }).catch(() => {});
    mark(`update postponed: ${what} (attempt ${failed}, next in ${wait} min)`);
  }
  await saveUpdate();
  // The swap may have half happened. Put the rules back as the connection needs them, without a
  // rebuild: a rebuild would come back here. If even that fails, whatever is in place stays; the
  // dynamic guard 3002 (block) is under it either way while guarding.
  await restoreRules();
  // in line with the rebuilds, which write the same status (one may be running right now)
  const problem = update.problem;
  rebuildQueue = rebuildQueue.then(async () => {
    const status = (await getLocal('status')) || {};
    status.errors = [...(status.errors || []).filter((x) => !/^update (postponed|not installed)/.test(x)), problem];
    await chrome.storage.local.set({ status });
  }).catch((x) => console.warn('update status', x));
}

/** The browser says an update is ready. A version that already used up its attempts doesn't get new ones. */
async function onUpdateAvailable(details = {}) {
  await updateLoaded;
  const version = details.version || null;
  if (update.gaveUp && update.version === version) { mark('update available again: still waiting for a browser restart'); return; }
  if (update.version !== version) update = { ...update, version, attempts: 0, nextAt: 0, gaveUp: false, problem: null };
  update.ready = true;
  await saveUpdate();
  mark('update waiting for a safe moment');
  await rebuild('update available');
}
chrome.runtime.onUpdateAvailable.addListener((d) => { onUpdateAvailable(d).catch((e) => console.warn('update', e)); });

// ---------------- lifecycle ----------------
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }).catch(() => {});
  await getSettings();
  await detectReal();
  await scheduleAlarm();
  await refreshGeo();
  await rebuild('installed');
  // an update takes the page scripts away for a moment
  if (details.reason === 'update') await catchEarlyPages(true);
});

chrome.runtime.onStartup.addListener(async () => {
  const s = await getSettings();
  const early = () => catchEarlyPages().catch((e) => console.warn('early pages', e));
  if (isGuarded(s)) early(); // the block from last time already holds: don't wait for anything
  if (s.seed.rotate === 'startup') await updateSettings(freshIdentity);
  await rebuild('startup'); // first of all: private windows must not start as who they were last time
  if (!isGuarded(s)) early();
  await detectReal();
  await scheduleAlarm();
  await refreshGeo();
  await rebuild('startup, VPN checked');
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
  if (a.name === ALARM || a.name === RETRY_ALARM) refreshGeo();
  if (a.name === ROTATE_ALARM) newIdentity('scheduled rotation');
  if (a.name === UPDATE_ALARM) rebuild('update: time to try again');
});

chrome.privacy.network.webRTCIPHandlingPolicy.onChange.addListener((details) => {
  // in line with the rebuilds: they write the same status
  rebuildQueue = rebuildQueue.then(async () => {
    const status = (await getLocal('status')) || {};
    status.webrtc = { control: details.levelOfControl, value: details.value };
    await chrome.storage.local.set({ status });
  }).catch(() => {});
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
let doubting = null;
const doubtNow = (why) => { doubts++; doubting = doubting || doubtExit(why).catch((e) => console.warn('doubt', e)).finally(() => { doubting = null; }); };
chrome.webRequest.onErrorOccurred.addListener((d) => {
  if (d.tabId < 0) { // no tab: only Alibi's own exit check says something about its answer
    if (d.error === 'net::ERR_NETWORK_CHANGED' && d.initiator === `chrome-extension://${chrome.runtime.id}`) doubtNow(d.error);
    return;
  }
  if (d.error === 'net::ERR_BLOCKED_BY_CLIENT' && d.type === 'main_frame') holdTab(d.tabId, d.timeStamp).catch(() => {});
  else if (DOUBT_ERRORS.includes(d.error)) doubtNow(d.error);
  else if (ROUTE_ERRORS.includes(d.error)) recheckSoon(d.error);
}, { urls: ['<all_urls>'] });
if (self.navigator && navigator.connection) navigator.connection.addEventListener('change', () => recheckSoon('connection change'));

// VPN browser extensions switch servers by changing the browser's proxy setting: nothing fails,
// so watch the setting itself (read-only; Alibi never changes it) and look again right away,
// then once more in case the new server was still connecting.
// The last value seen is kept in session storage: the background sleeps after ~30 s idle and
// forgets its variables, and the change that wakes it must still count as a change.
//
// The browser uses the new proxy before this event arrives, so every step before the block counts:
// a real VPN extension let one request out at home in 3 of 8 disconnects (75-132 ms) while the
// block went through storage and the rebuild queue. When this worker already knows the VPN is
// guarded, the block rule goes in first, in the same task as the event.
let proxyQueue = Promise.resolve();
let proxyTimers = [];
let guardedNow = false; // set by every rebuild; false after the worker wakes, then the usual path
let proxySeen; // the last key in this worker's life
function onProxyChange(details) {
  const key = proxyKey(details);
  const fast = guardedNow && proxySeen !== undefined && key !== proxySeen;
  proxySeen = key;
  mark(fast ? 'proxy change: blocking first' : guardedNow ? 'proxy change: first reading' : 'proxy change: not known to be guarded yet');
  let release = null;
  if (fast) {
    doubts++; // an exit check under way saw the old proxy
    release = keepBlocked();
  }
  if (fast) chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [BLOCK_RULE, CONFIRMED_RULE], addRules: [DROP_BLOCK] }).then(() => mark('block rule in (fast)'), (e) => console.warn('fast block', e));
  proxyQueue = proxyQueue.then(() => handleProxyChange(details, release));
}
/** `release`: lets go of the block that went in with the event, null when there was none. */
async function handleProxyChange(details, release) {
  const key = proxyKey(details);
  // nothing to check after all: a rebuild sets the rules right again, and an exit check follows in
  // place of one that was declared old
  const undo = async () => {
    if (!release) return;
    release();
    release = null;
    await rebuild('proxy change: nothing to check');
    refreshGeo().catch((e) => console.warn('proxy recheck', e));
  };
  try {
    const { proxyKey: last, guarded } = await chrome.storage.session.get(['proxyKey', 'guarded']);
    // woken by this change: block on the first thing read, before settings and the rebuild queue
    if (!release && guarded && last !== undefined && key !== last) {
      doubts++;
      release = keepBlocked();
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [BLOCK_RULE, CONFIRMED_RULE], addRules: [DROP_BLOCK] })
        .then(() => mark('block rule in (after waking)'), (e) => console.warn('block after waking', e));
    }
    if (key === last) return await undo();
    await chrome.storage.session.set({ proxyKey: key });
    if (last === undefined) return await undo(); // first reading since the browser started: nothing changed
    const s = await getSettings();
    if (!exitCheckDue(s, null, Date.now())) return await undo(); // VPN mode off or exit picked by hand
    doubts++;
    if (isGuarded(s)) { // hold pages back while the VPN extension switches
      await chrome.storage.session.set({ exitConfirmed: false });
      await rebuild('checking the VPN: proxy change');
    } else await undo();
  } catch (e) {
    console.warn('proxy change', e);
  } finally {
    if (release) release(); // from here the rules follow what is known: not confirmed
  }
  for (const t of proxyTimers) clearTimeout(t);
  proxyTimers = PROXY_RECHECK_DELAYS_MS.map((ms) =>
    setTimeout(() => refreshGeo().catch((e) => console.warn('proxy recheck', e)), ms));
}
// Started again after the browser stopped it: whatever woke it, carry on guarding at once (fast
// block, staying awake) instead of waiting for the next rebuild. The usual path checks the rest.
chrome.storage.session.get('guarded').then(({ guarded }) => {
  if (!guarded) return;
  guardedNow = true;
  stayAwake(true);
  mark('guarding again after starting');
}).catch(() => {});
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
    frames = await askFrames(tabId, 'counters');
  } catch {
    return;
  }
  const r = classifyTracking(mergeCounters(frames));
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
      const { privatePersona, addedFonts: extras, early } = await chrome.storage.session.get(['privatePersona', 'addedFonts', 'early']);
      return { early, addedFonts: extras, settings, real, geo, persona, status, userScriptsAvailable: usAvail, privatePersona };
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
      const want = !s.enabled ? 'disabled' : avail ? 'userScripts' : 'needsUserScripts';
      const atHome = status && (status.mode === 'home' || status.mode === 'dropped');
      const was = (status && status.connection) || {};
      const is = await currentConnection(s, await getLocal('geo')); // an old answer may have expired meanwhile
      const moved = s.enabled && (was.state !== is.state || was.block !== is.block);
      if (moved && is.block) refreshGeo().catch(() => {});
      if (moved || !status || (status.mode !== want && !(atHome && want !== 'disabled'))) {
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
      const s = await updateSettings((prev) => ({ ...msg.settings, settingsVersion: prev.settingsVersion }));
      await scheduleAlarm().catch(() => {});
      await scheduleRotation().catch(() => {});
      refreshGeo({ force: s.enabled }).catch(() => {});
      return rebuild('settings imported');
    }
    case 'resetSettings': {
      await updateSettings((prev) => ({ ...structuredClone(DEFAULT_SETTINGS), masterSeed: prev.masterSeed,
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
      const other = await echoOtherFamily(echo.ip);
      const home = { ip: echo.ip, ip2: other ? other.ip : '', countryCode: (place && place.countryCode) || echo.loc || '', savedAt: Date.now() };
      await updateSettings((s) => ({ ...s, home }));
      await saveExit({ ...(place || {}), ip: echo.ip, checkedAt: Date.now(), stale: false }, { dropOverride: true }); // VPN is off on purpose right now
      await rebuild('home saved');
      return home;
    }
    case 'allowWithoutVpn': {
      const [s, geo] = [await getSettings(), await getLocal('geo')];
      if (geo && !geo.stale && geo.ip && !proxyProof(await proxyNow())) await rememberBare(geo, s); // they say this isn't the VPN
      await chrome.storage.session.set({ dropOverride: true });
      return rebuild('continue without VPN');
    }
    case 'confirmVpn': {
      // "This is my VPN", for a server Alibi can't recognise by itself. Only for what it sees right now.
      const [{ geo, error }, also] = await Promise.all([refreshGeo({ force: true }), secondOpinion()]);
      if (!geo || error || geo.stale || !geo.ip) throw new Error('Alibi can’t see your connection right now. Try again in a moment.');
      const s = await getSettings();
      const exits = [geo, geo.other, also].filter(Boolean);
      if (exits.some((x) => isHome(x, s.home, 'ip'))) throw new Error('This is the home connection you saved.');
      if (geo.other && !!geo.proof !== !!geo.other.proof) throw new Error('Only part of your traffic goes through the VPN.');
      const nets = exits.filter((x) => !x.proof).map((x) => networkOf(x.ip));
      await chrome.storage.local.set({ bare: ((await getLocal('bare')) || []).filter((n) => !nets.includes(n)) });
      await updateSettings((cur) => ({ ...cur, vpn: { ...cur.vpn, seen: true, known: [...new Set([...nets, ...cur.vpn.known])].slice(0, 50) } }));
      await chrome.storage.session.remove('dropOverride');
      await refreshGeo({ force: true });
      return rebuild('VPN confirmed by you');
    }
    case 'forgetVpns': {
      await updateSettings((cur) => ({ ...cur, vpn: { ...cur.vpn, known: [] } }));
      return rebuild('confirmed VPNs forgotten');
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
// fires no event, so without this Alibi would stay off until the popup is opened or the browser
// restarts.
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
globalThis.alibi = { handle, rebuild, refreshGeo, getSettings, resyncTabs, askFrames, tabProtection, catchEarlyPages, onUpdateAvailable, doubtNow };

// Content scripts could read local storage by default, and with it the seed: a broken-into page
// process can do whatever a content script can.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch((e) => console.warn('storage access', e));

/** The values for a frame user scripts can't reach. Which site it gets is the browser's word, not the frame's. */
async function frameConfig(sender) {
  const [status, cfg] = await Promise.all([getLocal('status'), getSession('injectCfg')]);
  if (!cfg || !status || status.mode !== 'userScripts') return null;
  const site = siteOf(hostOf(sender.tab.url)) || 'unknown';
  const own = await configFor(cfg, site, sender.tab.incognito);
  return { ...own, held: !!status.connection?.block };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id === chrome.runtime.id && sender.tab && msg && msg.type === 'csp') {
    sendResponse({ ok: true, result: policies.get(`${sender.tab.id}/${sender.frameId}`) || [] });
    return false;
  }
  if (sender.id === chrome.runtime.id && sender.tab && msg && msg.type === 'frameConfig') {
    frameConfig(sender).then((result) => sendResponse({ ok: true, result }), () => sendResponse({ ok: false }));
    return true;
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
