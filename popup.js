// Alibi popup. Extension pages are never spoofed, so this page can read REAL GPU/screen facts.
import { shortGpu } from './lib/personas.js';

const $ = (id) => document.getElementById(id);

const MODULES = [
  ['navigator', 'Navigator'],
  ['timezone', 'Timezone'],
  ['intl', 'Locale (Intl)'],
  ['webrtc', 'WebRTC'],
  ['geolocation', 'Geolocation'],
  ['media', 'Media devices'],
  ['canvas', 'Canvas'],
  ['webgl', 'WebGL'],
  ['audio', 'Audio'],
  ['rects', 'Client rects'],
  ['workers', 'Workers'],
  ['sharedWorkers', 'Shared workers'],
  ['screen', 'Screen'],
  ['serviceWorkers', 'Service workers'],
];

const MODULE_TIPS = {
  serviceWorkers: 'Blocks new service workers. Extensions cannot patch them, so they are the last place a site can read real values. May break offline mode and push notifications in web apps.',
  screen: 'Risky: CSS media queries still show your real screen.',
  audio: 'Off recommended: any audio noise is detectable, and real audio values are shared by most users of your OS and browser.',
  rects: 'Off recommended: DOMRect noise is detectable. Real values already match your real OS and fonts.',
  canvas: 'Adds a per-site pattern to rendered text, images and shapes. Plain solid fills stay exact, like on real hardware.',
};

const SHIELDS_URL = 'chrome://settings/shields';

const VPN_HINTS = {
  none: 'Timezone, language and location stay as they really are.',
  system: 'WireGuard, OpenVPN, Proton, Mullvad, NordVPN apps… WebRTC is kept on the tunnel.',
  extension: 'Windscribe, Proton or similar browser extensions. WebRTC UDP is kept inside the proxy.',
};

async function send(type, extra = {}) {
  const r = await chrome.runtime.sendMessage({ type, ...extra });
  if (!r || !r.ok) throw new Error(r ? r.error : 'no response');
  return r.result;
}

function realGpu() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : 0x9245);
    const renderer = gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : 0x9246);
    return renderer ? { vendor, renderer } : null;
  } catch {
    return null;
  }
}

async function realScreen() {
  // Read the monitor from the OS (chrome.system.display), not window.screen:
  // Brave's farbling can randomize window.screen even here.
  let outerWidth = 0;
  let outerHeight = 0;
  let win = null;
  try {
    win = await chrome.windows.getLastFocused();
    outerWidth = win.width || 0;
    outerHeight = win.height || 0;
  } catch { /* ignore */ }
  try {
    const displays = await chrome.system.display.getInfo();
    const cx = win ? win.left + win.width / 2 : 0;
    const cy = win ? win.top + win.height / 2 : 0;
    const d = displays.find((x) => cx >= x.bounds.left && cx < x.bounds.left + x.bounds.width &&
      cy >= x.bounds.top && cy < x.bounds.top + x.bounds.height) || displays.find((x) => x.isPrimary) || displays[0];
    if (d) {
      const mode = (d.modes || []).find((md) => md.isSelected);
      return {
        width: d.bounds.width,
        height: d.bounds.height,
        availWidth: d.workArea.width,
        availHeight: d.workArea.height,
        dpr: (mode && mode.deviceScaleFactor) || devicePixelRatio || 1,
        outerWidth,
        outerHeight,
      };
    }
  } catch { /* fall back */ }
  return { width: screen.width, height: screen.height, dpr: devicePixelRatio, outerWidth, outerHeight };
}

const sameScreen = (a, b) => !!a && !!b && a.width === b.width && a.height === b.height &&
  a.availWidth === b.availWidth && a.availHeight === b.availHeight && a.dpr === b.dpr;

