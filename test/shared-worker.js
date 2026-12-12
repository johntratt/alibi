// Reports what a SharedWorker scope sees (used by test/shared.html).
onconnect = (e) => {
  const port = e.ports[0];
  port.postMessage({
    hc: navigator.hardwareConcurrency,
    dm: navigator.deviceMemory,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    off: new Date(2026, 0, 1).getTimezoneOffset(),
    langs: navigator.languages.join(),
    href: location.href,
  });
};
