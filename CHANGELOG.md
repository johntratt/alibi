# Changelog

## Unreleased

- Project docs: `PRIVACY.md` (what's stored and the only network requests), `SECURITY.md`
  (private leak reporting), `CONTRIBUTING.md` (setup, test pages, stealth rules).
- CI: every push syntax-checks the extension and builds the zip. Pushing a `v*` tag publishes a
  GitHub release automatically.

## 1.3.0

First public release.

### Persona
- The GPU is only swapped for another model with the same vendor and architecture, so WebGL
  limits, WebGPU adapter info and rendering speed match the claimed card. If the architecture is
  unknown, the real GPU is kept.
- CPU threads and memory never exceed the real machine (a page can benchmark that) and use only
  counts real CPUs ship with.

### Stealth
- Canvas noise no longer shows up in CreepJS / TZP pixel tests: plain solid fills stay exact,
  the noise sets a low bit instead of flipping it (a second read changes nothing), and every
  read region agrees.
- Audio and DOMRect noise are off by default, because both are detectable. Upgrades switch them
  off automatically.
- Audio noise, if switched on, only touches rendered buffers and leaves exact silence alone
  (passes the "trap" check).
- VPN extensions that only patch `Intl` (e.g. Windscribe's *Time Warp*) no longer make Alibi skip
  its `Date` patch.
- Date-string parsing no longer relies on the browser's own offset (fixes historical dates in
  Brave 158).

### Brave
- New Brave / Alibi engine switch. The Alibi engine wraps shared workers and blocks service
  workers so worker scopes can't reveal real values.
- The popup detects Brave's fingerprint randomization on the current site and links to Shields.

### Popup
- New VPN-client-style popup: status screen with an ON/OFF switch, your VPN location and quick
  stats, plus a Preferences screen (Connection, Protection, Identity).
- Toolbar and store icons.

### Fixes
- The extension re-checks "Allow User Scripts" every time the service worker wakes, so it no
  longer stays in weak mode after you turn the setting on.
- Renamed from *FPS Shield* to *Alibi*. Scripts and alarms registered under the old name are
  cleaned up on upgrade.
