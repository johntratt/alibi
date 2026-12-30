import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHeaderRules, buildHeaderRules, buildHintRules, hintsAsked, HINT_RULES, withoutTop } from '../../lib/headers.js';

const persona = { nav: { languages: ['ja-JP', 'ja'], deviceMemory: 8 }, screen: { width: 1920 } };
const settings = (more) => ({ modules: { screen: true }, excludedSites: [], siteRules: {}, ...more });
/** Is `header` changed in a request of this kind, to this site, from a page of that one? */
const changed = (rules, header, type, to, from, top = from) => rules.some((r) => (r.action.requestHeaders || []).some((h) => h.header === header)
  && r.condition.resourceTypes.includes(type) && !(r.condition.excludedRequestDomains || []).includes(to) && !(r.condition.excludedInitiatorDomains || []).includes(from)
  && !(type !== 'main_frame' && (r.condition.excludedTopDomains || []).includes(top)));

test('header rules: every kind of request, once', () => {
  for (const s of [settings(), settings({ excludedSites: ['off.test'], siteRules: { 'a.test': { navigator: false } } })]) {
    const rules = buildHeaderRules(persona, s);
    assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
    const types = rules.filter((r) => (r.action.requestHeaders || []).some((h) => h.header === 'Accept-Language')).flatMap((r) => r.condition.resourceTypes);
    assert.equal(new Set(types).size, types.length);
    for (const t of ['main_frame', 'sub_frame', 'xmlhttprequest', 'image', 'websocket', 'other']) assert.ok(changed(rules, 'Accept-Language', t, 'x.test', 'y.test'), t);
  }
});

test('header rules: a shield turned off for a site is off in its own pages only', () => {
  const rules = buildHeaderRules(persona, settings({ siteRules: { 'a.test': { navigator: false } } }));
  const is = (type, to, from) => changed(rules, 'Accept-Language', type, to, from);
  assert.equal(is('main_frame', 'a.test', 'x.test'), false);
  assert.equal(is('main_frame', 'x.test', 'a.test'), true); // a link from there leads to a page with the shield
  assert.equal(is('sub_frame', 'a.test', 'x.test'), true); // its frame in another site's page has the shield
  assert.equal(is('image', 'a.test', 'x.test'), true);
  assert.equal(is('image', 'x.test', 'a.test'), false);
  // the scripts in a frame go by the site in the address bar, and so do its requests
  assert.equal(changed(rules, 'Accept-Language', 'image', 'x.test', 'a.test', 'x.test'), true);
  assert.equal(changed(rules, 'Accept-Language', 'image', 'x.test', 'x.test', 'a.test'), false);
  // a browser that can't tell what is in the address bar gets rules it knows
  const old = withoutTop(rules);
  assert.ok(old.every((r) => !('excludedTopDomains' in r.condition)));
  assert.equal(changed(old, 'Accept-Language', 'image', 'x.test', 'a.test'), false);
  assert.equal(changed(old, 'Accept-Language', 'main_frame', 'x.test', 'a.test'), true);
});

test('header rules: a site turned off entirely gets the real values in its own pages, and nowhere else', () => {
  const rules = buildHeaderRules(persona, settings({ excludedSites: ['off.test'] }));
  const is = (type, to, from) => changed(rules, 'Accept-Language', type, to, from);
  assert.equal(is('main_frame', 'off.test', 'x.test'), false);
  assert.equal(is('main_frame', 'x.test', 'off.test'), true);
  assert.equal(is('sub_frame', 'off.test', 'x.test'), true); // inside another site it is covered, and its requests say so
  assert.equal(is('image', 'off.test', 'x.test'), true);
  assert.equal(changed(rules, 'Accept-Language', 'image', 'x.test', 'off.test', 'x.test'), true);
  assert.equal(is('sub_frame', 'x.test', 'off.test'), false); // no script is changed in its pages, whoever's frame it is
  assert.equal(is('image', 'x.test', 'off.test'), false);
});

test('header rules: a site can\'t ask the browser to report to it', () => {
  const gone = buildHeaderRules(persona, settings({ excludedSites: ['off.test'] })).filter((r) => r.action.responseHeaders);
  assert.equal(gone.length, 1);
  assert.deepEqual(gone[0].action.responseHeaders.map((h) => `${h.operation} ${h.header}`), ['remove Reporting-Endpoints']);
  assert.deepEqual(Object.keys(gone[0].condition), ['resourceTypes']); // everywhere
});

