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

// ---------- OS definitions ----------
const OS_DEFS = {
  windows: {
    label: 'Windows',
    uaToken: 'Windows NT 10.0; Win64; x64',
    platform: 'Win32',
    uaDataPlatform: 'Windows',
    // Win10 reports "10.0.0"; Win11 reports >= "13.0.0" (24H2 = "15.0.0", 25H2 = "19.0.0")
    platformVersions: [['10.0.0', 3], ['15.0.0', 4], ['19.0.0', 3]],
    architecture: 'x86',
    bitness: '64',
    screens: [
      // [w, h, dpr, taskbar]
      [[1920, 1080, 1, 48], 40],
      [[1920, 1080, 1.25, 48], 8],
      [[2560, 1440, 1, 48], 14],
      [[1366, 768, 1, 40], 8],
      [[1536, 864, 1.25, 48], 12],
      [[1600, 900, 1, 40], 5],
      [[2560, 1600, 1.5, 48], 3],
      [[3840, 2160, 1.5, 48], 4],
      [[1280, 720, 1.5, 48], 3],
    ],
    cores: [[4, 15], [6, 18], [8, 25], [12, 18], [16, 14], [20, 5], [24, 5]],
    memory: [[4, 10], [8, 90]],
  },
  macos: {
    label: 'macOS',
    uaToken: 'Macintosh; Intel Mac OS X 10_15_7', // frozen by Chrome
    platform: 'MacIntel',
    uaDataPlatform: 'macOS',
    platformVersions: [['14.7.1', 3], ['15.5.0', 5], ['15.7.2', 4], ['26.1.0', 4]],
    architecture: 'arm',
    bitness: '64',
    screens: [
      // macOS menu bar ~25-38px; dock usually auto-hidden or on side in these presets
      [[1440, 900, 2, 25], 15],
      [[1512, 982, 2, 38], 20],
      [[1728, 1117, 2, 38], 12],
      [[1470, 956, 2, 37], 15],
      [[1680, 1050, 2, 25], 6],
      [[2560, 1440, 1, 25], 8],
      [[1920, 1080, 1, 25], 6],
    ],
    cores: [[8, 55], [10, 20], [11, 8], [12, 12], [14, 5]],
    memory: [[8, 100]],
  },
  linux: {
    label: 'Linux',
    uaToken: 'X11; Linux x86_64',
    platform: 'Linux x86_64',
    uaDataPlatform: 'Linux',
    platformVersions: [['6.8.0', 4], ['6.11.0', 3], ['6.14.0', 3]],
    architecture: 'x86',
    bitness: '64',
    screens: [
      [[1920, 1080, 1, 0], 50],
      [[2560, 1440, 1, 0], 20],
      [[1366, 768, 1, 0], 10],
      [[3840, 2160, 2, 0], 5],
      [[1920, 1200, 1, 0], 15],
    ],
    cores: [[4, 15], [8, 35], [12, 20], [16, 20], [32, 10]],
    memory: [[4, 10], [8, 90]],
  },
};

// ---------- GPU tables (vendor -> OS -> entries) ----------
// Each entry carries its GPU architecture. A persona only ever swaps the real GPU for another
// model of the SAME vendor and architecture: WebGL limits/extensions, WebGPU adapter info
// (vendor + architecture) and rendering speed then all still match what the page claims.
const winD3D = (vendor, name, id, arch) => ({
  v: `Google Inc. (${vendor})`,
  r: `ANGLE (${vendor}, ${name} (0x0000${id}) Direct3D11 vs_5_0 ps_5_0, D3D11)`,
  id,
  arch,
});
const gl = (v, r, arch) => ({ v, r, arch });

