// WebRTC — VPN-aware candidate / SDP / stats filtering
function coverWebrtc(K) {
  const { cfg, G, api, M, change, hookMethod, hookAccessor, hookCtor, then } = K;
  const W = cfg.webrtc || {};
  if (M.webrtc && W.mode && W.mode !== 'off' && G.RTCPeerConnection) {
    const PC = G.RTCPeerConnection;
    const PCP = PC.prototype;
    let exitIp = W.exitIp ? strToLower(W.exitIp) : null;
    arrPush(api.movers, (to) => { exitIp = to.exitIp ? strToLower(to.exitIp) : null; });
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
    function guard(ev) {
      const c = ev.candidate;
      if (c && !candAllowed(c.candidate)) rApply(evStop, ev, []);
    }

    hookCtor(G, 'RTCPeerConnection', {
      construct(t, args, nt) {
        let a = args;
        if (relayOnly) {
          const conf = args[0] && typeof args[0] === 'object' ? args[0] : {};
          a = [ObjCreate(conf, { iceTransportPolicy: { value: 'relay', enumerable: true } }), args[1]];
        }
        const pc = rConstruct(t, a, nt);
        // First-registered listener: stops blocked candidates before page listeners
        // and the onicecandidate handler run (no page code runs inside our frames).
        rApply(etAdd, pc, ['icecandidate', guard]);
        return pc;
      },
    });
    if (G.webkitRTCPeerConnection === PC) change(G, 'webkitRTCPeerConnection', { ...rGOPD(G, 'webkitRTCPeerConnection'), value: G.RTCPeerConnection });

    for (const k of ['localDescription', 'currentLocalDescription', 'pendingLocalDescription']) {
      hookAccessor(PCP, k, (self, og) => {
        const d = rApply(og, self, []);
        if (!d || !d.sdp) return d;
        const f = filterSdp(d.sdp);
        return f === d.sdp ? d : new RSD({ type: d.type, sdp: f });
      });
    }
    for (const k of ['createOffer', 'createAnswer']) {
      hookMethod(PCP, k, (self, args, orig) => {
        const r = rApply(orig, self, args);
        if (args.length && typeof args[0] === 'function') return r; // legacy callback form
        return then(r, (d) => {
          if (!d || !d.sdp) return d;
          const f = filterSdp(d.sdp);
          return f === d.sdp ? d : new RSD({ type: d.type, sdp: f });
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
    const ICP = G.RTCIceCandidate && G.RTCIceCandidate.prototype;
    if (ITP && ICP) {
      const candText = rGOPD(ICP, 'candidate').get;
      hookMethod(ITP, 'getLocalCandidates', (self, args, orig) => {
        const list = rApply(orig, self, args);
        let n = 0;
        for (let i = 0; i < list.length; i++) if (candAllowed(rApply(candText, list[i], []))) list[n++] = list[i];
        list.length = n;
        return list;
      });
      hookMethod(ITP, 'getSelectedCandidatePair', (self, args, orig) => {
        const pair = rApply(orig, self, args);
        return pair && pair.local && !candAllowed(rApply(candText, pair.local, [])) ? null : pair;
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
