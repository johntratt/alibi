/**
 * Ask Alibi in a tab: 'state', 'diag', 'counters', 'pause' / 'resume' (the tracker counter),
 * 'drop' / 'dropped' (close live connections), 'move' (follow the VPN). One answer per frame, null
 * where no Alibi is running. Goes through bridge.js, which pages can't reach.
 */
function inFrame(question, data) { // runs in the page's isolated world: self-contained
  if (Object.hasOwn(self, 'alibi') && typeof self.alibi.ask === 'function') return self.alibi.ask(question, data === null ? undefined : data);
  // A frame whose page hasn't come yet, like a lazy one further down: the browser starts no script there. The page above covers it, and answers.
  try {
    const above = self.parent !== self && location.href === 'about:blank' && Object.hasOwn(self.parent, 'alibi') && self.parent.alibi;
    if (above && above.about('covers', self.frameElement)) return question === 'state' ? { ok: true, by: 'parent' } : question === 'move' ? true : null;
  } catch { /* another site above */ }
  return null;
}

// A frame that never finishes loading must not hold up the others, or closing connections: don't wait
// for it to load, and not forever for its answer.
const ANSWER_MS = 1500;
export const SILENT = 'this tab doesn\'t answer';
async function inTab(target, func, args = []) {
  let timer;
  return Promise.race([
    chrome.scripting.executeScript({ target, injectImmediately: true, world: 'ISOLATED', func, args }),
    new Promise((_, no) => { timer = setTimeout(() => no(new Error(SILENT)), ANSWER_MS); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Documents in which no script of a page can run (`<iframe sandbox>`): nothing there can see the real device. A script put into the page doesn't
 * run in them either. Only those with an origin of their own: into another one, a page of the same site can reach from outside.
 */
async function scriptless(tabId) {
  const target = { tabId, allFrames: true };
  const [page, own] = await Promise.all([
    Promise.race([
      chrome.scripting.executeScript({ target, injectImmediately: true, world: 'MAIN', func: () => true }),
      new Promise((_, no) => { setTimeout(() => no(new Error(SILENT)), ANSWER_MS); }),
    ]),
    inTab(target, () => self.origin === 'null'),
  ]);
  const alone = own.filter((f) => f.result === true).map((f) => f.documentId);
  return page.filter((f) => f.result !== true && alone.includes(f.documentId)).map((f) => f.documentId);
}
export async function askFrames(tabId, question, data = null) {
  return (await inTab({ tabId, allFrames: true }, inFrame, [question, data])).map((f) => f.result ?? null);
}

/**
 * When the tab's page began. null: there is no page to ask (blocked, or not a website).
 * 0: there is one, but it's too busy to answer.
 */
/** When the answer with this page came. On a slow server that can be long after it began. */
export async function pageCame(tabId, began) {
  return inTab({ tabId }, () => {
    const [n] = performance.getEntriesByType('navigation');
    return performance.timeOrigin + ((n && n.responseStart) || 0);
  }).then(([r]) => r.result, () => began);
}
export async function pageStart(tabId) {
  try {
    const [r] = await inTab({ tabId }, () => performance.timeOrigin);
    return r ? r.result : null;
  } catch (e) {
    return e.message === SILENT ? 0 : null;
  }
}

/**
 * Did the version before cover the page in this tab? Its scripts are cut off by the update and can't be asked. But what
 * the page is told about the device then differs from what the browser tells an extension's script.
 */
/** Did a request of this page fail? 'yes', 'no', or 'maybe': the browser doesn't tell a page about other sites' files. */
export async function lacksFiles(tabId) {
  const look = () => {
    let found = 'no';
    for (const e of performance.getEntriesByType('resource')) {
      if (!/^https?:/.test(e.name) || e.responseStatus) continue;
      if (new URL(e.name).origin === location.origin) return 'yes';
      found = 'maybe';
    }
    if (document.readyState === 'complete' && [...document.querySelectorAll('link[rel="stylesheet" i][href]')].some((l) => !l.sheet && !l.disabled)) return 'yes';
    return [...document.images].some((i) => i.currentSrc && i.complete && !i.naturalWidth) ? 'yes' : found;
  };
  return inTab({ tabId }, look).then(([r]) => r.result, () => 'no');
}
export async function coveredBefore(tabId) {
  const look = (world, func) => Promise.race([
    chrome.scripting.executeScript({ target: { tabId }, injectImmediately: true, world, func }).then(([r]) => r.result),
    new Promise((_, no) => { setTimeout(() => no(new Error(SILENT)), ANSWER_MS); }),
  ]);
  const differs = async (func) => {
    const [page, own] = await Promise.all([look('MAIN', func), look('ISOLATED', func)]);
    return typeof page === 'string' && typeof own === 'string' && page !== own;
  };
  const simple = () => JSON.stringify([new Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.hardwareConcurrency, navigator.deviceMemory, navigator.language, navigator.userAgent]);
  const drawn = () => {
    const c = document.createElement('canvas');
    c.width = 60;
    c.height = 20;
    const x = c.getContext('2d');
    x.fillStyle = '#c63';
    x.fillRect(3, 3, 40, 9);
    x.fillText('Alt 1', 5, 15);
    return c.toDataURL();
  };
  try {
    return await differs(simple) || await differs(drawn);
  } catch {
    return false;
  }
}

/** Does the tab show the browser's own error page? A page extensions may not look into doesn't count. */
export async function showsError(tabId) {
  try {
    await inTab({ tabId }, () => 1);
    return false;
  } catch (e) {
    return /error page/i.test(e.message);
  }
}

/**
 * May somebody have typed something here that a reload would lose? When the tab doesn't say, it counts as yes.
 * Frameworks keep `defaultValue` equal to what was typed, so the browser is asked too (:user-valid, :user-invalid).
 */
export async function holdsText(tabId, unsure = true) {
  const look = () => {
    const NO_TEXT = ['hidden', 'checkbox', 'radio', 'submit', 'button', 'reset', 'image'];
    const typed = (e) => {
      if (e.isContentEditable) return !!e.textContent.trim() || !!e.querySelector('img, video, audio, canvas, table');
      if (e.type === 'range' || e.type === 'color') { // the arrow keys don't count as "by the user", and without a value they have one
        const fresh = document.createElement('input');
        for (const a of ['type', 'min', 'max', 'step', 'value']) if (e.hasAttribute(a)) fresh.setAttribute(a, e.getAttribute(a));
        return e.value !== fresh.value;
      }
      if (e.editContext) return !!e.editContext.text.trim(); // an editor that draws its text itself
      if (e.localName === 'select' && (e.multiple || e.size > 1)) return [...e.options].some((o) => o.selected !== o.defaultSelected); // the browser doesn't say for a list
      if (e.localName === 'select' || ['checkbox', 'radio'].includes(e.type)) return e.matches(':user-valid, :user-invalid'); // picked by hand
      if (!/^(?:input|textarea)$/.test(e.localName) || NO_TEXT.includes(e.type)) return false;
      return e.value !== e.defaultValue || e.matches(':user-valid, :user-invalid') || !!e.value && e.matches(':focus'); // emptied counts too
    };
    const within = (root) => {
      if (root.designMode === 'on') return true;
      for (const e of root.querySelectorAll('*')) {
        if (typed(e)) return true;
        const shadow = e instanceof HTMLElement && chrome.dom.openOrClosedShadowRoot(e);
        if (shadow && within(shadow)) return true;
      }
      return false;
    };
    return within(document);
  };
  try {
    return (await inTab({ tabId, allFrames: true }, look)).some((f) => f.result !== false);
  } catch (e) {
    return unsure && !/error page/i.test(e.message); // the browser's own page holds nothing
  }
}

/** The same for the page itself, without its frames. */
export async function askPage(tabId, question, data = null) {
  const [r] = await inTab({ tabId }, inFrame, [question, data]);
  return r ? r.result ?? null : null;
}

/**
 * Is Alibi really running in every frame of this tab? Counted there, not assumed. `plain` is the
 * number of workers that had to start without it, `deaf` those that have it but can't be told anything,
 * `dead` those that didn't start, as far as Alibi can tell because of it.
 */
export async function tabProtection(tabId) {
  try {
    const answers = await inTab({ tabId, allFrames: true }, inFrame, ['state', null]);
    const frames = answers.map((f) => f.result ?? null);
    if (frames.some((f) => !f || !f.ok)) {
      const still = await scriptless(tabId).catch(() => []);
      answers.forEach((f, i) => { if (!frames[i] && still.includes(f.documentId)) frames[i] = { ok: true, by: 'nothing' }; });
    }
    const covered = frames.filter((f) => f && f.ok).length;
    const plain = frames.reduce((n, f) => n + ((f && f.plain) || 0), 0);
    const deaf = frames.reduce((n, f) => n + ((f && f.deaf) || 0), 0);
    const dead = frames.reduce((n, f) => n + ((f && f.dead) || 0), 0);
    return { page: !!(frames[0] && frames[0].ok), frames: frames.length, covered, plain, deaf, dead };
  } catch {
    return null; // a page extensions can't look into
  }
}