function siteOf(host) {
  host = (host || '').toLowerCase();
  if (!host || /^[\d.]+$|:/.test(host)) return host;
  const parts = host.split('.');
  // keep in sync with TWO_LEVEL in inject.js
  const n = /\.(?:(?:co|com|net|org|gov|edu|ac|or|ne|go)\.[a-z]{2}|github\.io|gitlab\.io|netlify\.app|vercel\.app|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|appspot\.com|herokuapp\.com|onrender\.com|fly\.dev|glitch\.me|blogspot\.com|wordpress\.com|azurewebsites\.net|cloudfront\.net|ngrok\.io|ngrok-free\.app)$/.test(host) ? 3 : 2;
  return parts.slice(-n).join('.');
}

let state = null;
let tab = null;
let farbling = null; // is Brave's fingerprint randomization active on the current tab? null = unknown

// Runs in the page's ISOLATED world, where Alibi's MAIN-world hooks don't apply but Brave's
// C++-level farbling does. Solid, axis-aligned rects read back exactly unless something adds noise.
function farblingProbe() {
  try {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const x = c.getContext('2d');
    const cols = [[255, 0, 0], [0, 128, 255], [20, 200, 60], [250, 250, 10]];
    cols.forEach((k, i) => {
      x.fillStyle = `rgb(${k[0]},${k[1]},${k[2]})`;
      x.fillRect((i % 2) * 32, (i >> 1) * 32, 32, 32);
    });
    const d = x.getImageData(0, 0, 64, 64).data;
    let bad = 0;
    for (let p = 0; p < 64 * 64; p++) {
      const k = cols[((p % 64) >= 32 ? 1 : 0) + ((p >> 6) >= 32 ? 2 : 0)];
      if (d[p * 4] !== k[0] || d[p * 4 + 1] !== k[1] || d[p * 4 + 2] !== k[2] || d[p * 4 + 3] !== 255) bad++;
    }
    return { canvas: bad > 0 };
  } catch (e) {
    return { error: String(e) };
  }
}

async function detectFarbling() {
  if (!state || !state.real || state.real.browser !== 'brave') return;
  if (!tab || !/^https?:/.test(tab.url || '')) return;
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: farblingProbe, world: 'ISOLATED' });
    const r = res && res.result;
    farbling = r && !r.error ? !!r.canvas : null;
  } catch {
    farbling = null;
  }
  render();
}

function braveConflict() {
  const s = state.settings;
  const site = tab && tab.url && /^https?:/.test(tab.url) ? siteOf(new URL(tab.url).hostname) : '';
  return farbling === true && s.deferToBrave === false && !!site && !s.excludedSites.includes(site);
}

function setTone(el, tone) {
  el.classList.remove('ok', 'warn', 'err', 'off');
  if (tone) el.classList.add(tone);
}

