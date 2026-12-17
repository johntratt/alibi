/**
 * The README's "Latest results" table, from the last test run (test-results/e2e.json).
 *   node tools/results.js           print the table
 *   node tools/results.js --write   put it in the README
 *   node tools/results.js --check   fail when the README is about another version or other numbers
 * Numbers that need something CI doesn't have (the CreepJS website) keep their row in the README,
 * but --check refuses a row measured on another version.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const { version } = JSON.parse(read('manifest.json'));
const report = JSON.parse(read('test-results/e2e.json'));

const specs = [];
const walk = (suite) => { (suite.suites || []).forEach(walk); specs.push(...(suite.specs || [])); };
report.suites.forEach(walk);
const results = specs.map((s) => ({ title: s.title, ...s.tests[0], last: s.tests[0].results.at(-1) }));
const ran = results.filter((r) => r.last && r.last.status !== 'skipped');
const passed = ran.filter((r) => r.last.status === 'passed').length;
const note = (type) => {
  for (const r of results) for (const a of [...(r.annotations || []), ...((r.last && r.last.annotations) || [])]) if (a.type === type) return a.description;
  return null;
};
const unit = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'test/unit/*.test.js'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' }).stdout;
const count = (word) => Number((new RegExp(`^# ${word} (\\d+)`, 'm').exec(unit) || [])[1]);

const SYSTEMS = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
const START = '<!-- results -->';
const END = '<!-- /results -->';
const readme = read('README.md').replace(/\r\n/g, '\n');
const old = readme.slice(readme.indexOf(START), readme.indexOf(END));
const creep = note('creepjs') || (old.includes(`Alibi ${version} `) && (/\| CreepJS website[^|]*\| ([^|]+) \|/.exec(old) || [])[1]) || 'not measured on this version';
const table = `${START}
Alibi ${version} on ${SYSTEMS[process.platform]}:

| Test | Result |
|---|---|
| Unit tests (\`npm test\`) | ${count('pass')}/${count('tests')} pass |
| End-to-end tests in a real browser (\`npm run e2e\`) | ${passed}/${ran.length} pass |
| Lie and coherence harness (\`test/harness.html\`) | ${note('harness')} pass |
| Site check on its own test page (\`test/audit.html\`) | ${note('audit')} |
| CreepJS website, default settings | ${creep} |
`;

if (process.argv.includes('--write')) {
  if (!old) throw new Error('README.md has no results markers');
  writeFileSync(new URL('../README.md', import.meta.url), readme.replace(old, table));
  console.log(table);
} else if (process.argv.includes('--check')) {
  // Skipped tests and added fonts differ between computers, so compare what must be the same everywhere.
  const problems = [];
  if (!old.includes(`Alibi ${version} `)) problems.push(`the README's results are not about ${version}`);
  if (/measured on|not measured/.test(old)) problems.push('a result in the README is from another version');
  if (!old.includes(`| ${count('pass')}/${count('tests')} pass |`)) problems.push('the number of unit tests differs');
  if (!old.includes(`| ${note('harness')} pass |`)) problems.push('the harness result differs');
  if (passed !== ran.length) problems.push('not every test passed');
  if (problems.length) {
    console.error(`README "Latest results": ${problems.join('; ')}. Run: npm run verify`);
    process.exit(1);
  }
  console.log('README results match this version.');
} else console.log(table);
