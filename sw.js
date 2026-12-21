/* Offline cache for this app's own files only. Bump VERSION on every release: old caches are deleted on activate.
   Strategy: network first (bypassing the HTTP cache) and fall back to the cache when offline, so an update always
   reaches the user on the next online open and the app still starts with no connection. */
var VERSION = 'v1';
var CACHE = 'pexp-' + VERSION;
var FILES = ['./', 'index.html', 'app.js', 'logic.js', 'manifest.json', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(FILES.map(function (f) {
      return fetch(new Request(f, { cache: 'reload' })).then(function (r) { if (r.ok) return c.put(f, r); });
    }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('pexp-') === 0 && k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;                  // never touch other sites
  if (url.pathname.indexOf(new URL('./', self.location.href).pathname) !== 0) return;   // only this app's folder
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then(function (r) {
      if (r && r.ok) { var copy = r.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
      return r;
    }).catch(function () {
      return caches.match(req, { ignoreSearch: true }).then(function (m) {
        return m || (req.mode === 'navigate' ? caches.match('index.html') : Response.error());
      });
    })
  );
});
