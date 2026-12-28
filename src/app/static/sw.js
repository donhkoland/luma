// Keeps the application itself available offline. Photographs never pass through here.
const CACHE = '__CACHE__', FILES = __FILES__;
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith('luma-') && x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => { if (e.request.method === 'GET' && new URL(e.request.url).origin === location.origin) e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r ?? fetch(e.request).then((n) => { if (n.ok && /\.woff2$/.test(e.request.url)) { const c = n.clone(); void caches.open(CACHE).then((x) => x.put(e.request, c)); } return n; }))); });
