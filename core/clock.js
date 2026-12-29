// Timezone (Date, Intl, Temporal) — only if it differs from the real zone
function coverClock(K) {
  const { cfg, G, onMove, api, M, isWorker, hookMethod, hookAccessor, hookCtor } = K;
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
  // No prototype on options: a page can put its own on Object.prototype, and the browser would read them.
  const fieldsIn = (zone) => new NDTF('en-US', {
    __proto__: null, timeZone: zone, hourCycle: 'h23', era: 'short',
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
  // A date names its zone in the browser's language. To change that word, the clock has to be ours.
  if (L && !T && M.timezone && NDTF) {
    try {
      T = new NDTF().resolvedOptions().timeZone || null;
      F = T && fieldsIn(T);
    } catch (_) {
      T = null;
    }
  }
  /**
   * The language to format with. The browser uses its own not only when none is given, but also for an
   * empty list and for one with nothing it knows, so those get ours too.
   */
  const canonical = G.Intl && G.Intl.getCanonicalLocales;
  const localeFor = (name) => {
    const C = G.Intl && G.Intl[name];
    const supported = C && C.supportedLocalesOf;
    const known = new Map(); // for one language given as text: the usual, and often in a loop
    const read = (given) => {
      const list = rApply(canonical, G.Intl, [given]); // once: an object could answer differently the next time
      rSetProto(list, null);
      return list.length && (!supported || rApply(supported, C, [list]).length) ? list : null;
    };
    return (given) => {
      if (!L) return given;
      if (given === undefined) return L;
      if (typeof given !== 'string') return read(given) || L;
      let ok = mapGet(known, given);
      if (ok === undefined) {
        ok = !!read(given);
        if (mapSizeGet(known) < 200) mapSet(known, given, ok);
      }
      return ok ? given : L;
    };
  };
  if (L) {
    api.can.locale = true;
    onMove((to) => { if (to.locale) L = to.locale; });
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

  const dGetTime = G.Date.prototype.getTime;
  const getTime = (d) => rApply(dGetTime, d, []);
  /** The time of what a page called `orig` on. If that is no Date, the browser's own function says so: each has its own words for it. */
  const timeOf = (self, orig) => {
    try {
      return getTime(self);
    } catch (_) {
      rApply(orig, self, []);
      throw _;
    }
  };

  if (T) {
    const ND = G.Date;
    const DP = ND.prototype;
    const dSetTime = DP.setTime;
    const dGetTZO = DP.getTimezoneOffset;
    const dUTC = ND.UTC;
    const dParse = ND.parse;
    const dNow = ND.now;
    const U = ObjCreate(null);
    for (const k of each(['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'])) {
      U['get' + k] = DP['getUTC' + k];
      if (k !== 'Day') U['set' + k] = DP['setUTC' + k];
    }
    const fFormatToParts = NDTF.prototype.formatToParts;
    const fResolved = NDTF.prototype.resolvedOptions;
    const tmp = new ND(0);
    const cache = new Map();
    // Old clocks were off by seconds. Older browsers leave those out of getTimezoneOffset(): this one, too?
    const old = new ND(-133333333334 * 60000);
    const wholeMinutes = rApply(dGetTZO, old, []) % 1 === 0 && rApply(DP.getSeconds, old, []) !== 0;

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
        const age = y > 270000 ? 1 : y < -270000 ? -1 : 0;
        rApply(U.setFullYear, tmp, [y - age * 400, mo - 1, d]);
        rApply(U.setHours, tmp, [h, mi, s, 0]);
        const wall = getTime(tmp) + age * AGE;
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
    // At both ends of what a Date can hold, the time on the wall is past the end. The calendar repeats every
    // 400 years, weekdays too, so it's read there, and the years put back.
    const END = 8.64e15;
    const AGE = 146097 * 86400000;
    const agesOff = (w) => (w > END ? 1 : w < -END ? -1 : 0);
    const inRange = (t) => (t > END ? END : t < -END ? -END : t);
    /** Put a time on the wall into `tmp`. The answer has to be added to its year. */
    const setWall = (w) => {
      const n = agesOff(w);
      rApply(dSetTime, tmp, [w - n * AGE]);
      return n * 400;
    };
    // Where clocks change, a time on the wall can come twice (the first one counts) or not at all (it's read with the
    // offset from before the change).
    const DAY = 86400000;
    function fromWall(w) {
      if (w !== w) return NaN;
      const before = offsetAt(inRange(w - DAY));
      const t = w - before * 60000;
      if (offsetAt(inRange(t)) === before) return t;
      const after = offsetAt(inRange(w + DAY));
      const t2 = w - after * 60000;
      return offsetAt(inRange(t2)) === after ? t2 : t;
    }
    function wallField(self, utcGetter, orig) {
      const t = timeOf(self, orig);
      if (t !== t) return NaN;
      const years = setWall(toWall(t));
      const v = rApply(utcGetter, tmp, []);
      return utcGetter === U.getFullYear ? v + years : v;
    }

    // getters
    for (const k of each(['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'])) {
      const ug = U['get' + k];
      hookMethod(DP, 'get' + k, (self, args, orig) => wallField(self, ug, orig));
    }
    if (DP.getYear) hookMethod(DP, 'getYear', (self, args, orig) => {
      const y = wallField(self, U.getFullYear, orig);
      return y !== y ? NaN : y - 1900;
    });
    hookMethod(DP, 'getTimezoneOffset', (self, args, orig) => {
      const t = timeOf(self, orig);
      if (t !== t) return NaN;
      const r = -offsetAt(t);
      return (!wholeMinutes ? r : r < 0 ? -MathFloor(-r) : MathFloor(r)) || 0;
    });

    const ROOM = 400 * 86400000;
    const farYear = (y) => (y > 270000 ? 1 : y < -270000 ? -1 : 0);
    /** The first `most` arguments as numbers, in order, as the browser reads them. */
    const numbers = (args, most) => {
      const a = [];
      for (let i = 0; i < args.length && i < most; i++) arrPush(a, +args[i]);
      return a;
    };

    // setters
    function makeSetter(us, nanToZero) {
      return (self, args, orig) => {
        const t = timeOf(self, orig);
        const w = t !== t ? (nanToZero ? 0 : NaN) : toWall(t);
        // Near the ends of what a Date can hold, all this is done 400 years away, where there is room.
        let n = w > END - ROOM ? 1 : w < ROOM - END ? -1 : 0;
        const d = new ND(w - n * AGE);
        let a = args;
        if (us === U.setFullYear) { // this one says which year it wants
          a = numbers(args, 3);
          n = a.length ? farYear(a[0]) : 0;
          if (n) a[0] -= n * 400;
        }
        rApply(us, d, a); // performs ToNumber on args like the native setter
        const nw = getTime(d) + n * AGE;
        return rApply(dSetTime, self, [nw !== nw ? NaN : fromWall(nw)]);
      };
    }
    for (const k of each(['FullYear', 'Month', 'Date', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'])) {
      hookMethod(DP, 'set' + k, makeSetter(U['set' + k], k === 'FullYear'));
    }
    if (DP.setYear) hookMethod(DP, 'setYear', (self, args, orig) => {
      timeOf(self, orig);
      let y = +args[0];
      if (y === y && y >= 0 && y <= 99) y += 1900;
      return makeSetter(U.setFullYear, true)(self, [y], orig);
    });

    // string forms
    const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const p2 = (n) => strPad('' + n, 2, '0');
    let nameFmt = null;
    let summerFmt = null; // the same in English, to tell summer time
    const namesIn = (zone, lang) => new NDTF(lang || L || undefined, { __proto__: null, timeZone: zone, timeZoneName: 'long' });
    try {
      nameFmt = namesIn(T);
      summerFmt = namesIn(T, 'en-US');
    } catch (_) { /* ignore */ }
    const nameCache = new Map();
    let named = 0;
    const nameAt = (fmt, t) => {
      try {
        const parts = rApply(fFormatToParts, fmt, [t]);
        for (let i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') return parts[i].value;
      } catch (_) { /* ignore */ }
      return '';
    };
    /** Outside 1970 to 2037 the browser decides on summer time by a recent year with the same calendar. */
    const recent = (t) => {
      if (t >= 0 && t <= 2147483647000) return t;
      rApply(dSetTime, tmp, [t]);
      const y = rApply(U.getFullYear, tmp, []);
      const first = rApply(dUTC, ND, [2000, 0, 1]) + daysTo(y) * 86400000;
      const weekday = (((first / 86400000 + 4) % 7) + 7) % 7; // counted, not asked: the first year there is began before the first Date
      const like = ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 1956 : 1967) + (weekday * 12) % 28;
      return rApply(dUTC, ND, [2008 + (like + 84 - 2008) % 28, 0, 1]) + t - first;
    };
    /** Days from 2000-01-01 to the first of January of `y`. */
    const daysTo = (y) => (y - 2000) * 365 + MathFloor((y - 1997) / 4) - MathFloor((y - 1901) / 100) + MathFloor((y - 1601) / 400);
    const summerAt = (t) => {
      const name = nameAt(summerFmt, recent(t));
      if (reExec(/Daylight|Summer|Irish Standard/, name)) return true;
      // These have no words for it: a number that is ahead of their usual one is summer time.
      return reExec(/^GMT\+0[12]/, name) !== null && reExec(/^(?:Africa\/(?:Casablanca|El_Aaiun)|Antarctica\/Troll)$/, T) !== null;
    };
    /** As the browser does it: a zone has two names, standard and summer time, and old dates get today's. */
    function tzName(t, off) {
      const key = off + ':' + MathFloor(t / 86400000);
      const hit = mapGet(nameCache, key);
      if (hit !== undefined) return hit;
      const summer = summerAt(t);
      let name = mapGet(nameCache, summer);
      if (name === undefined) {
        const now = rApply(dNow, ND, []);
        const month = 2629800000;
        for (let i = 0; i < 12 && name === undefined; i++) if (summerAt(now + i * month) === summer) name = nameAt(nameFmt, now + i * month);
        // No summer time any more: the name it had when the winters before and after were called what the time is now.
        const rest = name === undefined && nameAt(nameFmt, now);
        for (let at = now; at > 0 && name === undefined; at -= 2 * month) if (summerAt(at) && nameAt(nameFmt, at - 6 * month) === rest && nameAt(nameFmt, at + 6 * month) === rest) name = nameAt(nameFmt, at);
        if (name === undefined) name = nameAt(nameFmt, t);
        mapSet(nameCache, summer, name);
      }
      if (++named % 5000) mapSet(nameCache, key, name); else mapClear(nameCache);
      return name;
    }
    // The VPN moved: the clock of an open page follows, as it does when a computer's timezone changes.
    onMove((to) => {
      if (!to.timezone) return;
      const f = fieldsIn(to.timezone); // throws before anything changed if the zone is unknown here
      nameFmt = namesIn(to.timezone);
      summerFmt = namesIn(to.timezone, 'en-US');
      F = f;
      T = rApply(fResolved, f, []).timeZone || to.timezone;
      mapClear(cache);
      mapClear(nameCache);
    });
    function pieces(t) {
      const off = offsetAt(t);
      const years = setWall(t + off * 60000);
      const y = rApply(U.getFullYear, tmp, []) + years;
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
    hookMethod(DP, 'toString', (self, args, orig) => toStr(timeOf(self, orig)));
    hookMethod(DP, 'toDateString', (self, args, orig) => {
      const t = timeOf(self, orig);
      return t !== t ? 'Invalid Date' : pieces(t).date;
    });
    hookMethod(DP, 'toTimeString', (self, args, orig) => {
      const t = timeOf(self, orig);
      return t !== t ? 'Invalid Date' : pieces(t).time;
    });

    // parsing local-time strings
    // Does the string name its own zone? A zone word or "Z", or a signed offset: but a sign only
    // means an offset after a time, and a word only counts after a number ("2024-1-15" is a local date, not UTC-15).
    const ZONE_RE = /\d(?:.*\b)?(?:Z|GMT|UTC|UT|[ECMP][SD]T)(?![a-z])|\d:[\d:.]*\s*(?:[AP]M)?\s*[+-]\s*\d/i;
    /** The parser skips comments: also one inside another, and one that never ends. */
    const withoutComments = (str) => {
      let out = '';
      let from = 0;
      let deep = 0;
      for (let i = 0; i < str.length; i++) {
        const c = strCharCodeAt(str, i);
        if (c === 40) { // (
          if (!deep++) out += strSlice(str, from, i) + ' ';
        } else if (c === 41 && deep && !--deep) from = i + 1; // )
      }
      return deep ? out : out + strSlice(str, from);
    };
    // Only these mean UTC: other lengths of year, and "-2024", are local time.
    const DATE_ONLY_ISO = /^(?:\d{4}|[+-]\d{6})(?:-\d\d(?:-\d\d)?)?$/;
    const ISO_LOCAL = /^(?:\d{4}|[+-]\d{6})(?:-\d\d(?:-\d\d)?)?T/i;
    const parseLocal = (str) => {
      const t = readLocal(str);
      return MathAbs(t) <= END ? t : NaN;
    };
    function readLocal(str) {
      const tn = rApply(dParse, ND, [str]);
      if (tn !== tn) return NaN;
      const s = withoutComments(str);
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
        if (typeof exotic !== 'function') new ND({ [TO_PRIM]: exotic }); // eslint-disable-line no-new -- the browser's own error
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

    /** A local time past the last UTC one can still be a time: `new Date(275760, 8, 13, 1)` east of London. */
    const atTheEnd = (a) => {
      const n = farYear(a[0]);
      if (!n) return NaN;
      a[0] -= n * 400;
      return rApply(dUTC, ND, a) + n * AGE;
    };

    hookCtor(G, 'Date', {
      construct(t, args, nt) {
        let a = args;
        if (args.length >= 2) {
          const n = numbers(args, 7);
          let w = rApply(dUTC, ND, n);
          if (w !== w) w = atTheEnd(n);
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
    const dateLocale = localeFor('DateTimeFormat');
    // Without options the browser keeps one formatter. Given a timezone it makes a new one each time, which
    // takes 30 times as long. So for these calls we keep ours: the same parts, as the language spec lists them.
    const DAY = { __proto__: null, year: 'numeric', month: 'numeric', day: 'numeric' };
    const TIME = { __proto__: null, hour: 'numeric', minute: 'numeric', second: 'numeric' };
    const PARTS = { __proto__: null, toLocaleString: [DAY, TIME], toLocaleDateString: [DAY], toLocaleTimeString: [TIME] };
    const formatOf = NDTF && rGOPD(NDTF.prototype, 'format').get;
    let kept = new Map();
    const formatter = (k, lang) => {
      const key = k + '|' + T + '|' + lang;
      let f = mapGet(kept, key);
      if (f === undefined) {
        const o = { __proto__: null, timeZone: T };
        for (let i = 0; i < PARTS[k].length; i++) for (const p in PARTS[k][i]) o[p] = PARTS[k][i][p];
        f = rApply(formatOf, new NDTF(lang, o), []);
        if (mapSizeGet(kept) >= 50) kept = new Map();
        mapSet(kept, key, f);
      }
      return f;
    };
    for (const k of each(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'])) {
      hookMethod(DP, k, (self, args, orig) => {
        if (T && formatOf && args[1] === undefined && (args[0] === undefined || typeof args[0] === 'string')) {
          const t = timeOf(self, orig);
          return t !== t ? 'Invalid Date' : formatter(k, dateLocale(args[0]))(t);
        }
        return rApply(orig, self, [dateLocale(args[0]), withTz(args[1])]);
      });
    }
    const I = G.Intl;
    const names = ['DateTimeFormat', 'NumberFormat', 'Collator', 'PluralRules', 'RelativeTimeFormat', 'ListFormat', 'Segmenter', 'DurationFormat', 'DisplayNames', 'v8BreakIterator'];
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      const useTz = !!T && name === 'DateTimeFormat';
      if (typeof I[name] !== 'function' || (!L && !useTz)) continue;
      const locale = localeFor(name);
      const mapArgs = (args) => {
        const a = [locale(args[0]), args[1]];
        if (useTz) a[1] = withTz(a[1]);
        return a;
      };
      // These two leave the country out of a language that was asked for ("de"), but not out of the browser's own ("de-DE").
      const own = L && (name === 'Collator' || name === 'PluralRules') ? new WeakMap() : null;
      const noted = (f, a, given) => {
        if (own && a !== given) wmSet(own, f, a);
        return f;
      };
      hookCtor(I, name, {
        construct: (t, args, nt) => {
          const a = mapArgs(args);
          return noted(rConstruct(t, a, nt), a[0], args[0]);
        },
        apply: (t, self, args) => {
          const a = mapArgs(args);
          return noted(rApply(t, self, a), a[0], args[0]);
        },
      });
      if (own) {
        hookMethod(I[name].prototype, 'resolvedOptions', (self, args, orig) => {
          const r = rApply(orig, self, args);
          const from = wmGet(own, self);
          if (typeof from === 'string') r.locale = from;
          return r;
        });
      }
    }
    // Temporal objects format like Intl: default locale, and Instant also the default timezone
    // (ZonedDateTime carries its own zone and throws on a timeZone option; Plain* ignore it).
    const TP = G.Temporal;
    if (TP) {
      for (const k of each(['Instant', 'ZonedDateTime', 'PlainDateTime', 'PlainDate', 'PlainTime', 'PlainYearMonth', 'PlainMonthDay', 'Duration'])) {
        const P = TP[k] && TP[k].prototype;
        const zoneArg = k === 'Instant' && !!T;
        if (!P || typeof P.toLocaleString !== 'function' || (!L && !zoneArg)) continue;
        const locale = k === 'Duration' ? localeFor('DurationFormat') : dateLocale;
        hookMethod(P, 'toLocaleString', (self, args, orig) =>
          rApply(orig, self, [locale(args[0]), zoneArg ? withTz(args[1]) : args[1]]));
      }
    }
    if (L) {
      const numberLocale = localeFor('NumberFormat');
      const collatorLocale = localeFor('Collator');
      const anyLocale = localeFor('');
      hookMethod(G.Number.prototype, 'toLocaleString', (self, args, orig) =>
        rApply(orig, self, [numberLocale(args[0]), args[1]]));
      if (G.BigInt) {
        hookMethod(G.BigInt.prototype, 'toLocaleString', (self, args, orig) =>
          rApply(orig, self, [numberLocale(args[0]), args[1]]));
      }
      hookMethod(G.String.prototype, 'localeCompare', (self, args, orig) =>
        rApply(orig, self, [args[0], collatorLocale(args[1]), args[2]]));
      // in Turkish and a few others some letters change differently
      for (const k of each(['toLocaleUpperCase', 'toLocaleLowerCase'])) {
        hookMethod(G.String.prototype, k, (self, args, orig) => rApply(orig, self, [anyLocale(args[0])]));
      }
    }
  }
}
