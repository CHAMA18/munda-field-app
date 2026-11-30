// Offline shell for every surface: the landing page, the field app and the
// clinic desk. Network-first for navigations, cache-first for assets, and a
// clear offline error for API calls so the client falls back to its local queue
// instead of hanging.
//
// Each page is cached under its own URL. Navigating to /app.html offline can
// therefore never hand back the landing page (or the reverse), which is what a
// single shared "app.html" key used to do.
//
// The production build adds each shell's bundles and their dependencies to
// this list. Activation waits until the complete first-visit shell is cached.

const BUILD = typeof MUNDA_OFFLINE_BUILD === 'undefined' ? null : MUNDA_OFFLINE_BUILD;
const CACHE_PREFIX = 'munda-shell-';
const CACHE = `${CACHE_PREFIX}v5-${BUILD?.id ?? 'dev'}`;
const PAGES = ['/', '/app.html', '/clinic.html'];
const SHELL = [
  ...PAGES,
  '/manifest.webmanifest',
  '/clinic.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable.png',
  '/fonts/Satoshi-Variable.woff2',
  '/fonts/Satoshi-VariableItalic.woff2',
  '/video/dawn-poster.jpg',
];
const PRECACHE = new Set([...SHELL, ...(BUILD?.files ?? [])]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(
        [...PRECACHE].map((url) => new Request(url, { cache: 'reload' })),
      ))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

const isHtml = (response) =>
  (response.headers.get('content-type') || '').toLowerCase().includes('text/html');

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Module and font requests can carry an Origin header. Our precached URLs
  // are static files, so a server's Vary: Origin does not change their content.
  const matchOptions = { ignoreVary: PRECACHE.has(url.pathname) };

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(JSON.stringify({ error: 'offline' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    return;
  }

  // Fonts are small and change only with a release: serve them from the cache
  // first, even on a flaky signal, so text never reflows to a fallback face.
  if (url.pathname.startsWith('/fonts/')) {
    event.respondWith(
      caches.match(request, matchOptions).then((hit) => {
        if (hit) return hit;
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        });
      }),
    );
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const response = await fetch(request);
          // The installed HTML and its hashed assets belong to the same build.
          // Online navigations can serve newer HTML while an update installs.
          if (response.ok && isHtml(response) && !(BUILD && PAGES.includes(url.pathname))) {
            await cache.put(url.pathname, response.clone());
          }
          return response;
        } catch {
          const exact = await cache.match(url.pathname);
          if (exact) return exact;

          // Unknown paths get the field shell, then the landing page, then a
          // short explanation. A cold start always lands on something usable.
          const fallback =
            (await cache.match('/app.html')) ||
            (await cache.match('/')) ||
            new Response(
              '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title><body style="font:16px system-ui;padding:2rem;line-height:1.6"><h1>No connection</h1><p>This page has not been opened on this device yet. Reconnect once, then it will open offline.</p></body>',
              { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
            );
          return fallback;
        }
      })(),
    );
    return;
  }

  // Build assets carry content hashes, so a cached copy is always the right
  // copy. Refresh it in the background when signal allows.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(request, matchOptions);
      const network = fetch(request)
        .then((response) => {
          if (response.ok) void cache.put(request, response.clone());
          return response;
        })
        .catch(() => null);
      return hit || (await network) || Response.error();
    })(),
  );
});
