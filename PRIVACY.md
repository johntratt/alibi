# Privacy

Alibi exists to give websites *less* information about you, so here is exactly what the extension
itself does with your data.

**In short:** Alibi has no account, no analytics, no telemetry and no server of its own. The only
outside requests it makes are geo-IP lookups to find your VPN exit, and only when you've told it you
use a VPN.

## Network requests

| When | Where | What is sent | What comes back |
|---|---|---|---|
| A VPN type is selected (*VPN app* or *VPN extension*): at browser start, every 1/5/15/60 minutes (your choice), and when you press re-check | [ipwho.is](https://ipwho.is) | A plain HTTPS request. The service sees the IP address the request comes from, which is your **VPN exit IP** when the VPN is working | IP, country, city, approximate coordinates, timezone, ISP name |
| Only if ipwho.is fails | [ipapi.co](https://ipapi.co) | Same as above | Same as above |

- Requests are sent **without cookies, credentials or a referrer** (`credentials: 'omit'`,
  `referrerPolicy: 'no-referrer'`).
- With **No VPN** selected, no lookups run automatically.
- If your VPN is not routing browser traffic, these services see your **real** IP. The popup shows
  the detected IP so you can compare it with your VPN client.
- These are third-party services with their own privacy policies. Alibi does not control what they
  log.

Alibi makes no other network requests. Its scripts in web pages only change what those pages can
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

## Contact

Questions or concerns: open an issue, or for anything sensitive use
[private security reporting](SECURITY.md).
