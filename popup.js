// Alibi popup. Extension pages are never spoofed, so this page can read REAL GPU/screen facts.
import { shortGpu } from './lib/personas.js';
import { checkTab, notCovered } from './lib/sitecheck.js';
import { auditVerdict } from './lib/audit.js';
import { send } from './lib/send.js';
import { realGpu, realScreen, userScriptsSwitch } from './lib/realfacts.js';
import { zonesFor } from './lib/geoip.js';
import { ZONES } from './lib/zones-data.js';
import { siteOf } from './lib/site.js';
import { askFrames, tabProtection, SILENT } from './lib/ask.js';
import { mergeCounters, classifyTracking, explainTracking } from './lib/tracking.js';
import { SUSPECTS, candidates, effectiveModules } from './lib/siterules.js';
import { exitCheckDue, isHome, isGuarded, browsesFreely, WATCH_EXIT_MS } from './lib/connection.js';
import { sameTz } from './lib/tzname.js';
import { PRESETS, presetRule, matchPreset } from './lib/presets.js';

const $ = (id) => document.getElementById(id);

// what is hidden: plain words, and the technical name
const SHIELDS = [
  ['My computer', [
    ['webgl', 'Graphics card', 'WebGL'],
    ['navigator', 'Processor, RAM', 'Navigator'],
    ['canvas', 'Drawing', 'Canvas'],
    ['audio', 'Sound', 'Audio'],
    ['fonts', 'Fonts', 'Fonts'],
    ['media', 'Cameras, mics', 'Media devices'],
  ]],
  ['My location', [
    ['timezone', 'Clock', 'Timezone'],
    ['geolocation', 'Map position', 'Geolocation'],
    ['webrtc', 'Video calls', 'WebRTC'],
    ['intl', 'Date format', 'Locale (Intl)'],
  ]],
  ['In the background', [
    ['workers', 'Helpers', 'Workers'],
    ['sharedWorkers', 'Shared helpers', 'Shared workers'],
    ['serviceWorkers', 'Installed ones', 'Service workers'],
    ['detect', 'Show trackers', 'Tracker counter'],
  ]],
];
const RISKY = [['Can make you stand out', [
  ['screen', 'Screen size', 'Screen'],
  ['rects', 'Text size', 'Client rects'],
]]];

const MODULE_TIPS = {
  serviceWorkers: 'Stops sites from installing a service worker, which would see your real device. Offline mode and notifications of web apps need one: turn this off for such a site under “Broken?”.',
  sharedWorkers: 'Covers shared workers. Each tab of a site gets its own instead of sharing one.',
  screen: 'Risky: CSS media queries still show your real screen.',
  audio: 'Changes the hidden sound test, differently on every site. Music, calls and sound a site already knows stay exact.',
  rects: 'Off recommended: DOMRect noise is detectable. Real values already match your real OS and fonts.',
  canvas: 'Adds a per-site pattern to rendered text, images and shapes. Plain solid fills stay exact, like on real hardware.',
  fonts: 'Sites only find the fonts a fresh install of your OS has, plus their own web fonts. Covers page text, canvas, FontFace and the Local Font Access API. Brave already does this.',
  detect: 'Counts what each site reads to fingerprint you (canvas, WebGL, audio, fonts…). Shown under “What this site sees”. Nothing leaves the page.',
};

const SHIELDS_URL = 'chrome://settings/shields';

const VPN_HINTS = {
  none: 'Clock and location stay your own.',
  system: 'Mullvad, NordVPN, WireGuard…',
  extension: 'Windscribe, Proton…',
};
const CANVAS_HINTS = {
  pattern: 'Stops common trackers. One made to look past the pattern still gets the real drawing.',
  blank: 'Sites only get a white picture. Image editors and some captchas stop working: turn Drawing off for those sites.',
  off: 'Drawing is turned off above: sites get the real picture.',
};
const OFF_HINTS = {
  block: 'Nothing loads until the VPN is back.',
  browse: 'Still disguised, but sites see your real IP.',
  rest: 'Sites see the real you until the VPN is on.',
};

const sameScreen = (a, b) => !!a && !!b && a.width === b.width && a.height === b.height &&
  a.availWidth === b.availWidth && a.availHeight === b.availHeight && a.dpr === b.dpr;


let state = null;
let tab = null;
let covered; // is Alibi really running in this tab's frames? (lib/ask.js) undefined: not asked yet, null: no answer
let staleTab = false; // opened before the last VPN change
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

/** Runs in the page, but not everywhere: frames without Alibi, or workers that had to start without it. */
function gaps() {
  if (!covered || !covered.page) return '';
  return notCovered(covered);
}
const EARLY_NOTE_MS = 10 * 60_000;

/** What the guard does right now, and how late it can be. */
function guardText(s, conn) {
  if (s.vpn.type === 'none') return 'No VPN chosen, so nothing is blocked.';
  if (browsesFreely(s)) return 'You can browse without a VPN. Sites see your real IP then.';
  if (!isGuarded(s)) return conn.state === 'unguarded' ? 'Starts by itself once Alibi sees your VPN.' : 'Sites aren’t blocked when the VPN is off.';
  const late = s.vpn.type === 'system' || (state.geo && state.geo.direct)
    ? `If your VPN drops, sites are blocked after up to ${WATCH_EXIT_MS / 1000 + 5} seconds.` : 'If your VPN disconnects, sites are blocked at once.';
  return `${late} Use your VPN’s kill switch too: only that stops everything.`;
}

/** True when the tab itself answered that no Alibi is running there, though it should be. */
function uncovered() {
  if (emptyWindow()) return !!covered && !covered.page;
  const host = tabHost();
  return !!host && !!covered && !covered.page && !state.settings.excludedSites.includes(siteOf(host));
}

/** The tab is a website Alibi should run on, but nothing has confirmed yet that it does. */
function unconfirmed() {
  return !!tabHost() && !offHere() && !covered;
}
function offHere() {
  const host = tabHost();
  return !!host && state.settings.excludedSites.includes(siteOf(host));
}

function braveConflict() {
  const s = state.settings;
  const site = tab && tab.url && /^https?:/.test(tab.url) ? siteOf(new URL(tab.url).hostname) : '';
  return farbling === true && s.deferToBrave === false && !!site && !s.excludedSites.includes(site);
}

let reloads = 0; // how often the popup reloaded the tab: an answer from before is out of date
let reloadDue = false; // a setting changed since the page began: the tab still has the old ones
function nowDue() {
  reloadDue = true;
  if (tab && tabHost()) send('tabDue', { tabId: tab.id, now: true }).catch(() => {});
}
let privateAllowed = null; // may Alibi run in private windows? null: not asked yet

