import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteOf } from '../../lib/site.js';

// examples from https://publicsuffix.org/list/ and its test data
for (const [host, site] of Object.entries({
  'www.example.com': 'example.com', 'example.com': 'example.com', com: 'com', localhost: 'localhost', '': '',
  'a.b.example.co.uk': 'example.co.uk', 'shop.example.com.au': 'example.com.au',
  'www.user.github.io': 'user.github.io', 'a.pages.dev': 'a.pages.dev', 'x.a.pages.dev': 'a.pages.dev',
  'b.c.kobe.jp': 'b.c.kobe.jp', 'a.b.c.kobe.jp': 'b.c.kobe.jp', 'www.city.kobe.jp': 'city.kobe.jp',
  'b.test.ck': 'b.test.ck', 'www.www.ck': 'www.ck', 'a.b.ide.kyoto.jp': 'b.ide.kyoto.jp',
  'www.example.xn--55qx5d.cn': 'example.xn--55qx5d.cn', 'x.unlisted-tld': 'x.unlisted-tld', 'y.x.unlisted-tld': 'x.unlisted-tld',
  '192.168.1.1': '192.168.1.1', '[2001:db8::1]': '[2001:db8::1]', 'WWW.Example.COM': 'example.com', 'www.example.com.': 'example.com',
})) test(`site of "${host}"`, () => assert.equal(siteOf(host), site));
