# Network tests

What really leaves the browser while Alibi blocks, measured from outside of it. Nothing here asks
Alibi or the browser whether something was blocked. These results don't make Alibi leak-proof:
see *What this doesn't show*.

## Method

[`tools/netlab.js`](tools/netlab.js) starts a real browser with Alibi installed through *Load
unpacked*, and is the network around it:

- **Its own DNS server.** The browser's secure DNS points there, and it writes down every name it is
  asked for. The names end in `.test`, which exists nowhere, so no other server could answer them.
- **A TCP and a UDP listener for every channel**, each on its own port. They count connections and
  packets as they arrive, also those that never become a request.
- **A control.** Every channel first runs with the VPN "up". Where that sends nothing, silence later
  proves nothing, and the table says so.
- Only one thing is faked: the answer to Alibi's exit lookup, which is how it learns that the VPN dropped.

**Which browsers.** "Chromium" in this document always means **Google Chrome for Testing** 160.0.8195.19, Google's
separate build for automated tests. It is **not the Google Chrome people install**, which wasn't measured here.
Edge (159.0.4402.55) and Brave (159.1.101.67) are the normal installed browsers, with test profiles.

Measured on 17 December 2026 on Windows 11, with Chromium, Edge and Brave. The raw results are in
[`test/results`](test/results). To repeat it, see the top of `tools/netlab.js`. `npm run netreport`
writes these tables and **fails if a browser behaves differently from what is recorded**. It needs
an installed profile, so it runs by hand before a release, not on GitHub.

## Every channel

*Stopped by* tells three cases apart. To find out, the lab repeats each channel with only Alibi's
blocking rules, and again with everything but them.

- **Alibi**: its blocking rule refused the request, or it held back the call.
- **Browser**: the browser never sends this, also with the VPN up, or it's off by a setting Alibi changes.
- **Never attempted**: the page didn't get as far as trying.

<!-- matrix -->
| Channel | Chromium: VPN up | VPN down | Stopped by | Edge: VPN up | VPN down | Stopped by | Brave: VPN up | VPN down | Stopped by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| fetch | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| fetch keepalive | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| sendBeacon | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | nothing | nothing | browser: never sends it |
| image | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| script | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| iframe | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | **1 DNS** | Alibi stops the request, nobody the lookup | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| WebSocket | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| EventSource | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| dedicated worker | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| module worker | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| shared worker | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule |
| WebSocket in a shared worker | 1 DNS, 1 TCP | nothing | Alibi: refused in the worker | 1 DNS, 1 TCP | nothing | Alibi: refused in the worker | 1 DNS, 1 TCP | nothing | Alibi: refused in the worker |
| preconnect hint | 1 DNS, 1 TCP | nothing | Alibi: blocking rule or browser setting, either is enough | 1 DNS, 1 TCP | nothing | Alibi: blocking rule or browser setting, either is enough | nothing | nothing | browser: never sends it |
| prefetch hint | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| dns-prefetch hint | 2 DNS | nothing | browser, by a setting Alibi changes | 2 DNS | nothing | browser, by a setting Alibi changes | nothing | nothing | browser: never sends it |
| form post | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 2 DNS, 1 TCP | **1 DNS** | Alibi stops the request, nobody the lookup | 2 DNS, 1 TCP | nothing | Alibi: blocking rule |
| link ping | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | 1 DNS, 1 TCP | nothing | Alibi: blocking rule | nothing | nothing | browser: never sends it |
| new window | 1 DNS, 3 TCP | nothing | Alibi: blocking rule | 2 DNS, 2 TCP | **1 DNS** | Alibi stops the request, nobody the lookup | 1 DNS, 2 TCP | nothing | Alibi: blocking rule |
| WebTransport | 1 DNS, 6 UDP | nothing | Alibi: blocking rule | 1 DNS, 6 UDP | nothing | Alibi: blocking rule | 1 DNS, 6 UDP | nothing | Alibi: blocking rule |
| WebRTC STUN | 2 DNS, 4 UDP | nothing | Alibi: hold on calls | 2 DNS, 4 UDP | nothing | Alibi: hold on calls | 2 DNS, 4 UDP | nothing | Alibi: hold on calls |
| WebRTC TURN (UDP) | 3 DNS, 8 UDP | nothing | Alibi: hold on calls | 3 DNS, 8 UDP | nothing | Alibi: hold on calls | 3 DNS, 8 UDP | nothing | Alibi: hold on calls |
| WebRTC TURN (TCP) | 3 DNS, 2 TCP | nothing | Alibi: hold on calls | 3 DNS, 2 TCP | nothing | Alibi: hold on calls | 3 DNS, 2 TCP | nothing | Alibi: hold on calls |
<!-- /matrix -->