function setTone(el, tone) {
  el.classList.remove('ok', 'info', 'warn', 'err', 'off');
  if (tone) el.classList.add(tone);
}

function render() {
  const { settings: s, geo, status, real } = state;
  const inPrivate = !!(tab && tab.incognito);
  const persona = (inPrivate && state.privatePersona) || state.persona;
  $('private-note').hidden = !inPrivate;
  const mode = status && status.mode;
  const errs = (status && status.errors) || [];
  const conn = (s.enabled && status && status.connection) || {};

  // header + hero
  $('enabled').checked = s.enabled;
  const hero = $('hero');
  let tone, title, mark;
  if (!s.enabled) [tone, title, mark] = ['off', 'Paused', 'i-pause'];
  else if (mode === 'error' || errs.length) [tone, title, mark] = ['err', 'Error', 'i-alert'];
  else if (conn.dropped) [tone, title, mark] = ['err', 'VPN dropped', 'i-alert'];
  else if (conn.block && conn.state === 'stale') [tone, title, mark] = ['warn', 'VPN not confirmed', 'i-alert'];
  else if (conn.block && conn.state === 'unproven') [tone, title, mark] = ['warn', conn.leak ? 'VPN leaks' : 'No VPN recognised', 'i-alert'];
  else if (conn.block) [tone, title, mark] = ['warn', 'Checking your VPN', 'i-pause'];
  else if (mode === 'home') [tone, title, mark] = ['off', 'Home: not needed', 'i-pause'];
  else if (mode === 'needsUserScripts') [tone, title, mark] = ['err', 'Not protected', 'i-alert'];
  else if (mode === 'userScripts' && uncovered()) [tone, title, mark] = ['err', 'Not protected here', 'i-alert'];
  else if (mode === 'userScripts' && gaps()) [tone, title, mark] = ['warn', 'Partly protected here', 'i-alert'];
  else if (mode === 'userScripts' && braveConflict()) [tone, title, mark] = ['warn', 'Brave in the way', 'i-alert'];
  else if (mode === 'userScripts' && ['stale', 'unknown'].includes(conn.state)) [tone, title, mark] = ['warn', 'VPN not confirmed', 'i-alert'];
  else if (mode === 'userScripts' && ['unguarded', 'unproven'].includes(conn.state)) [tone, title, mark] = ['warn', conn.leak ? 'VPN leaks' : 'No VPN recognised', 'i-alert'];
  else if (mode === 'userScripts' && conn.state === 'manual') [tone, title, mark] = ['warn', 'VPN not checked', 'i-alert'];
  else if (mode === 'userScripts' && offHere()) [tone, title, mark] = ['off', 'Off for this site', 'i-pause'];
  else if (mode === 'userScripts' && unconfirmed()) [tone, title, mark] = covered === null ? ['warn', 'Can’t check this tab', 'i-alert'] : ['off', 'Checking this tab', 'i-pause'];
  else if (mode === 'userScripts' && conn.state !== 'vpn') [tone, title, mark] = ['info', 'Disguised', 'i-check']; // green is for the VPN
  else if (mode === 'userScripts') [tone, title, mark] = ['ok', 'Protected', 'i-check'];
  else [tone, title, mark] = ['off', 'Starting', 'i-pause'];
  setTone(hero, tone);
  if ($('hero-title').textContent !== title) $('hero-title').textContent = title; // read out when it changes
  $('hero-mark').setAttribute('href', '#' + mark);
  // green is for the VPN. Without one the colour is blue, and it says so
  $('mode-pill').textContent = tone === 'ok' ? 'VPN on' : tone === 'info' ? 'No VPN' : '';
  let alertText = '';
  const dropAction = s.connection && s.connection.onDrop;
  if (s.enabled && errs.length) alertText = errs.join(' · ');
  else if (s.enabled && conn.leak) alertText = `Your VPN doesn’t carry ${conn.leak === 'ipv6' ? 'IPv6' : 'IPv4'}: sites can see ${conn.dropped ? 'your home address' : 'the address of the network you’re on'}${conn.block ? ', so they are blocked' : ''}. Turn on leak protection in your VPN app.`;
  else if (s.enabled && conn.block && conn.state === 'unproven') alertText = 'Alibi doesn’t see your VPN, so sites are blocked.';
  else if (s.enabled && conn.block && !conn.dropped) alertText = conn.state === 'stale' ? 'Sites are blocked: Alibi can’t check your VPN. It keeps trying.' : 'Sites wait until your VPN is checked.';
  else if (s.enabled && conn.dropped && conn.block) alertText = 'Your VPN is off, so sites are blocked.'
    + (status.closed && status.closed.length ? ` Closed ${status.closed.length} open connection${status.closed.length === 1 ? '' : 's'}: ${[...new Set(status.closed)].slice(0, 3).join(', ')}.` : '');
  else if (s.enabled && conn.dropped) alertText = dropAction === 'pause' ? 'Your VPN is off, so Alibi is off too.' : 'Your VPN is off: sites see your real IP.';
  else if (s.enabled && mode === 'needsUserScripts') alertText = `Turn on ${userScriptsSwitch()}. Without it Alibi can’t start before a page does, so it does nothing.`;
  else if (s.enabled && mode === 'userScripts' && uncovered()) alertText = emptyWindow() ? 'A site opened this window, and Alibi isn’t running in it. Close it if you don’t need it.' : 'Alibi isn’t running in this tab. Reload it.';
  else if (s.enabled && mode === 'userScripts' && gaps()) alertText = `${gaps()} on this page can see your real device.`;
  else if (s.enabled && mode === 'userScripts' && covered && covered.dead) alertText = `Part of this page may not work: ${covered.dead} background worker${covered.dead === 1 ? '' : 's'} didn’t start. If something is missing here, turn off Workers under “Site broken?”.`;
  else if (s.enabled && mode === 'userScripts' && braveConflict()) alertText = 'Brave’s fingerprint blocking is on for this site.';
  else if (s.enabled && mode === 'userScripts' && ['stale', 'unknown'].includes(conn.state)) alertText = 'You’re disguised, but Alibi can’t check your VPN.';
  else if (s.enabled && mode === 'userScripts' && ['unguarded', 'unproven'].includes(conn.state)) alertText = 'You’re disguised, but Alibi doesn’t see your VPN.';
  else if (s.enabled && mode === 'userScripts' && covered === null && unconfirmed()) alertText = 'This tab doesn’t answer. It may be busy.';
  // good to know, but nothing to do: a quiet line above the button
  const { early } = state;
  const showEarly = !!(s.enabled && early && Date.now() - early.at < EARLY_NOTE_MS);
  $('early-note').hidden = !showEarly;
  if (showEarly) {
    const { hosts } = early;
    const which = hosts.length === 1 ? hosts[0] : `${hosts.length} sites`;
    $('early-text').textContent = early.exposed
      ? `${which} opened before Alibi. If your VPN was off, ${hosts.length === 1 ? 'it' : 'they'} saw your home address.`
      : `Reloaded ${which} to protect ${hosts.length === 1 ? 'it' : 'them'}.`;
    $('early-note').title = `Opened before Alibi had started: ${hosts.join(', ')}`;
    $('early-note').classList.toggle('warn', !!early.exposed);
  }
  $('manual-note').hidden = !(s.enabled && mode === 'userScripts' && conn.state === 'manual' && !alertText);
  $('alert').hidden = !alertText;
  $('alert').classList.toggle('long', alertText.length > 110);
  $('persona-label').textContent = alertText;
  let fix = !s.enabled ? null : mode === 'needsUserScripts' ? 'details' : mode === 'userScripts' && uncovered() && !emptyWindow() ? 'reload' : mode === 'userScripts' && braveConflict() ? 'shields' : null;
  if (s.enabled && conn.block) fix = 'allow';
  $('confirm-vpn').hidden = !(s.enabled && !errs.length && ['unproven', 'unguarded'].includes(conn.state) && !conn.leak && mode !== 'needsUserScripts' && geo && geo.ip && !geo.stale);
  $('open-details').hidden = !fix;
  $('open-details').textContent = fix === 'allow' ? 'Allow for now' : fix === 'reload' ? 'Reload' : 'Fix';
  $('open-details').dataset.fix = fix || '';

  // VPN exit card
  const vpnOn = s.vpn.type !== 'none';
  const cc = $('exit-cc');
  if (!vpnOn) {
    $('exit-city').textContent = 'No VPN';
    cc.textContent = '';
    $('exit-ip').textContent = 'Your own connection';
    $('exit-meta').textContent = 'Sites see your real IP';
  } else if (geo) {
    $('exit-city').textContent = geo.city || countryName(geo.countryCode) || geo.ip;
    $('exit-city').title = [geo.city, countryName(geo.countryCode)].filter(Boolean).join(', ');
    cc.textContent = geo.countryCode || '';
    $('exit-ip').textContent = geo.provider === 'manual' ? 'Picked by you' : geo.ip + (geo.stale ? ' · offline' : '');
    $('exit-meta').textContent = geo.timezoneGuess ? 'Pick your city in Preferences'
      : geo.org || geo.timezone || '';
    $('exit-meta').title = [geo.org, geo.timezone].filter(Boolean).join(' · ');
  } else {
    $('exit-city').textContent = 'Locating…';
    cc.textContent = '';
    $('exit-ip').textContent = 'Exit not checked yet';
    $('exit-meta').textContent = '';
  }
  $('refresh-geo').hidden = !vpnOn;
  $('guard-row').hidden = !vpnOn;
  $('choose-vpn').hidden = vpnOn;
  const manualExit = s.vpn.provider === 'manual';
  const off = offMode(s);
  $('guard').checked = off === 'block' && !manualExit;
  $('guard').disabled = manualExit;
  $('guard-note').textContent = manualExit ? 'Not with a country picked by hand' : off === 'block' ? (isGuarded(s) ? 'On' : 'Starts once Alibi sees your VPN') : off === 'rest' ? 'Off: Alibi rests without VPN' : 'Off: you can browse without VPN';

  // quick facts: green only for what holds right now. Without a confirmed VPN, what Alibi matches is
  // your home connection or the last exit seen; and where it doesn't run, sites get the real values.
  const running = s.enabled && mode === 'userScripts' && conn.spoof !== false && !offHere();
  const atHome = conn.state === 'home' && isHome(geo, s.home, s.connection && s.connection.homeMatch);
  const good = conn.state === 'vpn' ? 'ok' : ['novpn', 'off'].includes(conn.state) ? 'info' : 'warn';
  const tzVal = $('fact-tz');
  if (running && persona && persona.timezone) { tzVal.textContent = persona.timezone; setTone(tzVal, good); }
  else if (running && !atHome && vpnOn && conn.state !== 'novpn' && geo && real && sameTz(geo.timezone, real.timezone)) { tzVal.textContent = good === 'ok' ? 'Matches VPN' : 'Matches last VPN'; setTone(tzVal, good); }
  else { tzVal.textContent = real && real.timezone ? real.timezone + ' (real)' : 'Real'; setTone(tzVal, null); }
  const here = (s.siteRules && s.siteRules[siteOf(tabHost())]) || {};
  const langs = running && s.modules.navigator && here.navigator !== false && persona && persona.nav && persona.nav.languages;
  $('fact-lang').textContent = langs && langs.length ? langs[0] : (real && real.languages && real.languages[0]) || 'Real';
  const w = status && status.webrtc;
  const rtc = $('fact-rtc');
  const callsShow = conn.state === 'vpn' ? 'VPN address only' : 'Local IP hidden';
  if (!s.modules.webrtc) { rtc.textContent = 'Off'; setTone(rtc, 'warn'); }
  else if (w && /disable_non_proxied|default_public_interface/.test(w.value || '')) { rtc.textContent = callsShow; setTone(rtc, 'ok'); }
  else if (!running) { rtc.textContent = 'Real'; setTone(rtc, null); }
  else { rtc.textContent = s.webrtc.jsMode === 'relay' ? 'Relay only' : callsShow; setTone(rtc, 'ok'); }
  const g = $('fact-geo');
  const gm = !running || !s.modules.geolocation ? 'real' : vpnOn ? s.vpn.geolocation : s.vpn.geolocation === 'block' ? 'block' : 'real';
  g.textContent = { vpn: conn.state !== 'novpn' && geo && geo.provider === 'manual' ? 'Near the country you picked' : status && status.lastVpn ? 'Near your last VPN' : atHome ? 'Near your home' : conn.state === 'novpn' ? 'Near you' : good === 'ok' ? 'Near your VPN' : conn.state === 'unproven' ? 'Near this network' : 'Near your last VPN', block: 'Blocked', real: 'Real' }[gm];
  setTone(g, gm === 'real' ? null : gm === 'vpn' ? good : 'ok');

  // this site
  const host = tab && tab.url ? (() => { try { return /^https?:/.test(tab.url) ? new URL(tab.url).hostname : ''; } catch { return ''; } })() : '';
  const site = siteOf(host);
  $('site').textContent = site || 'Not a website';
  // While sites are blocked a reload would only take the open page away.
  const blocked = !!site && isBlocked();
  const due = !!site && !blocked && (reloadDue || staleTab);
  for (const id of ['reload-tab', 'reload-tab-2', 'reload-tab-3']) { $(id).classList.toggle('due', due); $(id).disabled = blocked; }
  $('reload-text').textContent = blocked ? 'Reload once the VPN is back' : staleTab ? 'Reload tab to match' : due ? 'Reload tab to apply' : 'Reload tab';
  $('site-note').textContent = !site ? 'Alibi only runs on web pages' : !s.enabled ? 'Alibi is paused'
    : s.excludedSites.includes(site) ? 'Off for this site'
    : (() => {
      const r = (s.siteRules && s.siteRules[site]) || {};
      const n = Object.keys(r).filter((k) => r[k] === false && s.modules[k]).length;
      if (mode !== 'userScripts' || uncovered()) return 'Not protected';
      if (unconfirmed()) return covered === null ? 'Not confirmed: the tab doesn’t answer' : 'Checking…';
      return `${gaps() ? 'Partly protected' : 'Protected'}${n ? ` · ${n} shield${n === 1 ? '' : 's'} off here` : ' on this site'}`;
    })();
  $('site-protect').disabled = !site || !s.enabled;
  $('site-protect').checked = !!site && !s.excludedSites.includes(site);
  $('site-protect').dataset.site = site;

  $('auto-check').value = (s.autoCheck && s.autoCheck.mode) || 'off';
  $('track-badge').checked = !s.tracking || s.tracking.badge !== false;

  // Safety tab
  const home = s.home || {};
  $('home-info').textContent = home.savedAt
    ? `${countryName(home.countryCode) || home.countryCode || '?'} · ${home.ip}`
    : 'Not saved yet';
  const known = (s.vpn.known || []).length;
  $('known-row').hidden = !known;
  $('known-info').textContent = `${known} network${known === 1 ? '' : 's'} Alibi didn’t know`;
  $('guard-info').textContent = guardText(s, conn);
  const openPrivate = isGuarded(s) && privateAllowed === false;
  $('private-open').hidden = !openPrivate;
  $('private-open-2').hidden = !openPrivate;
  const c = s.connection || {};
  $('home-match').value = c.homeMatch || 'country';
  $('on-exit').value = c.onExitChange || 'mark';

  // VPN tab
  for (const b of $('vpn-type').querySelectorAll('button')) { b.classList.toggle('on', b.dataset.v === s.vpn.type); b.setAttribute('aria-checked', String(b.dataset.v === s.vpn.type)); }
  $('vpn-hint').textContent = VPN_HINTS[s.vpn.type] || '';
  $('vpn-box').hidden = !vpnOn;
  for (const b of $('off-mode').querySelectorAll('button')) { b.classList.toggle('on', b.dataset.v === off); b.setAttribute('aria-checked', String(b.dataset.v === off)); }
  $('off-hint').textContent = OFF_HINTS[off];
  $('warn-row').hidden = off !== 'browse';
  $('warn-off').checked = c.onDrop === 'alert';
  $('sync-tz').checked = s.vpn.syncTimezone;
  $('sync-lang').checked = s.vpn.syncLanguage;
  $('geo-mode').value = s.vpn.geolocation;
  $('check-min').value = String(s.vpn.checkMinutes);
  const provider = s.vpn.provider || 'offline';
  $('geo-source').value = provider === 'offline' && s.vpn.onlineFallback ? 'offline+' : provider;
  $('geo-credit').hidden = !vpnOn || provider !== 'offline';
  const manual = provider === 'manual';
  $('manual-row').hidden = !manual;
  $('check-row').hidden = manual; // nothing to check: no lookups
  if (manual) {
    const sel = $('manual-country');
    if (!sel.options.length) {
      sel.append(new Option('Pick a country', ''));
      const names = Object.keys(ZONES).map((cc) => [cc, countryName(cc) || cc]).sort((a, b) => a[1].localeCompare(b[1]));
      for (const [cc, name] of names) sel.append(new Option(name, cc));
    }
    sel.value = s.vpn.manualCountry || '';
  }
  const zones = geo && (geo.provider === 'offline' || geo.provider === 'manual') ? zonesFor(geo.countryCode) : [];
  $('zone-row').hidden = zones.length < 2;
  if (zones.length > 1) {
    const sel = $('zone-choice');
    const key = zones.map((z) => z.zone).join();
    if (sel.dataset.key !== key) {
      sel.textContent = '';
      for (const z of zones) sel.append(new Option(z.city, z.zone));
      sel.dataset.key = key;
    }
    sel.value = geo.timezone;
  }
  const ws = $('webrtc-status');
  ws.className = 'note';
  if (w && w.control === 'controlled_by_other_extensions') {
    ws.textContent = `Calls are routed by your VPN extension (${w.value}).`;
    ws.classList.add('ok');
  } else if (w && w.control === 'not_controllable') {
    ws.textContent = `Calls are routed by your browser’s policy (${w.value}).`;
  } else if (w && vpnOn) {
    ws.textContent = `Calls: ${w.value}`;
  } else ws.textContent = '';

  // Protection tab
  const isBrave = real && real.browser === 'brave';
  $('brave-row').hidden = !isBrave;
  const engine = s.deferToBrave !== false ? 'brave' : 'alibi';
  for (const b of $('engine').querySelectorAll('button')) { b.classList.toggle('on', b.dataset.v === engine); b.setAttribute('aria-pressed', String(b.dataset.v === engine)); }
  const fs = $('farble-state');
  fs.className = 'tag';
  if (farbling === true) { fs.textContent = 'Brave on here'; fs.classList.add(engine === 'alibi' ? 'warn' : 'ok'); }
  else if (farbling === false) { fs.textContent = 'Brave off here'; fs.classList.add(engine === 'alibi' ? 'ok' : 'warn'); }
  else fs.textContent = '';
  const braveOwned = isBrave && s.deferToBrave !== false ? ['canvas', 'audio', 'webgl', 'screen', 'fonts'] : [];
  if (!$('toggles').children.length) {
    buildShields($('toggles'), SHIELDS);
    buildShields($('toggles-more'), RISKY);
  }
  for (const i of document.querySelectorAll('[data-module]')) {
    const key = i.dataset.module;
    const brave = braveOwned.includes(key);
    i.checked = !!s.modules[key];
    i.disabled = brave;
    const l = i.closest('label');
    l.classList.toggle('locked', brave);
    l.title = brave ? 'Done by Brave' : MODULE_TIPS[key] || '';
  }
  $('counter-off').hidden = !!s.modules.detect;
  $('canvas-mode').value = s.canvasMode;
  $('canvas-hint').textContent = CANVAS_HINTS[s.modules.canvas ? s.canvasMode : 'off'];
  $('webrtc-js').value = s.webrtc.jsMode;
  $('webrtc-policy').value = s.webrtc.policy;

  // Persona tab
  $('persona-os').value = s.persona.os;
  $('persona-tier').value = s.persona.tier;
  $('cross-os-warn').hidden = !(persona && persona.crossOs);
  $('rotate').value = s.seed.rotate || (s.seed.rotateOnStartup ? 'startup' : 'never');
  $('rotate-warn').hidden = $('rotate').value !== 'load';
  if (document.activeElement !== $('manual-tz')) $('manual-tz').value = s.persona.timezone || '';
  if (document.activeElement !== $('manual-lang')) $('manual-lang').value = s.persona.languages || '';
  renderDevice(s, persona, real);
}

