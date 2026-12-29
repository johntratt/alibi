import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseCsv, encodeGeoDb, parseZoneTab, networksCsv, checkData } from '../../tools/update-geoip.js';
import { rentsServers } from '../../tools/vpn-networks.js';
import { parseGeoDb, lookupCountry, locateCountry, zonesFor } from '../../lib/geoip.js';
import { locateOffline, isIp, echoIp, lookupExit } from '../../lib/geo.js';

const CSV = [
  '1.0.0.0,1.0.0.255,AU',
  '1.0.1.0,1.0.3.255,CN',
  '1.0.4.0,1.0.7.255,CN', // merged with the previous range
  '5.0.0.0,5.0.0.255,BG', // gap 1.0.8.0 - 4.255.255.255 -> no country
  '185.94.192.0,185.94.192.255,BG',
  '2001:200::,2001:200:ffff:ffff:ffff:ffff:ffff:ffff,JP',
  '2a00:1450::,2a00:1450:ffff:ffff:ffff:ffff:ffff:ffff,IE',
  '9.9.9.0,9.9.9.255,ZZ',
].join('\n');

const db = parseGeoDb(encodeGeoDb(parseCsv(CSV)));

test('IPv4 ranges, merging and gaps', () => {
  assert.equal(lookupCountry(db, '1.0.0.7'), 'AU');
  assert.equal(lookupCountry(db, '1.0.2.1'), 'CN');
  assert.equal(lookupCountry(db, '1.0.6.200'), 'CN');
  assert.equal(lookupCountry(db, '1.0.8.0'), null);
  assert.equal(lookupCountry(db, '0.255.255.255'), null);
  assert.equal(lookupCountry(db, '185.94.192.217'), 'BG');
  assert.equal(lookupCountry(db, '185.94.193.1'), null);
  assert.equal(lookupCountry(db, '9.9.9.9'), null, 'ZZ means unknown');
  assert.equal(db.s4.length, 7, 'CN ranges merged, gaps stored');
});

test('IPv6 and IPv4-mapped addresses', () => {
  assert.equal(lookupCountry(db, '2001:200:1:2::5'), 'JP');
  assert.equal(lookupCountry(db, '2a00:1450:4001:82a::200e'), 'IE');
  assert.equal(lookupCountry(db, '2a00:1451::1'), null);
  assert.equal(lookupCountry(db, '::ffff:185.94.192.1'), 'BG');
  assert.equal(lookupCountry(db, 'not an ip'), null);
});

test('zone table parsing', () => {
  const z = parseZoneTab('#c\nBG\t+4241+02319\tEurope/Sofia\nUS\t+404251-0740023\tAmerica/New_York\tEastern (most areas)\n');
  assert.deepEqual(z.BG, [['Europe/Sofia', 42.68, 23.32]]);
  assert.deepEqual(z.US, [['America/New_York', 40.71, -74.01]]);
});

test('single-zone country: exact timezone, no city claimed', () => {
  const p = locateCountry('BG');
  assert.equal(p.timezone, 'Europe/Sofia');
  assert.equal(p.timezoneGuess, false);
  assert.equal(p.city, null);
});

test('zones that show the same time are no guess: nothing to pick', () => {
  for (const cc of ['DE', 'MY', 'UZ']) {
    assert.ok(zonesFor(cc).length > 1, cc);
    assert.equal(locateCountry(cc).timezoneGuess, false, cc);
    assert.equal(locateCountry(cc).city, null, cc);
  }
  assert.equal(locateCountry('DE').timezone, 'Europe/Berlin');
  for (const cc of ['US', 'ES', 'PT', 'AU']) assert.equal(locateCountry(cc).timezoneGuess, true, cc);
});

test('multi-zone country: primary zone is a guess until the user picks a city', () => {
  const guess = locateCountry('US');
  assert.equal(guess.timezone, 'America/New_York');
  assert.equal(guess.timezoneGuess, true);
  const picked = locateCountry('US', 'America/Los_Angeles');
  assert.equal(picked.timezone, 'America/Los_Angeles');
  assert.equal(picked.timezoneGuess, false);
  assert.equal(picked.city, 'Los Angeles');
  assert.equal(zonesFor('RU')[0].zone, 'Europe/Moscow');
});

