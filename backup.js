import { makeBackup, readBackup } from './lib/backup.js';

const $ = (id) => document.getElementById(id);
const say = (text, cls = 'ok') => {
  $('msg').textContent = text;
  $('msg').className = cls;
};
async function send(type, extra = {}) {
  const r = await chrome.runtime.sendMessage({ type, ...extra });
  if (!r || !r.ok) throw new Error((r && r.error) || 'No answer from Alibi');
  return r.result;
}

$('identity').addEventListener('change', (e) => { $('identity-note').hidden = !e.target.checked; });

$('export').addEventListener('click', async () => {
  const { settings } = await chrome.storage.local.get('settings');
  const data = makeBackup(settings, { includeIdentity: $('identity').checked, version: chrome.runtime.getManifest().version });
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `alibi-settings-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  say('Saved.');
});

$('file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const { settings: current } = await chrome.storage.local.get('settings');
    const { settings, skipped, identity } = readBackup(await file.text(), current);
    await send('restoreSettings', { settings });
    say(`Imported${identity ? ', including the identity' : ''}.${skipped.length ? ` Ignored: ${skipped.join(', ')}.` : ''} Reload open tabs to use it.`,
      skipped.length ? 'warn' : 'ok');
  } catch (err) {
    say(err.message, 'err');
  }
  e.target.value = '';
});

let armed = false;
$('reset').addEventListener('click', async () => {
  if (!armed) {
    armed = true;
    $('reset').textContent = 'Click again to reset';
    setTimeout(() => { armed = false; $('reset').textContent = 'Reset settings'; }, 4000);
    return;
  }
  armed = false;
  $('reset').textContent = 'Reset settings';
  try {
    await send('resetSettings');
    say('Settings reset. Reload open tabs to use them.');
  } catch (err) {
    say(err.message, 'err');
  }
});
