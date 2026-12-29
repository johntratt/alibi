# Roadmap

Rough plan for the next few releases. The dates are guesses and things will move around
depending on what testing turns up.

| Version | When (roughly) | What |
|---|---|---|
| 1.3.0 | Dec 2026 (out) | First public release |
| 1.3.1 | Dec 2026 | Test on Chrome, Edge, macOS, Linux and fix what breaks |
| 1.4.x | Dec 2026 (out) | Site checks, VPN-drop protection, site rules, font hiding, automated browser tests, instant VPN server switching |
| 1.5.0 | Dec 2026 (out) | First-run setup, private windows, all kinds of workers, more consistency checks |
| 2.0.0 | Dec 2026 (out) | Major security update: private link to pages, faster and wider blocking when the VPN drops, honest status, threat model and network tests |
| 2.1.0 | Dec 2026 (out) | Recognises the VPN by itself, notices a dropped VPN app in seconds, no moment without cover in frames, findings of a security audit |
| 2.2.0 | Dec 2026 (out) | Works with or without a VPN, new look |
| 2.3.x | Dec 2026 (out) | Stricter settings files, fixes from several security reviews, workers covered on more sites |
| Next | 2027 | Firefox version |
| Later | 2027 | Edge / Firefox listings, translations |

## 1.3.1: testing on more setups

The automated browser and network tests run on Windows 11 in Chrome for Testing, Edge and Brave, and one real VPN
extension (Windscribe) was tested in all three. The table below is for checks by hand, which so far were only done on Brave 158.
Real VPN apps, macOS and Linux haven't been tested at all. That needs to change.

### Browser test matrix

✓ = tested and passing, blank = not tested yet.

| Check | Brave (Win) | Chrome (Win) | Edge (Win) | Chrome (macOS) | Chrome (Linux) | Opera / Vivaldi |
|---|---|---|---|---|---|---|
| Installs fine, User Scripts mode | ✓ | | | | | |
| CreepJS: no lies, 0% stealth | ✓ | | | | | |
| CreepJS: timezone matches the VPN (incl. the old-date check) | ✓ | | | | | |
| CreepJS: workers match the page | ✓ | | | | | |
| Canvas: no "rgba noise", different hash per site | ✓ | | | | | |
| BrowserScan: timezone/language/WebRTC consistent | ✓ | | | | | |
| Pixelscan: "consistent" | | | | | | |
| fingerprint.com: new ID after *New identity*, no tampering flag | | | | | | |
| TZP: no lies in canvas or timezone | | | | | | |
| BrowserLeaks: WebRTC shows no real IP | ✓ | | | | | |
| Popup looks right in every state | ✓ | | | | | |

### VPN setups

- [x] VPN browser extension (Windscribe)
- [ ] Other VPN extensions (Proton etc.)
- [ ] VPN apps (WireGuard/OpenVPN: Mullvad, Proton, NordVPN…)
- [ ] No VPN at all
- [x] Switching servers mid-session (exit picked up again, persona rebuilt)
- [ ] VPN reconnecting (keeps the last exit, doesn't fall back to the real timezone)

### Other things for 1.3.1

- [ ] Stock Chrome without Brave: check canvas/WebGL noise and the GPU swap
- [ ] Edge: check the "Allow User Scripts" wording and the link behind the Fix button
- [ ] macOS: Apple M-series GPU table, `navigator.platform`, 2x screens
- [ ] Linux: Mesa / radeonsi renderer strings, default fonts
- [ ] Fresh install on a clean profile: first popup open, defaults, hardware detection
- [ ] Upgrading from 1.2 settings (audio/DOMRect defaults get switched off)
- [x] Use the real Public Suffix List instead of my short list of shared-hosting domains

## 1.4.0: fonts, setup, site rules

- [x] Hide fonts that a stock install wouldn't have, through `FontFace`, `document.fonts.check()`
  and `queryLocalFonts()`. Needs a baseline list per OS (Windows 10/11, macOS 14/15, common
  Linux distros). Text measured in the page's layout is covered too, since a later version.
- [x] First-run setup (a page of its own since 1.5.0): turn on User Scripts, pick your VPN type, check the exit
- [ ] A page listing the sites where Alibi is off, with search and remove
- [x] Per-site rules ("Site broken?"), including "keep my real timezone", and presets
- [x] Export / import settings, and a reset button
- [ ] Warn when a site already had a service worker from before Alibi was installed (those keep
  real values until they're removed)
- [ ] Maybe: a keyboard shortcut to toggle Alibi on the current site

## 1.5.0: more automated testing

- [x] GitHub Actions that start Chromium with the extension loaded and run the end-to-end tests
  (pages, iframes, workers, VPN changes). Any failure fails the build
- [ ] Run the lie-detector page and a pinned copy of CreepJS there too
- [ ] Screenshot tests for each popup state
- [ ] Check WebGPU `adapter.limits` against the persona GPU, only change them when the result is
  definitely consistent
- [ ] Make the `Sec-CH-UA-*` headers and `navigator.userAgentData` agree everywhere, including
  workers
- [ ] Speech voices and media codecs that match the OS (only matters when faking another OS)
- [ ] Better Brave detection (an audio check next to the canvas one)
- [ ] Maybe: small `performance.now()` jitter that stays within Chrome's real resolution

## 2.0.0: security

- [x] Pages can't read the identity seed any more, and can't give Alibi orders
- [x] Blocks sooner when a VPN extension disconnects, and is started again when the browser stops it
- [x] Calls, streams, shared workers and downloads are covered at a VPN drop
- [x] *Protected* only when the tab and the VPN are confirmed
- [x] Updates wait for a safe moment
- [x] [Threat model](THREAT_MODEL.md) and [network tests](NETWORK_TESTS.md) with a real VPN extension
- [ ] Test on a network with real IPv6, and with VPN apps and other VPN extensions

## Next: Firefox

- [ ] Port to Firefox MV3 (different `userScripts` API, `browser.privacy.network` for WebRTC,
  workers)
- [ ] Firefox persona tables (Gecko WebGL strings, `oscpu`, `buildID`)
- [ ] Test on CreepJS and TZP. TZP is Firefox-focused and the hardest test there is

## Later: stores

- [x] [Chrome Web Store](https://chromewebstore.google.com/detail/djajecdhjkgdeldhpghabjelikchhdhp): out since December 2026
- [ ] Edge Add-ons: privacy policy, permission explanations, screenshots.
  User Scripts still needs to be turned on by hand, so the listing has to explain that
- [ ] Firefox Add-ons (AMO)
- [ ] Translations, English first, then German, Spanish, French, Greek, Portuguese
- [ ] Ideas, not promised:
  - saved profiles (e.g. "work" and "personal")
  - read the exit location straight from VPN apps that have a local API, instead of a geo-IP lookup
  - a leak-test button in the popup (WebRTC, DNS, IPv6)

## Won't happen (can't be done from an extension)

- TLS/JA4 and HTTP/2 fingerprints, header order
- CSS stuff: `@media` screen size, system colours, emoji
  rendering, scrollbar width
- IP reputation. If the VPN uses a datacenter range, sites can tell
- Service workers (Alibi can only block new ones)

## Want to help?

The most useful thing right now is testing on a setup that isn't ticked above. Go through the
table and open an issue with the **Test report** template. If a site detects Alibi, open a
**Bug report** with the site, what it flagged, and your browser/VPN. If you want to take on one
of the unchecked items, comment on the issue first so nobody does it twice.
