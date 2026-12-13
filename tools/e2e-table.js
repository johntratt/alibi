// Markdown table of the last end-to-end run (test-results/e2e.json), for CI summaries and the README.
import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync(new URL('../test-results/e2e.json', import.meta.url), 'utf8'));
const rows = [];
const walk = (suite) => {
  for (const s of suite.suites || []) walk(s);
  for (const spec of suite.specs || []) {
    const r = spec.tests[0] && spec.tests[0].results.at(-1);
    const status = !r ? 'not run' : r.status === 'passed' ? '✅ pass' : r.status === 'skipped' ? '⏭ skipped' : '❌ ' + r.status;
    rows.push(`| ${spec.title} | ${status} |`);
  }
};
for (const s of report.suites) walk(s);
console.log(['| Check | Result |', '|---|---|', ...rows].join('\n'));
