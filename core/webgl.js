// WebGL — vendor/renderer + readPixels noise
function coverWebgl(K) {
  const { cfg, G, M, hookMethod, noisePixels } = K;
  /**
   * readPixels' arguments, each turned into a number once: an object asked again could give another one.
   * Not those that never are one (1n, a Symbol): the browser refuses them itself, in its own words.
   * Only WebGL 2 has an eighth, where to begin in the array. WebGL 1 doesn't look at it.
   */
  K.readArgs = (args, two) => {
    const never = (v) => typeof v === 'bigint' || typeof v === 'symbol';
    for (let i = 0; i < 6 && i < args.length; i++) {
      if (never(args[i])) return;
      args[i] = i < 4 ? args[i] | 0 : args[i] >>> 0;
    }
    if (two && args.length > 7 && !never(args[7])) args[7] = +args[7];
  };
  /** Where to begin, as the browser counts: a whole number up to 2 ** 64, and from there at 0 again. Infinity is 0 too. */
  const startOf = (n) => {
    if (n - n !== 0) return 0; // also when there is none
    const rest = n % 18446744073709551616;
    const whole = rest < 0 ? -MathFloor(-rest) : MathFloor(rest);
    return whole < 0 ? whole + 18446744073709551616 : whole; // below 0 is past the end of any array
  };
  K.isTwo = (P) => P !== (G.WebGLRenderingContext && G.WebGLRenderingContext.prototype);
  /**
   * Where readPixels put the picture in the page's array: the page can leave room before it, and after
   * every row. Null for a format we don't know, and where the browser refuses and writes nothing: the array
   * is too short, or a buffer of the graphics card is waiting for the picture. Counted in entries of the array.
   */
  K.packed = (P, native) => {
    const width = rGOPD(P, 'drawingBufferWidth').get;
    const height = rGOPD(P, 'drawingBufferHeight').get;
    const two = K.isTwo(P);
    const PARTS = { __proto__: null, 0x1903: 1, 0x1906: 1, 0x1907: 3, 0x1908: 4, 0x8227: 2, 0x8228: 2, 0x8D94: 1, 0x8D98: 3, 0x8D99: 4 };
    const SIZES = { __proto__: null, 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140B: 2, 0x8D61: 2 };
    const WHOLE = { __proto__: null, 0x8033: 2, 0x8034: 2, 0x8363: 2, 0x8368: 4, 0x8C3B: 4, 0x8C3E: 4 }; // all parts in one number
    return (gl, args, view) => {
      const get = (what) => rApply(native, gl, [what]);
      const [w, h, format, type] = each([args[2], args[3], args[4], args[5]]);
      const pixel = WHOLE[type] || PARTS[format] * SIZES[type];
      if (!(pixel > 0) || !(w > 0) || !(h > 0)) return null;
      const one = viewUnit(view);
      const align = get(0x0D05);
      const row = (((two && get(0x0D02)) || w) * pixel);
      const stride = row + ((align - (row % align)) % align);
      if (two && get(0x88ED)) return null;
      const start = two ? startOf(args[7]) : 0;
      const from = start + ((two ? get(0x0D03) * stride + get(0x0D04) * pixel : 0) / one);
      if (!(from + (stride * (h - 1) + w * pixel) / one <= viewLen(view))) return null;
      const other = get(two ? 0x8CAA : 0x8CA6); // read from a texture, say: WebGL 2 can draw to one thing and read another
      return {
        __proto__: null,
        from, stride: stride / one, rows: h, length: (w * pixel) / one,
        width: other ? Infinity : rApply(width, gl, []), height: other ? Infinity : rApply(height, gl, []), // of the picture; not known for a texture
      };
    };
  };
  if (M.webgl) {
    const gpu = cfg.gpu;
    for (const name of each(['WebGLRenderingContext', 'WebGL2RenderingContext'])) {
      const P = G[name] && G[name].prototype;
      if (!P) continue;
      if (gpu) {
        hookMethod(P, 'getParameter', (self, args, orig) => {
          if (args.length) args[0] = args[0] >>> 0; // as the browser reads it: '37446' is this number too
          const r = rApply(orig, self, args);
          if (typeof r === 'string') {
            if (args[0] === 0x9245) return gpu.vendor; // UNMASKED_VENDOR_WEBGL
            if (args[0] === 0x9246) return gpu.renderer; // UNMASKED_RENDERER_WEBGL
          }
          return r;
        });
      }
      if (M.canvas && !cfg.blank) {
        const packed = K.packed(P, P.getParameter);
        const two = K.isTwo(P);
        hookMethod(P, 'readPixels', (self, args, orig) => {
          K.readArgs(args, two);
          const r = rApply(orig, self, args);
          const px = args[6];
          if (
            isView(px) && (viewKind(px) === 'Uint8Array' || viewKind(px) === 'Uint8ClampedArray') &&
            args[4] === 0x1908 /* RGBA */ && args[5] === 0x1401 /* UNSIGNED_BYTE */
          ) {
            const box = packed(self, args, px);
            // Where the size isn't known, every row: going by what is read now, a small read would have the pattern in other rows than a large one.
            if (box) noisePixels(px, args[2], args[0], args[1], box.width !== Infinity && box.width * box.height > MANY_PIXELS, box);
          }
          return r;
        });
      }
    }
  }
}