function render() {
  const { settings: s, geo, persona, status, real } = state;
  const mode = status && status.mode;
  const errs = (status && status.errors) || [];

  // header + hero
  $('enabled').checked = s.enabled;
  const pill = $('mode-pill');
  const hero = $('hero');
  let tone, title, pillText, mark;
  if (!s.enabled) [tone, title, pillText, mark] = ['off', 'Paused', '', 'i-pause'];
  else if (mode === 'error' || errs.length) [tone, title, pillText, mark] = ['err', 'Error', '', 'i-alert'];
  else if (mode === 'fallback') [tone, title, pillText, mark] = ['warn', 'Partly protected', '', 'i-alert'];
  else if (mode === 'userScripts' && braveConflict()) [tone, title, pillText, mark] = ['warn', 'Brave in the way', '', 'i-alert'];
  else if (mode === 'userScripts') [tone, title, pillText, mark] = ['ok', 'Protected', '', 'i-check'];
  else [tone, title, pillText, mark] = ['off', 'Starting', '', 'i-pause'];
  setTone(hero, tone);
  pill.textContent = pillText;
  $('hero-title').textContent = title;
  $('hero-mark').setAttribute('href', '#' + mark);
  let alertText = '';
  if (s.enabled && errs.length) alertText = errs.join(' · ');
  else if (s.enabled && mode === 'fallback') alertText = 'Turn on “Allow User Scripts” so Alibi starts before page scripts.';
  else if (s.enabled && braveConflict()) alertText = 'Brave’s fingerprint blocking is on for this site.';
  $('alert').hidden = !alertText;
  $('persona-label').textContent = alertText;
  const fix = !s.enabled ? null : mode === 'fallback' ? 'details' : mode === 'userScripts' && braveConflict() ? 'shields' : null;
  $('open-details').hidden = !fix;
  $('open-details').dataset.fix = fix || '';

  // VPN exit card
  const vpnOn = s.vpn.type !== 'none';
  const cc = $('exit-cc');
  if (!vpnOn) {
    $('exit-city').textContent = 'No VPN';
    cc.textContent = '';
    $('exit-ip').textContent = 'Direct connection';
    $('exit-meta').textContent = 'Choose your VPN in Preferences';
  } else if (geo) {
    $('exit-city').textContent = geo.city || countryName(geo.countryCode) || geo.ip;
    $('exit-city').title = [geo.city, countryName(geo.countryCode)].filter(Boolean).join(', ');
    cc.textContent = geo.countryCode || '';
    $('exit-ip').textContent = geo.ip + (geo.stale ? ' · offline' : '');
    $('exit-meta').textContent = geo.org || geo.timezone || '';
    $('exit-meta').title = [geo.org, geo.timezone].filter(Boolean).join(' · ');
  } else {
    $('exit-city').textContent = 'Locating…';
    cc.textContent = '';
    $('exit-ip').textContent = 'Exit not checked yet';
    $('exit-meta').textContent = '';
  }
  $('refresh-geo').hidden = !vpnOn;

  // quick facts
  const tzVal = $('fact-tz');
  if (persona && persona.timezone) { tzVal.textContent = persona.timezone; setTone(tzVal, 'ok'); }
  else if (vpnOn && geo && real && geo.timezone === real.timezone) { tzVal.textContent = 'Matches VPN'; setTone(tzVal, 'ok'); }
  else { tzVal.textContent = real && real.timezone ? real.timezone + ' (real)' : 'Real'; setTone(tzVal, null); }
  const langs = persona && persona.nav && persona.nav.languages;
  $('fact-lang').textContent = langs && langs.length ? langs[0] : (real && real.languages && real.languages[0]) || 'Real';
  const w = status && status.webrtc;
  const rtc = $('fact-rtc');
  if (!s.modules.webrtc) { rtc.textContent = 'Off'; setTone(rtc, 'warn'); }
  else if (w && /disable_non_proxied|default_public_interface/.test(w.value || '')) { rtc.textContent = 'Sealed'; setTone(rtc, 'ok'); }
  else { rtc.textContent = s.webrtc.jsMode === 'relay' ? 'Relay only' : 'Filtered'; setTone(rtc, 'ok'); }
  const g = $('fact-geo');
  const gm = !s.modules.geolocation ? 'real' : vpnOn ? s.vpn.geolocation : s.vpn.geolocation === 'block' ? 'block' : 'real';
  g.textContent = { vpn: 'Near VPN exit', block: 'Blocked', real: 'Real' }[gm];
  setTone(g, gm === 'real' ? null : 'ok');

  // this site
  const host = tab && tab.url ? (() => { try { return /^https?:/.test(tab.url) ? new URL(tab.url).hostname : ''; } catch { return ''; } })() : '';
  const site = siteOf(host);
  $('site').textContent = site || 'Not a website';
  $('site-note').textContent = !site ? 'Alibi only runs on web pages' : !s.enabled ? 'Alibi is paused'
    : s.excludedSites.includes(site) ? 'Off for this site' : 'Protected on this site';
  $('site-protect').disabled = !site || !s.enabled;
  $('site-protect').checked = !!site && !s.excludedSites.includes(site);
  $('site-protect').dataset.site = site;

  // VPN tab
  for (const b of $('vpn-type').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === s.vpn.type);
  $('vpn-hint').textContent = VPN_HINTS[s.vpn.type] || '';
  $('vpn-box').hidden = !vpnOn;
  $('sync-tz').checked = s.vpn.syncTimezone;
  $('sync-lang').checked = s.vpn.syncLanguage;
  $('geo-mode').value = s.vpn.geolocation;
  $('check-min').value = String(s.vpn.checkMinutes);
  const ws = $('webrtc-status');
  ws.className = 'hint';
  if (w && w.control === 'controlled_by_other_extensions') {
    ws.textContent = `WebRTC network policy is set by your VPN extension (${w.value}).`;
    ws.classList.add('ok');
  } else if (w && w.control === 'not_controllable') {
    ws.textContent = `WebRTC network policy is locked by browser policy (${w.value}).`;
  } else if (w && vpnOn) {
    ws.textContent = `WebRTC network policy: ${w.value}`;
  } else ws.textContent = '';

  // Protection tab
  const isBrave = real && real.browser === 'brave';
  $('brave-row').hidden = !isBrave;
  const engine = s.deferToBrave !== false ? 'brave' : 'alibi';
  for (const b of $('engine').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === engine);
  const fs = $('farble-state');
  fs.className = 'tag';
  if (farbling === true) { fs.textContent = 'Brave on here'; fs.classList.add(engine === 'alibi' ? 'warn' : 'ok'); }
  else if (farbling === false) { fs.textContent = 'Brave off here'; fs.classList.add(engine === 'alibi' ? 'ok' : 'warn'); }
  else fs.textContent = '';
  const braveOwned = isBrave && s.deferToBrave !== false ? ['canvas', 'audio', 'webgl', 'screen'] : [];
  const box = $('toggles');
  box.textContent = '';
  for (const [key, label] of MODULES) {
    const l = document.createElement('label');
    l.className = 'tog';
    const name = document.createElement('span');
    name.textContent = label;
    const sw = document.createElement('span');
    sw.className = 'switch';
    const i = document.createElement('input');
    i.type = 'checkbox';
    i.checked = !!s.modules[key];
    if (braveOwned.includes(key)) {
      i.disabled = true;
      l.classList.add('locked');
      l.title = 'Handled by Brave';
    } else if (MODULE_TIPS[key]) l.title = MODULE_TIPS[key];
    i.addEventListener('change', () => save({ modules: { [key]: i.checked } }));
    sw.append(i, document.createElement('span'));
    l.append(name, sw);
    box.append(l);
  }
  $('webrtc-js').value = s.webrtc.jsMode;
  $('webrtc-policy').value = s.webrtc.policy;

  // Persona tab
  $('persona-os').value = s.persona.os;
  $('persona-tier').value = s.persona.tier;
  $('cross-os-warn').hidden = !(persona && persona.crossOs);
  $('rotate').checked = s.seed.rotateOnStartup;
  if (document.activeElement !== $('manual-tz')) $('manual-tz').value = s.persona.timezone || '';
  if (document.activeElement !== $('manual-lang')) $('manual-lang').value = s.persona.languages || '';
  renderDevice(s, persona, real);
}

