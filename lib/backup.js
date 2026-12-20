/**
 * Settings backup: export to a JSON file and import it again.
 *
 * The identity seed, the saved home connection and the VPNs confirmed by hand are left out unless asked for: carrying the seed to another browser makes the two
 * browsers look the same to sites, which is only what you want when moving.
 */
const BACKUP_KIND = 'alibi-settings';

export function makeBackup(settings, { includeIdentity = false, version = '' } = {}) {
  const s = { ...settings };
  if (!includeIdentity) {
    delete s.masterSeed;
    delete s.siteSalts;
    delete s.home;
    if (s.vpn) { s.vpn = { ...s.vpn }; delete s.vpn.known; } // networks this computer was on
  }
  return { kind: BACKUP_KIND, version, exportedAt: new Date().toISOString(), settings: s };
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Copy only keys `current` has, with the same type, so a broken or foreign file can't add junk. */
function mergeKnown(current, incoming, path, skipped) {
  const out = { ...current };
  for (const [k, v] of Object.entries(incoming)) {
    const p = path ? `${path}.${k}` : k;
    if (!Object.hasOwn(current, k)) {
      skipped.push(p);
      continue;
    }
    const c = current[k];
    // free-form maps keyed by site: take them whole, but only with object values
    if (['siteRules', 'siteSalts', 'zoneChoice'].includes(k) && isObj(v)) {
      out[k] = Object.fromEntries(Object.entries(v).filter(([, x]) => isObj(x) || typeof x === 'string'));
    } else if (isObj(c) && isObj(v)) out[k] = mergeKnown(c, v, p, skipped);
    else if (Array.isArray(c) && Array.isArray(v)) out[k] = v.filter((x) => typeof x === 'string');
    else if (c === null || (v !== null && typeof c === typeof v)) out[k] = v;
    else skipped.push(p);
  }
  return out;
}

/**
 * Parse a backup file's text into settings to save, based on the current settings.
 * @returns {{ settings: object, skipped: string[], identity: boolean }}
 */
export function readBackup(text, current) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (!isObj(data) || data.kind !== BACKUP_KIND || !isObj(data.settings)) throw new Error('This is not an Alibi settings file.');
  const incoming = { ...data.settings };
  delete incoming.token; // files from before 2.0.0
  // Before version 5 these were off unless you chose otherwise: keep what is set now.
  if (isObj(incoming.modules) && !(incoming.settingsVersion >= 5)) {
    incoming.modules = { ...incoming.modules };
    for (const k of ['audio', 'sharedWorkers', 'serviceWorkers']) delete incoming.modules[k];
  }
  delete incoming.settingsVersion;
  const skipped = [];
  // it goes into the page script, which takes plain text only
  if (incoming.masterSeed !== undefined && (typeof incoming.masterSeed !== 'string' || !/^[0-9a-f]{16,200}$/i.test(incoming.masterSeed))) {
    delete incoming.masterSeed;
    skipped.push('masterSeed');
  }
  const settings = mergeKnown(current, incoming, '', skipped);
  settings.settingsVersion = current.settingsVersion;
  return { settings, skipped, identity: typeof incoming.masterSeed === 'string' };
}
