// Canvas 2D / OffscreenCanvas. What a page reads back is either the real picture with a sparse pattern
// in it, the same every time (pixels.js), or with cfg.blank a white one (blank.js).
//
// The pattern only sets last bits, so a script made for it can read past it: it compares the other
// seven, which are the computer's own. It is there for the many scripts that hash what they get.
// The white picture has nothing in it to compare.
function coverCanvas(K) {
  const { cfg, G, M, api, reader, hookMethod, noisePixels, noiseFloatPixels } = K;
  if (M.canvas) {
    const blank = !!cfg.blank;
    const most = blank ? Infinity : MAX_NOISE_PIXELS;
    const C2D = G.CanvasRenderingContext2D && G.CanvasRenderingContext2D.prototype;
    const OC = G.OffscreenCanvas;
    const OC2D = G.OffscreenCanvasRenderingContext2D && G.OffscreenCanvasRenderingContext2D.prototype;
    const HCE = G.HTMLCanvasElement && G.HTMLCanvasElement.prototype;

    const ocGetContext = OC && OC.prototype.getContext;
    const oc2dGetImageData = OC2D && OC2D.getImageData;
    const oc2dPut = OC2D && OC2D.putImageData;
    const oc2dDraw = OC2D && OC2D.drawImage;
    const c2dGetImageData = C2D && C2D.getImageData;
    const c2dPut = C2D && C2D.putImageData;
    const c2dDraw = C2D && C2D.drawImage;
    const c2dStyle = C2D && rGOPD(C2D, 'fillStyle').set;
    const oc2dStyle = OC2D && rGOPD(OC2D, 'fillStyle').set;
    const c2dRect = C2D && C2D.fillRect;
    const oc2dRect = OC2D && OC2D.fillRect;
    const hceGetContext = HCE && HCE.getContext;
    const hceSetW = HCE && rGOPD(HCE, 'width').set;
    const hceSetH = HCE && rGOPD(HCE, 'height').set;
    const hceW = HCE && rGOPD(HCE, 'width').get;
    const hceH = HCE && rGOPD(HCE, 'height').get;
    const ocW = OC && rGOPD(OC.prototype, 'width').get;
    const ocH = OC && rGOPD(OC.prototype, 'height').get;
    const docCreate = G.Document && G.Document.prototype.createElement;
    const doc = G.document;
    const idWidth = reader('ImageData', 'width');
    const idHeight = reader('ImageData', 'height');
    const idData = reader('ImageData', 'data');
    /** The first `n` arguments as numbers. The browser would ask an object for its number again, and could get another. */
    const numbers = (args, n) => {
      for (let i = 0; i < n && i < args.length; i++) if (typeof args[i] !== 'number') args[i] = +args[i];
    };

    // Only "rendered" content gets noise. Solid axis-aligned fills read back exactly on every
    // real GPU, and CreepJS compares drawn fillRect colours with 1px reads, so a canvas that
    // only ever received plain fillRect/putImageData stays exact. Text, curves, images,
    // gradients, shadows and transparency are where real hardware differs: those mark the
    // canvas as noisy. Canvases with a non-2D context (WebGL, bitmaprenderer) always count.
    const { noisy, twoD } = api.family; // canvases (HTML or Offscreen) with such content; with a 2D context
    const c2dCanvas = C2D && rGOPD(C2D, 'canvas').get;
    const oc2dCanvas = OC2D && rGOPD(OC2D, 'canvas').get;
    const canvasOf = (ctx) => {
      try {
        return rApply(c2dCanvas, ctx, []);
      } catch (_) {
        try {
          return rApply(oc2dCanvas, ctx, []);
        } catch (__) {
          return null;
        }
      }
    };
    const markNoisy = (ctx) => {
      const cv = canvasOf(ctx);
      if (cv) wsAdd(noisy, cv);
    };
    const wantsNoise = (cv) => wsHas(noisy, cv) || !wsHas(twoD, cv);
    const RENDER_OPS = ['fillText', 'strokeText', 'drawImage', 'fill', 'stroke', 'drawFocusIfNeeded', 'clip', 'fillTextCluster', 'endLayer', 'drawMesh', 'drawElement', 'drawElementImage'];
    for (const P of each([C2D, OC2D])) {
      if (!P) continue;
      for (const k of each(RENDER_OPS)) {
        if (typeof P[k] === 'function') {
          hookMethod(P, k, (self, args, orig) => {
            const r = rApply(orig, self, args);
            markNoisy(self);
            return r;
          });
        }
      }
      const fsGet = rGOPD(P, 'fillStyle').get;
      const ssGet = rGOPD(P, 'strokeStyle').get;
      const gaGet = rGOPD(P, 'globalAlpha').get;
      const sbGet = rGOPD(P, 'shadowBlur').get;
      const trGet = P.getTransform;
      const fiGet = rGOPD(P, 'filter');
      const coGet = rGOPD(P, 'globalCompositeOperation').get;
      const scGet = rGOPD(P, 'shadowColor').get;
      const part = ObjCreate(null); // of a transformation
      for (const k of each(['a', 'b', 'c', 'd', 'e', 'f'])) part[k] = reader('DOMMatrixReadOnly', k);
      const whole = (n) => n === MathFloor(n);
      const plain = (self, styleGet, args) => {
        const style = rApply(styleGet, self, []);
        if (typeof style !== 'string') return false; // gradient / pattern
        if (fiGet && rApply(fiGet.get, self, []) !== 'none') return false;
        if (blank) { // here every pixel a graphics card has to work out counts: half-covered ones, mixed colours
          if (style[0] !== '#') return false;
          if (rApply(coGet, self, []) !== 'source-over' || rApply(scGet, self, []) !== 'rgba(0, 0, 0, 0)') return false;
          for (let i = 0; i < 4; i++) if (!whole(+args[i])) return false;
          const m = trGet && rApply(trGet, self, []);
          if (!m || !whole(part.a(m)) || !whole(part.d(m)) || !whole(part.e(m)) || !whole(part.f(m))) return false;
        }
        if (rApply(gaGet, self, []) !== 1 || rApply(sbGet, self, []) !== 0) return false;
        if (trGet) {
          const m = rApply(trGet, self, []);
          if (part.b(m) !== 0 || part.c(m) !== 0) return false; // rotated/skewed: anti-aliased edges
        }
        return true;
      };
      // Erasing half a pixel leaves half a colour. Only the white picture is that strict.
      for (const [k, sg] of each([['fillRect', fsGet], ['strokeRect', ssGet], ['clearRect', blank ? () => '#000000' : null]])) {
        if (!sg) continue;
        hookMethod(P, k, (self, args, orig) => {
          numbers(args, 4);
          const r = rApply(orig, self, args);
          if (k === 'strokeRect' || !plain(self, sg, args)) markNoisy(self);
          return r;
        });
      }
    }
    for (const [P, gc] of each([[HCE, hceGetContext], [OC && OC.prototype, ocGetContext]])) {
      if (!P || !gc) continue;
      hookMethod(P, 'getContext', (self, args, orig) => {
        const ctx = rApply(orig, self, args);
        if (ctx && canvasOf(ctx)) wsAdd(twoD, self); // by what it is, not by the name the page gave
        return ctx;
      });
    }

    /**
     * A white canvas as large as `src`. One pixel of `src` goes in first, under the white: if a page may
     * not read it (a picture of another site), it may not read this one either, and gets the same error.
     */
    function blankOf(src, w, h, html) {
      const c = html ? rApply(docCreate, doc, ['canvas']) : new OC(w, h);
      if (html) {
        rApply(hceSetW, c, [w]);
        rApply(hceSetH, c, [h]);
      }
      const cx = rApply(html ? hceGetContext : ocGetContext, c, ['2d']);
      rApply(html ? c2dDraw : oc2dDraw, cx, [src, 0, 0, 1, 1, 0, 0, 1, 1]);
      rApply(html ? c2dStyle : oc2dStyle, cx, ['#fff']);
      rApply(html ? c2dRect : oc2dRect, cx, [0, 0, w, h]);
      return c;
    }
    K.blankOf = blankOf;
    // Make a noised copy of `src` as an HTMLCanvasElement (sync) or OffscreenCanvas.
    function noisedCopyHTML(src, w, h) {
      if (blank) return blankOf(src, w, h, true);
      const c = rApply(docCreate, doc, ['canvas']);
      rApply(hceSetW, c, [w]);
      rApply(hceSetH, c, [h]);
      const cx = rApply(hceGetContext, c, ['2d']);
      rApply(c2dDraw, cx, [src, 0, 0]);
      const id = rApply(c2dGetImageData, cx, [0, 0, w, h]);
      noisePixels(idData(id), w, 0, 0);
      rApply(c2dPut, cx, [id, 0, 0]);
      return c;
    }
    function noisedCopyOffscreen(src, w, h) {
      if (blank) return blankOf(src, w, h, false);
      const c = new OC(w, h);
      const cx = rApply(ocGetContext, c, ['2d']);
      rApply(oc2dDraw, cx, [src, 0, 0]);
      const id = rApply(oc2dGetImageData, cx, [0, 0, w, h]);
      noisePixels(idData(id), w, 0, 0);
      rApply(oc2dPut, cx, [id, 0, 0]);
      return c;
    }

    if (HCE && doc) {
      const exportHook = (self, args, orig) => {
        const w = rApply(hceW, self, []); // validates receiver
        const h = rApply(hceH, self, []);
        if (!w || !h || w * h > most || !wantsNoise(self)) return rApply(orig, self, args);
        let copy;
        try {
          copy = noisedCopyHTML(self, w, h);
        } catch (e) {
          if (blank) throw e;
          return rApply(orig, self, args); // tainted canvas etc. -> native error/behaviour
        }
        return rApply(orig, copy, args);
      };
      hookMethod(HCE, 'toDataURL', exportHook);
      hookMethod(HCE, 'toBlob', exportHook);
    }
    if (OC) {
      hookMethod(OC.prototype, 'convertToBlob', (self, args, orig) => {
        const w = rApply(ocW, self, []);
        const h = rApply(ocH, self, []);
        if (!w || !h || w * h > most || !wantsNoise(self)) return rApply(orig, self, args);
        let copy;
        try {
          copy = noisedCopyOffscreen(self, w, h);
        } catch (e) {
          if (blank) throw e;
          return rApply(orig, self, args);
        }
        return rApply(orig, copy, args);
      });
    }
    const gidHook = (self, args, orig) => {
      numbers(args, 4);
      const id = rApply(orig, self, args);
      const cv = canvasOf(self);
      if (!cv || !wsHas(noisy, cv)) return id;
      const px = idData(id);
      const bytes = viewKind(px) === 'Uint8ClampedArray'; // else numbers from 0 to 1
      const w = idWidth(id);
      if (blank) viewFill(px, bytes ? 255 : 1);
      else if (w * idHeight(id) <= most) (bytes ? noisePixels : noiseFloatPixels)(px, w, args[0] | 0, args[1] | 0);
      return id;
    };
    if (C2D) hookMethod(C2D, 'getImageData', gidHook);
    if (OC2D) hookMethod(OC2D, 'getImageData', gidHook);
  }
}
