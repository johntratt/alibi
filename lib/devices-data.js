/**
 * What the made-up devices are chosen from. Data only: how one is chosen is in personas.js, and
 * test/unit/personas.test.js checks the form of every line. New models and versions go here.
 */

/** Systems: names as the browser reports them, then [value, weight] by how common each is. */
export const OS_DEFS = {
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

/**
 * Graphics cards by vendor and system. Windows: [vendor, name, PCI id, architecture]. Others: [vendor
 * text, renderer text, architecture].
 */
export const GPUS = {
  nvidia: {
    windows: [
      ['NVIDIA', 'NVIDIA GeForce RTX 3050', '2507', 'ampere'],
      ['NVIDIA', 'NVIDIA GeForce RTX 3060', '2504', 'ampere'],
      ['NVIDIA', 'NVIDIA GeForce RTX 3060 Ti', '2489', 'ampere'],
      ['NVIDIA', 'NVIDIA GeForce RTX 3070', '2484', 'ampere'],
      ['NVIDIA', 'NVIDIA GeForce RTX 3070 Ti', '2482', 'ampere'],
      ['NVIDIA', 'NVIDIA GeForce RTX 3080', '2206', 'ampere'],
      ['NVIDIA', 'NVIDIA GeForce RTX 4060', '2882', 'lovelace'],
      ['NVIDIA', 'NVIDIA GeForce RTX 4060 Ti', '2803', 'lovelace'],
      ['NVIDIA', 'NVIDIA GeForce RTX 4070', '2786', 'lovelace'],
      ['NVIDIA', 'NVIDIA GeForce RTX 4070 SUPER', '2783', 'lovelace'],
      ['NVIDIA', 'NVIDIA GeForce RTX 4070 Ti', '2782', 'lovelace'],
      ['NVIDIA', 'NVIDIA GeForce RTX 4080', '2704', 'lovelace'],
      ['NVIDIA', 'NVIDIA GeForce RTX 2060', '1F08', 'turing'],
      ['NVIDIA', 'NVIDIA GeForce RTX 2060 SUPER', '1F06', 'turing'],
      ['NVIDIA', 'NVIDIA GeForce RTX 2070', '1F02', 'turing'],
      ['NVIDIA', 'NVIDIA GeForce GTX 1660 SUPER', '21C4', 'turing'],
      ['NVIDIA', 'NVIDIA GeForce GTX 1660 Ti', '2182', 'turing'],
      ['NVIDIA', 'NVIDIA GeForce GTX 1660', '2184', 'turing'],
      ['NVIDIA', 'NVIDIA GeForce GTX 1650 SUPER', '2187', 'turing'],
      ['NVIDIA', 'NVIDIA GeForce GTX 1650', '1F82', 'turing'],
    ],
    linux: [
      ['Google Inc. (NVIDIA Corporation)', 'ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.5.0)', 'ampere'],
      ['Google Inc. (NVIDIA Corporation)', 'ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3070/PCIe/SSE2, OpenGL 4.5.0)', 'ampere'],
      ['Google Inc. (NVIDIA Corporation)', 'ANGLE (NVIDIA Corporation, NVIDIA GeForce GTX 1660 SUPER/PCIe/SSE2, OpenGL 4.5.0)', 'turing'],
      ['Google Inc. (NVIDIA Corporation)', 'ANGLE (NVIDIA Corporation, NVIDIA GeForce GTX 1650/PCIe/SSE2, OpenGL 4.5.0)', 'turing'],
    ],
  },
  intel: {
    windows: [
      ['Intel', 'Intel(R) UHD Graphics 620', '5917', 'gen-9'],
      ['Intel', 'Intel(R) UHD Graphics 630', '3E92', 'gen-9'],
      ['Intel', 'Intel(R) UHD Graphics 630', '3E9B', 'gen-9'],
      ['Intel', 'Intel(R) HD Graphics 620', '5916', 'gen-9'],
      ['Intel', 'Intel(R) Iris(R) Xe Graphics', '9A49', 'xe-lp'],
      ['Intel', 'Intel(R) Iris(R) Xe Graphics', 'A7A0', 'xe-lp'],
      ['Intel', 'Intel(R) Iris(R) Xe Graphics', '46A6', 'xe-lp'],
      ['Intel', 'Intel(R) UHD Graphics 770', '4680', 'xe-lp'],
      ['Intel', 'Intel(R) UHD Graphics 770', 'A780', 'xe-lp'],
      ['Intel', 'Intel(R) UHD Graphics 730', '4692', 'xe-lp'],
    ],
    linux: [
      ['Google Inc. (Intel)', 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)', 'gen-9'],
      ['Google Inc. (Intel)', 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL 4.6)', 'gen-9'],
      ['Google Inc. (Intel)', 'ANGLE (Intel, Mesa Intel(R) Xe Graphics (TGL GT2), OpenGL 4.6)', 'xe-lp'],
      ['Google Inc. (Intel)', 'ANGLE (Intel, Mesa Intel(R) Graphics (ADL GT2), OpenGL 4.6)', 'xe-lp'],
    ],
  },
  amd: {
    windows: [
      // Ryzen integrated (Vega / GCN 5)
      ['AMD', 'AMD Radeon(TM) Vega 8 Graphics', '15D8', 'gcn-5'],
      ['AMD', 'AMD Radeon(TM) Graphics', '1636', 'gcn-5'],
      ['AMD', 'AMD Radeon(TM) Graphics', '1638', 'gcn-5'],
      ['AMD', 'AMD Radeon(TM) Graphics', '164C', 'gcn-5'],
      ['AMD', 'AMD Radeon(TM) Graphics', '15E7', 'gcn-5'],
      // Ryzen integrated (RDNA 2 / 3)
      ['AMD', 'AMD Radeon(TM) Graphics', '1681', 'rdna-2'],
      ['AMD', 'AMD Radeon(TM) Graphics', '164E', 'rdna-2'],
      ['AMD', 'AMD Radeon(TM) 610M', '164E', 'rdna-2'],
      ['AMD', 'AMD Radeon 780M Graphics', '15BF', 'rdna-3'],
      ['AMD', 'AMD Radeon 760M Graphics', '15BF', 'rdna-3'],
      // Discrete
      ['AMD', 'AMD Radeon RX 580 2048SP', '6FDF', 'gcn-4'],
      ['AMD', 'Radeon RX 580 Series', '67DF', 'gcn-4'],
      ['AMD', 'AMD Radeon RX 6600', '73FF', 'rdna-2'],
      ['AMD', 'AMD Radeon RX 6600 XT', '73FF', 'rdna-2'],
      ['AMD', 'AMD Radeon RX 6650 XT', '73EF', 'rdna-2'],
      ['AMD', 'AMD Radeon RX 6700 XT', '73DF', 'rdna-2'],
      ['AMD', 'AMD Radeon RX 6800', '73BF', 'rdna-2'],
      ['AMD', 'AMD Radeon RX 6800 XT', '73BF', 'rdna-2'],
      ['AMD', 'AMD Radeon RX 7600', '7480', 'rdna-3'],
      ['AMD', 'AMD Radeon RX 7600 XT', '7480', 'rdna-3'],
      ['AMD', 'AMD Radeon RX 7700 XT', '747E', 'rdna-3'],
      ['AMD', 'AMD Radeon RX 7800 XT', '747E', 'rdna-3'],
      ['AMD', 'AMD Radeon RX 7900 XT', '744C', 'rdna-3'],
      ['AMD', 'AMD Radeon RX 7900 XTX', '744C', 'rdna-3'],
    ],
    linux: [
      ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 6600 (radeonsi, navi23, LLVM 17.0.6, DRM 3.57, 6.8.0), OpenGL 4.6)', 'rdna-2'],
      ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 6700 XT (radeonsi, navi22, LLVM 17.0.6, DRM 3.57, 6.8.0), OpenGL 4.6)', 'rdna-2'],
      ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon Graphics (radeonsi, renoir, LLVM 17.0.6, DRM 3.57, 6.8.0), OpenGL 4.6)', 'gcn-5'],
      ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon Graphics (radeonsi, raven, LLVM 17.0.6, DRM 3.57, 6.8.0), OpenGL 4.6)', 'gcn-5'],
    ],
  },
  apple: {
    macos: [
      ['Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)', 'apple-7'],
      ['Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)', 'apple-7'],
      ['Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'apple-8'],
      ['Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)', 'apple-8'],
      ['Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)', 'apple-9'],
      ['Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)', 'apple-9'],
    ],
  },
};

