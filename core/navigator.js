// Navigator & UA-CH
function coverNavigator(K) {
  const { cfg, G, onMove, api, M, toRealm, realmFreeze, hookMethod, hookAccessor, spoofGetter, then, NAVP, ErrorC } = K;
  const nav = cfg.nav || ObjCreate(null);
  if (M.navigator && NAVP) {
    if (nav.userAgent) spoofGetter(NAVP, 'userAgent', nav.userAgent);
    if (nav.appVersion) spoofGetter(NAVP, 'appVersion', nav.appVersion);
    if (nav.platform) spoofGetter(NAVP, 'platform', nav.platform);
    if (nav.hardwareConcurrency) spoofGetter(NAVP, 'hardwareConcurrency', nav.hardwareConcurrency);
    // a rough class of the processor (1 to 4), as Chromium gives it for this number of cores (cpu_performance.cc)
    const cores = nav.hardwareConcurrency;
    const apple = !!cfg.gpu && strIndexOf(`${cfg.gpu.renderer}`, 'Apple M') !== -1;
    if (cores && rGOPD(NAVP, 'cpuPerformance')) spoofGetter(NAVP, 'cpuPerformance', cores < 2 ? 1 : cores <= 4 ? 2 : cores <= 10 && !(apple && cores >= 8) ? 3 : 4);
    if (nav.deviceMemory && rGOPD(NAVP, 'deviceMemory')) spoofGetter(NAVP, 'deviceMemory', nav.deviceMemory);
    if (nav.maxTouchPoints !== null && nav.maxTouchPoints !== undefined) spoofGetter(NAVP, 'maxTouchPoints', nav.maxTouchPoints);
    if (rGOPD(NAVP, 'webdriver')) spoofGetter(NAVP, 'webdriver', false);

    if (nav.languages && nav.languages.length) {
      // Native returns the SAME frozen array until a languagechange event.
      let langs = realmFreeze(toRealm(nav.languages));
      hookAccessor(NAVP, 'languages', (self, og) => {
        rApply(og, self, []);
        return langs;
      });
      hookAccessor(NAVP, 'language', (self, og) => {
        rApply(og, self, []);
        return langs[0];
      });
      api.can.languages = true;
      onMove((to) => { if (to.languages && to.languages.length) langs = realmFreeze(toRealm(to.languages)); });
    }

    const UAD = G.NavigatorUAData && G.NavigatorUAData.prototype;
    const ud = nav.uaData;
    if (UAD && ud) {
      spoofGetter(UAD, 'platform', ud.platform);
      // What we answer ourselves isn't even asked for: the browser looks for a `then` in its answer before
      // anybody gets it, and a page can put one on Object.prototype.
      const OURS = ['architecture', 'bitness', 'model', 'platformVersion', 'wow64'];
      const ObjectC = G.Object;
      const PromiseC = G.Promise;
      const promiseReject = PromiseC.reject;
      hookMethod(UAD, 'getHighEntropyValues', (self, args, orig) => {
        if (args[0] === null || typeof args[0] !== 'object') return rApply(orig, self, args); // the browser's own error
        const asked = ObjCreate(null);
        const rest = [];
        try {
          for (const hint of args[0]) { // once, the way the browser does it
            const h = '' + hint;
            asked[h] = true;
            if (arrIndexOf(OURS, h) === -1) arrPush(rest, h);
          }
        } catch (e) {
          return rApply(promiseReject, PromiseC, [scrub(e, ErrorC)]);
        }
        return then(rApply(orig, self, [each(rest)]), (res) => {
          const out = new ObjectC();
          const put = (k, value) => rDefine(out, k, { value, writable: true, enumerable: true, configurable: true });
          for (const k of each(['architecture', 'bitness', 'brands', 'formFactors', 'fullVersionList', 'mobile', 'model', 'platform', 'platformVersion', 'uaFullVersion', 'wow64'])) { // the browser's order
            if (k === 'platform') put(k, ud.platform);
            else if (arrIndexOf(OURS, k) === -1) { if (rGOPD(res, k)) put(k, k === 'formFactors' ? toRealm(ud.formFactors) : res[k]); }
            else if (asked[k]) put(k, ud[k]);
          }
          return out;
        });
      });
      hookMethod(UAD, 'toJSON', (self, args, orig) => {
        const r = rApply(orig, self, args);
        r.platform = ud.platform;
        return r;
      });
    }
  }
}
