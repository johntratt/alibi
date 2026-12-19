# Threat model

What Alibi protects against, what it can't, and how that's tested. A score on a fingerprint
test page shows that Alibi's answers fit together. It says nothing about anonymity.

**Alibi doesn't make you anonymous, and it isn't a guarantee against leaks.** It runs inside the browser. For
a guarantee, use your VPN app's kill switch or a firewall, which work below it.

## Four separate goals

| Goal | What Alibi does | What it doesn't |
|---|---|---|
| **Fingerprint resistance** | Pages, their frames and their workers read one made-up, consistent device. Canvas, sound and WebGL differ per site, so they can't link you between sites | A script written against Alibi can notice it, or read some real values (below) |
| **IP leak prevention** | WebRTC only shows hidden addresses or the VPN's exit. A connection that bypasses the VPN over IPv6 or IPv4 is noticed | See which DNS server answers. Programs other than the browser |
| **VPN disconnect protection** | Blocks pages while the VPN is down or can't be confirmed | Act before the browser reports the change, or before the browser starts extensions |
| **Anonymity** | Nothing | Your IP's reputation, TLS fingerprint, logins, writing and behaviour |

## Protected

While Alibi runs in the page, with *Allow User Scripts* on:

- Pages, their ordinary frames and their workers get the made-up device before their first script runs.
  Sandboxed, `data:` and `srcdoc` frames don't, see *Known residual vulnerabilities*.
- A page can't read the identity seed, other sites' rules or your settings, and can't give Alibi orders.

While Alibi blocks, with your home connection saved and *Block sites* chosen:

- None of 21 tested ways to contact a server gets a connection out of a page, in Chromium, Edge or Brave.
  That includes workers, calls (STUN and TURN) and WebTransport. See [NETWORK_TESTS.md](NETWORK_TESTS.md).
- WebSockets, calls, event streams and downloads from before the drop are closed. A page with a worker
  Alibi can't reach is loaded again, which ends that worker.

## Degraded: Alibi works, but not fully, and says so

| Situation | What you see |
|---|---|
| The tab was asked and no Alibi answered | *Not protected here*, with a reload button |
| Some frames or background workers run without Alibi, for example on sites whose security rules forbid `blob:` workers | *Partly protected here*, with how many |
| A page loaded before Alibi did, at browser start | Alibi reloads it and the popup names it for 10 minutes |
| The VPN can't be confirmed: browser start, network or proxy change, failed check | Sites wait. Alibi tries again every 30 seconds |
| A page without Alibi is open when the VPN drops | It can't be told to stop its calls, so Alibi reloads it, and it's blocked |

An unknown always counts as bad. Alibi never shows full protection because the page alone answered: it asks every frame.

## Unsupported: no protection

- *Allow User Scripts* is off. Nothing is changed in pages, and the popup says *Not protected*.
- No home connection saved: Alibi can't recognise a drop and blocks nothing.
- Sites where you turned Alibi off, the browser's own pages, and the extension store.
- You pressed *Allow*: lifts the block until the VPN exit changes.
- Other extensions and the browser's own traffic. They still get through while sites are blocked. A VPN
  extension needs that to connect again.
- Somebody watching the network, your VPN provider, and anybody with access to your computer or browser profile.

## Browser limitations

Measured, and not fixable by an extension:

- **Chromium and Edge load a page that comes with the browser start before any extension's rules apply.** A link
  clicked in another program does this nearly every time: 998 of 1,000 starts in Chromium, 1,000 of 1,000
  in Edge, 0 of 1,000 in Brave. That site sees your real IP address if the VPN isn't on yet, and possibly your real
  device. Alibi found all of them and took them away, half of them within about 0.14 seconds, the slowest after 2.8.
- **While the browser replaces Alibi** (an update), none of its rules apply. In Chromium, a server counting
  arrivals saw requests get through from about 10 to 55 ms after the reload began, in 20 of 20 reloads; in
  the earlier test with a page asking every 15 ms, 3 to 11 got out in every browser. None of Alibi's code
  runs then. Alibi installs store updates only while the VPN is confirmed; a reload you start yourself
  doesn't wait.
- **Edge looks up the name** of a page before asking any rule. Your DNS server sees the name. No connection follows.
- **A network change takes a moment to be reported.** A request can leave in between.
- Some browser-level differences can't be hidden from a script, such as timing.

## Alibi next to your VPN, not instead of it

Alibi is a privacy extension for the browser. It works **alongside** VPN software and doesn't replace
any part of it. Blocking sites while the VPN is down is a second line. It can't be the only one:

