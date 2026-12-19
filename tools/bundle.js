/**
 * Alibi's background as one file: background.bundle.js, made from background.js and the lib/ modules
 * it imports. The manifest loads that file.
 *
 * Why: right after an update, the browser has nothing compiled for the new version yet. Loading the
 * background as 15 separate modules then took 155 to 218 ms before Alibi's first line ran, and a page
 * request got out at home in 10 of 10 disconnects that woke it. As one file: 21 to 31 ms.
 *
 * The sources stay as they are; this only puts them together, in import order. It refuses to guess:
 * any import or export it doesn't know, or one name in two modules, stops it.
 *
 *   node tools/bundle.js           write background.bundle.js
 *   node tools/bundle.js --check   exit 1 if the file on disk isn't what the sources give
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ENTRY = 'background.js';
export const OUT = 'background.bundle.js';

const IMPORT = /^import \{([^}]*)\} from '(\.{1,2}\/[^']+\.js)';$/;
const DECLARED = /^(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|class|var)\s+([A-Za-z_$][\w$]*)/gm;

/**
 * The source with comments, strings, regular expressions and the text of template strings blanked
 * out (the code inside ${...} stays), so that names are only found where they are code. A slash
 * starts a regular expression where a value is expected: after an operator, a bracket or "return".
 */
export function onlyCode(src) {
  let out = '';
  const stack = []; // open template strings, with the brace depth inside their current ${...}
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const top = stack.at(-1);
    if (top && top.depth === -1) { // inside template text
      if (c === '\\') { out += '  '; i += 2; continue; }
      if (c === '`') { stack.pop(); out += ' '; i++; continue; }
      if (c === '$' && src[i + 1] === '{') { top.depth = 0; out += '  '; i += 2; continue; }
      out += c === '\n' ? '\n' : ' '; i++; continue;
    }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); const stop = end < 0 ? src.length : end + 2; out += src.slice(i, stop).replace(/[^\n]/g, ' '); i = stop; continue; }
    if (c === "'" || c === '"') { let j = i + 1; while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1; out += ' '.repeat(j + 1 - i); i = j + 1; continue; }
    if (c === '`') { stack.push({ depth: -1 }); out += ' '; i++; continue; }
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
      out += ' '.repeat(j + 1 - i);
      i = j + 1;
      continue;
    }
    if (top && c === '{') top.depth++;
    if (top && c === '}') { if (top.depth === 0) { top.depth = -1; out += ' '; i++; continue; } top.depth--; }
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

if (process.argv[1] && relative(process.argv[1], fileURLToPath(import.meta.url)) === '') {
  const { code, files } = bundle();
  const path = join(ROOT, OUT);
  if (process.argv.includes('--check')) {
    const same = existsSync(path) && readFileSync(path, 'utf8') === code;
    console.log(same ? `${OUT} is up to date (${files.length} files)` : `${OUT} is out of date: run node tools/bundle.js`);
    process.exit(same ? 0 : 1);
  }
  writeFileSync(path, code);
  console.log(`${OUT}: ${files.length} files, ${code.length} bytes`);
}
