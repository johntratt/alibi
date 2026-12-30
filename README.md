<p align="center">
  <img src="docs/social-preview.png" width="100%" alt="Alibi: your VPN changed your IP, now your browser agrees" />
</p>

**Your VPN changes your IP address. Your browser still tells websites your home timezone.** Alibi spoofs your timezone,
location and, if you want, language to match your VPN, and gives each site its own canvas, sound and WebGL fingerprint. For Chrome, Brave and Edge.

<p align="center">
  <a href="https://chromewebstore.google.com/detail/djajecdhjkgdeldhpghabjelikchhdhp"><b>Add from the Chrome Web Store</b></a>
  &nbsp;·&nbsp; <a href="https://github.com/johntratt/alibi/releases/latest">Download from GitHub</a>
  &nbsp;·&nbsp; <a href="#what-still-gives-you-away">Limits</a>
  &nbsp;·&nbsp; <a href="PRIVACY.md">Privacy</a>
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/djajecdhjkgdeldhpghabjelikchhdhp"><img src="https://img.shields.io/chrome-web-store/v/djajecdhjkgdeldhpghabjelikchhdhp?label=web%20store&amp;logo=googlechrome&amp;logoColor=white&amp;color=3b78ff&amp;labelColor=1c2641&amp;style=for-the-badge" alt="Chrome Web Store version" /></a>
  <a href="https://github.com/johntratt/alibi/releases/latest"><img src="https://img.shields.io/github/v/release/johntratt/alibi?label=release&amp;logo=github&amp;logoColor=white&amp;color=3b78ff&amp;labelColor=1c2641&amp;style=for-the-badge" alt="Latest release" /></a>
  <a href="https://github.com/johntratt/alibi/releases"><img src="https://img.shields.io/github/downloads/johntratt/alibi/total?label=downloads&amp;color=6a42e0&amp;labelColor=1c2641&amp;style=for-the-badge" alt="Downloads from GitHub" /></a>
  <a href="https://github.com/johntratt/alibi/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/johntratt/alibi/ci.yml?branch=main&amp;label=tests&amp;labelColor=1c2641&amp;style=for-the-badge" alt="Tests" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/johntratt/alibi?label=license&amp;color=0f9a6b&amp;labelColor=1c2641&amp;style=for-the-badge" alt="MIT license" /></a>
</p>

Free, MIT license, no account, no analytics, no server of its own.

> **Alibi works next to your VPN. It isn't a VPN or a kill switch, it can't stop every leak, and it doesn't make you
> anonymous.** Keep your VPN's own kill switch on.

I made this because my VPN kept giving me away: the IP said one country, but my browser's clock still showed my home timezone. The usual
fix is random noise on everything, and test sites spot that right away. Alibi shows each site one normal-looking device instead.

## What it does

- **Matches your VPN's location.** Timezone in `Date`, `Intl` and `Temporal`, location, and language if you want. WebRTC is set to
  show only hidden addresses or your VPN's exit. Alibi never touches your proxy or routing.
- **One believable device, not random noise.** Your graphics card is only swapped for another model of the same family.
  Processor threads and memory never go above what you have.
- **Another canvas, sound and WebGL pattern on every site**, so common tracking scripts get a different result on each.
- **Covers iframes and workers**, not only the page. New service workers are blocked, because no extension can change what they see.
- **Shows what a site sees.** One click compares the page with your VPN, and lists what the site tried to read.
- **Can block sites when the VPN drops.** A VPN extension that disconnects is noticed at once, a VPN app within about 20 seconds.
  Turn that off to browse without a VPN too, still disguised.
