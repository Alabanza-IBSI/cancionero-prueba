// La copia de prueba (alabanza-ibsi.github.io/cancionero-prueba/) comparte el dominio con la app real, y con eso el
// localStorage. Ahí, las claves "cancionero…" llevan "prueba:" adelante: ajustes, borradores y sesión no se mezclan.
// shortcut: parchea localStorage entero; si la copia de prueba pasa a otro dominio, este archivo sobra.
if (location.pathname.includes('/cancionero-prueba/')) {
  const P = 'prueba:', S = Storage.prototype, k = x => typeof x === 'string' && x.startsWith('cancionero') ? P + x : x;
  const g = S.getItem, s = S.setItem, r = S.removeItem;
  S.getItem = function (x) { return g.call(this, this === localStorage ? k(x) : x); };
  S.setItem = function (x, v) { return s.call(this, this === localStorage ? k(x) : x, v); };
  S.removeItem = function (x) { return r.call(this, this === localStorage ? k(x) : x); };
}
