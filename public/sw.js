/* BlankLearn service worker: app-shell caching for installable offline use.
 *
 * Scope is the app's base path (/ on a root deployment, or a subdirectory
 * such as /BlankLearn/app/ on GitHub Pages). The worker precaches the built
 * shell and assets listed in precache.json (emitted by the Vite build) so
 * one online visit is enough to reopen offline. Runtime rules:
 * - Navigations: network first, cached shell when the network is gone.
 * - Hashed /assets/* files: cache first (new deploys get new file names).
 * - Other same-origin statics (icons, logo, manifest): stale-while-revalidate.
 * - /api/* is never intercepted or cached: study data and grading stay
 *   with the network or the offline Web Worker, never in Cache Storage.
 *
 * cache.match is always called with ignoreVary: every cached URL is a
 * same-origin static whose bytes never depend on the requester, but servers
 * may stamp Vary (the Fastify dev server used to add Vary: Origin to every
 * reply through its CORS plugin), and a varied entry must still answer the
 * requests a page actually makes — module scripts carry an Origin header
 * that the install-time fetches do not, so without ignoreVary the first
 * offline reopen renders a blank page.
 *
 * The cache name does not need a bump for logic changes: entries are either
 * content-hashed built files (immutable under their names) or re-fetched on
 * every install, and activate prunes whatever the current precache list no
 * longer names. Bump CACHE_NAME only if the meaning of a stored entry ever
 * changes, not for logic changes.
 */
var CACHE_NAME = 'blanklearn-static-v1';
var SW_PATH = self.location && typeof self.location.pathname === 'string' ? self.location.pathname : '/sw.js';
var BASE_URL = SW_PATH.slice(0, SW_PATH.length - 'sw.js'.length) || '/';

function appUrl(path) {
  if (path === '/') return BASE_URL;
  return BASE_URL.replace(/\/$/, '') + path;
}

function appPathname(pathname) {
  if (BASE_URL !== '/' && pathname.indexOf(BASE_URL) === 0) {
    var rest = pathname.slice(BASE_URL.length);
    return rest ? '/' + rest : '/';
  }
  return pathname;
}

var SHELL_URL = appUrl('/index.html');
var FALLBACK_PRECACHE = [
  appUrl('/'),
  appUrl('/index.html'),
  appUrl('/manifest.webmanifest'),
  appUrl('/logo.svg'),
  appUrl('/icons/icon-192.png'),
  appUrl('/icons/icon-512.png'),
  appUrl('/icons/apple-touch-icon.png')
];

function isApiPath(url) {
  var pathname = appPathname(url.pathname);
  return pathname === '/api' || pathname.indexOf('/api/') === 0;
}

function isHashedAsset(url) {
  return appPathname(url.pathname).indexOf('/assets/') === 0;
}

function cacheable(response) {
  return response && response.status === 200;
}

/* Some hosts redirect /index.html to / (Cloudflare static assets does).
 * Browsers refuse a redirected response as the answer to a navigation, so a
 * cached one would break the first offline reopen: store a plain copy. */
function withoutRedirect(response) {
  if (!response.redirected) return response;
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
}

function matchOptions() {
  return { ignoreSearch: true, ignoreVary: true };
}

/* Fetch a hashed asset. Just after a deploy the host can answer 404 for a file
 * it is still spreading, with the same year-long Cache-Control as a real one,
 * so the browser keeps that 404. Ask once more past the browser's cache; the
 * new reply replaces the saved one. */
function fetchAsset(input) {
  return fetch(input, { credentials: 'same-origin' }).then(function (response) {
    if (response.status !== 404) return response;
    return fetch(input, { credentials: 'same-origin', cache: 'reload' });
  });
}

function fetchPrecacheList() {
  return fetch(appUrl('/precache.json'), { cache: 'no-store' })
    .then(function (response) {
      if (!response.ok) return null;
      return response.json().then(function (list) {
        return Array.isArray(list) && list.length > 0 ? list : null;
      });
    })
    .catch(function () {
      return null;
    });
}

/* Fetch one precache entry into the cache. Hashed assets are immutable
 * under their content-hashed names, so a copy left by an earlier deploy is
 * the same bytes: reusing it keeps updates small instead of downloading the
 * whole app again. Shell and static files can change under fixed names, so
 * they are always fetched fresh. One failure must not fail the install. */
