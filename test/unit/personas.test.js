import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localeForCountry } from '../../lib/personas.js';
import { ZONES } from '../../lib/zones-data.js';

test('country locales are valid tags Chrome can format with', () => {
  let n = 0;
  for (const cc of Object.keys(ZONES)) {
    const loc = localeForCountry(cc);
    if (!loc) continue;
    n++;
    assert.deepEqual(Intl.getCanonicalLocales(loc), [loc], `${cc}: ${loc} is not canonical`);
    assert.ok(Intl.DateTimeFormat.supportedLocalesOf([loc]).length, `${cc}: ${loc} not supported`);
    assert.equal(new Intl.Locale(loc).maximize().region, cc, `${cc}: ${loc} names another country`);
  }
  assert.ok(n >= 140, `only ${n} countries have a locale`);
});
