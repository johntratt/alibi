<p align="center">
  <img src="docs/social-preview.png" width="100%" alt="Alibi: your VPN changed your IP, now your browser agrees. Timezone, language, WebRTC, location and coherent hardware." />
</p>

<p align="center">
  A browser extension that makes your fingerprint match your VPN.
</p>

<p align="center">
  <a href="https://github.com/johntratt/alibi/releases/latest"><b>Download the latest version</b></a>
  &nbsp;·&nbsp; <a href="https://chromewebstore.google.com/detail/djajecdhjkgdeldhpghabjelikchhdhp"><b>Chrome Web Store</b></a>
  &nbsp;·&nbsp; <a href="#install">How to install</a>
  &nbsp;·&nbsp; <a href="#checking-it-works">Check it works</a>
  &nbsp;·&nbsp; <a href="PRIVACY.md">Privacy</a>
</p>

<p align="center">
  <a href="https://github.com/johntratt/alibi/releases/latest"><img src="https://img.shields.io/github/v/release/johntratt/alibi?label=release&color=2f6bff" alt="Latest release" /></a>
  <a href="https://github.com/johntratt/alibi/actions/workflows/ci.yml"><img src="https://github.com/johntratt/alibi/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/johntratt/alibi?color=35e0a1" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/Manifest-V3-555" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/works%20with-Chrome%20%7C%20Brave%20%7C%20Edge-555" alt="Chrome, Brave, Edge" />
  <a href="https://github.com/johntratt/alibi/releases"><img src="https://img.shields.io/github/downloads/johntratt/alibi/total?color=555" alt="Downloads" /></a>
</p>

<table align="center">
  <tr>
    <td align="center"><img src="docs/popup-main.jpg" width="200" alt="Alibi popup: protected, VPN exit in the Netherlands" /></td>
    <td align="center"><img src="docs/popup-check.jpg" width="200" alt="What this site sees: timezone, iframe, worker and sound all match the VPN exit" /></td>
    <td align="center"><img src="docs/popup-tracking.jpg" width="200" alt="Tracking: what the site read, and whether the answer was made up or real" /></td>
    <td align="center"><img src="docs/popup-dropped.jpg" width="200" alt="VPN dropped: sites are blocked until the VPN is back" /></td>
  </tr>
  <tr>
    <td align="center">Matches your VPN exit</td>
    <td align="center">Checks what a site sees</td>
    <td align="center">Shows what it tried</td>
    <td align="center">Blocks sites if the VPN drops</td>
  </tr>
</table>

<p align="center"><sub>Pictures of version 2.0.1 with made-up example addresses and hardware.</sub></p>

---

I made this because my VPN kept giving me away. The IP said one country, but my browser's clock
still showed my home timezone, and every fingerprinting test I tried could tell. The usual fix is to add random noise
to everything, but sites like CreepJS spot that noise right away.

So Alibi does it differently. Each site sees one normal-looking device, and the things that give
away your location (timezone, language, WebRTC, geolocation) follow wherever your VPN exits.

