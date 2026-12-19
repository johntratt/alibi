// Only the mode and who controls it are kept: no server names or addresses.
window.changes = [];
const note = (d, how) => window.changes.push({ t: Date.now(), how, mode: (d.value && d.value.mode) || 'none', control: d.levelOfControl });
chrome.proxy.settings.get({}, (d) => note(d, 'start'));
chrome.proxy.settings.onChange.addListener((d) => note(d, 'change'));