/** What happens without the VPN, as the three choices under Connection. */
function offMode(s) {
  const c = s.connection || {};
  if (c.auto || c.onDrop === 'pause') return 'rest';
  return ['browse', 'alert'].includes(c.onDrop) ? 'browse' : 'block';
}
const OFF_MODES = { block: { auto: false, onDrop: 'block' }, browse: { auto: false, onDrop: 'browse' }, rest: { auto: true, onDrop: 'block' } };

function buildShields(box, groups) {
  const el = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  for (const [name, shields] of groups) {
    const grid = el('div', 'toggles');
    for (const [key, label, tech] of shields) {
      const row = el('label', 'tog');
      const text = el('span', '', label);
      if (tech !== label) text.append(el('small', '', tech));
      const sw = el('span', 'switch');
      const i = Object.assign(document.createElement('input'), { type: 'checkbox' });
      i.dataset.module = key;
      i.addEventListener('change', () => save({ modules: { [key]: i.checked } }));
      sw.append(i, document.createElement('span'));
      row.append(text, sw);
      grid.append(row);
    }
    box.append(el('h3', '', name), grid);
  }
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
    set('dev-gpu', g ? gpuName(g) + (persona && persona.gpu && !persona.gpu.real ? '' : ' (real)') : '—', g);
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

const isBlocked = () => !!(state.settings.enabled && state.status && state.status.connection && state.status.connection.block);
/** The page starts anew, with every setting as it is now. Not while sites are blocked: that would only take it away. */
function reloadHere() {
  reloadDue = isBlocked();
  if (!tab || reloadDue) return;
  reloads++;
  // Until a page that began later is there. From before the reload, not when the background hears of it: the new page can be there first.
  send('tabDue', { tabId: tab.id, now: Date.now() - 100 }).catch(() => {});
  // what was found out about the page before doesn't count any more
  covered = null;
  $('site-summary').textContent = 'Test it, or fix a broken site';
  const { id } = tab;
  let begun = false;
  const again = (tabId, change) => {
    if (tabId !== id) return;
    begun ||= change.status === 'loading';
    if (change.status === 'complete') chrome.tabs.onUpdated.removeListener(again); // `lookAgain` does the rest
  };
  chrome.tabs.onUpdated.addListener(again);
  chrome.tabs.reload(id, { bypassCache: true });
  // The answer to a form: the browser asks first whether to send it again, and the page stays as it is until then.
  setTimeout(() => {
    if (begun) return;
    reloadDue = true;
    render();
    if ($('rule-list').children.length) renderRules();
  }, 1500);
}

/** The screens beside the one you see are only moved away: `inert` keeps the keyboard and screen readers out of them. */
function showView(name, focus) {
  for (const v of ['prefs', 'site']) document.body.classList.toggle(v, v === name);
  for (const v of document.querySelectorAll('.view')) v.inert = v.id !== `view-${name}`;
  $(focus).focus({ preventScroll: true });
}

/** Tabs: the chosen one looks chosen, and says so. */
function pick(buttons, chosen) {
  for (const b of buttons) {
    b.classList.toggle('on', chosen(b));
    b.setAttribute('aria-selected', String(chosen(b)));
  }
}

const PREF_TABS = ['vpn', 'protection', 'persona', 'safety'];
function showTab(name) {
  if (!PREF_TABS.includes(name)) name = 'vpn';
  pick(document.querySelectorAll('.tabs [data-tab]'), (b) => b.dataset.tab === name);
  for (const p of document.querySelectorAll('.panel')) p.classList.toggle('on', p.dataset.panel === name);
  try { localStorage.setItem('alibi-tab', name); } catch { /* ignore */ }
}
let prefsFrom = 'open-prefs'; // the button that opened them gets the focus back
function openPrefs(tabName, from = 'open-prefs') {
  prefsFrom = from;
  if (tabName) showTab(tabName);
  showView('prefs', 'close-prefs');
}

// ---------------- this site: consistency check (P2) ----------------
/** No address to see: the browser's own page, or an empty window a site opened and writes into. Only the last one answers. */
function emptyWindow() {
  return !!tab && !tabHost() && (!tab.url || tab.url.startsWith('about:blank'));
}
function tabHost() {
  try {
    return tab && /^https?:/.test(tab.url || '') ? new URL(tab.url).hostname : '';
  } catch {
    return '';
  }
}

function renderAudit(result, err) {
  const num = $('audit-score');
  const list = $('audit-list');
  list.textContent = '';
  num.className = 'score-num';
  if (err) {
    num.textContent = '—';
    $('audit-title').textContent = err.title || 'Could not run the check';
    $('audit-sub').textContent = err.message;
    $('site-summary').textContent = 'Test it, or fix a broken site';
    return;
  }
  const { rows, score } = result;
  num.textContent = score === null ? '—' : String(score);
  num.classList.add(score === null ? 'off' : score >= 90 ? 'ok' : score >= 60 ? 'warn' : 'err');
  $('audit-title').textContent = auditVerdict(rows);
  const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  $('audit-sub').textContent = `Checked at ${at}. Reload the tab after changing settings.`;
  for (const r of rows) {
    const li = document.createElement('li');
    li.className = r.status;
    const b = document.createElement('b');
    b.textContent = r.label;
    const sm = document.createElement('small');
    sm.textContent = r.detail;
    li.append(b, sm);
    if (r.fix) {
      const fx = document.createElement('small');
      fx.className = 'fix';
      fx.textContent = r.fix;
      li.append(fx);
    }
    list.append(li);
  }
  $('site-summary').textContent = score === null ? 'Test it, or fix a broken site' : `Disguise ${score}/100`;
}

async function runAudit() {
  const host = tabHost();
  if (!host) return renderAudit(null, new Error('Open a website first (not a browser or store page).'));
  const btn = $('audit-run');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  $('audit-list').style.opacity = '0.4';
  const started = Date.now();
  try {
    renderAudit(await checkTab(tab.id, host, state));
  } catch (e) {
    renderAudit(null, e);
  } finally {
    // keep the feedback visible briefly: the check itself often takes only a few milliseconds
    await new Promise((r) => setTimeout(r, Math.max(0, 500 - (Date.now() - started))));
    $('audit-list').style.opacity = '';
    btn.disabled = false;
    btn.textContent = 'Run again';
  }
}

function renderTracking(r, err) {
  const list = $('track-list');
  list.textContent = '';
  const num = $('track-count');
  num.className = 'score-num';
  if (err) {
    num.textContent = '—';
    $('track-title').textContent = 'Nothing to show';
    $('track-sub').textContent = err;
    return;
  }
  num.textContent = String(r.count);
  if (!r.count) num.classList.add('ok');
  $('track-title').textContent = r.count === 0 ? 'This site hasn\'t checked your device'
    : `This site checked your device in ${r.count} way${r.count === 1 ? '' : 's'}`;
  $('track-sub').textContent = r.count === 0 ? 'Press Refresh after using the site.'
    : 'Many sites do this. It\'s what they were told that counts:';
  const s = state.settings;
  const ctx = {
    real: state.real,
    brave: s.deferToBrave !== false && !!state.real && state.real.browser === 'brave',
  };
  const on = effectiveModules(s.modules, s.siteRules, siteOf(tabHost()));
  ctx.fonts = !ctx.brave && !!on.fonts;
  ctx.screen = !ctx.brave && !!on.screen;
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const TAGS = { changed: 'Disguised', brave: 'Disguised by Brave', real: 'Real' };
  for (const t of r.techniques) {
    const x = explainTracking(t, ctx);
    const li = document.createElement('li');
    li.className = x.kind === 'real' ? '' : 'ok';
    const head = el('div', 'track-head', '');
    head.append(el('b', '', t.label), el('span', `verdict ${x.kind}`, TAGS[x.kind]));
    li.append(head, el('small', '', x.text));
    for (const a of x.answers) {
      const row = el('div', 'told', '');
      if (a.label !== t.label) row.append(el('span', '', a.label));
      row.append(el('b', '', a.value), el('span', a.changed ? 'verdict changed' : 'verdict real', a.changed ? 'made up' : 'real'));
      li.append(row);
    }
    if (t.returned.length) {
      const d = document.createElement('details');
      d.append(el('summary', '', 'Technical details'), el('small', '', `${t.detail}. ${t.returned.map(([k, v]) => `${k} → ${v}`).join(' · ')}`));
      li.append(d);
    }
    list.append(li);
  }
}

async function runTracking() {
  if (!tabHost()) return renderTracking(null, 'Open a website first.');
  if (!state.settings.modules.detect) return renderTracking(null, 'You turned off the tracker counter, so Alibi can’t see what sites check. Turn it on under Preferences → Protection.');
  if (!state.settings.enabled || state.settings.excludedSites.includes(siteOf(tabHost()))) {
    return renderTracking(null, 'Alibi is off for this site.');
  }
  try {
    let frames = null;
    for (let i = 0; !frames; i++) { // a busy page may need more than one try
      frames = await askFrames(tab.id, 'counters').catch((e) => { if (e.message !== SILENT || i === 5) throw e; return null; });
    }
    const merged = mergeCounters(frames);
    if (!frames.some(Boolean)) return renderTracking(null, 'Reload the tab: it was opened before Alibi was running.');
    renderTracking(classifyTracking(merged));
  } catch (e) {
    renderTracking(null, e.message);
  }
}

// ---------------- "Site broken?" ----------------
let lastFix = null; // module the "Try a fix" button turned off last, for the status text

function renderRules() {
  const s = state.settings;
  const site = siteOf(tabHost());
  const list = $('rule-list');
  const at = list.contains(document.activeElement) && document.activeElement.getAttribute('aria-label'); // for the keyboard: the list is made anew
  list.textContent = '';
  const rule = (s.siteRules && s.siteRules[site]) || {};
  const offHere = Object.keys(rule).filter((k) => rule[k] === false && s.modules[k]);
  const excluded = s.excludedSites.includes(site);
  $('fix-count').textContent = String(offHere.length);
  $('fix-count').className = 'score-num' + (offHere.length ? ' warn' : '');
  const usable = site && s.enabled && !excluded;
  const left = usable ? candidates(s.modules, s.siteRules, site) : [];
  $('fix-next').disabled = !usable;
  $('fix-next').textContent = lastFix ? 'Still broken' : 'Try a fix';
  $('fix-reset').hidden = !offHere.length;
  $('fix-off').textContent = excluded ? 'Turn Alibi back on here' : 'Turn Alibi off here';
  $('fix-off').disabled = !site || !s.enabled;
  const toReload = isBlocked() ? 'Saved. Reload the tab once the VPN is back.' : 'Saved. Reload the tab with the arrow above to use it.';
  if (!site) {
    $('fix-title').textContent = 'Not a website';
    $('fix-sub').textContent = 'Open the site that is not working.';
  } else if (excluded) {
    $('fix-title').textContent = 'Alibi is off here';
    $('fix-sub').textContent = reloadDue ? toReload : 'This site sees your real browser.';
  } else if (lastFix) {
    const label = (SUSPECTS.find(([k]) => k === lastFix) || [lastFix, lastFix])[1];
    $('fix-title').textContent = `${label} is off here${reloadDue ? '' : ', tab reloaded'}`;
    $('fix-sub').textContent = reloadDue ? toReload : left.length ? 'Works now? You are done. Still broken? Try the next one.'
      : 'Nothing left to try: turn Alibi off here, or reset.';
  } else {
    $('fix-title').textContent = offHere.length ? `${offHere.length} shield${offHere.length === 1 ? '' : 's'} off for this site` : 'Site not working?';
    $('fix-sub').textContent = reloadDue ? toReload : 'Turn shields off for this site only. The rest stays protected.';
  }
  if (!left.length) $('fix-next').disabled = true;

  // preset picker: first row of the list
  const pli = document.createElement('li');
  pli.className = 'rule';
  const ptext = document.createElement('div');
  const pb = document.createElement('b');
  pb.textContent = 'Kind of site';
  const psm = document.createElement('small');
  const current = matchPreset(rule);
  psm.textContent = PRESETS[current] ? PRESETS[current].note : 'Pick one to turn off what such sites need';
  ptext.append(pb, psm);
  const sel = document.createElement('select');
  sel.id = 'site-preset';
  sel.setAttribute('aria-label', 'Kind of site');
  sel.disabled = !usable;
  const opt = (v, t) => {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = t;
    sel.append(o);
  };
  opt('', 'None');
  for (const [id, p] of Object.entries(PRESETS)) opt(id, p.label);
  if (current === 'custom') opt('custom', 'Custom');
  sel.value = current;
  sel.addEventListener('change', async () => {
    if (sel.value === 'custom') return;
    lastFix = null;
    await send('setSiteRules', { site, rule: presetRule(sel.value) });
    reloadHere();
    await refresh();
    renderRules();
  });
  pli.append(ptext, sel);
  list.append(pli);

  for (const [k, label, breaks] of SUSPECTS) {
    const li = document.createElement('li');
    li.className = 'rule';
    const text = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = label;
    const sm = document.createElement('small');
    sm.textContent = s.modules[k] ? breaks : 'Already off everywhere';
    text.append(b, sm);
    const sw = document.createElement('label');
    sw.className = 'switch';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!s.modules[k] && rule[k] !== false;
    input.disabled = !usable || !s.modules[k];
    input.setAttribute('aria-label', label);
    input.addEventListener('change', async () => {
      lastFix = null;
      await send('setSiteRule', { site, module: k, on: input.checked });
      nowDue();
      await refresh();
      renderRules();
    });
    sw.append(input, document.createElement('span'));
    li.append(text, sw);
    list.append(li);
  }
  const again = at && [...list.querySelectorAll('input, select')].find((x) => x.getAttribute('aria-label') === at);
  if (again) again.focus({ preventScroll: true });
}

async function tryNextFix() {
  const s = state.settings;
  const site = siteOf(tabHost());
  const [next] = candidates(s.modules, s.siteRules, site);
  if (!next) return;
  lastFix = next;
  await send('setSiteRule', { site, module: next, on: false });
  reloadHere();
  await refresh();
  renderRules();
}

function showSiteTab(name) {
  pick(document.querySelectorAll('#site-tabs button'), (b) => b.dataset.stab === name);
  for (const p of document.querySelectorAll('.spanel')) p.classList.toggle('on', p.dataset.spanel === name);
  if (name === 'tracking') runTracking();
  if (name === 'broken') renderRules();
}

function openSite() {
  const host = tabHost();
  $('site-title').textContent = siteOf(host) || 'Not a website';
  showView('site', 'close-site');
  if (host && !$('audit-list').children.length) runAudit();
}

/**
 * What `read` finds, with everything on top that changed while it was reading. Without that the popup
 * would show a status that is already over, and go on showing it: nothing would tell it again.
 */
const heard = new Set();
async function current(read) {
  const since = {};
  heard.add(since);
  try {
    const found = await read();
    return found && { ...found, ...since };
  } finally {
    heard.delete(since);
  }
}

async function refresh() {
  [state, privateAllowed] = await Promise.all([current(() => send('getState')), chrome.extension.isAllowedIncognitoAccess()]);
  render();
}

// Fast path: read straight from storage (no need to wake the service worker).
async function renderFromStorage() {
  const found = await current(async () => {
    const local = await chrome.storage.local.get(['settings', 'real', 'geo', 'vpnGeo', 'persona', 'status']);
    return local.settings ? { ...local, ...await chrome.storage.session.get('early') } : null;
  });
  if (!found) return false;
  state = found;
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
  // What happens to tabs when the VPN moves is nothing a page has.
  if (!patch.autoCheck && !patch.tracking && !(patch.connection && patch.connection.onExitChange)) nowDue();
  render();
  try {
    await send('saveSettings', { patch });
  } catch (e) {
    console.warn('not saved:', e.message);
    await refresh(); // back to what is really set
    return false;
  }
  await refresh();
  return true;
}

function bind() {
  for (const b of document.querySelectorAll('.tabs [data-tab]')) b.addEventListener('click', () => showTab(b.dataset.tab));
  try { showTab(localStorage.getItem('alibi-tab')); } catch { /* ignore */ }
  $('version').textContent = 'v' + chrome.runtime.getManifest().version;
  $('open-prefs').addEventListener('click', () => openPrefs('', 'open-prefs'));
  $('open-identity').addEventListener('click', () => openPrefs('persona', 'open-identity'));
  $('close-prefs').addEventListener('click', () => showView('main', prefsFrom));
  $('open-site').addEventListener('click', openSite);
  $('close-site').addEventListener('click', () => showView('main', 'open-site'));
  $('audit-run').addEventListener('click', runAudit);
  $('auto-check').addEventListener('change', (e) => save({ autoCheck: { mode: e.target.value } }));
  for (const b of document.querySelectorAll('#site-tabs button')) b.addEventListener('click', () => showSiteTab(b.dataset.stab));
  $('track-run').addEventListener('click', runTracking);
  $('fix-next').addEventListener('click', tryNextFix);
  let idArmed = false;
  $('site-identity').addEventListener('click', async () => {
    const site = siteOf(tabHost());
    if (!site) return;
    if (!idArmed) {
      idArmed = true;
      $('site-id-note').textContent = 'Clears its cookies: signs you out.';
      $('site-identity').textContent = 'Click again';
      return;
    }
    idArmed = false;
    $('site-identity').disabled = true;
    try {
      if (!await chrome.permissions.request({ permissions: ['cookies'] })) throw new Error('Needs permission to clear this site’s cookies.');
      await send('newSiteIdentity', { site });
      $('site-id-note').textContent = 'Done: new identity, tabs reloaded. What it stored inside other sites stays.';
    } catch (e) {
      $('site-id-note').textContent = e.message;
    }
    $('site-identity').textContent = 'New identity here';
    $('site-identity').disabled = false;
    await refresh();
  });
  $('open-backup').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('backup.html') }));
  $('open-limits').addEventListener('click', () => chrome.tabs.create({ url: 'https://github.com/johntratt/alibi#what-still-gives-you-away' }));
  $('open-setup').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }));
  $('fix-reset').addEventListener('click', async () => {
    lastFix = null;
    await send('clearSiteRules', { site: siteOf(tabHost()) });
    reloadHere();
    await refresh();
    renderRules();
  });
  $('fix-off').addEventListener('click', async () => {
    lastFix = null;
    await send('toggleSite', { site: siteOf(tabHost()) });
    reloadHere();
    await refresh();
    renderRules();
  });
  $('track-badge').addEventListener('change', (e) => save({ tracking: { badge: e.target.checked } }));
  $('reload-tab-3').addEventListener('click', () => {
    reloadHere();
    $('audit-list').textContent = '';
    render();
    renderRules();
  });
  $('reload-tab-2').addEventListener('click', () => {
    if (tab) chrome.tabs.reload(tab.id, { bypassCache: true });
    window.close();
  });

  $('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
  $('persona-os').addEventListener('change', (e) => save({ persona: { os: e.target.value } }));
  $('persona-tier').addEventListener('change', (e) => save({ persona: { tier: e.target.value } }));
  $('rotate').addEventListener('change', (e) => save({ seed: { rotate: e.target.value } }));
  for (const b of $('engine').querySelectorAll('button')) {
    b.addEventListener('click', () => {
      const alibi = b.dataset.v === 'alibi';
      if (alibi === (state.settings.deferToBrave === false)) return;
      save({ deferToBrave: !alibi });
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
  $('geo-source').addEventListener('change', (e) => {
    const v = e.target.value;
    save({ vpn: { provider: v === 'offline+' ? 'offline' : v, onlineFallback: v === 'offline+' } });
  });
  $('manual-country').addEventListener('change', (e) => save({ vpn: { manualCountry: e.target.value } }));
  $('zone-choice').addEventListener('change', (e) => {
    if (state.geo && state.geo.countryCode) save({ vpn: { zoneChoice: { [state.geo.countryCode]: e.target.value } } });
  });
  $('canvas-mode').addEventListener('change', (e) => save({ canvasMode: e.target.value }));
  $('webrtc-js').addEventListener('change', (e) => save({ webrtc: { jsMode: e.target.value } }));
  $('webrtc-policy').addEventListener('change', (e) => save({ webrtc: { policy: e.target.value } }));
  for (const [id, key, help] of [['manual-tz', 'timezone', 'A timezone looks like Europe/Berlin'], ['manual-lang', 'languages', 'Languages look like de-DE, de']]) {
    $(id).addEventListener('input', () => $(id).setCustomValidity(''));
    $(id).addEventListener('change', async () => {
      if (await save({ persona: { [key]: $(id).value.trim() } })) return;
      $(id).setCustomValidity(help);
      $(id).reportValidity();
    });
  }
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
    nowDue();
    await refresh();
  });
  $('reload-tab').addEventListener('click', () => {
    if (tab) chrome.tabs.reload(tab.id, { bypassCache: true });
    window.close();
  });
  $('confirm-vpn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try { await send('confirmVpn'); await refresh(); } catch (err) { $('persona-label').textContent = err.message; }
    btn.disabled = false;
  });
  $('forget-vpns').addEventListener('click', async () => { await send('forgetVpns'); await refresh(); });
  for (const id of ['private-fix', 'private-fix-2']) $(id).addEventListener('click', () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }));
  $('open-details').addEventListener('click', async (e) => {
    const fix = e.currentTarget.dataset.fix;
    if (fix === 'allow') {
      await send('allowWithoutVpn');
      await refresh();
      return;
    }
    if (fix === 'reload') {
      chrome.tabs.reload(tab.id, { bypassCache: true });
      window.close();
      return;
    }
    const url = fix === 'shields' ? SHIELDS_URL : `chrome://extensions/?id=${chrome.runtime.id}`;
    chrome.tabs.create({ url });
  });
  $('save-home').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.textContent = '…';
    try {
      await send('saveHome');
      await refresh();
      flash(btn, 'Saved ✓');
    } catch (err) {
      btn.textContent = 'Save';
      $('home-info').textContent = err.message;
    }
  });
  $('home-match').addEventListener('change', (e) => save({ connection: { homeMatch: e.target.value } }));
  for (const b of $('off-mode').querySelectorAll('button')) {
    b.addEventListener('click', () => { if (offMode(state.settings) !== b.dataset.v) save({ connection: OFF_MODES[b.dataset.v] }); });
  }
  $('warn-off').addEventListener('change', (e) => save({ connection: { onDrop: e.target.checked ? 'alert' : 'browse' } }));
  $('guard').addEventListener('change', (e) => save({ connection: OFF_MODES[e.target.checked ? 'block' : 'browse'] }));
  $('choose-vpn').addEventListener('click', () => openPrefs('vpn'));
  $('on-exit').addEventListener('change', (e) => save({ connection: { onExitChange: e.target.value } }));
}

