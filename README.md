<p align="center">
  <img src="icons/icon-128.png" width="96" alt="Alibi icon" />
</p>

<h1 align="center">Alibi</h1>

<p align="center">
  <b>A believable browser fingerprint that matches your VPN.</b><br />
  Timezone, language, WebRTC and location follow your VPN exit. Hardware, canvas and workers tell one consistent story.
</p>

<p align="center">
  <img src="docs/popup-main.jpg" width="300" alt="Alibi popup: protected, VPN exit in Amsterdam" />
  &nbsp;&nbsp;
  <img src="docs/popup-identity.jpg" width="300" alt="Alibi preferences: the device sites see" />
</p>

---

## Why

A VPN changes your IP, but your browser still says where you really are. Your clock shows your
home timezone, WebRTC can leak your real address, and your fingerprint stays the same on every
server. Many anti-fingerprinting tools fix this with random noise, and detectors such as
CreepJS catch that noise easily.

Alibi takes the other approach. It gives each site **one coherent, plausible device** and makes
the network-related signals **agree with your VPN exit**.

## Features

- **VPN-coherent.** It detects your VPN exit and matches `Date`/`Intl`/`Temporal` timezone,
  language (optional), geolocation and WebRTC to it. It works with VPN apps and VPN browser
  extensions, and never touches routing or proxy settings.
- **Believable hardware.** The GPU is swapped only for a model with the same vendor and
  architecture as yours. CPU threads and memory never exceed the real machine.
- **Undetectable canvas noise.** Each site gets its own canvas hash, but the noise passes
  CreepJS/TZP pixel and read-back tests. Audio and DOMRect stay real, because noise there is
  always detectable.
- **Stealthy hooks.** Patched functions pass `toString`, descriptor, prototype and
  stack-trace lie tests, including inside iframes and dedicated/shared workers.
- **Per-site identities.** Values stay the same within a site and can't be linked across sites.
  You can switch Alibi off for any site.
- **Brave-aware.** Alibi can leave hardware randomization to Brave, or take over, detecting when
  Brave Shields gets in the way.

## Install

Alibi is not in the Chrome Web Store. Install it as an unpacked extension (Chrome 120+, Brave,
Edge):

1. Download `alibi-<version>.zip` from [Releases](../../releases) and unzip it, or clone this
   repository.
2. Open `chrome://extensions` (Brave: `brave://extensions`, Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the folder containing `manifest.json`.
5. Click **Details** on *Alibi* and turn on **Allow User Scripts**. Without it, Alibi runs in
   *weak mode*: the persona arrives a few milliseconds late and early page scripts can see real
   values. The popup tells you when this is needed.
6. Pin Alibi and open the popup once. It reads your real GPU and screen so the persona stays in
   your hardware class.
7. Connect your VPN, open **Preferences → Connection**, pick *VPN app* or *VPN extension*, and
   check that the exit shown matches your VPN.

## Project layout

| Path | What it is |
|---|---|
| `inject.js` | The core that runs in the page (MAIN world): every hook lives here |
| `background.js` | Service worker: persona building, VPN exit detection, script registration, WebRTC policy |
| `lib/` | Persona engine (`personas.js`), geo-IP lookup, `Accept-Language` header rules |
| `popup.*` | The toolbar popup |
| `test/` | Browser test harness (61 checks), a CreepJS runner and a popup preview |
| `tools/` | `build.py` (release zip) and `make_icons.py` (PNG icons from the vector design) |
| `RESEARCH.md` | Design notes and sources: injection timing, stealth, coherence, MV3 limits |

## Brave: who randomizes the hardware?

In the popup, **Protection → Hardware & canvas randomized by** offers two engines:

| | **Brave** (default) | **Alibi** |
|---|---|---|
| Cores/RAM, GPU, screen, canvas, audio | Brave's farbling | Alibi's seeded persona |
| Coherent profile (GPU ↔ OS ↔ cores) | no, independent random values | yes |
| Shared workers | randomized by Brave | wrapped by Alibi (turned on with the engine) |
| Service-worker scope | randomized by Brave | **real values**, unless *Service workers* blocking is on (turned on with the engine) |
| Installed-font list | Brave limits what's visible | **real fonts visible**: fonts are CSS-level, extensions can't touch them |
| What you must do | nothing | turn off Brave's fingerprint blocking |

**Using the Alibi engine.** Extensions can't change Brave Shields (Brave keeps that API
private to its own components), so this one step is manual:

