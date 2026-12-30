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
 * when a server opted in via Accept-CH. dNR cannot express "set only if present". So they
 * are taken out everywhere, and set only for the sites Alibi saw asking (buildHintRules). A site's
 * first request after it asked may come without them, but never with the real ones.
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

const gone = (names) => names.map((header) => ({ header, operation: 'remove' }));
/** What a server can ask for about the system, and gets when another one is chosen. */
const hintValues = (d) => ({
  'Sec-CH-UA-Platform-Version': q(d.platformVersion), 'Sec-CH-UA-Arch': q(d.architecture), 'Sec-CH-UA-Bitness': q(d.bitness),
  'Sec-CH-UA-Model': q(''), 'Sec-CH-UA-WoW64': '?0',
});
const HINT_BASE = 3100;
export const MAX_ASKED = 300;
const HINTS = ['sec-ch-ua-platform-version', 'sec-ch-ua-arch', 'sec-ch-ua-bitness', 'sec-ch-ua-model', 'sec-ch-ua-wow64'];
export const HINT_RULES = Array.from({ length: 2 * MAX_ASKED }, (_, i) => HINT_BASE + i);

/** The hints an Accept-CH header asks for, of those above. */
export const hintsAsked = (value) => String(value).toLowerCase().split(',').map((x) => x.trim()).filter((x) => HINTS.includes(x));

/**
 * asked: { origin: [hints] }. The made-up values, for the sites that asked, in their own requests: like the browser.
 * The page itself, and what is loaded from the same site while it's in the address bar. Never a connection.
 */
export function buildHintRules(persona, settings, asked) {
  const n = (persona && persona.nav) || {};
  if (!n.userAgent || !n.uaData || settings.modules.navigator === false) return [];
  const off = [...(settings.excludedSites || []), ...sitesWithout(settings.siteRules, 'navigator')];
  const values = Object.entries(hintValues(n.uaData));
  const rules = [];
  for (const [origin, hints] of Object.entries(asked).slice(-MAX_ASKED)) {
    const host = new URL(origin).hostname;
    if (off.some((x) => host === x || host.endsWith(`.${x}`))) continue;
    const requestHeaders = values.filter((_, i) => hints.includes(HINTS[i])).map(([header, value]) => ({ header, operation: 'set', value }));
    if (!requestHeaders.length) continue;
    const rule = (condition) => rules.push({ id: HINT_BASE + rules.length, priority: 2100, action: { type: 'modifyHeaders', requestHeaders }, condition: { urlFilter: `|${origin}/`, ...condition } });
    rule({ resourceTypes: ['main_frame'] });
    rule({ resourceTypes: HEADER_TYPES.filter((t) => !['main_frame', 'websocket', 'webtransport'].includes(t)), initiatorDomains: [host], topDomains: [host], ...(off.length ? { excludedTopDomains: off } : {}) });
  }
  return rules;
}

export function buildHeaderRules(persona, settings) {
  const set = [];
  const n = persona.nav;
  const told = settings.modules.navigator !== false; // turned off, scripts say the real system and language: so do the headers
  if (told && n.userAgent) {
    set.push({ header: 'User-Agent', operation: 'set', value: n.userAgent });
    if (n.uaData) {
      set.push({ header: 'Sec-CH-UA-Platform', operation: 'set', value: q(n.uaData.platform) });
      set.push(...gone(Object.keys(hintValues(n.uaData))));
    }
  }
  if (told && n.languages && n.languages.length) {
    set.push({ header: 'Accept-Language', operation: 'set', value: acceptLanguageFor(n.languages) });
  }
  // Only sent to servers that ask. Set, they would go to all of them.
  if (n.deviceMemory) set.push(...gone(['Device-Memory', 'Sec-CH-Device-Memory']));
  const screen = persona.screen && settings.modules.screen ? gone(['DPR', 'Sec-CH-DPR']) : [];
  return [...headerRules(10, set, 'navigator', settings), ...headerRules(20, screen, 'screen', settings), ...(told && n.userAgent && n.uaData ? NO_PLATFORM : []), NO_REPORTS];
}

// The browser tells the platform on safe connections only, and never to a WebSocket. A rule that sets it adds it there too.
const NO_PLATFORM = [
  { id: RULE_BASE + 2, condition: { resourceTypes: HEADER_TYPES, urlFilter: '|http:', excludedRequestDomains: ['localhost', '127.0.0.1'] } },
  { id: RULE_BASE + 3, condition: { resourceTypes: ['websocket', 'webtransport'] } },
].map((r) => ({ ...r, priority: 2100, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Sec-CH-UA-Platform', operation: 'remove' }] } }));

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
 * The headers have to say what the page's scripts say. A site turned off, or a shield turned off for it, is
 * off while that site is in the address bar: a page of another site that has something from there keeps it.
 */
function headerRules(n, requestHeaders, shield, settings) {
  if (!requestHeaders.length) return [];
  const off = [...new Set([...(settings.excludedSites || []), ...sitesWithout(settings.siteRules, shield)])]
    .filter((h) => /^[\x21-\x7e]+$/.test(h)); // one the browser can't take makes it refuse all
  const rule = (i, resourceTypes, to, top) => ({
    id: RULE_BASE + n + i,
    priority: 2000, // above Alibi's own allow rule (background.js), which would cancel it
    action: { type: 'modifyHeaders', requestHeaders },
    condition: { resourceTypes, ...(to.length ? { excludedRequestDomains: to } : {}), ...(top.length ? { excludedTopDomains: top } : {}) },
  });
  if (!off.length) return [rule(0, HEADER_TYPES, [], [])];
  return [rule(0, ['main_frame'], off, []), rule(1, HEADER_TYPES.filter((t) => t !== 'main_frame'), [], off)];
}

/** For browsers that can't tell which site is in the address bar (before 2026): who asked comes closest. */
export const withoutTop = (rules) => rules.map((r) => {
  const { excludedTopDomains: top, topDomains, ...condition } = r.condition; // topDomains: hint rules, which name who asked as well
  return top ? { ...r, condition: { ...condition, excludedInitiatorDomains: [...new Set([...(condition.excludedInitiatorDomains || []), ...top])] } } : { ...r, condition };
});

export async function applyHeaderRules(rules) {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.filter((r) => r.id >= RULE_BASE && r.id < RULE_BASE + 100).map((r) => r.id);
  const put = async (addRules) => chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
  if (!rules.some((r) => r.condition.excludedTopDomains)) return put(rules);
  // They refuse the whole call at once, not through the promise: `put` is async for that.
  return put(rules).catch(() => put(withoutTop(rules)));
}
