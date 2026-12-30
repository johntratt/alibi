/** The full site check on an open tab, for the popup and the setup page. */
import { auditProbe, scoreAudit, auditContext, effectiveAcceptLanguage, fullCheck } from './audit.js';
import { siteOf } from './site.js';
import { randomHex } from './personas.js';
import { askPage, tabProtection } from './ask.js';

/** Why Alibi isn't in this page. A real device agrees with itself, so a score there would say nothing. */
export function whyNotHere(state, site) {
  const { settings: s, status } = state;
  const mode = status && status.mode;
  if (!s.enabled) return 'Alibi is paused.';
  if (s.excludedSites.includes(site)) return 'You turned Alibi off for this site.';
  if (mode === 'needsUserScripts') return 'Turn on “Allow User Scripts” for Alibi first.';
  if (mode === 'home' || mode === 'dropped') return 'Alibi rests while your VPN is off.';
  return 'Reload the tab, then check again.';
}
/** What on this page runs without Alibi, in words. */
export function notCovered(p) {
  if (!p) return '';
  const out = [];
  if (p.covered < p.frames) out.push(`${p.frames - p.covered} of ${p.frames} frames`);
  if (p.plain) out.push(`${p.plain} background worker${p.plain === 1 ? '' : 's'}`);
  return out.join(' and ');
}
/** A message with a title of its own. */
const stop = (title, message) => Object.assign(new Error(message), { title });

export async function checkTab(tabId, host, state) {
  const target = { tabId };
  const site = siteOf(host);
  const ask = (question, data) => askPage(tabId, question, data).catch(() => null); // diagnostics are optional
  let running;
  try {
    running = await askPage(tabId, 'state');
  } catch (e) {
    if (/error page/i.test(e.message)) {
      const conn = (state.status && state.status.connection) || {};
      if (conn.block) throw stop('Sites are blocked', 'Alibi blocks sites until it sees your VPN. Connect it, then check again.');
      throw stop('The page didn’t load', 'Are you online?');
    }
    throw e;
  }
  if (!running || !running.ok) throw stop('Alibi isn’t running here', whyNotHere(state, site));
  const seen = await tabProtection(tabId);
  const name = randomHex(8);
  await ask('pause', name); // what the check reads must not show up under Tracking, nor its workers among the page's
  let res;
  try {
    [res] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: auditProbe, args: [{ ...fullCheck(state), name }] });
  } finally {
    await ask('resume');
  }
  if (!res || !res.result) throw new Error('No answer from the page');
  res.result.diag = await ask('diag') || { alibi: false };
  return scoreAudit(res.result, { ...auditContext(state, site), uncovered: notCovered(seen), acceptLanguage: await effectiveAcceptLanguage(host) });
}
