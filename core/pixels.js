// The pattern that goes into pictures a page reads back.
function pixelNoise(K) {
  const { keyed } = K;
  // Idempotent: every decision depends only on bits we never modify (the upper 7 bits of RGB
  // and alpha), and the chosen LSB is SET, not flipped. Reading, repainting and reading again
  // (CreepJS / TZP "canvas noise" test) therefore returns identical pixels, like real hardware.
  // Each decision uses only the pixel's absolute position and its own upper bits, never its
  // neighbours, so a 1px read, a sub-rect read and a full read always agree.
  /**
   * `big`: the picture (not just this part of it) has many pixels, see MANY_PIXELS.
   * `box`: where in `data` the picture is, when it isn't all of it (see packed() in webgl.js).
   */
  function noisePixels(data, width, x0, y0, big, box) {
    const n = isView(data) ? viewLen(data) : data.length;
    if (!width) return;
    const from = box ? box.from : 0;
    const stride = box ? box.stride : width * 4;
    const rows = box ? box.rows : n / stride;
    let four = -1; // one answer covers four pixels next to each other
    let place = 0;
    for (let r = 0; r < rows; r++) {
      const y = y0 + r;
      if (big && (y & 7)) continue;
      if (box && (y < 0 || y >= box.height)) continue; // outside the picture: the browser left that alone
      let i = from + r * stride;
      if (i >= n) return;
      four = -1;
      for (let x = x0; x < x0 + width; x++, i += 4) {
        if (data[i + 3] !== 255) continue; // blank/semi-transparent: premultiplication would not round-trip
        if (box && (x < 0 || x >= box.width)) continue;
        if (four === -1 || x >> 2 !== four) {
          four = x >> 2;
          place = keyed(FOR_PLACE, four, y);
        }
        // One pixel in eight is a candidate; about half of them change. Up to 2.2.0 it was one in 43:
        // a short text then came back unchanged, as the computer's own, on one site in 20.
        if (((place >>> ((x & 3) * 8)) & 0xff) > 31) continue;
        const v = ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) & 0xfefefe;
        const h = keyed(FOR_PIXEL | (v << 8), x, y);
        const c = (h >>> 8) % 3;
        data[i + c] = (data[i + c] & 0xfe) | ((h >>> 12) & 1); // set (not flip) the LSB
      }
    }
  }

  // Same noise for getImageData(…, { pixelFormat: 'rgba-float16' }): values are 0…1 instead of
  // 0…255. Decisions use the 8-bit value, so both formats tell the same story about a pixel.
  function noiseFloatPixels(data, width, x0, y0, big) {
    const px = [0, 0, 0, 255];
    const n = viewLen(data);
    for (let i = 0; i < n; i += 4) {
      const p = i >> 2;
      if (data[i + 3] !== 1 || (big && ((y0 + ((p / width) | 0)) & 7))) continue;
      let ok = true;
      for (let c = 0; c < 3; c++) {
        px[c] = MathFloor(data[i + c] * 255 + 0.5);
        if (!(px[c] >= 0 && px[c] <= 255)) ok = false; // outside sRGB: no 8-bit counterpart
      }
      if (!ok) continue;
      const r = px[0], g = px[1], b = px[2];
      noisePixels(px, 1, x0 + (p % width), y0 + ((p / width) | 0));
      const c = px[0] !== r ? 0 : px[1] !== g ? 1 : px[2] !== b ? 2 : -1;
      if (c < 0) continue;
      const old = c === 0 ? r : c === 1 ? g : b;
      const v = data[i + c];
      // An 8-bit canvas reads back as exactly n/255; keep the extra precision of a float canvas.
      data[i + c] = MathAbs(v - old / 255) < 0.00025 ? px[c] / 255 : v + (px[c] - old) / 255;
    }
  }
  K.noisePixels = noisePixels;
  K.noiseFloatPixels = noiseFloatPixels;
}
