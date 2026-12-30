// Canvas 2D / OffscreenCanvas. What a page reads back is either the real picture with a sparse pattern
// in it, the same every time (pixels.js), or with cfg.blank a white one (blank.js).
//
// The pattern only sets last bits, so a script made for it can read past it: it compares the other
// seven, which are the computer's own. It is there for the many scripts that hash what they get.
// The white picture has nothing in it to compare.
function coverCanvas(K) {
  const { cfg, G, M, api, reader, hookMethod, tidied, noisePixels, noiseFloatPixels } = K;
  if (M.canvas) {
    const blank = !!cfg.blank;
    const most = blank ? Infinity : MAX_NOISE_PIXELS;
    const isBig = (w, h) => w * h > MANY_PIXELS;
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
    const c2dAttributes = C2D && C2D.getContextAttributes;
    const oc2dAttributes = OC2D && OC2D.getContextAttributes;
    if (c2dAttributes) wmSet(api.family.formats, C2D, c2dAttributes);
    if (oc2dAttributes) wmSet(api.family.formats, OC2D, oc2dAttributes);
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
    // Only for the pattern: with "Never share" every canvas is white. A page can draw with the methods of
    // a window that has an Alibi of its own (a popup it cut off from itself), and nobody here is told.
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
    const wantsNoise = (cv) => blank || wsHas(noisy, cv) || !wsHas(twoD, cv);
    const RENDER_OPS = ['fillText', 'strokeText', 'drawImage', 'fill', 'stroke', 'drawFocusIfNeeded', 'clip', 'fillTextCluster', 'endLayer', 'drawMesh', 'drawElement', 'drawElementImage'];
    for (const P of each([C2D, OC2D])) {
      if (!P || blank) continue;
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
      const part = ObjCreate(null); // of a transformation
      for (const k of each(['b', 'c'])) part[k] = reader('DOMMatrixReadOnly', k);
      const plain = (self, styleGet) => {
        const style = rApply(styleGet, self, []);
        if (typeof style !== 'string') return false; // gradient / pattern
        if (fiGet && rApply(fiGet.get, self, []) !== 'none') return false;
        if (rApply(gaGet, self, []) !== 1 || rApply(sbGet, self, []) !== 0) return false;
        if (trGet) {
          const m = rApply(trGet, self, []);
          if (part.b(m) !== 0 || part.c(m) !== 0) return false; // rotated/skewed: anti-aliased edges
        }
        return true;
      };
      for (const [k, sg] of each([['fillRect', fsGet], ['strokeRect', ssGet]])) {
        hookMethod(P, k, (self, args, orig) => {
          const r = rApply(orig, self, args);
          if (k === 'strokeRect' || !plain(self, sg)) markNoisy(self);
          return r;
        });
      }
    }
    for (const [P, gc] of each([[HCE, hceGetContext], [OC && OC.prototype, ocGetContext]])) {
      if (!P || !gc || blank) continue;
      hookMethod(P, 'getContext', (self, args, orig) => {
        const ctx = rApply(orig, self, args);
        if (ctx && canvasOf(ctx)) {
          wsAdd(twoD, self); // by what it is, not by the name the page gave
          // The first time in a window: a page can use another window's function itself, and the browser would crash at ours.
          const own = rGetProto(ctx);
          if (!wsHas(api.family.asked, own)) {
            wsAdd(api.family.asked, own);
            try {
              formatOf(self, gc);
            } catch (_) { /* not needed now */ }
          }
        }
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
    /** In place of a canvas without a size: the page's own could get one, and a picture, while the browser reads the rest. */
    function emptyOf(html) {
      if (!html) return new OC(0, 0);
      const c = rApply(docCreate, doc, ['canvas']);
      rApply(hceSetW, c, [0]);
      return c;
    }
    K.emptyOf = emptyOf;
    /** Wide colours and 16 bits stay what they are in the copy: options for its context and for reading its pixels. */
    // Asked with the function of the window the canvas is from: the browser crashes when another window's was the first.
    function formatOf(src, getContext) {
      if (!wsHas(twoD, src)) return { __proto__: null };
      const ctx = rApply(getContext, src, ['2d']);
      const attributes = wmGet(api.family.formats, rGetProto(ctx));
      if (!attributes) return { __proto__: null };
      const a = rApply(attributes, ctx, []);
      return { __proto__: null, colorSpace: a.colorSpace, colorType: a.colorType, pixelFormat: a.colorType === 'float16' ? 'rgba-float16' : 'rgba-unorm8' };
    }
    // Make a noised copy of `src` as an HTMLCanvasElement (sync) or OffscreenCanvas.
    function noisedCopyHTML(src, w, h) {
      if (blank) return blankOf(src, w, h, true);
      const c = rApply(docCreate, doc, ['canvas']);
      rApply(hceSetW, c, [w]);
      rApply(hceSetH, c, [h]);
      const as = formatOf(src, hceGetContext);
      const cx = rApply(hceGetContext, c, ['2d', as]);
      rApply(c2dDraw, cx, [src, 0, 0]);
      const id = rApply(c2dGetImageData, cx, [0, 0, w, h, as]);
      const px = idData(id);
      (viewKind(px) === 'Uint8ClampedArray' ? noisePixels : noiseFloatPixels)(px, w, 0, 0, isBig(w, h));
      rApply(c2dPut, cx, [id, 0, 0]);
      return c;
    }
    function noisedCopyOffscreen(src, w, h) {
      if (blank) return blankOf(src, w, h, false);
      const c = new OC(w, h);
      const as = formatOf(src, ocGetContext);
      const cx = rApply(ocGetContext, c, ['2d', as]);
      rApply(oc2dDraw, cx, [src, 0, 0]);
      const id = rApply(oc2dGetImageData, cx, [0, 0, w, h, as]);
      const px = idData(id);
      (viewKind(px) === 'Uint8ClampedArray' ? noisePixels : noiseFloatPixels)(px, w, 0, 0, isBig(w, h));
      rApply(oc2dPut, cx, [id, 0, 0]);
      return c;
    }

    if (HCE && doc) {
      const exportHook = (at) => (self, args, orig) => {
        rApply(hceW, self, []); // validates receiver
        if (at === 1 && typeof args[0] !== 'function') return rApply(orig, self, args); // the browser's own error
        // Read before anything else: asking for it runs code of the page, which can still change the canvas.
        if (args[at] !== undefined) args[at] = '' + args[at];
        const w = rApply(hceW, self, []);
        const h = rApply(hceH, self, []);
        if (!w || !h || w * h > most || !wantsNoise(self)) return rApply(orig, blank ? emptyOf(true) : self, args);
        let copy;
        try {
          copy = noisedCopyHTML(self, w, h);
        } catch (e) {
          if (blank) throw e;
          return rApply(orig, self, args); // tainted canvas etc. -> native error/behaviour
        }
        return rApply(orig, copy, args);
      };
      hookMethod(HCE, 'toDataURL', exportHook(0));
      hookMethod(HCE, 'toBlob', exportHook(1));
    }
    if (OC) {
      hookMethod(OC.prototype, 'convertToBlob', (self, args, orig) => {
        try {
          rApply(ocW, self, []);
        } catch (_) {
          return tidied(rApply(orig, self, args)); // the browser's own answer: a promise that fails
        }
        const given = args[0];
        if (given !== null && (typeof given === 'object' || typeof given === 'function')) { // read first, as above
          const options = ObjCreate(null);
          const quality = given.quality;
          if (quality !== undefined) options.quality = +quality;
          const type = given.type;
          if (type !== undefined) options.type = '' + type;
          args[0] = options;
        }
        const w = rApply(ocW, self, []);
        const h = rApply(ocH, self, []);
        if (!w || !h || w * h > most || !wantsNoise(self)) return tidied(rApply(orig, blank ? emptyOf(false) : self, args));
        let copy;
        try {
          copy = noisedCopyOffscreen(self, w, h);
        } catch (e) {
          if (blank) throw e;
          return tidied(rApply(orig, self, args));
        }
        return tidied(rApply(orig, copy, args));
      });
    }
    const either = (html, off) => (cv) => {
      try {
        return rApply(html, cv, []);
      } catch (_) {
        return rApply(off, cv, []);
      }
    };
    const widthOf = either(hceW || ocW, ocW);
    const heightOf = either(hceH || ocH, ocH);
    const gidHook = (self, args, orig) => {
      numbers(args, 4);
      const id = rApply(orig, self, args);
      const cv = canvasOf(self);
      if (!blank && (!cv || !wsHas(noisy, cv))) return id;
      const px = idData(id);
      const bytes = viewKind(px) === 'Uint8ClampedArray'; // else numbers from 0 to 1
      // A negative size goes left and up from there.
      const corner = (at, size) => (at | 0) + ((size | 0) < 0 ? size | 0 : 0);
      if (blank) viewFill(px, bytes ? 255 : 1);
      else (bytes ? noisePixels : noiseFloatPixels)(px, idWidth(id), corner(args[0], args[2]), corner(args[1], args[3]), isBig(widthOf(cv), heightOf(cv)));
      return id;
    };
    if (C2D) hookMethod(C2D, 'getImageData', gidHook);
    if (OC2D) hookMethod(OC2D, 'getImageData', gidHook);
  }
}