**Edge looks up the name** of a page, frame, form target or new window before it asks any blocking
rule. The name goes to your DNS server. No connection follows. An extension can't turn this off.

## What was already running

"Download" here is a response a page is still reading (`fetch`). Files the browser's own download manager
is already fetching aren't covered, see the [threat model](THREAT_MODEL.md).

Calls, downloads and workers started with the VPN up, used again while the VPN is being checked and after it
dropped. The two ends of the test call never reach each other on this computer ("not connected").
What counts is whether their packets reach the STUN server.

<!-- calls -->
| When | What | Chromium | Edge | Brave |
| --- | --- | --- | --- | --- |
| VPN up | call from before | not connected | not connected | not connected |
| VPN up (control) | ICE restart contacts its server | 8 UDP | 8 UDP | 8 UDP |
| VPN up (control) | worker asks again | 1 requests | 1 requests | 1 requests |
| VPN up (control) | moduleworker asks again | 1 requests | 1 requests | 1 requests |
| VPN up (control) | sharedworker asks again | 1 requests | 1 requests | 1 requests |
| VPN up (control) | download is running | open | open | open |
| VPN being checked | Alibi's state before -> after | unknown, blocked -> stale, blocked | unknown, blocked -> stale, blocked | unknown, blocked -> stale, blocked |
| VPN being checked | ICE restart | 0 UDP, 0 DNS | 0 UDP, 0 DNS | 0 UDP, 0 DNS |
| VPN being checked | worker from before asks again | 0 TCP | 0 TCP | 0 TCP |
| VPN being checked | moduleworker from before asks again | 0 TCP | 0 TCP | 0 TCP |
| VPN being checked | sharedworker from before asks again | 0 TCP | 0 TCP | 0 TCP |
| VPN down | call from before | closed | closed | closed |
| VPN down | ICE restart | InvalidStateError, 0 UDP, 0 DNS | InvalidStateError, 0 UDP, 0 DNS | InvalidStateError, 0 UDP, 0 DNS |
| VPN down | new call | not connected, 0 UDP, 0 DNS | not connected, 0 UDP, 0 DNS | not connected, 0 UDP, 0 DNS |
| VPN down | download from before | cut: TypeError, at the server: closed | cut: TypeError, at the server: closed | cut: TypeError, at the server: closed |
| VPN down | worker from before asks again | 0 TCP | 0 TCP | 0 TCP |
| VPN down | moduleworker from before asks again | 0 TCP | 0 TCP | 0 TCP |
| VPN down | sharedworker from before asks again | 0 TCP | 0 TCP | 0 TCP |
<!-- /calls -->

## When the browser starts

A profile closed with the VPN on, then started while the VPN can't be confirmed, with a visible window. The
control is the same start without extensions.