- **In Brave**, Brave's own protection keeps handling canvas, sound and hardware by default, and Alibi does the rest. You can
  [switch that](docs/GUIDE.md#brave).
- **Fixes broken sites one by one.** *Try a fix* turns off only the part most likely in the way, for that site.

| Checks what a site sees | Shows what it tried | Blocks sites if the VPN drops |
|:---:|:---:|:---:|
| <img src="docs/popup-check.jpg" width="220" alt="The check: timezone, iframe and worker match the VPN exit" /> | <img src="docs/popup-tracking.jpg" width="220" alt="Tracking: what the site read, and whether the answer was made up" /> | <img src="docs/popup-dropped.jpg" width="220" alt="VPN dropped: sites are blocked until the VPN is back" /> |

<sub>Pictures of version 2.2.0, with made-up example addresses and hardware.</sub>

## Install

You need Chrome 120 or newer, Brave or Edge.

1. **[Add Alibi from the Chrome Web Store](https://chromewebstore.google.com/detail/djajecdhjkgdeldhpghabjelikchhdhp).**
2. On the setup page that opens, say whether you use a VPN app or a VPN extension.
3. Turn on **Allow User Scripts** on Alibi's Details page. Alibi changes nothing until it's on. (Before Chrome 138 the switch
   is *Developer mode* on the extensions page.)
4. Connect your VPN and run the check. Green means that Alibi recognised your VPN and runs in the open tab.
   Compare the country in the popup with the one in your VPN.

Only the latest version gets security fixes, so please keep Alibi up to date.

Turn off your VPN extension's own timezone feature if it has one: one patch is harder to spot than two.

<details>
<summary><b>Install from GitHub instead</b> (new versions come here first, but you update by hand)</summary>

1. Download `alibi-<version>.zip` from [Releases](https://github.com/johntratt/alibi/releases/latest) and unzip it.
2. Open `chrome://extensions` (`brave://extensions`, `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the folder with `manifest.json` in it. Then go on with step 2 above.

To update, replace the files in that folder with the new ones and press **↻** on Alibi's card on `chrome://extensions`.

`gh attestation verify alibi-<version>.zip -R johntratt/alibi` proves that the zip was built from this source. Keep only one of
the two versions turned on.
</details>

**Nothing loads?** Open the popup first: sites are probably waiting for your VPN. Every message is explained in the
[guide](docs/GUIDE.md#what-the-popup-tells-you).

## Why it asks for access to all sites

Any site can read your clock and device, so Alibi has to run on all of them, before the page does. It asks Cloudflare
(ipify as a backup and second opinion) for your current IP address, every 15 seconds while it guards a VPN app, and looks up the
country on your device. If the VPN is down, they see your real address. Other lookup services are only used if you choose
them. Every request and permission is listed in [PRIVACY.md](PRIVACY.md).

## What still gives you away

- **It doesn't make you anonymous.** Sites can still see your connection's TLS and HTTP/2 fingerprint, and that your address belongs to a VPN.
- **A site can tell that an extension like Alibi is there.** One line of code is enough. That gives away none of your real values. A script
  written for it can also look past the pattern in pictures and sound. For pictures there is *Never share*, which gives sites only white ones and stops image editors from working.
- **A page can look into its own new frame before any extension starts**, and find your real timezone and graphics card there.
- **When a VPN app drops, sites can see your real address for about 20 seconds.** When a VPN extension disconnects, a request can
  still slip out: 3 of 260 disconnects in tests with Alibi's background running and a page asking 10 times a second, 6 of 20 at 100 times a second, and
  19 of 70 when Alibi's background was stopped in that same moment.
- **A link that starts the browser** loads before any extension in Chrome for Testing and Edge. That site can see your real device,
  and your real IP address if the VPN isn't on yet. Alibi then reloads the page and tells you. Brave waits for extensions. In every
  browser, requests can also get out for about 50 ms while Alibi is being updated.
- **Some workers run without Alibi** on sites with strict security rules, and so do service workers on sites where you allow them. They see your real device.
- **DNS and IPv6 leaks are your VPN's job.** Private windows are only covered if you allow Alibi there.
- **Fonts, CSS and your browser's own language** can still give some things away. A stylesheet can ask for an installed font by its exact
  name (`@font-face` with `local()`), and `@media` screen size, emoji and scrollbar width show your real system. Brave can always be
  recognised by `navigator.brave`.

More limits, and how they were measured: [threat model](THREAT_MODEL.md) and [network tests](NETWORK_TESTS.md).

### "Don't extensions like this make you easier to track?"

[Many do](https://palant.info/2020/12/10/how-anti-fingerprinting-extensions-tend-to-make-fingerprinting-easier/): they forget
iframes, leave patched functions that look patched, or make up values no real device has. Alibi is built and tested against those mistakes.
It can still be noticed by a script made for it, and few people use it. **If you want to look like everyone else, use Tor
Browser or Mullvad Browser.** Alibi is for people who stay in Chrome, Brave or Edge with a VPN and don't want the two to
contradict each other.

## Tested, and not tested

| | |
|---|---|
| **Tested** | Windows 11. Chrome for Testing, Edge and Brave. One real VPN extension (Windscribe) |
| **Not tested yet** | Real VPN apps, other VPN extensions, normal Google Chrome with a real VPN, real IPv6 networks, macOS, Linux |

**Do you use something from the second row?** A [test report](https://github.com/johntratt/alibi/issues/new?template=test_report.yml) is the most
useful help right now. Please leave out your real IP address.

<!-- results -->
Alibi 2.3.4 on Windows:

| Test | Result |
|---|---|
| Unit tests (`npm test`) | 189/189 pass |
| End-to-end tests in a real browser (`npm run e2e`) | 396/396 pass |
| Lie and coherence harness (`test/harness.html`) | 83/83 pass |
| Site check on its own test page (`test/audit.html`) | 100/100 |
| CreepJS website, default settings | no lies, 0% stealth |
<!-- /results -->

These are the project's own tests. They show that Alibi's answers fit together, not that you are anonymous.

## More

- **[Guide](docs/GUIDE.md)**: VPN setup, popup messages, broken sites, fonts, Brave, picking the country yourself, new identity, backup
- [How it works and why](RESEARCH.md) · [Changelog](CHANGELOG.md) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md)
- Found a way for a site to see through Alibi? Please report it [privately](SECURITY.md).

Built by one developer with the help of [Claude](https://www.anthropic.com/claude) (Anthropic), which helped with research, code,
tests and docs. Lots learned from [CreepJS](https://github.com/abrahamjuliot/creepjs), [arkenfox TZP](https://github.com/arkenfox/TZP) and
[BrowserLeaks](https://browserleaks.com).

## License

[MIT](LICENSE). IP geolocation data: [IP Geolocation by DB-IP](https://db-ip.com), licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Alibi includes tables made from its *IP to Country Lite* and *IP to ASN Lite* files and
from [ipverse as-metadata](https://github.com/ipverse/as-metadata) (CC0), see `data/` and `tools/update-geoip.js`. Timezone locations come from the
[IANA tz database](https://www.iana.org/time-zones) (public domain).
