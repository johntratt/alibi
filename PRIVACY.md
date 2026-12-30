# Privacy

Alibi exists to give websites *less* information about you, so here is exactly what the extension
itself does with your data.

**In short:** Alibi has no account, no analytics, no telemetry and no server of its own. By itself it
only asks for your exit IP, and only when you've told it you use a VPN. The location is worked out on
your device. The setup page also opens one test page, when you press its check button.

## Network requests

| When | Where | What is sent | What comes back |
|---|---|---|---|
| A VPN type is selected (*VPN app* or *VPN extension*): at browser start, every 1/5/15/60 minutes (your choice), **every 15 seconds while Alibi guards a VPN that can drop without telling the browser** (VPN apps, and some extensions), with *Block sites without VPN* off every 15 seconds while the VPN is on and about once a minute while it isn't, but only while Alibi's background is awake, every 30 seconds while sites are blocked, when you press re-check, 1.5 and 6 seconds after a VPN extension changes the proxy, and soon after a network error | [Cloudflare](https://www.cloudflare.com/cdn-cgi/trace) (`cdn-cgi/trace`) | A plain HTTPS request. The service sees the IP address the request comes from, which is your **VPN exit IP** when the VPN is working | Your IP and Cloudflare's guess of its country |
| If Cloudflare fails, when sites are blocked and may be let through again (a second opinion), and when you press *This is my VPN* | [ipify](https://www.ipify.org) | Same as above | Your IP |
| Only if you choose *Online* under *Find VPN location*, or *Device, online if unsure* and the country has several timezones | [ipwho.is](https://ipwho.is), then [ipapi.co](https://ipapi.co) if it fails | Same as above | IP, country, city, approximate coordinates, timezone, ISP name |
| Alibi guards your VPN, or hasn't recognised one yet | Cloudflare again, at `1.1.1.1` or `2606:4700:4700::1111` | Same as above, forced to the other kind of address (IPv6 or IPv4) | That address, to notice a VPN that only carries one kind |
| You press *Run the check* on the setup page | `https://example.com`, opened in a tab of its own and closed again | What your browser sends any site you visit. Alibi adds nothing | The page, which Alibi then checks on your device |

By default the country comes from a copy of the free DB-IP database that ships with Alibi, and the
timezone and approximate location from the IANA tz database, both on your device. Whether the address belongs to a
network where VPN servers stand comes from a second table that ships with Alibi.

- The lookups are sent **without cookies, credentials or a referrer** (`credentials: 'omit'`,
  `referrerPolicy: 'no-referrer'`).
- With **No VPN** selected, no lookups run automatically.
- If your VPN is not routing browser traffic, these services see your **real** IP. While sites are blocked because the VPN is down, that is every 30 seconds. With *Block sites without VPN* off and no VPN, it is about once a minute while Alibi's background is awake. The popup shows
  the detected IP so you can compare it with your VPN client.
- These are third-party services with their own privacy policies. Alibi does not control what they
  log.

Alibi makes no other network requests. The popup's consistency check (*What this site sees*)
runs only when you open it, only in the current tab, and sends nothing anywhere. Its scripts in web pages only change what those pages can read.
They never send anything anywhere.

## What is stored, and where

Everything is kept in your browser's **local extension storage** (`chrome.storage.local`). It is not
synced to your Google/Brave account and never leaves your device:

- **Your settings**, including the random seed that generates your personas, the list of sites
  where Alibi is off, and the sites you changed shields or the identity for.
- **Facts about your real browser** that the persona is built from: user agent, GPU name, screen
  size, CPU threads, memory, languages, timezone. This is needed to keep the persona in your
  hardware class.
- **The last detected VPN exit** (IP, location, timezone, ISP) and the current persona.
- **Settings backups** are files you save yourself; Alibi never uploads them. When you load one, Alibi checks every
  value and asks first if the file would lower your protection.
- **A timeline of Alibi's last steps**: times and fixed labels such as "block rule in", never sites or
  addresses. In session storage, which lives in memory and is gone when the browser closes. It's there
  to measure how fast Alibi reacts when the VPN drops.
- **In memory only, gone when the browser closes:** the last automatic check of each site you opened, sites
  that loaded before Alibi when the browser started, and the identity of your private windows.
- **Your home connection** if you save it under Safety (IP addresses and country), to tell when the
  VPN is off.
- **The networks you confirmed** with *This is my VPN*, and **up to 6 networks your browser used without a VPN**: the first three numbers of the
  IPv4 address, or the first half of the IPv6 one. To know them again.
- **Which pages were the answer to a form**, the last 500: not their addresses, only a fingerprint of each (SHA-256 with a random start).
  The start is stored next to them, so somebody who can read your browser's files could check whether an address they guess is among them.
  With it, a browser start doesn't send a form again. None from private windows. When Alibi is installed or updated to 2.3.4, the tabs open then are
  counted in.

Removing the extension deletes all of it.

## Permissions and why they're needed

| Permission | Used for |
|---|---|
| `userScripts`, `scripting`, access to all sites | Running the persona script in web pages before page scripts do. Any site can read your device, so it has to run on all of them; and the "is Brave randomizing this site?" check in the popup |
| `declarativeNetRequestWithHostAccess` | Setting the `Accept-Language` header (and UA client hints for cross-OS personas) to match the persona, and blocking sites while your VPN is down or not confirmed |
| `privacy` | Setting the browser's WebRTC IP-handling policy, which is meant to keep WebRTC from going around the VPN. While Alibi guards your VPN, it also turns off the browser's preloading, which connects to sites ahead of time |
| `storage` | Saving the data listed above locally |
| `alarms` | Re-checking the VPN exit on your chosen interval, changing your identity on the schedule you picked, trying a waiting update again, and, while Alibi guards your VPN, starting its background again within 30 seconds if the browser stopped it. Open pages start it sooner: they hold an empty line to the background, over which no page data is sent |
| `system.display` | Reading your real screen size (in the popup and the setup page) so screen values stay plausible |
| `browsingData` | When Alibi starts blocking sites: has the browser forget where to send error reports for sites, because it would send them from your real address. Cookies, logins, history and caches stay. And when you press *New identity here*: clears that one site's cookies, storage and caches |
| `cookies` (optional) | Asked for only when you press *New identity here*: finds the site's other addresses, so their storage goes too. Alibi doesn't read what is in them |
| `proxy` | Only to notice when a VPN extension switches servers (the proxy setting changes), so the VPN exit is re-checked right away, and to see whether a VPN extension is at work. Alibi only reads the setting and never changes it. Chrome doesn't allow this one to be optional |
| `fontSettings` | Only to read the list of fonts on your computer, so the extra ones can be hidden from sites. Alibi never changes font settings, and the list stays on your device |
| `webRequest` | Only to notice failed requests with network-change errors, so the VPN exit is re-checked quickly, and to read a page's security policy (Content-Security-Policy), because some pages forbid the way Alibi covers workers. Kept in memory while the tab is open. Alibi never changes requests through it |

## Contact

Questions or concerns: open an issue, or for anything sensitive use
[private security reporting](SECURITY.md).
