/**
 * Release notes for a version from CHANGELOG.md, with install steps on top.
 * Usage: node tools/release-notes.js <version> > notes.md
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function releaseNotes(changelog, v) {
  const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`^## ${esc}\\s*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(changelog);
  const notes = m ? m[1].trim() : `Alibi ${v}`;
  return `**Install:** download \`alibi-${v}.zip\` below, unzip it, open \`chrome://extensions\` ` +
    '(or `brave://extensions`), turn on Developer mode, click **Load unpacked** and pick the ' +
    "unzipped folder. Then turn on **Allow User Scripts** on Alibi's Details page.\n\n" + notes;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const v = process.argv[2] || process.env.VERSION;
  if (!v) throw new Error('usage: node tools/release-notes.js <version>');
  process.stdout.write(releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), v));
}
