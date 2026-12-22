// Hashing. Everything made up for a site hangs on its key: a page that knows this code and sees what
// comes out must not be able to work out the key, and with it the rest.
function hashStr(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= strCharCodeAt(s, i);
    h = MathImul(h, 0x01000193);
  }
  return h >>> 0;
}
/**
 * HalfSipHash-2-4 of three 32-bit numbers (RFC-style little endian, 12 bytes) under a 64-bit key: a
 * keyed hash made for short inputs. Up to 2.2.0 this was a 32-bit mixer; a page found the key of its
 * site in about two seconds by trying all of them.
 */
function keyedHash(key) {
  const k0 = key[0] | 0;
  const k1 = key[1] | 0;
  return (a, b, c) => {
    let v0 = k0;
    let v1 = k1;
    let v2 = k0 ^ 0x6c796765;
    let v3 = k1 ^ 0x74656462;
    for (let i = 0; i < 6; i++) { // three words, the length, and twice the end
      const m = i === 0 ? a | 0 : i === 1 ? b | 0 : i === 2 ? c | 0 : 0x0c000000;
      if (i === 4) v2 ^= 0xff;
      if (i < 4) v3 ^= m;
      for (let r = 0; r < 2; r++) {
        v0 = (v0 + v1) | 0; v1 = (v1 << 5) | (v1 >>> 27); v1 ^= v0; v0 = (v0 << 16) | (v0 >>> 16);
        v2 = (v2 + v3) | 0; v3 = (v3 << 8) | (v3 >>> 24); v3 ^= v2;
        v0 = (v0 + v3) | 0; v3 = (v3 << 7) | (v3 >>> 25); v3 ^= v0;
        v2 = (v2 + v1) | 0; v1 = (v1 << 13) | (v1 >>> 19); v1 ^= v2; v2 = (v2 << 16) | (v2 >>> 16);
      }
      if (i < 4) v0 ^= m;
    }
    return (v1 ^ v3) >>> 0;
  };
}
// What a number is for comes first, so that no two uses ever ask the same question.
const FOR_PLACE = 1, FOR_PIXEL = 2, FOR_SOUND = 3, FOR_RECT = 4, FOR_SPOT = 5, FOR_DEVICE = 6, FOR_GROUP = 7;
/** 64 hex digits for a text, like the browser's own device ids. */
function hex64(keyed, use, str) {
  const h = hashStr(str);
  let out = '';
  for (let i = 0; i < 8; i++) out += strPad(keyed(use | (i << 8), h, str.length).toString(16), 8, '0');
  return out;
}
