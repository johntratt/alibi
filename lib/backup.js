/**
 * Settings backup: export to a JSON file and import it again.
 *
 * The identity seed, the saved home connection and the VPNs confirmed by hand are left out unless asked for: carrying the seed to another browser makes the two
 * browsers look the same to sites, which is only what you want when moving.
 */
import { takeSettings } from './settings.js';
import { renewRules } from './presets.js';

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

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Parse a backup file's text into settings to save, based on the current settings. Only values that
 * lib/settings.js allows get in.
 * @returns {{ settings: object, skipped: string[], identity: boolean }}
 */
export function readBackup(text, current) {
  if (typeof text !== 'string' || text.length > 2_000_000) throw new Error('This is not an Alibi settings file.');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (!isObject(data) || data.kind !== BACKUP_KIND || !isObject(data.settings)) throw new Error('This is not an Alibi settings file.');
  const incoming = { ...data.settings };
  delete incoming.token; // files from before 2.0.0
  // Before version 5 these were off unless you chose otherwise: keep what is set now.
  if (isObject(incoming.modules) && !(incoming.settingsVersion >= 5)) {
    incoming.modules = { ...incoming.modules };
    for (const k of ['audio', 'sharedWorkers', 'serviceWorkers']) delete incoming.modules[k];
  }
  if (isObject(incoming.siteRules) && !(incoming.settingsVersion >= 7)) incoming.siteRules = renewRules(incoming.siteRules);
  delete incoming.settingsVersion;
  const { settings, refused } = takeSettings(current, incoming);
  settings.settingsVersion = current.settingsVersion;
  return { settings, skipped: refused, identity: typeof incoming.masterSeed === 'string' && !refused.includes('masterSeed') };
}
