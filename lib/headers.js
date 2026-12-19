/**
 * declarativeNetRequest header rules.
 *
 * Only headers that the persona actually changes are touched:
 *  - Same-OS persona: nothing about UA changes -> no UA / UA-CH rules at all.
 *  - Cross-OS persona: User-Agent + Sec-CH-UA-Platform (+ high-entropy hints, see note).
 *  - Languages changed: Accept-Language.
 *
 * Note on high-entropy client hints: Chrome only sends Sec-CH-UA-Platform-Version etc.
 * when a server opted in via Accept-CH. dNR cannot express "set only if present", so in
 * cross-OS mode we set them unconditionally (a small "unsolicited hints" signal) rather
 * than leaking the real OS version when they ARE requested.
 *
 * These rules never touch routing, so they do not conflict with VPN/proxy extensions.
 * If another extension sets the same header, the most recently installed one wins.
 */
import { sitesWithout } from './siterules.js';
import { acceptLanguageFor } from './personas.js';

const RULE_BASE = 1000;
const HEADER_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport',
  'webbundle', 'other',
];

const q = (s) => `"${s}"`;

export function buildHeaderRules(persona, settings) {
  const set = [];
  const n = persona.nav;
  if (n.userAgent) {
    set.push({ header: 'User-Agent', operation: 'set', value: n.userAgent });
    if (n.uaData) {
      set.push({ header: 'Sec-CH-UA-Platform', operation: 'set', value: q(n.uaData.platform) });
      set.push({ header: 'Sec-CH-UA-Platform-Version', operation: 'set', value: q(n.uaData.platformVersion) });
      set.push({ header: 'Sec-CH-UA-Arch', operation: 'set', value: q(n.uaData.architecture) });
      set.push({ header: 'Sec-CH-UA-Bitness', operation: 'set', value: q(n.uaData.bitness) });
      set.push({ header: 'Sec-CH-UA-Model', operation: 'set', value: q('') });
      set.push({ header: 'Sec-CH-UA-WoW64', operation: 'set', value: '?0' });
    }
  }
  if (n.languages && n.languages.length) {
    set.push({ header: 'Accept-Language', operation: 'set', value: acceptLanguageFor(n.languages) });
  }
  if (!set.length) return [];

  const condition = { resourceTypes: HEADER_TYPES };
  // sites turned off entirely, or with "Browser details" turned off by a site rule
  const excluded = [...new Set([...(settings.excludedSites || []), ...sitesWithout(settings.siteRules, 'navigator')])].filter(Boolean);
  if (excluded.length) {
    condition.excludedRequestDomains = excluded;
    condition.excludedInitiatorDomains = excluded;
  }
  return [
    {
      id: RULE_BASE + 1,
      priority: 2000, // above Alibi's own allow rule (background.js), which would cancel it
      action: { type: 'modifyHeaders', requestHeaders: set },
      condition,
    },
  ];
}

export async function applyHeaderRules(rules) {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.filter((r) => r.id >= RULE_BASE && r.id < RULE_BASE + 100).map((r) => r.id);
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules: rules });
}
