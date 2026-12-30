# Alibi — Research & Architecture Notes

This document is the Phase 1 analysis behind the extension. It cites the sources
consulted (Dec 2026) and records the design decisions that came out of them,
including the extra requirement: **work alongside a VPN (system app or browser
extension) without fighting it or exposing it.**

---

## 1. Injection timing & context isolation

### What MV3 gives us

| Mechanism | World | Runs before page scripts? | Can carry per-user config synchronously? |
|---|---|---|---|
| `content_scripts` in manifest, `world: "MAIN"`, `run_at: "document_start"` | MAIN | Yes (static scripts are injected first within a lifecycle stage) | **No** – static file only |
| `chrome.scripting.registerContentScripts` (`world: "MAIN"`) | MAIN | Yes, same as static | **No** – files only |
| `chrome.scripting.executeScript` from `webNavigation` | MAIN | **No** – racy, page inline scripts can win | n/a |
| `chrome.userScripts.register({ js: [{ code }], world: "MAIN", runAt: "document_start" })` | MAIN | Yes | **Yes** – the code string *is* the config |

The core problem is that a `document_start` MAIN-world script has no synchronous
way to read `chrome.storage`. Every "bridge" pattern (ISOLATED script → `CustomEvent`
→ MAIN script) is asynchronous, so the first inline `<script>` in `<head>` can read
real values before the config arrives.

**Decision.** `chrome.userScripts` (Chrome 120+) only. `pageScript()` in `lib/sitecfg.js` builds one
strict script with the config inside, so nothing is asynchronous and no global is leaked. Since Chrome
138 the user has to turn on **"Allow User Scripts"**. Without it Alibi injects nothing and says "Not
protected": up to 1.5.0 there was a fallback with content scripts, but a page could run first.

### What a page gets

A page can replace every built-in in its own frame **before** any extension script runs there: poll
`window[0].document` from a `MessageChannel`, and the new document is reachable between its commit and
`document_start`. Up to 1.5.0 that was enough to read the seed out of `TextEncoder.encode`. So the code
that handles the seed uses nothing replaceable: no methods, no iteration, no globals except the unforgeable
`window` and `location`, and objects without a prototype. After it, only this site's values exist.

The core and `bridge.js` (isolated world) talk over a text node in no document. The core gets it in
the `relatedTarget` of one synchronous event at `document_start`; the browser gives each world its own wrapper
for the same node. A `MessageChannel` port would do too, but answers later. Frames of one site find
each other through their bridges and share which realms are patched.

The order isn't certain: right after scripts are registered or changed, the browser can run `bridge.js` 17 to 37 ms
after the core (about 1 in 7 first pages in our test). So the core waits for it, until a `MutationObserver` sees the first
node inside `<html>`, which is still before the page's first script. Scripts that didn't change aren't registered again.

Sandboxed, `data:` and `srcdoc` frames can't be reached by user scripts. Their core is a content
script that gets this site's values from the background, so a script that runs at once in such a frame sees real
values.

### Frames

* Manifest/registered scripts: `all_frames` + `match_about_blank` +
  `match_origin_as_fallback` reach `about:blank`, `about:srcdoc`, `blob:` and
  `data:` frames.
* User scripts: `allFrames: true`. There's no `matchOriginAsFallback`.
* In both cases the browser injects into a **script-created same-origin
  `about:blank` iframe too late**: the parent can do
  `document.body.appendChild(f); f.contentWindow.navigator.hardwareConcurrency`
  in the same task. CreepJS does exactly this (its "phantom" iframe and the nested
  "behemoth" iframe) and then uses the iframe's *own* `Function.prototype.toString`
  to inspect the parent's hooks.

**Decision.** The core is a pure function `alibiCore(cfg, globalObject, ctx)`. In each
realm it patches, it hooks:

* `HTMLIFrameElement/HTMLFrameElement.prototype.contentWindow/contentDocument`
* every DOM insertion path: `appendChild`, `insertBefore`, `replaceChild`,
  `append`/`prepend`/`before`/`after`/`replaceWith`/`replaceChildren`,
  `insertAdjacentElement/HTML`, `innerHTML`/`outerHTML` setters, `setHTMLUnsafe`,
  `document.write(ln)`
