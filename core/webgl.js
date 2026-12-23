// WebGL — vendor/renderer + readPixels noise
function coverWebgl(K) {
  const { cfg, G, M, hookMethod, noisePixels } = K;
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
        hookMethod(P, 'readPixels', (self, args, orig) => {
          for (let i = 0; i < 6 && i < args.length; i++) args[i] = i < 4 ? args[i] | 0 : args[i] >>> 0;
          const r = rApply(orig, self, args);
          const px = args[6];
          if (
            isView(px) && (viewKind(px) === 'Uint8Array' || viewKind(px) === 'Uint8ClampedArray') &&
            args[4] === 0x1908 /* RGBA */ && args[5] === 0x1401 /* UNSIGNED_BYTE */ &&
            (args[2] * args[3]) <= MAX_NOISE_PIXELS
          ) {
            noisePixels(px, args[2], args[0], args[1]);
          }
          return r;
        });
      }
    }
  }
}
