# Changelog

## 2.3.5

A clearer name and summary in the browser and the store. The protection itself is the same as in 2.3.4.

- **New name: "Alibi: Timezone Spoofer & Fingerprint Protection for VPN".** It says what Alibi does, so people looking for that can find it.
- **Name and summary in German, Spanish, Russian and Chinese too.** Alibi's own screens are still in English.
- **For developers: the tests no longer fill Alt-Tab on Windows.** Edge left an entry there for every tab a test opened.

## 2.3.4

Fixes from several more reviews of the disguise and of everyday use, nearly all with a test of their own.

- **A site or an ad could turn Alibi off inside a frame made only for that**, and read your real timezone, processor and graphics card there. 2.3.3 has this too.
  Such a frame now keeps made-up values, whatever it does to the browser's own functions. The price: frames cut off from their page, like many ads, start about 15 to 25 ms later each.
- **A site you had allowed your location could get the real one** through a frame cut off from the page, although Alibi was set to change or hide it. 2.3.3 has this too.
- **After a VPN drop, a WebSocket opened by a sandboxed frame's first script stayed open.** It is closed now like the others. 2.3.3 has this too.
- **After a VPN drop, a page that came from sending a form could keep its connection open**, on sites where Alibi is off. Such pages are now taken away like the others, and the form isn't sent again.
- **The check said "It works" on pages where Alibi wasn't running**, and *Check every site* could show a green tick there: a real device agrees with itself. Now there is no score, only the reason Alibi isn't running. And it tells you when frames or workers of the page run without Alibi.
- **Typed text could be lost.** *Reload in background* reloaded tabs without looking for typed text, and *Reload all* missed some editors. Such tabs are now left alone and marked **OLD**.
  Pictures pasted into an empty editor, emptied fields (not emptied editors), sliders and a payment's result inside a frame count too.
  The update itself did it too, to pages opened in the last three seconds before it. Typed text stays now, except in tabs the browser restores at its start with a new version of Alibi.
- **With the keyboard you could reach hidden buttons in the popup**, and one of them turned VPN blocking off.
- **While sites are blocked, the popup no longer offers to reload** an open page, which would have taken it away.
- **A site could find out which of your installed fonts Alibi hides**: by asking `document.fonts`, in the first page of a frame or a popup, or by reading its own worker's code, which had their names in it.
  These are closed. What a stylesheet can still find is in the [threat model](THREAT_MODEL.md).
- **Some sites didn't show their own font** if you have one of the same name installed: the text was in a plain font instead. That hit fonts in one file for all weights, and those used at another weight than their own. In return, one case is new: text that asks for a wider style than the font has is now in the next font.
- **A video call could keep the address of the VPN server before**, in the description a site reads, after your VPN changed servers.
- **A page opened while Alibi was being updated could see your real timezone and device**, in some setups for several seconds: the browser takes the page scripts away then.
  Such a page, also one that is reloaded, is now stopped before its first script, and opened again once they are back. What is left is the moment in which the browser runs neither version: up to about half a second in our tests, rarely longer on a busy computer. A page from that moment is opened again a few seconds later, unless it may hold typed text, like an open editor: then it stays, and the popup says it isn't protected.
  A form sent just then isn't sent again; its result may not be shown.
- **A frame inside a frame of the same site could see your real timezone and processor**, when its page never came or came late. 2.3.3 has this too.
- **A page with a frame that hadn't loaded yet, like a video further down, was called "partly protected"** and taken away when the VPN dropped, with the text typed there. It counts as covered now.
- **After a browser start, a tab with the answer to a form stayed blocked**, and loading it again could send the form once more. It opens without the form now.
  For this, Alibi remembers which pages were the answer to a form, as fingerprints and not as addresses: see PRIVACY.md.
- **A page with a frame in which no script may run** (`<iframe sandbox>`, common in mail) was called "partly protected", and was taken away with its typed text when the VPN dropped. Nothing in such a frame can read your device, so it counts as covered now.
- **A page still loading during an update** is loaded again if one of its files failed in that moment, unless you typed something there.
- **While sites are blocked, the popup's check could compare a page with your own country** instead of the last VPN's, and call the clock wrong.
- **After an update, Alibi could reload the page a form had led to**, and the browser then offered to send the form again. Now it opens that page without the form. That only happens to a page neither version covered, and to some opened in the last three seconds before the update.
  With *Reload all* or *Reload in background*, a VPN change after an update can still make the browser ask, or load a page again that holds the answer to a form in a frame.
- **A site's error reports could name Alibi.** They now name the site's own file and, in nearly every case, the right line. That goes for failed requests in workers too.
- **The made-up graphics card is closer to your real one in speed.** Before, a slow card could claim to be one almost three times faster, and a page can measure that. One laptop chip, AMD's Radeon 680M, still does: Alibi knows no closer relative of it for sure. You may get another card once with this version.
- **A page and its frames share a shared worker again.** Each frame had one of its own, so sites whose frames talk through one could fail.
  A frame with other security rules than its page still gets its own. Workers also start again in a frame with stricter rules than its page.