* globally: `brave://settings/shields` → turn off **Block fingerprinting**, or
* per site: click the Brave lion → turn off **Block fingerprinting**.

The popup checks the current tab, using a solid-colour canvas readback in an isolated world
where Alibi's hooks don't apply. If Brave is still adding noise, the status turns orange
("Brave is overriding Alibi") and **Fix** opens the Shields settings.

**Close the last gap (optional).** Service workers are the one scope an MV3 extension can't
patch. With the Alibi engine they report your real cores, GPU and timezone. Turn on
**Protection → Service workers** to refuse new service-worker registrations, using the same
error Chrome gives when site storage is blocked. CreepJS then reports that section as
unavailable instead of showing a mismatch. This can break offline mode and push
notifications in web apps. If a site you rely on breaks, turn the switch off again, or
pause Alibi only on that site with the **This site** switch on the Overview tab.

Brave also answers `screen.*` through an internal path that bypasses `Screen.prototype`, so
the Screen module stands down in Brave automatically.

### Brave notes

* **Brave's own WebRTC setting**
  (`brave://settings/privacy` → *WebRTC IP handling policy*) uses the same browser
  preference as `chrome.privacy`. If a VPN extension controls it, Alibi
  leaves it alone and says so in the popup.
* `navigator.brave` exists in every Brave page, so sites can always tell it's
  Brave. Alibi never pretends otherwise (it keeps the real brand and version
  on purpose, see RESEARCH.md §3).

## Using it with a VPN

In the popup, under **VPN compatibility**, choose what you use:

| You use | WebRTC network policy set | Why |
|---|---|---|
| **VPN app** (WireGuard, OpenVPN, Proton/Mullvad/NordVPN app…) | `default_public_interface_only` | WebRTC uses only the default route, which is the tunnel. Calls keep working over UDP |
| **VPN browser extension / proxy** | `disable_non_proxied_udp` | Stops STUN from going around the proxy and leaking your real IP |
| **No VPN** | untouched | |

If your VPN extension already controls that policy, Alibi doesn't touch it.

Then:

1. Connect the VPN and click **Re-check**. **The detected exit IP must be the one
   your VPN client shows.** If it shows your real IP, the browser isn't going
   through the VPN.
2. **Match timezone to VPN exit** is on by default. `Date`, `Intl`,
   `Temporal.Now` and `toString()` then report the exit's timezone. If it equals
   your real timezone, nothing is patched.
3. **Match language to VPN country** is off by default. Turn it on only if you
   want `navigator.languages` and `Accept-Language` to follow the exit country.
4. **Geolocation API**: *Near VPN exit* (city-level, ±0.02°), *Block* or *Real*.
5. When you switch VPN servers, the extension notices on its next check (every
   1/5/15/60 min) or when you click **Re-check**, then rebuilds the persona.
   **Reload open tabs** afterwards. The badge shows the exit country (green), or
   orange if the last check failed. In that case the last known exit is kept, and
   the extension never drops back to your real timezone mid-session.

**Turn off your VPN extension's own timezone feature** (Windscribe calls it *Time Warp*;
others call it "timezone spoofing" or "location matching"). These usually patch only `Intl`,
which leaves `Date` on your real zone. CreepJS flags that mismatch, and it can also detect
the extension's patched functions. Alibi already matches every timezone API to the VPN
exit, and it still works correctly if you leave that feature on, but two patches stacked
are easier to detect than one.

Alibi never touches proxy or routing settings, so it can't break or bypass
your VPN. DNS leaks and IPv6 leaks are the VPN's job: check them at
<https://browserleaks.com/dns> and <https://browserleaks.com/ip>.

## Test it

Disable other fingerprint extensions while testing (Brave Shields can stay on).
Reload each page after changing settings.

