/**
 * Coherent Persona engine.
 *
 * Rules (see RESEARCH.md §3):
 *  - Browser brand + full version are always REAL (feature detection exposes version lies).
 *  - OS family defaults to the REAL OS; cross-OS is allowed but flagged risky.
 *  - GPU is swapped only within the REAL vendor, using the OS-correct ANGLE backend string.
 *  - Every random choice comes from a PRNG seeded by (masterSeed, personaSalt), so the
 *    persona is stable until the user regenerates the seed.
 */

import { OS_DEFS, GPUS, GPU_SPEED, COUNTRY_LOCALE } from './devices-data.js';
import { sameTz } from './tzname.js';

// ---------- deterministic PRNG ----------
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function prng(seedStr) {
  let a = hashString(seedStr) || 0x9e3779b9;
  return function mulberry32() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length) % arr.length];

/** Weighted pick: arr of [value, weight]. */
function wpick(rnd, arr) {
  const total = arr.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [v, w] of arr) {
    if ((r -= w) <= 0) return v;
  }
  return arr[arr.length - 1][0];
}

export function randomHex(bytes = 16) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}


// ---------- GPU tables (vendor -> OS -> entries) ----------
// Each entry carries its GPU architecture. A persona only ever swaps the real GPU for another
// model of the SAME vendor and architecture: WebGL limits/extensions and WebGPU adapter info
// (vendor + architecture) then still match what the page claims. nearCards() sees to the speed.
const winD3D = (vendor, name, id, arch) => ({
  v: `Google Inc. (${vendor})`,
  r: `ANGLE (${vendor}, ${name} (0x0000${id}) Direct3D11 vs_5_0 ps_5_0, D3D11)`,
  id,
  arch,
});
const plainCard = (v, r, arch) => ({ v, r, arch });

const GPU_TABLE = Object.fromEntries(Object.entries(GPUS).map(([vendor, systems]) => [vendor,
  Object.fromEntries(Object.entries(systems).map(([os, rows]) => [os, rows.map((row) => (row.length === 4 ? winD3D(...row) : plainCard(...row)))]))]));

const ID_ARCH = {};
for (const vendor of Object.values(GPU_TABLE)) {
  for (const list of Object.values(vendor)) for (const e of list) if (e.id) ID_ARCH[e.id.toUpperCase()] = e.arch;
}

/** Best-effort GPU architecture of a real renderer string (null = unknown: don't swap). */
export function gpuArchOf(gpu) {
  if (!gpu || !gpu.renderer) return null;
  const r = gpu.renderer;
  const id = /\(0x0000([0-9a-f]{4})\)/i.exec(r);
  if (id && ID_ARCH[id[1].toUpperCase()]) return ID_ARCH[id[1].toUpperCase()];
  const s = r.toLowerCase();
  if (/rtx 30\d\d/.test(s)) return 'ampere';
  if (/rtx 40\d\d/.test(s)) return 'lovelace';
  if (/rtx 20\d\d|gtx 16\d\d/.test(s)) return 'turing';
  if (/rx 6\d\d\d|navi2\d|rembrandt|raphael/.test(s)) return 'rdna-2';
  if (/rx 7\d\d\d|7[68]0m|navi3\d|phoenix/.test(s)) return 'rdna-3';
  if (/rx 5[789]0|polaris/.test(s)) return 'gcn-4';
  if (/vega|renoir|raven|picasso|cezanne|lucienne/.test(s)) return 'gcn-5';
  if (/(?:hd|uhd) graphics 6\d\d|kbl|cfl/.test(s)) return 'gen-9';
  if (/iris\(r\) xe|uhd graphics 7\d\d|tgl|adl|xe graphics/.test(s)) return 'xe-lp';
  const m = /apple m(\d)/.exec(s);
  if (m) return `apple-${+m[1] + 6}`;
  return null;
}

const SPEED_NAMES = Object.keys(GPU_SPEED).sort((a, b) => b.length - a.length); // "rtx 3060 ti" before "rtx 3060"
/** Roughly how fast the card in a renderer text is, null if unknown. */
export function gpuSpeedOf(renderer) {
  const s = String(renderer).toLowerCase();
  const name = SPEED_NAMES.find((n) => (/^[0-9a-f]{4}$/.test(n) ? s.includes(`(0x0000${n})`) : s.includes(n)));
  if (!name) return null;
  return GPU_SPEED[name] * (/laptop|max-q|mobile/.test(s) ? 0.75 : 1);
}