test('header rules: a browser that doesn\'t know the site in the address bar still gets them', async () => {
  const set = [];
  const before = globalThis.chrome;
  // as Chrome does with a key it doesn't know: it throws at once, there is no promise to be refused
  globalThis.chrome = { declarativeNetRequest: {
    getDynamicRules: async () => [],
    updateDynamicRules: ({ addRules }) => {
      if (addRules.some((r) => 'excludedTopDomains' in r.condition)) throw new TypeError('Unexpected property: \'excludedTopDomains\'.');
      set.push(addRules);
      return Promise.resolve();
    },
  } };
  try {
    await applyHeaderRules(buildHeaderRules(persona, settings({ siteRules: { 'a.test': { navigator: false } } })));
  } finally {
    globalThis.chrome = before;
  }
  assert.equal(set.length, 1);
  assert.equal(changed(set[0], 'Accept-Language', 'image', 'x.test', 'y.test'), true);
  assert.equal(changed(set[0], 'Accept-Language', 'image', 'x.test', 'a.test'), false);
});

test('header rules: with the shield off, the headers say what scripts say', () => {
  const p = { nav: { ...persona.nav, userAgent: 'Mozilla/5.0 (X)', uaData: { platform: 'Linux', platformVersion: '', architecture: 'x86', bitness: '64' } } };
  const names = (navigator) => buildHeaderRules(p, settings({ modules: { screen: true, navigator } })).flatMap((r) => r.action.requestHeaders || []).map((h) => `${h.operation} ${h.header}`);
  assert.deepEqual(names(false), ['remove Device-Memory', 'remove Sec-CH-Device-Memory']);
  assert.ok(names(true).includes('set User-Agent') && names(true).includes('set Accept-Language'));
});

test('header rules: only sites the browser can take go into them', () => {
  for (const r of buildHeaderRules(persona, settings({ excludedSites: ['m\u00fcnchen.de', 'off.test'] }))) {
    for (const k of ['excludedRequestDomains', 'excludedTopDomains']) assert.ok(!r.condition[k] || r.condition[k].join() === 'off.test');
  }
});

test('header rules: what a site has to ask for goes only to the sites that asked', () => {
  const mac = { nav: { userAgent: 'UA', uaData: { platform: 'macOS', platformVersion: '15.1.0', architecture: 'arm', bitness: '64' } }, screen: null };
  const base = buildHeaderRules(mac, settings()).flatMap((r) => r.action.requestHeaders || []);
  for (const h of ['Platform-Version', 'Arch', 'Bitness', 'Model', 'WoW64']) assert.deepEqual(base.filter((x) => x.header === `Sec-CH-UA-${h}`), [{ header: `Sec-CH-UA-${h}`, operation: 'remove' }]);
  assert.deepEqual(hintsAsked('Sec-CH-UA-Arch, sec-ch-ua-platform-version,DPR, Sec-CH-UA'), ['sec-ch-ua-arch', 'sec-ch-ua-platform-version']);
  const asked = { 'https://a.test': ['sec-ch-ua-arch'], 'https://b.test:8443': ['sec-ch-ua-arch', 'sec-ch-ua-platform-version'], 'https://x.off.test': ['sec-ch-ua-arch'], 'https://c.test': [] };
  const rules = buildHintRules(mac, settings({ excludedSites: ['off.test'] }), asked);
  const arch = 'Sec-CH-UA-Arch "arm"';
  const both = `Sec-CH-UA-Platform-Version "15.1.0", ${arch}`;
  assert.deepEqual(rules.map((r) => [r.action.requestHeaders.map((h) => `${h.header} ${h.value}`).join(', '), r.condition.urlFilter, r.condition.initiatorDomains, r.condition.topDomains]), [
    [arch, '|https://a.test/', undefined, undefined], [arch, '|https://a.test/', ['a.test'], ['a.test']],
    [both, '|https://b.test:8443/', undefined, undefined], [both, '|https://b.test:8443/', ['b.test'], ['b.test']]]);
  for (const r of rules) for (const t of ['websocket', 'webtransport']) assert.ok(!r.condition.resourceTypes.includes(t)); // the browser sends none there
  assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
  assert.ok(withoutTop(rules).every((r) => !('topDomains' in r.condition))); // for browsers that don't know it
  assert.ok(rules.every((r) => HINT_RULES.includes(r.id)));
  assert.deepEqual(buildHintRules(null, settings(), asked), []); // Alibi off, or this computer's own system
  assert.deepEqual(buildHintRules(persona, settings(), asked), []);
});
