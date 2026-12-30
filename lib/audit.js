/**
 * Consistency audit ("what sites see").
 *
 * auditProbe() is injected into the active tab's MAIN world with chrome.scripting.executeScript,
 * so it reads exactly what page scripts read (Alibi's hooks included): the page itself, a fresh
 * same-origin iframe and a dedicated worker. It must stay self-contained: executeScript
 * serializes the function source, so it can't use anything from this module's scope.
 *
 * scoreAudit() compares those readings with the VPN exit and with each other. It is pure, so
 * the unit tests can run it in Node.
 */

import { sameTz } from './tzname.js';
import { fakesDevice, shortGpu } from './personas.js';
import { addedFonts } from './fonts.js';

export async function auditProbe(opts) {
  const withRtc = !opts || opts.webrtc !== false;
  const device = !!(opts && opts.device); // also compare graphics, canvas and fonts across workers
  const added = (opts && opts.fonts) || [];
  const name = (opts && opts.name) || ''; // tells these workers from the page's own
  const year = new Date().getUTCFullYear();
  const JAN = Date.UTC(year, 0, 15, 12);
  const JUL = Date.UTC(year, 6, 15, 12);
  const readRealm = (W) => {
    const ro = new W.Intl.DateTimeFormat().resolvedOptions();
    return {
      jan: new W.Date(JAN).getTimezoneOffset(),
      jul: new W.Date(JUL).getTimezoneOffset(),
      intlTz: ro.timeZone,
      intlLocale: ro.locale,
      numLocale: new W.Intl.NumberFormat().resolvedOptions().locale,
      lang: W.navigator.language,
      langs: Array.from(W.navigator.languages || []),
      // Temporal (Chrome 144+): its own clock API, easy to forget when spoofing
      temporalTz: W.Temporal ? W.Temporal.Now.timeZoneId() : null,
      temporalFmt: W.Temporal ? W.Temporal.Instant.fromEpochMilliseconds(JAN).toLocaleString() : null,
      dateFmt: new W.Date(JAN).toLocaleString(),
    };
  };
  // Runs in the page and, from its source, in the workers: the same test must give the same answer.
  function deviceProbe(fonts) {
    const o = { cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory, tz: new Intl.DateTimeFormat().resolvedOptions().timeZone, lang: navigator.language };
    const x = new OffscreenCanvas(220, 60).getContext('2d');
    x.fillStyle = '#f60';
    x.fillRect(0, 0, 200, 50);
    x.fillStyle = '#069';
    x.font = '18px Arial';
    x.fillText('Cwm fjordbank 123', 3, 25);
    let h = 0;
    for (const b of x.getImageData(0, 0, 220, 60).data) h = (h * 31 + b) | 0;
    o.canvas = h;
    try {
      const gl = new OffscreenCanvas(8, 8).getContext('webgl');
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      o.gpu = gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
      gl.getExtension('WEBGL_lose_context').loseContext();
    } catch (_) { /* no WebGL */ }
    o.fonts = fonts.filter((f) => ['monospace', 'serif'].some((g) => {
      x.font = `40px ${g}`;
      const plain = x.measureText('mmmwwlli').width;
      x.font = `40px "${f}", ${g}`;
      return x.measureText('mmmwwlli').width !== plain;
    }));
    return o;
  }
  // The usual hidden sound test twice, and a sound whose result anyone can work out.
  const soundProbe = async () => {
    const render = async (build) => {
      const c = new OfflineAudioContext(1, 5000, 44100);
      build(c);
      return (await c.startRendering()).getChannelData(0);
    };
    const usual = (c) => {
      const o = c.createOscillator();
      o.type = 'triangle';
      o.frequency.value = 10000;
      const k = c.createDynamicsCompressor();
      o.connect(k);
      k.connect(c.destination);
      o.start(0);
    };
    const a = await render(usual);
    const b = await render(usual);
    const known = await render((c) => {
      const s = c.createConstantSource();
      s.offset.value = 0.3;
      s.connect(c.destination);
      s.start();
    });
    return { same: a.every((v, i) => v === b[i]), exact: known.every((v) => v === Math.fround(0.3)), brave: !!navigator.brave };
  };
  const out = { jan: JAN, jul: JUL, page: null, iframe: null, worker: null, webrtc: null, geo: null, device: null };
  try {
    out.page = readRealm(window);
  } catch (e) {
    out.page = { error: String(e && e.message) };
  }

  try {
    const f = document.createElement('iframe');
    f.style.cssText = 'display:none';
    (document.body || document.documentElement).appendChild(f);
    try {
      out.iframe = readRealm(f.contentWindow);
    } finally {
      f.remove();
    }
  } catch (e) {
    out.iframe = { error: String(e && e.message) };
  }

  out.worker = await new Promise((resolve) => {
    let url = null;
    let w = null;
    const done = (v) => {
      try { if (w) w.terminate(); } catch (_) { /* ignore */ }
      try { if (url) URL.revokeObjectURL(url); } catch (_) { /* ignore */ }
      resolve(v);
    };
    const timer = setTimeout(() => done({ error: 'no answer (blocked by the page?)' }), 2500);
    try {
      const src = `const ro=new Intl.DateTimeFormat().resolvedOptions();postMessage({jan:new Date(${JAN}).getTimezoneOffset(),` +
        `jul:new Date(${JUL}).getTimezoneOffset(),intlTz:ro.timeZone,intlLocale:ro.locale,` +
        `numLocale:new Intl.NumberFormat().resolvedOptions().locale,lang:navigator.language,langs:Array.from(navigator.languages||[])});`;
      url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      w = new Worker(url, { name });
      w.onmessage = (e) => { clearTimeout(timer); done(e.data); };
      w.onerror = (e) => { clearTimeout(timer); e.preventDefault(); done({ error: 'worker failed (page CSP?)' }); };
    } catch (e) {
      clearTimeout(timer);
      done({ error: String(e && e.message) });
    }
  });

  if (device) {
    const d = { page: null, worker: null, shared: null, layoutFonts: null, sw: null, audio: null };
    const all = ['Arial', 'Segoe UI', 'Georgia', ...added];
    const attempt = (f) => { try { return f(); } catch (e) { return { error: String(e && e.message) }; } };
    d.page = attempt(() => deviceProbe(all));
    try { d.audio = await soundProbe(); } catch (_) { /* no audio here */ }
    const ask = (shared) => new Promise((resolve) => {
      let w = null;
      let url = null;
      const timer = setTimeout(() => finish({ error: 'no answer (blocked by the page?)' }), 3000);
      const finish = (v) => {
        clearTimeout(timer);
        try { if (w && !shared) w.terminate(); } catch (_) { /* ignore */ }
        if (url) URL.revokeObjectURL(url);
        resolve(v);
      };
      try {
        const run = `(()=>{try{return (${String(deviceProbe)})(${JSON.stringify(all)})}catch(e){return {error:String(e&&e.message)}}})()`;
        const src = shared ? `onconnect=(e)=>{e.ports[0].postMessage(${run});setTimeout(close,50)}` : `postMessage(${run})`;
        url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
        w = shared ? new SharedWorker(url, { name }) : new Worker(url, { name });
        (shared ? w.port : w).onmessage = (e) => finish(e.data);
        w.onerror = (e) => { e.preventDefault(); finish({ error: 'could not start (page rules?)' }); };
      } catch (e) {
        finish({ error: String(e && e.message) });
      }
    });
    d.worker = await ask(false);
    d.shared = typeof SharedWorker === 'undefined' ? null : await ask(true);
    // Fonts as text in the page layout shows them.
    d.layoutFonts = attempt(() => {
      const s = document.createElement('span');
      s.style.cssText = 'position:absolute;left:-9999px;top:0;font-size:40px;white-space:nowrap;visibility:hidden';
      s.textContent = 'mmmwwlli';
      (document.body || document.documentElement).appendChild(s);
      const width = (f) => { s.style.setProperty('font-family', f, 'important'); return s.getBoundingClientRect().width; };
      const found = added.filter((f) => ['monospace', 'serif'].some((g) => width(g) !== width(`"${f}", ${g}`)));
      s.remove();
      return found;
    });
    try {
      d.sw = { installed: (await navigator.serviceWorker.getRegistrations()).length };
    } catch (_) { /* http page, or storage blocked */ }
    out.device = d;
  }

  // WebRTC without any STUN server: shows what the browser hands out locally, no network traffic.
  out.webrtc = !withRtc ? null : await new Promise((resolve) => {
    const addrs = new Set();
    let pc = null;
    const finish = () => {
      try { pc.close(); } catch (_) { /* ignore */ }
      resolve({ addrs: Array.from(addrs) });
    };
    try {
      pc = new RTCPeerConnection({ iceServers: [] });
      pc.createDataChannel('a');
      const timer = setTimeout(finish, 2000);
      pc.onicecandidate = (e) => {
        if (!e.candidate) { clearTimeout(timer); finish(); return; }
        const parts = String(e.candidate.candidate || '').split(' ');
        if (parts[4]) addrs.add(parts[4]);
      };
      pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => { clearTimeout(timer); finish(); });
    } catch (e) {
      resolve({ addrs: [], error: String(e && e.message) });
    }
  });

  // Geolocation: never trigger a permission prompt; only read coordinates if already allowed.
  out.geo = await (async () => {
    try {
      const st = await navigator.permissions.query({ name: 'geolocation' });
      if (st.state !== 'granted') return { permission: st.state };
      const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { timeout: 3000, maximumAge: 60000 }));
      return { permission: 'granted', lat: pos.coords.latitude, lon: pos.coords.longitude };
    } catch (e) {
      return { permission: 'unknown', error: String(e && e.message) };
    }
  })();
  return out;
}