<!-- starts -->
| Browser | Start | Alibi | Tries | Lookup left | Connection left | Request left | Then taken away |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Chromium | clicked link | off (control) | 10 | 10 | 10 | 10 |  |
| Chromium | clicked link | on | 10 | 10 | 10 | 10 | 10 |
| Chromium | start page | off (control) | 10 | 10 | 10 | 10 |  |
| Chromium | start page | on | 10 | 10 | 10 | 10 | 10 |
| Chromium | restored tab | off (control) | 10 | 10 | 10 | 10 |  |
| Chromium | restored tab | on | 10 | 0 | 0 | 0 | 0 |
| Chromium | opened later | off (control) | 10 | 10 | 10 | 10 |  |
| Chromium | opened later | on | 10 | 0 | 0 | 0 | 0 |
| Edge | clicked link | off (control) | 10 | 10 | 10 | 10 |  |
| Edge | clicked link | on | 10 | 10 | 10 | 10 | 10 |
| Edge | start page | not tested |  |  |  |  |  |
| Edge | restored tab | off (control) | 10 | 10 | 10 | 10 |  |
| Edge | restored tab | on | 10 | 10 | 0 | 0 | 0 |
| Edge | opened later | off (control) | 10 | 10 | 10 | 10 |  |
| Edge | opened later | on | 10 | 10 | 0 | 0 | 0 |
| Brave | clicked link | off (control) | 10 | 10 | 10 | 10 |  |
| Brave | clicked link | on | 10 | 0 | 0 | 0 | 0 |
| Brave | start page | off (control) | 10 | 10 | 10 | 10 |  |
| Brave | start page | on | 10 | 0 | 0 | 0 | 0 |
| Brave | restored tab | off (control) | 10 | 10 | 10 | 10 |  |
| Brave | restored tab | on | 10 | 0 | 0 | 0 | 0 |
| Brave | opened later | off (control) | 10 | 10 | 10 | 10 |  |
| Brave | opened later | on | 10 | 0 | 0 | 0 | 0 |
<!-- /starts -->

Chromium and Edge request a page that comes with the start **before any extension's rules apply**. A test extension with one
fixed rule and nothing else has the same gap, so Alibi can't close it. It finds such a page, reloads it
so that it's blocked, and tells you in the popup. Brave waits for extensions.

### 1,000 starts in each browser

Eight at a time, so the computer is busy.

<!-- cold -->
|  | Chromium | Edge | Brave |
| --- | --- | --- | --- |
| Cold starts with a clicked link, VPN not confirmed | 1000 | 1000 | 1000 |
| The link was requested before Alibi could block | 998 | 1000 | 0 |
| Of these: found by Alibi and taken away | 998 | 1000 | 0 |
| Time until then, middle / longest | 123 / 2267 ms | 464 / 3035 ms | – |
| Second page, opened 1.3 s after the start: connections / lookups | 0 / 0 | 0 / 1000 | 0 / 0 |
| Starts that went another way | 0 | 0 | 0 |
<!-- /cold -->

Edge's lookups on the second page are the ones described above.

## When Alibi itself restarts

A page asks for something every 15 ms while the extension is reloaded, as in an update.

<!-- restart -->
| Phase | Chromium: tried / reached the server | Edge: tried / reached the server | Brave: tried / reached the server |
| --- | --- | --- | --- |
| VPN up (control) | 133 / 141 | 132 / 141 | 133 / 141 |
| VPN down | 133 / 0 | 133 / 0 | 133 / 0 |
| VPN down, Alibi reloaded | 28 / 4, then Alibi took the page away | 32 / 3, then Alibi took the page away | 36 / 5, then Alibi took the page away |
| afterwards | page is gone | page is gone | page is gone |
<!-- /restart -->

The browser drops an extension's rules while it replaces it. **Some requests get out then, in every
browser.** Afterwards the old page can no longer be told to stop its calls, so Alibi takes it away.

**Measured more precisely in Chromium** ([`test/results/vpn/reload-gap.json`](test/results/vpn/reload-gap.json)):
- With the VPN extension off, a page on this computer's network address sent a request every 2 ms.
- A server there counted what arrived while Alibi was reloaded from `chrome://extensions`.
- **In 20 of 20 reloads requests got through:** 25 to 31 each, from 8–16 ms to 50–64 ms after the reload began.
- The gap closes when the browser loads Alibi's saved rules again, before its background even starts (64–80 ms).
- **None of Alibi's code runs in it, so Alibi can't shorten it.** It can choose when it happens: it installs a store update only while the VPN is confirmed, or at once when there's nothing to guard.
- A reload you start yourself doesn't wait.

