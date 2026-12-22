// Taking Alibi out of the stacks of errors.
// Put in front of a worker's own code, this core has no name of its own there: it's the first
// OWN_LINES lines of that script.
const OWN_LINES = (BOOT_CFG && typeof BOOT_CFG !== 'function' && BOOT_CFG.ownLines) || 0;
const OWN_URL = OWN_LINES ? location.href : '';
const LINE_RE = /:(\d+):\d+\)?$/;
const isOurs = (line) => {
  if (strIndexOf(line, MARK) !== -1) return true;
  if (!OWN_LINES || strIndexOf(line, OWN_URL) === -1) return false;
  const m = reExec(LINE_RE, line);
  return !!m && +m[1] <= OWN_LINES;
};
// A page can have the browser hand it the stack as objects (Error.prepareStackTrace), where taking
// lines out of the text doesn't help. These read such an object, whatever the page does to them.
let siteUrl = null;
let siteLine = null;
try {
  const was = rGOPD(Error, 'prepareStackTrace');
  let sites = null;
  rDefine(Error, 'prepareStackTrace', { value: (_, l) => { sites = l; return ''; }, configurable: true, writable: true });
  void new Error('').stack;
  if (was) rDefine(Error, 'prepareStackTrace', was);
  else delete Error.prepareStackTrace;
  const proto = rGetProto(sites[0]);
  siteUrl = uncurry(proto.getScriptNameOrSourceURL);
  siteLine = uncurry(proto.getLineNumber);
} catch (_) { /* not V8's */ }
const captureStack = Error.captureStackTrace;
const isOurSite = (site) => isOurs(`${siteUrl(site)}:${siteLine(site)}:1`);

/**
 * Take Alibi out of an error's stack. `hook` is the function the page called.
 * An error the browser threw at once has Alibi's frames on top and the page's below: the browser
 * takes the stack again from the page's side, so it is as long and as lazily made as without Alibi.
 * One from page code that ran in between (an argument's toString) only loses Alibi's frames.
 */
function scrub(e, ErrorC, hook) {
  try {
    if (e === null || typeof e !== 'object') return e;
    const take = (onTop) => {
      if (!onTop || !hook || !ErrorC) return false;
      captureStack(e, hook);
      return true;
    };
    const was = siteUrl && ErrorC && rGOPD(ErrorC, 'prepareStackTrace');
    const own = was && (was.get ? rApply(was.get, ErrorC, []) : was.value);
    if (typeof own === 'function' && (was.configurable || was.writable)) {
      let onTop = false;
      const stand = (err, sites) => {
        const kept = [];
        let top = 0;
        for (let i = 0; i < sites.length; i++) if (!isOurSite(sites[i])) arrPush(kept, sites[i]); else if (!kept.length) top++;
        onTop = top > 0 && top + kept.length === sites.length;
        return onTop && hook ? '' : rApply(own, ErrorC, [err, kept]);
      };
      rDefine(ErrorC, 'prepareStackTrace', was.configurable ? { value: stand, configurable: true, writable: true, enumerable: was.enumerable } : { value: stand });
      try { void e.stack; } finally { rDefine(ErrorC, 'prepareStackTrace', was); }
      take(onTop);
      return e;
    }
    const s = e.stack;
    if (typeof s !== 'string') return e;
    const lines = strSplit(s, '\n');
    const kept = [];
    let frames = 0; // of the page, above the last one of Alibi's
    let onTop = false;
    for (let i = 0; i < lines.length; i++) {
      if (isOurs(lines[i])) onTop = frames === 0;
      else {
        if (strSlice(lines[i], 0, 7) === '    at ') frames++;
        arrPush(kept, lines[i]);
      }
    }
    if (kept.length < lines.length && !take(onTop)) e.stack = arrJoin(kept, '\n');
  } catch (_) { /* ignore */ }
  return e;
}
