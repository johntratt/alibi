# Security policy

Alibi's job is to keep websites from learning things about you. A **leak** is therefore a security
issue: any way a page can read a real value Alibi is supposed to hide, or tell that Alibi is
running.

[THREAT_MODEL.md](THREAT_MODEL.md) says what Alibi protects against, what it can't, and how that's tested.

## What somebody gets who breaks into a page's process

With a browser exploit, an attacker reads the memory of the process that runs the page. There they find:

- this site's made-up device, and **the identity seed**. The seed lets them calculate your made-up
  fingerprint on other sites. It has to be there: Alibi must start before the page, without waiting
- for other sites with their own rules: hashes, no names
- not: your real timezone, your settings, your home connection, or any way to change them

*New identity* (Preferences → Identity) replaces the seed. A page **without** such an exploit must not get
any of this. If one does, please report it.

## What to report privately

- A page can read your **real IP** (WebRTC or any other route) while Alibi is on
- A page can read your **real timezone, language or location** while matching the VPN is on
- A **reliable detection** of Alibi: a test that tells an Alibi user apart from a normal browser
  (for example a lie in a hooked function, a stack trace containing Alibi, or an impossible value)
- Anything that lets a page **run code in the extension's context** or read its storage

Ordinary bugs (popup glitches, a setting that doesn't save, a site that breaks) are fine as
[public issues](https://github.com/johntratt/alibi/issues/new/choose).

## How to report

Use **[Report a vulnerability](https://github.com/johntratt/alibi/security/advisories/new)** (GitHub
private vulnerability reporting). Only the maintainers see it.

Please include:

- Alibi version, browser and OS, and VPN setup
- The smallest page or snippet that shows the leak
- What you expected Alibi to return, and what it returned

Please **don't** include your own real IP address or other personal details. A reproduction on a
test page is enough.

## What to expect

- An answer within **7 days**
- A fix, or an explanation of why something can't be fixed in a browser extension (see the
  *Known residual vulnerabilities* in [THREAT_MODEL.md](THREAT_MODEL.md))
- Credit in the release notes if you'd like it

## Supported versions

Only the **latest release** gets fixes. Please update before reporting.
