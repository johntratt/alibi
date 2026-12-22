import { makeBackup } from './lib/backup.js';
import { send } from './lib/send.js';

const $ = (id) => document.getElementById(id);
const say = (text, cls = 'ok') => {
  $('msg').textContent = text;
  $('msg').className = cls;
};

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
    await restore(await file.text());
  } catch (err) {
    say(err.message, 'err');
  }
  e.target.value = '';
});

/** The background reads the file. Where it would protect less than now, it asks first and changes nothing. */
async function restore(text, accept) {
  $('weaker').hidden = true;
  const { skipped, identity, weaker, ask } = await send('restoreSettings', { text, accept });
  if (!ask) {
    say(`Imported${identity ? ', including the identity' : ''}.${skipped.length ? ` Ignored: ${skipped.join(', ')}.` : ''} Reload open tabs to use it.`,
      skipped.length ? 'warn' : 'ok');
    return;
  }
  say('Nothing is imported yet: this file lowers your protection.', 'warn');
  $('weaker-list').replaceChildren(...weaker.map((w) => Object.assign(document.createElement('li'), { textContent: w })));
  $('weaker').hidden = false;
  $('weaker-yes').onclick = () => restore(text, weaker).catch((err) => say(err.message, 'err'));
  $('weaker-no').onclick = () => {
    $('weaker').hidden = true;
    say('Not imported. Your settings are as they were.');
  };
}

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
