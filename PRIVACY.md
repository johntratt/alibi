# Privacy

Alibi exists to give websites *less* information about you, so here is exactly what the extension
itself does with your data.

**In short:** Alibi has no account, no analytics, no telemetry and no server of its own. The only
outside request it makes is asking for your exit IP, and only when you've told it you use a VPN. The
location is worked out on your device.

## Network requests

| When | Where | What is sent | What comes back |
|---|---|---|---|
| A VPN type is selected (*VPN app* or *VPN extension*): at browser start, every 1/5/15/60 minutes (your choice), and when you press re-check | [Cloudflare](https://www.cloudflare.com/cdn-cgi/trace) (`cdn-cgi/trace`) | A plain HTTPS request. The service sees the IP address the request comes from, which is your **VPN exit IP** when the VPN is working | Your IP and Cloudflare's guess of its country |
| Only if Cloudflare fails | [ipify](https://www.ipify.org) | Same as above | Your IP |
| Only if you choose *Online* under *Find exit location*, or *Device, online if unsure* and the country has several timezones | [ipwho.is](https://ipwho.is), then [ipapi.co](https://ipapi.co) if it fails | Same as above | IP, country, city, approximate coordinates, timezone, ISP name |

By default the country comes from a copy of the free DB-IP database that ships with Alibi, and the
timezone and approximate location from the IANA tz database, both on your device.

- Requests are sent **without cookies, credentials or a referrer** (`credentials: 'omit'`,
  `referrerPolicy: 'no-referrer'`).
- With **No VPN** selected, no lookups run automatically.
- If your VPN is not routing browser traffic, these services see your **real** IP. The popup shows
  the detected IP so you can compare it with your VPN client.
- These are third-party services with their own privacy policies. Alibi does not control what they
  log.

Alibi makes no other network requests. The popup's consistency check (*What this site sees*)
runs only when you open it, only in the current tab, and sends nothing anywhere.
 Its scripts in web pages only change what those pages can
read. They never send anything anywhere.

## What is stored, and where

Everything is kept in your browser's **local extension storage** (`chrome.storage.local`). It is not
synced to your Google/Brave account and never leaves your device:

- **Your settings**, including the random seed that generates your personas and the list of sites
  where Alibi is off.
- **Facts about your real browser** that the persona is built from: user agent, GPU name, screen
  size, CPU threads, memory, languages, timezone. This is needed to keep the persona in your
  hardware class.
- **The last detected VPN exit** (IP, location, timezone, ISP) and the current persona.
- **Settings backups** are files you save yourself; Alibi never uploads them.
- **Your home connection** if you save it under Safety (IP address and country), to tell when the
  VPN is off.

Removing the extension deletes all of it.

## Permissions and why they're needed

| Permission | Used for |
|---|---|
| `userScripts`, `scripting`, access to all sites | Running the persona script in web pages before page scripts do, and the "is Brave randomizing this site?" check in the popup |
| `declarativeNetRequestWithHostAccess` | Setting the `Accept-Language` header (and UA client hints for cross-OS personas) to match the persona |
| `privacy` | Setting the browser's WebRTC IP-handling policy so WebRTC can't leak your real IP |
| `storage` | Saving the data listed above locally |
| `alarms` | Re-checking the VPN exit on your chosen interval |
| `system.display` | Reading your real screen size (in the popup only) so screen values stay plausible |
| `browsingData` | Only when you press *New identity here*: clears that one site's cookies, storage and caches |
| `proxy` | Only to notice when a VPN extension switches servers (the proxy setting changes), so the VPN exit is re-checked right away. Alibi only reads the setting and never changes it |
| `fontSettings` | Only to read the list of fonts on your computer, so the extra ones can be hidden from sites. Alibi never changes font settings, and the list stays on your device |
| `webRequest` | Only to notice failed requests with network-change errors, so the VPN exit is re-checked quickly, and to read a page's security policy (Content-Security-Policy), because some pages forbid the way Alibi covers workers. Kept in memory while the tab is open. Alibi never changes requests through it |

## Contact

Questions or concerns: open an issue, or for anything sensitive use
[private security reporting](SECURITY.md).
