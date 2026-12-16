// Rough eTLD+1 without a Public Suffix List. Keep in sync with TWO_LEVEL in sitecfg.js.
const TWO_LEVEL = /\.(?:(?:co|com|net|org|gov|edu|ac|or|ne|go)\.[a-z]{2}|github\.io|gitlab\.io|netlify\.app|vercel\.app|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|appspot\.com|herokuapp\.com|onrender\.com|fly\.dev|glitch\.me|blogspot\.com|wordpress\.com|azurewebsites\.net|cloudfront\.net|ngrok\.io|ngrok-free\.app)$/;

export function siteOf(host) {
  host = (host || '').toLowerCase();
  if (!host || /^[\d.]+$|:/.test(host)) return host;
  const parts = host.split('.');
  return parts.slice(-(TWO_LEVEL.test(host) ? 3 : 2)).join('.');
}

/** Hostname of an http(s) URL, or '' for anything else. */
export function hostOf(url) {
  try {
    return /^https?:/.test(url || '') ? new URL(url).hostname : '';
  } catch {
    return '';
  }
}
