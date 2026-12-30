/**
 * Alibi's background as one file: background-<version>.bundle.js, made from background.js and the lib/ modules
 * it imports. The manifest loads that file.
 *
 * Why: right after an update, the browser has nothing compiled for the new version yet. Loading the
 * background as 15 separate modules then took 155 to 218 ms before Alibi's first line ran, and a page
 * request got out at home in 10 of 10 disconnects that woke it. As one file: 21 to 31 ms.
 *
 * The version is in the name because the browser can keep its stored copy of a background: with the files
 * replaced while it was closed, it ran the old one next to the new content scripts. A new name has no old copy.
 *
 * The sources stay as they are; this only puts them together, in import order. It refuses to guess:
 * any import or export it doesn't know, or one name in two modules, stops it.
 *
 * It also makes inject.js, the core that runs in every page, from the parts in core/ (see there).
 *
 *   node tools/bundle.js           write both
 *   node tools/bundle.js --check   exit 1 if a file on disk isn't what the sources give
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ENTRY = 'background.js';
export const OUT = `background-${JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8')).version}.bundle.js`;

const IMPORT = /^import \{([^}]*)\} from '(\.{1,2}\/[^']+\.js)';$/;
const DECLARED = /^(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|class|var)\s+([A-Za-z_$][\w$]*)/gm;

/**
 * The source with comments, strings, regular expressions and the text of template strings blanked
 * out (the code inside ${...} stays), so that names are only found where they are code. A slash
 * starts a regular expression where a value is expected: after an operator, a bracket or "return".
 */
export function onlyCode(src) {
  return blank(src, false);
}
/** The source without its comments, and nothing else changed: what a page has to load. */
export function withoutComments(src) {
  return blank(src, true).split('\n').map((l) => l.trimEnd()).filter(Boolean).join('\n');
}
function blank(src, keepText) {
  const gone = (from, to) => (keepText ? src.slice(from, to) : ' '.repeat(to - from));
  let out = '';
  const stack = []; // open template strings, with the brace depth inside their current ${...}
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const top = stack.at(-1);
    if (top && top.depth === -1) { // inside template text
      if (c === '\\') { out += gone(i, i + 2); i += 2; continue; }
      if (c === '`') { stack.pop(); out += gone(i, i + 1); i++; continue; }
      if (c === '$' && src[i + 1] === '{') { top.depth = 0; out += gone(i, i + 2); i += 2; continue; }
      if (keepText && c === '\n') throw new Error('a text over several lines: taking comments out could change it');
      out += c === '\n' ? '\n' : gone(i, i + 1); i++; continue;
    }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); const stop = end < 0 ? src.length : end + 2; out += src.slice(i, stop).replace(/[^\n]/g, ' '); i = stop; continue; }
    if (c === "'" || c === '"') { let j = i + 1; while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1; out += gone(i, j + 1); i = j + 1; continue; }
    if (c === '`') { stack.push({ depth: -1 }); out += gone(i, i + 1); i++; continue; }
    if (c === '/' && /(^|[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof)\s*$/.test(out.slice(-12))) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
        j++;
      }
      out += gone(i, j + 1);
      i = j + 1;
      continue;
    }
    if (top && c === '{') top.depth++;
    if (top && c === '}') { if (top.depth === 0) { top.depth = -1; out += gone(i, i + 1); i++; continue; } top.depth--; }
    out += c; i++;
  }
  return out;
}

