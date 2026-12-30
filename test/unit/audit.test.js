import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditContext, scoreAudit, tzOffset, parseAcceptLanguage, sameLanguages, auditVerdict } from '../../lib/audit.js';

const YEAR = 2026;
const JAN = Date.UTC(YEAR, 0, 15, 12);
const JUL = Date.UTC(YEAR, 6, 15, 12);
const realm = (tz, langs, locale = langs[0]) => ({
  jan: tzOffset(tz, JAN), jul: tzOffset(tz, JUL), intlTz: tz, intlLocale: locale, numLocale: locale,
  lang: langs[0], langs,
});
const exit = { ip: '203.0.113.7', countryCode: 'BG', timezone: 'Europe/Sofia', lat: 42.7, lon: 23.3 };
const base = (over = {}) => ({
  jan: JAN, jul: JUL,
  page: realm('Europe/Sofia', ['en-US', 'en']),
  iframe: realm('Europe/Sofia', ['en-US', 'en']),
  worker: realm('Europe/Sofia', ['en-US', 'en']),
  webrtc: { addrs: ['3b0e6c4f-1a2b.local'] },
  geo: { permission: 'prompt' },
  ...over,
});
const ctx = (over = {}) => ({ exit, expectTz: 'Europe/Sofia', syncLanguage: false, geoMode: 'vpn', acceptLanguage: 'en-US,en;q=0.9', ...over });
const row = (r, id) => r.rows.find((x) => x.id === id);

test('tzOffset follows DST', () => {
  assert.equal(tzOffset('Europe/Sofia', JAN), -120);
  assert.equal(tzOffset('Europe/Sofia', JUL), -180);
  assert.equal(tzOffset('America/New_York', JAN), 300);
  assert.equal(tzOffset('Asia/Kolkata', JUL), -330);
});

test('coherent setup scores high, language abroad is only a warning', () => {
  const r = scoreAudit(base(), ctx());
  assert.equal(row(r, 'date').status, 'ok');
  assert.equal(row(r, 'intl-tz').status, 'ok');
  assert.equal(row(r, 'iframe').status, 'ok');
  assert.equal(row(r, 'worker').status, 'ok');
  assert.equal(row(r, 'accept-language').status, 'ok');
  assert.equal(row(r, 'webrtc').status, 'ok');
  assert.equal(row(r, 'lang-country').status, 'warn');
  assert.ok(r.score >= 90, `score ${r.score}`);
});

test('language is a hard mismatch when matching the VPN language is on', () => {
  const r = scoreAudit(base(), ctx({ syncLanguage: true }));
  assert.equal(row(r, 'lang-country').status, 'bad');
});

test('real timezone leaking through Date is caught', () => {
  const page = { ...realm('Europe/Sofia', ['en-US', 'en']), jan: tzOffset('Europe/London', JAN), jul: tzOffset('Europe/London', JUL) };
  const r = scoreAudit(base({ page, iframe: page, worker: page }), ctx());
  assert.equal(row(r, 'date').status, 'bad');
});

test('same offsets but a different zone name is a warning', () => {
  const page = realm('Europe/Athens', ['en-US', 'en']);
  const r = scoreAudit(base({ page, iframe: page, worker: page }), ctx());
  assert.equal(row(r, 'date').status, 'ok');
  assert.equal(row(r, 'intl-tz').status, 'warn');
});

test('worker with the real timezone is a mismatch', () => {
  const r = scoreAudit(base({ worker: realm('Europe/Athens', ['en-US', 'en']) }), ctx());
  assert.equal(row(r, 'worker').status, 'bad');
  assert.match(row(r, 'worker').detail, /Europe\/Athens/);
});

test('blocked worker is not counted against the score', () => {
  const r = scoreAudit(base({ worker: { error: 'worker failed (page CSP?)' } }), ctx());
  assert.equal(row(r, 'worker').status, 'info');
});

test('Accept-Language disagreeing with navigator.languages', () => {
  const r = scoreAudit(base(), ctx({ acceptLanguage: 'bg-BG,bg;q=0.9,en-US;q=0.8' }));
  assert.equal(row(r, 'accept-language').status, 'bad');
});

test('WebRTC: exit IP is fine, other public or local IPs are leaks', () => {
  assert.equal(row(scoreAudit(base({ webrtc: { addrs: ['203.0.113.7'] } }), ctx()), 'webrtc').status, 'ok');
  assert.equal(row(scoreAudit(base({ webrtc: { addrs: ['198.51.100.2'] } }), ctx()), 'webrtc').status, 'bad');
  assert.equal(row(scoreAudit(base({ webrtc: { addrs: ['192.168.1.20'] } }), ctx()), 'webrtc').status, 'bad');
});

