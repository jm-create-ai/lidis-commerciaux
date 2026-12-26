// Service worker : garde l'appli disponible sans réseau.
// Les documents eux-mêmes sont stockés par l'appli dans IndexedDB.
// La version de test (dossier /test/) a ses propres caches, jamais effacés par la vraie app (et inversement).
const TEST = /\/test\//.test(self.location.pathname);
const FAMILY = TEST ? "lidis-test-v" : "lidis-v";
const VERSION = FAMILY + "2.19";
const SHELL = ["./", "index.html", "app.js", "config.js", "manifest.webmanifest",
  "icone-commerce-180.png", "icone-commerce-192.png", "icone-commerce-512.png", "logo-white.svg", "logo.svg", "hello-book.jpg", "hello-catalogue.jpg", "hello-avant.jpg", "fonts/montserrat-latin-500-normal.woff2", "fonts/montserrat-latin-700-normal.woff2", "fonts/montserrat-latin-800-normal.woff2", "vendor/pdf.min.js", "vendor/pdf.worker.min.js"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith(FAMILY) && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return; // Google : jamais en cache
  // Réseau d'abord pour avoir la dernière version, cache si hors connexion.
  // Réseau faible chez un client : au-delà de 3 s, on sert la copie locale.
  const net = fetch(e.request, { cache: "no-cache" }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
    return r;
  });
  const local = () => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match("index.html"));
  e.respondWith(
    Promise.race([net, new Promise((_, no) => setTimeout(no, 3000))])
      .catch(() => local().then(r => r || net))
  );
});