* `window.open`

After any of these it walks `window[0..length)` and runs `alibiCore` on every
same-origin child realm **synchronously**, before control goes back to the page. All
realms patched by one script instance share **one registry** of "native source
strings". That way the child realm's `toString` reports the parent's hooks as native,
and the reverse holds too. A private node handed over by `bridge.js` lets a second instance (the
child frame's own injected copy) detect an already-patched realm and merge registries
instead of double-patching. Double-patching would otherwise apply canvas noise twice
and make the iframe's hash differ from the parent's.

Wrappers are created in the parent realm but get re-parented
(`setPrototypeOf(wrapper, child.Function.prototype)`), and any objects handed to page
code are built with the child's own constructors. This defeats
`Object.getPrototypeOf(fn) === iframe.Function.prototype` checks.

### Workers

MV3 cannot inject into `Worker`, `SharedWorker` or `ServiceWorker` scopes. CreepJS
compares worker-scope values (`hardwareConcurrency`, `userAgent`, timezone, GPU via
`OffscreenCanvas`) against the window.

**Decision.** Wrap the `Worker` constructor. Build a bootstrap blob containing
`alibiCore`'s own source (read through the *captured* native `toString`) and the
config, then:

* classic worker → `importScripts(bootstrapBlob, originalAbsoluteUrl)`
* module worker → `import "bootstrapBlob"; import "originalAbsoluteUrl";` (static
  imports run in order)
* the original is itself a `blob:` URL → its source is read synchronously first
  (pages often revoke the blob right after `new Worker()`)

Inside the worker, `WorkerLocation` getters, `importScripts`, `fetch` and
`XMLHttpRequest.open` are patched so relative URLs still resolve against the
*original* script URL.

Known gaps (documented in the popup and README):

* A strict `worker-src` CSP blocks blob workers. The wrapper catches the
  `SecurityError` and falls back to the unpatched worker, which a CSP report may
  also record.
* `SharedWorker` instances are keyed by URL. Wrapping gives every page a private
  instance, which breaks cross-tab sharing. It was off by default at first; since 1.5.0 it is **on**,
  because an uncovered one showed the real device. It can be turned off per site.
* **Service workers cannot be wrapped** (blob URLs are not allowed). CreepJS's
  service-worker check will see real values. This is the main structural leak of
  any MV3 extension.

---

## 2. Prototype & proxy stealth

From CreepJS `src/lies/index.ts`, each hooked function or getter is probed with:

| Test | What it checks | How a wrapper passes |
|---|---|---|
| failed toString | `Function.prototype.toString.call(fn)` (from a **phantom iframe**) matches `function name() { [native code] }` | Shared registry: every wrapper is mapped to `nativeToString(original)`. Our `toString` hook is itself registered. |
| failed "prototype" in function | `'prototype' in fn === false` | Wrappers are **method-shorthand** functions (`({ [name](...a){} })[name]`) or accessor functions from object literals, which have no `prototype` |
| failed descriptor / own property / descriptor keys / own property names / own keys | own keys are exactly `length,name`; no `arguments`, `caller`, `prototype`, `toString` | Method shorthand + strict mode gives exactly `length,name`. `length` is redefined to the original's |
| failed new instance / class extends | `new fn()` and `class X extends fn{}` throw `TypeError` | Methods are not constructors |
| failed call/apply interface | `fn.call(Proto)` throws `TypeError` | Every wrapper **calls the original first**, which throws "Illegal invocation" |
| failed null conversion | `setPrototypeOf(fn,null); fn.toString()` throws | Natural |
| failed at incompatible proxy | `fn.arguments` / `fn.caller` throw | Strict-mode methods throw natively |
| failed object toString | `Object.create(fn).toString()` throws `TypeError` whose **stack contains `at Function.toString`** | Error from the native `toString` is re-thrown after **stack scrubbing** (lines containing our `sourceURL` marker are removed) |
| failed at too much recursion / chain cycle | cyclic `setPrototypeOf` throws | Plain functions (not Proxies) behave natively |
| failed at instanceof check | `fn instanceof fn` throws with `Function.[Symbol.hasInstance]` in the stack | No `prototype` gives the native error |
| failed illegal error | `Proto[getterName]` throws | Getter calls the original getter first |
| failed undefined properties | value not shadowed on the `navigator`/`screen` instance | We only ever replace **prototype** accessors |

Further stealth rules followed in the page script (`core/`, one part per area; `inject.js` is generated from it):

* **No Proxies on prototype methods or getters.** Proxies only wrap constructors
  that need argument rewriting (`Date`, `Intl.*`, `RTCPeerConnection`, `Worker`),
  and each is registered so it prints as `function Date() { [native code] }`.
* **Property descriptors are preserved.** Same `enumerable`/`configurable`, same key
  order, getter names stay `get userAgent`.
* **Builtins are captured at startup.** `Reflect.apply`, `WeakMap.prototype.get`,
  `Promise.prototype.then` and the rest are uncurried before any page script runs,
  so a page that monkey-patches them later can't watch us call them.
* **Page code never runs inside our frames when we can avoid it.** For example, ICE
  candidate filtering adds a first-registered listener that calls
  `stopImmediatePropagation()`. It doesn't wrap page listeners, which would put our
  frame into `new Error().stack` inside them.
* **Error stacks.** The script is labelled `//# sourceURL=alibi-core.js`, and
  stacks of errors passing through wrappers are filtered. One residual: a page that
  installs `Error.prepareStackTrace` **before** triggering an error inside our code
  can see raw CallSites.

---

## 3. Coherent persona generation

Randomizing each attribute independently gives combinations that real hardware
never produces, and lie detectors look for them:

* `UNMASKED_RENDERER_WEBGL = "Apple M2"` with `navigator.platform = "Win32"`
* an NVIDIA renderer string paired with WebGL `MAX_*` limits that only Intel
  iGPUs report
* `deviceMemory = 16` (Chrome caps the value at 8)
* a Chrome 120 UA string on a browser that exposes Chrome 13x-only APIs
* a timezone of `America/New_York` while the IP geolocates to Frankfurt (the
  classic **VPN tell**)
* `Accept-Language: de-DE` while `navigator.languages` is `["en-US"]`
  (CreepJS `liedLanguages`)

**Persona engine (`lib/personas.js`, its data in `lib/devices-data.js`).**

1. **Seed.** `masterSeed` is 128-bit random and can rotate on every browser start.
   The per-site key is the first 64 bits of `SHA-256(masterSeed | eTLD+1 of the top-level site)`:
   stable within a site and its iframes, and one site's key says nothing about another's. Patterns
   come from it through HalfSipHash-2-4. That protects the key, not the picture under the
   pattern (see THREAT_MODEL.md).
2. **Keep what can't be faked convincingly.** The browser brand and full version
   (Chrome/Edge/Brave, `fullVersionList`) are always the real ones, because feature
   detection exposes version lies.
3. **OS family defaults to the real OS.** Fonts, emoji rendering, scrollbar width,
   system colors and CSS media features all expose the true OS, and MV3 can't patch
   CSS. Cross-OS personas are offered but flagged **"higher detection risk"**.
4. **Hardware is drawn from tables per OS and tier.** Core count, memory and screen
   come from realistic combinations, for example Mac M-series has 8 to 12 cores,
   8 GB, DPR 2 and Metal ANGLE strings.
5. **GPU stays with the real vendor.** The popup reads the real
   `UNMASKED_RENDERER_WEBGL` from the extension page, which isn't spoofed, and picks
   another model **from the same vendor**, with the correct PCI device ID and the
   ANGLE backend string for the OS (D3D11 / Metal / OpenGL). WebGL limits, WebGPU
   adapter info and shader precision then stay plausible.
6. **Screen spoofing is off by default.** `matchMedia('(device-width…)')` can be
   patched, but CSS `@media` in stylesheets can't, and a window larger than the
   spoofed screen is an obvious lie. When it's on, the module refuses to apply if
   `outerWidth/outerHeight` exceed the persona.
7. **Timezone, locale and geolocation come from the network when a VPN is used**
   (see section 5).

---

## 4. Manifest V3: what can and cannot be spoofed

**Can (and this extension does):**

* JS-visible surfaces in MAIN world: navigator, UA-CH JS API, canvas 2D and WebGL
  readback, WebGL parameters, audio buffers and analyser, DOMRect, screen and
  `matchMedia`, `Date`, `Intl`, `Temporal.Now`, WebRTC candidates/SDP/stats,
  `enumerateDevices`, geolocation coordinates, dedicated workers.
* HTTP request headers through `declarativeNetRequest` `modifyHeaders`: `User-Agent`,
  `Sec-CH-UA-Platform`, the high-entropy `Sec-CH-UA-*` headers (cross-OS only) and
  `Accept-Language`.
* Browser network policy through `chrome.privacy.network.webRTCIPHandlingPolicy`.

**Cannot:**

* **TLS ClientHello / JA3 / JA4**, **HTTP/2 SETTINGS and frame order**, QUIC
  parameters. These come from BoringSSL and the network stack and always say "this
  is Chrome N on <real OS stack>". `declarativeNetRequest` cannot touch them.
* **Header order** and the casing of headers Chrome sends, `Sec-CH-UA` GREASE brand
  generation. dNR can't express "only set if present" either: Alibi takes the
  high-entropy hints out, and sets them for the sites it saw asking (`Accept-CH`).
* **CSS-level leaks**: `@media` device-width/resolution, system colors (CreepJS's
  `hasKnownBgColors`-style checks), installed fonts, emoji glyph metrics, scrollbar
  width, form-control rendering.
* **C++-level or timing leaks**: GPU timing, `performance.now()` jitter profile, JIT
  behavior, WebAssembly SIMD support, `navigator.gpu` limits, real CPU throughput
  versus a claimed `hardwareConcurrency`.
* **Service worker scope** (see section 1), `chrome://` pages, the Chrome Web Store
  and other extensions' pages.
* **DNS**. If the system resolver bypasses the VPN, sites can learn the real ISP.
  That has to be fixed in the VPN, not the browser.

---

## 5. Running alongside a VPN

### How a VPN interacts with fingerprinting

A VPN only changes the **IP**. Detection compares that IP's geolocation and ASN with
what the browser reports:

* `Intl.DateTimeFormat().resolvedOptions().timeZone` and `getTimezoneOffset()`
  versus the IP's timezone. Vendors call this the most common VPN tell, which is a
  marketing claim but a consistent one.
* `navigator.languages` / `Accept-Language` versus the IP's country (a weaker
  signal, because travellers exist)