## A real VPN extension

The Windscribe extension (4.3.2) with its real servers, on 18 and 19 December 2026, in Chrome for Testing, Edge and Brave, driven by
[`tools/vpnlab.js`](tools/vpnlab.js). Nothing is faked. For every disconnect it writes down:

- the click on disconnect in the VPN extension
- the proxy change, seen by a separate watcher extension ([`tools/proxywatch`](tools/proxywatch))
- the proxy change in the browser's own network log, and every request to the measured server that the
  browser sent **without** the proxy, with who started it ([`tools/netlog.js`](tools/netlog.js))
- Alibi's background: when it started, when it got the change, when its block rule was in
- whether Alibi's background was running, from the browser's list of workers
- every request of a page that asks an outside server ten times a second which address it sees

Addresses are only kept as "home" or "VPN". Before each run the lab reloads Alibi and checks that its
running background is the file on disk: the browser keeps its own copy of it.
Raw results: [`test/results/vpn`](test/results/vpn). To repeat: the top of `tools/vpnlab.js`.

### Disconnects

**Versions:** 2.0.0 was called 1.6.0 while it was made and tested, and the results keep that name. The VPN
series were run on those builds. After the last one, only the version number and a comment changed.

**The final 1.6.0 build, three browsers** ([`three-browsers.json`](test/results/vpn/three-browsers.json)). *Leaked*: at least one
request left without the VPN, by the page or the browser's network log.

| Alibi's background at the disconnect | Chrome for Testing | Edge | Brave |
| --- | --- | --- | --- |
| **Running** | 0 of 20 | 0 of 20 | 0 of 20 |
| **Stopped by the lab 1.6 s before**; an open page started it again | **1 of 40** | 0 of 20 | 0 of 20 |
| **Stopped at the same moment** | **9 of 30** | **5 of 20** | **5 of 20** |
| First start after an update, then stopped 1.6 s before | 0 of 10 | 0 of 10 | 0 of 10 |
| 20 quick location switches | 0 of 526 requests | 0 of 530 | 0 of 877 |
| 3 browser starts with the VPN off, 3 with it on | 0 | 0 | 0 |

- In Brave, 1 of the 20 stops 1.6 s before didn't work: the background kept running.
- Google Chrome itself wasn't measured with a real VPN.
- In the first second after the disconnect, the block never opened again in any round.
- The one leak in the second row: the request was sent 6 ms before the rule was in, with the background already
  running again. That is *the gap that stays*, below.

**An open page starts a stopped background again.** Each page holds a line to the background (`tie.js`). When the
browser stops the background, the line breaks, and the page opens a new one at once. Old and new were measured in
turns in Chrome for Testing, under the same conditions:

| Background stopped | Build before: leaked | With the line: leaked | Change to block, median / p95: before | With the line |
| --- | --- | --- | --- | --- |
| 1.6 s before the disconnect | 10 of 40 (95% interval 14 to 40%) | 1 of 40 (0 to 13%) | 30 / 43 ms | 2 / 9 ms |
| At the same moment | 9 of 30 | 9 of 30 | 33 / 65 ms | 18 / 32 ms |
| After an update, 1.6 s before | 1 of 10 | 0 of 10 | 45 / 60 ms | 1 / 3 ms |

- **Stopped a moment before: better.** Chance alone would give such a difference in under 1% of cases.
- **Stopped at the same moment: a known limitation, not fixed.** The block is in sooner, but as many disconnects
  leaked. Over the three browsers: 19 of 70.
- After an update: 10 rounds are too few to tell.
- Without any open page, the alarm starts the background within 30 s.
- The numbers above are from before a last fix: pages brought back with the Back button and frozen tabs lost their
  line for good. With it, stopped 1.6 s before: 0 of 10 in Chrome for Testing, 0 of 11 in Edge, 0 of 10 in Brave
  ([`final-review.json`](test/results/vpn/final-review.json)).