const OS_NAMES = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };
function gpuName(renderer) {
  const id = /\(0x0000([0-9a-f]{4})\)/i.exec(renderer || '');
  return shortGpu(renderer) + (id ? ` · ${id[1].toUpperCase()}` : '');
}
function renderDevice(s, persona, real) {
  const braveOwns = real && real.browser === 'brave' && s.deferToBrave !== false;
  const nav = (persona && persona.nav) || {};
  const set = (id, text, title) => { $(id).textContent = text; $(id).title = title || text; };
  if (!s.enabled) {
    set('dev-gpu', 'Real GPU (protection paused)');
    set('dev-cpu', 'Real'); set('dev-mem', 'Real');
  } else if (braveOwns) {
    set('dev-gpu', 'GPU randomized by Brave', 'Switch Protection → Alibi to use a coherent Alibi persona');
    set('dev-cpu', 'Brave'); set('dev-mem', 'Brave');
  } else {
    const g = persona && persona.gpu ? persona.gpu.renderer : real && real.gpu ? real.gpu.renderer : '';
    set('dev-gpu', g ? gpuName(g) + (persona && persona.gpu ? '' : ' (real)') : '—', g);
    set('dev-cpu', nav.hardwareConcurrency ? String(nav.hardwareConcurrency) : real && real.hardwareConcurrency ? real.hardwareConcurrency + ' (real)' : '—');
    set('dev-mem', nav.deviceMemory ? nav.deviceMemory + ' GB' : real && real.deviceMemory ? real.deviceMemory + ' GB (real)' : '—');
  }
  set('dev-os', OS_NAMES[(persona && persona.os) || (real && real.os)] || '—');
  let summary;
  if (!s.enabled) summary = 'Off: sites see your real device';
  else if (braveOwns) summary = 'Hardware randomized by Brave';
  else {
    const g = persona && persona.gpu ? shortGpu(persona.gpu.renderer) : real && real.gpu ? shortGpu(real.gpu.renderer) : '';
    summary = [OS_NAMES[(persona && persona.os) || (real && real.os)], g, nav.hardwareConcurrency ? nav.hardwareConcurrency + ' threads' : '']
      .filter(Boolean).join(' · ');
  }
  set('alibi-summary', summary || '—');
  if (real) {
    const bits = [real.gpu ? gpuName(real.gpu.renderer) : null,
      real.hardwareConcurrency ? real.hardwareConcurrency + ' threads' : null,
      real.deviceMemory ? real.deviceMemory + ' GB' : null].filter(Boolean);
    set('real-info', 'Your real device: ' + bits.join(' · '));
  }
}

