// Geolocation (VPN-coherent coordinates or block)
function coverGeolocation(K) {
  const { cfg, G, api, M, keyed, toRealm, hookMethod, hookAccessor, spoofGetter } = K;
  const geo = cfg.geo || {};
  if (M.geolocation && G.Geolocation && geo.mode && geo.mode !== 'real') {
    if (geo.mode === 'vpn' && typeof geo.lat === 'number' && typeof geo.lon === 'number') {
      const GC = G.GeolocationCoordinates && G.GeolocationCoordinates.prototype;
      const jitter = (salt) => ((keyed(FOR_SPOT, salt, 0) % 2001) - 1000) / 1000 * 0.02; // ±0.02°
      let lat = geo.lat + jitter(1);
      let lon = geo.lon + jitter(2);
      if (GC) {
        if (api.can.spot === undefined) api.can.spot = true;
        arrPush(api.movers, (to) => {
          if (!to.geo || typeof to.geo.lat !== 'number' || typeof to.geo.lon !== 'number') return;
          lat = to.geo.lat + jitter(1);
          lon = to.geo.lon + jitter(2);
        });
        hookAccessor(GC, 'latitude', (self, og) => {
          rApply(og, self, []);
          return lat;
        });
        hookAccessor(GC, 'longitude', (self, og) => {
          rApply(og, self, []);
          return lon;
        });
        hookAccessor(GC, 'accuracy', (self, og) => {
          const r = rApply(og, self, []);
          return r < 2000 ? 2000 + (keyed(FOR_SPOT, 3, 0) % 3000) : r;
        });
        for (const k of ['altitude', 'altitudeAccuracy', 'heading', 'speed']) spoofGetter(GC, k, null);
        hookMethod(GC, 'toJSON', (self, args, orig) => {
          const r = rApply(orig, self, args);
          r.latitude = lat;
          r.longitude = lon;
          r.accuracy = self.accuracy;
          r.altitude = r.altitudeAccuracy = r.heading = r.speed = null;
          return r;
        });
      }
    } else if (geo.mode === 'vpn') {
      api.can.spot = false; // no place known when the page started
    } else if (geo.mode === 'block') {
      const GP = G.Geolocation.prototype;
      const isProto = G.Object.prototype.isPrototypeOf;
      const st = G.setTimeout;
      const denied = () => toRealm({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
      let ids = 0;
      hookMethod(GP, 'getCurrentPosition', (self, args, orig) => {
        if (!rApply(isProto, GP, [self])) return rApply(orig, self, args);
        const err = args[1];
        if (typeof err === 'function') rApply(st, G, [() => err(denied()), 0]);
        return undefined;
      });
      hookMethod(GP, 'watchPosition', (self, args, orig) => {
        if (!rApply(isProto, GP, [self])) return rApply(orig, self, args);
        const err = args[1];
        if (typeof err === 'function') rApply(st, G, [() => err(denied()), 0]);
        return ++ids;
      });
    }
  }
}
