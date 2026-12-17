/**
 * Site presets: ready-made "Site broken?" rules for kinds of sites that are known to object to
 * parts of Alibi. Applying one replaces the site's rule. Values are shields turned off there.
 */
export const PRESETS = {
  bank: {
    label: 'Bank or payments',
    note: 'Same real device every visit, so the bank stops asking for extra checks. Timezone and language still follow the VPN.',
    off: ['canvas', 'webgl', 'audio', 'rects', 'screen', 'navigator', 'workers', 'sharedWorkers', 'serviceWorkers'],
  },
  maps: {
    label: 'Maps',
    note: 'Real graphics for smooth maps. Location stays near the VPN exit.',
    off: ['webgl', 'canvas', 'workers', 'sharedWorkers', 'serviceWorkers'],
  },
  delivery: {
    label: 'Delivery or store finder',
    note: 'Your real location when you allow it, so nearby results work.',
    off: ['geolocation', 'serviceWorkers'],
  },
  calls: {
    label: 'Video calls',
    note: 'Real cameras, microphones and direct connections.',
    off: ['webrtc', 'media', 'audio'],
  },
  webapp: {
    label: 'Web app (offline, notifications)',
    note: 'Lets the app install its service worker.',
    off: ['serviceWorkers', 'sharedWorkers', 'workers'],
  },
};

/** The rule object a preset produces. */
export function presetRule(id) {
  const p = PRESETS[id];
  if (!p) return {};
  const rule = {};
  for (const k of p.off) rule[k] = false;
  return rule;
}

/** Which preset a rule is exactly, if any (so the popup can show it as selected). */
export function matchPreset(rule) {
  const keys = Object.keys(rule || {}).filter((k) => rule[k] === false).sort().join();
  if (!keys) return '';
  for (const id of Object.keys(PRESETS)) if ([...PRESETS[id].off].sort().join() === keys) return id;
  return 'custom';
}