function flash(btn, text) {
  const old = btn.dataset.label || btn.textContent;
  btn.dataset.label = old;
  btn.textContent = text;
  btn.classList.add('done');
  setTimeout(() => { btn.textContent = old; btn.classList.remove('done'); }, 1400);
}

let countryNames = null;
function countryName(cc) {
  if (!cc) return '';
  try {
    countryNames = countryNames || new Intl.DisplayNames(['en'], { type: 'region' });
    return countryNames.of(cc.toUpperCase()) || cc;
  } catch {
    return cc;
  }
}

const PREF_TABS = ['vpn', 'protection', 'persona'];
function showTab(name) {
  if (!PREF_TABS.includes(name)) name = 'vpn';
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b.dataset.tab === name);
  for (const p of document.querySelectorAll('.panel')) p.classList.toggle('on', p.dataset.panel === name);
  try { localStorage.setItem('alibi-tab', name); } catch { /* ignore */ }
}
function openPrefs(tabName) {
  if (tabName) showTab(tabName);
  document.body.classList.add('prefs');
}

async function refresh() {
  state = await send('getState');
  render();
}

// Fast path: read straight from storage (no need to wake the service worker).
async function renderFromStorage() {
  const local = await chrome.storage.local.get(['settings', 'real', 'geo', 'persona', 'status']);
  if (!local.settings) return false;
  state = local;
  render();
  return true;
}

function mergeLocal(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? mergeLocal(base[k] || {}, v) : v;
  }
  return out;
}

async function save(patch) {
  // Optimistic: show the change immediately, then sync with the service worker.
  state = { ...state, settings: mergeLocal(state.settings, patch) };
  render();
  try {
    await send('saveSettings', { patch });
  } catch (e) {
    $('persona-label').textContent = e.message;
  }
  await refresh();
}

