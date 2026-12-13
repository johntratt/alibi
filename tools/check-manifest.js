/** Every file manifest.json points at must exist. Usage: node tools/check-manifest.js */
import { readFileSync, existsSync } from 'node:fs';

const m = JSON.parse(readFileSync('manifest.json', 'utf8'));
const refs = [m.background.service_worker, m.action.default_popup,
  ...Object.values(m.icons || {}), ...Object.values(m.action.default_icon || {})];
const missing = refs.filter((r) => !existsSync(r));
if (missing.length) {
  console.error(`manifest references missing files: ${missing.join(', ')}`);
  process.exit(1);
}
console.log(`manifest ok: ${m.name} ${m.version}`);
