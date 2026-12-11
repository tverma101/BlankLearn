/* BlankLearn service worker: app-shell caching for installable offline use.
 *
 * Scope is /. The worker precaches the built shell and assets listed in
 * /precache.json (emitted by the Vite build) so one online visit is enough
 * to reopen offline. Runtime rules:
 * - Navigations: network first, cached shell when the network is gone.
 * - Hashed /assets/* files: cache first (new deploys get new file names).
 * - Other same-origin statics (icons, logo, manifest): stale-while-revalidate.
 * - /api/* is never intercepted or cached: study data and grading stay
 *   with the network or the offline Web Worker, never in Cache Storage.
 * Bump CACHE_NAME whenever this file's logic changes so old caches drop.
 */
var CACHE_NAME = 'blanklearn-static-v1';
var SHELL_URL = '/index.html';
var FALLBACK_PRECACHE = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/logo.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png'
];

function isApiPath(url) {
  return url.pathname === '/api' || url.pathname.indexOf('/api/') === 0;
}

function isHashedAsset(url) {
  return url.pathname.indexOf('/assets/') === 0;
}

function cacheable(response) {
  return response && response.status === 200;
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    (async function () {
      var urls = FALLBACK_PRECACHE.slice();
      try {
        var listResponse = await fetch('/precache.json', { cache: 'no-store' });
        if (listResponse.ok) {
          var list = await listResponse.json();
          if (Array.isArray(list) && list.length > 0) urls = list;
        }
      } catch (error) {
        // Keep the fallback list: the shell entries are enough to reopen.
      }
      var cache = await caches.open(CACHE_NAME);
      await Promise.all(
        urls.map(function (url) {
          return fetch(url, { credentials: 'same-origin' })
            .then(function (response) {
              if (cacheable(response)) return cache.put(url, response);
              return undefined;
            })
            .catch(function () {
              return undefined;
            });
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    (async function () {
      var names = await caches.keys();
      await Promise.all(
        names.map(function (name) {
          return name.indexOf('blanklearn-') === 0 && name !== CACHE_NAME
            ? caches.delete(name)
            : Promise.resolve(false);
        })
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (isApiPath(url)) return;
  if (request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async function () {
        var cache = await caches.open(CACHE_NAME);
        try {
          var fresh = await fetch(request);
          if (cacheable(fresh)) {
            await cache.put(SHELL_URL, fresh.clone());
            await cache.put('/', fresh.clone());
          }
          return fresh;
        } catch (error) {
          var shell = await cache.match(SHELL_URL, { ignoreSearch: true });
          if (shell) return shell;
          var root = await cache.match('/', { ignoreSearch: true });
          if (root) return root;
          throw error;
        }
      })()
    );
    return;
  }

  if (isHashedAsset(url)) {
    event.respondWith(
      (async function () {
        var cache = await caches.open(CACHE_NAME);
        var hit = await cache.match(request, { ignoreSearch: true });
        if (hit) return hit;
        var fresh = await fetch(request);
        if (cacheable(fresh)) await cache.put(request, fresh.clone());
        return fresh;
      })()
    );
    return;
  }

  // Remaining same-origin statics: serve cache at once, refresh behind it.
  event.respondWith(
    (async function () {
      var cache = await caches.open(CACHE_NAME);
      var hit = await cache.match(request, { ignoreSearch: true });
      var network = fetch(request)
        .then(function (fresh) {
          if (cacheable(fresh)) {
            var copy = fresh.clone();
            void cache.put(request, copy);
          }
          return fresh;
        })
        .catch(function () {
          return hit || Response.error();
        });
      return hit || network;
    })()
  );
});
