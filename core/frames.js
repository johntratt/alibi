// Same-origin frame propagation (synchronous)
function coverFrames(K) {
  const { cfg, G, api, reader, isWorker, log, hookMethod, hookAccessor, then, ErrorC } = K;
  function patchWindow(w) {
    if (!w || w === G || api.off) return;
    try {
      // Most are covered already, and this runs for every element a page adds. The core would find out too, only later.
      if (!api.next && wsHas(api.family.patched, w.Function.prototype)) {
        const refont = wmGet(api.family.refont, w.Function.prototype);
        if (refont) refont();
        return;
      }
      const c = ObjCreate(null);
      c.api = api;
      if (api.next) { // the stand-ins are gone: what this frame would do now
        c.api = api.next.api;
        alibiCore(api.next.cfg, w, c);
        return;
      }
      if (log) c.log = newLog(w);
      if (alibiCore(cfg, w, c) && log) arrPush(api.realms, { __proto__: null, G: w, log: c.log });
    } catch (_) { /* cross-origin or detached */ }
  }
  if (!isWorker && !api.patch) api.patch = patchWindow; // for windows bridge.js finds, see 'adopt'
  const lengthOf = !isWorker && rGOPD(G, 'length'); // a page can put its own `length` on the window
  function patchFrames() {
    let n;
    try {
      n = lengthOf && lengthOf.get ? rApply(lengthOf.get, G, []) : G.length;
    } catch (_) {
      return;
    }
    for (let i = 0; i < n; i++) {
      let w;
      try {
        w = G[i];
      } catch (_) {
        continue;
      }
      // Another site's window: the browser gives no prototype then, and no page can take away its own. Trying to
      // look inside throws an error each time, which made pages with many of these frames slow.
      if (rGetProto(w) === null) continue;
      patchWindow(w);
    }
  }
  if (!isWorker) {
    const after = (self, args, orig) => {
      const r = rApply(orig, self, args);
      patchFrames();
      return r;
    };
    const NP = G.Node && G.Node.prototype;
    const EP = G.Element && G.Element.prototype;
    const DocP = G.Document && G.Document.prototype;
    if (NP) for (const k of each(['appendChild', 'insertBefore', 'replaceChild'])) hookMethod(NP, k, after);
    if (EP) {
      for (const k of each(['append', 'prepend', 'after', 'before', 'replaceWith', 'replaceChildren',
        'insertAdjacentElement', 'insertAdjacentHTML', 'setHTMLUnsafe', 'moveBefore'])) hookMethod(EP, k, after);
      for (const k of each(['innerHTML', 'outerHTML'])) {
        hookAccessor(EP, k, null, (self, v, os) => {
          rApply(os, self, [v]);
          patchFrames();
        });
      }
    }
    // next to a text, a comment or the doctype
    for (const C of each(['CharacterData', 'DocumentType'])) {
      for (const k of each(['after', 'before', 'replaceWith'])) hookMethod(G[C] && G[C].prototype, k, after);
    }
    if (DocP) {
      for (const k of each(['append', 'prepend', 'replaceChildren', 'moveBefore', 'execCommand'])) hookMethod(DocP, k, after);
      // A document that is opened again takes every listener off its window, also ours. Where it's still there, this adds none.
      const opened = (self, args, orig) => {
        const r = after(self, args, orig);
        if (K.hear) K.hear();
        return r;
      };
      for (const k of each(['write', 'writeln'])) hookMethod(DocP, k, opened);
      hookMethod(DocP, 'open', (self, args, orig) => {
        const r = opened(self, args, orig);
        if (args.length > 2) patchWindow(r); // then it's window.open()
        return r;
      });
    }
    // elements that take another one by assignment
    for (const [C, k] of each([['Document', 'body'], ['HTMLTableElement', 'caption'], ['HTMLTableElement', 'tHead'], ['HTMLTableElement', 'tFoot']])) {
      hookAccessor(G[C] && G[C].prototype, k, null, (self, v, os) => {
        rApply(os, self, [v]);
        patchFrames();
      });
    }
    for (const C of each(['HTMLSelectElement', 'HTMLOptionsCollection'])) hookMethod(G[C] && G[C].prototype, 'add', after);
    // Frames in the page's own HTML: the browser calls this before it runs the next script there.
    // A frame's page comes after an empty one, and the browser keeps the window for it, not the document: then once more.
    const MutationC = G.MutationObserver;
    const observe = MutationC && MutationC.prototype.observe;
    const stop = MutationC && MutationC.prototype.disconnect;
    const stateOf = reader('Document', 'readyState');
    let watched = null;
    const watch = () => {
      const now = G.document;
      if (now === watched) return;
      watched = now;
      if (MutationC && stateOf(now) === 'loading') {
        const parsed = new MutationC(patchFrames);
        rApply(observe, parsed, [now, { __proto__: null, childList: true, subtree: true }]);
        docAdd(now, 'DOMContentLoaded', () => { patchFrames(); rApply(stop, parsed, []); }, { __proto__: null, capture: true, once: true });
      }
      // <object>/<embed> load their page later: patch before the page's own load handlers run
      docAdd(now, 'load', patchFrames, true);
    };
    watch();
    wmSet(api.family.rewatch, G.Function.prototype, watch);
    const RangeP = G.Range && G.Range.prototype;
    if (RangeP) for (const k of each(['insertNode', 'surroundContents'])) hookMethod(RangeP, k, after);
    const FragP = G.DocumentFragment && G.DocumentFragment.prototype;
    if (FragP) for (const k of each(['append', 'prepend', 'replaceChildren', 'moveBefore'])) hookMethod(FragP, k, after);
    const ShadowP = G.ShadowRoot && G.ShadowRoot.prototype;
    if (ShadowP) {
      hookMethod(ShadowP, 'setHTMLUnsafe', after);
      hookAccessor(ShadowP, 'innerHTML', null, (self, v, os) => {
        rApply(os, self, [v]);
        patchFrames();
      });
    }
    for (const C of each([G.HTMLIFrameElement, G.HTMLFrameElement, G.HTMLObjectElement])) {
      if (!C) continue;
      hookAccessor(C.prototype, 'contentWindow', (self, og) => {
        const w = rApply(og, self, []);
        patchWindow(w);
        return w;
      });
      hookAccessor(C.prototype, 'contentDocument', (self, og) => {
        const d = rApply(og, self, []);
        if (d) patchWindow(d.defaultView);
        return d;
      });
    }
    hookMethod(findOwner(G, 'open'), 'open', (self, args, orig) => {
      const w = rApply(orig, self, args);
      patchWindow(w);
      return w;
    });
    // the small window that stays on top of the others
    const PIP = G.DocumentPictureInPicture && G.DocumentPictureInPicture.prototype;
    hookMethod(PIP, 'requestWindow', (self, args, orig) => then(rApply(orig, self, args), (w) => {
      patchWindow(w);
      return w;
    }, (e) => { throw scrub(e, ErrorC); }));
    for (const P of each([PIP, G.DocumentPictureInPictureEvent && G.DocumentPictureInPictureEvent.prototype])) {
      hookAccessor(P, 'window', (self, og) => {
        const w = rApply(og, self, []);
        patchWindow(w);
        return w;
      });
    }
  }
}