- In Brave, an open page twice did not start the background, while three browsers were being tested at once. Not
  explained, and not seen in 42 later tries. The alarm still applies.

**The build of the evening before** ([`final-build.json`](test/results/vpn/final-build.json)), without that line, Chrome for Testing. Times are ms from
the proxy change to Alibi's block rule: median / p95 / min / max.

| Alibi's background at the disconnect | Disconnects | Leaked | Requests without the VPN | Block opened again too early | Time to block |
| --- | --- | --- | --- | --- | --- |
| **Running** | 20 | **0** | 0 | 0 | 0 / 1 / −1 / 1 |
| **Stopped by the lab** right before | 45 | **11** (24%) | 11 | 0 | 30 / 42 / 15 / 52 |
| The lab tried to stop it, but it kept running | 5 | **1** | 1 | 0 | 2 / 8 / −5 / 8 |
| Stopped, first start after an update | 10 | **2** | 2 | 0 | 50 / 56 / 43 / 56 |

20 quick location switches (530 requests), 3 browser starts with the VPN off (744) and 3 with it on (734): none
at home. In one of the 11, the request got no answer. The page couldn't see it, the network log did, so it counts.

**A defect this run found.** On the build before, the block went in, came out again about 75 ms later for about 30 ms, and
went back in, in 3 of 20 forced stops. One request left without the VPN in that moment. An exit check had just found
the home connection, and Alibi took its "checked" for a yes to the VPN exit from before. It came with the changes after the
security review; 7 rounds of the series below have it too, without a request in that moment. Now a
confirmation only counts for the exit it names, and the table above shows 0 of 80.

**The larger series before it,** on the code after the security review. *Leaked* means that the outside server answered at least one request with the home address. The browser's
network log confirms every count: exactly as many page requests went out without the proxy. Each group is
its own series.

| Alibi's background at the disconnect | Disconnects | Leaked | Requests | At home | Time to block |
| --- | --- | --- | --- | --- | --- |
| **Running:** kept busy by the lab | 20 | **0** | 1,648 | 0 | 1 / 3 / 0 / 6 |
| **Running:** left alone for 3 minutes | 20 | **1** (5%) | 1,648 | 1 | 1 / 2 / −3 / 2 |
| **Running, and a page that asks every 10 ms** | 20 | **6** (30%) | 4,971 | 8 | 2 / 3 / 1 / 3 |
| **Stopped by the lab** right before (as memory pressure could) | 46 | **14** (30%) | 3,794 | 14 | 32 / 43 / 24 / 51 |
| Stopped, first start after a browser start | 9 | 0 | 739 | 0 | 34 / 39 / 26 / 39 |
| Stopped, first start after an update | 10 | **2** (20%) | 821 | 2 | 50 / 62 / 40 / 62 |

Not every stop worked. In 3 forced stops the background kept running, and in 2 it was running again before
the click (1 of the 50 in a row, 1 after a browser start). These 5 are not in the table. None leaked, and the
block was in after 1 to 2 ms. All rounds: [`after-review.json`](test/results/vpn/after-review.json).

**What one request every 100 ms can and can't show.** The gap is short, so a request has to be sent right
inside it to leak. With one request every 100 ms, a gap of 34 ms shows in about a third of the disconnects, as
measured. A gap of 2 to 3 ms shows in about 1 of 40. **So "0 of 20" doesn't mean there is no gap**: the
page that asks every 10 ms found the same gap in 6 of 20. Shorter gaps than about 10 ms can only be
counted, not timed, this way. A busy page leaks more often than the first two rows suggest.

**Before and after the review, under the same conditions.** The review's fixes added checks to the
background, so old and new were measured in turns: 10 blocks of 10 forced stops, the same evening, only
`background.js` differing.