/** Ask the tab whether Alibi runs in it. A busy page answers later, so ask again for a while. */
async function askTab() {
  if (!tab || !(tabHost() || emptyWindow())) return;
  for (let i = 0; i < (tabHost() ? 10 : 1) && !covered; i++) {
    if (i) await new Promise((r) => { setTimeout(r, 1500); });
    covered = await tabProtection(tab.id).catch(() => null);
    render();
  }
}

/** The tab was loaded again, from here, by the background or by a slow site that is there now: what was wrong with the page before may be over. */
function lookAgain(tabId, change) {
  if (!tab || tabId !== tab.id || change.status !== 'complete') return;
  if (!covered || !covered.page) {
    covered = null;
    askTab();
  }
  askStale();
  send('tabDue', { tabId }).then((v) => { // a setting can have changed while it loaded
    if (reloadDue === (v === true)) return;
    reloadDue = v === true;
    render();
    if ($('rule-list').children.length) renderRules();
  }).catch(() => {});
}

/** Was the tab opened before the last VPN change? */
function askStale() {
  if (tab && tabHost()) send('tabStale', { tabId: tab.id }).then((v) => { if (staleTab !== (v === true)) { staleTab = v === true; render(); } }).catch(() => {});
  const before = reloads;
  if (tab && tabHost() && !reloadDue) send('tabDue', { tabId: tab.id }).then((v) => { if (v === true && reloads === before) { reloadDue = true; render(); } }).catch(() => {});
}

