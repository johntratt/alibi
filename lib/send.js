/** Ask the background to do something, from one of Alibi's own pages. */
export async function send(type, extra = {}) {
  const r = await chrome.runtime.sendMessage({ type, ...extra });
  if (!r || !r.ok) throw new Error((r && r.error) || 'No answer from Alibi');
  return r.result;
}
