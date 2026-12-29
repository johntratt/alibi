/** The full site check on an open tab, for the popup and the setup page. */
import { auditProbe, scoreAudit, auditContext, effectiveAcceptLanguage, fullCheck } from './audit.js';
import { siteOf } from './site.js';
import { askPage } from './ask.js';

/** Why Alibi isn't in this page. A real device agrees with itself, so a score there would say nothing. */
export function whyNotHere(state, site) {
  const { settings: s, status } = state;
  const mode = status && status.mode;
  if (!s.enabled) return 'Alibi is paused.';
  if (s.excludedSites.includes(site)) return 'You turned Alibi off for this site.';
  if (mode === 'needsUserScripts') return 'Turn on “Allow User Scripts” for Alibi first.';
  if (mode === 'home') return 'Alibi rests while your VPN is off.';
  return 'Reload the tab, then check again.';
}
/** A message with a title of its own. */
const stop = (title, message) => Object.assign(new Error(message), { title });

export async function checkTab(tabId, host, state) {
  const target = { tabId };
  const site = siteOf(host);
  const ask = (question) => askPage(tabId, question).catch(() => null); // diagnostics are optional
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
  await ask('pause'); // what the check reads must not show up under Tracking
  let res;
  try {
    [res] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: auditProbe, args: [fullCheck(state)] });
  } finally {
    await ask('resume');
  }
  if (!res || !res.result) throw new Error('No answer from the page');
  res.result.diag = await ask('diag') || { alibi: false };
  return scoreAudit(res.result, { ...auditContext(state, site), acceptLanguage: await effectiveAcceptLanguage(host) });
}
