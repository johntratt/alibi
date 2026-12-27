/**
 * Site presets: ready-made "Site broken?" rules for kinds of sites that are known to object to
 * parts of Alibi. Applying one replaces the site's rule. Values are shields turned off there.
 *
 * Workers stay covered: turned off there, they say the real timezone next to the VPN's in the page. A service
 * worker can't be covered, so where a preset allows them, they say it.
 */
export const PRESETS = {
  bank: {
    label: 'Bank or payments',
    note: 'Same real device every visit, so the bank stops asking for extra checks. The timezone still follows the VPN, except in service workers. The language is your browser’s own.',
    off: ['canvas', 'webgl', 'audio', 'rects', 'screen', 'navigator', 'serviceWorkers'],
  },
  maps: {
    label: 'Maps',
    note: 'Real graphics for smooth maps. Location stays near the VPN exit. Service workers see your real timezone.',
    off: ['webgl', 'canvas', 'serviceWorkers'],
  },
  delivery: {
    label: 'Delivery or store finder',
    note: 'Your real location when you allow it, so nearby results work. Service workers see your real timezone.',
    off: ['geolocation', 'serviceWorkers'],
  },
  calls: {
    label: 'Video calls',
    note: 'Real cameras, microphones and direct connections.',
    off: ['webrtc', 'media', 'audio'],
  },
  webapp: {
    label: 'Web app (offline, notifications)',
    note: 'Lets the app install its service worker, which sees your real timezone.',
    off: ['serviceWorkers'],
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

/** Site rules saved before 2.3.2: *Bank*, *Maps* and *Web app* left workers uncovered. A rule somebody put together by hand stays. */
export function renewRules(siteRules) {
  const key = (off) => [...off].sort().join();
  const old = new Map(['bank', 'maps', 'webapp'].map((id) => [key([...PRESETS[id].off, 'workers', 'sharedWorkers']), id]));
  return Object.fromEntries(Object.entries(siteRules || {}).map(([site, rule]) => {
    const id = old.get(key(Object.keys(rule || {}).filter((k) => rule[k] === false)));
    return [site, id ? presetRule(id) : rule];
  }));
}
