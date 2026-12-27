// Offline support. App files: network first (so updates arrive), cache as fallback.
// Firebase SDK files are versioned in their URL: cache first.
// Firestore and sign-in traffic is never touched here; the SDK handles it.
const CACHE = 'lesson-book-v6';
const SHELL = [
  './', 'index.html', 'style.css', 'app.js', 'logic.js', 'store.js', 'snapshots.js', 'firebase-config.js',
  'drive.js', 'drive-files.js',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'assets/fonts/rubik-hebrew.woff2', 'assets/fonts/rubik-latin.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      // Cache Storage is shared by every app on this GitHub Pages origin.
      .then(keys => Promise.all(keys
        .filter(key => /^lesson-book-v\d+$/.test(key) && key !== CACHE)
        .map(key => caches.delete(key))))
      .then(() => caches.open(CACHE))
      .then((cache) => cache.delete('assets/studio-piano.jpg'))
      .then(() => self.clients.claim()),
  );
});

function networkFirst(req) {
  // no-cache: always ask GitHub Pages if the file changed (it otherwise lets the browser reuse a copy for 10 minutes).
  const fromNet = fetch(req, { cache: 'no-cache' }).then(async (res) => {
    if (!res.ok) return (await cached()) || res; // a short outage at the host should not take the app down
    caches.open(CACHE).then((c) => c.put(req, res.clone()));
    return res.clone();
  });
  const timeout = new Promise((resolve) => setTimeout(resolve, 3000));
  const cached = () => caches.match(req, { cacheName: CACHE, ignoreSearch: true });
  return Promise.race([fromNet, timeout.then(cached)])
    .then((res) => res || fromNet)
    .catch(() => cached().then((res) => res || fromNet));
}

async function cacheFirst(req) {
  const hit = await caches.match(req, { cacheName: CACHE });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Never cache an OAuth callback URL, even temporarily.
  if (url.pathname.endsWith('/drive.html')) return;
  if (url.origin === location.origin) e.respondWith(networkFirst(req));
  else if (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) e.respondWith(cacheFirst(req));
});
