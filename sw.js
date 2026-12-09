// Service worker: la app abre con los archivos guardados en el teléfono, sin esperar a la red (29-11-2026); los .json,
// red primero y caché si no hay conexión. Una versión nueva llega con un sw.js nuevo (VERSION): se instala con los
// archivos frescos del servidor, toma el control y la página se recarga sola (js/app.js, "controllerchange").
const VERSION = 'v173-prueba-cargar';
// La copia de prueba (alabanza-ibsi.github.io/cancionero-prueba/) comparte el dominio con la app real: sus cachés llevan
// otro nombre, así ninguna de las dos borra ni lee las de la otra.
const PFX = self.registration.scope.includes('/cancionero-prueba/') ? 'prueba-' : '';
const SHELL = `${PFX}shell-${VERSION}`, DATA = PFX + 'data-v1', FONTS = PFX + 'fonts-v1';
const FILES = ['./', 'index.html', 'css/app.css', 'css/temas.css', 'js/app.js', 'js/music.js', 'js/songs.js', 'js/texto.js', 'js/grupos.js', 'js/datasource.js', 'js/demo.js', 'js/apidatasource.js', 'js/config.js', 'js/vista-tema.js', 'js/pegar.js', 'js/limpiar.js', 'js/prefijo.js',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'data/songs.json'];

// Ajustes pregunta qué versión está cargada (se muestra chica al final).
self.addEventListener('message', e => { if (e.data === 'version') e.ports[0]?.postMessage(VERSION); });

self.addEventListener('install', e => {
  // cache: 'reload': los archivos de la versión nueva vienen del servidor, no de la caché HTTP del navegador.
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith(PFX + 'shell-') && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const networkFirst = async (req, cacheName) => {
  const c = await caches.open(cacheName);
  // no-cache: revalida siempre con el servidor (evita los 10 min de caché de GitHub Pages)
  try { const r = await fetch(req, { cache: 'no-cache' }); if (r.ok) c.put(req, r.clone()); return r; }
  catch (e) { return (await c.match(req)) || (await caches.match(req)) || Response.error(); }
};
// La app: lo guardado de esta versión; si falta (un archivo nuevo), red. Al abrir la app (navegación) vale cualquier
// "?…" de la dirección (por ejemplo ?c=<iglesia>): la página es la misma.
const cacheFirst = async req => {
  const c = await caches.open(SHELL), hit = await c.match(req, { ignoreSearch: req.mode === 'navigate' });
  return hit || networkFirst(req, SHELL);
};
const staleWhileRevalidate = async (req, cacheName) => {
  const c = await caches.open(cacheName), hit = await c.match(req);
  const net = fetch(req).then(r => { if (r.ok || r.type === 'opaque') c.put(req, r.clone()); return r; }).catch(() => hit);
  return hit || net;
};

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (/fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) return e.respondWith(staleWhileRevalidate(e.request, FONTS));
  if (url.origin !== location.origin) return;
  if (url.pathname.endsWith('.json')) return e.respondWith(networkFirst(e.request, DATA));
  e.respondWith(cacheFirst(e.request));
});
