#!/usr/bin/env bash
# Static checks used by CI: manifest is valid JSON, everything it references exists,
# and every script parses (ES modules as modules, page scripts as classic scripts).
set -euo pipefail
cd "$(dirname "$0")/.."

python3 - <<'PY'
import json, pathlib, sys
m = json.loads(pathlib.Path('manifest.json').read_text(encoding='utf-8'))
refs = [m['background']['service_worker'], m['action']['default_popup']]
refs += list(m.get('icons', {}).values()) + list(m['action'].get('default_icon', {}).values())
missing = [r for r in refs if not pathlib.Path(r).exists()]
if missing:
    sys.exit(f'manifest references missing files: {missing}')
print(f"manifest ok: {m['name']} {m['version']}")
PY

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# ES modules (import/export): check as .mjs
for f in background.js popup.js lib/*.js; do
  cp "$f" "$tmp/$(basename "$f" .js).mjs"
  node --check "$tmp/$(basename "$f" .js).mjs"
  echo "ok (module)  $f"
done
# Classic scripts injected into pages
for f in inject.js bridge.js test/tests.js; do
  node --check "$f"
  echo "ok (script)  $f"
done
