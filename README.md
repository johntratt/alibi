<p align="center">
  <img src="docs/social-preview.png" width="100%" alt="Alibi: your VPN changed your IP, now your browser agrees. Timezone, language, WebRTC, location and coherent hardware." />
</p>

<p align="center">
  A browser extension that makes your fingerprint match your VPN.
</p>

<p align="center">
  <a href="https://github.com/johntratt/alibi/releases/latest"><img src="https://img.shields.io/github/v/release/johntratt/alibi?label=release&color=2f6bff" alt="Latest release" /></a>
  <a href="https://github.com/johntratt/alibi/actions/workflows/ci.yml"><img src="https://github.com/johntratt/alibi/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/johntratt/alibi?color=35e0a1" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/Manifest-V3-555" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/works%20with-Chrome%20%7C%20Brave%20%7C%20Edge-555" alt="Chrome, Brave, Edge" />
  <a href="https://github.com/johntratt/alibi/releases"><img src="https://img.shields.io/github/downloads/johntratt/alibi/total?color=555" alt="Downloads" /></a>
</p>

<p align="center">
  <img src="docs/popup-main.jpg" width="300" alt="Alibi popup: protected, VPN exit in Amsterdam" />
  &nbsp;&nbsp;
  <img src="docs/popup-identity.jpg" width="300" alt="Alibi preferences: the device sites see" />
</p>

---

I made this because my VPN kept giving me away. The IP said one country, but my browser's clock
still showed my home timezone, and every fingerprinting test I tried could tell. The usual fix is to add random noise
to everything, but sites like CreepJS spot that noise right away.

So Alibi does it differently. Each site sees one normal-looking device, and the things that give
away your location (timezone, language, WebRTC, geolocation) follow wherever your VPN exits.

## What it does

- Finds your VPN exit and matches `Date`, `Intl` and `Temporal` to its timezone. Optionally it
  also matches the language. Geolocation is set near the exit, and WebRTC can't leak your real IP.
  Works with VPN apps and VPN browser extensions, and never touches your proxy or routing.
- Swaps your GPU only for another model from the same family (another Ryzen iGPU, another RTX 30
  card…), so WebGL and WebGPU still add up. CPU threads and memory never go above what you
  really have.
- Gives each site its own canvas fingerprint, with noise that survives CreepJS's pixel tests.
  Audio and DOMRect are left alone, since noise there always gets caught.
- Keeps patched functions looking native (`toString`, descriptors, stack traces), in iframes and
  workers too.
- Stays consistent within a site and changes between sites. You can turn it off per site.
- Plays along with Brave: let Brave handle hardware randomization, or switch to Alibi's.

## Install

It's not in the Chrome Web Store yet, so you load it unpacked (Chrome 120+, Brave or Edge):

1. Grab `alibi-<version>.zip` from [Releases](../../releases) and unzip it (or clone the repo).
2. Go to `chrome://extensions` (`brave://extensions` / `edge://extensions`) and turn on
   **Developer mode**.
3. Click **Load unpacked** and pick the folder with `manifest.json` in it.
4. Open Alibi's **Details** and turn on **Allow User Scripts**. Without it Alibi starts a few
   milliseconds late, and early page scripts can still see real values. The popup will nag you
   if it's off.
5. Pin it and open the popup once, so it can read your real GPU and screen.
6. With your VPN on, go to **Preferences → Connection**, pick *VPN app* or *VPN extension*, and
   check the exit it shows is the same as in your VPN client.

## Using it with a VPN

Pick what you use under **Preferences → Connection**. That also sets Chrome's WebRTC policy:

| You use | WebRTC policy | Why |
|---|---|---|
| A VPN app (WireGuard, OpenVPN, Proton, Mullvad, NordVPN…) | `default_public_interface_only` | WebRTC only uses the default route, which is the tunnel, so calls still work |
| A VPN browser extension / proxy | `disable_non_proxied_udp` | Stops STUN from going around the proxy with your real IP |
| No VPN | left alone | |

If your VPN extension already controls that setting, Alibi leaves it be.

A few things worth knowing:

- Timezone matching is on by default. If the exit is in your own timezone, nothing gets patched
  at all.
- Language matching is off by default, since plenty of people use a VPN abroad and keep their
  own language.
