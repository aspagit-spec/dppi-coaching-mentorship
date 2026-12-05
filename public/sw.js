// Service worker: app shell is cached so the tool opens with no network.
// API calls are never cached here — offline data lives in IndexedDB.
const CACHE = 'hmis-cm-shell-1.10.0';
const SHELL = ['/', '/index.html', '/styles.css', '/app.js', '/store.js', '/sync.js', '/ui.js', '/icon.svg', '/manifest.webmanifest',
  '/shared/engine.js', '/shared/report.js'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const key = url.pathname === '/' ? '/index.html' : url.pathname;
    const hit = await c.match(key);
    const net = fetch(e.request).then((r) => { if (r.ok) c.put(key, r.clone()); return r; }).catch(() => null);
    return hit || (await net) || new Response('Offline', { status: 503 });
  }));
});
