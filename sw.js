// Guarda la app en el teléfono para que abra SIN internet.
const CACHE = "pase-visita-v18";
const FILES = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./jspdf.umd.min.js"];

self.addEventListener("install", e => {
  // cache:"reload" = pedir siempre la versión nueva al servidor, nunca una copia vieja
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(FILES.map(f =>
    fetch(new Request(f, {cache: "reload"})).then(r => { if (r.ok) return c.put(f, r); })
  ))));
  self.skipWaiting();
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("message", e => { if (e.data === "skipWaiting") self.skipWaiting(); });

function save(key, r) { if (r && r.ok) { const c = r.clone(); caches.open(CACHE).then(cc => cc.put(key, c)); } return r; }

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  if (new URL(req.url).search) return; // revisiones de versión: directo a internet
  if (req.mode === "navigate") {
    // Página principal: intenta la versión nueva (hasta 1.2 s); si no hay señal, abre la guardada.
    e.respondWith(new Promise(resolve => {
      let done = false;
      const useCache = () => caches.match("./index.html").then(hit => {
        if (!done && hit) { done = true; resolve(hit); }
      });
      const t = setTimeout(useCache, 1200);
      fetch(req.url, {cache: "no-store"}).then(r => {
        clearTimeout(t); save("./index.html", r);
        if (!done) { done = true; resolve(r); }
      }).catch(() => {
        clearTimeout(t);
        caches.match("./index.html").then(hit => { if (!done) { done = true; resolve(hit || Response.error()); } });
      });
    }));
    return;
  }
  e.respondWith(caches.match(req, {ignoreSearch: true}).then(hit => {
    const net = fetch(req, {cache: "no-cache"}).then(r => save(req, r)).catch(() => hit);
    return hit || net;
  }));
});
