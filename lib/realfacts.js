/** The real graphics card and screen, read in Alibi's own pages (never spoofed). */
export function realGpu() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : 0x9245);
    const renderer = gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : 0x9246);
    return renderer ? { vendor, renderer } : null;
  } catch {
    return null;
  }
}

export async function realScreen() {
  // Read the monitor from the OS (chrome.system.display), not window.screen:
  // Brave's farbling can randomize window.screen even here.
  let outerWidth = 0;
  let outerHeight = 0;
  let win = null;
  try {
    win = await chrome.windows.getLastFocused();
    outerWidth = win.width || 0;
    outerHeight = win.height || 0;
  } catch { /* ignore */ }
  try {
    const displays = await chrome.system.display.getInfo();
    const cx = win ? win.left + win.width / 2 : 0;
    const cy = win ? win.top + win.height / 2 : 0;
    const d = displays.find((x) => cx >= x.bounds.left && cx < x.bounds.left + x.bounds.width &&
      cy >= x.bounds.top && cy < x.bounds.top + x.bounds.height) || displays.find((x) => x.isPrimary) || displays[0];
    if (d) {
      const mode = (d.modes || []).find((md) => md.isSelected);
      return {
        width: d.bounds.width,
        height: d.bounds.height,
        availWidth: d.workArea.width,
        availHeight: d.workArea.height,
        dpr: (mode && mode.deviceScaleFactor) || devicePixelRatio || 1,
        outerWidth,
        outerHeight,
      };
    }
  } catch { /* fall back */ }
  return { width: screen.width, height: screen.height, dpr: devicePixelRatio, outerWidth, outerHeight };
}

/** What the user has to switch on for user scripts: Chrome 138 gave each extension its own switch. */
export function userScriptsSwitch(ua = navigator.userAgent) {
  const version = Number((/Chrome\/(\d+)/.exec(ua) || [])[1]);
  return version && version < 138 ? '“Developer mode” (top right on the extensions page)' : '“Allow User Scripts”';
}
