/**
 * declarativeNetRequest header rules.
 *
 * Only headers that the persona actually changes are touched:
 *  - Same-OS persona: nothing about UA changes -> no UA / UA-CH rules at all.
 *  - Cross-OS persona: User-Agent + Sec-CH-UA-Platform (+ high-entropy hints, see note).
 *  - Languages changed: Accept-Language.
 *  - Memory or screen made up: the hints about them, which a server can ask for, are taken out. The page itself says the made-up values.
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
  // Only sent to servers that ask. Set, they would go to all of them.
  const gone = (names) => names.map((header) => ({ header, operation: 'remove' }));
  if (n.deviceMemory) set.push(...gone(['Device-Memory', 'Sec-CH-Device-Memory']));
  const screen = persona.screen && settings.modules.screen ? gone(['DPR', 'Sec-CH-DPR']) : [];
  return [...headerRules(10, set, 'navigator', settings), ...headerRules(20, screen, 'screen', settings), NO_REPORTS];
}

// Reports a page asks for (errors, its security policy) are sent by the browser itself, up to a minute
// later, past every blocking rule and with the real User-Agent and language. So the request for them goes.
// The older Report-To and NEL headers are out of reach here, the browser reads them before any rule: see forgetReports.
const NO_REPORTS = {
  id: RULE_BASE + 1,
  priority: 2000,
  action: { type: 'modifyHeaders', responseHeaders: [{ header: 'Reporting-Endpoints', operation: 'remove' }] },
  condition: { resourceTypes: HEADER_TYPES },
};

/**
 * The headers have to say what the page's scripts say. A site turned off entirely is off in its frames
 * too, wherever they are. A shield turned off for a site is off in its own pages: a page of another site
 * that has something from there keeps it.
 */
function headerRules(n, requestHeaders, shield, settings) {
  if (!requestHeaders.length) return [];
  const off = [...new Set(settings.excludedSites || [])].filter(Boolean);
  const without = sitesWithout(settings.siteRules, shield).filter(Boolean);
  const both = [...new Set([...off, ...without])];
  const rule = (i, resourceTypes, to, from, top) => ({
    id: RULE_BASE + n + i,
    priority: 2000, // above Alibi's own allow rule (background.js), which would cancel it
    action: { type: 'modifyHeaders', requestHeaders },
    condition: { resourceTypes, ...(to.length ? { excludedRequestDomains: to } : {}), ...(from.length ? { excludedInitiatorDomains: from } : {}), ...(top.length ? { excludedTopDomains: top } : {}) },
  });
  if (!both.length) return [rule(0, HEADER_TYPES, [], [], [])];
  return [rule(0, ['main_frame'], both, [], []), rule(1, ['sub_frame'], off, [], without),
    rule(2, HEADER_TYPES.filter((t) => !t.endsWith('_frame')), off, off, without)];
}

/** For browsers that can't tell which site is in the address bar (before 2026): who asked comes closest. */
export const withoutTop = (rules) => rules.map((r) => {
  const { excludedTopDomains: top, ...condition } = r.condition;
  return top ? { ...r, condition: { ...condition, excludedInitiatorDomains: [...new Set([...(condition.excludedInitiatorDomains || []), ...top])] } } : r;
});

export async function applyHeaderRules(rules) {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.filter((r) => r.id >= RULE_BASE && r.id < RULE_BASE + 100).map((r) => r.id);
  const put = async (addRules) => chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
  if (!rules.some((r) => r.condition.excludedTopDomains)) return put(rules);
  // They refuse the whole call at once, not through the promise: `put` is async for that.
  return put(rules).catch(() => put(withoutTop(rules)));
}
