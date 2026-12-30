#!/usr/bin/env bash
# Static checks used by CI: manifest is valid JSON, everything it references exists,
# and every script parses (ES modules as modules, page scripts as classic scripts).
set -euo pipefail
cd "$(dirname "$0")/.."

node tools/check-manifest.js
node tools/bundle.js --check

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
checked=()
# ES modules (import/export): check as .mjs
for f in background.js background-*.bundle.js popup.js backup.js welcome.js lib/*.js tools/*.js test/unit/*.js test/e2e/*.spec.js test/e2e/fixtures.js playwright.config.js; do
  checked+=("$f")
  cp "$f" "$tmp/x.mjs"
  node --check "$tmp/x.mjs"
  echo "ok (module)  $f"
done
# Classic scripts injected into pages (.cjs = script semantics despite package.json "type": "module")
for f in inject.js bridge.js gap.js ready.js tie.js veil/*.js core/*.js test/*.js test/e2e/sw-fetch.js test/e2e/zone-worker.js test/e2e/address-worker.js tools/proxywatch/*.js; do
  checked+=("$f")
  cp "$f" "$tmp/x.cjs"
  node --check "$tmp/x.cjs"
  echo "ok (script)  $f"
done

# No script may be left out of the lists above.
left="$(comm -23 <(git ls-files --cached --others --exclude-standard "*.js" | sort) <(printf "%s\n" "${checked[@]}" | sort))"
if [ -n "$left" ]; then echo "not checked by tools/check.sh: $left"; exit 1; fi

# Unit tests for the pure modules in lib/
node --test "test/unit/*.test.js"
