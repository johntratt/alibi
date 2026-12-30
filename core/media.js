// Media devices — stable per-site ids, OS-coherent labels
function coverMedia(K) {
  const { cfg, G, M, keyed, hookMethod, hookAccessor, then, tidied } = K;
  const MD = cfg.media || ObjCreate(null);
  if (M.media && G.MediaDeviceInfo && G.MediaDevices) {
    const MDI = G.MediaDeviceInfo.prototype;
    const mGetId = rGOPD(MDI, 'deviceId').get;
    const mGetKind = rGOPD(MDI, 'kind').get;
    const mGetLabel = rGOPD(MDI, 'label').get;
    const mEnumerate = G.MediaDevices.prototype.enumerateDevices;
    let origin = '';
    try {
      origin = G.location.origin;
    } catch (_) { /* ignore */ }
    const realToFake = new Map();
    const fakeToReal = new Map();
    function fakeId(real, kind) {
      if (!real || real === 'default' || real === 'communications') return real;
      let f = mapGet(realToFake, real);
      if (f === undefined) {
        f = hex64(keyed, FOR_DEVICE, kind + '|' + origin + '|' + real);
        mapSet(realToFake, real, f);
        mapSet(fakeToReal, f, real);
      }
      return f;
    }
    const LABELS = {
      windows: { audioinput: 'Microphone (Realtek(R) Audio)', audiooutput: 'Speakers (Realtek(R) Audio)', videoinput: 'Integrated Camera' },
      macos: { audioinput: 'MacBook Pro Microphone', audiooutput: 'MacBook Pro Speakers', videoinput: 'FaceTime HD Camera' },
      linux: { audioinput: 'Built-in Audio Analog Stereo', audiooutput: 'Built-in Audio Analog Stereo', videoinput: 'Integrated Camera: Integrated C' },
    };
    const labelOf = (kind, real) => (LABELS[MD.os] || LABELS.windows)[kind] || real;
    function fakeLabel(self) {
      const real = rApply(mGetLabel, self, []);
      if (!real || MD.labels !== 'generic') return real;
      const base = labelOf(rApply(mGetKind, self, []), real);
      const id = rApply(mGetId, self, []);
      return id === 'default' ? 'Default - ' + base : id === 'communications' ? 'Communications - ' + base : base;
    }
    hookAccessor(MDI, 'deviceId', (self, og) => fakeId(rApply(og, self, []), rApply(mGetKind, self, [])));
    hookAccessor(MDI, 'groupId', (self, og) => {
      const g = rApply(og, self, []);
      return g ? hex64(keyed, FOR_GROUP, origin + '|' + g) : g;
    });
    hookAccessor(MDI, 'label', (self) => fakeLabel(self));
    hookMethod(MDI, 'toJSON', (self, args, orig) => {
      const r = rApply(orig, self, args);
      r.deviceId = self.deviceId;
      r.groupId = self.groupId;
      r.label = self.label;
      return r;
    });
    // Cross-OS: "communications" devices exist only on Windows.
    if (MD.labels === 'generic' && MD.os !== 'windows') {
      hookMethod(G.MediaDevices.prototype, 'enumerateDevices', (self, args, orig) =>
        then(rApply(orig, self, args), (list) =>
          arrFilter(list, (d) => rApply(mGetId, d, []) !== 'communications')));
    }

    // Map spoofed ids back to real ones in constraints, and real->spoofed in track info. What the browser gets
    // has no prototype, and lists bring their own way to be read: a page's Array.prototype or Object.prototype
    // would be handed the real ids.
    function unmapConstraint(v) {
      if (typeof v === 'string') return mapGet(fakeToReal, v) || v;
      if (v && typeof v === 'object') {
        if (isArray(v)) {
          const list = [];
          for (let i = 0; i < v.length; i++) arrPush(list, unmapConstraint(v[i]));
          return each(list);
        }
        const o = ObjCreate(null);
        const ks = ObjKeys(v);
        for (let i = 0; i < ks.length; i++) o[ks[i]] = unmapConstraint(v[ks[i]]);
        return o;
      }
      return v;
    }
    function unmapMedia(c) {
      if (!c || typeof c !== 'object') return c;
      const out = ObjCreate(null);
      const ks = ObjKeys(c);
      for (let i = 0; i < ks.length; i++) {
        const k = ks[i];
        const v = c[k];
        if (v && typeof v === 'object' && (k === 'audio' || k === 'video')) {
          const tv = ObjCreate(null);
          const tks = ObjKeys(v);
          for (let j = 0; j < tks.length; j++) {
            const tk = tks[j];
            tv[tk] = tk === 'deviceId' ? unmapConstraint(v[tk]) : v[tk];
          }
          out[k] = tv;
        } else out[k] = v;
      }
      return out;
    }
    // A page may use an id it saved on an earlier visit, before this page has listed any
    // device: list them first (natively, unseen) so the id can be mapped back.
    const isOurs = (v) => typeof v === 'string' && v.length === 64 && mapGet(fakeToReal, v) === undefined;
    const unknownId = (v) => {
      if (isOurs(v)) return true;
      if (!v || typeof v !== 'object') return false;
      const ks = ObjKeys(v);
      for (let i = 0; i < ks.length; i++) if (unknownId(v[ks[i]])) return true;
      return false;
    };
    const learnIds = (next) => {
      const go = () => next();
      return then(rApply(mEnumerate, G.navigator.mediaDevices, []), (list) => {
        for (let i = 0; i < list.length; i++) fakeId(rApply(mGetId, list[i], []), rApply(mGetKind, list[i], []));
        return next();
      }, go);
    };
    const deviceIds = (c) => {
      if (!c || typeof c !== 'object') return null;
      return [c.deviceId, c.audio && c.audio.deviceId, c.video && c.video.deviceId];
    };
    /** Run orig with ids mapped back by `map`, listing the devices first if one is unknown. */
    const withRealIds = (self, args, orig, map, ids) => {
      const run = () => {
        let a = args;
        try {
          a = [map(args[0])];
        } catch (_) { /* keep original */ }
        return rApply(orig, self, args.length ? a : args);
      };
      let learn = false;
      try {
        learn = !!G.navigator.mediaDevices && unknownId(ids(args[0]));
      } catch (_) { /* odd input: let the native method judge it */ }
      return tidied(learn ? learnIds(run) : run());
    };
    hookMethod(G.MediaDevices.prototype, 'getUserMedia', (self, args, orig) =>
      withRealIds(self, args, orig, unmapMedia, deviceIds));
    // choosing a speaker
    const plainId = (v) => [typeof v === 'string' ? v : null];
    const unmapId = (v) => (typeof v === 'string' ? unmapConstraint(v) : v);
    for (const P of each([G.HTMLMediaElement && G.HTMLMediaElement.prototype, G.AudioContext && G.AudioContext.prototype])) {
      if (!P) continue;
      hookMethod(P, 'setSinkId', (self, args, orig) => withRealIds(self, args, orig, unmapId, plainId));
      hookAccessor(P, 'sinkId', (self, og) => {
        const id = rApply(og, self, []);
        return typeof id === 'string' ? fakeId(id, 'audiooutput') : id;
      });
    }
    const unmapTop = (c) => {
      if (!c || typeof c !== 'object' || c.deviceId === undefined) return c;
      const out = ObjCreate(null);
      const ks = ObjKeys(c);
      for (let i = 0; i < ks.length; i++) out[ks[i]] = ks[i] === 'deviceId' ? unmapConstraint(c.deviceId) : c[ks[i]];
      return out;
    };
    hookMethod(G.MediaDevices.prototype, 'selectAudioOutput', (self, args, orig) =>
      withRealIds(self, args, orig, unmapTop, deviceIds));
    const MST = G.MediaStreamTrack && G.MediaStreamTrack.prototype;
    if (MST) {
      hookMethod(MST, 'applyConstraints', (self, args, orig) => withRealIds(self, args, orig, unmapTop, deviceIds));
      const mstKind = rGOPD(MST, 'kind').get;
      // A camera or microphone in use has the name it has in the list. Tracks of a screen, a canvas or a call aren't devices.
      const mstSettings = MST.getSettings;
      if (MD.labels === 'generic') {
        hookAccessor(MST, 'label', (self, og) => {
          const real = rApply(og, self, []);
          const id = real && rApply(mstSettings, self, []).deviceId;
          if (typeof id !== 'string' || !reExec(/^(?:default|communications|[0-9a-f]{64})$/, id)) return real;
          const base = labelOf(rApply(mstKind, self, []) + 'input', real);
          return id === 'default' ? 'Default - ' + base : id === 'communications' ? 'Communications - ' + base : base;
        });
      }
      const fix = (self, r, kind) => {
        // same kind as in the device list, so a device has one id everywhere
        if (r && typeof r.deviceId === 'string') r.deviceId = fakeId(r.deviceId, kind ? rApply(kind, self, []) : rApply(mstKind, self, []) + 'input');
        if (r && typeof r.groupId === 'string') r.groupId = hex64(keyed, FOR_GROUP, origin + '|' + r.groupId);
        return r;
      };
      /** What the page asked for, given back: with the ids it used. */
      const asAsked = (v) => {
        if (typeof v === 'string') return mapGet(realToFake, v) || v;
        if (v && typeof v === 'object') {
          const ks = ObjKeys(v);
          for (let i = 0; i < ks.length; i++) v[ks[i]] = asAsked(v[ks[i]]);
        }
        return v;
      };
      hookMethod(MST, 'getConstraints', (self, args, orig) => {
        const r = rApply(orig, self, args);
        if (r && r.deviceId !== undefined) r.deviceId = asAsked(r.deviceId);
        return r;
      });
      hookMethod(MST, 'getSettings', (self, args, orig) => fix(self, rApply(orig, self, args)));
      hookMethod(MST, 'getCapabilities', (self, args, orig) => fix(self, rApply(orig, self, args)));
      // the same list, from the device itself
      hookMethod(G.InputDeviceInfo && G.InputDeviceInfo.prototype, 'getCapabilities', (self, args, orig) => fix(self, rApply(orig, self, args), mGetKind));
    }
  }
}