test('geolocation distance from the exit', () => {
  const near = scoreAudit(base({ geo: { permission: 'granted', lat: 42.6, lon: 23.4 } }), ctx());
  assert.equal(row(near, 'geo').status, 'ok');
  const far = scoreAudit(base({ geo: { permission: 'granted', lat: 37.98, lon: 23.72 } }), ctx());
  assert.equal(row(far, 'geo').status, 'bad');
});

test('parseAcceptLanguage drops q-values', () => {
  assert.deepEqual(parseAcceptLanguage('de-DE,de;q=0.9, en;q=0.8'), ['de-DE', 'de', 'en']);
});

test('fix suggestions follow the actual settings', async () => {
  const { fixFor } = await import('../../lib/audit.js');
  const row = { id: 'date', status: 'bad' };
  assert.match(fixFor(row, { mode: 'needsUserScripts' }), /Allow User Scripts/);
  assert.match(fixFor(row, { modules: { timezone: false } }), /Timezone shield/);
  assert.match(fixFor(row, { exit, syncTimezone: false, modules: {} }), /Turn on Timezone/);
  assert.match(fixFor(row, { exit, syncTimezone: true, modules: {} }), /Reload the tab/);
  assert.match(fixFor({ id: 'worker', status: 'bad' }, { modules: { workers: false } }), /Workers shield/);
  assert.match(fixFor({ id: 'intl-tz', status: 'warn' }, {}), /^Reload the tab\..*another extension/);
});

test('rows that are fine carry no fix, problems always do', () => {
  const r = scoreAudit(base({ worker: realm('Europe/Athens', ['en-US', 'en']) }), ctx({ modules: {} }));
  for (const x of r.rows) {
    if (x.status === 'ok' || x.status === 'info') assert.equal(x.fix, '', x.id);
    else assert.ok(x.fix, `${x.id} has a fix`);
  }
});

test('summary names the first hard problem and its fix', async () => {
  const { summarizeAudit } = await import('../../lib/audit.js');
  const r = scoreAudit(base({ worker: realm('Europe/Athens', ['en-US', 'en']) }), ctx({ modules: {} }));
  assert.match(summarizeAudit(r), /^Worker: .*Reload the tab/);
  assert.equal(summarizeAudit(scoreAudit(base(), ctx({ geoMode: 'block' }))).startsWith('Language vs exit country'), true);
});

test('automatic check skips WebRTC without affecting the score', () => {
  const r = scoreAudit(base({ webrtc: null }), ctx());
  assert.equal(r.rows.find((x) => x.id === 'webrtc'), undefined);
});

test('Temporal clock must agree with Intl and Date', () => {
  const page = { ...realm('Europe/Sofia', ['en-US', 'en']), temporalTz: 'Europe/Sofia', temporalFmt: '1/15/2026, 2:00:00 PM', dateFmt: '1/15/2026, 2:00:00 PM' };
  assert.equal(row(scoreAudit(base({ page }), ctx()), 'temporal').status, 'ok');
  const leak = scoreAudit(base({ page: { ...page, temporalTz: 'Europe/Athens' } }), ctx());
  assert.equal(row(leak, 'temporal').status, 'bad');
  assert.match(row(leak, 'temporal').fix, /Reload|Allow User Scripts|Timezone/);
  const fmt = scoreAudit(base({ page: { ...page, temporalFmt: '1/15/2026, 3:00:00 PM' } }), ctx());
  assert.match(row(fmt, 'temporal').detail, /another timezone/);
  assert.equal(row(scoreAudit(base(), ctx()), 'temporal'), undefined, 'no Temporal, no row');
});

