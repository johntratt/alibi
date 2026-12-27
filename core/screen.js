// Screen (opt-in) + matchMedia device queries
function coverScreen(K) {
  const { cfg, G, M, isWorker, hookMethod, hookAccessor, spoofGetter } = K;
  const S = cfg.screen;
  if (M.screen && S && G.Screen && !isWorker) {
    let fits = true;
    if (!S.real) try {
      // A maximized window on Windows overhangs the screen by a few pixels (e.g. 1922 on 1920).
      fits = G.outerWidth <= S.width + 64 && G.outerHeight <= S.height + 64;
    } catch (_) { /* ignore */ }
    // Brave answers screen.* from an internal handler that bypasses Screen.prototype (the
    // native getter even rejects window.screen as receiver). Hooks can't win there, and
    // instance-level overrides are flagged by lie detectors, so leave screen to the browser.
    if (fits) {
      try {
        rApply(rGOPD(G.Screen.prototype, 'width').get, G.screen, []);
      } catch (_) {
        fits = false;
      }
    }
    if (fits) {
      const SP = G.Screen.prototype;
      spoofGetter(SP, 'width', S.width);
      spoofGetter(SP, 'height', S.height);
      spoofGetter(SP, 'availWidth', S.availWidth);
      spoofGetter(SP, 'availHeight', S.availHeight);
      if (rGOPD(SP, 'availLeft')) spoofGetter(SP, 'availLeft', S.availLeft);
      if (rGOPD(SP, 'availTop')) spoofGetter(SP, 'availTop', S.availTop);
      spoofGetter(SP, 'colorDepth', S.colorDepth);
      spoofGetter(SP, 'pixelDepth', S.colorDepth);
      spoofGetter(findOwner(G, 'devicePixelRatio'), 'devicePixelRatio', S.dpr);

      const MQL = G.MediaQueryList && G.MediaQueryList.prototype;
      const originalQuery = new WeakMap();
      const TRUE_Q = '(min-width: 0px)';
      const FALSE_Q = '(max-width: 0.001px)';
      const DEV_RE = /\(\s*(min-|max-)?(-webkit-)?(min-|max-)?(device-width|device-height|device-pixel-ratio|resolution|device-aspect-ratio)\s*:\s*([^)]+)\)/gi;
      const cmp = (pref, a, b) => (pref === 'min-' ? a >= b - 1e-6 : pref === 'max-' ? a <= b + 1e-6 : MathAbs(a - b) < 1e-6);
      // In a media query, em and rem are the browser's own font size, whatever the page sets.
      const UNITS = { __proto__: null, px: 1, em: 16, rem: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 4 / 3, pc: 16 };
      const lengthOf = (raw) => {
        const m = reExec(/^([-+]?[\d.]+(?:e[-+]?\d+)?)([a-z]*)$/, raw);
        return m && (UNITS[m[2]] || +m[1] === 0) ? +m[1] * (UNITS[m[2]] || 1) : NaN;
      };
      function evalFeature(pref, feat, raw) {
        raw = strToLower(strTrim(raw));
        if (feat === 'device-width') return cmp(pref, S.width, lengthOf(raw));
        if (feat === 'device-height') return cmp(pref, S.height, lengthOf(raw));
        if (feat === 'device-pixel-ratio') return cmp(pref, S.dpr, parseFloat(raw));
        if (feat === 'resolution') {
          const v = parseFloat(raw);
          const dppx = strSlice(raw, -3) === 'dpi' ? v / 96 : strSlice(raw, -4) === 'dpcm' ? v / 37.7952756 : v;
          return cmp(pref, S.dpr, dppx);
        }
        if (feat === 'device-aspect-ratio') {
          const m = reExec(/^(\d+)\s*\/\s*(\d+)$/, raw);
          return m ? cmp(pref, S.width / S.height, +m[1] / +m[2]) : false;
        }
        return false;
      }
      if (MQL) {
        hookMethod(findOwner(G, 'matchMedia'), 'matchMedia', (self, args, orig) => {
          const q = '' + args[0];
          if (!args.length) return rApply(orig, self, args);
          let rewritten = '';
          let last = 0;
          DEV_RE.lastIndex = 0;
          for (let m = reExec(DEV_RE, q); m; m = reExec(DEV_RE, q)) {
            rewritten += strSlice(q, last, m.index) + (evalFeature(m[1] || m[3] || '', strToLower(m[4]), m[5]) ? TRUE_Q : FALSE_Q);
            last = m.index + m[0].length;
          }
          const mql = rApply(orig, self, [last ? rewritten + strSlice(q, last) : q]);
          if (last) wmSet(originalQuery, mql, q);
          return mql;
        });
        hookAccessor(MQL, 'media', (self, og) => {
          const r = rApply(og, self, []);
          const q = wmGet(originalQuery, self);
          return q === undefined ? r : q;
        });
      }
    }
  }
}