// ---------------------------------------------------------------- scoring

/** Offset in getTimezoneOffset() convention (minutes, UTC - local) of `tz` at instant `ms`. */
export function tzOffset(tz, ms) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
  const p = {};
  for (const x of f.formatToParts(ms)) p[x.type] = x.value;
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return -Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

const langOf = (tag) => String(tag || '').split('-')[0].toLowerCase();
const regionOf = (tag) => {
  const m = /^[a-z]{2,3}(?:-[A-Za-z]{4})?-([A-Za-z]{2})\b/.exec(String(tag || ''));
  return m ? m[1].toUpperCase() : '';
};

/** Parse an Accept-Language header into its language tags, in order. */
export function parseAcceptLanguage(h) {
  return String(h || '').split(',').map((x) => x.split(';')[0].trim()).filter(Boolean);
}

/**
 * Do the header languages and navigator.languages agree? Chrome adds the base language to the
 * header by itself (languages ['en-US'] -> header 'en-US,en;q=0.9'), so a base language that
 * JavaScript doesn't list is ignored when JavaScript lists a regional form of it.
 */
export function sameLanguages(header, langs) {
  const lower = (a) => a.map((x) => x.toLowerCase());
  const js = lower(langs);
  const kept = lower(header).filter((h) => js.includes(h) || h.includes('-') || !js.some((l) => l.startsWith(h + '-')));
  return kept.join() === js.join();
}

