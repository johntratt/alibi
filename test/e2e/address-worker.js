// for bypass.spec.js: every way of giving a relative address in a worker, and the options of fetch()
(async () => {
  const name = (p) => p.then((r) => (r && r.status !== undefined ? r.status : r), (e) => e.name);
  const url = (make) => { try { const s = make(); const u = s.url; if (s.close) s.close(); return u; } catch (e) { return e.name; } };
  const short = (u) => u.replace(self.location.origin, '');
  const stop = new AbortController();
  stop.abort();
  const cache = await caches.open('addresses');
  await cache.add('page.html');
  let n = 0;
  postMessage([
    short(url(() => new Request('page.html'))),
    await name(fetch('page.html')),
    await name(fetch(new Request('page.html'))),
    short(url(() => new EventSource('x'))),
    url(() => new WebSocket('x')).replace(/^http/, 'ws'),
    short(new Request({ toString: () => (n++ ? 'y' : 'x') }).url),
    await name(cache.match('page.html')),
    await name(fetch(new URL('page.html', self.location.href), { method: 'GET', headers: { a: 'b' } })),
    new Request('x').referrer,
    await name(fetch('page.html', { signal: stop.signal })),
    await name(fetch('page.html', { signal: 5 })),
    await name(fetch('page.html', 5)),
  ]);
})();
