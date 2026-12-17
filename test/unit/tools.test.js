import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateRawSync, crc32 } from 'node:zlib';
import { zip } from '../../tools/build.js';
import { releaseNotes } from '../../tools/release-notes.js';

test('zip: entries can be read back', () => {
  const files = [{ name: 'a.txt', data: Buffer.from('hello alibi') }, { name: 'lib/b.js', data: Buffer.from('x'.repeat(500)) }];
  const z = zip(files);
  assert.equal(z.readUInt32LE(z.length - 22), 0x06054b50);
  assert.equal(z.readUInt16LE(z.length - 12), 2);
  let o = 0;
  for (const f of files) {
    assert.equal(z.readUInt32LE(o), 0x04034b50);
    const size = z.readUInt32LE(o + 18);
    const nameLen = z.readUInt16LE(o + 26);
    assert.equal(z.toString('utf8', o + 30, o + 30 + nameLen), f.name);
    const data = inflateRawSync(z.subarray(o + 30 + nameLen, o + 30 + nameLen + size));
    assert.deepEqual(data, f.data);
    assert.equal(z.readUInt32LE(o + 14), crc32(f.data) >>> 0);
    o += 30 + nameLen + size;
  }
});

test('release notes: the version section, with install steps', () => {
  const log = '# Changelog\n\n## Unreleased\n- UNRELEASED-ITEM\n\n## 1.3.0\n\nFirst release.\n- a\n\n## 1.2.0\n- OLDER-ITEM\n';
  const n = releaseNotes(log, '1.3.0');
  assert.match(n, /^\*\*Install:\*\* download `alibi-1\.3\.0\.zip`/);
  assert.match(n, /First release\.\n- a$/);
  assert.doesNotMatch(n, /OLDER-ITEM|UNRELEASED-ITEM/);
  assert.match(releaseNotes(log, '9.9.9'), /Alibi 9\.9\.9$/);
  assert.match(releaseNotes('## 2.0.0\nlast section', '2.0.0'), /last section$/);
});

test('the proxy setting is only ever read', () => {
  const src = readFileSync(new URL('../../background.js', import.meta.url), 'utf8');
  assert.ok(src.includes('chrome.proxy.settings.get'));
  assert.ok(!/chrome\.proxy\.settings\.(set|clear)/.test(src));
  assert.match(readFileSync(new URL('../../PRIVACY.md', import.meta.url), 'utf8'), /`proxy` \| Only to notice/);
});
