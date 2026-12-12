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
import { buildHeaderRules, applyHeaderRules } from './lib/headers.js';

const SCRIPT_ID = 'alibi-core';
const BRIDGE_ID = 'alibi-bridge';
const ALARM = 'alibi-geo-check';
// IDs used before the rename from "FPS Shield"; removed on upgrade.
const LEGACY_SCRIPT_IDS = ['fps-core', 'fps-bridge'];
const LEGACY_ALARM = 'fps-geo-check';
const SOURCE_URL = 'alibi-core.js';

export const DEFAULT_SETTINGS = {
  settingsVersion: 2,
  enabled: true,
  masterSeed: '',
  token: '',
  seed: { rotateOnStartup: false },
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
  },
  vpn: {
    type: 'none', // 'none' | 'system' (VPN app) | 'extension' (VPN browser extension / proxy)
    syncTimezone: true,
    syncLanguage: false,
    geolocation: 'vpn', // 'vpn' | 'block' | 'real'
    checkMinutes: 5,
    provider: 'ipwhois',
  },
  webrtc: { policy: 'auto', jsMode: 'filter' }, // policy: 'auto' | 'leave'; jsMode: 'filter' | 'relay' | 'off'
  // Brave already farbles hardware, GPU, screen, canvas and audio in EVERY scope (incl. service
  // workers, which extensions can't reach). Overriding them only on the page creates
  // page-vs-worker mismatches that CreepJS flags as "stealth". Defer to Brave by default.
  deferToBrave: true,
  excludedSites: [],
};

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
    m = { ...m, canvas: false, audio: false, webgl: false, screen: false };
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
      exitIp: geo ? geo.ip : null,
    },
    geo: {
      mode: !m.geolocation ? 'real' : vpnOn ? settings.vpn.geolocation : settings.vpn.geolocation === 'block' ? 'block' : 'real',
      lat: geo ? geo.lat : null,
      lon: geo ? geo.lon : null,
    },
    media: { labels: persona.crossOs ? 'generic' : 'keep', os: persona.os },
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
      status.webrtc = await applyWebRtcPolicy(settings).catch((e) => ({ error: e.message }));
      status.mode = 'disabled';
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
  if (!settings.enabled) {
    text = 'off';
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

// ---------------- VPN exit discovery ----------------
async function refreshGeo({ force = false } = {}) {
  const settings = await getSettings();
  if (!force && settings.vpn.type === 'none') return { changed: false, geo: await getLocal('geo') };
  const prev = await getLocal('geo');
  try {
    const geo = await lookupExit(settings.vpn.provider);
    await chrome.storage.local.set({ geo });
    const changed =
      !prev || prev.ip !== geo.ip || prev.timezone !== geo.timezone || prev.countryCode !== geo.countryCode || prev.stale;
    if (changed) await rebuild(`exit changed: ${prev ? prev.ip : 'none'} -> ${geo.ip}`);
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

async function scheduleAlarm() {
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
  if (s.seed.rotateOnStartup) {
    await saveSettings({ ...s, masterSeed: randomHex(16), token: randomHex(16) });
  }
  await detectReal();
  await scheduleAlarm();
  await refreshGeo();
  await rebuild('startup');
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) refreshGeo();
});

chrome.privacy.network.webRTCIPHandlingPolicy.onChange.addListener(async (details) => {
  const status = (await getLocal('status')) || {};
  status.webrtc = { control: details.levelOfControl, value: details.value };
  await chrome.storage.local.set({ status });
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
      const r = await rebuild('settings');
      // Network lookup only when the VPN type changed, and never blocking the popup.
      if (msg.patch && msg.patch.vpn && msg.patch.vpn.type !== undefined && msg.patch.vpn.type !== prev.vpn.type) {
        scheduleAlarm().then(() => refreshGeo()).catch(() => {});
      } else if (msg.patch && msg.patch.vpn && msg.patch.vpn.checkMinutes !== undefined) {
        scheduleAlarm().catch(() => {});
      }
      return r;
    }
    case 'sync': {
      const [status, avail] = await Promise.all([getLocal('status'), userScriptsAvailable()]);
      const s = await getSettings();
      const want = !s.enabled ? 'disabled' : avail ? 'userScripts' : 'fallback';
      if (!status || status.mode !== want) {
        await rebuild('sync');
        return { rebuilt: true };
      }
      return { rebuilt: false };
    }
    case 'regenerateSeed': {
      const s = await getSettings();
      await saveSettings({ ...s, masterSeed: randomHex(16), token: randomHex(16), persona: { ...s.persona, salt: randomHex(4) } });
      return rebuild('seed regenerated');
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
    case 'toggleSite': {
      const s = await getSettings();
      const set = new Set(s.excludedSites);
      if (set.has(msg.site)) set.delete(msg.site);
      else set.add(msg.site);
      await saveSettings({ ...s, excludedSites: [...set] });
      return rebuild('site toggled');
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return false; // popup only
  handle(msg).then(
    (r) => sendResponse({ ok: true, result: r }),
    (e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }),
  );
  return true;
});
