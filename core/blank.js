// With cfg.blank, every other way a picture gets from the computer to the page: WebGL, WebGPU, video
// frames and streams of a canvas. What is drawn stays visible; only what a page can read is white.
function blankPictures(K) {
  const { cfg, G, reader, hookMethod, hookCtor, blankOf, emptyOf, packed, readArgs, isTwo } = K;
  if (!cfg.blank || !blankOf) return;

  // -1: all bits, in every size of number. Only a "clamped" array makes 0 of that.
  const white = (view) => (strSlice(viewKind(view), 0, 5) === 'Float' ? 1 : viewKind(view) === 'Uint8ClampedArray' ? 255 : -1);
  for (const name of each(['WebGLRenderingContext', 'WebGL2RenderingContext'])) {
    const P = G[name] && G[name].prototype;
    if (!P) continue;
    const placeOf = packed(P, P.getParameter);
    hookMethod(P, 'readPixels', (self, args, orig) => {
      readArgs(args, isTwo(P));
      const out = args[6];
      const seen = isView(out) && !!viewKind(out);
      const box = seen ? placeOf(self, args, out) : null;
      // Zero pixels: the browser checks everything as always, and writes nothing. Reading them and wiping
      // them afterwards isn't enough: a worker can look into shared memory in between. In a buffer of the
      // graphics card nothing changes either, so the page finds there what it put there.
      if (args.length > 3) args[2] = args[3] = 0;
      const r = rApply(orig, self, args);
      if (box) {
        const n = viewLen(out);
        for (let i = 0, at = box.from; i < box.rows && at < n; i++, at += box.stride) viewFill(out, white(out), at, at + box.length);
      }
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
      const one = typed ? viewUnit(out) : 1;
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
  // The browser isn't even asked: it looks for a `then` in what it found before anybody gets that, and a page
  // can put one on Object.prototype.
  const isGpu = reader('GPU', 'wgslLanguageFeatures');
  if (isGpu) {
    const PromiseC = G.Promise;
    const answer = PromiseC.resolve;
    hookMethod(G.GPU.prototype, 'requestAdapter', (self, args, orig) => {
      try {
        isGpu(self);
      } catch (_) {
        return rApply(orig, self, args); // the browser's own error
      }
      return rApply(answer, PromiseC, [null]);
    });
  }

  const docCreate = G.Document && G.Document.prototype.createElement;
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
      if (wh && wh[0] && wh[1]) return blankOf(src, wh[0], wh[1], false);
      if (wh) return i === 2 ? src : i === 3 ? rApply(docCreate, G.document, ['img']) : emptyOf(false); // 2: closed for good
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
      return rApply(orig, wh[0] && wh[1] ? blankOf(self, wh[0], wh[1], true) : emptyOf(true), args);
    });
  }
}
