// Audio — the last bit of synthesized samples, like the canvas pattern
function coverAudio(K) {
  const { G, M, api, keyed, hookMethod, hookAccessor, hookCtor, then } = K;
  // Only sound the audio engine computed itself (an oscillator or a compressor is involved) gets
  // it: those results differ between computers anyway. Sound a page already knows (its own buffers,
  // constants, silence) must come back exactly, or playing it back would expose us. The bit
  // depends on the sample's value, so equal samples stay equal and a second pass changes nothing.
  if (M.audio && G.AudioBuffer) {
    const AB = G.AudioBuffer.prototype;
    const abGetChannelData = AB.getChannelData;
    const abChannels = rGOPD(AB, 'numberOfChannels').get;
    // contexts with an oscillator or a compressor; buffers an OfflineAudioContext of that kind produced; those done
    const { synth, rendered, noised } = api.family;
    const f32 = new Float32Array(1);
    const u32 = new Uint32Array(f32.buffer);
    const noiseSamples = (d) => {
      const n = viewLen(d);
      for (let i = 0; i < n; i++) {
        f32[0] = d[i];
        const bits = u32[0];
        if ((bits & 0xff) === 0 || (bits & 0x7f800000) === 0x7f800000) continue; // round values, silence, infinity
        const h = keyed(FOR_SOUND, bits & 0x7ffffffe, 0); // without the sign: waves stay symmetric
        u32[0] = (bits & ~1) | ((h >>> 9) & 1);
        d[i] = f32[0];
      }
    };
    const BAC = G.BaseAudioContext && G.BaseAudioContext.prototype;
    for (const name of each(['Oscillator', 'DynamicsCompressor'])) {
      if (BAC) {
        hookMethod(BAC, 'create' + name, (self, args, orig) => {
          const node = rApply(orig, self, args);
          wsAdd(synth, self);
          return node;
        });
      }
      hookCtor(G, name + 'Node', {
        construct: (t, args, nt) => {
          const node = rConstruct(t, args, nt);
          wsAdd(synth, args[0]);
          return node;
        },
      });
    }
    const markRendered = (ctxt, b) => {
      if (b && typeof b === 'object' && wsHas(synth, ctxt)) wsAdd(rendered, b);
      return b;
    };
    const evTarget = rGOPD(G.Event.prototype, 'target').get;
    const OACE = G.OfflineAudioCompletionEvent && G.OfflineAudioCompletionEvent.prototype;
    if (OACE) {
      hookAccessor(OACE, 'renderedBuffer', (self, og) => {
        const b = rApply(og, self, []);
        const target = rApply(evTarget, self, []);
        return target ? markRendered(target, b) : b;
      });
    }
    const OAC = G.OfflineAudioContext && G.OfflineAudioContext.prototype;
    if (OAC) {
      hookMethod(OAC, 'startRendering', (self, args, orig) => {
        return then(rApply(orig, self, args), (b) => markRendered(self, b));
      });
    }
    function ensureNoised(buf) {
      if (!wsHas(rendered, buf) || wsHas(noised, buf)) return;
      wsAdd(noised, buf);
      const ch = rApply(abChannels, buf, []);
      for (let c = 0; c < ch; c++) noiseSamples(rApply(abGetChannelData, buf, [c]));
    }
    hookMethod(AB, 'getChannelData', (self, args, orig) => {
      const r = rApply(orig, self, args); // validates receiver + channel index
      ensureNoised(self);
      return r;
    });
    hookMethod(AB, 'copyFromChannel', (self, args, orig) => {
      rApply(abChannels, self, []);
      ensureNoised(self);
      return rApply(orig, self, args);
    });
    // What a script processor hears. The browser uses its buffers again for the next moment, so each event is done once.
    const APE = G.AudioProcessingEvent && G.AudioProcessingEvent.prototype;
    const nodeOwner = G.AudioNode && rGOPD(G.AudioNode.prototype, 'context').get;
    if (APE && nodeOwner) {
      const heard = new WeakSet();
      hookAccessor(APE, 'inputBuffer', (self, og) => {
        const b = rApply(og, self, []);
        const target = rApply(evTarget, self, []);
        if (!target || wsHas(heard, self)) return b;
        let synthetic = false;
        try {
          synthetic = wsHas(synth, rApply(nodeOwner, target, []));
        } catch (_) { /* an event the page made */ }
        if (!synthetic) return b;
        wsAdd(heard, self);
        const ch = rApply(abChannels, b, []);
        for (let c = 0; c < ch; c++) noiseSamples(rApply(abGetChannelData, b, [c]));
        return b;
      });
    }
    const AN = G.AnalyserNode && G.AnalyserNode.prototype;
    const nodeContext = G.AudioNode && rGOPD(G.AudioNode.prototype, 'context').get;
    if (AN && nodeContext) {
      for (const k of each(['getFloatFrequencyData', 'getFloatTimeDomainData'])) {
        hookMethod(AN, k, (self, args, orig) => {
          const r = rApply(orig, self, args);
          const out = args[0];
          if (isView(out) && viewKind(out) === 'Float32Array' && wsHas(synth, rApply(nodeContext, self, []))) noiseSamples(out);
          return r;
        });
      }
    }
  }
}
