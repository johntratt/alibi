// Which site a host belongs to, by the Public Suffix List (lib/psl.js, made by tools/update-psl.js).
import { PSL } from './psl.js';

/**
 * The registrable domain: "www.example.co.uk" -> "example.co.uk". `host` is lower case.
 *
 * Pages get this function too, as source text. A page can replace any method in its own frame
 * before Alibi starts, and could then pass for another site. So: no method calls, no globals, only
 * what the language does by itself (indexing, comparing, joining).
 */
export function siteOfHost(P, host) {
  let n = host.length;
  if (n && host[n - 1] === '.') n--; // "example.com." is the same host
  let name = '';
  let dots = 0;
  const at = { __proto__: null }; // where each dot is
  for (let i = 0; i < n; i++) {
    if (host[i] === '.') at[dots++] = i;
    name += host[i];
  }
  const first = dots ? name[at[dots - 1] + 1] : '';
  if (!dots || name[0] === '[' || (first >= '0' && first <= '9')) return name; // one label, or an IP address
  const from = (labels) => (labels > dots ? 0 : at[dots - labels] + 1); // start of the last n labels
  const cut = (a, b) => {
    let s = '';
    for (let i = a; i < b; i++) s += name[i];
    return s;
  };
  const end = at[dots - 1];
  const list = P[cut(end + 1, n)] || '';
  const has = (rule) => {
    const size = list.length;
    for (let i = 0; i + 1 < size; i++) {
      if (list[i] !== '|') continue;
      let k = 0;
      while (k < rule.length && list[i + 1 + k] === rule[k]) k++;
      if (k === rule.length && list[i + 1 + k] === '|') return true;
    }
    return false;
  };
  let suffix = 1; // labels
  if (list) {
    for (let labels = dots + 1 > 6 ? 6 : dots + 1; labels > 1; labels--) {
      const rest = cut(from(labels), end);
      if (has('!' + rest)) {
        suffix = labels - 1;
        break;
      }
      const parent = labels > 2 ? '.' + cut(from(labels - 1), end) : '';
      if (has(rest) || has('*' + parent)) {
        suffix = labels;
        break;
      }
    }
  }
  return cut(from(suffix + 1), n);
}

export function siteOf(host) {
  return siteOfHost(PSL, (host || '').toLowerCase());
}

/** Hostname of an http(s) URL, or '' for anything else. */
export function hostOf(url) {
  try {
    return /^https?:/.test(url || '') ? new URL(url).hostname : '';
  } catch {
    return '';
  }
}
