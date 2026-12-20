// First-run setup: VPN type, "Allow User Scripts", then one real check.
import { checkTab } from './lib/sitecheck.js';
import { auditVerdict } from './lib/audit.js';
import { realGpu, realScreen, userScriptsSwitch } from './lib/realfacts.js';

const $ = (id) => document.getElementById(id);
const CHECK_URL = 'https://example.com/';

async function send(type, extra = {}) {
  const r = await chrome.runtime.sendMessage({ type, ...extra });
  if (!r || !r.ok) throw new Error(r ? r.error : 'no response');
  return r.result;
}

function say(id, text, tone = '') {
  $(id).textContent = text;
  $(id).className = `status ${tone}`;
}
const mark = (id, done) => { $(id).className = done ? 'done' : 'todo'; };

let state = null;
let picked = false; // the VPN question was answered (now, or at an earlier visit)

function render() {
  const { settings, geo, userScriptsAvailable } = state;
  const type = settings.vpn.type;
  picked = picked || type !== 'none';
  for (const b of $('vpn').children) b.classList.toggle('on', picked && b.dataset.v === type);
  mark('step-vpn', picked);
  if (!picked) say('vpn-status', '');
  else if (type === 'none') say('vpn-status', 'Your clock and location stay as they are.', 'ok');
  else if (geo && geo.countryCode && !geo.stale) {
    const country = new Intl.DisplayNames(['en'], { type: 'region' }).of(geo.countryCode);
    const conn = (state.status && state.status.connection) || {};
    const where = `Sites see you in ${[geo.city, country].filter(Boolean).join(', ')}.`;
    // green only for a VPN Alibi recognised
    if (conn.state === 'vpn') say('vpn-status', `VPN recognised. ${where}`, 'ok');
    else if (conn.state === 'novpn') say('vpn-status', `No VPN right now. ${where} Alibi matches your VPN once it’s on.`);
    else if (conn.leak) say('vpn-status', `${where} But your VPN doesn’t carry ${conn.leak === 'ipv6' ? 'IPv6' : 'IPv4'}: turn on leak protection in it.`, 'err');
    else say('vpn-status', `${where} Alibi doesn’t recognise this as a VPN. Connect yours, Alibi notices by itself. If it’s on already, open Alibi’s popup and press “This is my VPN”.`);
  } else say('vpn-status', 'Looking for your VPN…');

  $('off-box').hidden = !picked || type === 'none';
  const drop = settings.connection.auto ? '' : settings.connection.onDrop;
  for (const b of $('off').children) b.classList.toggle('on', b.dataset.v === drop);
  say('off-status', drop === 'browse' ? 'Your fingerprint stays disguised. Sites see your own address then.' : drop === 'block' ? 'Starts once Alibi has seen your VPN. You can switch it in the popup: “Block sites without VPN”.' : '');

  mark('step-scripts', userScriptsAvailable);
  $('open-details').hidden = userScriptsAvailable;
  if (userScriptsAvailable) say('scripts-status', 'On. Alibi starts before every site.', 'ok');
  else say('scripts-status', 'Still off: Alibi isn’t protecting you yet, and its icon shows “!”.', 'err');
}

async function refresh() {
  await send('sync'); // notices the User Scripts switch
  state = await send('getState');
  render();
}

/** Wait until a tab finished loading. */
function loaded(tabId) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(reject, new Error('example.com did not load. Are you online?')), 20000);
    const finish = (f, v) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      f(v);
    };
    const onUpdated = (id, info) => { if (id === tabId && info.status === 'complete') finish(resolve); };
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((t) => { if (t.status === 'complete' && t.url) finish(resolve); }).catch((e) => finish(reject, e));
  });
}

async function runCheck() {
  $('run-check').disabled = true;
  $('problems').textContent = '';
  say('check-status', 'Checking…');
  let tab = null;
  try {
    await refresh();
    tab = await chrome.tabs.create({ url: CHECK_URL, active: false });
    await loaded(tab.id);
    const { rows, score } = await checkTab(tab.id, new URL(CHECK_URL).hostname, state);
    const problems = rows.filter((r) => r.status === 'bad' || r.status === 'warn');
    const bad = problems.some((r) => r.status === 'bad');
    mark('step-check', !bad);
    say('check-status', `${score} out of 100. ${bad ? 'Something doesn’t match yet:' : problems.length ? 'It works. Good to know:' : `${auditVerdict(rows)}.`}`, bad ? 'err' : 'ok');
    for (const r of problems) {
      const li = document.createElement('li');
      li.textContent = `${r.label}: ${r.detail}. ${r.fix}`;
      $('problems').append(li);
    }
  } catch (e) {
    mark('step-check', false);
    say('check-status', e.message, 'err');
  } finally {
    if (tab) chrome.tabs.remove(tab.id).catch(() => {});
    $('run-check').disabled = false;
    $('run-check').textContent = 'Run it again';
  }
}

for (const b of $('vpn').children) {
  b.addEventListener('click', async () => {
    picked = true;
    // the persona copies the kind of computer you really have
    realScreen().then((screen) => send('reportReal', { gpu: realGpu(), screen })).catch(() => {});
    await send('saveSettings', { patch: { vpn: { type: b.dataset.v } } });
    await refresh();
  });
}
for (const b of $('off').children) {
  b.addEventListener('click', async () => {
    await send('saveSettings', { patch: { connection: { auto: false, onDrop: b.dataset.v } } });
    await refresh();
  });
}
$('open-details').addEventListener('click', () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }));
$('run-check').addEventListener('click', runCheck);

for (const el of document.querySelectorAll('.switch-name')) el.textContent = userScriptsSwitch();
await refresh();
setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 2000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh().catch(() => {}); });