| Background | Tried | Stopped at the click | Leaked | 95% interval | Time to block | Could not be stopped / running again |
| --- | --- | --- | --- | --- | --- | --- |
| Before the review | 50 | 45 | **7** (15.6%) | 8 to 29% | 31 / 45 / 12 / 60 | 5 / 0, none leaked |
| After the review | 50 | 44 | **10** (22.7%) | 13 to 37% | 34 / 52 / 23 / 70 | 4 / 2, none leaked |

- **The new code may be about 3 ms slower.** Chance alone would give such a gap in the medians 6% of the time, and such a gap in the leaks 43% of the time. That proves neither a difference nor that there is none. It is not better here.
- The added checks stay: they keep an old answer from lifting the block. Alibi's own start-up takes about 3 ms of the time, the rest is the browser's, so there was nothing safe to shorten.
- The same old code took 15 ms the afternoon before and 31 ms that night. **How busy the computer is matters more than the version.**

Earlier series, on code before the review:

| Alibi's background | Code | Disconnects | Leaked | Proxy change to block rule |
| --- | --- | --- | --- | --- |
| Left alone, so the browser stopped it | before 1.6.0 | 20 | **9** | 31 (median), −8 to 141 |
| Running: left alone 3 minutes | 1.6.0 | 20 | 0 | 1 / 3 / −2 / 4 |
| Running: kept busy by the lab | 1.6.0 | 20 | **1** | 1 / 4 / −2 / 5 |
| Stopped by the lab, 50 in a row | 1.6.0 | 48 | **10** | 15 / 25 / −15 / 27 |
| Stopped, first start after a browser start | 1.6.0 | 10 | 0 | 33 / 42 / 28 / 42 |
| Stopped, first start after an update | 1.6.0 | 10 | **1** | 46 / 52 / 23 / 52 |
| Stopped, first start after an update, background as 15 files | 1.6.0 before the last fix | 10 | **10** | 171 / 187 / 158 / 187 |

- **How often the browser stops a busy background in real use is unknown.** Left alone, Alibi's kept running.
- **The lab doesn't keep it running.** It only reads the browser's list of workers until after the disconnect. With the same lab, the version before 1.6.0 was stopped by the browser when left alone.
- All earlier results and every leak's timeline: [`test/results/vpn`](test/results/vpn).

**Why the sleeping background leaked.** A stopped background has to start before it hears of the change.
Then it didn't yet know that it guards the VPN, and took the slow path through its settings. In all 9
leaks the request left in that window, 11 to 69 ms before the rule was in.

**The fixes in 1.6.0.**
1. While Alibi guards a VPN, its background **stays running**, as it already did while blocking. Left
   alone for 3 minutes, it was running at all 20 disconnects.
2. If the browser stops it anyway, it keeps "guarding" in memory-only storage. It **guards again at its
   first line**, whatever woke it, and blocks on the first proxy change it hears of. An alarm starts it
   again within 30 s if no page is open.
3. **The background is one file.** Right after an update the browser has nothing compiled for it yet:
   as 15 files it took 155 to 209 ms to start, and a request got out in 10 of 10 disconnects. As one
   file it takes 17 to 35 ms.

4. An open page starts a stopped background **at once**, see above.

That leaves the start-up time itself, if the VPN drops in that very moment: about 10 to 35 ms, and 20 to 60 ms after an update.

**The gap that stays.** In an earlier leak with the background running (kept busy, round 8), the browser's
network stack switched at +20 ms after the click, the page's request went out without the proxy at +21 ms,
and Alibi heard of the change at +27 ms and set its rule 1 ms later. **The browser uses the new setting
before it tells any extension.** No extension can close that. Only a firewall below the browser can,
like the VPN app's (see the [threat model](THREAT_MODEL.md#alibi-next-to-your-vpn-not-instead-of-it)).

**Windscribe's own timing.** From the click to the proxy change took 6 to 374 ms. It was slower when
Windscribe's own background had been idle, because it had to start first. Alibi's timing doesn't depend on it.

**Alibi's own exit checks** go out without the proxy on purpose, 1.5 s and 6 s after a change: that's how
Alibi sees the drop. The network log shows 2 per disconnect, and they are told apart from the page's requests.

### Other situations