/**
 * The cards of a pool that draw about as fast as the real one: a page can time that. At least the nearest, never none,
 * because then sites would see the real card. A second one unless it's more than twice as far, so that a new identity
 * can have another card. Of an unknown card all stay.
 */
export function nearCards(pool, real) {
  const speed = real && gpuSpeedOf(real.renderer);
  if (!speed || pool.length < 2) return pool;
  const far = (e) => Math.abs(Math.log((gpuSpeedOf(e.r) || speed * 100) / speed));
  const near = pool.filter((e) => far(e) <= Math.log(1.36));
  if (near.length > 1) return near;
  return [...pool].sort((a, b) => far(a) - far(b)).slice(0, 2).filter((e, i) => !i || far(e) <= Math.log(2.2));
}

/** Classify a real WebGL renderer/vendor string into a vendor bucket. */
function gpuVendorOf(gpu) {
  if (!gpu || !gpu.renderer) return null;
  const s = `${gpu.vendor} ${gpu.renderer}`.toLowerCase();
  if (s.includes('nvidia') || s.includes('geforce')) return 'nvidia';
  if (s.includes('apple')) return 'apple';
  if (s.includes('amd') || s.includes('radeon') || s.includes('ati ')) return 'amd';
  if (s.includes('intel')) return 'intel';
  return null;
}

export function osFromPlatform(p) {
  const s = String(p || '').toLowerCase();
  if (s.includes('win')) return 'windows';
  if (s.includes('mac')) return 'macos';
  if (s.includes('linux') || s.includes('cros') || s.includes('chrome os')) return 'linux';
  return 'windows';
}


export function localeForCountry(cc) {
  return COUNTRY_LOCALE[String(cc || '').toUpperCase()] || null;
}

/** Build a navigator.languages list the way Chrome does for a primary locale. */
function languagesFor(primary) {
  const base = primary.split('-')[0];
  const out = [primary];
  if (base !== primary) out.push(base);
  if (base !== 'en') out.push('en-US', 'en');
  return [...new Set(out)];
}

/** Chrome's Accept-Language q-value format. */
export function acceptLanguageFor(langs) {
  return langs
    .map((l, i) => (i === 0 ? l : `${l};q=${Math.max(0.1, 1 - i * 0.1).toFixed(1)}`))
    .join(',');
}

/** Written the way browsers do, each once. */
const canonical = (list) => {
  try {
    return Intl.getCanonicalLocales(list);
  } catch {
    return list;
  }
};
const MAC_CORES = { M1: [8], 'M1 Pro': [8, 10], M2: [8], 'M2 Pro': [10, 12], M3: [8], 'M3 Pro': [11, 12] };

// ---------- persona builder ----------
/**
 * @param {object} p
 * @param {object} p.settings  user settings (see background DEFAULT_SETTINGS)
 * @param {object} p.real      real browser facts {os, ua, uaData, gpu, screen, languages, timezone, hardwareConcurrency, deviceMemory}
 * @param {object|null} p.geo  VPN exit info {ip, countryCode, timezone, lat, lon}
 */