test('every primary zone exists in the zone table and in Intl', () => {
  for (const cc of ['US', 'CA', 'BR', 'RU', 'AU', 'MX', 'ID', 'KZ', 'ES', 'PT', 'DE', 'UA']) {
    const z = zonesFor(cc);
    assert.ok(z.length > 1, cc);
    assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone: z[0].zone }), z[0].zone);
  }
});

test('offline locate falls back to the echo service country', () => {
  assert.equal(locateOffline(db, '185.94.192.217').countryCode, 'BG');
  const viaLoc = locateOffline(db, '4.4.4.4', { loc: 'GR' });
  assert.equal(viaLoc.countryCode, 'GR');
  assert.equal(viaLoc.source, 'cloudflare');
  assert.equal(locateOffline(null, '4.4.4.4'), null);
  assert.equal(locateOffline(db, '185.94.192.1', { zoneChoice: {} }).timezone, 'Europe/Sofia');
});

const BIN = new URL('../../data/geoip.bin', import.meta.url);
test('bundled database (when built)', { skip: !existsSync(BIN) && 'run npm run geoip first' }, () => {
  const real = parseGeoDb(readFileSync(BIN));
  assert.equal(lookupCountry(real, '8.8.8.8'), 'US');
  assert.ok(real.countries.length > 200);
  assert.ok(real.s4.length > 100000);
});

test('manual exit: country picked by hand, city choice respected, no network', async () => {
  const { manualExit } = await import('../../lib/geo.js');
  const de = manualExit('de');
  assert.equal(de.countryCode, 'DE');
  assert.equal(de.timezone, 'Europe/Berlin');
  assert.equal(de.provider, 'manual');
  assert.equal(de.ip, '');
  assert.equal(manualExit('US', { US: 'America/Denver' }).timezone, 'America/Denver');
  assert.throws(() => manualExit(''), /Pick a country/);
});

test('networks that rent out servers count, home providers don\'t', () => {
  const is = (description, category = 'hosting', handle = '') => rentsServers({ description, category, handle });
  for (const n of ['M247 Europe SRL', 'Datacamp Limited', 'PacketHub S.A.', 'tzulo inc.', '31173 Services AB', 'Private Layer INC', 'Example Hosting GmbH', 'Cloudflare Inc.']) assert.equal(is(n), true, n);
  // all of these carry the label "hosting" in the source
  for (const n of ['V tal', 'XFERA Moviles S.A.', 'TELEFONICA BRASIL S.A', 'CenturyLink Communications LLC', 'Airtel Networks Limited', 'Charter Communications LLC', 'ALARES INTERNET S/A', 'Example Cloud Broadband Ltd']) assert.equal(is(n), false, n);
  assert.equal(is('WideOpenWest Finance LLC', 'hosting', 'WOW-CLOUD'), false, 'only the handle says cloud');
  assert.equal(is('Some Cloud ISP', 'isp'), false);
  assert.equal(is('University Hosting', 'education_research'), false);
  assert.equal(is('Realcloud OU', 'business'), true);
  const csv = networksCsv('1.0.0.0,1.0.0.255,1,"A"\n1.0.1.0,1.0.1.255,2,"B, Ltd."\n2001:db8::,2001:db8:ffff:ffff:ffff:ffff:ffff:ffff,1,"A"', [{ asn: 1, metadata: { description: 'M247', category: 'hosting' } }, { asn: 2, metadata: { description: 'Home Telecom', category: 'isp' } }]);
  const nets = parseGeoDb(encodeGeoDb(parseCsv(csv)));
  assert.equal(lookupCountry(nets, '1.0.0.9'), 'VP');
  assert.equal(lookupCountry(nets, '1.0.1.9'), null);
  assert.equal(lookupCountry(nets, '2001:db8:5::1'), 'VP');
});

test('the tables that ship are the ones their hashes are about', async () => {
  assert.equal(await checkData(), '');
});