- **Another system chosen: sites get its details only when they ask**, as Chrome does it. Alibi sent them to every site.
  A site that asks in its very first answer gets them from the next page on. One that asks inside the page (`<meta>`) doesn't get them, nor does any while a private window is open that Alibi may run in.
- On a computer with many added fonts, text drawn on a canvas is faster, and so are frames nested many levels deep.
- Another system chosen: a microphone or camera in use has the made-up name too, not its real one.
- Location set to *Hidden*: the permission says so as well. `Intl` names a language the same way everywhere, also Norwegian, and a call's description stays the same object.
- A worker whose file is missing or refused, or has a mistake in it, causes the same events as without Alibi. When the server sends a web page instead of the file, the text and the file's name still differ.
- Some workers didn't start when the server gave their file the wrong type: shared ones from a page's first script, and those on sites with strict security rules.
- Live updates (`EventSource`) stayed dead after a VPN drop. The page now hears that they ended, so it can connect again.
- Workers in sandboxed frames got their first message two seconds late.
- A tab could crash when a page used a function of an empty frame to read a canvas, as some sites do that compare devices. The mistake is the browser's, but Alibi set it off.
- *No VPN*: loading a settings file no longer asks for your address.
- The popup says when a tab needs a reload after you turn Alibi or a shield on or off, also when you open it again later and in other tabs. After you reload from there, it no longer calls the page protected before it has looked. Switches can be seen in Windows contrast themes, controls have names for screen readers, and white text on blue is easier to read.
- *Video calls* says "VPN address only" instead of "No leaks".
- The setup page remembers *No VPN*, and says why a check can't run. Countries whose zones show the same time, like Germany, no longer ask for your city.

## 2.3.3

- **While sites are blocked, shared workers could still open a WebSocket**, past the VPN. The browser shows extensions no such connections, so Alibi now refuses them inside the worker. Service workers, on sites where you allow them, still can: see the [threat model](THREAT_MODEL.md).
- **Some websites where workers didn't start work again.** A page with strict security rules that started a worker right away got one that never ran.
- **Workers on sites that require Trusted Types** showed your real timezone and device. Most are covered now; for the rest, the popup says so.
- Worker files the server doesn't label as JavaScript run again.

## 2.3.2

Fixes from six more reviews. Nearly all have a test that fails on 2.3.1:

- **A long-open tab no longer fills up memory.** Frames a page had removed stayed in memory, about 0.9 MB each.
- **When the VPN drops and the browser refuses the blocking rule**, Alibi no longer reloads pages: they would have loaded without the VPN. It says so, and tries again after 30 seconds. Connections a page opens until then are closed as soon as the block is in; before, they stayed open.
- ***Allow for now* ends once the VPN is confirmed again**, also on the same server. Before, it stayed, and the next drop wasn't blocked until Alibi had looked up the connection.
- **Resetting the settings asks first** and names what you'd lose. Before, it opened blocked sites at once without a word.
- **Frames in a page a site makes itself (`blob:`)** had the same picture pattern on every site. They have the one of their site now.
- **The presets *Bank*, *Maps* and *Web app*** showed your real timezone and processor in workers. Workers stay covered there now. Sites that already have
  one of these presets get the new one. Service workers can't be covered; the presets say so.
- **A site you turn Alibi off for** is only off in its own pages. Before, it also saw your real device wherever another site had it inside its pages. What other sites put into *its* pages
  isn't changed any longer either: off goes by the site in the address bar.
- **WebGL pictures** could be read without the pattern with one extra argument, from a second framebuffer, or with a changed array. The first two came with 2.3.1. A read that doesn't fit the page's array, or while a buffer waits for it, no longer changes that array.
- A canvas read with a negative size has the same pattern as read the normal way.
- **With *Processor, RAM* turned off, the request headers say your real language and system**, like the page's scripts do. Before, the two contradicted each other. Dates and numbers are in that language too, also with the *Bank* preset.
- Pages with many frames of other sites are no longer slowed down.
- The popup no longer blames Alibi when a worker's own file is missing, and the site check no longer reports a wrong language header where a shield is off.
- **On a Mac**, the made-up chip always comes with a number of cores it was sold with. Where there is no such relative, like for an M2 or M3, the real chip and its cores stay visible.
- A made-up device with 12 threads or more has at least 8 GB, and so has every made-up Mac. Languages you type are written the way browsers do.
- **Location set to *Block*** answers wrong calls and refusals exactly like the browser.
- A page could get at the real ids behind its made-up camera, microphone and speaker ids.
- Errors in workers name the site's own file and line, also in `self.onerror`. Workers from a `data:` address keep `"use strict"`, and can start with `#!`.
- `ctx.font` is right after `restore()`. Wrong calls on dates give the browser's own errors. Screen sizes in `em` are counted right.
- `toLocaleString()` on dates is about as fast as without Alibi.
- Importing a settings file always says so when it ends the blocking, and refuses site names the browser can't use, or that are only part of a site (`www.` in front).
- The [threat model](THREAT_MODEL.md) names more of what Alibi can't hide, among it one line of code that shows an extension like this is there.

