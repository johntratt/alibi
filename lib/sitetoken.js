/**
 * The token Alibi's core has on one site (see sitecfg.js, which computes the same value in the
 * page). Each site has its own, so it can't be used to link visits across sites.
 */
export async function siteToken(settings, site) {
  const salt = (settings.siteSalts && settings.siteSalts[site]) || '';
  const bytes = new TextEncoder().encode(`token|${settings.token}|${site}|${salt}`);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}