**Contents:** [New in 2.1](#new-in-21) · [What it does](#what-it-does) · [Install](#install) ·
[Using it with a VPN](#using-it-with-a-vpn) · [When a site breaks](#when-a-site-breaks) ·
[Tracker counter](#which-sites-are-fingerprinting-you) ·
[VPN drops](#when-the-vpn-drops-or-isnt-needed) · [Brave](#brave) ·
[Checking it works](#checking-it-works) · [Limits](#what-still-gives-you-away) · [Privacy](#privacy)

## New in 2.1

- **Alibi recognises your VPN by itself.** You only say whether it is an app or a browser extension: connect, and the icon turns green.
- **Green means your VPN is on.** A hotel's Wi-Fi or your phone's hotspot isn't taken for it any longer.
- **A VPN app that drops is noticed in about 15 to 20 seconds**, not minutes. Your VPN's own kill switch is still
  what stops everything, so turn it on too.
- **Fixed:** on some sites with strict security rules, video and other parts didn't work with Alibi on.
- **Audited:** every finding of a security audit of 2.0 is fixed, or named as a limit in the [threat model](THREAT_MODEL.md).

Version 2.0 fixed a way for a page to work out your made-up fingerprint on other sites. **If you have anything older, please update.**

Alibi works next to your VPN. It isn't a VPN or a kill switch, and it can't stop every leak: see
[What still gives you away](#what-still-gives-you-away). Everything that changed is in the
[changelog](CHANGELOG.md).

## What it does

- Finds your VPN exit and matches `Date`, `Intl` and `Temporal` to its timezone. Optionally it
  also matches the language. Geolocation is set to the main city of that timezone, and WebRTC can't leak your real IP.
  Works with VPN apps and VPN browser extensions, and never touches your proxy or routing.
- Swaps your GPU only for another model from the same family (another Ryzen iGPU, another RTX 30
  card…), so WebGL and WebGPU still add up. A card Alibi has no family for keeps its real name. CPU threads and memory never go above what you
  really have.
- Gives each site its own canvas fingerprint, with a pattern that survives CreepJS's pixel tests. It stops
  scripts that hash a picture, not one made to look past it. For that there is *Never share*
  (**Protection → Advanced**): sites then only get white pictures, and image editors stop working.
  The hidden sound test gets the same treatment; sound a site already knows comes back exactly.
  DOMRect is left alone, since noise there gets caught.
- Keeps patched functions looking native (`toString`, descriptors, stack traces), in iframes,
  workers and shared workers too. New service workers are blocked, because nothing can patch them.
- Gives private windows an identity of their own, and a new one each time, if you allow Alibi there.
- Stays consistent within a site and changes between sites. You can turn it off per site.
- Gives you a new identity when you want one: on demand, at each browser start, every hour, every
  day, or (for canvas, audio and device IDs) on every page load. Hourly and daily rotation pick a
  new GPU model, core count and patterns too. Per-load rotation keeps each page consistent with its
  iframes and workers, but a site can see its canvas change when you reload, so use it knowingly.
- Shows what each site sees. A built-in check compares the page, its iframes and workers with your
  VPN exit, and a tracker counter shows which fingerprinting APIs the site has read.
- Works with or without a VPN. With **Block sites without VPN** on, sites are blocked until a dropped VPN is back, and the badge turns red (**DROP**).
  With it off, you browse without a VPN too, still disguised. When a VPN extension switches servers, Alibi follows right away.
- Fixes broken sites in one click: per-site rules turn off only the shield that breaks a site.
- Plays along with Brave: let Brave handle hardware randomization, or switch to Alibi's.

## Install

There are two ways to get Alibi (Chrome 120+, Brave or Edge):

| | Updates | Best for |
|---|---|---|
| [**Chrome Web Store**](https://chromewebstore.google.com/detail/djajecdhjkgdeldhpghabjelikchhdhp) | By themselves, but later: Google reviews every version first | The easy way |
| [**GitHub release**](../../releases/latest) | You download each one yourself | Having new versions and fixes first |

Since 1.4.6 the popup shows your version next to the logo. If the store is behind the
[latest release](../../releases/latest), you can use the GitHub one until it catches up. Only keep
one of the two turned on.

**From the Chrome Web Store:** press **Add to Chrome**, then follow from step 4 below.

**From GitHub:**

1. Grab `alibi-<version>.zip` from [Releases](../../releases) and unzip it. You can also
   clone the repo. Each release names the SHA-256 of its zip, and `gh attestation verify alibi-<version>.zip -R johntratt/alibi`
   proves that it was built from this source.
2. Go to `chrome://extensions` (`brave://extensions` / `edge://extensions`) and turn on
   **Developer mode**.
3. Click **Load unpacked** and pick the folder with `manifest.json` in it.
4. Alibi opens a short setup page: say whether you use a VPN, turn on **Allow User Scripts**, and
   run the check. Without user scripts Alibi changes nothing: the popup says *Not protected* and
   the toolbar icon shows **!** until it's on. (Before Chrome 138 the
   switch is *Developer mode* on the extensions page.)
5. Pin Alibi, and compare the exit in the popup with the one in your VPN client.

You can open the setup page again under **Preferences → Safety**.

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
- When you switch servers, Alibi notices within seconds: VPN browser extensions change the
  browser's proxy setting, which Alibi watches. With a VPN app it asks for your address every 15
  seconds while it guards, and after network errors. Opening the popup also re-checks if the last check is more than 20 seconds old. Its
  timed check (1, 5, 15 or 60 minutes) and the re-check button catch anything else. Tabs that need a reload get
  **OLD** on the toolbar icon. If a check fails while the VPN reconnects, it keeps
  the last exit instead of falling back to your real timezone.
- If your VPN extension has its own timezone feature (Windscribe's *Time Warp*, for example),
  turn it off. They usually only patch `Intl`, which CreepJS notices. Alibi still works with it
  on, but one patch is harder to spot than two.
- Finding the exit happens mostly on your device. Alibi asks an IP echo (Cloudflare's
  `cdn-cgi/trace`, or ipify if that fails) for your exit IP, which returns nothing else, then
  looks up the country in a bundled copy of DB-IP's free database and the timezone in the IANA
  tz database. If the country has several timezones (US, Canada, Russia, Brazil, Australia…),
  pick your exit city once under **Preferences → Connection**. If you'd rather have it worked
  out automatically, choose *Device, online if unsure* (asks ipwho.is only in that case) or one
  of the online services.
- DNS and IPv6 leaks are your VPN's problem, not Alibi's. Check them at
  [browserleaks.com/dns](https://browserleaks.com/dns) and [/ip](https://browserleaks.com/ip).

## What the popup tells you

Green *Protected* only appears when the open tab answered that Alibi runs there and Alibi recognises
your VPN. Everything else:

| The popup says | What it means | What to do |
|---|---|---|
| **Disguised** (blue) | Your fingerprint is disguised and there is no VPN: you chose *No VPN*, or *Block sites without VPN* is off. Sites see your own address | Nothing. Alibi matches your VPN once it's on |
| **Not protected** | *Allow User Scripts* is off. Alibi changes nothing | Turn it on: `chrome://extensions` → Alibi → Details |
| **Not protected here** | Alibi doesn't run in this tab | Reload the tab |
| **Partly protected here** | A frame or background worker on this page runs without Alibi | Reload. If it stays, the site's own rules forbid it |
| **Can't check this tab** | The tab doesn't answer: busy, or a page extensions can't look into | Wait, or reload the tab |
| **Off for this site** | You turned Alibi off here | Turn the site back on in the popup |
| **Checking your VPN** | Sites wait until Alibi has seen your VPN's exit | Nothing, it takes a few seconds |
| **No VPN recognised** | This connection isn't one Alibi recognises as a VPN. Once it has seen your VPN, sites wait here | Connect the VPN. If it's on already, press **This is my VPN**, once |
| **VPN leaks** | Your VPN carries only IPv4 or only IPv6 | Turn on leak protection in your VPN app |
| **VPN not confirmed** | The check fails. With *Block sites*, sites wait | Connect the VPN. Alibi tries again every 30 seconds |
| **VPN not checked** | You picked the country yourself, so there are no lookups | Nothing, or pick another way under *Find VPN location* |
| **VPN dropped** | You're on your home connection, or the one from before the VPN | Connect the VPN, or press **Allow for now**. To always browse without it too, turn off **Block sites without VPN** |
| **Brave in the way** | Brave also changes what Alibi changes | See [Brave](#brave) |
| **Error** | Something failed, for example setting the block. The popup says what | Reload Alibi on the extensions page. If it comes back, [report it](../../issues) |

Nothing loads at all? Look at the popup first: sites are probably waiting for your VPN.

## When a site breaks

Open **What this site sees → Broken?**. **Try a fix** turns off the shield most likely to be the
problem *for this site only* (service-worker blocking first, then shared workers, canvas, WebGL, WebRTC, media
devices, geolocation…) and reloads the tab. Still broken? Press it again for the next one. Each shield
can also be switched by hand; *Reset this site* puts everything back, and *Turn Alibi off here* is
the last resort. Everywhere else keeps the full protection: also this same
site when it is inside another one, like a video or a payment form. Off goes by the site in the address bar, and counts for all that is in its pages. Turning off *Browser details* for a
site also stops Alibi's language and system headers there; the browser-wide WebRTC policy can't be changed per
site.

**Kind of site** at the top of the list applies a ready-made set for the whole site:

| Preset | Turned off on that site | Why |
|---|---|---|
| Bank or payments | Canvas, WebGL, audio, client rects, screen, browser details, service-worker blocking | The bank sees the same real device every visit, so fewer extra checks. The timezone still follows the VPN; the language is your browser's own |
| Maps | WebGL, canvas, service-worker blocking | Smooth map rendering; location stays near the exit |
| Delivery or store finder | Geolocation, service-worker blocking | Your real location (when you allow it) for nearby results |
| Video calls | WebRTC, media devices, audio | Real cameras, microphones and direct connections |
| Web app | Service-worker blocking | Offline mode and notifications |

No extension can cover a service worker. Where a preset allows them, one the site installs sees your real timezone and device.
If a site needs its other workers uncovered too, turn *Workers* off there by hand.

## Fonts

The *Fonts* shield makes sites see only the fonts a fresh install of your persona's OS has, plus
their own web fonts, so the extra fonts you installed (Office, Adobe, design tools) don't single
you out. It covers canvas text, `FontFace` with `local()` sources and the Local Font Access API.
It also covers text in the page itself: your extra fonts act as if they weren't installed, so the few
pages that ask for one show the next font in their list. Brave already limits fonts on its own, so in Brave mode the shield is left to
Brave. If a design tool can't find your fonts, turn *Fonts* off for that site (Broken? tab).

## Picking the country yourself

**Preferences → Connection → Advanced → Find VPN location → I'll pick the country** skips exit detection
entirely: no IP echo, no lookups. Choose the country (and the city, for countries with several
timezones) and Alibi matches timezone, language and location to it. Without an IP, two things
can't work in this mode: VPN-drop detection, and WebRTC's "only show the exit IP" filter, which then
hides every public address instead.

## A new identity for one site

**What this site sees → Tracking → New identity here** gives just that site a fresh start: new
canvas, WebGL and audio patterns there, and its cookies, storage, caches and service workers
cleared (so you'll be signed out). Its open tabs reload. Other sites keep the identity they know.
The persona itself (GPU, cores, timezone, language) stays the same, because it has to match your
VPN exit and your real hardware class everywhere.

## Backing up settings

**Preferences → Safety → Back up, restore or reset** opens a page where you can save your settings
to a JSON file, load one, or reset everything to the defaults. The file is made in the browser and
never uploaded. Your identity and home connection are
only in it if you tick the box (meant for moving to a new browser: two browsers sharing an
identity look like one device). Importing checks every value against the current settings and
ignores anything unknown. Reset asks first, and keeps your identity and home connection.

## Which sites are fingerprinting you

Alibi counts what each page reads to fingerprint you and shows the number of techniques on the
toolbar icon in purple: canvas images read back, a sweep of WebGL details or the GPU name, audio
rendered offline, many fonts measured, mass reads of browser/device and screen details. **What this
site sees → Tracking** explains each one in plain words: what the site did, what it was told, and
whether that was made up or real. The exact values are under *Technical details*. Normal use doesn't count: a site has to
read canvas pixels back, or ask for the GPU name, or test ten fonts, before it shows up.

The counting happens in the page and never leaves it: only the popup can read it, over a
connection the page can't use. Turn it off with the *Tracker counter* shield or the switch in the Tracking tab.

## When the VPN drops, or isn't needed

Alibi recognises your VPN by itself. It takes a sign of the VPN, not just "somewhere else":

- **The address belongs to a company that rents out servers**, where VPN exits stand. Alibi looks that up in a table on your device.
- **A VPN extension sends the browser through its server**, and the address isn't the one you had without it.
- **You said so.** For a server Alibi doesn't know, press **This is my VPN** in the popup, once per network.

Once it has recognised your VPN for the first time, it guards it. It tells these apart:

- **On the VPN**: green. Everything is matched to the exit, as usual.
- **No VPN recognised**, or your own connection (it dropped): the icon turns red or amber and, depending on
  *When my VPN is off* under **Preferences → Connection**, Alibi blocks all sites, lets you keep browsing, or turns itself off too. Blocked pages show
  Chrome's "blocked by an extension" error. Press **Allow for now** in the popup to carry on without the VPN
  until the exit changes or the VPN is confirmed again. WebSockets a page already had open are closed, and the popup says to which
  servers. Connections opened inside its workers are closed too, and so are calls and streams a page is still reading.
  A page with a worker Alibi can't reach is loaded again instead, so unsent text there is lost. Files the browser itself is
  downloading go on.
- **Not confirmed** (the browser just started, the network changed, or the check failed): with *Block
  sites*, sites wait until Alibi has confirmed the VPN, then load by themselves.
- **No VPN, on purpose**: turn off **Block sites without VPN** in the popup. Nothing is blocked then, your fingerprint stays disguised, and sites see
  your own address. The popup is blue, not green. Alibi keeps looking for the VPN and matches it once it's on. A VPN app tells nobody when it connects:
  while you browse Alibi usually notices in about a minute, at the latest at the next regular check. It asks no more often, because without a VPN the service that answers sees your own address. Until then your clock still says where you were before.
- **Home, as yourself**: with *Alibi off*, Alibi stays completely off on your own
  connection, so sites see one consistent real you, and switches back on as soon as the VPN is back.

**How late it can be.** A VPN extension that disconnects is noticed at once. A VPN app tells nobody that it dropped, so Alibi asks for
your address every 15 seconds: **for about 20 seconds sites can see your real one.** The same goes for a VPN
extension whose proxy script lets the browser go around a server that can't be reached. Your VPN's own kill switch closes that.

**Private windows** are only covered when you allow Alibi there (*Allow in Incognito* on its Details page). The popup warns you if not.

**Optional: save your home connection** under **Preferences → Safety**, with the VPN off. It's a second check: that address, or its
country, never counts as your VPN. Pick *IP address* if your VPN server is in your home country.

**What can go wrong:** a network that isn't a VPN but belongs to a server company, for example some company networks and web filters, looks
like one to Alibi. And the table is as old as the version you have.

Alibi doesn't only wait for its timer. When a VPN browser extension switches servers (it changes
the browser's proxy setting), Alibi re-checks the exit right away and once more a few seconds later.
When requests fail with network-change or proxy errors, it blocks and re-checks at once. And opening the popup re-checks if the last answer is more
than 20 seconds old. When the exit really
changes, open tabs follow without a reload: clock, language, location and WebRTC address, in their
frames and workers too. Only a tab Alibi can't update that way, for example one opened before
protection was on, gets **OLD** on the toolbar icon until you reload it. With *Open tabs → Reload in
background* those are reloaded if you're not looking at them, and with *Reload all* the tab you're using
too, after 8 seconds. Tabs playing sound, and tabs where you've typed something, are left alone.

## Brave

Brave already randomizes hardware, canvas and audio ("farbling"), so there's a switch under
**Preferences → Protection**:

- **Brave** (default): Brave keeps doing that, Alibi handles timezone, language, location,
  WebRTC and workers. Nothing to set up.
- **Alibi**: Alibi builds the whole device itself, which is more consistent than Brave's
  independent random values. You need to turn off Brave's fingerprint blocking for this
  (`brave://settings/shields`, or per site from the lion icon). Extensions can't change Shields,
  so that one's on you. The popup warns you when Brave is still active on a site.

Brave also exposes `navigator.brave`, so sites can always tell it's Brave. Alibi doesn't try to
hide that.

## Service and shared workers

A service worker is a script a site installs in your browser. No extension can change what it sees,
so it would show your real device next to the made-up one. In every browser, Alibi blocks new ones
with the error Chrome gives when site storage is blocked, and removes one a site installed earlier when
you visit it. You stay signed in. That turns off offline mode and push
notifications of web apps. If you need those on a site, use **Broken? → Try a fix** (service workers
come first) or the *Web app* preset.

Shared workers let a site's tabs share one script. Alibi covers them, but each tab gets its own.

Both only happen while Alibi changes something a worker would contradict. In Brave with Brave's own
randomizing and no VPN, for example, they're left alone.

## Checking it works

The quickest check is built in: open the popup, tap **What this site sees** and run the check.
It runs inside the current page, a fresh iframe and a worker, the same way a site's scripts
would, and compares what they report with your VPN exit:

| Row | Green when |
|---|---|
| Date timezone | `Date` offsets in winter and summer match the exit's timezone |
| Intl timezone | `Intl.DateTimeFormat` reports the exit's timezone |
| Temporal clock | `Temporal` reports the same timezone as `Intl` (only in browsers that have it) |
| Iframe / Worker | They report the same timezone, languages and locale as the page |
| Worker canvas / graphics card / fonts | A worker draws the same image, names the same graphics card, processor and memory, and finds the same fonts |
| Shared worker | It reports the same device, canvas, timezone and language as the page |
| Audio | The same sound gives the same result twice, and a sound the site can work out comes back exactly (not judged in Brave, which changes sound itself) |
| Service worker | New ones are blocked and old ones removed (amber otherwise) |
| Fonts in page text | Measuring text doesn't find fonts you added (amber if it does, for example with the *Fonts* shield off) |
| Accept-Language header | The header lists the same languages as `navigator.languages` (a base language Chrome adds by itself is fine) |
| Intl locale | Dates and numbers are formatted in the same language as `navigator.language` |
| Language vs exit country | The language's region is the exit country (amber if not: normal for travellers) |
| WebRTC | Only hidden (mDNS) addresses or the exit IP, no local or real IP |
| Geolocation | Blocked, or within 300 km of the exit (only checked when the site already has permission) |

Every red or amber row says what to change to fix it.

To have this run on its own, set **Check every site I open** (in the same screen) to *Show
problems* or *Show always*. After each page loads, Alibi runs the check (without WebRTC, the device
rows and fonts, which are the same everywhere) and marks the toolbar icon for that tab: a red number for mismatches, an amber
**!** for minor issues, a green **✓** when everything matches (*Show always* only). Hover the icon
for the score and the first thing to fix, or open the popup for the full list. No system
notifications. It's off by default, because a site could notice it: the check adds an iframe and a
worker to the page for a moment.

The score counts green as 1, amber as ½ and red as 0. The check makes no network requests (WebRTC is
gathered without a STUN server) and never triggers a permission prompt.

For a second opinion, use the public test sites. Turn off other fingerprinting extensions first
and reload after changing settings.

- [CreepJS](https://abrahamjuliot.github.io/creepjs/): no lies, 0% stealth, the timezone
  matches the VPN, and the Worker section matches the page. Canvas
  shouldn't show "rgba noise". The audio `sum` might be red, but that happens on a clean Chrome
  too, because their list of known values is old.
- [BrowserLeaks](https://browserleaks.com/webrtc): WebRTC shows no real IP. Canvas and WebGL
  hashes stay the same on reload and differ between sites.
- [BrowserScan](https://www.browserscan.net): timezone from IP and from JavaScript match.

There's also a local test page (over 80 checks) and a few others. See
[CONTRIBUTING.md](CONTRIBUTING.md#testing). The reasoning behind all of this is in
[RESEARCH.md](RESEARCH.md).

### Latest results

<!-- results -->
Alibi 2.3.3 on Windows:

| Test | Result |
|---|---|
| Unit tests (`npm test`) | 184/184 pass |
| End-to-end tests in a real browser (`npm run e2e`) | 278/278 pass |
| Lie and coherence harness (`test/harness.html`) | 83/83 pass |
| Site check on its own test page (`test/audit.html`) | 100/100 |
| CreepJS website, default settings | no lies, 0% stealth |
<!-- /results -->

The end-to-end tests include the harness and the site check, and run on Windows for
every change ([Actions](https://github.com/johntratt/alibi/actions)). `npm run verify` runs everything
and updates this table; a release with numbers from another version is refused.

## What still gives you away

Some things just aren't reachable from an extension:

- **Your connection**: the TLS/JA4 and HTTP/2 fingerprint, and the order of headers.
- **Your IP's reputation.** If your VPN uses a known datacenter range, sites will know it's a VPN.
- **Fonts, in one rare way.** A site's stylesheet can ask for an installed font by its exact name
  (`@font-face` with `local()`). The usual ways of finding fonts are covered.
- **CSS**: `@media` screen size, emoji rendering, scrollbar width. These show your real OS, which is
  why faking a different OS is marked risky and off by default (same for screen size).
- **Workers on sites that forbid Alibi's way of starting them.** Some sites' security rules only
  allow workers from their own files. Alibi leaves those alone, because the site would break, so
  they see your real device. The same goes for sound worklets, which see your real timezone there.
- **A link that starts the browser.** Chrome for Testing and Edge load that page before any extension runs, so the site
  can see your real device, and your real IP if the VPN isn't on yet. Alibi reloads the page and tells you.
  Brave doesn't do this. Start the browser first, or use your VPN app's kill switch.
- **The moment of an update.** While the browser replaces Alibi, no blocking rule is active, for about
  50 ms. Alibi waits with updates until your VPN is confirmed, but one you start yourself doesn't wait.
- **The seconds after a VPN app drops.** It tells nobody. Alibi asks every 15 seconds, so for about 20 seconds sites can see
  your real address. Your VPN's own kill switch closes that.
- **Private windows**, unless you allow Alibi in them. The popup warns you.
- **The moment a VPN extension disconnects.** The browser switches before any extension is told. In
  tests with a real VPN extension and a page asking 10 times a second, one request got out in 3 of 260
  disconnects. When Alibi's background was stopped in the same moment, it was 19 of 70: a known limit that
  Alibi can't fix. With a page asking
  100 times a second it was 6 of 20. Alibi
  works next to your VPN, not instead of it: the VPN app's firewall or kill switch closes that moment.
- **A page that looks very early.** A page can look into its own frame before the browser starts any
  extension, and sees your real timezone there. With what it finds there it can also read the real pictures, *Never share* or not.
  That takes a script written for it.
- **Your browser's language, when you've set another.** The voices installed for reading aloud, the keyboard
  layout and a few texts of the browser's own show it.
- **Pictures and sound, from a script made for it.** The pattern Alibi puts into them can be looked past. For pictures
  you can choose *Never share*. [What each is worth](THREAT_MODEL.md#pictures-and-sound-what-the-pattern-is-worth)
- **Audio** differs on every site, like the canvas. A site with a list of all genuine results could
  tell that yours isn't on it.
- **`navigator.brave`**: sites can always tell it's Brave.

Alibi makes you harder to track. It doesn't make you anonymous. The full picture is in the
[threat model](THREAT_MODEL.md), and what leaves the browser while sites are blocked in the
[network tests](NETWORK_TESTS.md).

## Privacy

No analytics, no account, no server. By itself Alibi only asks an IP echo for your
exit IP (Cloudflare, and ipify as a backup and second opinion), and only when you've picked a VPN. While it guards a VPN app, it asks every 15 seconds. The setup page opens
`example.com` when you press its check button. The location is
looked up on your device. ipwho.is and ipapi.co are only contacted if you choose them. Everything
else stays in local storage. Full details in [PRIVACY.md](PRIVACY.md).

If you find a way for a site to see through Alibi, please report it privately. See
[SECURITY.md](SECURITY.md).

## Roadmap and contributing

Next is testing on macOS and Linux, and later a Firefox version. The
plan is in [ROADMAP.md](ROADMAP.md).

Test reports from setups I haven't tried are the most helpful thing right now. Setup, test pages
and the rules for changes are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

Built with the help of [Claude](https://www.anthropic.com/claude) (Anthropic), which helped with
research, code, tests and docs.

Lots learned from [CreepJS](https://github.com/abrahamjuliot/creepjs),
[arkenfox TZP](https://github.com/arkenfox/TZP) and [BrowserLeaks](https://browserleaks.com).

## License

[MIT](LICENSE)

IP geolocation data: [IP Geolocation by DB-IP](https://db-ip.com), licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Alibi includes tables made from its
*IP to Country Lite* and *IP to ASN Lite* files and from [ipverse as-metadata](https://github.com/ipverse/as-metadata) (CC0), see `data/` and `tools/update-geoip.js`. Timezone
locations come from the [IANA tz database](https://www.iana.org/time-zones) (public domain).
