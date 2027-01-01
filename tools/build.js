/**
 * Package the extension for a GitHub release: dist/alibi-<version>.zip
 * Only the files the browser needs go in the zip (no tests, docs or tools). No dependencies.
 * Usage: node tools/build.js
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname, posix } from 'node:path';
import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync, crc32 } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { bundle, pageCore, OUT, CORE_OUT } from './bundle.js';
import { checkData } from './update-geoip.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FILES = [
  'manifest.json', OUT, 'gap.js', 'ready.js', 'tie.js', 'bridge.js', 'inject.js', 'veil/device.js', 'veil/clock.js', 'veil/place.js', 'veil/blank.js', 'veil/held.js', 'popup.html', 'popup.css', 'popup.js',
  'backup.html', 'backup.js', 'welcome.html', 'welcome.js', 'LICENSE',
];
const DATA = ['data/geoip.bin', 'data/vpn-nets.bin', 'data/geoip-meta.json']; // named: a stray file in there must not ship
export const DIRS = ['icons', '_locales'];

/** The files in lib/ that a page of the extension loads. The background has its own copy in the bundle. */
export function pageModules() {
  const found = new Set();
  const follow = (f) => {
    for (const [, to] of readFileSync(join(ROOT, f), 'utf8').matchAll(/^(?:import|export)\b[^'"]*['"](\.[^'"]+)['"]/gm)) {
      const path = posix.join(posix.dirname(f), to);
      if (!found.has(path)) { found.add(path); follow(path); }
    }
  };
  FILES.filter((f) => f.endsWith('.js') && f !== OUT).forEach(follow);
  return [...found].sort();
}

const walk = (dir) => readdirSync(dir).sort().flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});

/** Minimal ZIP writer (deflate, no zip64): enough for an extension package. */
export function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  // fixed DOS timestamp (1980-01-01) so the same files always give the same zip
  const time = 0;
  const date = (0 << 9) | (1 << 5) | 1;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = deflateRawSync(data, { level: 9 });
    const crc = crc32(data) >>> 0;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0800, 6); // UTF-8 names
    h.writeUInt16LE(8, 8); // deflate
    h.writeUInt16LE(time, 10);
    h.writeUInt16LE(date, 12);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(deflated.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(nameBuf.length, 26);
    h.writeUInt16LE(0, 28);
    locals.push(h, nameBuf, deflated);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt16LE(time, 12);
    c.writeUInt16LE(date, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(deflated.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + deflated.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** What such a zip holds: [{ name, data }]. Only for the ones made above. */
export function unzip(buf) {
  const out = [];
  for (let at = 0; buf.readUInt32LE(at) === 0x04034b50;) {
    const [packed, nameLen] = [buf.readUInt32LE(at + 18), buf.readUInt16LE(at + 26)];
    const from = at + 30 + nameLen;
    out.push({ name: buf.toString('utf8', at + 30, from), data: inflateRawSync(buf.subarray(from, from + packed)) });
    at = from + packed;
  }
  return out;
}

/** The handle for the console and the tests is no part of what ships: with it, the checks of who is asking could be gone around. */
const HANDLE = /^\/\/ For the service-worker console and the end-to-end tests.*\r?\nglobalThis\.alibi = \{.*\};\r?\n/m;
export function withoutHandle(code) {
  const out = code.replace(HANDLE, '');
  if (out === code || out.includes('globalThis.alibi')) throw new Error(`${OUT}: the test handle is still in it`);
  return out;
}

/** The files of the package, as they ship. */
export async function pack() {
  if (bundle().code !== readFileSync(join(ROOT, OUT), 'utf8')) throw new Error(`${OUT} is out of date: run node tools/bundle.js`);
  if (pageCore() !== readFileSync(join(ROOT, CORE_OUT), 'utf8')) throw new Error(`${CORE_OUT} is out of date: run node tools/bundle.js`);
  const paths = [...[...FILES, ...DATA, ...pageModules()].map((f) => join(ROOT, f)), ...DIRS.flatMap((d) => walk(join(ROOT, d)))];
  const wrong = await checkData();
  if (wrong) throw new Error(wrong);
  const missing = paths.filter((p) => !existsSync(p));
  if (missing.length) throw new Error(`missing files: ${missing.join(', ')}`);
  return paths.map((p) => ({ name: relative(ROOT, p).split('\\').join('/'), data: readFileSync(p) }))
    .map((f) => (f.name === OUT ? { ...f, data: Buffer.from(withoutHandle(f.data.toString('utf8'))) } : f));
}

async function main() {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  const files = await pack();
  mkdirSync(join(ROOT, 'dist'), { recursive: true });
  const out = join(ROOT, 'dist', `alibi-${version}.zip`);
  const buf = zip(files);
  const hash = createHash('sha256').update(buf).digest('hex');
  writeFileSync(out, buf);
  writeFileSync(`${out}.sha256`, `${hash}  alibi-${version}.zip\n`);
  console.log(`${relative(ROOT, out)}  (${files.length} files, ${Math.floor(buf.length / 1024)} KB)\nSHA-256 ${hash}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
