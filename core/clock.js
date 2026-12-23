// Timezone (Date, Intl, Temporal) — only if it differs from the real zone
function coverClock(K) {
  const { cfg, G, api, M, isWorker, hookMethod, hookAccessor, hookCtor } = K;
  const NDTF = G.Intl && G.Intl.DateTimeFormat; // original, captured before Intl hooks
  let T = M.timezone ? cfg.timezone : null;
  // The background already drops T when it equals the real zone. Only fall back to asking the
  // page's Intl when that info is missing: another extension (e.g. a VPN's "time warp") may
  // already have made Intl report T while Date still runs on the real zone.
  if (T && NDTF && !cfg.tzChecked) {
    try {
      if (new NDTF().resolvedOptions().timeZone === T) T = null;
    } catch (_) { /* ignore */ }
  }
  const fieldsIn = (zone) => new NDTF('en-US', {
    timeZone: zone, hourCycle: 'h23', era: 'short',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
  let F = null;
  if (T) {
    try {
      F = fieldsIn(T);
    } catch (_) {
      T = null; // invalid zone
    }
  }
  // Report the zone by the name this browser itself uses (Chrome says America/Buenos_Aires for
  // America/Argentina/Buenos_Aires, in Intl and Temporal alike), so every API gives the same name.
  if (F) {
    try {
      const own = F.resolvedOptions().timeZone;
      if (typeof own === 'string' && own) T = own;
    } catch (_) { /* keep T */ }
  }

  // Locale override (from VPN country or user setting)
  let L = M.intl && cfg.locale ? cfg.locale : null;
  if (L) {
    api.can.locale = true;
    arrPush(api.movers, (to) => { if (to.locale) L = to.locale; });
  }
  if (T) api.can.timezone = true;
  else {
    try {
      api.can.nativeZone = new NDTF().resolvedOptions().timeZone;
    } catch (_) { /* no Intl */ }
  }

  /**
   * The page's options, with T for a timeZone that turns out undefined. The browser reads every option
   * once, through here, so there is no second answer for a page to change.
   */
  function withTz(opts) {
    if (!T || opts === null) return opts; // null: the browser's own error
    const zone = T;
    if (opts === undefined) return { __proto__: null, timeZone: zone };
    const from = typeof opts === 'object' || typeof opts === 'function' ? opts : Object_(opts); // 1, 'x': allowed, and empty
    return new Proxy(ObjCreate(null), {
      __proto__: null,
      get(_, k) {
        const v = rGet(from, k);
        return v === undefined && k === 'timeZone' ? zone : v;
      },
    });
  }

  if (T) {
    const ND = G.Date;
    const DP = ND.prototype;
    const dGetTime = DP.getTime;
    const dSetTime = DP.setTime;
    const dGetTZO = DP.getTimezoneOffset;
    const dUTC = ND.UTC;
    const dParse = ND.parse;
    const dNow = ND.now;
    const U = {};
    for (const k of each(['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'])) {
      U['get' + k] = DP['getUTC' + k];
      if (k !== 'Day') U['set' + k] = DP['setUTC' + k];
    }
    const fFormatToParts = NDTF.prototype.formatToParts;
    const fResolved = NDTF.prototype.resolvedOptions;
    const getTime = (d) => rApply(dGetTime, d, []);
    const tmp = new ND(0);
    const cache = new Map();

    function offsetAt(t) {
      // minutes, local - UTC (positive east)
      if (t !== t) return NaN;
      const key = MathFloor(t / 60000);
      const hit = mapGet(cache, key);
      if (hit !== undefined) return hit;
      let v;
      try {
        const parts = rApply(fFormatToParts, F, [t]);
        let y = 0, mo = 1, d = 1, h = 0, mi = 0, s = 0, bc = false;
        for (let i = 0; i < parts.length; i++) {
          const p = parts[i];
          switch (p.type) {
            case 'year': y = +p.value; break;
            case 'month': mo = +p.value; break;
            case 'day': d = +p.value; break;
            case 'hour': h = +p.value % 24; break;
            case 'minute': mi = +p.value; break;
            case 'second': s = +p.value; break;
            case 'era': bc = p.value[0] === 'B'; break;
            default:
          }
        }
        if (bc) y = 1 - y;
        rApply(dSetTime, tmp, [0]);
        rApply(U.setFullYear, tmp, [y, mo - 1, d]);
        rApply(U.setHours, tmp, [h, mi, s, 0]);
        const wall = getTime(tmp);
        const tSec = t - (((t % 1000) + 1000) % 1000);
        v = (wall - tSec) / 60000;
      } catch (_) {
        v = 0;
      }
      if (mapSizeGet(cache) > 4096) mapClear(cache);
      mapSet(cache, key, v);
      return v;
    }
    const toWall = (t) => t + offsetAt(t) * 60000;
    function fromWall(w) {
      if (w !== w) return NaN;
      const o1 = offsetAt(w);
      let t = w - o1 * 60000;
      const o2 = offsetAt(t);
      if (o2 !== o1) {
        const t2 = w - o2 * 60000;
        if (offsetAt(t2) === o2) t = t2;
      }
      return t;
    }
    function wallField(self, utcGetter) {
      const t = getTime(self); // validates receiver
      if (t !== t) return NaN;
      rApply(dSetTime, tmp, [toWall(t)]);
      return rApply(utcGetter, tmp, []);
    }

    // getters
    for (const k of each(['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'])) {
      const ug = U['get' + k];
      hookMethod(DP, 'get' + k, (self) => wallField(self, ug));
    }
    if (DP.getYear) hookMethod(DP, 'getYear', (self) => {
      const y = wallField(self, U.getFullYear);
      return y !== y ? NaN : y - 1900;
    });
    hookMethod(DP, 'getTimezoneOffset', (self) => {
      const t = getTime(self);
      if (t !== t) return NaN;
      const r = -offsetAt(t);
      return r === 0 ? 0 : r;
    });

    // setters
    function makeSetter(us, nanToZero) {
      return (self, args) => {
        const t = getTime(self);
        const w = t !== t ? (nanToZero ? 0 : NaN) : toWall(t);
        const d = new ND(w);
        rApply(us, d, args); // performs ToNumber on args like the native setter
        const nw = getTime(d);
        return rApply(dSetTime, self, [nw !== nw ? NaN : fromWall(nw)]);
      };
    }
    for (const k of each(['FullYear', 'Month', 'Date', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'])) {
      hookMethod(DP, 'set' + k, makeSetter(U['set' + k], k === 'FullYear'));
    }
    if (DP.setYear) hookMethod(DP, 'setYear', (self, args) => {
      let y = +args[0];
      if (y === y && y >= 0 && y <= 99) y += 1900;
      return makeSetter(U.setFullYear, true)(self, [y]);
    });

    // string forms
    const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const p2 = (n) => strPad('' + n, 2, '0');
    let nameFmt = null;
    try {
      nameFmt = new NDTF(undefined, { timeZone: T, timeZoneName: 'long' });
    } catch (_) { /* ignore */ }
    const nameCache = new Map();
    function tzName(t, off) {
      const hit = mapGet(nameCache, off);
      if (hit !== undefined) return hit;
      let name = '';
      try {
        const parts = rApply(fFormatToParts, nameFmt, [t]);
        for (let i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') name = parts[i].value;
      } catch (_) { /* ignore */ }
      mapSet(nameCache, off, name);
      return name;
    }
    // The VPN moved: the clock of an open page follows, as it does when a computer's timezone changes.
    arrPush(api.movers, (to) => {
      if (!to.timezone) return;
      const f = fieldsIn(to.timezone); // throws before anything changed if the zone is unknown here
      nameFmt = new NDTF(undefined, { timeZone: to.timezone, timeZoneName: 'long' });
      F = f;
      T = rApply(fResolved, f, []).timeZone || to.timezone;
      mapClear(cache);
      mapClear(nameCache);
    });
    function pieces(t) {
      const off = offsetAt(t);
      rApply(dSetTime, tmp, [t + off * 60000]);
      const y = rApply(U.getFullYear, tmp, []);
      const ys = (y < 0 ? '-' : '') + strPad('' + MathAbs(y), 4, '0');
      const ao = MathFloor(MathAbs(off));
      const gmt = 'GMT' + (off >= 0 ? '+' : '-') + p2(MathFloor(ao / 60)) + p2(ao % 60);
      return {
        date: WD[rApply(U.getDay, tmp, [])] + ' ' + MO[rApply(U.getMonth, tmp, [])] + ' ' + p2(rApply(U.getDate, tmp, [])) + ' ' + ys,
        time: p2(rApply(U.getHours, tmp, [])) + ':' + p2(rApply(U.getMinutes, tmp, [])) + ':' + p2(rApply(U.getSeconds, tmp, [])) +
          ' ' + gmt + ' (' + tzName(t, off) + ')',
      };
    }
    const toStr = (t) => {
      if (t !== t) return 'Invalid Date';
      const p = pieces(t);
      return p.date + ' ' + p.time;
    };
    hookMethod(DP, 'toString', (self) => toStr(getTime(self)));
    hookMethod(DP, 'toDateString', (self) => {
      const t = getTime(self);
      return t !== t ? 'Invalid Date' : pieces(t).date;
    });
    hookMethod(DP, 'toTimeString', (self) => {
      const t = getTime(self);
      return t !== t ? 'Invalid Date' : pieces(t).time;
    });

    // parsing local-time strings
    // Does the string name its own zone? A zone word or "Z", or a signed offset: but a sign only
    // means an offset after a time, and a word only counts after a number ("2024-1-15" is a local date, not UTC-15).
    const ZONE_RE = /\d(?:.*\b)?(?:Z|GMT|UTC|UT|[ECMP][SD]T)(?![a-z])|\d:\d[\d:.]*\s*(?:[AP]M)?\s*[+-]\s*\d/i;
    const PAREN_RE = /\([^()]*\)/g; // the parser skips comments
    const reReplace = uncurry(RegExp.prototype[Symbol.replace]);
    const DATE_ONLY_ISO = /^[+-]?\d{4,6}(?:-\d\d(?:-\d\d)?)?$/;
    const ISO_LOCAL = /^[+-]?\d{4,6}-\d\d-\d\dT/;
    function parseLocal(str) {
      const tn = rApply(dParse, ND, [str]);
      if (tn !== tn) return NaN;
      const s = reReplace(PAREN_RE, str, ' ');
      if (reExec(ZONE_RE, s) || reExec(DATE_ONLY_ISO, str)) return tn;
      // Read the wall-clock fields by parsing the same string as UTC. Don't derive them
      // from the native offset: some V8 builds parse historical dates with LMT but report
      // a different getTimezoneOffset() for the same instant (seen in Brave 158).
      const asUtc = rApply(dParse, ND, [reExec(ISO_LOCAL, s) ? s + 'Z' : s + ' GMT']);
      if (asUtc === asUtc && MathAbs(asUtc - tn) <= 36 * 3600000) return fromWall(asUtc);
      const realOff = rApply(dGetTZO, new ND(tn), []);
      return fromWall(tn - realOff * 60000);
    }
    hookMethod(ND, 'parse', (self, args) => parseLocal('' + args[0]));
    /** What `new Date(object)` works with: a Date's own time, else the object as a primitive. */
    const TO_PRIM = Symbol.toPrimitive;
    const isPrim = (v) => v === null || (typeof v !== 'object' && typeof v !== 'function');
    function datePrimitive(o) {
      try {
        return getTime(o);
      } catch (_) { /* not a Date */ }
      const exotic = o[TO_PRIM];
      if (exotic !== undefined && exotic !== null) {
        const v = rApply(exotic, o, ['default']);
        if (isPrim(v)) return v;
      } else {
        for (let i = 0; i < 2; i++) {
          const f = i ? o.toString : o.valueOf;
          if (typeof f !== 'function') continue;
          const v = rApply(f, o, []);
          if (isPrim(v)) return v;
        }
      }
      throw new G.TypeError('Cannot convert object to primitive value');
    }

    // document.lastModified is written in local time ("01/31/2026 13:05:09")
    if (!isWorker && G.Document) {
      hookAccessor(G.Document.prototype, 'lastModified', (self, og) => {
        const r = rApply(og, self, []);
        const t = rApply(dParse, ND, [r]);
        if (t !== t) return r;
        rApply(dSetTime, tmp, [toWall(t)]);
        return p2(rApply(U.getMonth, tmp, []) + 1) + '/' + p2(rApply(U.getDate, tmp, [])) + '/' + strPad('' + rApply(U.getFullYear, tmp, []), 4, '0') +
          ' ' + p2(rApply(U.getHours, tmp, [])) + ':' + p2(rApply(U.getMinutes, tmp, [])) + ':' + p2(rApply(U.getSeconds, tmp, []));
      });
    }

    hookCtor(G, 'Date', {
      construct(t, args, nt) {
        let a = args;
        if (args.length >= 2) {
          const w = rApply(dUTC, ND, args);
          a = [w !== w ? NaN : fromWall(w)];
        } else if (args.length === 1) {
          const v = args[0] !== null && (typeof args[0] === 'object' || typeof args[0] === 'function')
            ? datePrimitive(args[0]) : args[0];
          a = [typeof v === 'string' ? parseLocal(v) : v];
        }
        return rConstruct(t, a, nt);
      },
      apply() {
        return toStr(rApply(dNow, ND, []));
      },
    });

    // Temporal.Now (if shipped)
    const TN = G.Temporal && G.Temporal.Now;
    if (TN) {
      hookMethod(TN, 'timeZoneId', (self, args, orig) => {
        rApply(orig, self, args);
        return T;
      });
      for (const k of each(['zonedDateTimeISO', 'plainDateTimeISO', 'plainDateISO', 'plainTimeISO'])) {
        hookMethod(TN, k, (self, args, orig) => rApply(orig, self, [args[0] === undefined ? T : args[0]]));
      }
    }
  }

  // Date.prototype.toLocale* and Intl constructors (timezone and/or locale defaults)
  if (T || L) {
    const DP = G.Date.prototype;
    for (const k of each(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'])) {
      hookMethod(DP, k, (self, args, orig) => {
        const loc = args[0] === undefined && L ? L : args[0];
        return rApply(orig, self, [loc, withTz(args[1])]);
      });
    }
    const I = G.Intl;
    const names = ['DateTimeFormat', 'NumberFormat', 'Collator', 'PluralRules', 'RelativeTimeFormat', 'ListFormat', 'Segmenter', 'DurationFormat', 'DisplayNames'];
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      const useTz = !!T && name === 'DateTimeFormat';
      if (typeof I[name] !== 'function' || (!L && !useTz)) continue;
      const mapArgs = (args) => {
        const a = [args[0], args[1]];
        if (L && a[0] === undefined) a[0] = L;
        if (useTz) a[1] = withTz(a[1]);
        return a;
      };
      hookCtor(I, name, {
        construct: (t, args, nt) => rConstruct(t, mapArgs(args), nt),
        apply: (t, self, args) => rApply(t, self, mapArgs(args)),
      });
    }
    // Temporal objects format like Intl: default locale, and Instant also the default timezone
    // (ZonedDateTime carries its own zone and throws on a timeZone option; Plain* ignore it).
    const TP = G.Temporal;
    if (TP) {
      for (const k of each(['Instant', 'ZonedDateTime', 'PlainDateTime', 'PlainDate', 'PlainTime', 'PlainYearMonth', 'PlainMonthDay', 'Duration'])) {
        const P = TP[k] && TP[k].prototype;
        const zoneArg = k === 'Instant' && !!T;
        if (!P || typeof P.toLocaleString !== 'function' || (!L && !zoneArg)) continue;
        hookMethod(P, 'toLocaleString', (self, args, orig) =>
          rApply(orig, self, [args[0] === undefined && L ? L : args[0], zoneArg ? withTz(args[1]) : args[1]]));
      }
    }
    if (L) {
      hookMethod(G.Number.prototype, 'toLocaleString', (self, args, orig) =>
        rApply(orig, self, [args[0] === undefined ? L : args[0], args[1]]));
      if (G.BigInt) {
        hookMethod(G.BigInt.prototype, 'toLocaleString', (self, args, orig) =>
          rApply(orig, self, [args[0] === undefined ? L : args[0], args[1]]));
      }
      hookMethod(G.String.prototype, 'localeCompare', (self, args, orig) =>
        rApply(orig, self, [args[0], args[1] === undefined ? L : args[1], args[2]]));
    }
  }
}
