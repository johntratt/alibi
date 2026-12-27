// Every way of writing a date must be read as a browser in the chosen zone reads it. What V8 thinks of
// as UTC and what as local time has many corners ("12345", "2024 (GMT"), and in each one missed the real
// zone comes out. So this doesn't list them: it compares thousands of strings with V8 itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const me = fileURLToPath(import.meta.url);
const DAYS = ['2024-01-15', '2024-1-15', '2024/01/15', '12345', '123456', '1234567', '2024', '-2024-01-15', '+2024-01-15', '02024-01-15', '+002024-01-15', '-002024', '+12345', '15 Jan 2024', 'Jan 15 2024',
  'Jan 15, 2024', 'Mon Jan 15 2024', '1/15/24', '2024-01', '202401', '20240115', '2024.01.15', 'Zone 2024-01-15', 'EST 1/15/2024', '(x) 2024-01-15', '(GMT 2024-01-15', '2024-07-15', '2024-03-10', ''];
const TIMES = ['', ' 12:00', 'T12:00', ' 12:00:30.5', ' 12:00 PM', 'T12:00:00.123', ' 12:', 'T24:00', 't12:00', ' 12.30', ' 02:30', 'T02:30:00'];
const ENDS = ['', 'Z', ' Z', ' GMT', ' GMT+2', ' UTC-0530', ' +0200', '+02:00', ' EST', ' PDT', ' (GMT)', ' ((x) GMT)', ' (GMT', ' (a(b)Z)', ' ()', ' z', ' ut', ' - 5', ' -5', ' am', ' MSK', ' T', ' CET', ' UTCx', ' GMTfoo',
  ' ESTx', ' (', ' )', ' (12:00 +0200)', ' 12:00 (+1:00 -5', ',', ' -', ' GMT (x)', '(Z)', ') GMT (', '\u00a0GMT', '\tZ', ' +'];
const strings = () => DAYS.flatMap((d) => TIMES.flatMap((t) => ENDS.flatMap((e) => ['', ' '].map((p) => p + d + t + e))));

// written out: an old date first (it once named all later ones), then every 25 days from 1890 to 2080
const written = () => [-1.9e12, 8.64e15, 8.64e15 - 5 * 36e5, -8.64e15, -8.64e15 + 5 * 36e5, ...Array.from({ length: 2780 }, (_, i) => Date.UTC(1890, 0, 3 + i * 25, 9, 30))].map((t) => `${new Date(t)} ${new Date(t).getTimezoneOffset()}`);
// every half hour on the wall, as text and with setters (bypass.spec.js: as numbers), for two days around each change of the clocks
const DAY = 864e5;
const changes = (zone) => {
  const local = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
  const offset = (t) => local.formatToParts(t).find((p) => p.type === 'timeZoneName').value;
  return Array.from({ length: 366 * 14 }, (_, i) => Date.UTC(2015, 0, 1) + i * DAY).filter((t) => offset(t) !== offset(t + DAY));
};
const around = (zone) => changes(zone).flatMap((t) => Array.from({ length: 144 }, (_, i) => {
  const w = new Date(t - DAY + i * 18e5);
  const text = w.toISOString().slice(0, 16);
  const [read, set] = [new Date(Date.parse(text)), new Date(w - 3 * DAY)];
  set.setFullYear(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate());
  set.setHours(w.getUTCHours(), w.getUTCMinutes());
  return `${text} ${+read} ${+set} ${read.getDate()} ${read.getHours()} ${set.getHours()}`;
}));
const answer = () => console.log(JSON.stringify(process.argv[4] === 'written' ? written() : process.argv[4] === 'around' ? around(process.argv[3]) : strings().map((s) => Date.parse(s))));

if (process.argv[2] === 'native') answer();
else if (process.argv[2] === 'ours') {
  const { readFileSync } = await import('node:fs');
  const text = (f) => readFileSync(new URL(`../../core/${f}.js`, import.meta.url), 'utf8');
  // only what the clock asks of the core: put a function in place of the browser's
  const K = `{ cfg: { timezone: ${JSON.stringify(process.argv[3])}, tzChecked: true }, G: globalThis, api: { can: {} }, onMove() {}, M: { timezone: true }, isWorker: true,
    hookMethod: (o, k, f) => { const orig = o[k]; o[k] = function (...a) { return f(this, a, orig); }; }, hookAccessor() {}, hookCtor() {} }`;
  new Function(`${text('builtins')}\n${text('clock')}\ncoverClock(${K});`)();
  answer();
} else {
  const run = (zone, ...args) => JSON.parse(execFileSync(process.execPath, [me, ...args], { env: { ...process.env, TZ: zone }, maxBuffer: 1e8 }));
  for (const [real, wanted] of [['America/Los_Angeles', 'Asia/Tokyo'], ['Asia/Tokyo', 'America/New_York']]) {
    test(`dates written in any way are read in ${wanted}, not in ${real}`, () => {
      const [want, got, without] = [run(wanted, 'native'), run(real, 'ours', wanted), run(real, 'native')];
      const all = strings();
      assert.ok(want.filter((t, i) => t !== without[i]).length > 2000, 'the zones make no difference here');
      const wrong = all.filter((s, i) => want[i] !== got[i]);
      assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} of ${all.length}`);
    });
  }
  for (const zone of ['Asia/Tokyo', 'America/New_York', 'Europe/Amsterdam', 'Europe/Istanbul', 'Europe/Moscow', 'Asia/Kolkata', 'America/Sao_Paulo', 'Australia/Sydney', 'Europe/Dublin', 'Africa/Casablanca', 'Africa/El_Aaiun', 'Antarctica/Troll']) {
    test(`dates are written as in ${zone}, with the names of today`, () => {
      const [want, got] = [run(zone, 'native', '-', 'written'), run('Pacific/Auckland', 'ours', zone, 'written')];
      const wrong = want.map((w, i) => [w, got[i]]).filter(([a, b]) => a !== b);
      assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} of ${want.length}`);
    });
  }
  for (const zone of ['Europe/Berlin', 'Africa/Cairo', 'Asia/Beirut', 'America/New_York', 'America/Santiago', 'Australia/Lord_Howe', 'Asia/Tehran', 'Europe/Dublin', 'Africa/Casablanca', 'Pacific/Apia']) {
    test(`times around each change of the clocks are read as in ${zone}`, () => {
      const [want, got] = [run(zone, 'native', zone, 'around'), run('Pacific/Auckland', 'ours', zone, 'around')];
      assert.ok(want.length > 100, 'no change of the clocks found');
      const wrong = want.map((w, i) => [w, got[i]]).filter(([a, b]) => a !== b);
      assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} of ${want.length}`);
    });
  }
}
