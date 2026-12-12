/**
 * VPN exit-node discovery.
 *
 * Requests made by the extension service worker follow the browser's proxy settings
 * (VPN extensions) and the OS routing table (VPN apps), so these endpoints report the
 * VPN exit IP — not the real one. Verify in the popup that the shown IP matches your
 * VPN client.
 *
 * No cookies/credentials are sent. Only the endpoint the user enabled is contacted.
 */

const PROVIDERS = {
  ipwhois: {
    url: 'https://ipwho.is/?fields=ip,success,country_code,city,latitude,longitude,timezone,connection',
    parse(j) {
      if (j.success === false) throw new Error(j.message || 'ipwho.is failed');
      return {
        ip: j.ip,
        countryCode: j.country_code,
        city: j.city,
        lat: j.latitude,
        lon: j.longitude,
        timezone: j.timezone && j.timezone.id,
        org: j.connection && (j.connection.org || j.connection.isp),
      };
    },
  },
  ipapico: {
    url: 'https://ipapi.co/json/',
    parse(j) {
      if (j.error) throw new Error(j.reason || 'ipapi.co failed');
      return {
        ip: j.ip,
        countryCode: j.country_code || j.country,
        city: j.city,
        lat: j.latitude,
        lon: j.longitude,
        timezone: j.timezone,
        org: j.org,
      };
    },
  },
};

export const PROVIDER_ORDER = ['ipwhois', 'ipapico'];

async function fetchJson(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

function validTimezone(tz) {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} preferred provider key
 * @returns {Promise<{ip,countryCode,city,lat,lon,timezone,org,provider,checkedAt}>}
 */
export async function lookupExit(preferred = 'ipwhois') {
  const order = [preferred, ...PROVIDER_ORDER.filter((p) => p !== preferred)];
  const errors = [];
  for (const key of order) {
    const p = PROVIDERS[key];
    if (!p) continue;
    try {
      const info = p.parse(await fetchJson(p.url));
      if (!info.ip) throw new Error('no ip in response');
      if (!validTimezone(info.timezone)) info.timezone = null;
      return { ...info, provider: key, checkedAt: Date.now(), stale: false };
    } catch (e) {
      errors.push(`${key}: ${e.message}`);
    }
  }
  throw new Error(errors.join('; '));
}