* WebRTC: a STUN server-reflexive candidate showing the **real public IP** when the
  VPN is a *proxy* (browser extension) that only tunnels HTTP(S). Modern Chrome hides
  LAN addresses behind mDNS `.local` names, so `srflx` is the remaining leak.
* the Geolocation API (if permission was granted) versus the IP location

### Design rules for VPN compatibility

1. **Never touch routing.** No `chrome.proxy`, no PAC, no `webRequest` blocking. The
   VPN extension, or the OS for a VPN app, owns the network. Our only network-level
   change is request headers through dNR, which don't conflict with proxy settings.
   If a VPN extension also rewrites the same header, the most recently installed
   extension wins, and the README says so.
2. **Respect whoever controls the WebRTC policy.** Before setting
   `webRTCIPHandlingPolicy` we call `get()`. If `levelOfControl` is
   `controlled_by_other_extensions` (many VPN extensions set
   `disable_non_proxied_udp`) or `not_controllable` (enterprise policy), we **leave
   it alone** and show "managed by another extension" in the popup. Otherwise:
   * **VPN app (WireGuard/OpenVPN/IKEv2)**: `default_public_interface_only`. WebRTC
     uses only the default route, which is the tunnel, and video calls keep working
     over UDP.
   * **VPN browser extension / proxy**: `disable_non_proxied_udp`. UDP that can't go
     through the proxy is dropped, so WebRTC falls back to TURN/TCP through the proxy.
   * **No VPN**: untouched.
   On disable, the setting is `clear()`ed so the browser default returns.