test('worker row explains why a worker was not covered', () => {
  const worker = realm('Europe/Athens', ['en-US', 'en']);
  const replaced = scoreAudit(base({ worker, diag: { alibi: true, workerHooked: false, workerSrc: 'function(e){return new o(e)}' } }), ctx());
  assert.match(row(replaced, 'worker').detail, /isn't Alibi's.*function\(e\)/);
  assert.match(row(replaced, 'worker').fix, /Another extension/);
  const blocked = scoreAudit(base({ worker, diag: { alibi: true, workerHooked: true, workerFallback: 'starting the worker: SecurityError: denied' } }), ctx());
  assert.match(row(blocked, 'worker').detail, /couldn't wrap it \(starting the worker: SecurityError/);
  assert.match(row(blocked, 'worker').fix, /only allows its own workers/);
  assert.match(row(scoreAudit(base({ worker }), ctx()), 'worker').fix, /Reload the tab/);
});

test('sameLanguages: Chrome adding the base language to the header is not a mismatch', () => {
  assert.equal(sameLanguages(['en-US', 'en'], ['en-US']), true);
  assert.equal(sameLanguages(['en-US', 'en'], ['en-US', 'en']), true);
  assert.equal(sameLanguages(['de-DE', 'de', 'en-US', 'en'], ['de-DE', 'en-US']), true);
  assert.equal(sameLanguages(['fr-FR', 'fr'], ['en-US']), false); // a different language: real mismatch
  assert.equal(sameLanguages(['en-US', 'de'], ['en-US']), false); // extra language JS doesn't have
  assert.equal(sameLanguages(['en-GB'], ['en-US']), false);
  assert.equal(sameLanguages(['en', 'en-US'], ['en-US', 'en']), false); // order differs
});

const pc = (over = {}) => ({ gpu: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 (0x00002484) Direct3D11 vs_5_0 ps_5_0, D3D11)', cores: 16, memory: 16, canvas: 1, tz: 'Europe/Sofia', lang: 'en-US', fonts: ['Arial'], ...over });
const device = (over = {}) => base({ device: { page: pc(), worker: pc(), shared: pc(), layoutFonts: [], sw: { installed: 0 }, ...over } });
const shields = { workers: true, sharedWorkers: true, serviceWorkers: true };

test('workers that tell the same story are fine', () => {
  const r = scoreAudit(device(), ctx({ fakes: true, modules: shields }));
  for (const id of ['worker-canvas', 'worker-webgl', 'worker-fonts', 'shared-worker', 'service-worker', 'layout-fonts']) assert.equal(row(r, id).status, 'ok', id);
});

test('a worker that shows the real device is a mismatch, with a fix', () => {
  const real = pc({ gpu: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 (0x00002507) Direct3D11 vs_5_0 ps_5_0, D3D11)', cores: 20, canvas: 2 });
  const r = scoreAudit(device({ worker: real, shared: real }), ctx({ fakes: true, modules: { ...shields, sharedWorkers: false, serviceWorkers: false } }));
  for (const id of ['worker-canvas', 'worker-webgl', 'shared-worker']) assert.equal(row(r, id).status, 'bad', id);
  assert.match(row(r, 'shared-worker').detail, /RTX 3050.*20 threads/);
  assert.match(row(r, 'shared-worker').fix, /Shared workers shield/);
  assert.equal(row(r, 'service-worker').status, 'warn');
});

test('service workers: an old one is a warning, and nothing is said when nothing is faked', () => {
  assert.match(row(scoreAudit(device({ sw: { installed: 1 } }), ctx({ fakes: true, modules: shields })), 'service-worker').detail, /earlier/);
  assert.equal(row(scoreAudit(device({ sw: { installed: 1 } }), ctx({ fakes: false, modules: shields })), 'service-worker'), undefined);
});

test('audio: changed or unsteady sound is a mismatch, Brave is not judged', () => {
  const sound = (audio, modules = { audio: true }) => row(scoreAudit(device({ audio }), ctx({ modules })), 'audio').status;
  assert.equal(sound({ same: true, exact: true }), 'ok');
  assert.equal(sound({ same: true, exact: true }, { audio: false }), 'info');
  assert.equal(sound({ same: false, exact: true }), 'bad');
  assert.equal(sound({ same: true, exact: false }), 'bad');
  assert.equal(sound({ same: true, exact: false, brave: true }), 'info');
});

test('fonts you installed show up in page text', () => {
  const r = row(scoreAudit(device({ layoutFonts: ['Agency FB', 'Garamond'] }), ctx()), 'layout-fonts');
  assert.equal(r.status, 'warn');
  assert.match(r.detail, /Agency FB, Garamond/);
});

test('the verdict says "Everything matches" only when nothing is off', () => {
  const rows = (...l) => l.map((status) => ({ status }));
  assert.equal(auditVerdict(rows('ok', 'info', 'ok')), 'Everything matches');
  assert.equal(auditVerdict(rows('ok', 'warn')), 'No mismatch, 1 to know');
  assert.equal(auditVerdict(rows('bad', 'warn', 'ok')), '1 mismatch found');
  assert.equal(auditVerdict(rows('bad', 'bad')), '2 mismatches found');
  assert.equal(auditVerdict(rows('info')), 'Nothing to compare here');
});

test('while sites are blocked, a page is compared with the last VPN, not with home', () => {
  const settings = { enabled: true, vpn: { type: 'system', syncTimezone: true, geolocation: 'vpn' }, excludedSites: [], siteRules: {}, modules: {} };
  const state = { settings, geo: { ip: '198.51.100.9', countryCode: 'GR', timezone: 'Europe/Athens' }, vpnGeo: exit, persona: null, real: null };
  assert.equal(auditContext({ ...state, status: { lastVpn: true } }, 'a.test').expectTz, 'Europe/Sofia');
  assert.equal(auditContext({ ...state, status: { lastVpn: false } }, 'a.test').expectTz, 'Europe/Athens');
});
