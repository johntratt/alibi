# Threat model

What Alibi protects against, what it can't, and how that's tested. A score on a fingerprint
test page shows that Alibi's answers fit together. It says nothing about anonymity.

**Alibi doesn't make you anonymous, and it isn't a guarantee against leaks.** It runs inside the browser. For
a guarantee, use your VPN app's kill switch or a firewall, which work below it.

## Four separate goals

| Goal | What Alibi does | What it doesn't |
|---|---|---|
| **Fingerprint resistance** | Pages, their frames and their workers read one made-up, consistent device. What common tracking scripts compute from canvas, sound and WebGL differs per site | A script written against Alibi can notice it, or read some real values: [pictures](#pictures-and-sound-what-the-pattern-is-worth) are one of them |
| **IP leak prevention** | WebRTC only shows hidden addresses or the VPN's exit. A connection that bypasses the VPN over IPv6 or IPv4 is noticed | See which DNS server answers. Programs other than the browser |
| **VPN disconnect protection** | Blocks pages while the VPN is down or can't be confirmed | Act before it can know. With a VPN app that is about 15 to 20 seconds, see [below](#how-alibi-recognises-your-vpn-and-how-late) |
| **Anonymity** | Nothing | Your IP's reputation, TLS fingerprint, logins, writing and behaviour |

## Protected

While Alibi runs in the page, with *Allow User Scripts* on:

- Pages, their frames and their workers get a made-up device before their first script runs. Frames without an address of
  their own start with a stand-in, see *Known residual vulnerabilities*.
- A page can't read the identity seed, other sites' rules or your settings, and can't give Alibi orders.

While Alibi blocks, once it has recognised your VPN and with *Block sites* chosen:

- None of the tested ways to contact a server gets a connection out of a page, in Chromium, Edge or Brave: 22 in the network tests, and
  payment checks, passkeys, the browser's own sign-in window and installing web apps, which no blocking rule sees. That also holds for a page that was on
  its way when the VPN dropped, and for frames and tabs that begin while sites are blocked. Three exceptions: a network error report
  sent in the moment of the drop, WebSockets of service workers and of shared workers Alibi can't get into, and the browser's own services, see below.
  That includes workers, calls (STUN and TURN) and WebTransport. See [NETWORK_TESTS.md](NETWORK_TESTS.md).
- WebSockets (`WebSocketStream` too), calls, event streams and responses a page is still reading (`fetch`) from before the drop are closed. A page with a worker
  Alibi can't reach is loaded again, which ends that worker.
  That goes for a form on its way too: the server may have it already, and the tab shows the form again without a word. Look there before you send it once more.
  And if you go *Back* to the answer of a form while sites are blocked, the browser can ask afterwards whether to send the form again. Say no.
  The page gets nothing more from a download that was stopped. Its connection, from before the drop, can stay open for up to 5 more seconds: Chrome does that with any
  extension that watches requests, and an extension can't end it.

## Degraded: Alibi works, but not fully, and says so

| Situation | What you see |
|---|---|
| The tab was asked and no Alibi answered | *Not protected here*, with a reload button |
| Some frames or background workers run without Alibi, for example on sites whose security rules forbid `blob:` workers | *Partly protected here*, with how many |
| A page loaded before Alibi did, at browser start | Alibi reloads it and the popup names it for 10 minutes |
| The connection isn't home, and nothing says it's a VPN | *No VPN recognised*. Sites wait until the VPN is back or you press *This is my VPN* |
| The VPN can't be confirmed: browser start, network or proxy change, failed check | Sites wait. Alibi tries again every 30 seconds |
| A page without Alibi is open when the VPN drops | It can't be told to stop its calls, so Alibi reloads it, and it's blocked. Only once the block is really in: if the browser refuses the rule, the page stays as it is, the popup says so, and Alibi tries again after 30 seconds |

An unknown always counts as bad. Alibi never shows full protection because the page alone answered: it asks every frame.

## Unsupported: no protection

- *Allow User Scripts* is off. Nothing is changed in pages, and the popup says *Not protected*.
- Alibi has never recognised a VPN here and no home connection is saved: it blocks nothing, and isn't green.
- **Private windows, unless you allowed Alibi in them.** Browsers don't by default. They aren't blocked when the VPN drops, and nothing
  is disguised there. The popup says so while Alibi guards.
- Files the browser's download manager is already fetching. Alibi has no say over those.
- Sites where you turned Alibi off, with everything inside their pages, while they are in the address bar. Inside another site the same site is covered. In a
  sandboxed or `data:` frame on a turned-off site, and in a `blob:` page it opens in a new tab, the made-up values show for a moment before the real ones come back.
- The browser's own pages, and the extension store.
- **Service workers on sites with a preset that allows them** (*Bank*, *Maps*, *Delivery*, *Web app*): they see your real timezone and device.
- **WebSockets of those service workers, while sites are blocked.** The browser shows no extension the WebSockets of shared and service workers, so no
  blocking rule stops them. In shared workers Alibi refuses them itself. It can't get into a service worker: one that is still running can open a WebSocket past the VPN.
  The same goes for a shared worker Alibi can't get into (a strict security policy, or *Workers* turned off) for as long as the VPN is being checked: if it is gone, the page is loaded again, which ends that worker.
- You pressed *Allow*: lifts the block until the exit changes or the VPN is confirmed again. Alibi asks once a minute then: for so long a VPN app that comes on without a sign can stay
  unnoticed, and pages show the timezone of home.
- Other extensions and the browser's own traffic, such as suggestions for what you type in the address bar. They still get through while sites are blocked. A VPN
  extension needs that to connect again.
- Somebody watching the network, your VPN provider, and anybody with access to your computer or browser profile.

## Browser limitations

Measured, and not fixable by an extension:

- **Chromium and Edge load a page that comes with the browser start before any extension's rules apply.** A link
  clicked in another program does this nearly every time: 998 of 1,000 starts in Chromium, 1,000 of 1,000
  in Edge, 0 of 1,000 in Brave. That site sees your real IP address if the VPN isn't on yet, and possibly your real
  device. Alibi found all of them and took them away, half of them within about 0.12
  seconds in Chromium and 0.46 in Edge, the slowest after 3.
- **While the browser replaces Alibi** (an update), none of its rules apply. In Chromium, a server counting
  arrivals saw requests get through from about 10 to 55 ms after the reload began, in 20 of 20 reloads; in
  the earlier test with a page asking every 15 ms, 3 to 11 got out in every browser. None of Alibi's code
  runs then. Alibi installs store updates only while the VPN is confirmed; a reload you start yourself
  doesn't wait.
  A page that begins in the next moment, before the new version has its page scripts in place, is stopped before its first
  script and opened again (`gap.js`). Its server gets the address twice then: a link that works only once, like some for signing in, can be used up. Not one the browser loads in advance, and not one that is reloaded and may not store anything, like a page its own server cuts off with `sandbox`. Text typed into a tab
  the browser restores at that moment is lost. A page made to get around this can: it leaves a note in its storage and is reloaded just then. Frames aren't stopped: one that begins in that moment, up to about half a second in our tests, rarely longer on a busy computer, can see the real device.
- **Edge looks up the name** of a page before asking any rule. Your DNS server sees the name. No connection follows.
- **A network change takes a moment to be reported.** A request can leave in between.
- **Workers on sites with a strict security policy** can lose something. To reach a worker, Alibi starts it from an address of its own, and it then
  follows the page's policy instead of the one sent with its file. Where the page forbids WebAssembly, `eval` or other servers, so
  does its worker. A page can start a worker before Alibi knows the policy: then the worker's
  messages wait until it does, usually a few hundredths of a second, and if the browser refused the first one, a second takes its place. If a site breaks because of it, turn *Workers* off there under *Broken?*; its workers then see your real device.
  Where the page lists the names of its Trusted Types policies, classic workers from the site's files start without Alibi; the popup says so.
- **Workers aren't loaded the way the browser does it.** When a worker's file is forwarded to another address, `self.location` in the worker keeps the first one, and a file forwarded to
  *another site* runs, with the rights of the page. Without Alibi that is an error. Only a site that forwards to addresses a stranger can choose has a problem with that.
  The file isn't in the page's `performance` list, but in the worker's own.
  A server can also tell from the request that the file was loaded another way, and is asked twice for a file that fails as it starts.
  When a call that Alibi covers fails inside a worker, the page hears the right file, but always line 1. If the call is in a file the worker
  imported, it hears the worker's own file.
  In a page, the place is unknown (line 1) when a page keeps no call stacks or throws something that isn't an error.
  A worker made from a `Blob` that starts with `"use strict"` runs without it, and `error.stack` in a worker counts Alibi's lines as well.
- **What the browser asks for itself skips an extension's rules.** Payment checks, passkeys of another site, the browser's sign-in window and installing a web app carry your
  real language and the real system in their headers, also with others set. That matters only if you've set another language or system. While
  sites are blocked, Alibi refuses to start them; a sign-in window that was already open when the VPN dropped can still finish.
- **The browser's own services** (updates, push messages, reading aloud with a voice from the cloud, loading a language for translation) talk to
  the browser's maker, not to a site, and don't ask an extension. While sites are blocked, Alibi only stops speech recognition.
- **Network error reports** (`NEL`): a site can have the browser tell a server about failed requests, up to a minute later. The browser sends these
  past every rule, also while sites are blocked, and so from your real address. When Alibi starts blocking, it has the browser forget them, and whom to tell.
  Measured in Chromium and Edge: none came in the minute after that, and some did without it. Brave sent none either way. A report that goes out in the
  moment before Alibi notices the drop can't be stopped, and private windows weren't tested. Your VPN's kill switch covers those. Reports a page's own policy asks for (`Reporting-Endpoints`) are off.
- Some browser-level differences can't be hidden from a script, such as timing.

## Alibi next to your VPN, not instead of it

Alibi is a privacy extension for the browser. It works **alongside** VPN software and doesn't replace
any part of it. Blocking sites while the VPN is down is a second line. It can't be the only one:

- **A VPN extension changes the browser's proxy setting, and the browser uses the new setting before any
  extension hears of it.** Between the two, a request can leave without the VPN. Alibi can only make
  that moment short. Measured with a real VPN extension, see [the network tests](NETWORK_TESTS.md#a-real-vpn-extension).
- **A VPN app changes the network below the browser.** Alibi only learns of it from a network error, or
  when it asks for the address, every 15 seconds while it guards.
- Alibi sees nothing outside the browser, and nothing of other extensions.

**What closes the gap completely** works below the browser, so it's in place before anything leaves:

- **The VPN app's firewall or kill switch.** Windscribe's desktop app, for example, has a
  [firewall](https://windscribe.com/knowledge-base/articles/where-is-the-kill-switch-for-the-windscribe-desktop-app)
  that blocks everything outside the tunnel, also after a crash or restart, at the operating system level.
  Its browser extension has no such role.
- **A system firewall** that lets the browser out only through the VPN.

Alibi can't check either of them, and doesn't claim to. **Alibi doesn't guarantee that nothing leaks
when the VPN drops.**

## How Alibi recognises your VPN, and how late

Not being at home proves nothing: a hotel isn't home either. So an address only counts as the VPN, and only then is anything
green, with a sign of its own:

| Sign | What can be wrong with it |
|---|---|
| It belongs to a network that rents out servers (a table in `data/`, made by `tools/vpn-networks.js`) | Some company networks and web filters stand there too, and would pass for a VPN. The table is as old as your version |
| Another extension sets a proxy server elsewhere, and the address isn't the one this browser had without it | Any extension with a remote proxy counts, not only VPNs. A proxy on your own computer or network doesn't count |
| You pressed *This is my VPN*. Counts for that network: 256 addresses, or one IPv6 network | Pressed on the wrong connection, that one passes for your VPN. *Forget* under Safety takes it back |

Your saved home address never counts, whatever the sign. Both IPv4 and IPv6 need a sign.

**Who decides.** The address comes from Cloudflare. Before a block is lifted, ipify has to see a VPN as well; if ipify can't be reached,
Cloudflare's answer is enough. Both companies see the address the request comes from. With the VPN down that is your real
one: every 30 seconds, for as long as sites are blocked.

**How late:**

| What drops | Alibi knows | Until then |
|---|---|---|
| VPN extension that disconnects | At once, from the browser's proxy setting | A few ms, see the measurements below |
| VPN extension whose script says `; DIRECT`, when its server is gone | At the next question, 15 seconds apart | The browser goes around the VPN. With a page asking 5 times a second, 73 requests did in the test |
| VPN app | At the next question, or at once if a request fails with a network error | Sites see your real address. In the test, with a drop that gave no sign, 14.7 to 15.0 seconds |

If the address service is slow to answer, it takes longer. **Use your VPN's kill switch.**

**With *Block sites without VPN* off** nothing is blocked, not at browser start and not when the VPN drops: sites see your own address whenever the VPN
isn't on. That is what the switch is for. The disguise stays, but an address that stays the same links your visits whatever the device looks like.
Alibi doesn't keep its background running just for this, so a VPN app that comes or goes can stay unnoticed until the next regular check
(5 minutes, if you didn't change it). In that time the clock and location don't fit the address.

## If a page's process is compromised

An attacker with a browser exploit can read the memory of the process that runs the page. The page script has to start
without waiting for an answer, so **the identity seed is in there**, and the private windows' seed too
if Alibi is allowed in private windows. With it, they can calculate your made-up fingerprint on other sites.

They don't find names of other sites (only hashes, which can be used to test a guess), your real
timezone or your settings. Storage is closed to page processes, and the background only accepts two harmless questions
from them. *New identity* makes a stolen seed worthless.

## Pictures and sound: what the pattern is worth

Up to 2.2.0 this page said that canvas, sound and WebGL can't link you between sites. That was too much. It holds
for scripts that hash what they get, which is what the common ones do. It doesn't hold for one that knows Alibi.

**Disguise** (the default) puts a small pattern into a picture when a page reads it back, another one on each site:

- The pattern only changes the last bit of a colour. A script that ignores that bit gets the same result on every
  site, and it is your computer's own. A stronger pattern would be easier to notice and could be averaged away.
- Up to 2.2.0 a short text came back unchanged on about one site in 20. The pattern is five times as dense now, but a drawing
  of a few dozen pixels can still have none in it. Half-transparent pixels never have.
- These ways out carry no pattern at all: `VideoFrame`, `captureStream`, WebGPU, the buffers of WebGL2, and `readPixels` into anything but 8-bit RGBA. Nor does a canvas with only
  plain rectangles on it, also where they end between two pixels. Nor do pictures saved from a canvas with
  more than 67 million pixels. From a million on, only every eighth row has it.
- The pattern can get in the way of charts, maps and 3D viewers that find what you point at by its colour in a hidden picture. In our test about
  1 in 20 of such reads was off. Turn *Canvas* or *WebGL* off for a site where clicks land on the wrong thing.
- A script can notice the pattern in a flat area, by comparing it with the colour it drew there itself.
- The sound pattern has the same limit: it is tiny, and a script can round it away. Sound read in an `AudioWorklet` has none at all, nor has a page's own sound
  sent through a filter, an echo (`ConvolverNode`) or 3D sound (`PannerNode`). A script that hashes those gets the same result on every site.
- The pattern can't be used to find out another site's. It comes from a 64-bit key per site, made with SHA-256 from a
  secret that Alibi's script keeps out of a page's reach, and is applied with a keyed hash (HalfSipHash-2-4). Up to 2.2.0 the key had 32
  bits: we found it from one picture in 2 seconds. That gave a site its own pattern, not the secret or another site's key.

**Never share** (*Protection → Advanced → Pictures sites draw*) closes this, except for a page that
[looks into its own new frame](#known-residual-vulnerabilities) in time: every other read of a canvas gives a white picture, the
same on every site and every computer. What a site draws stays visible to you. A test reads one text back in over 20
ways, in pages, workers and sandboxed frames, and none gives anything of the real picture. What it costs:

- Image editors, some captchas and sites that make pictures for you to save stop working. Turn *Drawing* off for those
  sites; they then get the real picture.
- WebGPU looks as if the computer had none.
- Few people browse like this, so a site can notice it: even a plain coloured box comes back white.
- It covers pictures, not sound. How long drawing takes can still be measured, and workers Alibi can't get into still
  read the real picture.

## Known residual vulnerabilities

- **A page can look into its own new frame before the browser starts any extension.** There it finds the real
  timezone and the real built-in functions, and with those the real pictures and the real graphics card, also with *Never share*.
  A script has to be written for this on purpose. No extension can close it: the browser starts them after that moment.
  Watching the frame while it loads is one way. Others need no waiting: a script or a custom element that is put into the page in the same call as the
  frame runs before that call comes back to Alibi, and `select[0] = option` with a frame in the option can't be covered.
- **The browser asks a list it found for a `then` before anybody gets it**, and a page can put one on `Object.prototype`. A script made for that sees
  the sound before the pattern goes in, how many cameras and microphones there really are, the names of all installed fonts if you allowed the site to ask for them, and with another
  system chosen as your device, the real one.
- **One line of code shows that an extension like this is there.** A browser refuses `Object.setPrototypeOf(Date, Object.create(Date))`; with Alibi it goes
  through. The same with `Worker`, `WebSocket`, `RTCPeerConnection` and a few more. It gives away that Alibi runs, none of the real values. The ways to close it that we
  tried each open another such test.
- **Another line shows that it is Alibi.** The browser puts a function's own text into some of its errors, for example for `class A extends Node.prototype.appendChild {}`.
  For the functions Alibi covers, about 200 in a page, that is a piece of Alibi's code. Few people use Alibi, so a site that looks for this can tell its users from others. No real value is in it.
  Wrapping the browser's functions another way gives the right text, but opens the test above for all of them, which more scripts look at.
- **The browser writes some texts in its own language** and doesn't let an extension change them, such as the hint for an empty required field
  (`validationMessage`). They show it when you've set another language. The voices installed for reading aloud (`speechSynthesis`) give it away as well:
  hiding them would take reading aloud from sites. So does the keyboard layout (`navigator.keyboard`), and the letters you type.
- **A stylesheet finds every installed font by its exact name** (`@font-face` with `local()`), and on Windows page text finds it by the name with a weight or width added ("Family Light"). One, Arial Unicode MS, shows by its plain name too. Extensions can't change the first; hiding the
  second as well cost pages with many frames twice the time, and gained nothing while the first is open. Brave limits this itself.
- **A site's own font can stay unused** when one of its name is installed on your computer, the font has no wide version, and the text asks for one
  (`font-stretch` above 100%). The text is then in the page's next font.
- **A site that asks for system details inside a page** (`<meta http-equiv="Accept-CH">`) doesn't get them. The browser alone would send them with that page's pictures.
- **The made-up device is the same on every site** until you take a new identity: processor threads, memory and graphics card. None of it is real, but
  sites that compare notes can use it as one more sign. Canvas, WebGL and sound patterns differ per site.
- **Not changed, so still your own:** which video and sound formats play, the sound card's rate and delay, the screen's refresh rate, the system's colours, the
  battery of a laptop, the limit on JavaScript memory, and whether the browser has built-in AI. WebGPU's details are real too, and fit the made-up card.
- **The outline of text in an SVG picture** can be measured by letting other text flow around it (`shape-outside`), *Never share* or not. That takes a
  script made for it.
- **An empty window whose page let go of it** (`opener` set to nothing, then sent to an empty page again) isn't covered: nothing there tells Alibi
  whose it is. That takes a script made for it, which could also look early.
- **A worker's `XMLHttpRequest`** doesn't say which script sent it: the browser gives no way to. A site that checks this can refuse it.
- In that same moment it can take over the link to Alibi in **that one frame**, and lie about it to the popup. In the page
  around it, it can take the pattern off canvases and lie about which windows are covered. *Never share* and the identity seed aren't reachable that way.
- In rare cases the browser starts `bridge.js` late. Alibi waits for it until just before the page's first
  content. If it comes even later, the page still gets the made-up device, but in a private window it may be the one of your
  normal windows. Not seen in 160 tries in Chromium since the fix.
- **Sandboxed and `data:` frames, and tabs a site opens with a page of its own making (`blob:`), get this site's values a moment later.** The browser runs user scripts in few of them, so
  Alibi starts with stand-ins (8 threads, 8 GB, a common graphics card, UTC, canvas noise nobody can repeat) and puts the real made-up values in
  once its background has answered. Functions a script kept from the first moment are covered as well. A frame that locks one of the browser's own functions, a getter, or a
  name Alibi uses, so that Alibi can't put them in, keeps the stand-ins, and with them UTC. Adding a function under a name of its own, as helper scripts do, is fine. Not hidden in that moment: your
  operating system, browser and language. And a script made for it can see that the values change once. A page that writes down the time right at its
  start, like "printed on" in an invoice, shows it in UTC.
  A made-up screen size, and camera names while another system is chosen, have no stand-in, nor do your installed fonts: a script made for it can get the real ones there.
  There are no stand-ins for the device with *Navigator*, *Canvas* or *WebGL* turned off in the preferences, and in Brave's own mode Brave
  decides what the hardware looks like.
- **A page can notice that Alibi is there** when its own code runs in the middle of a call Alibi covers, for example in the
  `toString` of an argument: the call stack it asks for there is a little longer. Errors the browser throws itself, or a promise fails with, look as they do without Alibi, except when a call gets a `Symbol` it can't use, and when a script from another site fails in such a call: the page's `error` event then has the whole message and the script's address, where the browser only says "Script error." With wrong calls made for it, a page can find smaller differences: in what order arguments are read, or in how an error of a call (`createOffer`) keeps its `stack`. And a canvas nobody drew on gives a picture where the browser alone refuses one (`convertToBlob`).
- *New identity here* can't clear what a site stored inside other sites, or at an address of its own that has no cookie.
- A page can read the source of its own workers, and so this site's made-up values and that Alibi is there. It gets nothing real,
  except the name of a hidden font that looks like a style of a common one ("Arial Narrow").
- The browser saves the page script in its profile, with the private windows' seed in it. After a crash it stays
  there until the next start.
- Request headers are the same in all windows, so private windows share language and browser version.

## How it's tested

| Claim | Test |
|---|---|
| No connection leaves a page **once the block is in** (not: in the moment of the drop) | `test/e2e/egress.spec.js`, and from outside of the browser [`tools/netlab.js`](NETWORK_TESTS.md) |
| Browser start, restored tabs, updates | `tools/netlab.js`, 1,000 starts per browser |
| A hostile frame gets no secrets. A late `bridge.js` does no harm | `test/e2e/race.spec.js` |
| No answer to events, names or look-alike elements | `test/e2e/hostile.spec.js` |
| A content script can't read storage, change settings or ask for another site | `test/e2e/extension.spec.js` |
| Dropped, not recognised, unconfirmed, switched, IPv6, browser start | `test/e2e/vpn.spec.js`, `test/unit/connection.test.js`. The exit lookup is faked: this tests what Alibi does with an answer, not a real network |
| A VPN app that drops without a sign, and a proxy script that falls back to a direct connection | `test/e2e/vpn.spec.js`. The second with a real proxy that goes away. How long it takes is in the output |
| The first script of a frame, and functions it keeps | `test/e2e/hostile.spec.js` |
| Error stacks are the same as without Alibi, except for a date asked for in a language that doesn't exist: one name in it differs | `test/e2e/hostile.spec.js`, compared with the browser alone |
| The package itself works, and a newer version put in its place starts blocked | `test/e2e/package.spec.js` |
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

The numbers above are from 2.0.0. Since then the way Alibi reacts to a proxy change is the same; how it recognises a VPN is new.

**Not tested:** real VPN apps, other VPN extensions, Google Chrome itself with a real VPN, real IPv6 networks
(the test network has none), a long sleep or a VPN that
reconnects on waking (one sleep of 92 s was tested), a real Web Store update, DNS outside of the browser, timing differences of hooked functions, macOS and Linux.