3. **Learn the exit node from inside the tunnel.** The service worker periodically
   calls a no-key HTTPS geo-IP endpoint (`ipwho.is`, falling back to `ipapi.co`).
   Extension network requests follow the browser's proxy settings and the OS routing
   table, so the answer is the VPN's exit IP, country, IANA timezone and coordinates.
   The popup shows the detected exit IP: **compare it with what your VPN client
   says.** Checks run at startup, every *N* minutes (`chrome.alarms`), and on demand.
   When the exit IP changes (you switched servers), the persona is rebuilt and
   re-registered.
4. **Make the browser agree with the exit node:**
   * timezone, which is **on** by default when a VPN mode is selected:
     `Date`, `Intl`, `Temporal.Now` and `toString()` names all report the exit
     timezone. If the exit timezone equals your real one, **nothing is patched**
     (no patch means no lie).
   * language, which is **off** by default because people abroad keep their
     language. Turning it on makes `navigator.languages`, `Accept-Language` and the
     default `Intl` locale use the exit country's primary language.
   * geolocation: `vpn` (coordinates near the exit node, with a city-level accuracy
     radius), `block`, or `real`. The real permission prompt is kept.
   * WebRTC JS filter: drops raw host IPs and any `srflx`/`prflx` candidate whose IP
     isn't the detected exit IP, and rewrites `c=` lines in SDP and `getStats()`
     addresses to match. `relay` mode forces `iceTransportPolicy: "relay"`.
