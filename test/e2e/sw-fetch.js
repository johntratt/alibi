// A page's service worker that fetches on its own (no tab), and passes the page's own fetches on.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', (e) => {
  fetch(e.data, { cache: 'no-store', mode: 'no-cors' }).then((r) => `sent (${r.type})`, (x) => `failed: ${x.message}`).then((v) => e.source.postMessage(v));
});
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).searchParams.has('via-sw')) e.respondWith(fetch(e.request.url, { cache: 'no-store', mode: 'no-cors' }));
});