## 2.3.1

Security fixes. Reviews that attacked Alibi on purpose found ways past it. These are closed, each with a test that fails without the fix:

- **The real timezone** came out with odd options for `Intl.DateTimeFormat`, in sound worklets, in workers started from an empty frame or with an address
  that changes while it's read, and in a frame of the page's own HTML that a script right behind it looks into. The last one needed no trick.
  Also in dates written in an odd form, like `new Date('12345')`: a test now compares over 25,000 of them with the browser's own answer.
- **The real name of the graphics card** came out when a page asked for it with text instead of a number.
- **The real location**, on sites you allowed to have it, was in `JSON.stringify(position)`.
- ***Never share*** could be passed with the functions of another frame or of a popup, or by replacing a property of the browser's. Now every picture a page
  reads back is white, also one with only plain colours in it.
- **What the browser promises** (a sound, a call's addresses, a graphics card) could reach the page before Alibi had cleaned it.
- **The browser's real language**, with another one set, came out for an empty or unknown language, and in the name of the timezone.
- The pattern in pictures left out those with more than a million pixels. They have it now, in every eighth row.
- **A VPN app that drops was noticed late** when the browser had stopped Alibi's background before: at the next full check, after up to 5 minutes
  by default. Now the 15-second check goes on as soon as the background runs again.
- Location set to *Block* also covers the browser's new `<geolocation>` element. While Alibi doesn't know where the VPN is, sites get no location instead of the real one.
- Location set to *Block*, and the refusal of service workers, also hold for a page that uses the functions of an empty frame.
- WebRTC's filter also covers the old way to ask for an offer, and pages that replace its getters. *Relay only* can't be switched off by the page.
- **Windows a page opens empty** (also the small one that stays on top of the others) showed the real device once they began a new document.
- **Workers from a `data:` address** with a plain `%` in their code ran without Alibi. So did those from a `blob:` address with a `#` behind it, on sites
  with a common security policy.
- **The real memory size** went out in a request header to servers that ask for it.
- **Links in Alibi's own pages** opened while sites were blocked. They wait now, like every other page.
- **A page a site made itself and opened with a plain link** (`blob:`, like some invoices and reports) saw the real device at its start, and could read
  its pictures with *Never share*. No trick was needed.
- **Pages that waited while the VPN was away** loaded with your real timezone when it came back, together with the VPN's address. So did the first page after
  a browser start, if the VPN was off when the browser was closed. And a page that stayed open could see the timezone change to yours and back.
  Pages now keep the VPN's place while sites are blocked, and load only once everything fits the new exit. If the VPN is gone again by then, they keep
  waiting. A page that waits is no longer forgotten when the browser stops Alibi's background at that moment.
- **A page that was on its way when the VPN dropped** still opened and could make calls around the block. So could frames that began while sites were
  blocked. Now everything that begins then starts out blocked.
- **A tab opened before sites were set to be blocked without the VPN**, for example before you chose your VPN, kept its calls and WebSockets when the
  VPN dropped, and could start new calls. They are closed and refused there too.
- **A page opened while the VPN changed servers and changed back** could keep the timezone of the server in between, if another tab was slow to answer.
  When Alibi follows the VPN on and off, that could be your real timezone.
- **Blocking no longer waits** for other work Alibi has under way, for a tab that is too busy to answer, or for the answer about your second address (IPv6).
  When a VPN went on and off quickly, or on some networks, requests could leave from home for seconds after Alibi had noticed.
- **A page opened while Alibi was off** kept the real timezone after you turned it on, and nothing said so. It's marked *OLD* now, or loaded again if that is
  what you chose. The same goes for a page opened at home in auto mode, when the address stays the same.
- After *Allow for now*, Alibi notices within about a minute that the VPN is back. A page that was blocked right before the browser stopped Alibi's background is no longer forgotten.
- The first and the last date there is, and the timezone names of Morocco, Western Sahara and Troll, are written as the browser does it.
- **Dates on the day the clocks change** were up to a day off for places east of Greenwich: midnight of the change in Cairo or Beirut was read as the evening before.
  Old dates have the parts of a minute again that the browser gives them in `getTimezoneOffset()`.
- **Sound read with a `ScriptProcessor`** had no pattern, so its fingerprint was the same on every site.
- **Added fonts** could be found with `FontFace` when a script wrote `local()` in another way, for example in capitals.
- **Pictures saved from a canvas** with wide colours or 16 bits per colour lost them.
- Some made-up devices didn't exist: 12 or more threads with 4 GB of memory, and Macs with a number of cores their chip never had.
- **Payment checks, passkeys and the browser's sign-in window** contacted servers from a page that was still open while sites were blocked, with your
  real address. So did installing a web app and speech recognition. They are refused until the VPN is back. Pages can't have the browser send reports any more.
- **Reports about failed requests**, which the browser sends to a site by itself up to a minute later, left from your real address after a drop. No blocking
  rule sees them. Alibi now has the browser forget them when it starts blocking. That needs the *clear browsing data* permission from the start,
  no longer only for *New identity here*. Cookies, logins, history and saved files stay. What is left is in [THREAT_MODEL.md](THREAT_MODEL.md#browser-limitations).
- A shield turned off for one site no longer changes the headers of requests other sites make to it, and a link from a site
  Alibi is off on no longer sends the real ones along.
- The popup says so when a site opened an empty window that Alibi can't cover.
- **When the VPN drops**, more is closed: `WebSocketStream` connections, what a worker is still loading, also straight into a cache, and downloads in
  empty windows. When the browser stops Alibi's background in the middle of that, it's finished as soon as the background runs again. The same
  goes for bringing open tabs to a new exit, and for a check that was under way.
- The rough class of the processor (`navigator.cpuPerformance`) fits the made-up number of cores.
- Importing a settings file warns about every setting that would protect less. Some said nothing before, like *Relay only* turned into *Filter*, another system for your device, or your identity replaced.
  Alibi also compares what the settings do together, so a file can't show your real device with several that look harmless alone.
- An exit check whose answer never finishes is given up after its time limit. An IPv4 address written as IPv6 counts as that IPv4 address.

Also new:

- Relative addresses work everywhere in workers. Some ways of loading failed there and could break a site. Requests with `fetch` say again which
  script sent them, and workers on pages with *Trusted Types* can load approved scripts.
- Reading a WebGL picture no longer changes bytes next to it.
- The name of the timezone in a written date, like *Japan Standard Time*, is always the one the browser itself would use, also for old dates.
- **Fewer questions about your address without a VPN.** With *Block sites without VPN* off and no VPN on, Alibi asked for your address
  every 15 seconds, and the service that answers saw your real one. Now it's about once a minute. A VPN app that comes on is noticed that much later.
  With the VPN on, nothing changes.
- The answer to that question has to be an IP address, and nobody else can answer in place of the service (redirects are refused).
- The backup page says why a file with your identity in it is private.
- *Preferences → Safety* links to the list of what Alibi can't hide.

## 2.3.0

**Stricter with settings files, and honest about what a disguised picture is worth.**

### Security
- **A settings file can't quietly lower your protection any more.** Alibi checks every value in it and leaves out what
  can't be right. If the rest would weaken something, it lists that in plain words and changes nothing until you agree. Before, a
  file made to do harm could switch protections off behind the word *Imported*. Bad values an earlier version let in are
  put right at the next start.
- **New: *Never share*** (*Protection → Advanced → Pictures sites draw*). Sites get a white picture instead of what your
  computer drew, whichever way they ask. Image editors and some captchas stop working with it, so it is off unless you choose it.
- **The key behind each site's pattern has 64 bits instead of 32**, and a proper keyed hash. The old one could be found from a
  single picture in seconds.

### Fixed
- **Small pictures could come back undisguised.** The pattern was so thin that a short text drawn by a site stayed exactly as your
  computer drew it on about one site in 20. It is five times as dense now.
- The popup could go on showing an old status, such as *Starting*, when Alibi's status changed in the moment the popup opened.
- The Tracking tab said *Nothing to show* when a page was busy for more than 1.5 seconds. It asks again now.

### Corrected
- We said that canvas, sound and WebGL can't link you between sites. A script made to look past the pattern can. The
  [threat model](THREAT_MODEL.md#pictures-and-sound-what-the-pattern-is-worth) now says what the pattern stops and what it doesn't.

### Good to know
- Every site sees a new canvas pattern and new device IDs once after this update.

### Under the hood
- The page script is made from 23 small parts instead of one file of 2,300 lines, and is 15% smaller.
- What made-up devices are chosen from is data now, apart from the code.
- Node, the test browser and the lists Alibi ships are pinned to exact versions or hashes, and the build checks them.

## 2.2.0

**Use Alibi with or without your VPN, and a new look.**

### Browse without a VPN
- **One switch in the popup: *Block sites without VPN*.** On, as before: once Alibi has recognised your VPN, sites are blocked when it's gone. Off:
  you browse without a VPN too. Your fingerprint stays disguised, and sites see your own address.
- **Alibi still picks up the VPN.** When you connect it, clock and location follow and the popup turns green. A VPN extension is
  noticed at once, a VPN app while you browse usually within 20 seconds, at the latest at the next regular check.
- Green still means one thing: your VPN is on. Without one the popup is blue and says *Disguised, no VPN*.
- An address that goes around a VPN that's on is still a leak, and you are still warned.
- The setup page asks what you want when the VPN is off. The choice is also under *Preferences → Connection*. There, *Only protect when the
  VPN is on* is now called *Alibi off*. *Only warn* is now *Warn me when the VPN is off*, under *Safety*.

### Fixed
- A page that waited for the VPN could stay empty when the VPN was confirmed at the very moment the page was blocked, or when
  many tabs were waiting. It now always loads by itself.

### New look
- Same screens as before, with new graphics and the important choices as big buttons.
- Plain names instead of technical ones (*Graphics card*, *Video calls*), and the technical name in small print. Rare settings wait under *Advanced*.
- The open popup follows your VPN by itself, and no longer gets stuck on *Starting*.
- No more yellow box: what needs you is said at the top, the rest is one quiet line at the bottom. The reload button turns blue when there is something to reload for.

## 2.1.0

**Alibi now recognises your VPN by itself.** You don't have to save your home connection any more, and green
means one thing: Alibi sees that your VPN is on. The findings of a security audit of 2.0.0 are worked into this version.

### VPN guard
- **Green only for a recognised VPN.** Before, every connection that wasn't your home counted as the VPN, so
  a hotel's Wi-Fi could show green after the VPN had dropped. Now Alibi looks for a sign of the VPN itself: the
  address belongs to a company that rents out servers, or a VPN extension sends the browser through its server.
- **Nothing to set up.** Once Alibi has recognised your VPN, it blocks sites when that VPN is gone
  (you can change that under *Preferences → Safety → If the VPN drops*). Until then it blocks nothing.
- **A VPN Alibi doesn't know?** Press *This is my VPN* once. It remembers that server's network, on your device.
- Saving your home connection is optional now, a second check. Its exact address always counts as home, also
  when you recognise home by country.
- **A VPN app that drops is noticed in about 15 to 20 seconds.** Before, it could take minutes. The same goes for a VPN
  extension that lets the browser go around it when its server can't be reached. In that time sites can see your real
  address: turn on your VPN's kill switch too. The popup says this as well.
- Before Alibi lets sites through again, it asks a second service for your address, when that one can be reached.
- The popup warns when private windows aren't covered, because your browser doesn't let Alibi work in them.

### Sites that didn't work fully
- On some sites with strict security rules, background workers didn't start with Alibi on, so video or other
  parts of the page didn't work. They do now, with Alibi in them.

### Harder to see through
- Frames without an address of their own (sandboxed, `data:`, `srcdoc`, `blob:`) could show the real device to their very first
  script. They now start with a made-up one, and get this site's as soon as it's there. Functions such a script keeps
  for later are covered too.
- A page that asks for an error's call stack as objects found Alibi in it. Errors the browser throws itself now look
  the same as without Alibi.
- The tracker counter can't grow without end any more, however long the names are that a page makes up.
- Right after the browser starts, private windows could briefly have the identity of last time. Fixed.
- *New identity here* now clears what the site stored under its other addresses as well, as far as they have cookies.
  What it stored inside other sites stays.
- A settings file can't bring in a seed that is easy to guess.

### Popup
- A warning no longer cuts off the bottom of the popup, however long the text is, and moving through it with the Tab key
  can't slide it sideways.
- The green dots next to *Timezone* and *Location* only show while the VPN is recognised.

### For those who check
- The tables of countries and networks are part of the source now, with the SHA-256 of them and of what they were made from.
  Nothing is downloaded while a release is built.
- The release is the very file that was tested, with its SHA-256 and a proof of where it was built.
- The test handle in the background no longer ships.

## 2.0.0

**A major update, mostly about security. Please update.** It closes a way for pages to read the seed behind
your identity, blocks sooner when your VPN drops, and only says *Protected* when that's confirmed. You get a
new identity once. Alibi works next to your VPN: it isn't a VPN or a kill switch, and some requests can still
get out, see the known limits below.

### Security
- **A page written for it could read Alibi's identity seed** through one of its own frames, and with it
  work out your made-up fingerprint on other sites. Fixed. Everybody gets a new identity once with this
  update, so sites may ask you to sign in again or confirm it's you.
- Pages no longer get any list of other sites, or your real timezone.
- The extension and its page script now talk over a private object. Before, it was a secret name, and
  whoever learned it could have given Alibi orders.
- Alibi's storage is closed to everything that runs in a page.
- **While the VPN is down, more is blocked:** shared workers, calls, connections the browser opens ahead
  of time, and downloads that were already running.
- Now and then a page opened right after a change lost its connection to Alibi, and couldn't be told
  about a VPN drop. Fixed.
- **When a VPN extension disconnects, Alibi blocks sooner.** It sets the block before anything else, and
  stays running while it guards your VPN, so it doesn't have to start first. If the browser stops it
  anyway, an open page starts it again, usually at once, and an alarm does within 30 seconds if no page is open.
  The browser switches before any extension is told, so a request can still get out in that moment:
  tested with a real VPN extension, see the [network tests](NETWORK_TESTS.md#a-real-vpn-extension). Only the VPN app's firewall or
  kill switch closes it completely.
- **Updates wait while the VPN is down.** While the browser replaces an extension, none of its rules
  apply, for about 50 ms. Alibi now installs an update only once your VPN is confirmed, or at once if
  there's nothing to guard, and the new version starts blocked until it has confirmed the VPN itself.
  An update you start yourself in `chrome://extensions` doesn't wait.
- **Alibi's background starts faster right after an update**: in about 25 ms instead of about 200. It
  now loads as one file.
- An exit check that answered late could overwrite a newer one. If the VPN dropped while it was on its
  way, it could lift the block again. Late answers are now ignored, also when the network changes
  again during the check, and nothing that started before a change can lift the block set by it.
- **If the block for an update can't be set, the update isn't installed.** Alibi tries again after 1, 2,
  4 and 8 minutes, then leaves it to the next browser start, and the popup says so. The same goes for a
  browser that ignores the restart: before, that update was forgotten without a word. If the VPN drops at
  that moment, the update goes back to waiting.
- When the VPN drops, a page with a background worker Alibi can't reach, also one started by another worker, is loaded again, because that
  worker's open WebSocket would stay open otherwise. Text you typed there and didn't send is lost.
- A home connection saved without its country, or an exit whose country isn't known, is now compared by
  address. Before, your home connection could pass for a VPN then.
- A settings file with empty groups or an unusable identity can't break the settings any more.

### Changed
- **Without *Allow User Scripts*, Alibi does nothing and says "Not protected".** The old "Partly
  protected" mode started too late to be trusted.
- The popup asks the tab whether Alibi is really running there, and in how many of its frames.
- **No green *Protected* while your VPN isn't confirmed or can't be watched**, also when you chose not to
  block sites: the popup then says *VPN not confirmed* or *VPN not watched*, and the icon is amber.
- The popup also isn't green for a tab that doesn't answer (*Can't check this tab*) or a site Alibi is
  turned off for (*Off for this site*). The icon shows *err* when something failed, before *DROP* if it was the blocking.
- The site check says "Everything matches" only when there isn't even a warning.
- With your home connection saved and *Block sites* chosen, sites now also wait while the VPN **can't
  be confirmed**: when the browser starts, while the network changes, and when the check fails. They load by
  themselves once it's confirmed.
- Clearing a site's cookies (*New identity here*) asks for that permission when you use it, not at install.
- Which addresses belong to one site now comes from the Public Suffix List.

### Added
- Alibi notices a VPN that lets IPv6 past. Tested with a simulated exit only, not on a network with IPv6.
- Calls and live streams are closed when the VPN drops, not only WebSockets.
- **Partly protected here**: the popup says when a frame or background worker on the page runs without Alibi.
- A link that starts the browser can load before any extension runs. Alibi now finds such a page,
  reloads it and tells you.
- [Network tests](NETWORK_TESTS.md): what leaves the browser while sites are blocked, measured in Chrome for Testing, Edge and Brave.
- [Threat model](THREAT_MODEL.md): what Alibi protects against, what it can't, and how that's tested.

### Known limits
- If the browser stops Alibi in the same moment as a VPN extension disconnects, a request can get out at
  home: 19 of 70 tries. Alibi has to start before it can block. Not fixed.
- A request can also get out in the moment a VPN extension disconnects while Alibi is running, and for
  about 50 ms while the browser replaces Alibi.
- Not tested: networks with real IPv6, and Google Chrome itself with a real VPN (tests run in Google's
  Chrome for Testing, Edge and Brave).

## 1.5.0

### Added
- **Setup page**: opens after installing. Pick your VPN type, turn on *Allow User Scripts*, run the
  check. Open it again under Preferences → Safety.
- **Private windows** have an identity of their own, and a new one each time you close them all. Before,
  a site could recognize you there by the same canvas pattern and graphics card.
- The site check also compares canvas, graphics card and fonts in workers and shared workers, checks
  audio, looks for service workers, and looks for fonts you added.
- When the VPN drops, Alibi closes the WebSockets pages and their workers still have open, and names the servers.
- When the VPN exit changes, open tabs follow without a reload: clock, language, location and WebRTC
  address, in their workers too. New option for tabs that can't: *Reload all, also this one*.
- **Fonts you installed are hidden in page text too**, not only in canvas. This needs the new *fontSettings*
  permission, which only reads the list of your fonts and shows no warning.

### Changed
- Shared workers are covered and new service workers blocked by default, in every browser. They showed
  your real graphics card and processor next to the made-up ones. Service
  workers a site installed earlier are removed when you visit it. Offline mode and notifications of a web
  app need one: use *Broken?* on that site.
- The hidden sound test gives a different result on every site. Sound a page already knows stays exact.
- Tabs that need a reload after a VPN change show **OLD** on the icon instead of ↻, and the popup explains it.
- Turning off the tracker counter says what you lose.
- Before Chrome 138, Alibi asks for the switch that exists there (*Developer mode*).

### Fixed
- A page that loaded at the very moment Alibi refreshed its settings (after a VPN change, for example)
  could see your real device. Alibi now updates in place, without a gap.
- Workers didn't start on sites whose security rules only allow workers from the site's own files.
  Alibi now leaves those workers alone.

## 1.4.7

### Changed
- The *Tracking* tab now explains itself in plain words: what the site did, what it was told, and
  whether that was made up or real. The exact values are under *Technical details*.

### Fixed
- Canvas: a newer way of reading pixels (`rgba-float16`) returned your real canvas fingerprint in
  Chrome and other Chromium browsers. It now gets the same per-site pattern as the normal one.
- WebRTC: a site could still find your local network address in the connection statistics, the list
  of connection candidates and error messages. They're now filtered like the rest.

## 1.4.6

Alibi is now also in the [Chrome Web Store](https://chromewebstore.google.com/detail/djajecdhjkgdeldhpghabjelikchhdhp).
Google reviews every version, so new ones come to GitHub first.

### Changed
- The popup shows which version of Alibi you have, next to the logo.
- The *Tracking* tab no longer says "your GPU name": with the WebGL shield on, the site got the
  graphics card Alibi made up, not yours.
- Removed code that was no longer used.

### Fixed
- With *Geolocation* set to *Block*, a website could notice that Alibi was answering instead of the
  browser.

## 1.4.5

**Security fix, please update**, then press **New identity** once (Preferences → Identity).

### Fixed
- A website built to look for it could read Alibi's settings: your real timezone, the seed behind
  your identities, a code that is the same on every site, and the sites you made rules for. Each
  page now only gets values made for that one site, so there is nothing to link you by.
- Your real timezone could show through some ways of writing dates (`2024-1-15`), a page's
  "last modified" time, and some embedded frames and workers.
- Video calls: choosing a speaker works, and a site can reopen the camera you used last time.
- Sites could see your real graphics card until you opened the popup for the first time.
- Changing several settings at the same moment could lose one, or leave Alibi with an error and no
  protection.
- While paused, Alibi no longer checks your exit IP. Turned back on, the regular checks return.
- Turning Alibi off for a site with an IPv6 address no longer stops it everywhere.
- The *Check* tab wasn't highlighted, and the popup didn't say *Matches VPN* for timezones Chrome
  knows by an older name.

### Good to know
- Canvas patterns are new for every site after this update, once.
- Sandboxed and `data:` frames are covered a moment after they start, so a script that runs
  straight away in one can still see real values.

## 1.4.4

### Fixed
- For zones Chrome knows by an older name (Buenos Aires, Kolkata, Kyiv, Ho Chi Minh City and
  others), Temporal reported the new name while Intl reported the old one: a mismatch a real
  browser never has. Every API now reports the name the browser itself uses.
- The site check no longer reports an *Accept-Language header* mismatch when Chrome adds the base
  language to the header by itself (JavaScript says `en-US`, the header sends `en-US, en`).

## 1.4.3

### Fixed
- Switching servers or turning off a VPN browser extension was sometimes missed: it only worked
  while Alibi's background was awake. It's now picked up every time.

## 1.4.2

**New permission:** `proxy`, only to notice when a VPN extension switches servers. Alibi only
reads the setting and never changes it.

### Improved
- Switching servers in a VPN browser extension is picked up right away: Alibi watches the
  browser's proxy setting and re-checks the exit when it changes, instead of waiting for its timer.
- Opening the popup re-checks the exit if the last check is more than 20 seconds old, so it never
  shows an old country.

## 1.4.1

### Fixed
- On some websites, background workers weren't fully covered and could show your real timezone.
  They now get the same persona as the page.
- On some websites, the site check and the tracker counter couldn't read Alibi's results. When a
  worker isn't covered, the check now says why.
- *Run* in the site check now shows that it ran ("Checking…", then the time of the check).

## 1.4.0

**Highlights:** see what each site checks and what it got back, get a red
DROP badge (and blocked sites) if the VPN drops, fix broken sites with
one-click per-site rules, and hide installed fonts.

**New permissions:** `webRequest` (only to notice network errors, so the
VPN exit is re-checked quickly) and `browsingData` (only when you press
"New identity here" for a site). Nothing is sent anywhere.

### New
- **What this site sees**: a consistency check in the popup. It runs inside the current page, a
  fresh iframe and a worker and compares `Date` and `Intl` timezone, locale, `navigator.language(s)`,
  the `Accept-Language` header, WebRTC addresses and geolocation with the VPN exit. Each row is
  green, amber or red, with an overall score and a suggested fix. No network requests, no
  permission prompts.
- **Check every site I open** (off by default): runs the consistency check after each page load
  and shows the result on the toolbar icon for that tab (red count, amber !, green ✓). Hover it
  for the score and what to change.

- **Offline exit lookup** (default). Alibi only asks an IP echo (Cloudflare, or ipify) for the exit
  IP; the country comes from a bundled DB-IP Lite database and the timezone and location from the
  IANA tz database. For countries with several timezones, pick your exit city in Preferences, or
  choose *Device, online if unsure*. ipwho.is and ipapi.co are now opt-in, and existing installs
  are switched to the offline lookup.

- **New identity** schedule under Identity: only when you ask, each browser start, every hour,
  every day, or every page load (canvas, audio and device IDs; page, iframes and workers of one load
  still agree). Replaces the *New identity each start* switch, existing choice is kept.

- **Safety** tab: save your home connection once, then choose what happens when the exit is home.
  *Only protect when the VPN is on* keeps Alibi fully native at home. Otherwise a dropped VPN turns
  the badge red (DROP) and blocks all sites, pauses Alibi, or only warns, with an **Allow** button.
- Faster exit detection: network-change and proxy errors trigger a re-check within seconds (new
  `webRequest` permission, used only to observe errors). Tabs still running the old persona after
  the exit changes get a ↻ badge, or are reloaded in the background if you choose.

- **Tracker counter**: counts canvas read-backs, WebGL sweeps and GPU-name reads, offline audio
  rendering, font probing and mass navigator/screen reads per page, shows the number of techniques
  on the toolbar icon, and lists them with what Alibi returned under *What this site sees →
  Tracking*. A consistency problem from the automatic check takes priority on the icon.

- **Site broken?** helper under *What this site sees*: turns shields off for one site only, either
  one by one with **Try a fix** (most likely culprit first, reloading the tab) or by hand, with a
  reset. The main screen shows how many shields are off for the current site.

- **Site presets** in the Broken? tab: bank, maps, delivery, video calls, web app.
- **Back up, restore and reset** settings (Preferences → Safety): JSON export without the internal
  secret, identity optional; import validates every value; reset keeps the identity.

- **New identity for one site** (Tracking tab): new per-site patterns and that site's cookies,
  storage, caches and service workers cleared (new `browsingData` permission, used only then).

- **Manual country**: pick the exit country (and city) yourself; Alibi makes no network requests
  for the exit at all in this mode.

- **Fonts** shield: only a stock OS install's fonts (plus web fonts) can be found through canvas,
  `FontFace` `local()` and `queryLocalFonts()`. Off in Brave mode (Brave does this itself).
- **Locale coverage**: `Intl.DisplayNames` and Temporal's `toLocaleString` follow the persona
  locale; `Temporal.Instant#toLocaleString` no longer formats in the real timezone (a leak in
  Chromium 144+). The site check has a new *Temporal clock* row. Language matching now knows
  148 countries (was 60).

### Development
- Build tools are now plain Node with no dependencies (`tools/build.js`, `tools/make-icons.js`,
  `tools/release-notes.js`, `tools/check-manifest.js`); Python is no longer needed. The output is
  identical (same zip contents, pixel-identical icons).
- `test/creep-local.html` loaded `inject.js` from a hard-coded port (8766), so on the documented
  port 8765 it silently ran CreepJS without Alibi. It now uses the page's own server.
- End-to-end tests (`npm run e2e`): Playwright loads the unpacked extension into Chromium, turns on
  *Allow User Scripts*, and checks early-load leaks, lie tests, iframe/worker coherence, per-site
  off, the automatic check and the offline exit lookup. Runs in CI. `ALIBI_BROWSER=<path>` runs it
  in another Chromium build such as Brave.
- `npm run geoip` builds `data/geoip.bin` from that month's DB-IP Lite file. CI and every release
  build it fresh, so the binary isn't kept in git.
- Unit tests for the pure modules (`npm test`, Node 22+, no dependencies), run in CI.
- `node tools/serve.js` serves the test pages. New `test/audit.html` runs the consistency check
  against `inject.js`.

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
