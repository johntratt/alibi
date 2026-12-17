/** The full site check on an open tab, for the popup and the setup page. */
import { auditProbe, auditDiag, scoreAudit, auditContext, effectiveAcceptLanguage, fullCheck } from './audit.js';
import { siteOf } from './site.js';
import { siteToken } from './sitetoken.js';

export async function checkTab(tabId, host, state) {
  const target = { tabId };
  const site = siteOf(host);
  const token = await siteToken(state.settings, site);
  const ask = (question) => chrome.scripting.executeScript({ target, world: 'ISOLATED', func: auditDiag, args: [token, question] })
    .then(([r]) => r && r.result).catch(() => null); // diagnostics are optional
  await ask('pause'); // what the check reads must not show up under Tracking
  let res;
  try {
    [res] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: auditProbe, args: [fullCheck(state)] });
  } finally {
    await ask('resume');
  }
  if (!res || !res.result) throw new Error('No answer from the page');
  res.result.diag = await ask('diag');
  return scoreAudit(res.result, { ...auditContext(state, site), acceptLanguage: await effectiveAcceptLanguage(host) });
}
