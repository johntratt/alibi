// Worklets (sound, mostly): scripts with a world of their own, next to the page. There is no device to
// read there, but the clock and the language are the computer's.
function coverWorklets(K) {
  const { cfg, G, M, api, hookMethod, pThen } = K;
  const WP = G.Worklet && G.Worklet.prototype;
  if (!WP || !(M.timezone && cfg.timezone) && !(M.intl && cfg.locale)) return;
  const BlobC = G.Blob;
  const URLC = G.URL;
  const createURL = URLC.createObjectURL;
  const revokeURL = URLC.revokeObjectURL;
  const bootSrc = rApply(OUR_TOSTRING, alibiBoot, []);
  /** Only the clock and the language: the script can read its config like any other text. */
  function clockUrl() {
    const c = { __proto__: null, site: '', seed: [0, 0], tzChecked: cfg.tzChecked, timezone: cfg.timezone, locale: cfg.locale, modules: { __proto__: null, timezone: M.timezone, intl: M.intl } };
    rSetProto(c.seed, null);
    const src = '(' + bootSrc + ')(' + JSONstringify(c) + ');\n//# sourceURL=' + MARK + '.js';
    return rApply(createURL, URLC, [new BlobC(each([src]), { __proto__: null, type: 'text/javascript' })]);
  }
  hookMethod(WP, 'addModule', (self, args, orig) => {
    if (!args.length || self === null || typeof self !== 'object') return rApply(orig, self, args); // the browser's own error
    const known = api.family.worklets;
    let ready = wmGet(known, self);
    if (!ready) {
      const url = clockUrl();
      const done = (ok) => {
        rApply(revokeURL, URLC, [url]);
        if (ok) api.worklets++;
        return ok;
      };
      // The first script of a worklet runs before all others.
      ready = rApply(pThen, rApply(orig, self, [url]), [() => done(true), () => done(false)]);
      wmSet(known, self, ready);
    }
    const url = '' + args[0];
    return rApply(pThen, ready, [(covered) => {
      const p = rApply(orig, self, args.length > 1 ? [url, args[1]] : [url]);
      if (covered) return p;
      return rApply(pThen, p, [(r) => { // the page's policy forbids ours, not its own: the real clock, and the popup says so
        api.plain++;
        api.diag.worker = 'the browser refused to load Alibi into a worklet';
        return r;
      }]);
    }]);
  });
}