/** Run `fn` while every request gets this answer. */
async function answered(answer, fn) {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, o) => { asked.push({ url: String(url), ...o }); return answer(String(url)); };
  try { return { result: await fn().catch((e) => e), asked }; } finally { globalThis.fetch = real; }
}

test('isIp: addresses only', () => {
  for (const ip of ['1.2.3.4', '255.255.255.255', '2001:db8::1', '::1', '::ffff:1.2.3.4']) assert.equal(isIp(ip), true, ip);
  for (const ip of ['', null, undefined, 5, {}, ['1.2.3.4'], '1.2.3', '1.2.3.256', '1.2.3.4 ', '1.2.3.4]/x', 'abc', ':', '2001:db8::1]/@x', '2001:db8:::1', '<b>1.2.3.4</b>', `${'1:'.repeat(60)}1`]) assert.equal(isIp(ip), false, String(ip));
});

test('IP echo: an answer that is no address counts as none, and the next service is asked', async () => {
  const { result, asked } = await answered((url) => (/ipify/.test(url) ? Response.json({ ip: '203.0.113.7' }) : new Response('ip=<html>\nloc=DE\n')), () => echoIp());
  assert.equal(result.ip, '203.0.113.7');
  assert.equal(result.via, 'ipify');
  for (const a of asked) assert.deepEqual([a.redirect, a.credentials, a.referrerPolicy], ['error', 'omit', 'no-referrer']);
  const none = await answered(() => new Response('<html>Welcome to the hotel</html>'), () => echoIp());
  assert.ok(none.result instanceof Error);
  const odd = await answered(() => new Response('ip=203.0.113.7\nloc=<i>\n'), () => echoIp());
  assert.equal(odd.result.loc, null);
});

test('online lookup: an answer without a real address is refused; without a country, the bundled table is asked', async () => {
  const good = { success: true, ip: '203.0.113.7', country_code: 'NL', city: 'Amsterdam', latitude: 52, longitude: 5, timezone: { id: 'Europe/Amsterdam' } };
  assert.equal((await answered(() => Response.json(good), () => lookupExit('ipwhois'))).result.countryCode, 'NL');
  assert.ok((await answered(() => Response.json({ ...good, ip: 'x' }), () => lookupExit('ipwhois'))).result instanceof Error);
  // refusing these would block the sites of somebody whose VPN is on
  const table = readFileSync(new URL('../../data/geoip.bin', import.meta.url));
  const answer = (more) => (url) => (url.startsWith('ext:') ? new Response(table) : Response.json({ ...good, ...more }));
  const was = globalThis.chrome;
  globalThis.chrome = { runtime: { getURL: (f) => `ext:${f}` } };
  try {
    for (const cc of ['<b>', undefined, null]) {
      const { result } = await answered(answer({ ip: '185.94.192.217', country_code: cc }), () => lookupExit('ipwhois'));
      assert.deepEqual([result.ip, result.countryCode], ['185.94.192.217', 'BG'], String(cc));
    }
    assert.equal((await answered(answer({ country_code: undefined }), () => lookupExit('ipwhois'))).result.countryCode, ''); // in no table either
  } finally { globalThis.chrome = was; }
});

test('a server that starts to answer and never finishes doesn\'t hold the check up', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, { signal }) => new Response(new ReadableStream({ start: (c) => signal.addEventListener('abort', () => c.error(new Error('aborted'))) }));
  const alive = setInterval(() => {}, 100);
  try {
    const got = await Promise.race([echoIp(50).catch((e) => e.message), new Promise((r) => { setTimeout(r, 3000, 'still waiting'); })]);
    assert.match(got, /cloudflare: aborted; ipify: aborted/);
  } finally { globalThis.fetch = real; clearInterval(alive); }
});

test('an IPv4 address written as IPv6 is that IPv4 address', async () => {
  for (const ip of ['::ffff:203.0.113.7', '::FFFF:cb00:7107', '0:0:0:0:0:ffff:203.0.113.7']) {
    assert.equal((await answered(() => new Response(`ip=${ip}\nloc=DE\n`), () => echoIp())).result.ip, '203.0.113.7', ip);
  }
});
