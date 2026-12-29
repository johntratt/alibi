/**
 * Ask Alibi in a tab: 'state', 'diag', 'counters', 'pause' / 'resume' (the tracker counter),
 * 'drop' / 'dropped' (close live connections), 'move' (follow the VPN). One answer per frame, null
 * where no Alibi is running. Goes through bridge.js, which pages can't reach.
 */
function inFrame(question, data) { // runs in the page's isolated world: self-contained
  return Object.hasOwn(self, 'alibi') && typeof self.alibi.ask === 'function' ? self.alibi.ask(question, data === null ? undefined : data) : null;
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

export async function askFrames(tabId, question, data = null) {
  return (await inTab({ tabId, allFrames: true }, inFrame, [question, data])).map((f) => f.result ?? null);
}

/**
 * When the tab's page began. null: there is no page to ask (blocked, or not a website).
 * 0: there is one, but it's too busy to answer.
 */
export async function pageStart(tabId) {
  try {
    const [r] = await inTab({ tabId }, () => performance.timeOrigin);
    return r ? r.result : null;
  } catch (e) {
    return e.message === SILENT ? 0 : null;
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
export async function holdsText(tabId) {
  const look = () => {
    const NO_TEXT = ['hidden', 'checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'range', 'color'];
    const typed = (e) => {
      if (e.isContentEditable) return !!e.textContent.trim();
      if (!/^(?:input|textarea)$/.test(e.localName) || NO_TEXT.includes(e.type) || !e.value) return false;
      return e.value !== e.defaultValue || e.matches(':user-valid, :user-invalid, :focus');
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
    return !/error page/i.test(e.message); // the browser's own page holds nothing
  }
}

/** The same for the page itself, without its frames. */
export async function askPage(tabId, question) {
  const [r] = await inTab({ tabId }, inFrame, [question, null]);
  return r ? r.result ?? null : null;
}

/**
 * Is Alibi really running in every frame of this tab? Counted there, not assumed. `plain` is the
 * number of workers that had to start without it, `deaf` those that have it but can't be told anything,
 * `dead` those that didn't start, as far as Alibi can tell because of it.
 */
export async function tabProtection(tabId) {
  try {
    const frames = await askFrames(tabId, 'state');
    const covered = frames.filter((f) => f && f.ok).length;
    const plain = frames.reduce((n, f) => n + ((f && f.plain) || 0), 0);
    const deaf = frames.reduce((n, f) => n + ((f && f.deaf) || 0), 0);
    const dead = frames.reduce((n, f) => n + ((f && f.dead) || 0), 0);
    return { page: !!(frames[0] && frames[0].ok), frames: frames.length, covered, plain, deaf, dead };
  } catch {
    return null; // a page extensions can't look into
  }
}