export function bundle(root = ROOT) {
  const order = [];
  const visiting = new Set();
  const visit = (file) => {
    if (order.includes(file)) return;
    if (visiting.has(file)) throw new Error(`modules import each other: ${file}`);
    visiting.add(file);
    const lines = readFileSync(join(root, file), 'utf8').split('\n');
    for (const l of lines) {
      if (!/^import\b/.test(l)) continue;
      const m = l.match(IMPORT);
      if (!m) throw new Error(`${file}: an import this bundler doesn't handle: ${l}`);
      if (/\bas\b/.test(m[1])) throw new Error(`${file}: renamed imports aren't handled: ${l}`);
      visit(normalize(join(dirname(file), m[2])).replace(/\\/g, '/'));
    }
    if (lines.some((l) => /^export\s+(default|\{|\*)/.test(l))) throw new Error(`${file}: only "export function/const/class" is handled`);
    visiting.delete(file);
    order.push(file);
  };
  visit(ENTRY);

  // In one file, modules share one scope. A name one module declares must not be one that another
  // module uses without importing it (a browser global there, such as "name" or "status").
  const imported = new Map(order.map((f) => [f, new Set(readFileSync(join(root, f), 'utf8').split('\n')
    .map((l) => l.match(IMPORT)).filter(Boolean).flatMap((m) => m[1].split(',').map((x) => x.trim()).filter(Boolean)))]));
  const code = (f) => onlyCode(readFileSync(join(root, f), 'utf8'));
  const declared = new Map(order.map((f) => [f, new Set([...code(f).matchAll(DECLARED)].map((m) => m[1]))]));
  for (const f of order) {
    const src = code(f);
    for (const [g, names] of declared) {
      if (g === f) continue;
      for (const name of names) {
        if (declared.get(f).has(name) || imported.get(f).has(name)) continue;
        // its own variable of that name, anywhere in it, is its own: fine (parameters are not seen, and stop it)
        if (new RegExp(`\\b(?:const|let|var|function\\*?|class)\\s+${name.replace(/\$/g, '\\$')}\\b`).test(src)) continue;
        if (new RegExp(`(?<![.\\w$'"\`])${name.replace(/\$/g, '\\$')}(?![\\w$'"\`:])`).test(src)) {
          throw new Error(`${f} uses "${name}" without importing it, and ${g} declares it: in one file that would be ${g}'s`);
        }
      }
    }
  }

  const owner = new Map();
  let out = `// Generated by tools/bundle.js from ${order.join(', ')}. Don't edit: edit those and run\n// node tools/bundle.js. One file, because it starts several times faster right after an update.\n`;
  for (const file of order) {
    const src = readFileSync(join(root, file), 'utf8');
    for (const [, name] of code(file).matchAll(DECLARED)) {
      if (owner.has(name) && owner.get(name) !== file) throw new Error(`"${name}" is declared in both ${owner.get(name)} and ${file}`);
      owner.set(name, file);
    }
    const body = src.split('\n').filter((l) => !/^import\b/.test(l)).join('\n').replace(/^export (?=(?:async\s+)?(?:function|const|let|class)\b)/gm, '');
    out += `\n// ---------------- ${file}\n${body.trimEnd()}\n`;
  }
  return { code: out, files: order };
}

/** The parts of the page core, in order: each may use what the ones before it declare when they start. */
export const CORE_OUT = 'inject.js';
export const CORE = ['builtins', 'hash', 'stack', 'tostring', 'navigator', 'pixels', 'canvas', 'webgl', 'blank', 'audio', 'rects', 'screen', 'clock', 'geolocation', 'webrtc', 'media',
  'fonts', 'frames', 'workers', 'requests', 'worklets', 'detector', 'core', 'api', 'boot'].map((f) => `core/${f}.js`);

/**
 * Every name a part of the core can ask a window for: `G.name`, and any name in quotes, for `G[name]` and hookMethod(G, 'name').
 * A page could put something of its own under one the browser doesn't have: see `coverNames` in core/api.js.
 */
export const namesAsked = (src) => [...withoutComments(src).matchAll(/\b(?:G|w|W)\??\.([A-Za-z_$][\w$]*)|'([A-Za-z_$][\w$]*)'/g)].map((m) => m[1] || m[2]);

/**
 * Every name a part of the core can ask any object for: `x.name`, every word in a text, and what stands between { and } without being code, for `const { name } = x`.
 * Too many rather than too few: a page's value under one of them could have a say in what Alibi does, see `harmless` in core/api.js.
 */
export const namesRead = (src) => {
  const code = withoutComments(src);
  return [
    ...[...code.matchAll(/\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]),
    ...[...code.matchAll(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g)].flatMap((m) => m[0].match(/[A-Za-z_$][\w$]*/g) || []),
    ...[...code.matchAll(/\{([^{}();]*)\}/g)].flatMap((m) => m[1].split(',').map((x) => /[A-Za-z_$][\w$]*/.exec(x)?.[0]).filter(Boolean)), // not what comes after a colon
  ];
};

/**
 * inject.js. It has to be one function: the core puts its own source in front of every worker of the
 * page. So the parts share one scope, and a name two of them declare stops this. Comments stay in
 * core/: every page and every frame loads this file.
 */
export function pageCore(root = ROOT, files = CORE) {
  const there = readdirSync(join(root, 'core')).filter((f) => f.endsWith('.js')).map((f) => `core/${f}`);
  const odd = [...there.filter((f) => !files.includes(f)), ...files.filter((f) => !there.includes(f))];
  if (odd.length) throw new Error(`core/ and the list in tools/bundle.js don't agree: ${odd.join(', ')}`);
  const owner = new Map();
  const asked = new Set();
  const read = new Set();
  const parts = files.map((f) => {
    const src = readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n');
    for (const n of namesAsked(src)) asked.add(n);
    for (const n of namesRead(src)) read.add(n);
    for (const [, name] of onlyCode(src).matchAll(DECLARED)) {
      if (owner.has(name)) throw new Error(`"${name}" is declared in both ${owner.get(name)} and ${f}`);
      owner.set(name, f);
    }
    return `// ${f}\n${withoutComments(src)}`;
  });
  return `// Alibi's page core. Generated by tools/bundle.js from the files in core/, where the comments are. Don't edit it here.
(function alibiBoot(BOOT_CFG) {
'use strict';
const ASKED = '${[...asked].sort().join(' ')}';
const READ = '${[...read].filter((n) => !asked.has(n)).sort().join(' ')}';
${parts.join('\n')}
boot();
})(typeof __ALIBI_CFG__ === 'undefined' ? null : __ALIBI_CFG__);
//# sourceURL=alibi-core.js
`;
}

if (process.argv[1] && relative(process.argv[1], fileURLToPath(import.meta.url)) === '') {
  let stale = false;
  const { code, files } = bundle();
  const old = readdirSync(ROOT).filter((f) => /^background[-.\d]*\.bundle\.js$/.test(f) && f !== OUT);
  if (old.length && process.argv.includes('--check')) {
    stale = true;
    console.log(`${old.join(', ')}: from another version. Run node tools/bundle.js`);
  } else for (const f of old) rmSync(join(ROOT, f));
  for (const [out, text, from] of [[OUT, code, files], [CORE_OUT, pageCore(), CORE]]) {
    const path = join(ROOT, out);
    if (process.argv.includes('--check')) {
      const same = existsSync(path) && readFileSync(path, 'utf8') === text;
      stale ||= !same;
      console.log(same ? `${out} is up to date (${from.length} files)` : `${out} is out of date: run node tools/bundle.js`);
    } else {
      writeFileSync(path, text);
      console.log(`${out}: ${from.length} files, ${text.length} bytes`);
    }
  }
  process.exit(stale ? 1 : 0);
}
