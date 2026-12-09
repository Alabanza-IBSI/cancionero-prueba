// Visor común de prototipos: acomoda las pantallas, las abre de a una y navega entre prototipos.
// No cambia los diseños: solo layout alrededor de .row / section / .ph.
(function () {
  var LISTA = [
    ['atril.html', 'Atril'], ['vitral.html', 'Vitral'], ['cuaderno.html', 'Cuaderno'],
    ['atril-v2.html', 'Atril v2'], ['app-v2.html', 'App actual v2']
  ];
  var aqui = location.pathname.split('/').pop();
  var i = LISTA.findIndex(function (p) { return p[0] === aqui; });
  var ant = LISTA[(i + LISTA.length - 1) % LISTA.length], sig = LISTA[(i + 1) % LISTA.length];

  var css = document.createElement('style');
  css.textContent =
    'html,body{overflow-x:visible!important}' +
    'body{padding:0 0 48px!important}' +
    'body>*:not(.vz-nav):not(.row){padding-left:16px;padding-right:16px}' +
    '.vz-nav{position:sticky;top:0;z-index:50;display:flex;gap:8px;align-items:center;justify-content:space-between;padding:10px 12px;margin-bottom:16px;background:rgba(20,20,20,.92);font:600 14px/1.2 system-ui,sans-serif}' +
    '.vz-nav a,.vz-nav button{color:#fff;text-decoration:none;background:#333;border:0;border-radius:10px;padding:10px 12px;font:inherit;cursor:pointer;white-space:nowrap}' +
    '.vz-nav .vz-t{color:#fff;text-align:center;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.row{display:flex!important;flex-wrap:nowrap!important;gap:28px!important;overflow-x:auto!important;justify-content:safe center!important;padding:0 16px 16px;scroll-snap-type:x proximity}' +
    '.row>section{flex:none;scroll-snap-align:center}' +
    '.row .ph{cursor:zoom-in}' +
    '@media (max-width:799px){.row{flex-direction:column!important;align-items:center;overflow-x:visible!important;padding:0 8px}}' +
    // Una sola pantalla, a tamaño real
    'body.vz-solo .row>section:not(.vz-on){display:none}' +
    'body.vz-solo .row{flex-direction:column!important;align-items:center;overflow-x:visible!important;padding:0}' +
    'body.vz-solo .row .ph{zoom:1!important;cursor:default}' +
    'body.vz-solo>*:not(.vz-nav):not(.row){display:none}' +
    'body.vz-solo{padding-bottom:0!important}';
  document.head.appendChild(css);

  var nav = document.createElement('nav');
  nav.className = 'vz-nav';
  nav.innerHTML =
    '<a href="' + ant[0] + '" aria-label="Prototipo anterior">← ' + ant[1] + '</a>' +
    '<a class="vz-t" href="index.html">' + (i >= 0 ? LISTA[i][1] : '') + ' · Índice</a>' +
    '<a href="' + sig[0] + '" aria-label="Prototipo siguiente">' + sig[1] + ' →</a>';
  document.body.insertBefore(nav, document.body.firstChild);
  var titulo = nav.querySelector('.vz-t'), tituloBase = titulo.textContent;

  // En pantallas angostas las pantallas se achican para entrar enteras (el zoom del navegador sigue libre).
  function ajustar() {
    var z = Math.min(1, (document.documentElement.clientWidth - 16) / 375);
    document.querySelectorAll('.row .ph').forEach(function (ph) { ph.style.zoom = z < 1 ? z : ''; });
  }
  addEventListener('resize', ajustar); ajustar();

  var secciones = Array.prototype.slice.call(document.querySelectorAll('.row>section'));
  function mostrar() {
    var m = /^#p(\d+)$/.exec(location.hash), s = m && secciones[+m[1]];
    secciones.forEach(function (x) { x.classList.toggle('vz-on', x === s); });
    document.body.classList.toggle('vz-solo', !!s);
    if (s) {
      titulo.textContent = '✕ Volver a ' + (i >= 0 ? LISTA[i][1] : 'todas');
      titulo.href = '#';
      scrollTo(0, 0);
    } else { titulo.textContent = tituloBase; titulo.href = 'index.html'; }
  }
  secciones.forEach(function (s, n) {
    var ph = s.querySelector('.ph');
    if (!ph) return;
    ph.setAttribute('role', 'button'); ph.tabIndex = 0;
    ph.setAttribute('aria-label', 'Abrir pantalla sola');
    function abrir() { if (!document.body.classList.contains('vz-solo')) location.hash = 'p' + n; }
    ph.addEventListener('click', abrir);
    ph.addEventListener('keydown', function (e) { if (e.key === 'Enter') abrir(); });
  });
  addEventListener('hashchange', mostrar); mostrar();
})();
