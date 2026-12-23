// With cfg.blank, every other way a picture gets from the computer to the page: WebGL, WebGPU, video
// frames and streams of a canvas. What is drawn stays visible; only what a page can read is white.
function blankPictures(K) {
  const { cfg, G, hookMethod, hookCtor, then, blankOf } = K;
  if (!cfg.blank || !blankOf) return;

  const white = (view) => (strSlice(viewKind(view), 0, 5) === 'Float' ? 1 : -1); // -1: all bits, in every size of number
  for (const name of each(['WebGLRenderingContext', 'WebGL2RenderingContext'])) {
    const P = G[name] && G[name].prototype;
    if (!P) continue;
    hookMethod(P, 'readPixels', (self, args, orig) => {
      // Zero pixels: the browser checks everything as always, and writes nothing. Reading them and wiping
      // them afterwards isn't enough: a worker can look into shared memory in between. In a buffer of the
      // graphics card nothing changes either, so the page finds there what it put there.
      if (args.length > 3) args[2] = args[3] = 0;
      const r = rApply(orig, self, args);
      const out = args[6];
      if (isView(out) && viewKind(out)) viewFill(out, white(out));
      return r;
    });
  }

  // A shader can also look into a picture and write what it saw into a buffer, without any pixels being
  // read back. So what comes out of a buffer is white too: the real bytes go into memory only we have.
  const GL2 = G.WebGL2RenderingContext && G.WebGL2RenderingContext.prototype;
  if (GL2) {
    hookMethod(GL2, 'getBufferSubData', (self, args, orig) => {
      const out = args[2];
      if (args.length < 3 || !isView(out)) return rApply(orig, self, args); // the browser's own error
      const typed = !!viewKind(out);
      const one = typed ? rGet(rGetProto(out), 'BYTES_PER_ELEMENT') : 1;
      const from = args[3] >>> 0;
      const all = typed ? viewLen(out) : out.byteLength;
      const n = (args[4] >>> 0) || all - from;
      if (!(n >= 0 && from + n <= all)) return rApply(orig, self, [args[0], args[1], new U8(0), 1]); // too long: the error for that
      const r = rApply(orig, self, [args[0], args[1], new U8(typed ? n * one : n)]);
      if (typed) viewFill(out, white(out), from, from + n);
      return r;
    });
    // "Was anything drawn?" asks a shader one yes or no about the picture at a time. Always yes: a game
    // that uses it to leave out what can't be seen then draws a little more.
    hookMethod(GL2, 'getQueryParameter', (self, args, orig) => {
      if (args.length > 1) args[1] = args[1] >>> 0;
      const r = rApply(orig, self, args);
      if (args[1] !== 0x8866) return r; // QUERY_RESULT. The other question is whether it's ready.
      return r === false ? true : r === 0 ? 1 : r;
    });
  }

  // WebGPU can copy any picture into memory a page reads, and compute there. A browser on a computer
  // without a usable graphics card says there is none, so pages expect that answer.
  if (G.GPU) hookMethod(G.GPU.prototype, 'requestAdapter', (self, args, orig) => then(rApply(orig, self, args), () => null));

  const size = (Type, w, h) => {
    const P = G[Type] && G[Type].prototype;
    const gw = P && rGOPD(P, w);
    const gh = P && rGOPD(P, h);
    return gw && gh ? (x) => [rApply(gw.get, x, []), rApply(gh.get, x, [])] : null; // throws for anything else
  };
  const kinds = [size('HTMLCanvasElement', 'width', 'height'), size('OffscreenCanvas', 'width', 'height'), size('ImageBitmap', 'width', 'height'),
    size('HTMLImageElement', 'naturalWidth', 'naturalHeight')];
  const isSvg = G.SVGImageElement && rGOPD(G.SVGImageElement.prototype, 'href').get;
  /** A white picture in place of `src`, or `src` when it is no picture of this kind (a video, bytes). */
  const instead = (src) => {
    for (let i = 0; i < kinds.length; i++) {
      let wh = null;
      try { wh = kinds[i] && kinds[i](src); } catch (_) { /* not one of these */ }
      if (wh) return wh[0] && wh[1] ? blankOf(src, wh[0], wh[1], false) : src;
    }
    if (isSvg) {
      let svg = false;
      try { rApply(isSvg, src, []); svg = true; } catch (_) { /* not one */ }
      if (svg) return blankOf(src, 300, 150, false);
    }
    return src;
  };
  hookCtor(G, 'VideoFrame', {
    construct: (t, args, nt) => {
      if (args.length && args[0] !== null && typeof args[0] === 'object') args[0] = instead(args[0]);
      return rConstruct(t, args, nt);
    },
  });
  const HCE = G.HTMLCanvasElement && G.HTMLCanvasElement.prototype;
  if (HCE) {
    hookMethod(HCE, 'captureStream', (self, args, orig) => {
      const wh = kinds[0](self); // throws what the browser throws for anything that isn't a canvas
      return rApply(orig, wh[0] && wh[1] ? blankOf(self, wh[0], wh[1], true) : self, args);
    });
  }
}
