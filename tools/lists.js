/**
 * The lists other people make, as they are committed: lib/psl.js and lib/zones-data.js. data/lists-meta.json
 * has the SHA-256 of each and of the download it was made from. The tools that make them write it; the
 * unit tests and the build compare. So a list can't change without a trace, by hand or on the way.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
const META = new URL('data/lists-meta.json', ROOT);
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
/** Git may write other line ends on Windows. */
const ofFile = (name) => sha256(readFileSync(new URL(name, ROOT), 'utf8').replace(/\r\n/g, '\n'));

export function recordList(name, source, download) {
  const meta = JSON.parse(readFileSync(META, 'utf8'));
  meta[name] = { source, sourceSha256: sha256(download), sha256: ofFile(name) };
  writeFileSync(META, JSON.stringify(meta, null, 2) + '\n');
}

/** What's wrong with them, or ''. */
export function checkLists() {
  const meta = JSON.parse(readFileSync(META, 'utf8'));
  for (const name of ['lib/psl.js', 'lib/zones-data.js']) {
    if (!meta[name] || meta[name].sha256 !== ofFile(name)) return `${name} isn't the file its hash is about`;
  }
  return '';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const wrong = checkLists();
  console.log(wrong || 'lists ok');
  process.exit(wrong ? 1 : 0);
}