const GPU_TABLE = {
  nvidia: {
    windows: [
      winD3D('NVIDIA', 'NVIDIA GeForce RTX 3050', '2507', 'ampere'),
      winD3D('NVIDIA', 'NVIDIA GeForce RTX 3060', '2504', 'ampere'),
      winD3D('NVIDIA', 'NVIDIA GeForce RTX 3060 Ti', '2489', 'ampere'),
      winD3D('NVIDIA', 'NVIDIA GeForce RTX 3070', '2484', 'ampere'),
      winD3D('NVIDIA', 'NVIDIA GeForce RTX 3080', '2206', 'ampere'),
      winD3D('NVIDIA', 'NVIDIA GeForce RTX 4060', '2882', 'lovelace'),
      winD3D('NVIDIA', 'NVIDIA GeForce RTX 4060 Ti', '2803', 'lovelace'),
      winD3D('NVIDIA', 'NVIDIA GeForce RTX 4070', '2786', 'lovelace'),
      winD3D('NVIDIA', 'NVIDIA GeForce RTX 2060', '1F08', 'turing'),
      winD3D('NVIDIA', 'NVIDIA GeForce GTX 1660 SUPER', '21C4', 'turing'),
      winD3D('NVIDIA', 'NVIDIA GeForce GTX 1650', '1F82', 'turing'),
    ],
    linux: [
      gl('Google Inc. (NVIDIA Corporation)', 'ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.5.0)', 'ampere'),
      gl('Google Inc. (NVIDIA Corporation)', 'ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3070/PCIe/SSE2, OpenGL 4.5.0)', 'ampere'),
      gl('Google Inc. (NVIDIA Corporation)', 'ANGLE (NVIDIA Corporation, NVIDIA GeForce GTX 1660 SUPER/PCIe/SSE2, OpenGL 4.5.0)', 'turing'),
      gl('Google Inc. (NVIDIA Corporation)', 'ANGLE (NVIDIA Corporation, NVIDIA GeForce GTX 1650/PCIe/SSE2, OpenGL 4.5.0)', 'turing'),
    ],
  },
  intel: {
    windows: [
      winD3D('Intel', 'Intel(R) UHD Graphics 620', '5917', 'gen-9'),
      winD3D('Intel', 'Intel(R) UHD Graphics 630', '3E92', 'gen-9'),
      winD3D('Intel', 'Intel(R) UHD Graphics 630', '3E9B', 'gen-9'),
      winD3D('Intel', 'Intel(R) HD Graphics 620', '5916', 'gen-9'),
      winD3D('Intel', 'Intel(R) Iris(R) Xe Graphics', '9A49', 'xe-lp'),
      winD3D('Intel', 'Intel(R) Iris(R) Xe Graphics', 'A7A0', 'xe-lp'),
      winD3D('Intel', 'Intel(R) UHD Graphics 770', '4680', 'xe-lp'),
      winD3D('Intel', 'Intel(R) UHD Graphics 730', '4692', 'xe-lp'),
    ],
    linux: [
      gl('Google Inc. (Intel)', 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)', 'gen-9'),
      gl('Google Inc. (Intel)', 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL 4.6)', 'gen-9'),
      gl('Google Inc. (Intel)', 'ANGLE (Intel, Mesa Intel(R) Xe Graphics (TGL GT2), OpenGL 4.6)', 'xe-lp'),
      gl('Google Inc. (Intel)', 'ANGLE (Intel, Mesa Intel(R) Graphics (ADL GT2), OpenGL 4.6)', 'xe-lp'),
    ],
  },
  amd: {
    windows: [
      // Ryzen integrated (Vega / GCN 5)
      winD3D('AMD', 'AMD Radeon(TM) Vega 8 Graphics', '15D8', 'gcn-5'),
      winD3D('AMD', 'AMD Radeon(TM) Graphics', '1636', 'gcn-5'),
      winD3D('AMD', 'AMD Radeon(TM) Graphics', '1638', 'gcn-5'),
      winD3D('AMD', 'AMD Radeon(TM) Graphics', '164C', 'gcn-5'),
      winD3D('AMD', 'AMD Radeon(TM) Graphics', '15E7', 'gcn-5'),
      // Ryzen integrated (RDNA 2 / 3)
      winD3D('AMD', 'AMD Radeon(TM) Graphics', '1681', 'rdna-2'),
      winD3D('AMD', 'AMD Radeon(TM) Graphics', '164E', 'rdna-2'),
      winD3D('AMD', 'AMD Radeon 780M Graphics', '15BF', 'rdna-3'),
      winD3D('AMD', 'AMD Radeon 760M Graphics', '15BF', 'rdna-3'),
      // Discrete
      winD3D('AMD', 'AMD Radeon RX 580 2048SP', '6FDF', 'gcn-4'),
      winD3D('AMD', 'Radeon RX 580 Series', '67DF', 'gcn-4'),
      winD3D('AMD', 'AMD Radeon RX 6600', '73FF', 'rdna-2'),
      winD3D('AMD', 'AMD Radeon RX 6650 XT', '73EF', 'rdna-2'),
      winD3D('AMD', 'AMD Radeon RX 6700 XT', '73DF', 'rdna-2'),
      winD3D('AMD', 'AMD Radeon RX 6800 XT', '73BF', 'rdna-2'),
      winD3D('AMD', 'AMD Radeon RX 7600', '7480', 'rdna-3'),
      winD3D('AMD', 'AMD Radeon RX 7800 XT', '747E', 'rdna-3'),
      winD3D('AMD', 'AMD Radeon RX 7900 XTX', '744C', 'rdna-3'),
    ],
    linux: [
      gl('Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 6600 (radeonsi, navi23, LLVM 17.0.6, DRM 3.57, 6.8.0), OpenGL 4.6)', 'rdna-2'),
      gl('Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 6700 XT (radeonsi, navi22, LLVM 17.0.6, DRM 3.57, 6.8.0), OpenGL 4.6)', 'rdna-2'),
      gl('Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon Graphics (radeonsi, renoir, LLVM 17.0.6, DRM 3.57, 6.8.0), OpenGL 4.6)', 'gcn-5'),
      gl('Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon Graphics (radeonsi, raven, LLVM 17.0.6, DRM 3.57, 6.8.0), OpenGL 4.6)', 'gcn-5'),
    ],
  },
  apple: {
    macos: [
      gl('Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)', 'apple-7'),
      gl('Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)', 'apple-7'),
      gl('Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'apple-8'),
      gl('Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)', 'apple-8'),
      gl('Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)', 'apple-9'),
      gl('Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)', 'apple-9'),
    ],
  },
};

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

// ---------- Country -> primary locale (for "match language to VPN") ----------
const COUNTRY_LOCALE = {
  US: 'en-US', GB: 'en-GB', CA: 'en-CA', AU: 'en-AU', NZ: 'en-NZ', IE: 'en-IE', IN: 'en-IN', SG: 'en-SG', ZA: 'en-ZA',
  DE: 'de-DE', AT: 'de-AT', CH: 'de-CH', FR: 'fr-FR', BE: 'fr-BE', LU: 'fr-LU', NL: 'nl-NL', ES: 'es-ES', MX: 'es-MX',
  AR: 'es-AR', CO: 'es-CO', CL: 'es-CL', PE: 'es-PE', IT: 'it-IT', PT: 'pt-PT', BR: 'pt-BR', PL: 'pl-PL', CZ: 'cs-CZ',
  SK: 'sk-SK', HU: 'hu-HU', RO: 'ro-RO', BG: 'bg-BG', GR: 'el-GR', TR: 'tr-TR', SE: 'sv-SE', NO: 'nb-NO', DK: 'da-DK',
  FI: 'fi-FI', EE: 'et-EE', LV: 'lv-LV', LT: 'lt-LT', UA: 'uk-UA', RU: 'ru-RU', RS: 'sr-RS', HR: 'hr-HR', SI: 'sl-SI',
  IL: 'he-IL', AE: 'ar-AE', SA: 'ar-SA', EG: 'ar-EG', JP: 'ja-JP', KR: 'ko-KR', CN: 'zh-CN', TW: 'zh-TW', HK: 'zh-HK',
  TH: 'th-TH', VN: 'vi-VN', ID: 'id-ID', MY: 'ms-MY', PH: 'en-PH', IS: 'is-IS',
  // Europe and around
  AL: 'sq-AL', AD: 'ca-AD', AM: 'hy-AM', AZ: 'az-AZ', BA: 'bs-BA', BY: 'ru-BY', CY: 'el-CY', FO: 'fo-FO', GE: 'ka-GE',
  GI: 'en-GI', IM: 'en-IM', JE: 'en-JE', GG: 'en-GG', LI: 'de-LI', MC: 'fr-MC', MD: 'ro-MD', ME: 'sr-Latn-ME',
  MK: 'mk-MK', MT: 'en-MT', SM: 'it-SM', XK: 'sq-XK', KZ: 'ru-KZ', UZ: 'uz-UZ', KG: 'ru-KG', TJ: 'ru-TJ',
  TM: 'ru-TM', MN: 'mn-MN',
  // Americas
  UY: 'es-UY', VE: 'es-VE', EC: 'es-EC', BO: 'es-BO', PY: 'es-PY', CR: 'es-CR', PA: 'es-PA', GT: 'es-GT',
  DO: 'es-DO', PR: 'es-PR', SV: 'es-SV', HN: 'es-HN', NI: 'es-NI', CU: 'es-CU', JM: 'en-JM', TT: 'en-TT',
  BS: 'en-BS', BB: 'en-BB', BZ: 'en-BZ', GY: 'en-GY', BM: 'en-BM', KY: 'en-KY',
  // Middle East and Africa
  JO: 'ar-JO', LB: 'ar-LB', QA: 'ar-QA', KW: 'ar-KW', BH: 'ar-BH', OM: 'ar-OM', IQ: 'ar-IQ', MA: 'ar-MA',
  DZ: 'ar-DZ', TN: 'ar-TN', LY: 'ar-LY', IR: 'fa-IR', NG: 'en-NG', KE: 'en-KE', GH: 'en-GH', UG: 'en-UG',
  TZ: 'sw-TZ', ZW: 'en-ZW', ZM: 'en-ZM', MU: 'en-MU', ET: 'am-ET', SN: 'fr-SN', CI: 'fr-CI', CM: 'fr-CM',
  AO: 'pt-AO', MZ: 'pt-MZ', NA: 'en-NA', BW: 'en-BW', RW: 'rw-RW',
  // Asia and Pacific
  PK: 'en-PK', BD: 'bn-BD', LK: 'si-LK', NP: 'ne-NP', KH: 'km-KH', MM: 'my-MM', LA: 'lo-LA', MO: 'zh-MO',
  BN: 'ms-BN', FJ: 'en-FJ', PG: 'en-PG',
};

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

  // --- GPU: same vendor AND architecture as the real GPU ---
  // Then WebGL limits/extensions, WebGPU adapter info and real rendering speed all agree with
  // the claimed model. If the real architecture is unknown, keep the real GPU: an honest common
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
    if (pool.length) {
      const e = pick(rnd, pool);
      gpu = { vendor: e.v, renderer: e.r };
    }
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
    languages = settings.persona.languages.split(',').map((s) => s.trim()).filter(Boolean);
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