- When you switch servers, Alibi notices on its next check (1, 5, 15 or 60 minutes) or when you
  hit re-check. Reload your tabs after that. If a check fails while the VPN reconnects, it keeps
  the last exit instead of falling back to your real timezone.
- If your VPN extension has its own timezone feature (Windscribe's *Time Warp*, for example),
  turn it off. They usually only patch `Intl`, which CreepJS notices. Alibi still works with it
  on, but one patch is harder to spot than two.
- DNS and IPv6 leaks are your VPN's problem, not Alibi's. Check them at
  [browserleaks.com/dns](https://browserleaks.com/dns) and [/ip](https://browserleaks.com/ip).

## Brave

Brave already randomizes hardware, canvas and audio ("farbling"), so there's a switch under
**Preferences → Protection**:

- **Brave** (default): Brave keeps doing that, Alibi handles timezone, language, location,
  WebRTC and workers. Nothing to set up.
- **Alibi**: Alibi builds the whole device itself, which is more consistent than Brave's
  independent random values. You need to turn off Brave's fingerprint blocking for this
  (`brave://settings/shields`, or per site from the lion icon). Extensions can't change Shields,
  so that one's on you. The popup warns you when Brave is still active on a site.

With the Alibi engine, service workers are the one place an extension can't reach, so Alibi
blocks new ones (same error Chrome gives when site storage is blocked). That can break offline
mode or push notifications on some web apps. If something breaks, turn it off under Protection or
pause Alibi for that site. One downside: with Brave's protection off, sites can see your real
installed fonts. Nothing an extension can do about that one.

Brave also exposes `navigator.brave`, so sites can always tell it's Brave. Alibi doesn't try to
hide that.

## Checking it works

Turn off other fingerprinting extensions first and reload after changing settings.

- [CreepJS](https://abrahamjuliot.github.io/creepjs/): no lies, 0% stealth, timezone matches the
  VPN, and the Worker section matches the page. Canvas shouldn't show "rgba noise". The audio
  `sum` might still be red, but that happens on a clean Chrome too, because their list of known
  values is old.
- [BrowserLeaks](https://browserleaks.com/webrtc): WebRTC shows no real IP. Canvas and WebGL
  hashes stay the same on reload and differ between sites.
- [BrowserScan](https://www.browserscan.net): timezone from IP and from JavaScript match.

There's also a local test page (61 checks) and a few others. See
[CONTRIBUTING.md](CONTRIBUTING.md#testing). The reasoning behind all of this is in
[RESEARCH.md](RESEARCH.md).

## What it can't do

Some things just aren't reachable from an extension:

- your TLS/JA4 and HTTP/2 fingerprint, and header order
- anything done in CSS: `@media` screen size, installed fonts measured through layout, emoji
  rendering, scrollbar width. These all show your real OS, which is why faking a different OS is
  marked risky and off by default (same for screen size)
- service workers (blocked instead, with the Alibi engine on Brave)
- your IP reputation. If your VPN uses a known datacenter range, sites will know it's a VPN

Alibi makes you harder to track. It doesn't make you anonymous.

## Privacy

No analytics, no account, no server. The only requests Alibi makes are geo-IP lookups to
ipwho.is (or ipapi.co if that fails) to find your VPN exit, and only when you've picked a VPN.
Everything else stays in local storage. Full details in [PRIVACY.md](PRIVACY.md).

If you find a way for a site to see through Alibi, please report it privately. See
[SECURITY.md](SECURITY.md).

## Roadmap and contributing

Next is testing on Chrome, Edge, macOS and Linux, then hiding extra fonts, a proper first-run
setup, automated tests and a Firefox version. The plan is in [ROADMAP.md](ROADMAP.md).

Test reports from setups I haven't tried are the most helpful thing right now. Setup, test pages
and the rules for changes are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

Built with the help of [Claude](https://www.anthropic.com/claude) (Anthropic), which helped with
research, code, tests and docs.

Lots learned from [CreepJS](https://github.com/abrahamjuliot/creepjs),
[arkenfox TZP](https://github.com/arkenfox/TZP) and [BrowserLeaks](https://browserleaks.com).

## License

[MIT](LICENSE)
