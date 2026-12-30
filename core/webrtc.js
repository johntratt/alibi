// WebRTC — VPN-aware candidate / SDP / stats filtering
function coverWebrtc(K) {
  const { cfg, G, onMove, api, ErrorC, M, reader, change, hookMethod, hookAccessor, hookCtor, then } = K;
  const PromiseC = G.Promise;
  const W = cfg.webrtc || ObjCreate(null);
  if (M.webrtc && W.mode && W.mode !== 'off' && G.RTCPeerConnection) {
    const PC = G.RTCPeerConnection;
    const PCP = PC.prototype;
    let exitIp = W.exitIp ? strToLower(W.exitIp) : null;
    onMove((to) => { exitIp = to.exitIp ? strToLower(to.exitIp) : null; });
    const relayOnly = W.mode === 'relay';
    const etAdd = G.EventTarget.prototype.addEventListener;
    const evStop = G.Event.prototype.stopImmediatePropagation;
    const RSD = G.RTCSessionDescription;
    const CAND_RE = /candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (\S+)/i;

    function allowed(addr, typ) {
      addr = strToLower(addr);
      typ = strToLower(typ);
      if (relayOnly) return typ === 'relay';
      if (typ === 'relay') return true;
      if (typ === 'host') return strSlice(addr, -6) === '.local';
      // srflx / prflx: must be the VPN exit (or unknown -> allow, network policy handles it)
      return !exitIp || addr === exitIp;
    }
    function candAllowed(c) {
      if (!c) return true;
      const m = reExec(CAND_RE, c);
      return !m || allowed(m[1], m[2]);
    }
    function filterSdp(sdp) {
      if (typeof sdp !== 'string' || strIndexOf(sdp, 'a=candidate') === -1 && strIndexOf(sdp, 'c=IN') === -1) return sdp;
      const lines = strSplit(sdp, '\r\n');
      const keep = [];
      const ok = new Map();
      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i];
        if (strSlice(ln, 0, 12) === 'a=candidate:') {
          const m = reExec(CAND_RE, ln);
          if (m && !allowed(m[1], m[2])) continue;
          if (m) mapSet(ok, strToLower(m[1]), true);
        }
        arrPush(keep, ln);
      }
      for (let i = 0; i < keep.length; i++) {
        const m = reExec(/^(c=IN IP([46]) |a=rtcp:\d+ IN IP([46]) )(\S+)$/, keep[i]);
        if (m) {
          const a = strToLower(m[4]);
          if (a !== '0.0.0.0' && a !== '::' && !mapGet(ok, a) && a !== exitIp) {
            keep[i] = m[1] + ((m[2] || m[3]) === '6' ? '::' : '0.0.0.0');
          }
        }
      }
      return arrJoin(keep, '\r\n');
    }
    const evCandidate = reader('RTCPeerConnectionIceEvent', 'candidate');
    const candText = reader('RTCIceCandidate', 'candidate');
    function guard(ev) {
      let c = null;
      try {
        c = evCandidate(ev);
      } catch (_) { /* an event the page made up */ }
      if (c && !candAllowed(candText(c))) rApply(evStop, ev, []);
    }
    const descType = reader('RTCSessionDescription', 'type');
    const descSdp = reader('RTCSessionDescription', 'sdp');
    const cleaned = new WeakMap(); // the browser's -> ours: asked twice, it gives the same one
    /** The same offer or answer, without the addresses. Some browsers give a plain object. */
    function cleanDesc(d) {
      if (!d) return d;
      let type;
      let sdp;
      try {
        type = descType(d);
        sdp = descSdp(d);
      } catch (_) {
        type = d.type;
        sdp = d.sdp;
      }
      const known = wmGet(cleaned, d);
      if (known && known.sdp === sdp && known.exit === exitIp) return known.ours; // the VPN may have moved meanwhile
      const f = filterSdp(sdp);
      const ours = f === sdp ? d : new RSD({ __proto__: null, type, sdp: f });
      wmSet(cleaned, d, { __proto__: null, sdp, exit: exitIp, ours });
      return ours;
    }

    const viaRelay = (conf) => ObjCreate(conf, { iceTransportPolicy: { __proto__: null, value: 'relay', enumerable: true } });
    if (relayOnly) {
      hookMethod(PCP, 'setConfiguration', (self, args, orig) =>
        rApply(orig, self, args[0] && typeof args[0] === 'object' ? [viaRelay(args[0])] : args));
    }
    hookCtor(G, 'RTCPeerConnection', {
      construct(t, args, nt) {
        let a = args;
        if (relayOnly) {
          a = [viaRelay(args[0] && typeof args[0] === 'object' ? args[0] : ObjCreate(null)), args[1]];
        }
        const pc = rConstruct(t, a, nt);
        // First-registered listener: stops blocked candidates before page listeners
        // and the onicecandidate handler run (no page code runs inside our frames).
        rApply(etAdd, pc, ['icecandidate', guard]);
        return pc;
      },
    });
    if (G.webkitRTCPeerConnection === PC) change(G, 'webkitRTCPeerConnection', { ...rGOPD(G, 'webkitRTCPeerConnection'), value: G.RTCPeerConnection });

    for (const k of each(['localDescription', 'currentLocalDescription', 'pendingLocalDescription'])) {
      hookAccessor(PCP, k, (self, og) => cleanDesc(rApply(og, self, [])));
    }
    const DE = G.DOMException;
    const stateOf = (rGOPD(PCP, 'signalingState') || {}).get;
    /** Gives `e` the stack of `from`, under its own name. */
    const placed = (e, from) => {
      try {
        if (!from) return e;
        const lines = strIndexOf('' + from.stack, '\n');
        if (typeof from.stack === 'string') rDefine(e, 'stack', { value: `${e.name}: ${e.message}${lines === -1 ? '' : strSlice(from.stack, lines)}`, writable: true, configurable: true, enumerable: false });
      } catch (_) { /* as the browser made it */ }
      return e;
    };
    for (const k of each(['createOffer', 'createAnswer'])) {
      hookMethod(PCP, k, (self, args, orig) => {
        const cb = args[0];
        if (typeof cb === 'function') { // the old form
          args[0] = function (d) { rApply(cb, this, [cleanDesc(d)]); };
          return rApply(orig, self, args);
        }
        // Asked in the old form: the browser gives the answer to us alone. A promise of its own would first
        // look for a `then` in the answer, and a page can put one on Object.prototype.
        const options = args[0];
        // Where the page asked: an error that comes later has no stack. Only for a call that will fail:
        // a page can hear of every error made here.
        let state = '';
        try {
          state = rApply(stateOf, self, []);
        } catch (_) { /* no connection: the browser's own answer says so */ }
        const from = state === 'closed' || (k === 'createAnswer' && state !== 'have-remote-offer' && state !== 'have-local-pranswer') ? new ErrorC() : null;
        if (from) scrub(from, ErrorC);
        return new PromiseC((resolve, reject) => {
          // asked this way, the browser leaves the beginning of its message out
          const no = (e) => reject(e && e.name === 'InvalidStateError' ? placed(new DE(`Failed to execute '${k}' on 'RTCPeerConnection': ${e.message}`, e.name), from) : scrub(e, ErrorC));
          then(rApply(orig, self, [(d) => resolve(cleanDesc(d)), no, options]), undefined, no);
        });
      });
    }
    // Statistics: the browser hands out a new copy of an entry on every read, so each way of
    // reading cleans what it returns. Blank ('') is what Chrome itself shows for a hidden address.
    const SRP = G.RTCStatsReport && G.RTCStatsReport.prototype;
    const blank = (s, k, typ) => {
      if (rGOPD(s, k) && s[k] && !allowed(s[k], typ)) s[k] = '';
    };
    const cleanStat = (s) => {
      if (s && s.type === 'local-candidate') {
        const typ = s.candidateType || 'host';
        blank(s, 'address', typ);
        blank(s, 'ip', typ);
        blank(s, 'relatedAddress', 'host');
      }
      return s;
    };
    if (SRP) {
      hookMethod(SRP, 'get', (self, args, orig) => cleanStat(rApply(orig, self, args)));
      hookMethod(SRP, 'forEach', (self, args, orig) => {
        const cb = args[0];
        if (typeof cb !== 'function') return rApply(orig, self, args);
        return rApply(orig, self, [function (v, k, m) { rApply(cb, this, [cleanStat(v), k, m]); }, args[1]]);
      });
      // keys(), values(), entries(): their shared iterator has no name to patch until one exists.
      let iterDone = false;
      const viaIterator = (self, args, orig) => {
        const it = rApply(orig, self, args);
        if (!iterDone) {
          iterDone = true;
          hookMethod(rGetProto(it), 'next', (iter, a, next) => {
            const r = rApply(next, iter, a);
            cleanStat(r && isArray(r.value) ? r.value[1] : r && r.value);
            return r;
          });
        }
        return it;
      };
      const same = SRP[Symbol.iterator] === SRP.entries;
      hookMethod(SRP, 'keys', viaIterator);
      hookMethod(SRP, 'values', viaIterator);
      hookMethod(SRP, 'entries', viaIterator);
      if (same) {
        const d = rGOPD(SRP, Symbol.iterator);
        d.value = SRP.entries;
        change(SRP, Symbol.iterator, d);
      }
    }

    // The ICE transport lists the same candidates that the events and the SDP leave out.
    const ITP = G.RTCIceTransport && G.RTCIceTransport.prototype;
    const pairLocal = reader('RTCIceCandidatePair', 'local') || ((pair) => pair.local);
    if (ITP && candText) {
      hookMethod(ITP, 'getLocalCandidates', (self, args, orig) => {
        const list = rApply(orig, self, args);
        let n = 0;
        for (let i = 0; i < list.length; i++) if (candAllowed(candText(list[i]))) list[n++] = list[i];
        list.length = n;
        return list;
      });
      hookMethod(ITP, 'getSelectedCandidatePair', (self, args, orig) => {
        const pair = rApply(orig, self, args);
        const local = pair && pairLocal(pair);
        return local && !candAllowed(candText(local)) ? null : pair;
      });
    }

    // Failed servers are reported with part of the local address (192.168.1.x). Chrome's own
    // masked form is 0.0.0.x.
    const IEP = G.RTCPeerConnectionIceErrorEvent && G.RTCPeerConnectionIceErrorEvent.prototype;
    if (IEP) {
      const errAddress = rGOPD(IEP, 'address');
      const hide = (a) => (strIndexOf(a, ':') === -1 ? '0.0.0.x' : '[0:0:0:x:x:x:x:x]');
      hookAccessor(IEP, 'address', (self, og) => {
        const a = rApply(og, self, []);
        return a ? hide(a) : a;
      });
      hookAccessor(IEP, 'hostCandidate', (self, og) => {
        const h = rApply(og, self, []);
        const a = rApply(errAddress.get, self, []);
        return h && a && strIndexOf(h, a) === 0 ? hide(a) + strSlice(h, a.length) : h;
      });
    }
  }
}
