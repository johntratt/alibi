# Contributing to Alibi

Thanks for helping! The most useful thing right now is **testing on setups we haven't covered**
(see the [test matrix](ROADMAP.md#browser-test-matrix)). Code contributions are welcome too.

## Setup

No dependencies, and the repository *is* the extension. `npm run bundle` generates two files. Never edit
them by hand:

- `background-<version>.bundle.js`, the background as the browser loads it, from `background.js` and `lib/`. One
  file starts several times faster right after an update, while the VPN may be dropping.
- `inject.js`, the script that runs in every page, from the parts in `core/`. `core/core.js` calls them
  in order and hands each what it needs.

`npm run check` fails if one of them is out of date, and the end-to-end tests make them themselves.

What a made-up device can be (screens, graphics cards, languages) is plain data in `lib/devices-data.js`.
Lists other people make are generated too (`tools/update-psl.js`, `tools/update-geoip.js`), and their
SHA-256 is in `data/lists-meta.json`.

1. Clone the repo.
2. Open `chrome://extensions` (or `brave://extensions`), turn on **Developer mode**, click **Load
   unpacked** and pick the repo folder.
3. On Alibi's **Details** page, turn on **Allow User Scripts**.
4. After editing, run `npm run bundle` if you changed `background.js`, `lib/` or `core/`, then click **↻** on the
   extension card and reload the test page.

## Testing

Unit tests for the pure modules in `lib/` run in Node (22 or newer; CI uses the exact version in `.node-version`), with no dependencies:

```
npm test
```

`npm run check` runs them together with the syntax checks CI runs.

`npm run verify` runs everything (static checks, unit tests, end-to-end tests with the pages below) and
puts the numbers in the README. Add `CREEPJS=1 HEADED=1` to include the CreepJS website.

For the browser test pages by hand, start the local server from the repo folder:

```
node tools/serve.js 8765
```

| Page | What it checks |
|---|---|
| <http://localhost:8765/test/harness.html> | The lie-detector and coherence checks. Add `?tz=America/New_York` for a DST zone. **All must pass.** |
| <http://localhost:8765/test/audit.html> | The popup's consistency check run against `inject.js`. Must score 100 |
| <http://localhost:8765/test/shared.html> | A shared worker reports the same values as the page |
| <http://localhost:8765/test/sw.html> | Service-worker blocking looks native |
| <http://localhost:8765/test/creep-local.html?tz=Europe/Berlin> | Runs CreepJS against `inject.js`. Add `&brave=1`, `&timewarp=1` or `&off=audio,rects` to try other setups |
| <http://localhost:8765/test/popup-preview.html> | The popup with a fake extension API. Try `?engine=alibi`, `?farble=1`, `?mode=needsUserScripts`, `?off=1` |

The harness pages load `inject.js` directly, so the extension doesn't need to be installed for them.
For changes to the persona, VPN detection or popup, also test the installed extension on
[CreepJS](https://abrahamjuliot.github.io/creepjs/) and at least one site from the test matrix.

## The stealth rules

Alibi only works if pages can't tell it's there. Every change to `core/` must keep these
rules (the reasons are in [RESEARCH.md](RESEARCH.md)):

1. **Hooks look native.** Use `hookMethod`, `hookAccessor` or `hookCtor`: they handle `toString`,
   `length`, descriptors and missing `prototype`. Never assign a plain function or a Proxy to a
   prototype method.
2. **Call the original first.** It validates the receiver, so wrong `this` throws the real native
   error.
3. **Capture builtins up front.** Inside hooks, use the uncurried copies (`rApply`, `strSplit`,
   `mapGet`…), never page-reachable methods a site could have patched.
4. **No new globals,** and scrub stacks with `scrub()` when an error can pass through Alibi's code
   (including rejected promises).
5. **Coherent beats random.** A value must be one a real device produces, and must match what the
   same browser shows in workers, iframes and HTTP headers. If you can't make it consistent,
   leave it real.
6. **Noise must not be visible.** It has to survive read → repaint → read, 1px vs full reads and
   known-value checks. If a detector can see it, don't ship it on by default.

## Pull requests

- One topic per PR. Describe **what a detector would see before and after**.
- Run the harness (all checks pass) and mention which browsers you tested.
- Add a harness test for new behaviour when you can.
- Update `CHANGELOG.md` under an *Unreleased* heading.
- Keep the popup main screen fitting without scrolling (360×600, the most Chrome allows).

## Releasing (maintainers)

1. Bump `version` in `manifest.json`, move the *Unreleased* changelog entries under the new version, and
   run `CREEPJS=1 HEADED=1 npm run verify`. The release workflow refuses numbers from another version.
2. If anything about blocking changed, run `npm run netlab` in Chromium, Edge and Brave, then
   `npm run netreport`. It fails when a browser behaves differently from [NETWORK_TESTS.md](NETWORK_TESTS.md).
3. Run `node tools/build.js`, then `node tools/installtest.js <browser.exe>` in Chromium, Edge and Brave. It installs
   the zip itself in an empty profile, and upgrades the last release to it.
4. Commit, then tag and push: `git tag v1.4.0 && git push origin main v1.4.0`.
5. The **Release** workflow checks the code, builds `alibi-<version>.zip` and publishes a GitHub
   release with the changelog section as notes.

To build the zip locally instead: `node tools/build.js`.
