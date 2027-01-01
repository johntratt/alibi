/** Every file manifest.json points at must exist. Usage: node tools/check-manifest.js */
import { readFileSync, existsSync, readdirSync } from 'node:fs';

const m = JSON.parse(readFileSync('manifest.json', 'utf8'));
const refs = [m.background.service_worker, m.action.default_popup,
  ...Object.values(m.icons || {}), ...Object.values(m.action.default_icon || {})];
const missing = refs.filter((r) => !existsSync(r));
if (missing.length) {
  console.error(`manifest references missing files: ${missing.join(', ')}`);
  process.exit(1);
}
// the store's limits: 75 characters for the name, 132 for the summary
const words = (l) => JSON.parse(readFileSync(`_locales/${l}/messages.json`, 'utf8'));
for (const l of readdirSync('_locales')) {
  const { name, description } = words(l);
  if (!name?.message || !description?.message || name.message.length > 75 || description.message.length > 132) {
    console.error(`_locales/${l}: name or description missing or too long`);
    process.exit(1);
  }
}
console.log(`manifest ok: ${words(m.default_locale).name.message} ${m.version}`);