/**
 * Follow the background while the popup is open. It writes its status in steps, so what was read when
 * the popup opened may have been half done; and the VPN can come or go while somebody looks.
 * Settings are left alone: the popup changes those itself and shows them before they are saved.
 */
function follow() {
  chrome.tabs.onUpdated.addListener(lookAgain);
  chrome.storage.session.onChanged.addListener((changes) => { if (changes.tabGen || changes.gen) askStale(); }); // brought along, or left behind
  chrome.storage.local.onChanged.addListener((changes) => {
    const news = ['status', 'geo', 'persona', 'real'].filter((k) => changes[k]);
    if (!news.length) return;
    const now = Object.fromEntries(news.map((k) => [k, changes[k].newValue]));
    for (const since of heard) Object.assign(since, now);
    if (!state) return;
    state = { ...state, ...now };
    render();
    if (changes.status && $('rule-list').children.length) renderRules(); // it says whether a reload helps right now
    if (changes.status) askStale();
  });
}

(async () => {
  bind();
  follow();
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const shown = await renderFromStorage();
  privateAllowed = await chrome.extension.isAllowedIncognitoAccess();
  if (!shown) await refresh();
  else render();
  // Background: let the worker re-check injection mode (e.g. "Allow User Scripts" just toggled).
  send('sync').then((r) => (r && r.rebuilt ? refresh() : null)).catch(() => {});
  // Exit older than a few seconds (e.g. the VPN app switched servers): look again quietly.
  if (exitCheckDue(state && state.settings, state && state.geo, Date.now())) {
    $('refresh-geo').classList.add('spin');
    send('refreshGeoIfDue')
      .then((r) => (r && r.checked ? refresh() : null))
      .catch(() => {})
      .finally(() => $('refresh-geo').classList.remove('spin'));
  }
  askTab();
  askStale();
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
