/** What a WebGL context says the graphics card is. Alibi's own pages and background only: never made up. */
export function readGpu(webgl) {
  if (!webgl) return null;
  const ext = webgl.getExtension('WEBGL_debug_renderer_info');
  const vendor = webgl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : 0x9245);
  const renderer = webgl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : 0x9246);
  const lose = webgl.getExtension('WEBGL_lose_context');
  if (lose) lose.loseContext(); // a browser only keeps so many of them
  return renderer ? { vendor, renderer } : null;
}
