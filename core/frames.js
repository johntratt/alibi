// Same-origin frame propagation (synchronous)
function coverFrames(K) {
  const { cfg, G, api, isWorker, log, hookMethod, hookAccessor } = K;
  function patchWindow(w) {
    if (!w || w === G) return;
    try {
      const c = ObjCreate(null);
      c.api = api;
      if (api.next) { // the stand-ins are gone: what this frame would do now
        c.api = api.next.api;
        alibiCore(api.next.cfg, w, c);
        return;
      }
      if (log) c.log = newLog();
      if (alibiCore(cfg, w, c) && log) arrPush(api.realms, { __proto__: null, G: w, log: c.log });
    } catch (_) { /* cross-origin or detached */ }
  }
  function patchFrames() {
    let n;
    try {
      n = G.length;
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
    if (NP) for (const k of ['appendChild', 'insertBefore', 'replaceChild']) hookMethod(NP, k, after);
    if (EP) {
      for (const k of ['append', 'prepend', 'after', 'before', 'replaceWith', 'replaceChildren',
        'insertAdjacentElement', 'insertAdjacentHTML', 'setHTMLUnsafe', 'moveBefore']) hookMethod(EP, k, after);
      for (const k of ['innerHTML', 'outerHTML']) {
        hookAccessor(EP, k, null, (self, v, os) => {
          rApply(os, self, [v]);
          patchFrames();
        });
      }
    }
    if (DocP) {
      for (const k of ['append', 'prepend', 'replaceChildren', 'moveBefore', 'execCommand']) hookMethod(DocP, k, after);
      for (const k of ['open', 'write', 'writeln']) hookMethod(DocP, k, after);
    }
    const RangeP = G.Range && G.Range.prototype;
    if (RangeP) for (const k of ['insertNode', 'surroundContents']) hookMethod(RangeP, k, after);
    const FragP = G.DocumentFragment && G.DocumentFragment.prototype;
    if (FragP) for (const k of ['append', 'prepend', 'replaceChildren', 'moveBefore']) hookMethod(FragP, k, after);
    const ShadowP = G.ShadowRoot && G.ShadowRoot.prototype;
    if (ShadowP) {
      hookMethod(ShadowP, 'setHTMLUnsafe', after);
      hookAccessor(ShadowP, 'innerHTML', null, (self, v, os) => {
        rApply(os, self, [v]);
        patchFrames();
      });
    }
    // <object>/<embed> load their page later: patch before the page's own load handlers run
    docAdd(G.document, 'load', patchFrames, true);
    for (const C of [G.HTMLIFrameElement, G.HTMLFrameElement, G.HTMLObjectElement]) {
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
  }
}