5. **Kill-switch awareness.** If the geo lookup fails, for example while the VPN is
   reconnecting, the last known exit data is kept and marked stale in the popup. The
   extension never falls back to "real timezone" in the middle of a session.

---

## Sources

* CreepJS lies module (`src/lies/index.ts`) and discussions:
  [repo](https://github.com/abrahamjuliot/creepjs),
  [Question about lies #149](https://www.github.com/abrahamjuliot/creepjs/discussions/149),
  [toString #151](https://www.github.com/abrahamjuliot/creepjs/discussions/151)
* [Fingerprint lie detection overview](https://scrappey.com/qa/anti-bot/what-is-fingerprint-lie-detection),
  [native function integrity checking](https://scrappey.com/qa/anti-bot/what-is-native-function-integrity-checking),
  [how toString reveals hooked functions](https://scrappey.com/qa/reverse-engineering/how-tostring-reveals-hooked-functions)
* Chrome docs: [Content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts),
  [manifest content_scripts](https://developer.chrome.com/docs/extensions/reference/manifest/content-scripts),
  [chrome.userScripts](https://developer.chrome.com/docs/extensions/reference/api/userScripts),
  [declarativeNetRequest](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest),
  [chrome.privacy](https://developer.chrome.com/docs/extensions/reference/api/privacy),
  [chrome.proxy](https://developer.chrome.com/docs/extensions/reference/api/proxy)
* [Chromium-extensions: MAIN world injection timing](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/eVZd_vOIryc)
* VPN/timezone detection: [Fingerprint: VPN detection](https://fingerprint.com/blog/vpn-detection-how-it-works/),
  [timezone dissonance](https://trustmyip.com/timezone-dissonance),
  [RTINGS: VPN vs browser fingerprinting](https://www.rtings.com/vpn/learn/research/browser-fingerprinting),
  [WebRTC IP leaks (arXiv 1709.05395)](https://ar5iv.arxiv.org/html/1709.05395)
* Geo-IP endpoints: [ipwho.is](https://ipwho.is/), [ipapi.co docs](https://ipapi.co/api/)
