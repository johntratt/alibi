// Geolocation (VPN-coherent coordinates or block)
function coverGeolocation(K) {
  const { cfg, G, onMove, api, M, reader, keyed, toRealm, hookMethod, hookAccessor, spoofGetter } = K;
  const geo = cfg.geo || ObjCreate(null);
  // Refused at once, so the permission says so too. In workers as well: they can ask for it, though not for the place.
  const PS = G.PermissionStatus && G.PermissionStatus.prototype;
  const permissionFor = reader('PermissionStatus', 'name');
  if (M.geolocation && geo.mode === 'block' && PS && permissionFor) {
    hookAccessor(PS, 'state', (self, og) => {
      const real = rApply(og, self, []);
      return permissionFor(self) === 'geolocation' ? 'denied' : real;
    });
  }
  if (M.geolocation && G.Geolocation && geo.mode && geo.mode !== 'real') {
    if (geo.mode === 'vpn' && typeof geo.lat === 'number' && typeof geo.lon === 'number') {
      const GC = G.GeolocationCoordinates && G.GeolocationCoordinates.prototype;
      const jitter = (salt) => ((keyed(FOR_SPOT, salt, 0) % 2001) - 1000) / 1000 * 0.02; // ±0.02°
      let lat = geo.lat + jitter(1);
      let lon = geo.lon + jitter(2);
      if (GC) {
        if (api.can.spot === undefined) api.can.spot = true;
        onMove((to) => {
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
        const rough = (r) => (r < 2000 ? 2000 + (keyed(FOR_SPOT, 3, 0) % 3000) : r);
        const realAccuracy = reader('GeolocationCoordinates', 'accuracy');
        const realCoords = reader('GeolocationPosition', 'coords');
        hookAccessor(GC, 'accuracy', (self, og) => rough(rApply(og, self, [])));
        for (const k of each(['altitude', 'altitudeAccuracy', 'heading', 'speed'])) spoofGetter(GC, k, null);
        const asJson = GC.toJSON;
        const coordsJson = (coords) => {
          const r = rApply(asJson, coords, []);
          r.latitude = lat;
          r.longitude = lon;
          r.accuracy = rough(realAccuracy(coords));
          r.altitude = r.altitudeAccuracy = r.heading = r.speed = null;
          return r;
        };
        hookMethod(GC, 'toJSON', coordsJson);
        // The whole position writes its coordinates itself, without asking the one above.
        if (realCoords) {
          hookMethod(G.GeolocationPosition.prototype, 'toJSON', (self, args, orig) => {
            const r = rApply(orig, self, args);
            r.coords = coordsJson(realCoords(self));
            return r;
          });
        }
      }
    } else {
      // Blocked, or no place known yet when the page started. The real one is no answer to either.
      const later = geo.mode === 'vpn';
      if (later) api.can.spot = false;
      const GP = G.Geolocation.prototype;
      const clearWatch = GP.clearWatch;
      /** Also one of another frame: the functions of this one work on it. */
      const isGeo = (x) => {
        try {
          rApply(clearWatch, x, [0]);
          return true;
        } catch (_) {
          return false;
        }
      };
      const st = G.setTimeout;
      const code = later ? 2 : 1;
      const message = later ? '' : 'User denied Geolocation';
      const EP = G.GeolocationPositionError && G.GeolocationPositionError.prototype;
      const errors = new WeakSet(); // made here: the browser's getters don't know them
      if (EP) {
        hookAccessor(EP, 'code', (self, og) => (wsHas(errors, self) ? code : rApply(og, self, [])));
        hookAccessor(EP, 'message', (self, og) => (wsHas(errors, self) ? message : rApply(og, self, [])));
      }
      const denied = () => {
        if (!EP) return toRealm({ __proto__: null, code, message, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
        const e = ObjCreate(EP);
        wsAdd(errors, e);
        return e;
      };
      const nothing = () => {};
      // document.all says it is 'undefined', but the browser takes it as a function and as an object
      const isAll = (v) => typeof v === 'undefined' && v !== undefined;
      const canCall = (v) => typeof v === 'function' || isAll(v);
      /**
       * Arguments the browser refuses before it does anything get its own error. Only those reach it, and never
       * the page's own object: one it would accept is a question for the real location.
       */
      const checked = (self, args, orig) => {
        const [done, err, options] = each([args[0], args[1], args[2]]);
        if (!canCall(done)) rApply(orig, self, args.length ? [null] : []);
        if (!canCall(err) && err !== undefined && err !== null) rApply(orig, self, [nothing, 0]);
        if (options === undefined || options === null) return;
        if (typeof options !== 'object' && !canCall(options)) rApply(orig, self, [nothing, nothing, 0]);
        for (const k of each(['enableHighAccuracy', 'maximumAge', 'timeout'])) { // it reads them, in this order
          const v = rGet(options, k);
          if (v === undefined || k === 'enableHighAccuracy') continue;
          if (typeof v === 'symbol' || typeof v === 'bigint') rApply(orig, self, [nothing, nothing, { __proto__: null, [k]: v }]);
          void +v;
        }
      };
      let ids = 0;
      hookMethod(GP, 'getCurrentPosition', (self, args, orig) => {
        if (!isGeo(self)) return rApply(orig, self, args);
        checked(self, args, orig);
        const err = args[1];
        if (typeof err === 'function') rApply(st, G, [() => err(denied()), 0]);
        return undefined;
      });
      hookMethod(GP, 'watchPosition', (self, args, orig) => {
        if (!isGeo(self)) return rApply(orig, self, args);
        checked(self, args, orig);
        const err = args[1];
        if (typeof err === 'function') rApply(st, G, [() => err(denied()), 0]);
        return ++ids;
      });
      // <geolocation>, an element that gets the location itself. And should a page find one more way to a
      // location, there is nothing in it.
      hookAccessor(G.HTMLGeolocationElement && G.HTMLGeolocationElement.prototype, 'position', (self, og) => {
        rApply(og, self, []);
        return null;
      });
      const GC = G.GeolocationCoordinates && G.GeolocationCoordinates.prototype;
      const COORDS = ['latitude', 'longitude', 'accuracy', 'altitude', 'altitudeAccuracy', 'heading', 'speed'];
      for (const k of each(COORDS)) spoofGetter(GC, k, null);
      for (const P of each([GC, G.GeolocationPosition && G.GeolocationPosition.prototype])) {
        hookMethod(P, 'toJSON', (self, args, orig) => {
          const r = rApply(orig, self, args);
          const c = P === GC ? r : r.coords;
          for (let i = 0; i < COORDS.length; i++) c[COORDS[i]] = null;
          return r;
        });
      }
    }
  }
}
