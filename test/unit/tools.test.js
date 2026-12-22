import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateRawSync, crc32 } from 'node:zlib';
import { zip } from '../../tools/build.js';
import { releaseNotes } from '../../tools/release-notes.js';
import { checkLists } from '../../tools/lists.js';
import { withoutComments } from '../../tools/bundle.js';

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

test('the lists other people make are the files their hashes are about', () => {
  assert.equal(checkLists(), '');
});

test('everything that is fetched to build and test has one exact version', () => {
  const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
  assert.match(read('.node-version'), /^\d+\.\d+\.\d+\s*$/);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.dependencies, undefined); // the extension itself has none
  for (const [name, v] of Object.entries(pkg.devDependencies)) assert.match(v, /^\d+\.\d+\.\d+$/, name);
  for (const [name, p] of Object.entries(JSON.parse(read('package-lock.json')).packages)) if (name) assert.match(p.integrity || '', /^sha512-/, name);
  for (const f of ['ci', 'release']) {
    const yml = read(`.github/workflows/${f}.yml`);
    for (const [, use] of yml.matchAll(/uses: (\S+)/g)) assert.match(use, /@[0-9a-f]{40}$/, use);
    assert.ok(!/node-version:/.test(yml), f);
  }
});

test('comments go, everything else stays', () => {
  const src = "const a = 'http://x'; // gone\n/* gone\n too */\nconst b = `//${a /* gone */}/*`;\n\nconst c = /\\/\\/[/*]/; // gone\nconst d = 4 / 2; // 'gone'\n";
  assert.equal(withoutComments(src), "const a = 'http://x';\nconst b = `//${a           }/*`;\nconst c = /\\/\\/[/*]/;\nconst d = 4 / 2;");
  assert.throws(() => withoutComments('const a = `one\ntwo`;'), /several lines/);
});