1. **CreepJS**: <https://abrahamjuliot.github.io/creepjs/>
   * **Lies** should be `0`, with no `failed toString`, `failed descriptor` or
     `failed own property` entries. Hooks are method-shorthand functions, `toString`
     is answered from a registry that iframes share, and error stacks are scrubbed.
   * **Timezone**: the zone and offset match the VPN exit, and the Worker section
     matches the window. Dedicated workers are wrapped.
   * **Headless/stealth**: `hasKnownBgColors` stays false because system colors
     aren't touched. `webDriverIsOn` is false.
   * `liedLanguages` stays false when the language override is off, or when
     *Match language* is on, because `Accept-Language`, `navigator.languages` and
     the `Intl` default locale then change together.
   * **Canvas** shows no "rgba noise" (see *How the noise stays invisible*). The hash
     still differs per site.
   * **Audio** and **DOMRect** match an unprotected browser exactly, because their noise is
     off by default. CreepJS may still colour the audio `sum` red on recent Chromium builds:
     its list of known-good values is out of date, and an untouched browser gets the same marking.
   * **Expected residual: the Service Worker section shows real values.** MV3
     can't patch service-worker scope (RESEARCH.md §1). With the Alibi engine on Brave,
     service-worker blocking is turned on to close this gap.

### How the noise stays invisible

Detectors don't look for "a different hash". They look for output a real GPU can't produce:

| Check | What it does | Alibi's answer |
|---|---|---|
| CreepJS / TZP pixel test | draws random 1px `fillRect` colours and reads each pixel back | canvases that only ever got plain solid fills are never noised; real hardware renders them exactly too |
| Read → repaint → read | reads noisy pixels, paints them again, reads again | noise **sets** a low bit chosen from position and the pixel's upper bits, so a second pass changes nothing |
| Region consistency | compares 1px, partial and full reads | every decision depends only on the pixel's own position and value, never its neighbours |
| Audio known values / trap | compares the rendered sum with known per-platform values, and writes and reads back a value | audio noise is off by default; if you turn it on, only rendered buffers are touched and exact silence stays silent |

Noise only goes on canvases that received text, images, paths, gradients, shadows or
transparency, which is what fingerprinting scripts draw and where real GPUs actually differ.

### Hardware that matches the real machine

* **GPU:** the persona only swaps your GPU for another model with the **same vendor and
  architecture**. For example, Ryzen Vega integrated graphics becomes another Vega iGPU, and an
  RTX 3060 becomes another Ampere card. WebGL limits and extensions, WebGPU adapter info
  (vendor + architecture) and real rendering speed then all fit the claimed model. If the
  architecture can't be identified, the real GPU is kept.
* **CPU threads and memory:** never **more** than the real machine, because a page can benchmark
  that. Never less than half. Only counts real CPUs ship with (no 10/14-thread "Intel" layouts
  on AMD).
2. **BrowserLeaks**:
   * `/webrtc`: no local IP, and any public IP shown equals the VPN exit
   * `/canvas`, `/webgl`: the hash is stable across reloads, changes after
     *Regenerate seed*, and differs between sites. The renderer shows the persona
     GPU (same vendor as yours).
   * `/ip`: the timezone and language lines agree with the IP's location
3. **Local harness**: from this folder run `python -m http.server 8765`, then open
   <http://localhost:8765/test/harness.html>. Add `?tz=America/New_York` to test a
   DST zone. All checks should pass. The extension doesn't need to be installed for
   this: the harness loads `inject.js` directly. `test/popup-preview.html` renders the
   popup with a fake extension API, which is handy for UI work.

## Limits you should know

Things MV3 can't change (details in RESEARCH.md §4):

* TLS/JA4 and HTTP/2 fingerprints
* header order
* CSS `@media` checks, installed fonts, emoji rendering and scrollbar width, which
  all reveal the real OS. That's why **cross-OS personas are flagged as risky** and
  the default is to match your real OS.
* service-worker scope
* a strict `worker-src` CSP, which forces unwrapped workers

Screen spoofing is off by default for the same reason as cross-OS personas.

## Building a release

```
python tools/build.py
```

This writes `dist/alibi-<version>.zip` with only the files the browser needs. Bump `version`
in `manifest.json` and add an entry to `CHANGELOG.md` first.

## Disclaimer

Alibi reduces what websites can learn about your device. It is not anonymity. It can't hide your
IP (that's your VPN's job), your TLS/HTTP2 fingerprint, or your behaviour. Use it to protect
your privacy, not to break the terms of sites you use.

## License

[MIT](LICENSE)
