/**
 * The font Alibi puts in place of one that a page shouldn't find: valid, and without a single character.
 * core/fonts.js has it as text (BLANK); test/unit/fonts.test.js checks that it is this one.
 *   node tools/blank-font.js   prints it
 */
import { pathToFileURL } from 'node:url';

export function blankFont() {
  const u16 = (...n) => Buffer.concat(n.map((x) => { const b = Buffer.alloc(2); b.writeUInt16BE(x & 0xffff); return b; }));
  const u32 = (...n) => Buffer.concat(n.map((x) => { const b = Buffer.alloc(4); b.writeUInt32BE(x >>> 0); return b; }));
  const EM = 1000;
  const tables = {
    'OS/2': Buffer.concat([u16(4, EM, 400, 5, 0), Buffer.alloc(48), Buffer.from('    '), u16(64, 0xffff, 0xffff, 800, -200, 0, 800, 200), Buffer.alloc(8), u16(0, 0, 0, 32, 0)]),
    // Windows, Unicode; format 4 with nothing but the entry that ends the list
    cmap: Buffer.concat([u16(0, 1, 3, 1), u32(12), u16(4, 24, 0, 2, 2, 0, 0, 0xffff, 0, 0xffff, 1, 0)]),
    glyf: u32(0),
    head: Buffer.concat([u16(1, 0, 1, 0), u32(0, 0x5f0f3cf5), u16(0, EM), Buffer.alloc(16), u16(0, 0, 0, 0, 0, 8, 2, 0, 0)]),
    hhea: u16(1, 0, 800, -200, 0, EM, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1),
    hmtx: u16(EM, 0),
    loca: u16(0, 0),
    maxp: u16(1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0),
    name: u16(0, 0, 6),
    post: Buffer.concat([u32(0x30000), Buffer.alloc(28)]),
  };
  const names = Object.keys(tables);
  const sum = (b) => { let s = 0; const p = Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]); for (let i = 0; i < p.length; i += 4) s = (s + p.readUInt32BE(i)) >>> 0; return s; };
  let at = 12 + names.length * 16;
  let head = 0;
  const list = [];
  const body = [];
  for (const n of names) {
    const t = tables[n];
    list.push(Buffer.from(n, 'latin1'), u32(sum(t), at, t.length));
    if (n === 'head') head = at;
    const padded = Buffer.concat([t, Buffer.alloc((4 - (t.length % 4)) % 4)]);
    body.push(padded);
    at += padded.length;
  }
  const font = Buffer.concat([u32(0x10000), u16(names.length, 128, 3, names.length * 16 - 128), ...list, ...body]);
  font.writeUInt32BE((0xb1b0afba - sum(font)) >>> 0, head + 8);
  return font;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(blankFont().toString('base64'));