function bind() {
  for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));
  try { showTab(localStorage.getItem('alibi-tab')); } catch { /* ignore */ }
  $('open-prefs').addEventListener('click', () => openPrefs());
  $('open-identity').addEventListener('click', () => openPrefs('persona'));
  $('close-prefs').addEventListener('click', () => document.body.classList.remove('prefs'));
  $('reload-tab-2').addEventListener('click', () => {
    if (tab) chrome.tabs.reload(tab.id, { bypassCache: true });
    window.close();
  });

  $('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
  $('persona-os').addEventListener('change', (e) => save({ persona: { os: e.target.value } }));
  $('persona-tier').addEventListener('change', (e) => save({ persona: { tier: e.target.value } }));
  $('rotate').addEventListener('change', (e) => save({ seed: { rotateOnStartup: e.target.checked } }));
  for (const b of $('engine').querySelectorAll('button')) {
    // Alibi engine: with Brave's farbling off, worker scopes would show real values, so also wrap
    // shared workers and block service workers (both can be switched back individually).
    b.addEventListener('click', () => {
      const alibi = b.dataset.v === 'alibi';
      if (alibi === (state.settings.deferToBrave === false)) return;
      save({ deferToBrave: !alibi, modules: { sharedWorkers: alibi, serviceWorkers: alibi } });
    });
  }
  $('regen').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    await send('regenerateSeed');
    await refresh();
    flash(btn, 'Done ✓');
  });
  for (const b of $('vpn-type').querySelectorAll('button')) {
    b.addEventListener('click', () => save({ vpn: { type: b.dataset.v } }));
  }
  $('sync-tz').addEventListener('change', (e) => save({ vpn: { syncTimezone: e.target.checked } }));
  $('sync-lang').addEventListener('change', (e) => save({ vpn: { syncLanguage: e.target.checked } }));
  $('geo-mode').addEventListener('change', (e) => save({ vpn: { geolocation: e.target.value } }));
  $('check-min').addEventListener('change', (e) => save({ vpn: { checkMinutes: Number(e.target.value) } }));
  $('webrtc-js').addEventListener('change', (e) => save({ webrtc: { jsMode: e.target.value } }));
  $('webrtc-policy').addEventListener('change', (e) => save({ webrtc: { policy: e.target.value } }));
  const saveManual = () => save({ persona: { timezone: $('manual-tz').value.trim(), languages: $('manual-lang').value.trim() } });
  $('manual-tz').addEventListener('change', saveManual);
  $('manual-lang').addEventListener('change', saveManual);
  $('refresh-geo').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.classList.add('spin');
    $('exit-ip').textContent = 'Checking…';
    try {
      const r = await send('refreshGeo');
      await refresh();
      if (r.error) $('exit-meta').textContent = `Lookup failed: ${r.error}`;
    } catch (err) {
      $('exit-meta').textContent = err.message;
    }
    btn.classList.remove('spin');
  });
  $('site-protect').addEventListener('change', async (e) => {
    await send('toggleSite', { site: e.target.dataset.site });
    await refresh();
  });
  $('reload-tab').addEventListener('click', () => {
    if (tab) chrome.tabs.reload(tab.id, { bypassCache: true });
    window.close();
  });
  $('open-details').addEventListener('click', (e) => {
    const url = e.currentTarget.dataset.fix === 'shields' ? SHIELDS_URL : `chrome://extensions/?id=${chrome.runtime.id}`;
    chrome.tabs.create({ url });
  });
}

(async () => {
  bind();
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const shown = await renderFromStorage();
  if (!shown) await refresh();
  // Background: let the worker re-check injection mode (e.g. "Allow User Scripts" just toggled).
  send('sync').then((r) => (r && r.rebuilt ? refresh() : null)).catch(() => {});
  detectFarbling();
  // Report real GPU/screen only when they're missing or changed (WebGL init is slow).
  setTimeout(async () => {
    const real = (state && state.real) || {};
    const scr = await realScreen();
    const needGpu = !real.gpu;
    if (!needGpu && sameScreen(scr, real.screen)) return;
    send('reportReal', { gpu: needGpu ? realGpu() : real.gpu, screen: scr })
      .then((r) => (r.changed ? refresh() : null))
      .catch(() => {});
  }, 50);
})();