export function buildPersona({ settings, real, geo }) {
  const rnd = prng(`${settings.masterSeed}|persona|${settings.persona.salt || ''}`);
  const realOs = real.os || 'windows';
  const os = settings.persona.os === 'auto' ? realOs : settings.persona.os;
  const crossOs = os !== realOs;
  const def = OS_DEFS[os];

  // --- Navigator / UA ---
  let userAgent = null;
  let platform = null;
  let uaData = null;
  if (crossOs && real.ua) {
    // Replace only the OS token; keep the real browser tokens (Chrome/Edg/OPR + version).
    userAgent = real.ua.replace(/\([^)]*\)/, `(${def.uaToken})`);
    platform = def.platform;
    uaData = {
      platform: def.uaDataPlatform,
      platformVersion: wpick(rnd, def.platformVersions),
      architecture: def.architecture,
      bitness: def.bitness,
      model: '',
      wow64: false,
      formFactors: ['Desktop'],
    };
  }

  const tier = settings.persona.tier; // 'auto' | 'low' | 'mid' | 'high'
  // Cores: never MORE than the real CPU (a page can benchmark it; fewer is undetectable),
  // never less than half of it, and only counts real CPUs ship with.
  // 10/14/20/28 threads are Intel hybrid layouts; AMD and most others ship 4/6/8/12/16/24/32.
  const COMMON_CORES = gpuVendorOf(real.gpu) === 'intel'
    ? [2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 32]
    : [2, 4, 6, 8, 12, 16, 24, 32];
  const realCores = !crossOs && real.hardwareConcurrency > 0 ? real.hardwareConcurrency : 0;
  let cores;
  if (realCores) {
    let opts = COMMON_CORES.filter((c) => c <= realCores && c >= Math.max(2, realCores / 2));
    if (!opts.length) opts = [realCores];
    if (tier === 'low') opts = [opts[0]];
    if (tier === 'high') opts = [opts[opts.length - 1]];
    // weight towards the top: most machines report their full thread count
    cores = wpick(rnd, opts.map((c, i) => [c, i + 1]));
  } else {
    cores = wpick(rnd, def.cores);
    if (tier === 'low') cores = Math.min(cores, os === 'macos' ? 8 : 4);
    if (tier === 'high') cores = Math.max(cores, os === 'macos' ? 12 : 16);
  }
  // Memory (a power of two): the real value or one step below, never above. Older Chrome caps
  // the API at 8; newer builds (Brave 158 reports 16) go higher.
  const realMem = !crossOs && real.deviceMemory > 0 ? real.deviceMemory : 0;
  let memory;
  if (realMem) {
    memory = realMem >= 8 ? wpick(rnd, [[realMem, 65], [realMem / 2, 35]]) : realMem;
    if (tier === 'low') memory = Math.max(4, Math.min(memory, realMem / 2));
  } else {
    memory = wpick(rnd, def.memory);
    if (tier === 'low' && os !== 'macos') memory = 4;
    memory = Math.min(memory, 8);
  }
  if (os === 'macos' && (!realMem || realMem >= 8)) memory = Math.max(memory, 8); // no Mac with an Apple chip has less
  if (cores >= 12 && (!realMem || realMem >= 8)) memory = Math.max(memory, 8); // nobody sells that many threads with 4 GB

  // --- GPU: same vendor AND architecture as the real GPU ---
  // Then WebGL limits/extensions and WebGPU adapter info agree with the claimed model, and the
  // rendering speed about does (nearCards). If the real architecture is unknown, keep the real GPU: an honest common
  // model beats a swap a tracker can cross-check.
  let gpu = null;
  const realVendor = gpuVendorOf(real.gpu);
  if (settings.modules.webgl) {
    let vendor = realVendor;
    if (crossOs) vendor = os === 'macos' ? 'apple' : realVendor === 'apple' ? 'intel' : realVendor;
    if (os === 'macos') vendor = 'apple';
    const table = (vendor && GPU_TABLE[vendor] && GPU_TABLE[vendor][os]) || [];
    const realArch = gpuArchOf(real.gpu);
    let pool;
    if (crossOs) pool = table; // backends differ anyway; cross-OS is flagged as risky in the UI
    else pool = realArch ? table.filter((e) => e.arch === realArch) : [];
    pool = pool.filter((e) => !real.gpu || e.r !== real.gpu.renderer);
    // A chip only comes with some numbers of cores. On a Mac itself: only those that aren't more than it has.
    const chipCores = (e) => {
      const chip = /Apple (M\d(?: Pro)?),/.exec(e.r);
      return chip ? MAC_CORES[chip[1]].filter((c) => !realCores || c <= realCores) : null;
    };
    pool = pool.filter((e) => (chipCores(e) || [1]).length);
    if (!crossOs) pool = nearCards(pool, real.gpu);
    if (pool.length) {
      const e = pick(rnd, pool);
      gpu = { vendor: e.v, renderer: e.r };
      const sold = chipCores(e);
      if (sold) cores = sold.reduce((a, b) => (Math.abs(b - cores) < Math.abs(a - cores) ? b : a)); // the nearest one
    }
  }
  if (!gpu && realCores && realVendor === 'apple') { // no relative of it that fits: the real chip, with the cores it has
    cores = realCores;
    if (settings.modules.webgl) gpu = { ...real.gpu, real: true };
  }

  // --- Screen ---
  let screen = null;
  const rs = real.screen;
  if (settings.modules.screen && !crossOs && rs && rs.width >= 800 && rs.height >= 600) {
    // Same OS: report the REAL monitor resolution. It is common, matches CSS @media
    // device-width (which we can't patch), and replaces odd window-sized values that
    // some browsers (e.g. Brave farbling) expose as screen.width/height.
    const bar = os === 'windows' ? 48 : os === 'macos' ? 25 : 0;
    screen = {
      width: rs.width,
      height: rs.height,
      availWidth: rs.availWidth || rs.width,
      availHeight: rs.availHeight || rs.height - bar,
      availLeft: 0,
      availTop: os === 'macos' ? rs.height - (rs.availHeight || rs.height - bar) : 0,
      colorDepth: 24,
      dpr: rs.dpr || 1,
      real: true, // the real monitor: any real window fits, skip the size gate
    };
  } else if (settings.modules.screen) {
    const candidates = def.screens.filter(([[w, h]]) => {
      if (!real.screen) return true;
      // Persona screen must be able to contain the real browser window.
      return w >= (real.screen.outerWidth || 0) && h >= (real.screen.outerHeight || 0);
    });
    const [w, h, dpr, bar] = wpick(rnd, candidates.length ? candidates : def.screens);
    screen = {
      width: w,
      height: h,
      availWidth: w,
      availHeight: h - bar,
      availLeft: 0,
      availTop: os === 'macos' ? bar : 0,
      colorDepth: os === 'macos' && dpr === 2 ? 30 : 24,
      dpr,
    };
  }

  // --- Locale / languages ---
  let languages = null;
  if (settings.vpn.type !== 'none' && settings.vpn.syncLanguage && geo && geo.countryCode) {
    const loc = localeForCountry(geo.countryCode);
    if (loc) languages = languagesFor(loc);
  } else if (settings.persona.languages && settings.persona.languages.trim()) {
    languages = canonical(settings.persona.languages.split(',').map((s) => s.trim()).filter(Boolean));
  }
  if (languages && real.languages && languages.join() === real.languages.join()) languages = null;

  // --- Timezone ---
  let timezone = null;
  if (settings.vpn.type !== 'none' && settings.vpn.syncTimezone && geo && geo.timezone) {
    timezone = geo.timezone;
  } else if (settings.persona.timezone && settings.persona.timezone.trim()) {
    timezone = settings.persona.timezone.trim();
  }
  if (timezone && sameTz(timezone, real.timezone)) timezone = null; // no patch = no lie (either name)

  return {
    os,
    crossOs,
    label: `${def.label} · ${cores} cores · ${memory} GB${gpu ? ' · ' + shortGpu(gpu.renderer) : ''}`,
    nav: {
      userAgent,
      appVersion: userAgent ? userAgent.replace(/^Mozilla\//, '') : null,
      platform,
      uaData,
      hardwareConcurrency: cores,
      deviceMemory: memory,
      languages,
      maxTouchPoints: crossOs ? 0 : null,
    },
    gpu,
    screen,
    timezone,
    locale: languages ? languages[0] : null,
  };
}

/** Does Alibi tell pages anything a worker it can't reach would contradict? */
export function fakesDevice(persona) {
  if (!persona) return false;
  if (persona.timezone || persona.locale) return true;
  if (persona.braveDeferral) return false; // Brave changes the hardware in every kind of worker
  const nav = persona.nav || {};
  return !!(persona.gpu || nav.hardwareConcurrency || nav.deviceMemory || nav.userAgent);
}

export function shortGpu(renderer) {
  // Names may contain "(TM)"/"(R)", so stop only at the device id, the backend or the driver part.
  const m = /ANGLE \([^,]+, (?:ANGLE Metal Renderer: )?(.+?)(?: \(0x[0-9a-f]+\)| Direct3D|\/PCIe|, OpenGL|, Unspecified| \(radeonsi|, |\)$)/i
    .exec(renderer || '');
  return m ? m[1].trim() : renderer || '';
}