function precacheOne(cache, url) {
  var hashed = appPathname(url).indexOf('/assets/') === 0;
  return Promise.resolve()
    .then(function () {
      return hashed ? cache.match(url, matchOptions()) : null;
    })
    .then(function (hit) {
      if (hit) return undefined;
      return (hashed ? fetchAsset(url) : fetch(url, { credentials: 'same-origin' })).then(function (response) {
        if (cacheable(response)) return cache.put(url, withoutRedirect(response));
        return undefined;
      });
    })
    .catch(function () {
      return undefined;
    });
}

/* Deploys leave the previous build's hashed assets behind in this cache
 * (~8 MB per deploy before this ran). Drop every entry the current precache
 * list does not name: built files are content-hashed, so an entry missing
 * from the list is never requested again, while anything still in use —
 * precached or runtime-cached — keeps its place. When the list cannot be
 * fetched (activation can run offline) pruning waits for the next deploy. */
function pruneOrphanedEntries() {
  return fetchPrecacheList().then(function (list) {
    if (!list) return;
    var keep = {};
    list.forEach(function (url) {
      keep[url] = true;
    });
    return caches.open(CACHE_NAME).then(function (cache) {
      return cache.keys().then(function (requests) {
        return Promise.all(
          requests.map(function (request) {
            var pathname;
            try {
              pathname = new URL(request.url).pathname;
            } catch (error) {
              return undefined;
            }
            if (keep[pathname]) return undefined;
            return cache.delete(request);
          })
        );
      });
    });
  });
}

/* A weak connection can drop a single lazy chunk during install. Installation
 * deliberately still succeeds, but a later offline visit must not remain
 * broken just because the learner never opened that screen while online.
 * On a page startup or restored connection, fill only missing manifest
 * entries, with concurrent requests from tabs sharing one repair. */
// The installed manifest is this worker's exact build. Remember it for the
// worker's lifetime; if the browser restarts the worker, the current
// deployment manifest is fetched again rather than guessing a version.
var installedPrecache = null;
var precacheRepair = null;

function repairablePath(path) {
  if (typeof path !== 'string' || path.indexOf(BASE_URL) !== 0) return false;
  var url = new URL(path, self.location.origin);
  if (url.origin !== self.location.origin || url.pathname !== path) return false;
  return FALLBACK_PRECACHE.indexOf(path) !== -1 ||
    path === appUrl('/icons/icon-maskable-512.png') ||
    (isHashedAsset(url) && /\.(?:js|mjs|css|wasm|woff2)$/.test(path));
}
function repairPrecache() {
  if (precacheRepair) return precacheRepair;
  precacheRepair = (installedPrecache ? Promise.resolve(installedPrecache) : fetchPrecacheList()).then(function (list) {
    if (!list) return;
    installedPrecache = list;
    return caches.open(CACHE_NAME).then(function (cache) {
      return cache.keys().then(function (requests) {
        var have = new Set(requests.map(function (request) { return new URL(request.url).pathname; }));
        return Promise.all(list.filter(function (path) {
          return repairablePath(path) && !have.has(path);
        }).map(function (path) {
          return precacheOne(cache, path);
        }));
      });
    });
  }).catch(function () {
    // Stay usable with the entries already cached. Retry only on a later
    // startup or connection restoration, not in a background loop.
  }).finally(function () {
    precacheRepair = null;
  });
  return precacheRepair;
}

self.addEventListener('message', function (event) {
  if (event.data === 'blanklearn-repair-precache') {
    event.waitUntil(repairPrecache());
  }
});

self.addEventListener('install', function (event) {
  event.waitUntil(
    (async function () {
      var urls = await fetchPrecacheList();
      installedPrecache = urls;
      if (!urls) urls = FALLBACK_PRECACHE.slice();
      var cache = await caches.open(CACHE_NAME);
      await Promise.all(
        urls.map(function (url) {
          return precacheOne(cache, url);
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
      await pruneOrphanedEntries();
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
          // Only the app's own page is its shell; /welcome/ is a page of its own.
          var page = appPathname(url.pathname);
          if (cacheable(fresh) && (page === '/' || page === '/index.html')) {
            await cache.put(SHELL_URL, withoutRedirect(fresh.clone()));
            await cache.put(BASE_URL, withoutRedirect(fresh.clone()));
          }
          return fresh;
        } catch (error) {
          var shell = await cache.match(SHELL_URL, matchOptions());
          if (shell) return shell;
          var root = await cache.match(BASE_URL, matchOptions());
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
        var hit = await cache.match(request, matchOptions());
        if (hit) return hit;
        var fresh = await fetchAsset(request);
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
      var hit = await cache.match(request, matchOptions());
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
