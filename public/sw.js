const SHELL_CACHE = 'think-shell-v12';
const INJECTED_ASSETS = /*__THINK_SHELL_ASSETS__*/[];
const SHELL_ASSETS = INJECTED_ASSETS.length > 0 ? INJECTED_ASSETS : [
  '/',
  '/styles.css',
  '/app.js',
  '/taps.js',
  '/wand.js',
  '/wand.css',
  '/think-client.js',
  '/voice.js',
  '/voice-worklet.js',
  '/manifest.webmanifest',
  '/icon.svg',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
];
const SHELL_ASSET_PATHS = new Set(
  SHELL_ASSETS.map((entry) => {
    try {
      return new URL(entry, self.location.origin).pathname;
    } catch {
      return entry;
    }
  }),
);
SHELL_ASSET_PATHS.add('/index.html');

function isValidShellResponse(pathname, res) {
  if (!res || !res.ok) return false;
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  // Never accept an HTML error page (e.g. Cloudflare 502/503 proxy page) as CSS, JS, or JSON
  if (pathname.endsWith('.css')) return ct.includes('text/css');
  if (pathname.endsWith('.js')) return ct.includes('javascript') || ct.includes('ecmascript');
  if (pathname.endsWith('.webmanifest') || pathname.endsWith('.json')) return ct.includes('json');
  return true;
}

async function matchShellFallback(req, pathname) {
  // 1. Exact versioned match
  const exact = await caches.match(req);
  if (exact) return exact;
  // 2. Same pathname ignoring ?v=<hash> (critical when server restarts mid-load or offline)
  const byPath = await caches.match(req, { ignoreSearch: true });
  if (byPath) return byPath;
  const rootPathMatch = await caches.match(pathname, { ignoreSearch: true });
  if (rootPathMatch) return rootPathMatch;
  if (req.mode === 'navigate') {
    const home = await caches.match('/');
    if (home) return home;
  }
  return null;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.all(
          SHELL_ASSETS.map((assetUrl) =>
            fetch(new Request(assetUrl, { cache: 'no-store' }))
              .then((res) => {
                const p = new URL(assetUrl, self.location.origin).pathname;
                if (isValidShellResponse(p, res)) return cache.put(assetUrl, res);
              })
              .catch(() => {}),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('think-shell-') && key !== SHELL_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // NEVER cache /api/*, SSE streams, or /pair
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/pair') return;
  if (!SHELL_ASSET_PATHS.has(url.pathname)) return;

  // Network-first when online so fresh deploys land atomically, but NEVER pass a 5xx
  // or HTML proxy error page through for CSS/JS — fall back to cached shell assets instead.
  event.respondWith(
    fetch(req, { cache: 'no-store' })
      .then(async (res) => {
        if (isValidShellResponse(url.pathname, res)) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
          return res;
        }
        const fallback = await matchShellFallback(req, url.pathname);
        if (fallback) return fallback;
        return res;
      })
      .catch(async () => {
        const fallback = await matchShellFallback(req, url.pathname);
        if (fallback) return fallback;
        return new Response('Offline', { status: 503 });
      }),
  );
});
