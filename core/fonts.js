// Fonts — only a stock install's fonts (plus the page's web fonts) can be found
function coverFonts(K) {
  const { cfg, G, M, reader, isWorker, hookMethod, hookAccessor, hookCtor, then } = K;
  // Covers canvas text (the font setter), FontFace local() sources and queryLocalFonts().
  // Text measured in the page layout still uses real fonts: hiding them there would change how
  // every page looks.
  const FC = cfg.fonts;
  if (M.fonts && FC && FC.allow) {
    const allowSet = ObjCreate(null);
    for (let i = 0; i < FC.allow.length; i++) allowSet[FC.allow[i]] = 1;
    const prefixes = FC.prefixes || [];
    const hide = FC.hide || []; // installed fonts a stock system doesn't have
    const hideSet = ObjCreate(null);
    for (let i = 0; i < hide.length; i++) hideSet[strToLower(hide[i])] = 1;
    const GENERIC = ObjCreate(null);
    for (const g of each(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif',
      'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong', '-apple-system', 'blinkmacsystemfont', 'inherit', 'initial'])) GENERIC[g] = 1;
    // "Segoe UI Semibold", "Sitka Text": a stock family plus style words
    const STYLE = ObjCreate(null);
    for (const w of each(['thin', 'hairline', 'extralight', 'ultralight', 'light', 'semilight', 'regular', 'normal', 'book', 'medium',
      'semibold', 'demibold', 'demi', 'bold', 'extrabold', 'ultrabold', 'heavy', 'black', 'italic', 'oblique', 'narrow',
      'condensed', 'semicondensed', 'extended', 'small', 'text', 'subheading', 'heading', 'display', 'banner', 'variable',
      'caption', 'mono', 'ui'])) STYLE[w] = 1;
    // One stand-in for each hidden name. The browser keeps the font through save() and restore(), so what it says
    // then has to lead back to the name the page set.
    const standIns = ObjCreate(null);
    let standInCount = 0;
    const missing = (name) => standIns[name] || (standIns[name] = `"alibi-missing-font-${++standInCount}"`);
    const FFS = G.FontFaceSet && G.FontFaceSet.prototype;
    const ffsForEach = FFS && FFS.forEach;
    const familyGet = G.FontFace && rGOPD(G.FontFace.prototype, 'family');
    const fontSet = isWorker ? G.fonts : G.document && G.document.fonts;
    const blanks = new WeakSet(); // Alibi's own entries in document.fonts, see below
    const unquote = (s) => {
      s = strTrim(s);
      const c = strSlice(s, 0, 1);
      return (c === '"' || c === "'") && strSlice(s, -1) === c ? strSlice(s, 1, -1) : s;
    };
    const webFont = (name) => {
      if (!fontSet || !ffsForEach || !familyGet) return false;
      let hit = false;
      try {
        rApply(ffsForEach, fontSet, [(ff) => {
          if (!hit && !wsHas(blanks, ff) && strToLower(unquote(rApply(familyGet.get, ff, []))) === name) hit = true;
        }]);
      } catch (_) { /* ignore */ }
      return hit;
    };
    const fontAllowed = (raw) => {
      const name = strToLower(unquote(raw));
      if (!name || GENERIC[name] || allowSet[name]) return true;
      if (hideSet[name]) return webFont(name); // "Arial Narrow" is an added font, not a style of Arial
      for (let i = 0; i < prefixes.length; i++) if (strSlice(name, 0, prefixes[i].length) === prefixes[i]) return true;
      const parts = strSplit(name, ' ');
      while (parts.length > 1 && STYLE[parts[parts.length - 1]]) {
        parts.length--;
        if (allowSet[arrJoin(parts, ' ')]) return true;
      }
      return webFont(name);
    };
    // Families of a canonical canvas font string ("italic bold 12px Foo, serif"), commas outside quotes.
    const SIZE_RE = /^(.*?\d*\.?\d+px(?:\s*\/\s*\S+)?\s+)(.+)$/;
    const maskFont = (canon) => {
      const m = reExec(SIZE_RE, canon);
      if (!m) return null;
      const fams = [];
      let cur = '';
      let q = '';
      const list = m[2];
      for (let i = 0; i < list.length; i++) {
        const ch = list[i];
        if (q) {
          if (ch === q) q = '';
        } else if (ch === '"' || ch === "'") q = ch;
        else if (ch === ',') {
          arrPush(fams, cur);
          cur = '';
          continue;
        }
        cur += ch;
      }
      arrPush(fams, cur);
      let changed = false;
      for (let i = 0; i < fams.length; i++) {
        if (!fontAllowed(fams[i])) {
          fams[i] = missing(fams[i]);
          changed = true;
        }
      }
      return changed ? m[1] + arrJoin(fams, ', ') : null;
    };

    // Canvas: draw and measure with the masked font, but report the font the page set.
    const shown = new WeakMap(); // ctx -> { maskedCanon: requestedCanon }
    for (const name of each(['CanvasRenderingContext2D', 'OffscreenCanvasRenderingContext2D'])) {
      const P = G[name] && G[name].prototype;
      const d = P && rGOPD(P, 'font');
      if (!d || !d.get || !d.set) continue;
      hookAccessor(P, 'font', (self, og) => {
        const cur = rApply(og, self, []);
        const map = wmGet(shown, self);
        return map && map[cur] !== undefined ? map[cur] : cur;
      }, (self, v, os) => {
        rApply(os, self, [v]);
        const canon = rApply(d.get, self, []);
        const masked = maskFont(canon);
        if (masked === null) return;
        rApply(os, self, [masked]);
        const now = rApply(d.get, self, []);
        let map = wmGet(shown, self);
        if (!map) {
          map = ObjCreate(null);
          wmSet(shown, self, map);
        }
        map[now] = canon;
      });
    }

    // Text in the page layout: an installed font is out of reach, but a web font with the same name
    // goes first. One that covers no character leaves the text to the next font in the list, exactly
    // like a font that isn't installed. The page doesn't see these entries in document.fonts.
    // It has to be a real font (made by tools/blank-font.js): one that can't be loaded would answer check() and
    // load() differently from a font that isn't there, and name itself in a `loadingerror`.
    if (!isWorker && hide.length && fontSet && FFS && G.FontFace) {
      const FF = G.FontFace;
      const ffsAdd = FFS.add;
      const BLANK = 'AAEAAAAKAIAAAwAgT1MvMiW9JqQAAACsAAAAYGNtYXAADAAmAAABDAAAACRnbHlmAAAAAAAAATAAAAAEaGVhZF8TQOUAAAE0AAAANmhoZWEDIgMiAAABbAAAACRobXR4A+gAAAAAAZAAAAAEbG9jYQAAAAAAAAGUAAAABG1heHAAAgABAAABmAAAACBuYW1lAAYAAAAAAbgAAAAGcG9zdAADAAAAAAHAAAAAIAAEA+gBkAAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgICAgAED/////AyD/OAAAAyAAyAAAAAAAAAAAAAAAAAAAACAAAAAAAAEAAwABAAAADAAEABgAAAACAAIAAAAA//8AAP//AAEAAAAAAAAAAQAAAAEAAI21yJtfDzz1AAAD6AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAgAAAAAAAAABAAADIP84AAAD6AAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQPoAAAAAAAAAAEAAAABAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAYAAAADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
      const bin = atob_(BLANK);
      const bytes = new U8(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = strCharCodeAt(bin, i);
      const mine = [];
      for (let i = 0; i < hide.length; i++) {
        try {
          const ff = new FF(hide[i], bytes, { __proto__: null, unicodeRange: 'U+10FFFD' });
          rApply(ffsAdd, fontSet, [ff]);
          wsAdd(blanks, ff);
          arrPush(mine, ff);
        } catch (_) { /* a name CSS can't write */ }
      }
      hookAccessor(FFS, 'size', (self, og) => {
        const n = rApply(og, self, []);
        return self === fontSet ? n - mine.length : n;
      });
      hookMethod(FFS, 'load', (self, args, orig) => then(rApply(orig, self, args), (list) => arrFilter(list, (ff) => !wsHas(blanks, ff))));
      hookMethod(FFS, 'forEach', (self, args, orig) => {
        const cb = args[0];
        if (typeof cb !== 'function') return rApply(orig, self, args);
        return rApply(orig, self, [function (v, k, s) { if (!wsHas(blanks, v)) rApply(cb, this, [v, k, s]); }, args[1]]);
      });
      hookMethod(FFS, 'clear', (self, args, orig) => {
        const r = rApply(orig, self, args);
        if (self === fontSet) for (let i = 0; i < mine.length; i++) rApply(ffsAdd, fontSet, [mine[i]]);
        return r;
      });
      hookMethod(rGetProto(rApply(FFS.values, fontSet, [])), 'next', (iter, args, next) => {
        for (;;) {
          const r = rApply(next, iter, args);
          if (!r || r.done || !wsHas(blanks, isArray(r.value) ? r.value[0] : r.value)) return r;
        }
      });
    }

    // FontFace('X', 'local("Some Installed Font")') resolves only for stock fonts.
    if (G.FontFace) {
      // as the browser reads it: any case, comments, letters written as \6c, and an end that is missing
      const LOCAL_RE = /local\((?:\s|\/\*[^]*?\*\/)*(["']?)([^"')]*)(?:\1|$)(?:\s|\/\*[^]*?\*\/)*(?:\)|$)/gi;
      const ESCAPE_RE = /\\(?:([0-9a-f]{1,6})\s?|([^]))/gi;
      const COMMENT_RE = /\/\*[^]*?\*\//g;
      const replaced = (re, s, by) => {
        let out = '';
        let last = 0;
        re.lastIndex = 0;
        for (let m; (m = reExec(re, s)); last = m.index + m[0].length) out += strSlice(s, last, m.index) + by(m);
        return out + strSlice(s, last);
      };
      const letter = (m) => {
        const n = m[1] ? parseHex(m[1], 16) : 0;
        return m[1] ? (n > 0 && n <= 0x10ffff ? fromCodePoint(n) : '\ufffd') : m[2];
      };
      const maskSrc = (given) => {
        if (given === undefined || typeof given === 'symbol' || isView(given) || isBuffer(given)) return given; // no text: the font itself, or an error
        let src = '' + given;
        if (strIndexOf(src, '\\') >= 0) {
          const read = replaced(ESCAPE_RE, src, letter);
          LOCAL_RE.lastIndex = 0;
          if (reExec(LOCAL_RE, read)) src = read;
        }
        let out = '';
        let last = 0;
        LOCAL_RE.lastIndex = 0;
        let m;
        while ((m = reExec(LOCAL_RE, src))) {
          const name = strTrim(m[1] ? m[2] : replaced(COMMENT_RE, m[2], () => ' '));
          const ok = fontAllowed(name) || fontAllowed(arrJoin(strSplit(name, '-'), ' '));
          out += strSlice(src, last, m.index) + (ok ? m[0] : 'local("alibi-missing-font")');
          last = m.index + m[0].length;
        }
        return last ? out + strSlice(src, last) : src;
      };
      hookCtor(G, 'FontFace', {
        construct: (t, args, nt) => rConstruct(t, args.length < 2 ? args : [args[0], maskSrc(args[1]), args[2]], nt),
      });
    }

    // queryLocalFonts(): drop what a stock install wouldn't list.
    const qlfOwner = G.queryLocalFonts && findOwner(G, 'queryLocalFonts');
    const familyOf = reader('FontData', 'family');
    if (qlfOwner && familyOf) {
      hookMethod(qlfOwner, 'queryLocalFonts', (self, args, orig) => then(rApply(orig, self, args), (list) => {
        const out = [];
        for (let i = 0; i < list.length; i++) if (fontAllowed(familyOf(list[i]))) arrPush(out, list[i]);
        return out;
      }));
    }
  }
}