function classifyAddr(a) {
  if (/\.local$/i.test(a)) return 'mdns';
  if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a)) return 'private';
  if (/^(fe80:|fc|fd|::1$)/i.test(a)) return 'private';
  return 'public';
}

function haversineKm(a, b) {
  const R = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * @param probe  result of auditProbe()
 * @param ctx    { exit: {ip,countryCode,timezone,lat,lon}|null, expectTz, syncLanguage,
 *                 geoMode: 'vpn'|'block'|'real', acceptLanguage: string }
 * @returns {{ rows: {id,label,status,detail}[], score: number|null }}
 *          status: 'ok' | 'warn' | 'bad' | 'info'
 */
export function scoreAudit(probe, ctx) {
  const rows = [];
  const add = (id, label, status, detail) => rows.push({ id, label, status, detail });
  const exit = ctx.exit || null;
  const page = probe.page || {};
  const tz = ctx.expectTz || (exit && exit.timezone) || null;
  const where = exit ? 'the exit' : 'your connection';

  if (page.error) {
    add('page', 'Page', 'bad', `Could not read the page: ${page.error}`);
    return { rows, score: 0 };
  }

  // 1. Date timezone (offsets in winter and summer catch a wrong zone with the same current offset)
  if (tz) {
    const want = [tzOffset(tz, probe.jan), tzOffset(tz, probe.jul)];
    const got = [page.jan, page.jul];
    const okDate = want[0] === got[0] && want[1] === got[1];
    add('date', 'Date timezone', okDate ? 'ok' : 'bad',
      okDate ? `Matches ${tz}` : `Offsets ${fmtOff(got)} vs ${fmtOff(want)} for ${tz}`);
    // 2. Intl timezone (either name for the zone is fine: Chrome uses older names for some)
    if (page.intlTz === tz || sameTz(page.intlTz, tz)) add('intl-tz', 'Intl timezone', 'ok', page.intlTz);
    else {
      const same = tzOffset(page.intlTz, probe.jan) === want[0] && tzOffset(page.intlTz, probe.jul) === want[1];
      add('intl-tz', 'Intl timezone', same ? 'warn' : 'bad',
        same ? `${page.intlTz}: same offsets as ${tz}, different name` : `${page.intlTz}, but ${where} is in ${tz}`);
    }
  }
  if (page.temporalTz) {
    const okT = page.temporalTz === page.intlTz && page.temporalFmt === page.dateFmt;
    add('temporal', 'Temporal clock', okT ? 'ok' : 'bad',
      okT ? page.temporalTz : page.temporalTz !== page.intlTz ? `Temporal says ${page.temporalTz}, Intl says ${page.intlTz}`
        : 'Temporal formats dates in another timezone than Date');
  }
  if (!tz) {
    add('date', 'Timezone', 'info', `No exit timezone to compare with (Date: ${fmtOff([page.jan, page.jul])}, Intl: ${page.intlTz})`);
  }

  if (ctx.uncovered) add('uncovered', 'Rest of the page', 'warn', `${ctx.uncovered} can see your real device`);

  // 3. iframe + worker agree with the page
  const same = (r) => r.jan === page.jan && r.jul === page.jul && r.intlTz === page.intlTz &&
    r.lang === page.lang && (r.langs || []).join() === (page.langs || []).join() && r.intlLocale === page.intlLocale;
  const diff = (r) => {
    const d = [];
    if (r.jan !== page.jan || r.jul !== page.jul || r.intlTz !== page.intlTz) d.push(`timezone ${r.intlTz}`);
    if (r.lang !== page.lang || (r.langs || []).join() !== (page.langs || []).join()) d.push(`languages ${(r.langs || []).join(', ')}`);
    if (r.intlLocale !== page.intlLocale) d.push(`locale ${r.intlLocale}`);
    return d.join('; ');
  };
  for (const [id, label, r] of [['iframe', 'Iframe', probe.iframe], ['worker', 'Worker', probe.worker]]) {
    if (!r) continue;
    if (r.error) add(id, label, 'info', `Not tested: ${r.error}`);
    else if (same(r)) add(id, label, 'ok', 'Same values as the page');
    else {
      let why = '';
      const dg = probe.diag;
      if (id === 'worker' && dg && dg.alibi) {
        if (!dg.workerHooked) why = ` · The page's Worker isn't Alibi's: something replaced it${dg.workerSrc ? ` (${dg.workerSrc})` : ''}`;
        else if (dg.workerFallback) why = ` · Alibi couldn't wrap it (${dg.workerFallback})`;
      }
      add(id, label, 'bad', `Differs from the page: ${diff(r)}${why}`);
    }
  }

  if (probe.device) deviceRows(probe, ctx, add);

  // 4. Language signals agree with each other
  const langs = page.langs || [];
  if (langs[0] && langs[0] !== page.lang) add('nav-lang', 'navigator.language', 'bad', `${page.lang}, but languages[0] is ${langs[0]}`);
  const header = parseAcceptLanguage(ctx.acceptLanguage);
  if (header.length) {
    const okHeader = sameLanguages(header, langs);
    add('accept-language', 'Accept-Language header', okHeader ? 'ok' : 'bad',
      okHeader ? header.join(', ') : `Header sends ${header.join(', ')}, JavaScript says ${langs.join(', ')}`);
  }
  if (langOf(page.intlLocale) !== langOf(page.lang)) {
    add('intl-locale', 'Intl locale', 'warn', `Intl formats as ${page.intlLocale}, navigator.language is ${page.lang}`);
  } else {
    add('intl-locale', 'Intl locale', 'ok', `${page.intlLocale} (numbers: ${page.numLocale})`);
  }
  // 5. Language vs exit country
  if (exit && exit.countryCode) {
    const region = regionOf(page.lang);
    const matches = region === exit.countryCode.toUpperCase();
    if (matches) add('lang-country', 'Language vs exit country', 'ok', `${page.lang} fits ${exit.countryCode}`);
    else add('lang-country', 'Language vs exit country', ctx.syncLanguage ? 'bad' : 'warn',
      ctx.syncLanguage ? `${page.lang} does not fit ${exit.countryCode}` : `${page.lang} in ${exit.countryCode}: normal for travellers, but it is a signal`);
  }

  // 6. WebRTC (skipped by the automatic check: the result is the same on every site)
  const rtc = probe.webrtc;
  if (!rtc) { /* not tested */ } else if (rtc.error) add('webrtc', 'WebRTC', 'info', `Not tested: ${rtc.error}`);
  else {
    const leaks = [];
    for (const a of rtc.addrs) {
      const c = classifyAddr(a);
      if (c === 'private') leaks.push(`local ${a}`);
      if (c === 'public' && (!exit || a !== exit.ip)) leaks.push(a);
    }
    if (leaks.length) add('webrtc', 'WebRTC', 'bad', `Exposes ${leaks.join(', ')}`);
    else add('webrtc', 'WebRTC', 'ok', rtc.addrs.length ? 'Only hidden (mDNS) or exit addresses' : 'No addresses exposed');
  }

  // 7. Geolocation
  const g = probe.geo || {};
  if (ctx.geoMode === 'block') add('geo', 'Geolocation', 'ok', 'Blocked for sites');
  else if (g.permission === 'granted' && typeof g.lat === 'number') {
    if (exit && typeof exit.lat === 'number') {
      const km = Math.round(haversineKm(g, exit));
      add('geo', 'Geolocation', km <= 300 ? 'ok' : 'bad', `${km} km from ${where}`);
    } else add('geo', 'Geolocation', 'info', 'Allowed for this site, no exit location to compare with');
  } else {
    add('geo', 'Geolocation', ctx.geoMode === 'real' && exit ? 'warn' : 'info',
      ctx.geoMode === 'real' && exit ? 'Not allowed here yet. If you allow it, the site gets your real location'
        : `Site has not been allowed (${g.permission || 'unknown'}). It would get ${ctx.geoMode === 'vpn' ? 'a spot near the exit' : 'your real location'}`);
  }

  for (const r of rows) r.fix = r.status === 'ok' || r.status === 'info' ? '' : fixFor(r, ctx);
  const scored = rows.filter((r) => r.status !== 'info');
  const pts = scored.reduce((n, r) => n + (r.status === 'ok' ? 1 : r.status === 'warn' ? 0.5 : 0), 0);
  return { rows, score: scored.length ? Math.round((pts / scored.length) * 100) : null };
}

const gpuShort = (r) => shortGpu(r) || 'none';

/** Graphics, canvas and fonts: do the workers tell the same story as the page? */
function deviceRows(probe, ctx, add) {
  const { page, worker, shared, layoutFonts, sw, audio } = probe.device;
  if (!page || page.error) return;
  const differences = (r) => [
    r.gpu !== page.gpu && `graphics card ${gpuShort(r.gpu)}`,
    r.cores !== page.cores && `${r.cores} threads`,
    r.memory !== page.memory && `${r.memory} GB memory`,
    r.canvas !== page.canvas && 'another canvas image',
    r.tz !== page.tz && `timezone ${r.tz}`,
    r.lang !== page.lang && `language ${r.lang}`,
    // not fonts: Chromium's shared workers measure them differently by themselves
  ].filter(Boolean);

  if (audio) {
    if (audio.brave) add('audio', 'Audio', 'info', 'Brave changes sound by itself, so this can’t be judged here');
    else if (!audio.same || !audio.exact) {
      add('audio', 'Audio', 'bad', audio.same ? 'A sound the site already knows comes back changed' : 'The same sound gives two different results');
    } else {
      const on = ctx.modules && ctx.modules.audio;
      add('audio', 'Audio', on ? 'ok' : 'info', on ? 'Steady, and known sounds stay exact' : 'Shield off: sites get your real sound result');
    }
  }
  if (worker && !worker.error) {
    add('worker-canvas', 'Worker canvas', worker.canvas === page.canvas ? 'ok' : 'bad',
      worker.canvas === page.canvas ? 'Same image as the page' : 'Draws another image than the page');
    const hw = worker.gpu === page.gpu && worker.cores === page.cores && worker.memory === page.memory;
    add('worker-webgl', 'Worker graphics card', hw ? 'ok' : 'bad',
      hw ? gpuShort(page.gpu) : `${gpuShort(worker.gpu)}, ${worker.cores} threads; the page says ${gpuShort(page.gpu)}, ${page.cores} threads`);
    const same = worker.fonts.join() === page.fonts.join();
    add('worker-fonts', 'Worker fonts', same ? 'ok' : 'bad', same ? 'Same fonts as the page' : 'Finds other fonts than the page');
  }
  if (shared) {
    const d = shared.error ? [] : differences(shared);
    add('shared-worker', 'Shared worker', shared.error ? 'info' : d.length ? 'bad' : 'ok',
      shared.error ? `Not tested: ${shared.error}` : d.length ? `Differs from the page: ${d.join(', ')}` : 'Same values as the page');
  }
  if (sw && ctx.fakes) {
    const blocked = (probe.diag && probe.diag.swBlocked) || 0;
    const removed = (probe.diag && probe.diag.swRemoved) || 0;
    if (sw.installed) add('service-worker', 'Service worker', 'warn', 'This site installed one earlier. It sees your real device');
    else if (removed) add('service-worker', 'Service worker', 'ok', 'Alibi just removed one this site installed earlier');
    else if (ctx.modules && ctx.modules.serviceWorkers) {
      add('service-worker', 'Service worker', 'ok', blocked ? 'Blocked: this site tried to install one' : 'None here, and new ones are blocked');
    } else add('service-worker', 'Service worker', 'warn', 'None here, but the site may install one, which sees your real device');
  }
  if (Array.isArray(layoutFonts)) {
    add('layout-fonts', 'Fonts in page text', layoutFonts.length ? 'warn' : 'ok',
      layoutFonts.length ? `Sites can tell you installed ${layoutFonts.slice(0, 4).join(', ')}${layoutFonts.length > 4 ? ` and ${layoutFonts.length - 4} more` : ''}`
        : 'No extra fonts found');
  }
}

/** What the user can change to turn a red or amber row green. */
export function fixFor(row, ctx = {}) {
  const m = ctx.modules || {};
  switch (row.id) {
    case 'date':
    case 'intl-tz':
    case 'temporal':
      if (row.status === 'warn') return 'Reload the tab. If it stays, another extension (e.g. a VPN’s own time-zone feature) is changing Intl: turn that feature off.';
      if (ctx.mode === 'needsUserScripts') return 'Alibi isn’t protecting you: turn on “Allow User Scripts” for it (extension Details).';
      if (m.timezone === false) return 'Turn on the Timezone shield under Preferences → Protection.';
      if (ctx.exit && ctx.syncTimezone === false) return 'Turn on Timezone under Preferences → Connection, then reload the tab.';
      return 'Reload the tab (it was opened before the current settings). If it stays red, another extension is changing the clock.';
    case 'iframe':
      return 'Reload the tab. If it stays red, please report the site: an iframe escaped Alibi.';
    case 'worker':
      if (m.workers === false) return 'Turn on the Workers shield under Preferences → Protection.';
      if (/isn't Alibi's/.test(row.detail || '')) return 'Another extension or the page replaced Worker before Alibi could. Try turning other privacy/VPN extensions off for this site.';
      if (/couldn't wrap/.test(row.detail || '')) return 'This site only allows its own workers, so they see your real device. Alibi can’t change that without weakening the site’s security.';
      return 'Reload the tab. If it stays red, the page blocks Alibi in workers (report the site).';
    case 'worker-canvas':
    case 'worker-webgl':
    case 'worker-fonts':
      return m.workers === false ? 'Turn on the Workers shield under Preferences → Protection.' : 'Reload the tab. If it stays red, please report the site.';
    case 'shared-worker':
      return m.sharedWorkers === false ? 'Turn on the Shared workers shield under Preferences → Protection, then reload the tab.'
        : 'Close this site’s other tabs, then reload this one. If it stays red, please report the site.';
    case 'service-worker':
      return /earlier/.test(row.detail || '') ? (m.serviceWorkers === false ? 'Turn on the Service workers shield under Preferences → Protection: it removes old ones.' : 'Reload the tab: Alibi removes it.')
        : 'Turn on the Service workers shield under Preferences → Protection (or under Broken? if it’s only off here).';
    case 'audio':
      return 'Reload the tab. If it stays red, another extension is changing sound: turn that off.';
    case 'layout-fonts':
      return m.fonts === false ? 'Turn on the Fonts shield under Preferences → Protection.' : 'Reload the tab. If it stays, please report the site.';
    case 'nav-lang':
    case 'accept-language':
      return 'Reload the tab. If it stays, another extension changes the language headers: turn that one off.';
    case 'intl-locale':
      if (m.intl === false) return 'Turn on the Date format shield (under Preferences → Protection, or under Broken? if it’s only off here).';
      return 'Turn on Language under Preferences → Connection, or set Languages under Identity.';
    case 'lang-country':
      if (m.navigator === false) return 'Optional: with Processor, RAM off, sites see your browser’s own language.';
      return row.status === 'bad' ? 'Reload the tab so the new language applies everywhere.'
        : 'Optional: turn on Language under Preferences → Connection.';
    case 'webrtc':
      return 'Pick your VPN type under Preferences → Connection and keep the WebRTC shield on.';
    case 'geo':
      return 'Set Geolocation to “Near VPN exit” or “Block” under Preferences → Connection.';
    default:
      return '';
  }
}

/**
 * Inputs for scoreAudit() from the extension's stored state and a page host.
 * @param state { settings, geo, vpnGeo, persona, real, status }
 * @param site  the page's site (eTLD+1)
 */
export function auditContext(state, site) {
  const { settings: s, persona, real, status } = state;
  const geo = (status && status.lastVpn && state.vpnGeo) || state.geo; // while sites are blocked, pages keep the last VPN's values
  const vpnOn = s.vpn.type !== 'none';
  const excluded = s.excludedSites.includes(site) || !s.enabled;
  const rule = (s.siteRules && s.siteRules[site]) || {};
  const modules = { ...s.modules };
  for (const [k, v] of Object.entries(rule)) if (v === false) modules[k] = false;
  const exit = vpnOn && geo ? geo : null;
  let expectTz;
  if (excluded || rule.timezone === false) expectTz = real && real.timezone;
  else if (exit && exit.timezone && s.vpn.syncTimezone) expectTz = exit.timezone;
  else expectTz = (persona && persona.timezone) || (real && real.timezone);
  const geoMode = excluded || !modules.geolocation ? 'real' : vpnOn ? s.vpn.geolocation : s.vpn.geolocation === 'block' ? 'block' : 'real';
  return {
    exit, expectTz, geoMode, modules, mode: status && status.mode, fakes: !excluded && fakesDevice(persona),
    syncLanguage: vpnOn && s.vpn.syncLanguage && rule.navigator !== false, syncTimezone: s.vpn.syncTimezone,
  };
}

/** Options of the full check from the popup, for this computer's fonts. */
export const fullCheck = (state) => ({ device: true, fonts: state.addedFonts && state.addedFonts.length ? state.addedFonts.slice(0, 60) : addedFonts((state.persona && state.persona.os) || (state.real && state.real.os)) });

/** The Accept-Language header a page on `host` really gets: Alibi's header rule if one applies, else the browser's. */
export async function effectiveAcceptLanguage(host) {
  const matches = (list, h) => (list || []).some((d) => h === d || h.endsWith('.' + d));
  try {
    const rules = await chrome.declarativeNetRequest.getDynamicRules();
    let best = null;
    for (const r of rules) {
      const hdr = r.action && r.action.type === 'modifyHeaders' &&
        (r.action.requestHeaders || []).find((x) => x.header.toLowerCase() === 'accept-language' && x.operation === 'set');
      if (!hdr) continue;
      const c = r.condition || {};
      if (c.resourceTypes && !c.resourceTypes.includes('main_frame')) continue; // a rule for what pages load, not for the page
      if (matches(c.excludedRequestDomains, host) || matches(c.excludedTopDomains, host)) continue;
      if (c.requestDomains && !matches(c.requestDomains, host)) continue;
      if (!best || (r.priority || 1) > best.p) best = { p: r.priority || 1, v: hdr.value };
    }
    if (best) return best.v;
  } catch { /* fall through */ }
  try {
    return (await chrome.i18n.getAcceptLanguages()).join(',');
  } catch {
    return navigator.languages.join(',');
  }
}

/** The result in a few words. Warnings aren't mismatches, but not "everything matches" either. */
export function auditVerdict(rows) {
  const n = (status) => rows.filter((r) => r.status === status).length;
  if (n('bad')) return `${n('bad')} mismatch${n('bad') > 1 ? 'es' : ''} found`;
  if (n('warn')) return `No mismatch, ${n('warn')} to know`;
  return n('ok') ? 'Everything matches' : 'Nothing to compare here';
}

/** One-line summary of the problems, for notifications. */
export function summarizeAudit(result) {
  const bad = result.rows.filter((r) => r.status === 'bad');
  const warn = result.rows.filter((r) => r.status === 'warn');
  if (!bad.length && !warn.length) return 'Everything matches your VPN exit.';
  const top = (bad.length ? bad : warn)[0];
  const more = bad.length + warn.length - 1;
  return `${top.label}: ${top.detail}. ${top.fix}${more > 0 ? ` (+${more} more in the popup)` : ''}`;
}

function fmtOff([a, b]) {
  const one = (m) => {
    const h = -m / 60;
    return `UTC${h >= 0 ? '+' : ''}${Number.isInteger(h) ? h : h.toFixed(2)}`;
  };
  return a === b ? one(a) : `${one(a)}/${one(b)}`;
}
