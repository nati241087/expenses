/* Offline cache for this app's own files only. Bump VERSION on every release: old caches are deleted on activate.
   Strategy: network first (bypassing the HTTP cache) and fall back to the cache when offline, so an update always
   reaches the user on the next online open and the app still starts with no connection.
   Sending to the computer goes to another address and is never touched or stored here. */
var VERSION = 'v2';
var CACHE = 'pexp-' + VERSION;
var FILES = ['./', 'index.html', 'app.js', 'logic.js', 'sync-core.js', 'sync.js', 'manifest.json', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(FILES.map(function (f) {
      return fetch(new Request(f, { cache: 'reload' })).then(function (r) {
        if (!r.ok) throw new Error('missing file');              // half an update is worse than none: keep the old version
        return c.put(f, r);
      });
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
  var key = url.origin + url.pathname;                              // no query and no #: a pairing code is never stored
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then(function (r) {
      if (r && r.ok) { var copy = r.clone(); caches.open(CACHE).then(function (c) { return c.put(key, copy); }).catch(function () {}); }
      return r;
    }).catch(function () {
      return caches.match(key).then(function (m) {
        return m || (req.mode === 'navigate' ? caches.match('index.html') : Response.error());
      });
    })
  );
});