- **A VPN extension changes the browser's proxy setting, and the browser uses the new setting before any
  extension hears of it.** Between the two, a request can leave without the VPN. Alibi can only make
  that moment short. Measured with a real VPN extension, see [the network tests](NETWORK_TESTS.md#a-real-vpn-extension).
- **A VPN app changes the network below the browser.** Alibi only learns of it from its next exit
  lookup or a network error, which takes longer.
- Alibi sees nothing outside the browser, and nothing of other extensions.

**What closes the gap completely** works below the browser, so it's in place before anything leaves:

- **The VPN app's firewall or kill switch.** Windscribe's desktop app, for example, has a
  [firewall](https://windscribe.com/knowledge-base/articles/where-is-the-kill-switch-for-the-windscribe-desktop-app)
  that blocks everything outside the tunnel, also after a crash or restart, at the operating system level.
  Its browser extension has no such role.
- **A system firewall** that lets the browser out only through the VPN.

Alibi can't check either of them, and doesn't claim to. **Alibi doesn't guarantee that nothing leaks
when the VPN drops.**

## If a page's process is compromised

An attacker with a browser exploit can read the memory of the process that runs the page. The page script has to start
without waiting for an answer, so **the identity seed is in there**, and the private windows' seed too
if Alibi is allowed in private windows. With it, they can calculate your made-up fingerprint on other sites.

They don't find names of other sites (only hashes, which can be used to test a guess), your real
timezone or your settings. Storage is closed to page processes, and the background only accepts two harmless questions
from them. *New identity* makes a stolen seed worthless.

## Known residual vulnerabilities

- **A page can look into its own new frame before the browser starts any extension.** There it finds the real
  timezone and the real built-in functions. A script has to be written for this on purpose.
- In that same moment it can take over the link to Alibi in **that one frame**, and lie about it to the popup. Not in the page around it.
- In rare cases the browser starts `bridge.js` late. Alibi waits for it until just before the page's first
  content. If it comes even later, the page still gets the made-up device, but in a private window it may be the one of your
  normal windows. Not seen in 160 tries in Chromium since the fix.
- **Sandboxed, `data:` and `srcdoc` frames get Alibi a moment later.** The browser doesn't run user scripts there, so
  Alibi fetches their values from its background. A script that runs at once in such a frame can see real values.
- A page can read the source of its own workers, and so this site's made-up values. It gets nothing real.
- The browser saves the page script in its profile, with the private windows' seed in it. After a crash it stays
  there until the next start.
- Request headers are the same in all windows, so private windows share language and browser version.

## How it's tested

| Claim | Test |
|---|---|
| No connection leaves a page while blocked | `test/e2e/egress.spec.js`, and from outside of the browser [`tools/netlab.js`](NETWORK_TESTS.md) |
| Browser start, restored tabs, updates | `tools/netlab.js`, 1,000 starts per browser |
| A hostile frame gets no secrets. A late `bridge.js` does no harm | `test/e2e/race.spec.js` |
| No answer to events, names or look-alike elements | `test/e2e/hostile.spec.js` |
| A content script can't read storage, change settings or ask for another site | `test/e2e/extension.spec.js` |
| Dropped, unconfirmed, switched, IPv6, browser start | `test/e2e/vpn.spec.js` (the exit lookup is faked) |
| WebSockets, calls and event streams are closed | `test/e2e/vpn.spec.js`, `workers.spec.js` |
| Missing protection in frames, workers and early pages is found and shown | `test/e2e/status.spec.js` |
| Private windows are separate and leave nothing in Alibi's storage | `test/e2e/identity.spec.js` |
| The hash is real SHA-256 | `test/unit/sitecfg.test.js`, against the browser's own |

**Real VPN extension:** Windscribe in Chrome for Testing, Edge and Brave, a page asking 10 times a second, each situation its own series.
"Chromium" in this document means Google Chrome for Testing, not the Google Chrome people install.
- **Alibi's background running:** 0 of 60 disconnects on the final build, 20 in each browser. A single request got out at home in 3 of 200 on earlier builds of this version, and in 1 of 5 where the lab tried to stop it and it kept running. With a page asking 100 times a second: 6 of 20. These requests were sent before the browser told any extension of the change, or in the few ms until the rule was in.
- **Background stopped by the lab 1.6 s before** (as memory pressure could), with a page open: 1 of 40 in Chrome for Testing, 0 of 20 in Edge, 0 of 20 in Brave. An open page starts it again at once. Before that was added: 10 of 40. A page process that was broken into could use this line to learn whether Alibi guards a VPN, and to keep its background awake.
- **Stopped at the same moment as the drop:** 9 of 30, 5 of 20 and 5 of 20, **together 19 of 70. A known limitation, not fixed:** it has to start first.
- **First start after an update:** 0 of 30 on the final build, 10 in each browser, with the background started again 1.6 s before. 7 of 45 on earlier builds, and 10 of 10 before it became one file.
- **Browser restarts** with the VPN on or off (over 70) and **reloads while connected** (10): none.
- **While the browser replaces Alibi** with the VPN off: requests got through in 20 of 20 reloads.
- Each leak has its timeline in [NETWORK_TESTS.md](NETWORK_TESTS.md#a-real-vpn-extension).

**Not tested:** real VPN apps, other VPN extensions, Google Chrome itself with a real VPN, real IPv6 networks
(the test network has none), a long sleep or a VPN that
reconnects on waking (one sleep of 92 s was tested), a real Web Store update, DNS outside of the browser, timing differences of hooked functions, macOS and Linux.
