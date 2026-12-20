/**
 * Which networks (autonomous systems) are no home connection: companies that rent out servers, where
 * VPN exits stand. Used by tools/update-geoip.js to build data/vpn-nets.bin.
 *
 * An exit in this list turns Alibi's badge green, so a home provider in it would be a false "VPN is
 * on". The source's "hosting" label includes several of those (V.tal, Xfera Móviles, Airtel), so the
 * label alone isn't enough: the name has to say it too, or the company has to be in KNOWN. A network
 * that is missed only costs one click ("This is my VPN").
 */
const SAYS_SO = /\bhost|hosting|\bdata ?cent(er|re)|datacamp|cloud|server|\bvps\b|\bvpn\b|coloc|\bcolo\b|dedicated/i;

/** Providers of internet access, whatever else their name says. */
const ACCESS = /tele?com|telekom|telef|telco|telecable|telmex|communica|broadband|cable|mobil|movil|wireless|fib(er|re|ra)|\bisp\b|internet (service|provider|access)|vodafone|orange|charter|comcast|centurylink|lumen|verizon|at&t|t-mobile|telia|telenor|swisscom|satellite|starlink|residential|wideopenwest|\bmts\b|rostelecom|universit|academ|school|research/i;

/** Companies VPN services rent servers from (or VPN services themselves) whose name doesn't say so. */
const KNOWN = new RegExp('(?<![a-z])(?:' + [
  'm247', 'packethub', 'tefincom', 'mullvad', '31173 services', 'proton ag', 'windscribe', 'nordvpn', 'express ?vpn', 'surfshark',
  'leaseweb', '\\bovh\\b', 'hetzner', 'digitalocean', 'constant company', 'linode', 'amazon\\.com', 'amazon data', 'google llc', 'microsoft corporation',
  'oracle corporation', 'alibaba', 'tencent', 'akamai', 'fastly', 'clouvider', 'tzulo', 'private layer', 'gthost', 'performive', 'zenlayer', 'contabo',
  'scaleway', 'ionos', 'hivelocity', 'peg tech', 'eonix', 'psychz', 'nexeon', 'quadranet', 'b2 net solutions', 'worldstream', 'nforce', 'blix', 'obenetwork',
  'latitude\\.sh', 'interserver', 'it7 networks', 'selectel', 'timeweb', 'velia\\.net', 'firstcolo', 'netcup', 'sakura internet', 'xtom', 'misaka',
  'cyberzone', 'ip volume', 'flokinet', 'creanova', 'voxility', 'xneelo', 'strato gmbh', 'liquid web', 'volumedrive', 'ryamer', 'h4y technologies',
  'web2objects', 'singlehop', 'internap', 'interconnecx', 'sharktech', 'reliablesite', 'kamatera', 'upcloud', 'bunnyway', 'g-core', 'stark industries',
  'green floid', 'zappie', 'softlayer', 'estnoc', 'netrouting', 'global layer', 'i3d\\.net', 'online s\\.?a\\.?s', 'teraswitch', 'tier\\.net', 'amanah tech',
  'gigenet', 'multacom', 'rackspace', 'rackdog', 'equinix metal', 'packet host', 'servers australia', 'hydra communications', 'unified layer',
].join('|') + ')', 'i');

/** @param m { category, description, handle } of one network, as in ipverse/as-metadata */
export function rentsServers(m) {
  const company = m.description || '';
  if (['education_research', 'government_admin'].includes(m.category)) return false;
  if (KNOWN.test(company)) return true;
  // the handle only speaks against it: home providers call one of their networks "...-CLOUD" too
  if (ACCESS.test(`${company} ${m.handle || ''}`) || m.category === 'isp') return false;
  return SAYS_SO.test(company);
}
