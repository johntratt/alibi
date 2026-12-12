/**
 * Alibi — ISOLATED-world bridge (FALLBACK MODE ONLY).
 *
 * Used when chrome.userScripts is unavailable ("Allow User Scripts" toggle is off).
 * chrome.storage is asynchronous, so early inline page scripts may run before the
 * MAIN-world core receives its config. The popup shows this as "weak mode".
 */
(() => {
  const REQ = 'alibi-config-request-v1';
  const EVT = 'alibi-config-v1';
  let payload = null;

  const send = () => {
    if (!payload) return;
    // Strings cross the world boundary; objects would arrive as null.
    // The MAIN core ignores duplicates after the first config it accepts.
    document.dispatchEvent(new CustomEvent(EVT, { detail: payload }));
  };

  document.addEventListener(REQ, send);
  chrome.storage.local.get('injectCfg').then(({ injectCfg }) => {
    if (!injectCfg) return;
    payload = JSON.stringify(injectCfg);
    send();
  });
})();
