/**
 * Render Alibi's icon (same geometry as icons/icon.svg) to PNGs, with no dependencies.
 * Usage: node tools/make-icons.js [outDir=icons]
 */
import { writeFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { fileURLToPath } from 'node:url';

function cubic(p0, p1, p2, p3, n = 24) {
  const pts = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    pts.push([
      u ** 3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t ** 3 * p3[0],
      u ** 3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t ** 3 * p3[1],
    ]);
  }
  return pts;
}

// Shield: M64 16 L101 29.5 V59 C101 84 86 102 64 112 C42 102 27 84 27 59 V29.5 Z
const SHIELD = [[64, 16], [101, 29.5], [101, 59],
  ...cubic([101, 59], [101, 84], [86, 102], [64, 112]),
  ...cubic([64, 112], [42, 102], [27, 84], [27, 59]),
  [27, 29.5]];

// Mask: M33 54 C38 44 51 44 64 51 C77 44 90 44 95 54 C99 62 96 72 87 74 C78 76 71 70 64 67
//       C57 70 50 76 41 74 C32 72 29 62 33 54 Z
const MASK = [[33, 54]];
for (const seg of [[[33, 54], [38, 44], [51, 44], [64, 51]], [[64, 51], [77, 44], [90, 44], [95, 54]],
  [[95, 54], [99, 62], [96, 72], [87, 74]], [[87, 74], [78, 76], [71, 70], [64, 67]],
  [[64, 67], [57, 70], [50, 76], [41, 74]], [[41, 74], [32, 72], [29, 62], [33, 54]]]) MASK.push(...cubic(...seg));

function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inRrect(x, y, r = 28, w = 128) {
  if (x < 0 || y < 0 || x > w || y > w) return false;
  const cx = Math.min(Math.max(x, r), w - r);
  const cy = Math.min(Math.max(y, r), w - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function inEllipse(x, y, cx, cy, rx, ry, deg) {
  const a = (-deg * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  const u = dx * Math.cos(a) - dy * Math.sin(a);
  const v = dx * Math.sin(a) + dy * Math.cos(a);
  return (u / rx) ** 2 + (v / ry) ** 2 <= 1;
}

const hexrgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const BG0 = hexrgb('#5b86ff');
const BG1 = hexrgb('#2f45d6');
const MK0 = hexrgb('#3a5cf0');
const MK1 = hexrgb('#2a3fc9');
const WHITE = [255, 255, 255];

function sample(x, y) {
  if (!inRrect(x, y)) return null;
  if (inEllipse(x, y, 49, 60, 8.5, 5.5, -8) || inEllipse(x, y, 79, 60, 8.5, 5.5, 8)) return WHITE;
  if (inPoly(x, y, MASK)) return lerp(MK0, MK1, Math.min(1, Math.max(0, (y - 44) / 32)));
  if (inPoly(x, y, SHIELD)) return WHITE;
  return lerp(BG0, BG1, (x + y) / 256);
}

// Python's round(): halves go to the even neighbour (keeps the PNGs identical to the old tool's)
function roundEven(v) {
  const f = Math.floor(v);
  const d = v - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

export function renderPixels(n) {
  const ss = n <= 32 ? 6 : 4;
  const scale = 128 / n;
  const raw = Buffer.alloc(n * (n * 4 + 1));
  let o = 0;
  for (let py = 0; py < n; py++) {
    raw[o++] = 0; // filter: none
    for (let px = 0; px < n; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const c = sample((px + (sx + 0.5) / ss) * scale, (py + (sy + 0.5) / ss) * scale);
          if (c) {
            r += c[0];
            g += c[1];
            b += c[2];
            a += 1;
          }
        }
      }
      if (a) {
        raw[o++] = roundEven(r / a);
        raw[o++] = roundEven(g / a);
        raw[o++] = roundEven(b / a);
        raw[o++] = roundEven((255 * a) / (ss * ss));
      } else o += 4;
    }
  }
  return raw;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

export function renderPng(n) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(n, 0);
  ihdr.writeUInt32BE(n, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(renderPixels(n), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] || 'icons';
  for (const n of [16, 32, 48, 128]) {
    writeFileSync(`${out}/icon-${n}.png`, renderPng(n));
    console.log('wrote', n);
  }
}