| Situation | Tried | Requests answered at home |
| --- | --- | --- |
| Connecting again | 80 times | 0. Pages got through again about 2.3 s after the click, once Alibi confirmed the VPN |
| Switching location every 2.5 s | 2 × 20 switches, 1,055 requests | 0 |
| Nine pages open | 2 × 5 disconnects, about 250 requests each | 0 |
| Browser closed with the VPN on and started again | 40 starts | 0. The first page waited 2.7 to 6.5 s, until the VPN was confirmed. Network log: none left without the proxy |
| Alibi reloaded while the VPN is off (an update) | 20 times | Requests got through in all 20, see [When Alibi itself restarts](#when-alibi-itself-restarts) |
| Alibi reloaded while connected | 10 times | 0. The proxy belongs to the VPN extension, so requests still went through the VPN |
| Browser closed with the VPN off and started again | 30 starts | 0. All 7,438 requests refused, none left without the proxy (network log) |
| A call from before the drop | 1 | Alibi closed it |
| A new call, VPN on or off | 2 | No addresses offered at all: with a VPN extension, WebRTC may only use the proxy |

- **A call forced through a TURN server on this computer, VPN off:** nothing reached it with Alibi blocking. A plain browser without extensions did reach it (10 UDP packets, 1 TCP connection), so the test can see that traffic.
- **With the VPN on, one TCP connection reached it.** The VPN extension sends local network addresses around its proxy by design.
- **The computer slept 92 s and woke, VPN connected (once):** 1,203 answers from going to sleep to 2 minutes after waking, 0 of them at home, and no request to the measured server without the proxy in the browser's network log. At least 3 requests failed right after waking and were not counted by the test. The VPN extension kept its proxy, so there was nothing to block. The browser's own clock check went out directly after waking: browser traffic, see below ([`sleep-wake.json`](test/results/vpn/sleep-wake.json)).
- **WebTransport with the VPN connected:** the browser refuses it, since it can't go through the proxy. No UDP left ([`webtransport-vpn-on.json`](test/results/vpn/webtransport-vpn-on.json)).
- Not tried: a TURN server on the internet, a long sleep, a VPN that reconnects on waking.

### An earlier, manual round

Before the lab above existed, the same extension was driven by hand on 17 and 18 December
([`test/results/vpn-windscribe-chromium.json`](test/results/vpn-windscribe-chromium.json)). Alibi's
background was kept running by the measuring program there, without anyone noticing at first. Blocking
first instead of after looking things up brought leaks from 7 of 28 to 2 of 32.

## What this doesn't show

- **Proof of zero.** The counts are small. With Alibi's background running and a page asking 10
  times a second, 3 of 200 disconnects leaked over all versions with the fix. With a page asking 100 times a second, 6 of 20. The gap that caused them can't be closed by an extension.
- **A VPN app.** Only a VPN extension was tested for real. With an app, the change happens in Windows
  and Alibi only learns of it from its next exit lookup or a network error. That is slower.
- **Other VPN extensions**, and **Google Chrome** itself. The real VPN ran in Chrome for Testing, Edge and Brave.
- **Packets on the network card, beyond one run.** One packet capture, during 30 disconnects, showed
  exactly the 2 leaks the network log found and nothing else from the browser to the test server
  ([`test/results/vpn/packet-capture.json`](test/results/vpn/packet-capture.json)). It only looked for
  that server, not for traffic to places nobody thought of.
- **IPv6: untested.** The test network has none. Alibi's check for a VPN that lets IPv6 past was only tried with a simulated exit.
- **Your system's DNS.** The lab sees the browser's lookups, not what Windows or a VPN app sends.
- **Traffic of the browser itself and of other extensions.** Alibi doesn't block it. A VPN extension needs it to connect. Seen in these tests: the browser's update check went out directly 1 s after the browser started, before the VPN extension had set its proxy, and its clock check went out directly right after waking from sleep.
- macOS and Linux.

For a guarantee, use your VPN app's kill switch or a firewall. They work below the browser.
