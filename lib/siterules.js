/**
 * Per-site rules ("Site broken?"): a site can have some shields turned off while the rest of
 * Alibi keeps running there. A rule is { module: false }. Only turning things off is allowed, so a
 * rule can never make a site more conspicuous than the global settings.
 */

/** Shields to try, most likely culprit first, with what they tend to break. */
export const SUSPECTS = [
  ['serviceWorkers', 'Service workers', 'Web apps that work offline, push notifications'],
  ['sharedWorkers', 'Shared workers', 'Web apps that share one connection between tabs'],
  ['canvas', 'Canvas', 'Captchas, image editors, signature pads, charts and maps you click'],
  ['webgl', 'WebGL', 'Maps, 3D viewers, games, picking things with the mouse'],
  ['webrtc', 'WebRTC', 'Video calls, screen sharing, P2P transfers'],
  ['media', 'Media devices', 'Picking a camera or microphone'],
  ['geolocation', 'Geolocation', 'Store finders, delivery, maps'],
  ['workers', 'Workers', 'Heavy web apps, editors'],
  ['audio', 'Audio', 'Music and audio tools'],
  ['fonts', 'Fonts', 'Design tools that use your installed fonts'],
  ['rects', 'Client rects', 'Layout glitches, text in the wrong place'],
  ['screen', 'Screen', 'Fullscreen and video layout'],
  ['timezone', 'Timezone', 'Bookings and calendars showing the wrong time'],
  ['intl', 'Locale (Intl)', 'Dates, prices or numbers in the wrong format'],
  ['navigator', 'Browser details', 'Sites that say your browser is unsupported'],
];

/** Modules in effect on `site`: the global ones with the site's rule applied. */
export function effectiveModules(modules, siteRules, site) {
  const rule = (siteRules && site && siteRules[site]) || {};
  const out = { ...modules };
  for (const [k, v] of Object.entries(rule)) if (v === false) out[k] = false;
  return out;
}

/** Shields that are on for this site and could still be turned off, in suspect order. */
export function candidates(modules, siteRules, site) {
  const eff = effectiveModules(modules, siteRules, site);
  return SUSPECTS.filter(([k]) => eff[k]).map(([k]) => k);
}

/** New siteRules with `module` turned off (on=false) or back on (on=true) for `site`. */
export function setRule(siteRules, site, module, on) {
  const all = { ...(siteRules || {}) };
  const rule = { ...(all[site] || {}) };
  if (on) delete rule[module];
  else rule[module] = false;
  if (Object.keys(rule).length) all[site] = rule;
  else delete all[site];
  return all;
}

/** Sites where `module` is turned off by a rule (for header rules, which work by domain). */
export function sitesWithout(siteRules, module) {
  return Object.entries(siteRules || {}).filter(([, r]) => r[module] === false).map(([s]) => s);
}
