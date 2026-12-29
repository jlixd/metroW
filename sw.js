/* Service worker: tiene in cache i file dell'app così si apre anche senza internet.
   I dati delle città vengono salvati a parte, nel database del telefono. */
var CACHE = "metro-app-v16";
var SHELL = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "router.js",
  "manifest.webmanifest",
  "icons/logo3-192.png",
  "icons/logo3-512.png"
];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

// Prima la rete (così gli aggiornamenti arrivano subito), se manca internet usa la cache.
self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    // "no-cache": chiede sempre al server se il file è cambiato (niente copie vecchie del browser)
    fetch(req, { cache: "no-cache" }).then(function (res) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(req, copy); });
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) { return hit || caches.match("index.html"); });
    })
  );
});
