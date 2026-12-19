import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundle, onlyCode, OUT } from '../../tools/bundle.js';

const ROOT = new URL('../..', import.meta.url);
const project = (files) => {
  const dir = mkdtempSync(join(tmpdir(), 'alibi-bundle-'));
  mkdirSync(join(dir, 'lib'));
  for (const [name, src] of Object.entries(files)) writeFileSync(join(dir, name), src);
  return dir;
};

test('the background the browser loads is one file, made from the sources as they are', () => {
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', ROOT), 'utf8'));
  assert.equal(manifest.background.service_worker, OUT);
  const { code, files } = bundle();
  assert.equal(readFileSync(new URL(OUT, ROOT), 'utf8'), code, 'run node tools/bundle.js');
  assert.ok(files.includes('background.js') && files.includes('lib/connection.js'));
  assert.doesNotMatch(code, /^\s*(import|export)\b/m);
});

test('modules come in the order they are evaluated: what is imported first', () => {
  const dir = project({
    'background.js': "import { b } from './lib/b.js';\nimport { a } from './lib/a.js';\nconsole.log(a, b);\n",
    'lib/a.js': 'export const a = 1;\n',
    'lib/b.js': "import { a } from './a.js';\nexport const b = a + 1;\n",
  });
  assert.deepEqual(bundle(dir).files, ['lib/a.js', 'lib/b.js', 'background.js']);
});

test('it refuses what it would have to guess about', () => {
  const refuses = (files, re) => assert.throws(() => bundle(project(files)), re);
  refuses({ 'background.js': "import { a } from './lib/a.js';\nconst x = 2;\n", 'lib/a.js': 'export const a = 1;\nconst x = 1;\n' }, /declared in both/);
  refuses({ 'background.js': "import { a as b } from './lib/a.js';\n", 'lib/a.js': 'export const a = 1;\n' }, /renamed imports/);
  refuses({ 'background.js': "import x from './lib/a.js';\n", 'lib/a.js': 'export default 1;\n' }, /doesn't handle/);
  refuses({ 'background.js': "import { a } from './lib/a.js';\n", 'lib/a.js': 'const a = 1;\nexport { a };\n' }, /only "export/);
  // background uses the browser's "status"; a module declaring its own would take its place
  refuses({ 'background.js': "import { a } from './lib/a.js';\nconsole.log(status);\n", 'lib/a.js': 'export const a = 1;\nconst status = 2;\n' }, /uses "status" without importing it/);
});

test('names in strings, comments, regular expressions and template text are not code', () => {
  assert.equal(onlyCode('a = "q" + `x${q + `y${z}`}w` // q\n/* q */ r').replace(/\s+/g, ' ').trim(), 'a = + q + z r');
  assert.equal(onlyCode('x = a / b / c; m = /^[A-Z]\\/q/.exec(s); return /A/;').replace(/\s+/g, ' ').trim(), 'x = a / b / c; m = .exec(s); return ;');
  const dir = project({
    'background.js': "import { a } from './lib/a.js';\nconst t = `status: ${a}`; // status\nconst r = /status/;\n",
    'lib/a.js': 'export const a = 1;\nconst status = 2;\n',
  });
  assert.doesNotThrow(() => bundle(dir));
});
