// Fingerprinting detector — counts what the page reads and what it got back
function countReads(K) {
  const { tidied, G, api, M, isWorker, hookMethod, hookAccessor, NAVP } = K;
  // Pure pass-through wrappers stacked on top of the modules above (so the "returned" value is
  // what Alibi answered). Nothing leaves the page: the extension asks for the counters when it
  // wants to show them.
  if (M.detect !== false && !isWorker) {
    const counters = api.counters;
    const MAX_KEYS = 200;
    const MAX_ROOM = 24_000; // characters of names and values in all: the page chooses some of them
    const numToString = uncurry(Number.prototype.toString);
    const short = (v) => {
      const t = typeof v;
      if (t === 'string') return strSlice(v, 0, 90);
      if (t === 'number' || t === 'boolean' || v === null || v === undefined) return '' + v;
      if (isView(v)) return 'array';
      return 'object';
    };
    const note = (cat, label, val) => {
      if (api.paused) return; // Alibi's own check is reading
      const key = short(label);
      let c = counters[cat];
      if (!c) {
        c = ObjCreate(null);
        c.n = 0;
        c.k = 0;
        c.keys = ObjCreate(null);
        c.ret = ObjCreate(null);
        counters[cat] = c;
      }
      c.n++;
      if (c.keys[key] === undefined) {
        const got = val === undefined ? '' : short(val);
        const size = key.length + got.length;
        if (c.k >= MAX_KEYS || api.noted + size > MAX_ROOM) return;
        api.noted += size;
        c.k++;
        c.keys[key] = 0;
        if (val !== undefined) c.ret[key] = got;
      }
      c.keys[key]++;
    };
    /** `number`: the first argument is one. Turned into it once, here: an object asked again could give another. */
    const passMethod = (P, k, cat, label, valueOf, number) => {
      if (P && rGOPD(P, k) && typeof rGOPD(P, k).value === 'function') {
        hookMethod(P, k, (self, args, orig) => {
          if (number && args.length) args[0] = args[0] >>> 0;
          const r = rApply(orig, self, args);
          note(cat, label ? label(self, args, r) : k, valueOf ? valueOf(self, args, r) : undefined);
          return /^(?:convertToBlob|startRendering|queryLocalFonts)$/.test(k) ? tidied(r) : r;
        });
      }
    };
    const passGetter = (P, k, cat) => {
      const d = P && rGOPD(P, k);
      if (d && typeof d.get === 'function') {
        hookAccessor(P, k, (self, og) => {
          const r = rApply(og, self, []);
          note(cat, k, r);
          return r;
        });
      }
    };
    const canvasNote = M.canvas ? 'per-site pattern' : 'browser pixels';
    const CP = (n) => G[n] && G[n].prototype;
    for (const [P, ks] of each([
      [CP('HTMLCanvasElement'), ['toDataURL', 'toBlob']],
      [CP('CanvasRenderingContext2D'), ['getImageData']],
      [CP('OffscreenCanvas'), ['convertToBlob']],
      [CP('OffscreenCanvasRenderingContext2D'), ['getImageData']],
    ])) {
      for (const k of ks) passMethod(P, k, 'canvas', null, () => canvasNote);
    }
    for (const name of each(['WebGLRenderingContext', 'WebGL2RenderingContext'])) {
      const P = CP(name);
      passMethod(P, 'getParameter', 'webgl', (self, args) => {
        const p = args[0];
        return p === 0x9245 ? 'UNMASKED_VENDOR' : p === 0x9246 ? 'UNMASKED_RENDERER' : '0x' + numToString(p, 16);
      }, (self, args, r) => (args[0] === 0x9246 || args[0] === 0x9245 ? r : undefined), true);
      passMethod(P, 'getSupportedExtensions', 'webgl');
      passMethod(P, 'getShaderPrecisionFormat', 'webgl');
    }
    passMethod(CP('OfflineAudioContext'), 'startRendering', 'audio', null, () => (M.audio ? 'per-site noise' : 'real audio'));
    passMethod(CP('BaseAudioContext'), 'createDynamicsCompressor', 'audio');
    passMethod(CP('BaseAudioContext'), 'createOscillator', 'audio');
    const fontGet = CP('CanvasRenderingContext2D') && rGOPD(CP('CanvasRenderingContext2D'), 'font');
    passMethod(CP('CanvasRenderingContext2D'), 'measureText', 'fonts', (self) => 'measure ' + rApply(fontGet.get, self, []));
    passMethod(CP('FontFaceSet'), 'check', 'fonts', (self, args) => 'check ' + short(args[0]));
    if (G.queryLocalFonts) passMethod(findOwner(G, 'queryLocalFonts'), 'queryLocalFonts', 'fonts');
    if (NAVP) {
      for (const k of each(['userAgent', 'appVersion', 'platform', 'language', 'languages', 'hardwareConcurrency', 'deviceMemory',
        'plugins', 'mimeTypes', 'maxTouchPoints', 'vendor', 'webdriver', 'doNotTrack', 'cookieEnabled', 'connection',
        'pdfViewerEnabled', 'userAgentData', 'mediaDevices', 'keyboard', 'gpu'])) passGetter(NAVP, k, 'navigator');
    }
    const SCP = CP('Screen');
    if (SCP) for (const k of each(['width', 'height', 'availWidth', 'availHeight', 'availLeft', 'availTop', 'colorDepth', 'pixelDepth', 'orientation'])) passGetter(SCP, k, 'screen');
    passGetter(findOwner(G, 'devicePixelRatio'), 'devicePixelRatio', 'screen');
  }
}
