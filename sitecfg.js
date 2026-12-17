/**
 * Alibi — cuts the full settings down to what one site may have.
 *
 * Everything that reaches a page can end up in the page's hands (through a worker, a frame, or a
 * page that replaced a builtin). So before the core starts, the install-wide secrets (identity
 * seed, token), the real timezone and the other sites' rules are replaced by values made for this
 * one site with SHA-256: nothing here can be turned back, or linked to another site.
 *
 * Runs before any page script: in front of inject.js (User Scripts mode) or inside bridge.js's
 * isolated world (fallback mode). lib/sitetoken.js computes the same token for the extension.
 */
// eslint-disable-next-line no-unused-vars
function alibiSiteConfig(all, isPrivate) {
  // Private windows get an identity of their own, so a site can't link them to the normal ones.
  if (all.private) {
    // Only an isolated-world script can tell. bridge.js has run already and answers by cancelling.
    if (isPrivate === undefined) isPrivate = !document.dispatchEvent(new CustomEvent('alibi-bridge-private', { cancelable: true }));
    if (isPrivate) all = { ...all, ...all.private };
  }

  // Rough eTLD+1 without a PSL. Keep in sync with lib/site.js.
  // ccTLD second levels (example.co.uk) and shared hosting suffixes where every subdomain is a
  // different owner (user.github.io): both need three labels to identify the site.
  const TWO_LEVEL = /\.(?:(?:co|com|net|org|gov|edu|ac|or|ne|go)\.[a-z]{2}|github\.io|gitlab\.io|netlify\.app|vercel\.app|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|appspot\.com|herokuapp\.com|onrender\.com|fly\.dev|glitch\.me|blogspot\.com|wordpress\.com|azurewebsites\.net|cloudfront\.net|ngrok\.io|ngrok-free\.app)$/;
  const siteOf = (host) => {
    host = (host || '').toLowerCase();
    if (!host || /^[\d.]+$|:/.test(host)) return host;
    return host.split('.').slice(-(TWO_LEVEL.test(host) ? 3 : 2)).join('.');
  };

  /** SHA-256 as eight 32-bit words (crypto.subtle is async and missing on http pages). */
  const sha256 = (text) => {
    const primes = [];
    for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
    const frac = (x) => ((x - Math.floor(x)) * 4294967296) >>> 0;
    const K = primes.map((p) => frac(Math.cbrt(p)));
    const H = primes.slice(0, 8).map((p) => frac(Math.sqrt(p)));
    const msg = new TextEncoder().encode(text);
    const len = (((msg.length + 8) >> 6) + 1) << 6;
    const buf = new Uint8Array(len);
    buf.set(msg);
    buf[msg.length] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(len - 4, msg.length * 8);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    const w = new Uint32Array(64);
    for (let o = 0; o < len; o += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
      for (let i = 16; i < 64; i++) {
        const a = w[i - 15];
        const b = w[i - 2];
        w[i] = w[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10));
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      [a, b, c, d, e, f, g, h].forEach((v, i) => { H[i] = (H[i] + v) >>> 0; });
    }
    return H;
  };

  // The top-level site, also from inside a cross-origin frame.
  let site;
  try {
    site = siteOf(window.top.location.hostname);
  } catch (_) {
    try {
      const ao = location.ancestorOrigins;
      site = ao && ao.length ? siteOf(new URL(ao[ao.length - 1]).hostname) : siteOf(location.hostname);
    } catch (__) {
      site = 'unknown';
    }
  }

  const own = (map) => (map && Object.prototype.hasOwnProperty.call(map, site) ? map[site] : undefined);
  const salt = own(all.siteSalts) || ''; // "New identity here"
  let load = ''; // rotation "every page load"
  if (all.rotate === 'load') load = crypto.getRandomValues(new Uint32Array(4)).join('.');
  const modules = { ...all.modules };
  for (const [k, v] of Object.entries(own(all.siteRules) || {})) if (v === false) modules[k] = false;

  return {
    v: 1,
    site,
    token: sha256(`token|${all.token}|${site}|${salt}`).map((x) => x.toString(16).padStart(8, '0')).join(''),
    seed: sha256(`seed|${all.masterSeed}|${site}|${salt}|${load}`)[0],
    modules,
    nav: all.nav,
    gpu: all.gpu,
    screen: all.screen,
    timezone: all.timezone,
    tzChecked: !!all.realTimezone, // the background compared it with the real zone already
    locale: all.locale,
    webrtc: all.webrtc,
    geo: all.geo,
    media: all.media,
    fonts: all.fonts,
    closeOnDrop: all.closeOnDrop,
  };
}