/**
 * Roughly how fast each card draws (RTX 3060: 100), by its name or, where many share one name, its PCI id.
 * Only good for telling neighbours from cards that are several times faster.
 */
export const GPU_SPEED = {
  'rtx 3050': 70, 'rtx 3060': 100, 'rtx 3060 ti': 130, 'rtx 3070': 150, 'rtx 3070 ti': 160, 'rtx 3080': 195, 'rtx 3080 ti': 215, 'rtx 3090': 220, 'rtx 3090 ti': 240,
  'rtx 4050': 90, 'rtx 4060': 117, 'rtx 4060 ti': 142, 'rtx 4070': 185, 'rtx 4070 super': 212, 'rtx 4070 ti': 225, 'rtx 4070 ti super': 245, 'rtx 4080': 285, 'rtx 4080 super': 290, 'rtx 4090': 360,
  'rtx 2050': 45, 'rtx 2060': 88, 'rtx 2060 super': 102, 'rtx 2070': 105, 'rtx 2070 super': 120, 'rtx 2080': 127, 'rtx 2080 super': 135, 'rtx 2080 ti': 155,
  'gtx 1630': 28, 'gtx 1650': 45, 'gtx 1650 super': 60, 'gtx 1650 ti': 48, 'gtx 1660': 65, 'gtx 1660 super': 74, 'gtx 1660 ti': 75,
  'hd graphics 620': 5, 'uhd graphics 620': 5, 'hd graphics 630': 6, 'uhd graphics 630': 6, 'iris(r) xe': 20, 'uhd graphics 730': 7, 'uhd graphics 770': 9,
  1681: 35, '164e': 6, 1506: 6, '780m': 45, '760m': 38, '740m': 22,
  'rx 570': 55, 'rx 580 2048sp': 58, 'rx 580': 62, 'rx 590': 68, 'rx 6400': 40, 'rx 6500 xt': 50, 'rx 6600': 97, 'rx 6600 xt': 112, 'rx 6650 xt': 116, 'rx 6700': 130, 'rx 6700 xt': 142, 'rx 6750 xt': 150,
  'rx 6800': 180, 'rx 6800 xt': 208, 'rx 6900 xt': 225, 'rx 6950 xt': 245, 'rx 7600': 120, 'rx 7600 xt': 126, 'rx 7700 xt': 180, 'rx 7800 xt': 215, 'rx 7900 gre': 235, 'rx 7900 xt': 280, 'rx 7900 xtx': 330,
};

/** The usual language of each country (for "match language to VPN"). */
export const COUNTRY_LOCALE = {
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
