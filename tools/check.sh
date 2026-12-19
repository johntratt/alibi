#!/usr/bin/env bash
# Static checks used by CI: manifest is valid JSON, everything it references exists,
# and every script parses (ES modules as modules, page scripts as classic scripts).
set -euo pipefail
cd "$(dirname "$0")/.."

node tools/check-manifest.js
node tools/bundle.js --check

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# ES modules (import/export): check as .mjs
for f in background.js background.bundle.js popup.js backup.js welcome.js lib/*.js tools/*.js; do
  cp "$f" "$tmp/$(basename "$f" .js).mjs"
  node --check "$tmp/$(basename "$f" .js).mjs"
  echo "ok (module)  $f"
done
# Classic scripts injected into pages (.cjs = script semantics despite package.json "type": "module")
for f in inject.js bridge.js tie.js test/tests.js; do
  cp "$f" "$tmp/$(basename "$f" .js).cjs"
  node --check "$tmp/$(basename "$f" .js).cjs"
  echo "ok (script)  $f"
done

# Unit tests for the pure modules in lib/
node --test "test/unit/*.test.js"
