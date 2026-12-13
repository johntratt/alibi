import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseCsv, encodeGeoDb, parseZoneTab } from '../../tools/update-geoip.js';
import { parseGeoDb, lookupCountry, locateCountry, zonesFor } from '../../lib/geoip.js';
import { locateOffline } from '../../lib/geo.js';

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
