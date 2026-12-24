// WebGL — vendor/renderer + readPixels noise
function coverWebgl(K) {
  const { cfg, G, M, hookMethod, noisePixels } = K;
  /**
   * Where readPixels put the picture in the page's array: the page can leave room before it, and after
   * every row. Null for a format we don't know. Counted in entries of the array.
   */
  K.packed = (P, native) => {
    const width = rGOPD(P, 'drawingBufferWidth').get;
    const height = rGOPD(P, 'drawingBufferHeight').get;
    const two = P !== (G.WebGLRenderingContext && G.WebGLRenderingContext.prototype);
    const PARTS = { __proto__: null, 0x1903: 1, 0x1906: 1, 0x1907: 3, 0x1908: 4, 0x8227: 2, 0x8228: 2, 0x8D94: 1, 0x8D98: 3, 0x8D99: 4 };
    const SIZES = { __proto__: null, 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140B: 2, 0x8D61: 2 };
    const WHOLE = { __proto__: null, 0x8033: 2, 0x8034: 2, 0x8363: 2, 0x8368: 4, 0x8C3B: 4, 0x8C3E: 4 }; // all parts in one number
    return (gl, args, view) => {
      const get = (what) => rApply(native, gl, [what]);
      const [w, h, format, type] = each([args[2], args[3], args[4], args[5]]);
      const pixel = WHOLE[type] || PARTS[format] * SIZES[type];
      if (!(pixel > 0) || !(w > 0) || !(h > 0)) return null;
      const one = rGet(rGetProto(view), 'BYTES_PER_ELEMENT');
      const align = get(0x0D05);
      const row = (((two && get(0x0D02)) || w) * pixel);
      const stride = row + ((align - (row % align)) % align);
      return {
        __proto__: null,
        from: (args[7] >>> 0) + ((two ? get(0x0D03) * stride + get(0x0D04) * pixel : 0) / one),
        stride: stride / one, rows: h, length: (w * pixel) / one,
        width: get(0x8CA6) ? Infinity : rApply(width, gl, []), height: get(0x8CA6) ? Infinity : rApply(height, gl, []), // of the picture; not known for a texture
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
        hookMethod(P, 'readPixels', (self, args, orig) => {
          for (let i = 0; i < 6 && i < args.length; i++) args[i] = i < 4 ? args[i] | 0 : args[i] >>> 0;
          const r = rApply(orig, self, args);
          const px = args[6];
          if (
            isView(px) && (viewKind(px) === 'Uint8Array' || viewKind(px) === 'Uint8ClampedArray') &&
            args[4] === 0x1908 /* RGBA */ && args[5] === 0x1401 /* UNSIGNED_BYTE */
          ) {
            const box = packed(self, args, px);
            if (box) noisePixels(px, args[2], args[0], args[1], (box.width === Infinity ? args[2] * args[3] : box.width * box.height) > MANY_PIXELS, box);
          }
          return r;
        });
      }
    }
  }
}
