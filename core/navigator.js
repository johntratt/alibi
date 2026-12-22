// Navigator & UA-CH
function coverNavigator(K) {
  const { cfg, G, api, M, toRealm, realmFreeze, hookMethod, hookAccessor, spoofGetter, then, NAVP } = K;
  const nav = cfg.nav || {};
  if (M.navigator && NAVP) {
    if (nav.userAgent) spoofGetter(NAVP, 'userAgent', nav.userAgent);
    if (nav.appVersion) spoofGetter(NAVP, 'appVersion', nav.appVersion);
    if (nav.platform) spoofGetter(NAVP, 'platform', nav.platform);
    if (nav.hardwareConcurrency) spoofGetter(NAVP, 'hardwareConcurrency', nav.hardwareConcurrency);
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
      arrPush(api.movers, (to) => { if (to.languages && to.languages.length) langs = realmFreeze(toRealm(to.languages)); });
    }

    const UAD = G.NavigatorUAData && G.NavigatorUAData.prototype;
    const ud = nav.uaData;
    if (UAD && ud) {
      spoofGetter(UAD, 'platform', ud.platform);
      hookMethod(UAD, 'getHighEntropyValues', (self, args, orig) =>
        then(rApply(orig, self, args), (res) => {
          if ('platform' in res) res.platform = ud.platform;
          if ('platformVersion' in res) res.platformVersion = ud.platformVersion;
          if ('architecture' in res) res.architecture = ud.architecture;
          if ('bitness' in res) res.bitness = ud.bitness;
          if ('model' in res) res.model = ud.model;
          if ('wow64' in res) res.wow64 = ud.wow64;
          if ('formFactors' in res) res.formFactors = toRealm(ud.formFactors);
          return res;
        }),
      );
      hookMethod(UAD, 'toJSON', (self, args, orig) => {
        const r = rApply(orig, self, args);
        r.platform = ud.platform;
        return r;
      });
    }
  }
}
