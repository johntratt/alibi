// First-run setup: VPN type, "Allow User Scripts", then one real check.
import { checkTab } from './lib/sitecheck.js';
import { auditVerdict } from './lib/audit.js';
import { send } from './lib/send.js';
import { realGpu, realScreen, userScriptsSwitch } from './lib/realfacts.js';

const $ = (id) => document.getElementById(id);
const CHECK_URL = 'https://example.com/';

function say(id, text, tone = '') {
  $(id).textContent = text;
  $(id).className = `status ${tone}`;
}
/** The answer picked: to see, and to hear. */
const choose = (b, on) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); };
const mark = (id, done) => { $(id).className = done ? 'done' : 'todo'; };

let state = null;
const ANSWERED = 'alibi-vpn-answered';
let picked = !!localStorage.getItem(ANSWERED); // the VPN question was answered (now, or at an earlier visit)

const blockNote = (conn) => (conn.state === 'manual' ? 'Not with a country picked by hand: Alibi can’t tell then whether your VPN is on.'
  : `${conn.state === 'vpn' || conn.block ? 'On.' : 'Starts once Alibi has seen your VPN.'} You can switch it in the popup: “Block sites without VPN”.`);

function render() {
  const { settings, geo, userScriptsAvailable } = state;
  const type = settings.vpn.type;
  picked = picked || type !== 'none';
  for (const b of $('vpn').children) choose(b, picked && b.dataset.v === type);
  mark('step-vpn', picked);
  if (!picked) say('vpn-status', '');
  else if (type === 'none') say('vpn-status', 'Your clock and location stay as they are.', 'ok');
  else if (geo && geo.countryCode && !geo.stale) {
    const country = new Intl.DisplayNames(['en'], { type: 'region' }).of(geo.countryCode);
    const conn = (state.status && state.status.connection) || {};
    const place = [geo.city, country].filter(Boolean).join(', ');
    const where = `Sites see you in ${place}.`;
    // green only for a VPN Alibi recognised
    if (conn.state === 'vpn') say('vpn-status', `VPN recognised. ${where}`, 'ok');
    else if (conn.state === 'manual') say('vpn-status', `You picked ${country}. Alibi doesn’t check then whether your VPN is on.`);
    else if (conn.block) say('vpn-status', `You’re in ${place} without a VPN Alibi knows, so sites are blocked. Connect yours, Alibi notices by itself.${conn.state === 'novpn' ? '' : ' If it’s on already, open Alibi’s popup and press “This is my VPN”.'}`);
    else if (conn.state === 'novpn') say('vpn-status', `No VPN right now. ${where} Alibi matches your VPN once it’s on.`);
    else if (conn.leak) say('vpn-status', `${where} But your VPN doesn’t carry ${conn.leak === 'ipv6' ? 'IPv6' : 'IPv4'}: turn on leak protection in it.`, 'err');
    else say('vpn-status', `${where} Alibi doesn’t recognise this as a VPN. Connect yours, Alibi notices by itself. If it’s on already, open Alibi’s popup and press “This is my VPN”.`);
  } else say('vpn-status', 'Looking for your VPN…');

  $('off-box').hidden = !picked || type === 'none';
  const drop = settings.connection.auto ? '' : settings.connection.onDrop;
  for (const b of $('off').children) choose(b, b.dataset.v === drop || (drop === 'alert' && b.dataset.v === 'browse'));
  say('off-status', ['browse', 'alert'].includes(drop) ? 'Your fingerprint stays disguised. Sites see your own address then.' : drop === 'block' ? blockNote((state.status && state.status.connection) || {}) : '');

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
    say('check-status', [e.title, e.message].filter(Boolean).join('. '), 'err');
  } finally {
    if (tab) chrome.tabs.remove(tab.id).catch(() => {});
    $('run-check').disabled = false;
    $('run-check').textContent = 'Run it again';
  }
}

for (const b of $('vpn').children) {
  b.addEventListener('click', async () => {
    picked = true;
    localStorage.setItem(ANSWERED, '1');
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
