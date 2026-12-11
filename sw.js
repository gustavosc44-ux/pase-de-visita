// Guarda la app en el teléfono para que abra SIN internet.
const CACHE = "pase-visita-v2";
const FILES = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
function fromNet(req) {
  return fetch(req).then(r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(cc => cc.put(req, c)); } return r; });
}
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const req = e.request;
  if (req.mode === "navigate") {
    // Página principal: intenta la versión nueva hasta 2.5 s; si no hay señal, usa la guardada.
    e.respondWith(new Promise(resolve => {
      let done = false;
      const fallback = () => caches.match("./index.html").then(hit => { if (!done && hit) { done = true; resolve(hit); } });
      const t = setTimeout(fallback, 2500);
      fromNet(req).then(r => { clearTimeout(t); if (!done) { done = true; resolve(r); } })
        .catch(() => { clearTimeout(t); caches.match("./index.html").then(hit => { if (!done) { done = true; resolve(hit || Response.error()); } }); });
    }));
    return;
  }
  e.respondWith(caches.match(req, {ignoreSearch: true}).then(hit => {
    const net = fromNet(req).catch(() => hit);
    return hit || net;
  }));
});
